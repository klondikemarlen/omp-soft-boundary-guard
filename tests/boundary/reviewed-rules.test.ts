import { expect, test } from "bun:test";

import {
  activateReviewedPolicy,
  boundaryClassificationPrompt,
  compileBoundaryPolicy,
  createPolicyState,
  loadReviewedPolicy,
  promoteReviewedRule,
  reviewPolicy,
} from "../../index.ts";

const source = { name: "Documentation", positive: "manual", negative: "payroll" };
const rule = { kind: "exclude", field: "topic", pattern: "salary" } as const;

test("when a rule changes after review, the environment policy stays inactive", () => {
  // Arrange
  const fingerprint = compileBoundaryPolicy({ ...source, rules: [rule] }).sourceFingerprint;
  const edited = { ...source, rules: [{ ...rule, pattern: "benefits" }] };

  // Act
  const active = loadReviewedPolicy({
    OMP_SOFT_BOUNDARY_POLICY: JSON.stringify(edited),
    OMP_SOFT_BOUNDARY_POLICY_REVIEWED: fingerprint,
  });

  // Assert
  expect(active).toBeUndefined();
});

test("when a reviewed rule is promoted, its new fingerprint covers the saved policy", () => {
  // Arrange
  const state = activateReviewedPolicy(reviewPolicy(createPolicyState(source)));

  // Act
  const promoted = promoteReviewedRule(state, { ...rule, source: "user-reviewed" }, true);
  const loaded = loadReviewedPolicy({
    OMP_SOFT_BOUNDARY_POLICY: JSON.stringify(promoted.source),
    OMP_SOFT_BOUNDARY_POLICY_REVIEWED: promoted.reviewedFingerprint,
  });

  // Assert
  expect(loaded?.rules).toEqual([{ ...rule, source: "user-reviewed" }]);
});

test("when the rule source changes between review and activation, activation requires another review", () => {
  // Arrange
  const rules = [rule];
  const reviewed = reviewPolicy(createPolicyState({ ...source, rules }));
  rules.pop();

  // Act / Assert
  expect(() => activateReviewedPolicy(reviewed)).toThrow("requires review");
});

test.each([
  { ...rule, kind: "include" },
  { ...rule, field: "path", pattern: "../other/file" },
  { ...rule, pattern: "salary.*" },
  { ...rule, action: "git push" },
  { ...rule, actoin: "GitHub issue creation" },
  { ...rule, field: "unknown" },
])("when a rule has unsupported scope %j, compilation rejects it rather than broadening it", (invalid) => {
  // Arrange
  const policy = { ...source, rules: [invalid as never] };

  // Act / Assert
  expect(() => compileBoundaryPolicy(policy)).toThrow();
});

test("when an unmatched write needs interpretation, the model does not receive unrelated rule text", () => {
  // Arrange
  const policy = compileBoundaryPolicy({ ...source, rules: [rule] });

  // Act
  const prompt = boundaryClassificationPrompt({ policy, action: "GitHub issue creation" });

  // Assert
  expect(prompt).not.toContain(rule.pattern);
});
