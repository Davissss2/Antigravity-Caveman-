---
name: caveman-help
description: >
  One-shot quick-reference card for Caveman modes, skills, and Antigravity commands.
  Triggers: /caveman-help, "caveman help", "caveman commands".
---

# Caveman Help

Display this reference card when invoked. One-shot — do NOT change mode, write flag files, or persist anything. Output in caveman style.

## Modes

| Mode | Trigger | What change |
|------|---------|-------------|
| **Lite** | `/caveman lite` | Drop filler. Keep sentence structure. |
| **Full** | `/caveman` | Drop articles, filler, pleasantries, hedging. Fragments OK. Default. |
| **Compact** | `/caveman compact` | Shorter than full, readable 1-line bullets. No intros/recaps or math symbols. |
| **Ultra** | `/caveman ultra` | Extreme compression. Bare fragments. Tables over prose. |
| **Nano** | `/caveman nano` | Maximum compression. Logic/math symbols (`∴`, `∵`, `⇒`, `∅`), zero prose. |
| **Wenyan-Lite** | `/caveman wenyan-lite` | Classical Chinese style, light compression. |
| **Wenyan-Full** | `/caveman wenyan` | Full 文言文. Maximum classical terseness. |
| **Wenyan-Ultra** | `/caveman wenyan-ultra` | Extreme. Ancient scholar on a budget. |

Mode stick until changed or session end.

## Skills

| Skill | Trigger | What it do |
|-------|---------|-----------|
| **caveman-commit** | `/caveman-commit` | Terse commit messages. Conventional Commits. ≤50 char subject. |
| **caveman-review** | `/caveman-review` | One-line PR comments: `L42: bug: user null. Add guard.` |
| **caveman-compress** | `/caveman-compress <file>` | Compress .md files to caveman prose. Saves ~46% input tokens. |
| **cavecrew** | `/cavecrew` | Subagent delegation presets (`investigator`, `builder`, `reviewer`). |
| **caveman-stats** | `/caveman-stats` | Session token usage and estimated savings report. |
| **caveman-help** | `/caveman-help` | This card. |

## Deactivate

Say "stop caveman" or "normal mode". Resume anytime with `/caveman`.

## Language

Keep user's language by default. User write Portuguese → reply Portuguese caveman. Compress the style, not the language. Technical terms, code, commands, commit types, and exact error strings stay verbatim unless user ask for translation.

## Configure in Antigravity IDE

- Click Status Bar `Caveman: <mode>` -> Open Quota Dashboard, change intensity, Copy Savings Card, Copy Fresh-Chat Handoff, audit overhead, show stats, or install/update Quota Guard plugin.
- Right-click `.md`/`.txt`/`.typ`/`.tex` in Explorer to compress offline; right-click selected code in Editor for `/caveman-review`.
- VS Code / Antigravity Settings (`antigravityCaveman.*`): `defaultIntensity`, `compress.mode` (`auto|local|llm`), `quotaGuard.*` (incl. `allowPatterns` / `extraBlockPatterns`), `watchdog.*` (`coldCacheAction`), `statusBar.showSessionSize`.
- Settings auto-sync to `~/.gemini/config/plugins/antigravity-caveman/config.json`.

## More

- Antigravity Extension: https://github.com/Davissss2/Antigravity-Caveman-
- Upstream project: https://github.com/JuliusBrussee/caveman
