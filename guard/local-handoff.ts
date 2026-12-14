import type { BoundaryRule } from "../boundary/policy.ts";
import { fileRule } from "../boundary/rules.ts";
import { currentCheckoutRoot } from "../git/current-checkout.ts";
import type { ToolCallEvent } from "../extension/contract.ts";
import { askHandoff, type RepositoryMutationHandoff } from "./ask.ts";
import { localMutation } from "./local-mutation.ts";

export function localHandoff(event: ToolCallEvent, cwd: string, rules?: readonly BoundaryRule[]): RepositoryMutationHandoff | undefined {
  const checkPaths = (event.toolName === "write" || event.toolName === "edit") && rules?.some((rule) => rule.field === "path");
  const mutation = localMutation(event, cwd, checkPaths);
  if (!mutation) return undefined;
  if (!mutation.internal) {
    return askHandoff(mutation.action, mutation.targets.join(", "), event, mutation.boundary, "local");
  }

  const root = currentCheckoutRoot(cwd);
  if (!root || !rules) return undefined;

  const rule = fileRule(rules, mutation.action, root, mutation.targets);
  if (!rule) return undefined;

  return { decision: "allow", action: mutation.action, target: mutation.targets.join(", "), rule };
}
