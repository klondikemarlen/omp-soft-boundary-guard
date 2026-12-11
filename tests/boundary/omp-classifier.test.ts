import { afterEach, expect, mock, spyOn, test, vi } from "bun:test";

import { createOmpBoundaryClassifier } from "../../boundary/omp-classifier.ts";
import type { CompiledBoundaryPolicy } from "../../boundary/policy.ts";
import * as localUsage from "../../usage/local-usage.ts";

const policy: CompiledBoundaryPolicy = {
  version: 1,
  name: "work",
  positive: ["source"],
  negative: ["production"],
  behavior: { mode: "ask-on-boundary-crossing", uncertain: "ask-or-allow-by-risk", failure: "allow-and-record" },
  rules: [],
  sourceFingerprint: "test",
};

const outsidePolicy = { classification: "outside", risk: "high", reason: "production destination" } as const;
const completedGeneration = { model: "qwen3:1.7b", done: true, response: JSON.stringify(outsidePolicy) };

afterEach(() => {
  mock.restore();
  vi.useRealTimers();
});

test("when the context offers a configured model, the classifier still sends one deterministic request directly to Ollama", async () => {
  // Arrange
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(completedGeneration));
  const classifier = createOmpBoundaryClassifier({
    models: {
      resolve() {
        throw new Error("Do not resolve the OMP model for local classification");
      },
    },
  });

  // Act
  await classifier({ policy, action: "file edit", target: "/private/production" });

  // Assert
  const requests = fetchSpy.mock.calls.map(([url, request]) => [
    url,
    { ...request, body: JSON.parse(request?.body as string) },
  ]);
  expect(requests).toEqual([[
    "http://127.0.0.1:11434/api/generate",
    expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      proxy: false,
      redirect: "error",
      keepalive: false,
      body: {
        model: "qwen3:1.7b",
        prompt: expect.stringContaining('"target":"/private/production"'),
        format: "json",
        stream: false,
        think: false,
        options: { seed: 0, temperature: 0, num_predict: 256 },
      },
    }),
  ]]);
});

test("when Ollama returns a valid classification with reported counts, the observation preserves an explicit zero and leaves cache unknown", async () => {
  // Arrange
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    ...completedGeneration,
    prompt_eval_count: 85,
    eval_count: 0,
  }));
  const recordClassifierUsageSpy = spyOn(localUsage, "recordClassifierUsage").mockImplementation(() => {});
  const classifier = createOmpBoundaryClassifier({}, true);

  // Act
  await classifier({ policy, action: "file edit", target: "/private/production" });

  // Assert
  expect(recordClassifierUsageSpy.mock.calls).toEqual([
    ["file edit", "classified", "ollama/qwen3:1.7b", { input: 85, output: 0 }],
  ]);
});

test("when Ollama generates malformed classification JSON, usage keeps measured tokens without persisting the generated text or raw action", async () => {
  // Arrange
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    ...completedGeneration,
    response: "invalid output containing a private path",
    prompt_eval_count: 64,
    eval_count: "not a token count",
  }));
  const recordClassifierUsageSpy = spyOn(localUsage, "recordClassifierUsage").mockImplementation(() => {});
  const classifier = createOmpBoundaryClassifier({}, true);

  // Act
  await classifier({ policy, action: "unrecognized action containing a private path" });

  // Assert
  expect(recordClassifierUsageSpy.mock.calls).toEqual([["other calls", "unavailable", "ollama/qwen3:1.7b", { input: 64 }]]);
});

test("when the local model is missing, the classifier does not retry or pull it", async () => {
  // Arrange
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    error: "model 'qwen3:1.7b' not found",
  }, { status: 404 }));
  const classifier = createOmpBoundaryClassifier({});

  // Act
  await classifier({ policy, action: "GitHub pull request update" });

  // Assert
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

test("when the daemon cannot be reached, the invocation is unavailable with unknown tokens", async () => {
  // Arrange
  spyOn(globalThis, "fetch").mockRejectedValue(new Error("connection refused"));
  const recordClassifierUsageSpy = spyOn(localUsage, "recordClassifierUsage").mockImplementation(() => {});
  const classifier = createOmpBoundaryClassifier({}, true);

  // Act
  await classifier({ policy, action: "git push" });

  // Assert
  expect(recordClassifierUsageSpy.mock.calls).toEqual([["git push", "unavailable", "ollama/qwen3:1.7b", undefined]]);
});

test("when the Ollama reply body stalls after its headers, the deadline cancels the request", async () => {
  // Arrange
  vi.useFakeTimers();
  const { promise: stalledReplyController, resolve } = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const stalledReply = new Response(new ReadableStream<Uint8Array>({ start: resolve }));
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(stalledReply);
  const classifier = createOmpBoundaryClassifier({});
  const replyController = await stalledReplyController;

  // Act
  const pending = classifier({ policy, action: "file write" });
  const signal = fetchSpy.mock.calls[0]?.[1]?.signal;
  signal?.addEventListener("abort", () => replyController.error(signal.reason), { once: true });
  await Promise.resolve();
  vi.advanceTimersByTime(4_000);
  await pending;

  // Assert
  expect(signal?.aborted).toBe(true);
});

test("when the daemon has not responded by the deadline, exactly one observation is recorded with unknown tokens", async () => {
  // Arrange
  vi.useFakeTimers();
  const { promise: pendingReply } = Promise.withResolvers<Response>();
  spyOn(globalThis, "fetch").mockReturnValue(pendingReply);
  const recordClassifierUsageSpy = spyOn(localUsage, "recordClassifierUsage").mockImplementation(() => {});
  const classifier = createOmpBoundaryClassifier({}, true);

  // Act
  const pending = classifier({ policy, action: "file write" });
  vi.advanceTimersByTime(4_000);
  await pending;

  // Assert
  expect(recordClassifierUsageSpy.mock.calls).toEqual([["file write", "unavailable", "ollama/qwen3:1.7b", undefined]]);
});

test("when usage accounting throws, a valid local classification still reaches the caller", async () => {
  // Arrange
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json(completedGeneration));
  spyOn(localUsage, "recordClassifierUsage").mockImplementation(() => {
    throw new Error("local accounting unavailable");
  });
  const classifier = createOmpBoundaryClassifier({}, true);

  // Act
  const result = await classifier({ policy, action: "file edit" });

  // Assert
  expect(result).toEqual(outsidePolicy);
});

test("when usage measurement is not enabled, local classification does not access accounting", async () => {
  // Arrange
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json(completedGeneration));
  const recordClassifierUsageSpy = spyOn(localUsage, "recordClassifierUsage").mockImplementation(() => {});
  const classifier = createOmpBoundaryClassifier({});

  // Act
  await classifier({ policy, action: "file edit" });

  // Assert
  expect(recordClassifierUsageSpy).not.toHaveBeenCalled();
});
