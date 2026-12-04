import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { remoteRepository } from "../github/remote-repository.ts";
import { gitCommandOutput } from "./command.ts";

const CHECKOUT_RESOLUTION_TIMEOUT_MS = 1_000;

// A null root is confirmed absence; undefined means the lookup was inconclusive.
export function resolveCheckoutRoot(cwd: string): string | null | undefined {
  const deadline = Date.now() + CHECKOUT_RESOLUTION_TIMEOUT_MS;
  const env = { ...process.env, LC_ALL: "C" };
  let inconclusive = false;
  let directory = cwd;
  for (;;) {
    const timeout = deadline - Date.now();
    if (timeout <= 0) return undefined;

    const result = spawnSync("git", ["-C", directory, "rev-parse", "--show-toplevel"], {
      encoding: "utf8", env, timeout, stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error || result.signal) return undefined;
    if (result.status === 0) {
      try {
        return realpathSync(result.stdout.trim());
      } catch {
        inconclusive = true;
      }
    } else if (result.status !== 128 || !result.stderr.startsWith("fatal: not a git repository (or any ")) {
      // Invalid nested metadata can hide an enclosing checkout. It cannot prove absence.
      inconclusive = true;
    }

    const parent = dirname(directory);
    if (parent === directory) return inconclusive ? undefined : null;
    directory = parent;
  }
}

export function currentCheckoutRoot(cwd: string): string | undefined {
  return resolveCheckoutRoot(cwd) ?? undefined;
}

export function checkoutOriginRepository(root: string): string | undefined {
  return remoteRepository(gitCommandOutput(root, ["remote", "get-url", "origin"]));
}

export function currentCheckoutRepository(cwd: string): string | undefined {
  const root = currentCheckoutRoot(cwd);
  return root ? checkoutOriginRepository(root) : undefined;
}

export function currentCheckoutBoundary(cwd: string): string | undefined {
  const root = currentCheckoutRoot(cwd);
  if (!root) return undefined;

  const repository = checkoutOriginRepository(root);
  if (repository) return repository;

  const commonDirectory = gitCommandOutput(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  try {
    return commonDirectory && realpathSync(commonDirectory);
  } catch {
    return undefined;
  }
}
