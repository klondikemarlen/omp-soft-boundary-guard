# When does a proposed write need a model?

The installed guard resolves the destination and operation before applying a reviewed policy. A rule can save a model call. It cannot authorize a write that needs built-in approval.

```mermaid
flowchart TD
    A[Proposed write] --> B{Built-in guard}
    B -->|Block, confirmation or warning| C[Use existing boundary decision]
    B -->|Release or no active policy| F[Proceed without inference]
    B -->|Otherwise eligible| D{Reviewed rules}
    D -->|Explicit exclusion| E[Warn from template and proceed]
    D -->|Explicit permission| F
    D -->|Unmatched local file| F
    D -->|Needs interpretation| G{Local classifier enabled?}
    G -->|No| F
    G -->|Yes| H[Local Qwen3 1.7B]
    H -->|Outside or elevated risk| E
    H -->|Low risk and not outside| I[Proceed]
    H -->|Unavailable or late| J[Report failure and proceed]
```

An exclusion takes precedence over an inclusion, regardless of order. For example, a policy allowing issue creation in `example/manual` but excluding the word `payroll` still warns on “Review payroll”. A same-repository match never grants approval for `example/other`. In programmatic strict mode, a policy warning instead requests one-shot confirmation when a UI is available.

## Why not summarize first?

A generated title can discard the distinction that matters: “Publish the actual customer address list” and a request for dummy data can both sound like “Publish customer addresses”. A blanket keyword rule can also mistake “leave production untouched” for an instruction to change production. Use literal exclusions only for topics where any mention matters. For ambiguous cases keep the original evidence and the reviewed prose, not a generated summary. There is no remote fallback.

[Author and review a policy](/README.md#reviewed-rules) · [Design index](/docs/README.md)
