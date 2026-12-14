import type { ToolInput } from "../extension/contract.ts";
import type { GitHubWrite } from "./write.ts";

export function nativePrUpdate(input: ToolInput): GitHubWrite | undefined {
  if (input.op !== "pr_update") return undefined;

  const action = "GitHub pull request update";
  const target = prUpdateRepository(input);
  if (!target) return { action, requiresLiteralRepository: true };

  const description = describePrUpdate(input);
  return {
    action,
    target,
    description,
    title: typeof input.title === "string" ? input.title : undefined,
    body: typeof input.body === "string" ? input.body : undefined,
  };
}

const PUBLIC_REPOSITORY = /^github\.com\/([a-z0-9-]+\/[a-z0-9._-]+)$/i;
const PUBLIC_PR_URL = /^https:\/\/(github\.com\/[^/]+\/[^/]+)\/pull\/([1-9]\d*)$/;

function prUpdateRepository(input: ToolInput): string | undefined {
  if (typeof input.pr !== "string") return undefined;
  if (input.repo !== undefined && typeof input.repo !== "string") return undefined;

  const pr = input.pr.trim();
  const repo = input.repo?.trim();
  const explicitRepository = repo ? publicRepository(repo) : undefined;
  if (repo && !explicitRepository) return undefined;

  // OMP v19.4.3's executePrUpdate keeps a full HTTPS URL as targetPr and
  // appendRepoFlag omits --repo. Other selectors need a verified --repo;
  // a hostless value can follow GH_HOST or gh's configured default host.
  const url = PUBLIC_PR_URL.exec(pr);
  if (url) {
    const urlRepository = publicRepository(url[1]);
    if (!isPrNumber(url[2])) return undefined;
    if (explicitRepository && explicitRepository !== urlRepository) return undefined;
    return urlRepository;
  }

  // A branch lookup can supply a different URL, so do not predict its result.
  if (!isPrNumber(pr.replace(/^#/, ""))) return undefined;
  return explicitRepository;
}

function publicRepository(repo: string): string | undefined {
  const slug = PUBLIC_REPOSITORY.exec(repo)?.[1];
  if (!slug || slug.endsWith("/.") || slug.endsWith("/..")) return undefined;
  return slug.toLowerCase();
}

function isPrNumber(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;

  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0;
}

const PR_UPDATE_FIELDS = [
  ["pr", "PR"],
  ["repo", "Repository argument"],
  ["title", "Title"],
  ["body", "Body"],
  ["base", "Base"],
  ["reviewer", "Add reviewers"],
  ["assignee", "Add assignees"],
  ["label", "Add labels"],
  ["draft", "Draft"],
  ["state", "State"],
] as const;

function describePrUpdate(input: ToolInput): string {
  const details: string[] = [];

  for (const [field, label] of PR_UPDATE_FIELDS) {
    const value = input[field];
    if (value !== undefined) details.push(`${label}: ${JSON.stringify(value)}`);
  }

  return details.join("\n");
}
