import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "bun:test";

import { answerConfirmation, checkout, context, external, installedGuard, requestedAsk } from "./test-support.ts";

const createIssue = { toolName: "bash", input: { command: `gh issue create --repo ${external} --title Offline --body Fixture` } };
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "no-checkout-consent-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

test("when an issue names its destination outside a checkout, shows the repository in the approval form", async () => {
  // Arrange
  const instance = installedGuard();

  // Act
  await instance.handler(createIssue, context(directory));

  // Assert
  expect(requestedAsk(instance.messages.at(-1)).html).toContain(`Target repository: ${external}`);
});

test("when the operator rejects an issue outside a checkout, neither attempt reaches execution", async () => {
  // Arrange
  const instance = installedGuard();
  const session = context(directory);

  // Act
  const initial = await instance.handler(createIssue, session);
  answerConfirmation(instance, "Reject");
  const retry = await instance.handler(createIssue, session);

  // Assert
  expect([initial, retry]).toEqual([expect.objectContaining({ block: true }), expect.objectContaining({ block: true })]);
});

test("when an issue outside a checkout is approved, permits the exact retry only once", async () => {
  // Arrange
  const instance = installedGuard();
  const session = context(directory);
  await instance.handler(createIssue, session);
  answerConfirmation(instance, "Approve");

  // Act
  const retry = await instance.handler(createIssue, session);
  const repeat = await instance.handler(createIssue, session);

  // Assert
  expect([retry, repeat]).toEqual([undefined, expect.objectContaining({ block: true })]);
});

test.each([
  createIssue.input.command.replace(external, "other/destination"),
  createIssue.input.command.replace("--body Fixture", "--body Changed"),
])("when a retry changes the approved command to %s, blocks execution", async (command) => {
  // Arrange
  const instance = installedGuard();
  const session = context(directory);
  await instance.handler(createIssue, session);
  answerConfirmation(instance, "Approve");

  // Act
  const result = await instance.handler({ toolName: "bash", input: { command } }, session);

  // Assert
  expect(result).toMatchObject({ block: true });
});

test("when a checkout has no origin, preserves the existing unresolved-origin policy", async () => {
  // Arrange
  const repository = checkout(null, directory);
  const instance = installedGuard();

  // Act
  const result = await instance.handler(createIssue, context(repository));

  // Assert
  expect(result).toBeUndefined();
});

test("when Git cannot inspect the invoking directory, does not ask based on a failed lookup", async () => {
  // Arrange
  const missingDirectory = join(directory, "missing");
  const instance = installedGuard();

  // Act
  const result = await instance.handler(createIssue, context(missingDirectory));

  // Assert
  expect(result).toBeUndefined();
});

test("when Git times out, does not interpret the failure as a confirmed absence of a checkout", async () => {
  // Arrange
  const originalPath = process.env.PATH;
  writeFileSync(join(directory, "git"), "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
  const instance = installedGuard();
  try {
    process.env.PATH = `${directory}:${originalPath}`;

    // Act
    const result = await instance.handler(createIssue, context(directory));

    // Assert
    expect(result).toBeUndefined();
  } finally {
    process.env.PATH = originalPath;
  }
});
