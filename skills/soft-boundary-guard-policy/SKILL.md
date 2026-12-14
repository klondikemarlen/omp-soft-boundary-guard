---
name: soft-boundary-guard-policy
hide: true
description: Draft, inspect or revise a reviewed OMP Soft Boundary Guard policy to skip unnecessary local inference without changing built-in protections.
---
# Review a boundary policy

1. Identify the intended OMP profile, repositories, allowed operations, exclusions and ambiguous examples. A profile can cover many checkouts. Never infer a permission from an earlier approval or from model output.
2. Draft `name`, `positive`, `negative` and optional `rules` using [the policy contract](../../README.md#reviewed-rules). Start with exact exclusions. Use an include only if the user intends to permit **every** matching write except explicit exclusions. A topic is a literal word, not an intent test. Keep exceptions, paraphrases and negations in prose for optional local interpretation.
3. In the plugin package directory, compile the candidate without changing startup settings. Supply only the proposed JSON as `OMP_SOFT_BOUNDARY_POLICY` to this process:

   ```sh
   bun -e 'import { compileBoundaryPolicy } from "./index.ts"; console.log(JSON.stringify(compileBoundaryPolicy(JSON.parse(process.env.OMP_SOFT_BOUNDARY_POLICY)), null, 2))'
   ```

4. Show the compiled scope and fingerprint. Walk through a permitted write, a conflict, a near miss and an external write without executing them. Explain which skip inference and what happens without a local classifier. A compilation error or stale fingerprint means no active policy.
5. Obtain explicit user review of this exact version before configuring the policy and its `OMP_SOFT_BOUNDARY_POLICY_REVIEWED` fingerprint together. Do not enable a model, change routing or edit a profile merely to preview the policy. After an approved change, start a fresh OMP process and compare `/soft-boundary-guard usage` with `soft-boundary-guard usage` if collection is enabled. Never automate re-approval on startup.
