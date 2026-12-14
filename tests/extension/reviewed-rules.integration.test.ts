import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { rmSync, symlinkSync } from "node:fs";

import {
  activateReviewedPolicy,
  AdvisoryRecorder,
  type BoundaryRuleSource,
  createPolicyState,
  reviewPolicy,
} from "../../index.ts";
import { answerConfirmation, checkout, context, current, external, guard } from "./test-support.ts";

let repository: string;

beforeEach(() => {
  repository = checkout();
});

afterEach(() => {
  mock.restore();
  rmSync(repository, { recursive: true, force: true });
});

function reviewed(...rules: BoundaryRuleSource[]) {
  const source = { name: "Documentation", positive: "manual", negative: "finance", rules };
  return activateReviewedPolicy(reviewPolicy(createPolicyState(source))).active!;
}

const permission = { kind: "include", action: "GitHub issue creation", pattern: current } as const;
const exclusion = { kind: "exclude", field: "topic", pattern: "payroll" } as const;
const restricted = { kind: "exclude", field: "path", pattern: "private/key.txt" } as const;
const issue = { toolName: "bash", input: { command: `gh issue create -R ${current} -t 'Change PAYROLL!'` } };

test("when a title exclusion overlaps a permitted operation, the installed mode warns without quoting the title", async () => {
  // Arrange
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const instance = guard({ enforce: "github", policy: reviewed(permission, exclusion) });

  // Act
  await instance.handler(issue, context(repository));

  // Assert
  expect(warn).toHaveBeenCalledWith(`Soft boundary warning: reviewed policy excludes GitHub issue creation targeting ${current}. The operation will proceed.`);
});

test("when explicit rules settle allowed and excluded writes, neither invokes a classifier", async () => {
  // Arrange
  const classifier = mock(async () => undefined);
  const instance = guard({ classifier, policy: reviewed(exclusion, permission) });
  const allowed = { toolName: "bash", input: { command: `gh issue create -R ${current} -t 'Update guide'` } };

  // Act
  await instance.handler(allowed, context(repository));
  await instance.handler(issue, context(repository));

  // Assert
  expect(classifier).not.toHaveBeenCalled();
});

test("when a topic appears beyond the preview limit, an exclusion still overrides the target permission", async () => {
  // Arrange
  const instance = guard({ policy: reviewed(exclusion, permission) });
  const command = `gh issue create -R ${current} -t Guide --body='${"x".repeat(450)} payroll'`;

  // Act
  const result = await instance.handler({ toolName: "bash", input: { command } }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true });
});

test("when action scope differs and only a substring or label matches, the classifier decides", async () => {
  // Arrange
  const recorder = new AdvisoryRecorder();
  const instance = guard({
    recorder,
    policy: reviewed(permission, exclusion),
    classifier: async () => ({ classification: "outside", risk: "high", reason: "finance" }),
  });
  const command = `gh issue edit 1 -R ${current} --add-label payroll --body 'payrolls'`;

  // Act
  await instance.handler({ toolName: "bash", input: { command } }, context(repository));

  // Assert
  expect(recorder.evidence()).toMatchObject([{ reason: "finance", outcome: "asked" }]);
});

test("when an external repository is explicitly included, built-in confirmation still wins", async () => {
  // Arrange
  const instance = guard({ enforce: "github", policy: reviewed({ ...permission, pattern: external }) });
  const command = `gh issue create -R ${external} -t Guide`;

  // Act
  const result = await instance.handler({ toolName: "bash", input: { command } }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining(external) });
});

test("when a native PR body triggers a reviewed exclusion, strict approval permits just one retry", async () => {
  // Arrange
  const instance = guard({ policy: reviewed(exclusion) });
  const event = { toolName: "github", input: { op: "pr_update", pr: `https://github.com/${current}/pull/1`, body: "Payroll" } };

  // Act
  const first = await instance.handler(event, context(repository));
  answerConfirmation(instance, "Approve");
  const retry = await instance.handler(event, context(repository));
  const replay = await instance.handler(event, context(repository));

  // Assert
  expect([first, retry, replay]).toEqual([expect.objectContaining({ block: true }), undefined, expect.objectContaining({ block: true })]);
});

test("when a device issue matches a permission, the guard still pins the implicit repository", async () => {
  // Arrange
  const instance = guard({ policy: reviewed(permission) });
  const request = { op: "issue_create", title: "Guide" };
  const event = { toolName: "write", input: { path: "xd://github", content: JSON.stringify(request) } };

  // Act
  const result = await instance.handler(event, context(repository));

  // Assert
  expect(result).toMatchObject({ input: { content: JSON.stringify({ ...request, repo: current }) } });
});

test.each([
  ["source", "[private/key.txt#ABCD]\nMV guide.md"],
  ["destination", "[guide.md#ABCD]\nMV private/key.txt"],
  ["second file", '@@:open guide.md\n@@:find\na\n@@:rep\nb\n@@:open "private/key.txt"\n@@:find\nc\n@@:rep\nd'],
])("when the %s of an edit is excluded, another permitted file cannot silence it", async (_endpoint, input) => {
  // Arrange
  const instance = guard({ policy: reviewed({ kind: "include", field: "path", pattern: "guide.md" }, restricted) });

  // Act
  const result = await instance.handler({ toolName: "edit", input: { input } }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining("private/key.txt") });
});

test("when a write follows a symlink, path rules match the canonical file", async () => {
  // Arrange
  symlinkSync("private", `${repository}/alias`);
  const instance = guard({ policy: reviewed(restricted) });

  // Act
  const result = await instance.handler({ toolName: "write", input: { path: "alias/key.txt", content: "" } }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true });
});

test("when a move has one unreviewed path, the guard does not infer permission or send files to a model", async () => {
  // Arrange
  const recorder = new AdvisoryRecorder();
  const instance = guard({ recorder, policy: reviewed({ kind: "include", field: "path", pattern: "guide.md" }) });
  const input = "[guide.md#ABCD]\nMV new.md";

  // Act
  await instance.handler({ toolName: "edit", input: { input } }, context(repository));

  // Assert
  expect(recorder.evidence()).toEqual([]);
});
