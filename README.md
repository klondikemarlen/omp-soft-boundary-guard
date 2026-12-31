# OMP Soft Boundary Guard

Opt-in OMP extension that requires one-shot approval for recognized external GitHub writes and logs soft, best-guess warnings for other mutations outside the current built-in boundary.

## What it guards

- Local `write` and structured `edit` operations, including both endpoints of an `edit` move.
- Mutating Git commands that resolve to a local checkout, including `git push`.
- `gh issue` creation and updates, `gh pr` creation and updates, and mutating `gh api` requests.
- Supported `xd://github` issue and pull-request writes.
- Native `github` tool `pr_update` operations.
- Supported Python GitHub CLI calls submitted through `eval` or a standalone quoted Python heredoc.

When the active checkout and target resolve to different GitHub repositories, the installed extension blocks recognized GitHub writes before execution and requests the standard OMP Ask. The question shows the destination and command or Python code. Rejecting keeps that invocation blocked; approving permits one exact retry. Other recognized external mutations log a warning and proceed. Same-boundary mutations remain silent unless a reviewed policy produces an advisory warning.

Outside a Git checkout, a recognized GitHub write to a known repository also requests one-shot approval: the form names the destination even though there is no current repository. A checkout without a recognizable GitHub origin is not treated as a missing checkout.

For a recognized `gh api` write with `{owner}` or `{repo}` in the endpoint's repository coordinates, the guard does not guess the shell's destination from `origin` or the extension's environment. If the invocation itself identifies the GitHub host and repository, the guard compares the resolved destination as usual. Otherwise it stops the write, even without a UI, and tells you to replace the placeholders with the intended literal owner and repository. This does not rewrite the command or grant approval. Read-only requests are unchanged.

For native `pr_update`, use a full `https://github.com/OWNER/REPO/pull/NUMBER` URL, or a PR number and a qualified `github.com/OWNER/REPO` repository. The guard compares the verified destination to the invoking repository. When it cannot verify the destination, it stops with corrective guidance instead of asking you to approve a guess. This repository check is separate from OMP’s execution approval.

Apart from the exceptions above, read-only operations, unknown or malformed operations, dynamic or ambiguous commands, unresolved paths, unresolved repositories, and missing checkout information are not blocked. This is approval protection for supported operations, not a hard execution sandbox. The underlying tool remains responsible for validating anything the guard cannot classify confidently.
Static GraphQL queries and every GraphQL mutation pass through without a warning when their target cannot be resolved.

The current built-in boundary is the invoking session's normalized GitHub `origin`, or its canonical Git root when no GitHub origin exists. Tool `cwd` starts execution; supported shell `cd` changes apply to subsequent command segments, and literal Git `-C` and `-c` options are preserved for target-side Git queries. None of these redefine the invoking boundary. The installed extension uses `createRepositoryBoundaryGuard({ enforce: "github" })`. Programmatic callers can use `{ enforce: true }` for all recognized external mutation categories, or `{ enforce: false }` (also the factory default) for warnings only. Advisory-only mode does not provide approval protection.

For recognized `xd://github` mutations that omit `repo`, the guard pins the tool's execution input to that normalized `origin`. This prevents another resolver from silently selecting a distinct configured remote such as `upstream`; explicit external repositories follow the installed approval path.

Shell recognition supports `gh issue comment` at the start of a command or immediately after `set -e;` on the same line. When the comment reads stdin with `--body-file -` or `--body-file=-` and a single- or double-quoted heredoc delimiter, its body is opaque. The guard inspects following simple commands, such as a read-back. At unsupported shell syntax it stops tracking the working directory, but can still recognize explicit destinations that do not depend on it. Multiple recognized GitHub writes in one call remain ambiguous and fail open.

Python recognition parses submitted `eval` code or the body of a standalone quoted `python` or `python3` heredoc without executing it or requiring a Python interpreter. It supports direct `subprocess.run` calls with a list of plain, unescaped string arguments, optional `input` supplied as a variable, and boolean `check`, `capture_output`, and `text` keywords. For `gh issue create` it also supports direct `subprocess.check_output` with `text=True` and allows simple variables for title and body; the destination must still be resolved separately. Aliases, unsupported dynamic arguments or subprocess options, malformed code, and multiple recognized writes fail open when unresolved. Python strings and comments are not treated as executable writes.

## Native Folder Approvals

For fixed sensitive paths, independent of repository identity, OMP's native `tools.restrictedFolders` is the smaller solution: no plugin is needed for that folder-only requirement. The setting is documented in [OMP 18.13.1](https://github.com/can1357/oh-my-pi/blob/v18.13.1/docs/approval-mode.md#restricted-folders) and [18.18.7](https://github.com/can1357/oh-my-pi/blob/v18.18.7/docs/approval-mode.md#restricted-folders). This plugin's HTML Ask compatibility requirement still applies separately.

Opt in through your OMP configuration, replacing the example path with the folder you want protected:

```yaml
tools:
  restrictedFolders:
    - ~/secrets
```

- Reported file targets inside that folder or its descendants require approval on every call, including in `yolo` or with `--auto-approve`. Remembered file, folder, and session grants do not bypass it; deny policies still deny.
- Recursive searches rooted above a restricted folder prompt because they reach into it; a one-level listing of its parent does not.
- Tools without reported file targets, including `bash` and `eval`, are matched by their `cwd` argument when available, otherwise the session cwd. Native folder matching does not parse command text: a command running outside `~/secrets` that names a file inside it is not covered by that cwd check. Use explicit per-tool prompt or deny policies when broader execution approval is needed.
- A required prompt without an interactive UI is refused, including in headless subagents. This is approval policy, not filesystem, process, or network containment.

Keep this plugin when approval must depend on the invoking repository and a resolved remote destination: native folder lists do not classify `gh` or `xd://github` writes to another GitHub repository. The plugin still permits one exact approved retry for recognized external GitHub writes, warns for other recognized external mutations, and fails open for unresolved operations and unavailable UI as described above. Native mandatory folder prompts and the plugin's soft-boundary decisions are separate checks; neither replaces the other.

This project has no equivalent custom folder-only approval engine to remove. Remove such logic only where an actual duplicate is identified and equivalent coverage is demonstrated; do not replace repository classification with a folder list.

## Handoff inspection

`bun run handoff` reads `{"event":{"toolName":…,"input":…},"cwd":"…"}` from standard input and writes one JSON packet. On `allow`, proceed. On `ask`, use the supplied OMP HTML form for one exact retry; the packet includes the confirmation question and field name, active repository, resolved mutation target, action, and fingerprint. On `block`, stop and display `reason`; there is no form or approvable retry.

For a recognized `git push` to a named remote, the guard reads all configured push URLs without contacting the remote. The handoff's `target` lists distinct resolved GitHub repositories in push order, separated by `, ` when there is more than one. When approval is requested, the same list is shown and bound to the exact retry. A single repository is reported as before. Unresolved destinations are not listed and do not hide a known external repository; if none resolve, the guard still fails open.

```bash
printf '%s\n' '{"event":{"toolName":"bash","input":{"command":"git push https://github.com/elsewhere/example.git HEAD"}}}' | bun run handoff
```

## Local feature usage

Start OMP with `OMP_SOFT_BOUNDARY_USAGE=1` to count guard activity on this installation. Collection is off by default. Run `/soft-boundary-guard usage` in OMP or `soft-boundary-guard usage` in a shell. Both run the same read-only CLI; reporting works with collection off.

The CLI requires Bun. With a default OMP user install, its full path is `~/.omp/plugins/node_modules/.bin/soft-boundary-guard`. To use the short name outside OMP, link that executable into a directory on your shell’s `PATH`, for example:

```bash
mkdir -p ~/.local/bin
ln -s ~/.omp/plugins/node_modules/.bin/soft-boundary-guard ~/.local/bin/soft-boundary-guard
```

Compare UTC months by feature and total observed tool calls. Each successfully resolved handoff counts once, including a blocked attempt or a retry; this is **not** a count of completed writes. Native PR updates are separate from other GitHub PR updates. File and Git mutation counters reflect handoffs identified by the guard, not every edit or Git command. Calls without a measured action fall under “other calls”.

The classifier section covers reviewed-policy decisions. `skipped` means a rule settled the write or no classifier was selected; neither uses model tokens. `unavailable` means no usable classification came back. A retry that invokes the classifier is another attempt, even if the first attempt produced no warning. Token counts are provider-reported, not estimates: an unreported field is unknown, not zero. An explicitly injected programmatic classifier is labeled `custom`; it does not expose provider usage or internal retries.

Only monthly counters, fixed operation and classifier identifiers, outcomes and numeric usage are stored under `${XDG_STATE_HOME:-~/.local/state}/omp-soft-boundary-guard/`. No prompts, replies, paths or credentials are stored. Reading the report never calls a model. To stop collection, unset `OMP_SOFT_BOUNDARY_USAGE` and start a new OMP process. Months with no observations provide no coverage.

## Install

```bash
omp plugin install github:klondikemarlen/omp-soft-boundary-guard
```

After installing or reinstalling, start a new OMP process before retesting. Reloading extensions does not replace a module already loaded by the process.

On hosts with [`tool_call_final`](https://github.com/can1357/oh-my-pi/blob/v19.9.1/docs/extensions.md#tool-lifecycle), the guard checks the arguments OMP hands to a registered tool, after any input revisions and host approval. A host denial still wins. If a recognized GitHub write needs consent but no approval UI is available, the call stops. A recognized GitHub write with masked named secrets in the final arguments also stops without offering an approval; keep secrets out of the arguments. Use an explicit `repo` if a revision leaves a GitHub device write without a pinned destination.

Registering the final check disables speculative task launches in OMP. Host-native actions outside tool dispatch and arguments that a replacement tool subsequently passes via `ctx.invokeTool` are outside the check. Hosts without the hook keep the original pre-execution path, including fail-open behavior when approval UI is unavailable or the guard fails.

Confirmation uses OMP's HTML-form Ask API (verified with OMP 18.18.7). Submit the generated form unchanged: approval binds its exact HTML and named answer to the pending invocation. Reject is preselected; cancellation, tool errors, malformed answers, and timeout submissions never grant approval. An unrelated form cannot approve a pending write. Hosts exposing only the older `questions[]` Ask API must upgrade before using this confirmation flow; do not translate the form into a different prompt.

Approvals are held only in process memory; a plugin reload clears them, and a new OMP process does not carry an earlier approval. The blocked handoff is cached in memory for the pending confirmation and one exact retry. Directories within the same canonical Git root share that approval scope; a different worktree or checkout does not. A changed execution input or resolved target never uses the cached artifact or approval; an approved exact release remains pending until that invocation starts, another confirmation replaces it, the checkout changes, it is rejected, the plugin reloads, or the process ends. No prompt artifact is written to disk or retained across runs.

Cache lookup and authorization use the same canonical invocation identity. Object-key ordering and top-level tool intent `i` are ignored, as is `eval`'s top-level display `title`. Execution values, code, array order, and nested fields named `i` or `title` remain bound to approval.

Exact approval binds the submitted tool input, including the Bash command with its inline heredoc body or the `eval` code as submitted. It does not bind the contents of mutable Python globals, environment variables, separate stdin sources, or external files. Review those payload sources before approving; their runtime values are not inspected or snapshotted by the guard.

Release, deploy, publish, and promote commands—including repository wrappers, package scripts, nested shell commands, and GitHub release writes—are soft-boundary checks. Release targets come from the recognized release segment's execution checkout unless an explicit target is supplied. A release targeting the current checkout's resolved `klondikemarlen/*` GitHub origin is inside the built-in boundary and remains silently allowed, including under an active reviewed policy. Other resolved targets log a concise soft warning and proceed. Release classification never exempts another recognized external mutation in the same compound command. Programmatic strict mode reports the full command and requests the exact Ask when UI is available; without UI, the underlying operation proceeds.

### Reviewed rules

Use `/skill:soft-boundary-guard-policy` to draft or review a policy in OMP. The [decision flow](/docs/designs/reviewed-policy.md) shows when a write reaches the model.

An optional reviewed soft-boundary policy can be activated with `OMP_SOFT_BOUNDARY_POLICY` containing JSON `{ "name": "...", "positive": "...", "negative": "..." }` and `OMP_SOFT_BOUNDARY_POLICY_REVIEWED` set to the compiled policy fingerprint. Inspect the compiled output before copying its `sourceFingerprint`; an edited source or mismatched fingerprint stays inactive.

Add optional `rules` to decide clear cases without inference. For example, warn on any mention of payroll in an issue or PR, allow pushes to one repository without a model call, and flag edits to one file:

```json
{
  "name": "Manual maintenance",
  "positive": "Documentation and test fixtures",
  "negative": "Payroll issues and live production changes",
  "rules": [
    { "kind": "exclude", "field": "topic", "pattern": "payroll" },
    { "kind": "include", "action": "git push", "pattern": "example/manual" },
    { "kind": "exclude", "field": "path", "pattern": "config/live.json" }
  ]
}
```

Built-in checks win. On a resolved same-repository write, an `exclude` warns and an `include` proceeds silently. Exclusions win in either order. Both skip the model, even if the prose says something different. Only include an entire operation if that is intentional. Rules are literal, not globs or regular expressions. Use at most 128 rules with patterns of 1–512 characters.

- `target` (default): exact `owner/repo`, case-insensitive. Optional `action`: `git push`, `GitHub API write`, `GitHub issue creation`, `GitHub issue update`, `GitHub pull request creation` or `GitHub pull request update`.
- `topic`: exclude only. Match one whole word (letters, numbers and underscores, case-insensitive) in recognized inline issue or PR titles and bodies, not labels, file contents or arbitrary shell text. Use the issue or PR actions above to narrow it. “Not payroll” still matches. Leave intent-sensitive distinctions to prose.
- `path`: exact canonical path relative to the active Git root, case-sensitive, for `file write` or `file edit`. One excluded endpoint is enough; a permission must cover every endpoint. The guard never sends unmatched local file edits or file contents to a classifier.

Omitting `action` applies the rule to every supported action for its field across the profile. Changing a rule requires fresh review. Existing prose-only policies keep their fingerprints.

**Upgrading from 4.x:** a reviewed policy alone no longer calls `@smol`. By default the plugin uses deterministic checks only. To enable additional advisory warnings, run a trusted local Ollama server with `qwen3:1.7b` installed and start OMP with `OMP_SOFT_BOUNDARY_CLASSIFIER=local`. This sends unmatched eligible writes and policy prose, not the structured rules, to that service on `127.0.0.1:11434`. The guard neither downloads a model nor falls back to another endpoint. High-risk or likely outside classifications warn; model failures warn and allow the operation. Built-in blocks and confirmations run before classification, including when the local service is unavailable.

The local classifier has four seconds to reply, including model loading. A cold or busy service may time out. Treat its warnings as advisory: try representative allowed and excluded writes for your own policy before relying on them.

Policy fingerprints use SHA-256 over the normalized full source. Upgrading from `2.1.0` or earlier intentionally invalidates legacy environment review tokens. Inspect and re-review the compiled policy, then set its newly reported `sourceFingerprint`; there is no legacy-token fallback.

From the plugin checkout or its installed package directory (for example `~/.omp/plugins/node_modules/omp-soft-boundary-guard`), inspect the compiled policy. Only after review, copy the displayed `sourceFingerprint` to `OMP_SOFT_BOUNDARY_POLICY_REVIEWED` and start a fresh session. Do not calculate approval automatically on startup:

```bash
export OMP_SOFT_BOUNDARY_POLICY='{"name":"Customer repository work","positive":"active checkout, source, tests, docs","negative":"other checkouts, production targets, credentials, secrets"}'
bun -e 'import { compileBoundaryPolicy } from "./index.ts"; console.log(JSON.stringify(compileBoundaryPolicy(JSON.parse(process.env.OMP_SOFT_BOUNDARY_POLICY)), null, 2))'
```

For development:

```bash
omp --extension .
```

The package root declares `index.ts` under `omp.extensions` for packaged installation.

## Development

See the [project knowledge base](/docs/README.md) for design decisions and diagrams. Save future design diagrams there with the change they explain.

```bash
bun run lint
bun test
```

For test changes, also run the installed `marlens-rules:test-alignment` verifier against the issue branch's diff from its PR base (normally `origin/main`). Its shared naming and phase-comment baseline applies without a local README directive. A clean-HEAD check that selects no changed tests does not verify a released diff.

`bun run lint` runs Oxlint's correctness rules, including its native TypeScript plugin, across maintained source and tests. `.oxlintrc.json` defines the rules; generated dependencies are excluded. Errors and warnings fail the command, which never fixes files. `release:check` includes this lint gate before typechecking and tests.

## Release

Release policy:

- Patch versions cover merged behavior fixes, documentation, and maintenance changes.
- Minor versions cover new user-visible capabilities or supported policy changes.
- Major versions cover intentionally incompatible behavior changes.
- Every release must advance `package.json` beyond the latest semantic Git tag; `release:check` rejects an unchanged version.

```bash
bun run release:check
```

After `main` is pushed:

```bash
bun run reinstall
```

`bun run reinstall` is the normal release install path; it uses the generic GitHub reference and follows the repository's default branch. Use an exact commit hash with `--force` only when reproducing a specific release or diagnosing a stale cached install:

```bash
omp plugin install github:klondikemarlen/omp-soft-boundary-guard#<full-commit-hash> --force
```
