import { relative } from "node:path";

import type { GitHubWrite } from "../github/write.ts";
import type { BoundaryRule, BoundaryRuleSource } from "./policy.ts";

const SUBJECT_ACTIONS = [
  "GitHub issue creation", "GitHub issue update",
  "GitHub pull request creation", "GitHub pull request update",
];
const TARGET_ACTIONS = [...SUBJECT_ACTIONS, "GitHub API write", "git push"];
const FILE_ACTIONS = ["file write", "file edit"];
const RULE_KEYS: Record<string, true> = { kind: true, field: true, action: true, pattern: true, source: true };
const WORD = /^[\p{L}\p{N}_]+$/u;

function compileRule(rule: BoundaryRuleSource): BoundaryRule {
  if (!rule || Object.keys(rule).some((key) => !Object.hasOwn(RULE_KEYS, key)) ||
      (rule.kind !== "include" && rule.kind !== "exclude") ||
      (rule.source !== undefined && rule.source !== "user-reviewed")) {
    throw new Error("invalid boundary rule");
  }

  const { field, kind, pattern, action } = rule;
  if (typeof pattern !== "string" || !pattern || pattern.length > 512 || pattern.trim() !== pattern || /\p{Cc}/u.test(pattern)) {
    throw new Error("invalid rule pattern");
  }

  let actions = TARGET_ACTIONS;
  if (field === "path") {
    actions = FILE_ACTIONS;
    if (pattern.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new Error("path rules require an exact checkout-relative file path");
    }
  } else if (field === "topic") {
    actions = SUBJECT_ACTIONS;
    if (kind !== "exclude" || !WORD.test(pattern)) {
      throw new Error("topic rules can only exclude a single word");
    }
  } else if (field !== undefined && field !== "target") {
    throw new Error("unknown boundary rule field");
  }

  if (action !== undefined && !actions.includes(action)) {
    throw new Error("unsupported action for boundary rule");
  }

  return Object.freeze({ kind, field, action, pattern, source: "user-reviewed" });
}

export function compileRules(rules: readonly BoundaryRuleSource[] | undefined): readonly BoundaryRule[] {
  if (rules === undefined) return Object.freeze([]);
  if (!Array.isArray(rules) || rules.length > 128) {
    throw new Error("expected at most 128 boundary rules");
  }

  return Object.freeze(rules.map(compileRule));
}

export function repositoryRule(rules: readonly BoundaryRule[], write: GitHubWrite): BoundaryRule["kind"] | undefined {
  let included = false;
  let words: Set<string> | undefined;
  for (const rule of rules) {
    if (rule.action && rule.action !== write.action) continue;
    if (rule.field === "path") continue;

    if (rule.field === "topic") {
      if (!write.title && !write.body) continue;

      words ??= new Set(`${write.title ?? ""}\n${write.body ?? ""}`.toLowerCase().split(/[^\p{L}\p{N}_]+/u));
      if (words.has(rule.pattern.toLowerCase())) return "exclude";
      continue;
    }

    if (rule.pattern.toLowerCase() !== write.target) continue;
    if (rule.kind === "exclude") return "exclude";

    included = true;
  }
  return included ? "include" : undefined;
}

export function fileRule(rules: readonly BoundaryRule[], action: string, root: string, targets: string[]): BoundaryRule["kind"] | undefined {
  let allIncluded = true;
  for (const target of targets) {
    const path = relative(root, target);
    let included = false;
    for (const rule of rules) {
      if (rule.field !== "path" || rule.pattern !== path) continue;
      if (rule.action && rule.action !== action) continue;
      if (rule.kind === "exclude") return "exclude";

      included = true;
    }
    allIncluded &&= included;
  }
  return allIncluded ? "include" : undefined;
}
