import { confirmationForm, type RepositoryMutationHandoff } from "../guard/ask.ts";
import type { ToolResultEvent } from "./contract.ts";
import {
  approvedExternalQuestion,
  confirmationAnswer,
  externalConfirmationQuestionId,
  isApprovedConfirmation,
  isApprovedExternalConfirmation,
  isEquivalentIssueCreationApproval,
  submittedConfirmationQuestion,
} from "../guard/approved-confirmation.ts";
import { confirmationQuestionId } from "../guard/confirmation-question.ts";

export type AuthorizationResult = "authorized" | "missing" | "mismatched" | "rejected" | "unsupported";
type AuthorizationHandoff = Extract<RepositoryMutationHandoff, { decision: "ask" }>;

export class AuthorizationState {
  #pending: {
    key: string;
    question: string;
    questionId: string;
    identity?: string;
    handoff?: AuthorizationHandoff;
  } | undefined;
  #authorized: { key: string; identity?: string; handoff?: AuthorizationHandoff } | undefined;
  #rejectedKey: string | undefined;
  #mismatchedKey: string | undefined;
  #unsupportedKey: string | undefined;
  #externalQuestion: string | undefined;
  #checkoutRoot: string | undefined;
  #currentRepository: string | null | undefined;

  get hasLiveState(): boolean {
    return this.#pending !== undefined || this.#authorized !== undefined ||
      this.#rejectedKey !== undefined || this.#mismatchedKey !== undefined ||
      this.#unsupportedKey !== undefined || this.#externalQuestion !== undefined;
  }

  resetFor(checkoutRoot: string, currentRepository?: string | null): void {
    const changedCheckout = this.#checkoutRoot !== undefined && this.#checkoutRoot !== checkoutRoot;
    // An unreported origin is not evidence that a previously observed origin changed.
    const changedRepository = currentRepository !== undefined && this.#currentRepository !== undefined &&
      this.#currentRepository !== currentRepository;
    this.#checkoutRoot = checkoutRoot;
    if (changedCheckout || currentRepository !== undefined) {
      this.#currentRepository = currentRepository;
    }

    if (!changedCheckout && !changedRepository) {
      return;
    }

    this.#pending = undefined;
    this.#authorized = undefined;
    this.#rejectedKey = undefined;
    this.#mismatchedKey = undefined;
    this.#unsupportedKey = undefined;
    this.#externalQuestion = undefined;
  }

  record(event: ToolResultEvent, { acceptLegacyApproval = true } = {}): void {
    if (event.toolName !== "ask") return;

    const pending = this.#pending;
    if (pending && event.input.html === confirmationForm(pending.question, pending.questionId)) {
      this.#pending = undefined;
      if (!event.isError && isApprovedConfirmation(event.input, event.details, pending.question, pending.questionId)) {
        this.#authorized = { key: pending.key, identity: pending.identity, handoff: pending.handoff };
      } else if (!event.isError && confirmationAnswer(event.details, pending.questionId) === "Reject") {
        this.#rejectedKey = pending.key;
      } else {
        this.#unsupportedKey = pending.key;
      }
      return;
    }
    if (event.isError || !acceptLegacyApproval) return;

    const externalQuestion = approvedExternalQuestion(event.input, event.details);
    const submittedQuestion =
      (pending && submittedConfirmationQuestion(event.input, pending.questionId)) ??
      submittedConfirmationQuestion(event.input, externalConfirmationQuestionId);
    if (!pending) {
      if (externalQuestion) this.#externalQuestion = externalQuestion;
      return;
    }
    const externalApprovalMatches =
      externalQuestion && isApprovedExternalConfirmation(event.input, event.details, pending.question);
    if (submittedQuestion !== pending.question && !externalApprovalMatches) {
      if (submittedQuestion !== undefined || externalQuestion !== undefined) {
        this.#pending = undefined;
        this.#mismatchedKey = pending.key;
      }
      return;
    }

    this.#pending = undefined;
    if (externalApprovalMatches) {
      this.#externalQuestion = externalQuestion;
    } else {
      this.#rejectedKey = pending.key;
    }
  }

  artifact(identity: string): AuthorizationHandoff | undefined {
    if (this.#pending?.identity === identity) return this.#pending.handoff;
    if (this.#authorized?.identity === identity) return this.#authorized.handoff;
    return undefined;
  }

  consume(key: string): AuthorizationResult {
    const authorized = this.#authorized;
    if (authorized?.key === key) {
      this.#authorized = undefined;
      this.#pending = undefined;
      return "authorized";
    }
    if (authorized) {
      if (authorized.handoff?.category !== "release") {
        this.#authorized = undefined;
      } else if (this.#rejectedKey === key) {
        return "rejected";
      }
      return "mismatched";
    }

    const mismatchedKey = this.#mismatchedKey;
    this.#mismatchedKey = undefined;
    if (mismatchedKey === key) return "mismatched";
    const unsupportedKey = this.#unsupportedKey;
    this.#unsupportedKey = undefined;
    if (unsupportedKey === key) return "unsupported";
    const rejectedKey = this.#rejectedKey;
    if (rejectedKey === key) return "rejected";
    this.#rejectedKey = undefined;
    return "missing";
  }

  consumeExternal(question: string): boolean {
    if (!this.#externalQuestion) return false;
    const storedEnd = this.#externalQuestion.indexOf("\n");
    const expectedEnd = question.indexOf("\n");
    if (
      this.#externalQuestion.slice(0, storedEnd < 0 ? this.#externalQuestion.length : storedEnd) !==
      question.slice(0, expectedEnd < 0 ? question.length : expectedEnd) &&
      !isEquivalentIssueCreationApproval(this.#externalQuestion, question)
    ) return false;
    const storedDetails = this.#externalQuestion
      .split("\n")
      .slice(1)
      .filter((line) => !line.startsWith("Current repository:") && !line.startsWith("Target repository:"));
    const expectedDetails = question
      .split("\n")
      .slice(1)
      .filter((line) => !line.startsWith("Current repository:") && !line.startsWith("Target repository:"));
    if (storedDetails.join("\n") !== expectedDetails.join("\n") &&
      !isEquivalentIssueCreationApproval(this.#externalQuestion, question)) return false;
    this.#pending = undefined;
    this.#externalQuestion = undefined;
    return true;
  }

  begin(
    key: string,
    question: string,
    identity?: string,
    handoff?: AuthorizationHandoff,
    questionId = confirmationQuestionId,
  ): boolean {
    if (this.#pending) {
      return false;
    }

    this.#rejectedKey = undefined;
    this.#mismatchedKey = undefined;
    this.#unsupportedKey = undefined;
    this.#pending = { key, question, questionId, identity, handoff };
    return true;
  }

  cancelPending(key: string): void {
    if (this.#pending?.key === key) {
      this.#pending = undefined;
    }
  }
}
