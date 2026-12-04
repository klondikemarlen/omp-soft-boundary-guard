import { rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import {
  answerConfirmation,
  checkout,
  context,
  current,
  external,
  guard,
  installedGuard,
  requestedAsk,
} from "./test-support.ts";

function editIssue(repository: string) {
  return {
    toolName: "bash",
    input: { command: `gh api --method PATCH 'repos/${repository}/issues/42' -f title=Updated` },
  };
}

describe("repository placeholders in GitHub API writes", () => {
  let repository: string;

  beforeEach(() => {
    repository = checkout();
  });

  afterEach(() => {
    rmSync(repository, { recursive: true, force: true });
  });

  test("when the installed guard cannot verify a placeholder write, explains the required correction", async () => {
    // Arrange
    const instance = installedGuard();
    const placeholderWrite = editIssue("{owner}/{repo}");

    // Act
    const result = await instance.handler(placeholderWrite, context(repository));

    // Assert
    expect(result).toEqual({
      block: true,
      reason: expect.stringContaining("literal owner/repository in the endpoint"),
    });
  });

  test("when the destination is unknown, does not offer an approval form", async () => {
    // Arrange
    const instance = installedGuard();
    const placeholderWrite = editIssue("{owner}/{repo}");

    // Act
    await instance.handler(placeholderWrite, context(repository));

    // Assert
    expect(instance.messages).toEqual([]);
  });

  test.each([
    ["installed GitHub enforcement", installedGuard],
    ["full enforcement", guard],
  ] as const)("when %s has no UI, still blocks the placeholder write", async (_mode, install) => {
    // Arrange
    const instance = install();
    const placeholderWrite = editIssue("{owner}/{repo}");

    // Act
    const result = await instance.handler(placeholderWrite, context(repository, false));

    // Assert
    expect(result).toEqual({
      block: true,
      reason: expect.stringContaining("literal owner/repository in the endpoint"),
    });
  });

  test("when the endpoint names the checkout repository, allows the write unchanged", async () => {
    // Arrange
    const instance = installedGuard();
    const sameRepositoryWrite = editIssue(current);

    // Act
    const result = await instance.handler(sameRepositoryWrite, context(repository));

    // Assert
    expect(result).toBeUndefined();
  });

  test("when the invocation pins the checkout repository, allows its placeholder endpoint unchanged", async () => {
    // Arrange
    const instance = installedGuard();
    const command = `GH_HOST=github.com GH_REPO=${current} gh api -X PATCH repos/{owner}/{repo}/issues/42`;

    // Act
    const result = await instance.handler({ toolName: "bash", input: { command } }, context(repository));

    // Assert
    expect(result).toBeUndefined();
  });

  test("when a command pins an external repository, shows that repository in the form", async () => {
    // Arrange
    const instance = installedGuard();
    const command = `GH_HOST=github.com GH_REPO=${external} gh api -X PATCH repos/{owner}/{repo}/issues/42`;

    // Act
    await instance.handler({ toolName: "bash", input: { command } }, context(repository));

    // Assert
    expect(requestedAsk(instance.messages.at(-1)).html).toContain(`Target repository: ${external}`);
  });

  test("when an unresolved write interrupts consent, preserves the approved external retry", async () => {
    // Arrange
    const instance = installedGuard();
    const command = `GH_HOST=github.com GH_REPO=${external} gh api -X PATCH repos/{owner}/{repo}/issues/42`;
    const externalWrite = { toolName: "bash", input: { command } };
    const placeholderWrite = editIssue("{owner}/{repo}");
    const hookContext = context(repository);
    await instance.handler(externalWrite, hookContext);
    await instance.handler(placeholderWrite, hookContext);
    answerConfirmation(instance, "Approve");
    await instance.handler(placeholderWrite, hookContext);

    // Act
    const approvedRetry = await instance.handler(externalWrite, hookContext);

    // Assert
    expect(approvedRetry).toBeUndefined();
  });

  test("when a pinned external placeholder write has spent its approval, a further retry needs consent", async () => {
    // Arrange
    const instance = installedGuard();
    const command = `GH_HOST=github.com GH_REPO=${external} gh api -X PATCH repos/{owner}/{repo}/issues/42`;
    const event = { toolName: "bash", input: { command } };
    const hookContext = context(repository);
    await instance.handler(event, hookContext);
    answerConfirmation(instance, "Approve");
    await instance.handler(event, hookContext);

    // Act
    const repeatedRetry = await instance.handler(event, hookContext);

    // Assert
    expect(repeatedRetry).toMatchObject({
      block: true,
      reason: expect.stringContaining(`targeting ${external}: confirmation is required`),
    });
  });

  test("when the programmatic guard is advisory, allows the placeholder write unchanged", async () => {
    // Arrange
    const instance = guard({ enforce: false });
    const placeholderWrite = editIssue("{owner}/{repo}");

    // Act
    const result = await instance.handler(placeholderWrite, context(repository));

    // Assert
    expect(result).toBeUndefined();
  });

  test("when the programmatic guard allows an unverifiable placeholder, warns about the missing destination", async () => {
    // Arrange
    const instance = guard({ enforce: false });
    const placeholderWrite = editIssue("{owner}/{repo}");
    const warn = spyOn(console, "warn").mockImplementation(() => {});

    try {
      // Act
      await instance.handler(placeholderWrite, context(repository));

      // Assert
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/literal owner\/repository in the endpoint.*The operation will proceed\./),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
