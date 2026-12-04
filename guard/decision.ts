import type { GitHubWrite } from "../github/write.ts";

export type GuardDecision =
  | { allow: true }
  | { allow: false; action: GitHubWrite["action"]; target: string; reason: string };

export function guardDecision(
  write: GitHubWrite | undefined,
  // null means no checkout; undefined means the invoking repository is unknown.
  currentRepository?: string | null,
  defaultRepository = currentRepository,
): GuardDecision {
  if (!write || write.targetUnresolved || currentRepository === undefined) return { allow: true };
  const target = write.target ?? defaultRepository;
  if (!target) return { allow: true };

  if (currentRepository === null) {
    if (write.action === "git push") return { allow: true };
    return { action: write.action, allow: false, target, reason: "there is no invoking checkout" };
  }

  return target === currentRepository
    ? { allow: true }
    : { action: write.action, allow: false, target, reason: `the target differs from the current checkout (${currentRepository})` };
}
