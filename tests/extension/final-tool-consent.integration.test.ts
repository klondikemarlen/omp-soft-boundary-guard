import { rmSync } from "node:fs";

import { afterEach, beforeEach, expect, test } from "bun:test";

import { answerConfirmation, checkout, context, current, external, installedFinalGuard, requestedAsk } from "./test-support.ts";

function update(repository: string, title = "Reviewed title") {
  return { toolName: "github", input: { op: "pr_update", pr: `https://github.com/${repository}/pull/1`, title } };
}

const deviceWrite = {
  toolName: "write",
  input: { path: "xd://github", content: JSON.stringify({ op: "issue_create", title: "Fixture" }) },
};

let repository: string;

beforeEach(() => {
  repository = checkout();
});

afterEach(() => {
  rmSync(repository, { recursive: true, force: true });
});

test("when final input targets another repository, blocks before dispatch", async () => {
  // Arrange
  const instance = installedFinalGuard();
  await instance.handler(update(current), context(repository));

  // Act
  const result = await instance.finalHandler({ ...update(external), masked: false }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining(external) });
});

test("when a call reaches both hooks, requests one form for the final destination", async () => {
  // Arrange
  const instance = installedFinalGuard();
  const before = update("another/repository");
  const final = { ...update(external), masked: false };

  // Act
  await instance.handler(before, context(repository));
  await instance.finalHandler(final, context(repository));
  await instance.finalHandler(final, context(repository));

  // Assert
  expect(instance.messages.map(message => requestedAsk(message).html)).toEqual([
    expect.stringContaining(`Target repository: ${external}`),
  ]);
});

test.each([
  ["a same-repository PR edit", update(current)],
  ["a read of another repository", { toolName: "github", input: { op: "pr_view", repo: `github.com/${external}`, pr: "1" } }],
])("when final input remains %s, does not veto it", async (_scenario, event) => {
  // Arrange
  const instance = installedFinalGuard();

  // Act
  const result = await instance.finalHandler({ ...event, masked: false }, context(repository));

  // Assert
  expect(result).toBeUndefined();
});

test("when an exact retry reaches final dispatch twice, approves only the first invocation", async () => {
  // Arrange
  const instance = installedFinalGuard();
  const final = { ...update(external), masked: false };
  await instance.finalHandler(final, context(repository));
  answerConfirmation(instance, "Approve");

  // Act
  const first = await instance.finalHandler(final, context(repository));
  const second = await instance.finalHandler(final, context(repository));

  // Assert
  expect([first, second]).toEqual([undefined, expect.objectContaining({ block: true })]);
});

test("when a legacy Ask answer precedes a final GitHub write, requires the guard's own form", async () => {
  // Arrange
  const instance = installedFinalGuard();
  const final = { ...update(external), masked: false };
  instance.answer({
    toolName: "ask",
    input: {
      questions: [{
        id: "confirm_external_github_write",
        question: `Allow one GitHub pull request update to ${external}?\nPR: "${final.input.pr}"\nTitle: "${final.input.title}"`,
      }],
    },
    details: { selectedOptions: ["Approve"] },
    isError: false,
  });

  // Act
  const result = await instance.finalHandler(final, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining("OMP ask confirmation requested") });
});

test("when the approved retry has a different final title, requires fresh consent", async () => {
  // Arrange
  const instance = installedFinalGuard();
  const reviewed = { ...update(external), masked: false };
  await instance.finalHandler(reviewed, context(repository));
  answerConfirmation(instance, "Approve");
  await instance.handler(reviewed, context(repository));

  // Act
  const result = await instance.finalHandler({ ...update(external, "Changed title"), masked: false }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining("does not match this exact retry") });
});

test("when a recognized GitHub write contains masked arguments, refuses to create an approval", async () => {
  // Arrange
  const instance = installedFinalGuard();
  const final = { ...update(external, "Named secret placeholder"), masked: true };

  // Act
  await instance.finalHandler(final, context(repository));

  // Assert
  expect(instance.messages).toEqual([]);
});

test("when a recognized GitHub write contains masked arguments, vetoes the incomplete review", async () => {
  // Arrange
  const instance = installedFinalGuard();
  const final = { ...update(current, "Named secret placeholder"), masked: true };

  // Act
  const result = await instance.finalHandler(final, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining("masked named secrets") });
});

test("when a final write needs consent without an approval UI, denies it", async () => {
  // Arrange
  const instance = installedFinalGuard();
  const final = { ...update(external), masked: false };

  // Act
  const result = await instance.finalHandler(final, context(repository, false));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining("Approval UI is unavailable") });
});

test("when a GitHub device write is pinned at ingress, allows the explicit destination at dispatch", async () => {
  // Arrange
  const instance = installedFinalGuard();
  const guardContext = context(repository);
  const revision = await instance.handler(deviceWrite, guardContext);
  const final = { toolName: "write", input: revision && "input" in revision ? revision.input : deviceWrite.input, masked: false };

  // Act
  const result = await instance.finalHandler(final, guardContext);

  // Assert
  expect(result).toBeUndefined();
});

test("when a final GitHub device write still needs pinning, requires an explicit repository", async () => {
  // Arrange
  const instance = installedFinalGuard();

  // Act
  const result = await instance.finalHandler({ ...deviceWrite, masked: false }, context(repository));

  // Assert
  expect(result).toMatchObject({ block: true, reason: expect.stringContaining("Supply an explicit repo") });
});
