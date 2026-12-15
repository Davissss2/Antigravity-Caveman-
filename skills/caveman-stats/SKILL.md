---
name: caveman-stats
description: >
  Show real Antigravity session token usage, Prompt Cache hit rate, and estimated Caveman savings
  from ~/.gemini/antigravity/brain logs. Triggers: /caveman-stats, "token stats".
---

Read latest `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` (or current session transcript) with a single quick Node command and parse `type === "PLANNER_RESPONSE"` entries:
- `input_tokens` = uncached input tokens
- `cache_read_tokens` = cached input tokens
- `output_tokens` = model output tokens
- `Cache Hit %` = `cache_read_tokens / (input_tokens + cache_read_tokens)`
- `Current Context` = last `PLANNER_RESPONSE` `(input_tokens + cache_read_tokens)`
- `Estimated Output Saved` = `round(output_tokens / (1 - ratio) - output_tokens)` using active mode ratio (`lite` 35%, `full` 65%, `compact` 73%, `ultra` 80%, `nano` 90%)
- Also check `~/.gemini/config/plugins/antigravity-caveman/guard-stats.json` (if present) for Quota Guard blocked reads and tokens avoided.

Output terse report in caveman style with exact numbers (no guessing). If Cache Hit % < 70% or Current Context > 150k, append 1-line `/compact` or cache-hygiene hint. For visual 24h/7d/30d charts and USD estimates, suggest `Caveman: Open Quota Dashboard`.
