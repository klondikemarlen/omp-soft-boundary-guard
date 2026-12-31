import type { AdvisoryRecorder } from "../boundary/advisory.ts";
import type { BoundaryClassifier, BoundaryClassificationResult } from "../boundary/classifier.ts";
import { createOmpBoundaryClassifier } from "../boundary/omp-classifier.ts";
import { isActiveBoundaryPolicy, type ActiveBoundaryPolicy } from "../boundary/policy.ts";
import type { ExtensionAPI, HookContext, ToolCallEvent, ToolCallResult, ToolCallVeto, ToolInput } from "./contract.ts";
import { AuthorizationState } from "./authorization-state.ts";
import { checkoutOriginRepository, currentCheckoutRoot } from "../git/current-checkout.ts";
import { retryIdentity } from "../guard/authorization-key.ts";
import { externalConfirmationQuestionId, submittedConfirmationQuestion } from "../guard/approved-confirmation.ts";
import { askHandoff, type RepositoryMutationHandoff } from "../guard/ask.ts";
import type { BoundaryCategory } from "../guard/confirmation-question.ts";
import { githubHandoff } from "../guard/github-handoff.ts";
import { repositoryMutationHandoff } from "../guard/handoff.ts";
import { recordClassifierUsage, recordUsage, usageFeatureFor } from "../usage/local-usage.ts";

export type BoundaryGuardOptions = {
  enforce?: boolean | "github";
  policy?: ActiveBoundaryPolicy;
  classifier?: BoundaryClassifier;
  localClassifier?: boolean;
  recorder?: AdvisoryRecorder;
  measureUsage?: boolean;
};

type AllowedHandoff = Extract<RepositoryMutationHandoff, { decision: "allow" }>;
type AskHandoff = Extract<RepositoryMutationHandoff, { decision: "ask" }>;

function shouldEnforceConfirmation(
  enforce: BoundaryGuardOptions["enforce"],
  handoff: RepositoryMutationHandoff,
): boolean {
  return handoff.decision === "ask" &&
    (enforce === true || (enforce === "github" && handoff.category === "github"));
}

function policyCategory(action: string): BoundaryCategory {
  if (action === "release/deploy") return "release";
  if (action === "git push") return "git";
  if (action.startsWith("GitHub")) return "github";
  return "local";
}

function policyAskHandoff(
  handoff: AllowedHandoff,
  event: { toolName: string; input: Record<string, unknown> },
  cwd: string,
): AskHandoff {
  const action = handoff.action ?? "write";
  const target = handoff.target ?? "unresolved target";
  return askHandoff(action, target, event, cwd, policyCategory(action), handoff.currentRepository);
}

function reportedCurrentRepository(handoff: RepositoryMutationHandoff): string | null | undefined {
  if (handoff.decision === "ask" && handoff.category === "local") {
    return undefined;
  }
  if (!("currentRepository" in handoff)) {
    return undefined;
  }

  return handoff.currentRepository ?? null;
}

function reusableHandoff(
  authorization: AuthorizationState,
  identity: string,
  handoff: AskHandoff,
): AskHandoff | undefined {
  const cached = authorization.artifact(identity);
  return cached?.fingerprint === handoff.fingerprint ? cached : undefined;
}

async function classify(
  classifier: BoundaryClassifier,
  policy: ActiveBoundaryPolicy,
  handoff: AllowedHandoff,
  input: Record<string, unknown>,
): Promise<BoundaryClassificationResult | undefined> {
  try {
    return await classifier({
      policy,
      action: handoff.action!,
      currentRepository: handoff.currentRepository,
      target: handoff.target,
      command: typeof input.command === "string" ? input.command : undefined,
    });
  } catch {
    return undefined;
  }
}

function applyClassification(
  classification: BoundaryClassificationResult | undefined,
  handoff: AllowedHandoff,
  event: ToolCallEvent,
  context: HookContext,
  options: BoundaryGuardOptions,
): AllowedHandoff | AskHandoff {
  const result = classification ?? {
    classification: "uncertain" as const,
    risk: "low" as const,
    reason: "boundary classifier unavailable",
  };
  const needsWarning = result.classification === "outside" || result.risk !== "low";
  const enforcePolicy = options.enforce === true;
  const outcome = needsWarning && context.hasUI && enforcePolicy ? "asked" : "allowed";
  recordClassification(options.recorder, handoff, result, outcome);

  if (!classification) console.warn(`Soft boundary fail-open: classifier unavailable for ${handoff.action}.`);
  if (!needsWarning) return handoff;
  if (enforcePolicy) return policyAskHandoff(handoff, event, context.cwd);

  if (handoff.rule === "exclude") {
    console.warn(`Soft boundary warning: reviewed policy excludes ${handoff.action} targeting ${handoff.target}. The operation will proceed.`);
  } else {
    console.warn(warningFor(handoff));
  }
  return handoff;
}

function recordClassification(
  recorder: AdvisoryRecorder | undefined,
  handoff: AllowedHandoff,
  result: BoundaryClassificationResult,
  outcome: "allowed" | "asked",
): void {
  try {
    recorder?.record({
      action: handoff.action!,
      target: handoff.target,
      ...result,
      outcome,
    });
  } catch {
    // Advisory recording must not change the write decision.
  }
}

function recordGuardFailure(recorder: AdvisoryRecorder | undefined, event: { toolName: string }): void {
  try {
    console.warn(`Soft boundary fail-open: guard unavailable for ${event.toolName}.`);
    recorder?.record({
      action: event.toolName,
      classification: "uncertain",
      risk: "low",
      reason: "boundary guard unavailable",
      outcome: "allowed",
    });
  } catch {
    // Fail-open reporting is best effort.
  }
}

function warningFor(handoff: RepositoryMutationHandoff): string {
  return `Soft boundary warning: ${handoff.action ?? "write"} targets ${handoff.target ?? "unresolved target"}. The operation will proceed.`;
}

function confirmationReason(handoff: AskHandoff, event: { input: Record<string, unknown> }): string {
  if (handoff.category !== "release") {
    return `Blocked ${handoff.action} targeting ${handoff.target}: confirmation is required.`;
  }
  return `Blocked ${handoff.action} targeting ${handoff.target}: confirmation is required. Command: ${event.input.command ?? "unavailable"}.`;
}

function inputResult(input: ToolInput | undefined): ToolCallResult {
  return input ? { input } : undefined;
}

function requestConfirmation(
  authorization: AuthorizationState,
  pi: ExtensionAPI,
  handoff: AskHandoff,
  event: { toolName: string; input: Record<string, unknown> },
  identity: string,
): ToolCallVeto | undefined {
  const reason = confirmationReason(handoff, event);
  const authorizationResult = authorization.consume(handoff.fingerprint);
  if (authorizationResult === "authorized") return undefined;
  if (authorizationResult === "rejected") {
    return { block: true, reason: `${reason} The previous confirmation was not approved; no duplicate confirmation was requested.` };
  }

  const question = handoff.question;
  if (authorization.consumeExternal(question)) return undefined;

  const authorizationDetail = authorizationResult === "unsupported"
    ? " The previous Ask result was cancelled, failed, timed out, or unsupported; no approval was recorded. A new confirmation is required."
    : authorizationResult === "mismatched"
      ? " An approval exists but does not match this exact retry."
      : " No matching approval was recorded.";
  if (!authorization.begin(handoff.fingerprint, question, identity, handoff, handoff.questionId)) {
    return {
      block: true,
      reason: `${reason}${authorizationDetail} A confirmation is already pending. Call the ask tool with the exact previously requested HTML payload and wait for its result before retrying. If the host cannot accept HTML Ask forms or return named answers, stop and report the unsupported Ask contract; do not retry the mutation or substitute an approval.`,
    };
  }

  try {
    pi.sendUserMessage(
      `Call the ask tool now with this exact payload: ${JSON.stringify(handoff.ask)}. If approved, retry exactly the blocked ${handoff.action}; otherwise stop.`,
      { deliverAs: "steer" },
    );
  } catch (error) {
    authorization.cancelPending(handoff.fingerprint);
    throw error;
  }

  return { block: true, reason: `${reason}${authorizationDetail} OMP ask confirmation requested.` };
}

export function createRepositoryBoundaryGuard(options: BoundaryGuardOptions = {}): (pi: ExtensionAPI) => void {
  return (pi) => {
    const authorization = new AuthorizationState();
    const enforceRepositoryBoundary = options.enforce === true || options.enforce === "github";
    const useFinalToolCall = enforceRepositoryBoundary && pi.supportsFinalToolCall === true;
    let lastObservedCwd: string | undefined;
    let reportedDisabledClassifier = false;

    async function reviewWrite(policy: ActiveBoundaryPolicy, handoff: AllowedHandoff, event: ToolCallEvent, context: HookContext) {
      if (handoff.rule) {
        if (options.measureUsage) {
          recordClassifierUsage(usageFeatureFor(handoff.action), "skipped", "none");
        }

        const result: BoundaryClassificationResult = handoff.rule === "exclude"
          ? { classification: "outside", risk: "high", reason: "reviewed exclusion" }
          : { classification: "inside", risk: "low", reason: "reviewed permission" };
        return applyClassification(result, handoff, event, context, options);
      }

      const customClassifier = context.boundaryClassifier ?? options.classifier;
      let classifier = customClassifier;
      if (!classifier && options.localClassifier) {
        classifier = createOmpBoundaryClassifier(context, options.measureUsage);
      }

      if (!classifier) {
        if (options.measureUsage) {
          recordClassifierUsage(usageFeatureFor(handoff.action), "skipped", "none");
        }
        if (!reportedDisabledClassifier) {
          console.warn("Soft boundary: reviewed policy classification is off. Enable OMP_SOFT_BOUNDARY_CLASSIFIER=local for local advisory checks. Deterministic checks remain active.");
          reportedDisabledClassifier = true;
        }
        return handoff;
      }

      const classification = await classify(classifier, policy, handoff, event.input);
      if (customClassifier && options.measureUsage) {
        recordClassifierUsage(usageFeatureFor(handoff.action), classification ? "classified" : "unavailable", "custom");
      }
      return applyClassification(classification, handoff, event, context, options);
    }

    pi.on("tool_result", (event) => {
      if (enforceRepositoryBoundary) {
        authorization.record(event, { acceptLegacyApproval: !useFinalToolCall });
      }
    });

    async function checkToolCall(event: ToolCallEvent, context: HookContext, masked = false): Promise<ToolCallResult> {
      let revisedInput: ToolInput | undefined;
      try {
        const configuredPolicy = context.boundaryPolicy ?? options.policy;
        const activePolicy = isActiveBoundaryPolicy(configuredPolicy) ? configuredPolicy : undefined;
        const resolvedHandoff = repositoryMutationHandoff(event, context.cwd, activePolicy?.rules);
        revisedInput = resolvedHandoff.input;
        if (options.measureUsage) {
          const action = resolvedHandoff.action;
          const feature = event.toolName === "github" && action === "GitHub pull request update"
            ? "native PR update"
            : usageFeatureFor(action);
          recordUsage(feature);
        }

        let checkoutRoot: string | undefined;
        if (enforceRepositoryBoundary && !shouldEnforceConfirmation(options.enforce, resolvedHandoff)) {
          const mayAffectLiveState = authorization.hasLiveState &&
            (resolvedHandoff.action !== undefined || context.cwd !== lastObservedCwd);
          const isExternalAsk = !useFinalToolCall && event.toolName === "ask" &&
            submittedConfirmationQuestion(event.input, externalConfirmationQuestionId) !== undefined;
          if (mayAffectLiveState || isExternalAsk) {
            const observedRoot = currentCheckoutRoot(context.cwd);
            checkoutRoot = observedRoot ?? context.cwd;
            let currentRepository = reportedCurrentRepository(resolvedHandoff);
            if (isExternalAsk && observedRoot !== undefined) {
              currentRepository = checkoutOriginRepository(observedRoot) ?? null;
            }
            authorization.resetFor(checkoutRoot, currentRepository);
            lastObservedCwd = context.cwd;
          }
        }

        if (useFinalToolCall) {
          if (masked && resolvedHandoff.action !== undefined &&
            (options.enforce === true || policyCategory(resolvedHandoff.action) === "github")) {
            return {
              block: true,
              reason: "Repository boundary cannot verify the final write with masked named secrets. Keep secrets out of the tool arguments and retry.",
            };
          }
          if (revisedInput) {
            return {
              block: true,
              reason: "Repository boundary cannot pin the final GitHub device write. Supply an explicit repo in the request and retry.",
            };
          }
        }

        if (resolvedHandoff.decision === "block") {
          if (enforceRepositoryBoundary) {
            return { block: true, reason: resolvedHandoff.reason };
          }
          console.warn(`Soft boundary warning: ${resolvedHandoff.reason} The operation will proceed.`);
          return undefined;
        }

        let handoff = resolvedHandoff;

        if (
          handoff.decision === "allow" &&
          handoff.action !== undefined &&
          handoff.action !== "release/deploy" &&
          activePolicy
        ) {
          handoff = await reviewWrite(activePolicy, handoff, event, context);
        }

        if (handoff.decision === "allow") {
          if (handoff.action === "GitHub issue creation" && (!handoff.currentRepository || !handoff.target)) {
            console.warn("Soft boundary fail-open: issue destination or invoking repository unresolved.");
          }
          return inputResult(revisedInput);
        }
        if (!shouldEnforceConfirmation(options.enforce, handoff)) {
          console.warn(warningFor(handoff));
          return inputResult(revisedInput);
        }
        checkoutRoot ??= currentCheckoutRoot(context.cwd) ?? context.cwd;
        authorization.resetFor(checkoutRoot, reportedCurrentRepository(resolvedHandoff));
        lastObservedCwd = context.cwd;

        if (!context.hasUI) {
          if (useFinalToolCall) {
            return { block: true, reason: `${confirmationReason(handoff, event)} Approval UI is unavailable.` };
          }
          console.warn(`Soft boundary fail-open: approval UI unavailable for ${handoff.action} targeting ${handoff.target}.`);

          return inputResult(revisedInput);
        }

        const identity = retryIdentity(event.toolName, event.input, context.cwd);
        const cachedHandoff = reusableHandoff(authorization, identity, handoff);
        return requestConfirmation(authorization, pi, cachedHandoff ?? handoff, event, identity) ?? inputResult(revisedInput);
      } catch (error) {
        if (useFinalToolCall) throw error;

        recordGuardFailure(options.recorder, event);
        return inputResult(revisedInput);
      }
    }

    if (!useFinalToolCall) {
      pi.on("tool_call", checkToolCall);
      return;
    }

    // Pin implicit device destinations while the host still allows input changes.
    pi.on("tool_call", (event, context) => {
      if (event.toolName !== "write" || event.input.path !== "xd://github") return undefined;

      return inputResult(githubHandoff(event, context.cwd).input);
    });

    pi.on("tool_call_final", async (event, context) => {
      const result = await checkToolCall(event, context, event.masked);
      return result && "block" in result ? result : undefined;
    });
  };
}
