import {
  boundaryClassificationPrompt,
  parseBoundaryClassification,
  type BoundaryClassificationResult,
  type BoundaryClassifier,
} from "./classifier.ts";
import { recordClassifierUsage, usageFeatureFor } from "../usage/local-usage.ts";

export type RuntimeModel = { id?: string; provider?: string; api?: string };
export type RuntimeContext = {
  model?: RuntimeModel;
  models?: { resolve(spec: string): RuntimeModel | undefined };
  modelRegistry?: { getApiKey(model: RuntimeModel): Promise<string | undefined> };
};

type OllamaReply = Record<string, unknown>;
type ReportedTokens = { input?: number; output?: number };

const OLLAMA_GENERATE_URL = "http://127.0.0.1:11434/api/generate";
const OLLAMA_MODEL = "qwen3:1.7b";
const GENERATION_DEADLINE_MS = 4_000;
const MAX_REPLY_BYTES = 64 * 1024;
const CAN_DISABLE_AMBIENT_PROXY = Bun.semver.order(Bun.version, "1.4.5") >= 0;

export function createOmpBoundaryClassifier(_context: RuntimeContext, measureUsage = false): BoundaryClassifier {
  return async (input) => {
    let reply: OllamaReply | undefined;
    let classification: BoundaryClassificationResult | undefined;

    try {
      if (!CAN_DISABLE_AMBIENT_PROXY &&
        (process.env.http_proxy || process.env.HTTP_PROXY || process.env.all_proxy || process.env.ALL_PROXY)
      ) {
        return undefined;
      }

      reply = await generateWithDeadline(boundaryClassificationPrompt(input));
      if (reply?.done === true && typeof reply.response === "string") {
        classification = parseBoundaryClassification(reply.response);
      }
      return classification;
    } catch {
      return undefined;
    } finally {
      if (measureUsage) {
        try {
          recordClassifierUsage(
            usageFeatureFor(input.action),
            classification ? "classified" : "unavailable",
            `ollama/${OLLAMA_MODEL}`,
            reportedTokens(reply),
          );
        } catch {
          // Optional accounting must not change the classification.
        }
      }
    }
  };
}

async function generateWithDeadline(prompt: string): Promise<OllamaReply | undefined> {
  const controller = new AbortController();
  const { promise: deadline, resolve: finishDeadline } = Promise.withResolvers<undefined>();
  const timer = setTimeout(() => {
    controller.abort();
    finishDeadline(undefined);
  }, GENERATION_DEADLINE_MS);
  timer.unref?.();

  try {
    return await Promise.race([generate(prompt, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function generate(prompt: string, signal: AbortSignal): Promise<OllamaReply | undefined> {
  const response = await fetch(OLLAMA_GENERATE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // Bun's explicit proxy bypass was added before the bundled types supported it.
    proxy: false as unknown as string,
    redirect: "error",
    keepalive: false,
    signal,
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      prompt,
      format: "json",
      stream: false,
      think: false,
      options: { seed: 0, temperature: 0, num_predict: 256 },
    }),
  });
  if (response.status !== 200 || !response.body) return undefined;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let replyBytes = 0;
  let replyText = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;

      replyBytes += chunk.value.byteLength;
      if (replyBytes > MAX_REPLY_BYTES) return undefined;

      replyText += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }

  const reply: unknown = JSON.parse(replyText + decoder.decode());
  if (typeof reply !== "object" || reply === null || Array.isArray(reply)) return undefined;

  return reply as OllamaReply;
}

function reportedTokens(reply: OllamaReply | undefined): ReportedTokens | undefined {
  if (!reply) return undefined;

  const input = tokenCount(reply.prompt_eval_count);
  const output = tokenCount(reply.eval_count);
  if (input === undefined && output === undefined) return undefined;

  const tokens: ReportedTokens = {};
  if (input !== undefined) tokens.input = input;
  if (output !== undefined) tokens.output = output;
  return tokens;
}

function tokenCount(count: unknown): number | undefined {
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return undefined;

  return count;
}
