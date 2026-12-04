import { expect, test } from "bun:test";

import { githubCliWrite } from "../../github/cli-write.ts";
import { shellCommands } from "../../shell/commands.ts";

const write = "gh api -X PATCH 'repos/{owner}/{repo}/issues/7'";

function classify(command: string, env?: Record<string, string>) {
  const [words] = shellCommands(command);
  return githubCliWrite({ command, env }, words);
}

test.each([
  ["no override", write],
  ["no explicit host", `GH_REPO=github.com/elsewhere/example ${write}`],
  ["a nonpublic host", `GH_REPO=elsewhere/example ${write} --hostname enterprise.example`],
  ["a nonpublic repository override", `GH_REPO=enterprise.example/elsewhere/example ${write} --hostname github.com`],
  ["an empty override", `GH_REPO= ${write} --hostname github.com`],
  ["an override with invalid coordinates", `GH_REPO=elsewhere/.. ${write} --hostname github.com`],
  ["an opaque hostname option", `GH_REPO=elsewhere/example GH_HOST=github.com ${write} --hostname "$HOST"`],
  ["an opaque argument that may affect option parsing", `GH_REPO=elsewhere/example GH_HOST=github.com ${write} "$ARGS"`],
])("when a placeholder write has %s, requires a literal repository without proposing a target", (_scenario, command) => {
  // Arrange
  const env = { GH_HOST: "github.com", GH_REPO: "elsewhere/example" };

  // Act
  const result = classify(command, env);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", requiresLiteralRepository: true });
});

test.each([
  [`GH_REPO=Elsewhere/Example GH_HOST=github.com ${write}`, "elsewhere/example"],
  [`GH_REPO=github.com/Elsewhere/Example ${write} --hostname=github.com`, "elsewhere/example"],
  [`GH_REPO=https://github.com/Elsewhere/Example.git ${write} --hostname github.com`, "elsewhere/example"],
  ["GH_REPO=Elsewhere/Example GH_HOST=github.com gh api '/repos/{owner}/literal/issues/7' --input -", "elsewhere/literal"],
  ["GH_REPO=Elsewhere/Example gh api -X POST --hostname github.com 'repos/literal/{repo}?per_page=1'", "literal/example"],
  ["GH_REPO=Elsewhere/Example gh api 'https://api.github.com/repos/{owner}/{repo}/issues' -f title=Fixture", "elsewhere/example"],
])("when %s fixes the repository coordinates and public host, resolves the actual target", (command, target) => {
  // Arrange
  const env = { GH_HOST: "enterprise.example", GH_REPO: "unrelated/repository" };

  // Act
  const result = classify(command, env);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", target, targetUnresolved: false });
});

test("when a later option value looks like a repository endpoint, keeps the literal endpoint", () => {
  // Arrange
  const command = "gh api -X PATCH repos/elsewhere/example/issues/7 -t 'repos/{owner}/{repo}/issues'";

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", target: "elsewhere/example", targetUnresolved: false });
});

test("when a placeholder write has a repository-shaped template or field value, does not use either as its target", () => {
  // Arrange
  const command = `${write} -t repos/somewhere/other/issues -f body=repos/example/project/issues`;

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", requiresLiteralRepository: true });
});

test.each([
  "gh api 'repos/{owner}/{repo}/issues'",
  "gh api 'repos/{owner}/{repo}/issues' -X GET -f state=open",
])("when %s makes a read-only placeholder request, does not classify a write", (command) => {
  // Arrange
  const [words] = shellCommands(command);

  // Act
  const result = githubCliWrite({ command }, words);

  // Assert
  expect(result).toBeUndefined();
});

test.each([
  ["gh api -X POST 'repos/{Owner}/{Repo}/issues'", "{owner}/{repo}"],
  ["gh api -X POST 'repos/{organization}/{project}/issues'", "{organization}/{project}"],
  ["gh api -X POST 'gists?text=/repos/{owner}/{repo}/issues'", "{owner}/{repo}"],
  ["gh api -X POST 'gists?text={owner}/example'", "gists?text={owner}/example"],
])("when %s does not use documented repository placeholders in the endpoint coordinates, retains its legacy classification", (command, target) => {
  // Arrange
  const [words] = shellCommands(command);

  // Act
  const result = githubCliWrite({ command }, words);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", target, targetUnresolved: false });
});

test("when only a template argument contains a placeholder path, retains the unrelated unresolved write", () => {
  // Arrange
  const command = "gh api -X POST gists -t 'repos/{owner}/{repo}/issues'";

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", target: undefined, targetUnresolved: true });
});

test("when a placeholder invocation has multiple endpoint arguments, does not resolve a repository", () => {
  // Arrange
  const command = `${write} repos/elsewhere/example/issues`;

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", targetUnresolved: true });
});

test("when a literal repository endpoint uses a mixed-case slug and .git suffix, preserves legacy normalization", () => {
  // Arrange
  const command = "gh api -X PATCH repos/Elsewhere/Example.git/issues/7";

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", target: "elsewhere/example", targetUnresolved: false });
});

test("when an unverified placeholder write includes a boolean option, still requires a literal repository", () => {
  // Arrange
  const command = `${write} --include=TRUE`;

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", requiresLiteralRepository: true });
});

test("when a literal write uses an uppercase boolean flag value, keeps the ordinary repository target", () => {
  // Arrange
  const command = "gh api -X PATCH repos/elsewhere/example/issues/7 --include=TRUE";

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", target: "elsewhere/example", targetUnresolved: false });
});

test("when a branch placeholder appears after the repository coordinates, keeps the literal repository", () => {
  // Arrange
  const command = "gh api -X PATCH 'repos/elsewhere/example/branches/{branch}/protection'";

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", target: "elsewhere/example", targetUnresolved: false });
});

test("when a placeholder request uses an absolute URL on another host, does not accept the public hostname flag as proof", () => {
  // Arrange
  const command = "GH_REPO=elsewhere/example gh api --hostname github.com -X PATCH 'https://enterprise.example/api/v3/repos/{owner}/{repo}/issues/7'";

  // Act
  const result = classify(command);

  // Assert
  expect(result).toEqual({ action: "GitHub API write", requiresLiteralRepository: true });
});
