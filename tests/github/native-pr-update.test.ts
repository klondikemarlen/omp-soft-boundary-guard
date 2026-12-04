import { expect, test } from "bun:test";

import { nativePrUpdate } from "../../github/native-pr-update.ts";

const publicRepo = "github.com/Team/Repo";
const publicPr = "https://github.com/Team/Repo/pull/17";

test.each([
  ["a numeric selector", { pr: "17", repo: publicRepo }],
  ["a hash-prefixed numeric selector", { pr: " #017 ", repo: ` ${publicRepo} ` }],
  ["a canonical URL", { pr: publicPr }],
  ["a canonical URL with a blank override", { pr: publicPr, repo: " " }],
  ["a canonical URL with a matching explicit override", { pr: publicPr, repo: "GITHUB.COM/team/repo" }],
])("when a PR update has %s, resolves the public GitHub repository", (_scenario, destination) => {
  // Arrange
  const input = { op: "pr_update", title: "Revised proposal", ...destination };

  // Act
  const write = nativePrUpdate(input);

  // Assert
  expect(write).toMatchObject({ action: "GitHub pull request update", target: "team/repo" });
});

test.each([
  ["a missing repo for a numeric selector", { pr: "17" }],
  ["a hostless repo for a numeric selector", { pr: "17", repo: "Team/Repo" }],
  ["a nonpublic numeric destination", { pr: "17", repo: "enterprise.example/Team/Repo" }],
  ["a hostless override for a URL", { pr: publicPr, repo: "Team/Repo" }],
  ["a conflicting repository override", { pr: publicPr, repo: "github.com/Team/Other" }],
  ["a nonpublic override with the same slug", { pr: publicPr, repo: "enterprise.example/Team/Repo" }],
  ["a URL-style repo override", { pr: "17", repo: "https://github.com/Team/Repo" }],
  ["a branch selector", { pr: "topic/change", repo: publicRepo }],
  ["an array selector", { pr: [publicPr] }],
  ["a nonpositive numeric selector", { pr: "#0", repo: publicRepo }],
  ["an unsafe numeric selector", { pr: "9007199254740993", repo: publicRepo }],
  ["a nonpublic PR URL", { pr: "https://github.com.example/Team/Repo/pull/17" }],
  ["a URL with public-host credentials", { pr: "https://other@github.com/Team/Repo/pull/17" }],
  ["a URL with a port", { pr: "https://github.com:443/Team/Repo/pull/17" }],
  ["a PR URL with an additional route", { pr: `${publicPr}/files` }],
  ["an encoded URL path", { pr: "https://github.com/Team/%52epo/pull/17" }],
  ["a traversal component in a URL", { pr: "https://github.com/Team/../pull/17" }],
])("when a PR update has %s, requires literal coordinates instead of proposing a target", (_scenario, destination) => {
  // Arrange
  const input = { op: "pr_update", title: "Revised proposal", ...destination };

  // Act
  const write = nativePrUpdate(input);

  // Assert
  expect(write).toEqual({ action: "GitHub pull request update", requiresLiteralRepository: true });
});

test("when an update requests several changes, the consent preview distinguishes each argument", () => {
  // Arrange
  const input = {
    op: "pr_update",
    repo: publicRepo,
    pr: "#17",
    title: "Revised proposal",
    body: "# Notes\n<example>\n ",
    base: "release",
    reviewer: ["team/release", "alice"],
    assignee: ["bob"],
    label: ["requires review"],
    draft: false,
    state: "closed",
  };

  // Act
  const write = nativePrUpdate(input);

  // Assert
  expect(write?.description).toBe([
    'PR: "#17"',
    'Repository argument: "github.com/Team/Repo"',
    'Title: "Revised proposal"',
    'Body: "# Notes\\n<example>\\n "',
    'Base: "release"',
    'Add reviewers: ["team/release","alice"]',
    'Add assignees: ["bob"]',
    'Add labels: ["requires review"]',
    "Draft: false",
    'State: "closed"',
  ].join("\n"));
});

test("when a GitHub call checks out the same PR, leaves it outside the update resolver", () => {
  // Arrange
  const input = { op: "pr_checkout", pr: publicPr };

  // Act
  const write = nativePrUpdate(input);

  // Assert
  expect(write).toBeUndefined();
});
