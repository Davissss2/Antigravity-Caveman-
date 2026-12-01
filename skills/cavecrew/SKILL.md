---
name: cavecrew
description: >
  Delegate heavy exploration, audits, or image checks to Antigravity subagents returning terse
  caveman bullets so main context stays small. Triggers: /cavecrew, "delegate to subagent", "save context".
---

Cavecrew = Antigravity subagent delegation pattern that keeps main thread context slim by demanding compressed bullet findings instead of prose reports.

## When to delegate vs stay inline

| Task | Antigravity Tool | Output Contract |
|---|---|---|
| Broad codebase search / multi-file audit | `invoke_subagent(TypeName="research")` | `file:line -> finding` bullets, <=15 lines |
| Bulk screenshots / OCR / heavy session image check | `invoke_subagent(TypeName="research")` | Text-only findings (protects main Prompt Cache) |
| Isolated 1-2 file surgical edit or check | `invoke_subagent(TypeName="self")` | Diff summary + test pass/fail only |
| Repeated specialized worker | `define_subagent` + `invoke_subagent` | Enforce compact caveman output in `SystemPrompt` |
| 1-2 targeted lookups already known | Main thread directly | No subagent overhead |

## Required prompt suffix for subagents

Always append to delegated `Prompt` (subagents do not always inherit compact habits):
```
Return ONLY terse bullets: file:line -> fact/finding. Max 12 lines. No intro, no recap, no raw log dumps.
```

## Why this exists

Subagent outputs are injected verbatim into main context. A verbose 2k-token exploration reply burns 2k tokens on EVERY subsequent turn. Demanding terse bullet output cuts that ~65%, keeping Prompt Cache small and sessions clean.

## Output contracts (copy into subagent Prompt)

**Research / Locate (`TypeName="research"`)**
```
- path:line -> `symbol` -> short fact
totals: <counts>
```
Or `No match.`

**Surgical Edit (`TypeName="self"`)**
```
- path:line-range -> change (<=10 words)
verified: pass | fail (<exact error>)
```

**Diff Review (`TypeName="research"`)**
```
path:line: bug|risk|nit: problem. fix.
```
Or `No issues.`

## Rules

- Do not spawn subagent for 1-2 known file reads (run directly).
- Parallelize 2-3 read-only `research` calls in one turn when investigating independent modules.
- Delegate bulk screenshots / OCR / heavy-session image checks to `research` so main thread keeps text-only Prompt Cache intact.
- Don't expect prose. Cavecrew output is structured, sometimes terse to the point of cryptic. If a human will read it directly, paraphrase.

## Auto-clarity (inherited)

Subagents drop caveman → normal English for security warnings, irreversible-action confirmations, and any output where fragment ambiguity could be misread. Resume caveman after.
