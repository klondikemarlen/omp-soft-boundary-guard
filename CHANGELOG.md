# Changelog

## 5.2.0

- On OMP hosts with final tool checks, repository consent reviews the arguments that will run, after other extensions revise them. One approval still permits only one exact retry. Older hosts keep the existing consent flow.

## 5.1.0

- Reviewed repository, operation, topic and file rules can resolve writes without a model call. Use `/skill:soft-boundary-guard-policy` to draft and inspect a policy. Existing prose-only policies keep their review tokens.
- The guard recognizes OMP’s `@@:open` edit paths as well as structured moves.

## 5.0.0

- **Breaking:** reviewed policies no longer send writes to OMP’s `@smol` model. Set `OMP_SOFT_BOUNDARY_CLASSIFIER=local` to opt into advisory classification with a local Ollama `qwen3:1.7b`. Deterministic blocks and confirmations are unchanged.
- The local `usage` report now distinguishes skipped, unavailable and classified operations and shows the token counts the classifier reported.

## 4.0.0

- **Breaking:** use `/soft-boundary-guard usage` instead of `/guard-usage`. The shell command is now `soft-boundary-guard usage` instead of `bun run guard-usage`. Existing counts and collection settings are unchanged.

## 3.3.0

- Opt in to local monthly feature counts and inspect them with `/guard-usage` or `bun run guard-usage`. No telemetry is sent.

## 3.2.0

- Native GitHub PR updates now use destination-specific consent. An unverifiable target requires a literal destination rather than an approval.

## 3.1.0

- Outside a Git checkout, recognized GitHub writes to a known repository now request one-shot approval for that destination.

## 3.0.0

- A recognized `gh api` write with an unverifiable repository placeholder now stops with instructions to name the intended repository. There is no approval form for an unknown destination. Read-only requests are unchanged.
- **Breaking for handoff consumers:** handle `decision: "block"` by displaying `reason` and stopping. Only `decision: "ask"` carries an approval form.

## 2.1.17

- A `set -e;` prefix no longer makes paths in a quoted issue comment look like destination repositories. Explicit external comments still require one-shot approval.

## 2.1.16

- Approval tests answer the actual pending form and check displayed destinations, control safety and retry decisions directly. This release changes no guard policy.

## 2.1.15

- After a supported quoted issue-comment heredoc, the guard no longer infers a release directory through unsupported shell control flow. It still recognizes destinations that are explicit and do not depend on that directory.

## 2.1.14

- Push decisions include every resolved repository configured for the selected remote, in push order. Git config classification distinguishes operation flags from values and paths.

## 2.1.13

- Early external approval now records the invoking origin. Retrying a rejected release stays blocked without prompting again or spending an approval for a different release.

## 2.1.12

- Handoff CLI tests now exercise the supplied checkout and the process-directory fallback without requiring the developer's checkout to have a GitHub origin. Guard behavior is unchanged.

## 2.1.11

- Release checks compare the candidate with the highest stable version tag available locally, including tags outside the current branch. Nonrelease tags are ignored; a failed Git query stops the check.

## 2.1.10

- Pending confirmations and one-shot approvals follow the canonical checkout, not the identity of each operation. An observed change of checkout or known origin clears them, including when the intervening write was allowed.

## 2.1.9

- Compound release commands now resolve each segment's explicit repository or execution checkout independently. A known external destination still produces an advisory warning, or a confirmation for the full command in strict mode.

## 2.1.8

- A `gh issue comment` that reads a quoted heredoc with `--body-file -` no longer treats Markdown in its body as a repository. A subsequent read-back stays separate, and external comments still require approval for the exact submitted command.

## 2.1.7

- Local boundary tests now distinguish shared worktrees and same-origin checkouts from unrelated repositories outside the temporary-path exemption. Runtime policy is unchanged.

## 2.1.6

- Issue creation in a standalone, quoted Python heredoc can now request one-shot approval when the destination differs from the invoking checkout. The adapter recognizes direct `subprocess.check_output` with `text=True` and simple title or body variables; approval binds the submitted source, not mutable runtime data.
- When `gh issue create` omits `--repo`, the guard checks supported `GH_REPO` overrides and CLI remote defaults in the execution checkout. Read-only upstream inspection does not change the authorization boundary. A bare `GH_REPO=owner/repo` requires `GH_HOST=github.com` for deterministic resolution.
- Recognized issue creation with an unresolved repository, an unavailable approval UI, classifier failures, and guard exceptions produce fail-open diagnostics rather than implying approval.
