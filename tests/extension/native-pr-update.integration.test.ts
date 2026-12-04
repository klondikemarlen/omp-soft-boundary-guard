import { rmSync } from "node:fs";

import { afterEach, beforeEach, expect, test } from "bun:test";

import { answerConfirmation, checkout, context, current, external, installedGuard, requestedAsk } from "./test-support.ts";

const externalUpdate = {
  toolName: "github",
  input: { op: "pr_update", pr: `https://github.com/${external}/pull/42`, title: "Offline PR update" },
};

const unresolvedDestinations = [
  ["has no repository", { pr: "42" }],
  ["names a repository that conflicts with the PR URL", { repo: `github.com/${current}` }],
] as const;

const externalDestinations = [
  ["number and fully qualified repository", { pr: "42", repo: `github.com/${external}` }],
  ["public GitHub PR URL", { pr: `https://github.com/${external}/pull/42` }],
] as const;

const changedRetries = [
  ["target repository", { pr: "https://github.com/other/destination/pull/42" }, "other/destination"],
  ["PR number", { pr: `https://github.com/${external}/pull/43` }, external],
  ["requested title", { title: "Changed offline PR title" }, external],
] as const;

let repository: string;

beforeEach(() => {
  repository = checkout();
});

afterEach(() => {
  rmSync(repository, { recursive: true, force: true });
});

test.each([
  ["number and fully qualified repository", { pr: "42", repo: `github.com/${current}` }],
  ["public GitHub PR URL", { pr: `https://github.com/${current}/pull/42` }],
])("when a native PR update identifies the origin by %s, allows it", async (_identifier, destination) => {
  // Arrange
  const instance = installedGuard();
  const input = { ...externalUpdate.input, ...destination };

  // Act
  const result = await instance.handler({ toolName: "github", input }, context(repository));

  // Assert
  expect(result).toBeUndefined();
});

test("when a native GitHub operation reads an external repository, leaves it unchanged", async () => {
  // Arrange
  const instance = installedGuard();
  const input = { op: "repo_view", repo: `github.com/${external}` };

  // Act
  const result = await instance.handler({ toolName: "github", input }, context(repository));

  // Assert
  expect(result).toBeUndefined();
});

test("when a native GitHub operation creates a PR, leaves it outside the PR update policy", async () => {
  // Arrange
  const instance = installedGuard();
  const input = { op: "pr_create", repo: `github.com/${external}`, title: "Offline PR creation" };

  // Act
  const result = await instance.handler({ toolName: "github", input }, context(repository));

  // Assert
  expect(result).toBeUndefined();
});

test.each(unresolvedDestinations)("when a native PR update %s, blocks with corrective guidance", async (_scenario, destination) => {
  // Arrange
  const instance = installedGuard();
  const input = { ...externalUpdate.input, ...destination };

  // Act
  const result = await instance.handler({ toolName: "github", input }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining("GitHub PR URL") });
});

test.each(unresolvedDestinations)("when a native PR update %s, does not ask for consent", async (_scenario, destination) => {
  // Arrange
  const instance = installedGuard();
  const input = { ...externalUpdate.input, ...destination };

  // Act
  await instance.handler({ toolName: "github", input }, context(repository));

  // Assert
  expect(instance.messages).toEqual([]);
});

test.each(externalDestinations)("when a native PR update identifies an external target by %s, blocks without prior approval", async (_identifier, destination) => {
  // Arrange
  const instance = installedGuard();
  const input = { ...externalUpdate.input, ...destination };

  // Act
  const result = await instance.handler({ toolName: "github", input }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true });
});

test.each(externalDestinations)("when a native PR update identifies an external target by %s, shows that repository in Ask", async (_identifier, destination) => {
  // Arrange
  const instance = installedGuard();
  const input = { ...externalUpdate.input, ...destination };

  // Act
  await instance.handler({ toolName: "github", input }, context(repository));

  // Assert
  expect(requestedAsk(instance.messages.at(-1)).html).toContain(`Target repository: ${external}`);
});

test("when the operator rejects a native PR update, keeps the retry blocked", async () => {
  // Arrange
  const instance = installedGuard();
  const session = context(repository);
  await instance.handler(externalUpdate, session);
  answerConfirmation(instance, "Reject");

  // Act
  const result = await instance.handler(externalUpdate, session);

  // Assert
  expect(result).toMatchObject({ block: true });
});

test("when the operator approves a native PR update, permits one exact retry", async () => {
  // Arrange
  const instance = installedGuard();
  const session = context(repository);
  await instance.handler(externalUpdate, session);
  answerConfirmation(instance, "Approve");

  // Act
  const retry = await instance.handler({ ...externalUpdate, input: { ...externalUpdate.input } }, session);
  const repeat = await instance.handler(externalUpdate, session);

  // Assert
  expect([retry, repeat]).toEqual([undefined, expect.objectContaining({ block: true })]);
});

test.each(changedRetries)("when a retry changes the approved native PR update's %s, keeps the changed call blocked", async (_change, changes) => {
  // Arrange
  const instance = installedGuard();
  const session = context(repository);
  await instance.handler(externalUpdate, session);
  answerConfirmation(instance, "Approve");
  const input = { ...externalUpdate.input, ...changes };

  // Act
  const result = await instance.handler({ toolName: "github", input }, session);

  // Assert
  expect(result).toMatchObject({ block: true });
});

test.each(changedRetries)("when a retry changes the approved native PR update's %s, asks for fresh consent", async (_change, changes, target) => {
  // Arrange
  const instance = installedGuard();
  const session = context(repository);
  await instance.handler(externalUpdate, session);
  answerConfirmation(instance, "Approve");
  const input = { ...externalUpdate.input, ...changes };

  // Act
  await instance.handler({ toolName: "github", input }, session);

  // Assert
  expect(requestedAsk(instance.messages[1]).html).toContain(`Target repository: ${target}`);
});
