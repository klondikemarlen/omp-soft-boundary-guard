import type { BoundaryRule } from "../boundary/policy.ts";
import { repositoryRule } from "../boundary/rules.ts";
import type { ToolCallEvent } from "../extension/contract.ts";
import { checkoutOriginRepository, currentCheckoutRepository, resolveCheckoutRoot } from "../git/current-checkout.ts";
import { pushRepositories } from "../git/push-repository.ts";
import { gitPushWrite } from "../git/push-write.ts";
import { pinGitHubDeviceRepository } from "../github/device-write.ts";
import { implicitIssueRepository } from "../github/implicit-issue-repository.ts";
import { nativePrUpdate } from "../github/native-pr-update.ts";
import { pythonGitHubCliWrites } from "../github/python-cli-write.ts";
import { recognizedGitHubWrite } from "../github/recognized-write.ts";
import type { GitHubWrite } from "../github/write.ts";
import { shellExecutionSegments, toolDirectory } from "../shell/directory.ts";
import { askHandoff, type RepositoryMutationHandoff } from "./ask.ts";
import { guardDecision } from "./decision.ts";

type LocatedGitHubWrite = {
  write: GitHubWrite;
  cwd?: string;
  shellWords?: (string | undefined)[];
};

function writeFor(event: ToolCallEvent, sessionCwd: string, pythonSource?: string): LocatedGitHubWrite | undefined {
  if (event.toolName === "github") {
    const write = nativePrUpdate(event.input);
    return write ? { write, cwd: sessionCwd } : undefined;
  }

  if (pythonSource !== undefined || event.toolName === "write") {
    let write: GitHubWrite | undefined;
    if (pythonSource !== undefined) {
      write = pythonGitHubCliWrites(event.input, pythonSource);
    } else {
      write = recognizedGitHubWrite(event.input);
    }
    if (!write) return;

    return { write, cwd: toolDirectory(event.input, sessionCwd) ?? sessionCwd };
  }

  if (event.toolName !== "bash" || typeof event.input.command !== "string") {
    return undefined;
  }

  let locatedWrite: LocatedGitHubWrite | undefined;
  for (const segment of shellExecutionSegments(event.input, sessionCwd)) {
    const write = gitPushWrite(segment.words) ?? recognizedGitHubWrite(event.input, segment.words);
    if (!write) {
      continue;
    }

    if (locatedWrite) {
      return { write: { action: "GitHub write", targetUnresolved: true } };
    }

    locatedWrite = { write, cwd: segment.cwd, shellWords: segment.words };
  }
  return locatedWrite;
}

export function githubHandoff(
  event: ToolCallEvent,
  cwd: string,
  pythonSource?: string,
  rules?: readonly BoundaryRule[],
): RepositoryMutationHandoff {
  const located = writeFor(event, cwd, pythonSource);
  if (!located) {
    return { decision: "allow" };
  }

  const { write } = located;
  if (write.requiresLiteralRepository) {
    return {
      decision: "block",
      category: "github",
      action: write.action,
      currentRepository: currentCheckoutRepository(cwd),
      reason: event.toolName === "github"
        ? "Cannot verify the destination of this PR update. Use a full GitHub PR URL, or a PR number with repo set to github.com/OWNER/REPO, then retry."
        : "Cannot verify the repository for this GitHub API write. Use the intended literal owner/repository in the endpoint, then retry.",
    };
  }

  const commandCwd = located.cwd;
  if (commandCwd === undefined) {
    write.targetUnresolved = true;
  }

  if (write.action === "git push" && !write.targetUnresolved && commandCwd !== undefined) {
    const repositories = pushRepositories(commandCwd, write.remote, write.gitOptions);
    write.target = repositories.join(", ") || undefined;
    write.targetUnresolved = !write.target;
  }

  if (write.action !== "git push" && !write.target && !write.targetUnresolved && commandCwd !== undefined) {
    if (event.toolName !== "write" && write.action === "GitHub issue creation") {
      // Heredoc stdin is not a terminal. Named Bash services otherwise
      // default to a PTY, unlike ordinary finite Bash calls.
      const nonInteractive = event.toolName === "bash" && (
        pythonSource !== undefined || event.input.pty === false ||
        (event.input.pty !== true && !event.input.name)
      );
      write.target = implicitIssueRepository(commandCwd, { shellWords: located.shellWords, nonInteractive });
      write.targetUnresolved = !write.target;
    } else {
      write.target = currentCheckoutRepository(commandCwd);
    }
  }

  const checkoutRoot = resolveCheckoutRoot(cwd);
  const currentRepository = checkoutRoot ? checkoutOriginRepository(checkoutRoot) : undefined;
  if (write.action === "GitHub issue creation" && write.targetUnresolved) {
    return { decision: "allow", action: write.action, currentRepository, target: undefined };
  }

  const revisedInput = write.target ? pinGitHubDeviceRepository(event.input, write.target) : undefined;
  const decision = guardDecision(write, checkoutRoot === null ? null : currentRepository);
  if (decision.allow) {
    const allowed = { decision: "allow" as const, action: write.action, currentRepository, target: write.target, input: revisedInput };
    if (!rules?.length || write.targetUnresolved || !currentRepository || write.target !== currentRepository) return allowed;

    const rule = repositoryRule(rules, write);
    return rule ? { ...allowed, rule } : allowed;
  }

  const handoff = askHandoff(
    decision.action,
    decision.target,
    event,
    currentRepository ?? checkoutRoot ?? cwd,
    write.action === "git push" ? "git" : "github",
    currentRepository,
    write.description,
  );
  return revisedInput ? { ...handoff, input: revisedInput } : handoff;
}
