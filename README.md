# 🦖 Antigravity Caveman — Cut 45–70% of Your Real AI Quota Burn

> **"Why use many token when few do trick"**

[![CI](https://github.com/Davissss2/Antigravity-Caveman-/actions/workflows/ci.yml/badge.svg)](https://github.com/Davissss2/Antigravity-Caveman-/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Davissss2/Antigravity-Caveman-?style=flat&label=Release)](https://github.com/Davissss2/Antigravity-Caveman-/releases)
[![Stars](https://img.shields.io/github/stars/Davissss2/Antigravity-Caveman-?style=flat)](https://github.com/Davissss2/Antigravity-Caveman-/stargazers)
[![Issues](https://img.shields.io/github/issues/Davissss2/Antigravity-Caveman-?style=flat)](https://github.com/Davissss2/Antigravity-Caveman-/issues)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat)](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/LICENSE)

**Antigravity Caveman** is a lightweight, zero-dependency extension and native Antigravity plugin that attacks **both sides of AI quota burn**:

1. **Output tokens** — terse response modes (`lite`, `full`, `compact`, `ultra`, `nano`) cut **65–90% of output tokens** without losing technical accuracy.
2. **Input & Prompt Cache quota** — native `<15 ms` Node.js hooks (`Quota Guard` + `Context & Cache Watchdog`), real transcript telemetry, idle cache-TTL detection, and overhead auditing stop the silent 100k–350k uncached token spikes that actually drain daily quota.

---

## 📈 Real-World Quota Savings (Empirical Data)

Most token-saving tools only compress output text. Real Antigravity transcript telemetry (**25 real coding sessions / 3,203 model turns**) shows where quota actually goes:

| Metric (25 real sessions, 3,203 turns) | Volume | Why it matters for quota |
| :--- | :---: | :--- |
| **Cached input (`cache_read_tokens`)** | **560.96 M** | Cheap per token (~10–25% of uncached cost), but grows quadratically if sessions drift past 150k–350k |
| **Uncached input (`input_tokens`)** | **41.21 M** | **69% (28.4 M)** came from cache drops: idle TTL expiry (`10.4 M`), async/system prefix shifts (`5.7 M`), direct images (`1.8 M`), mid-session model switches (`1.6 M`) |
| **Model output (`output_tokens`)** | **4.49 M** | Highest quota weight (~4–5× input token cost) and directly controls response latency |

### Realistic Quota Reduction by Layer

| Optimization Layer | Token / Metric Impact | Realistic Total Quota Saved |
| :--- | :--- | :---: |
| **1. Output Compression (`full` / `compact`)** | **−65% to −73%** output tokens (~2–3× faster replies) | **~20–35%** |
| **2. Quota Guard (`PreToolUse`)** | Blocks accidental lockfiles, `>100 KB` `.log/.sql/.json/.csv` dumps, `>350 KB` unranged reads, and heavy-session direct images (avoids 50k–100k × remaining turns) | **~10–20%** |
| **3. Context & Idle Cache-TTL Watchdog** | Keeps chats under ~120k–150k via `/compact` and flags `cold` sessions after `>=4 min` idle (avoids re-warming 150k–350k uncached context) | **~15–25%** |
| **4. Fixed Overhead Hygiene** | Slimmed skill YAML descriptions + `Trim Verbose Skill Descriptions` + 24 KB sanitized diffs | **~3–8%** |
| **Combined Full Stack** | Output compression + small context + **93–95% Prompt Cache hit** | **~45–70% total quota saved** |

> *Honest math:* Output compression alone saves **~20–35%** of total quota because cached/uncached input still dominates long sessions. Combining Caveman output modes with Quota Guard + Cache/Context Watchdog delivers **~45–70%** real quota savings across multi-turn engineering sessions.

---

## 🛡️ 5-Rule Prompt Cache Playbook (Keep Cache Hit >93%)

Every time Prompt Cache breaks on a 200k-token chat, the next single turn pays **~200k uncached input tokens** (up to 10× normal turn cost). Caveman automates detection for all 5 causes:

1. **Don't resume cold heavy chats (`>=80k` idle `>=4 min`)**: Server cache TTL expires after a few minutes idle. Watch the Status Bar for **`· cold`** — start a fresh chat or run `/compact` instead of re-warming 200k uncached tokens.
2. **Compact at ~120k–150k tokens (don't drift to 350k)**: Re-warming a 40k session costs 40k; a miss at 350k costs **8.75× more**. Context Watchdog alerts once at Tier 1 (~110k) and Tier 2 (~220k) with **0 model tokens**.
3. **Never switch models or edit `AGENTS.md` mid-heavy-session**: Changing the model or system rules invalidates 100% of the prefix cache. Caveman warns when switching intensity on chats `>=50k` tokens.
4. **Delegate screenshots/images in heavy sessions**: Direct `.png/.jpg/.webp` reads above ~110k tokens fragment Prompt Cache and spike TTFT 3–7×. Quota Guard blocks them automatically and suggests delegating to a read-only subagent returning text-only findings.
5. **Keep fixed per-turn overhead lean**: Always-on rules (`AGENTS.md`, `rules/*.md`) and every installed skill's YAML `description` are injected on **every turn**. Run `🩺 Audit Token Overhead` and `✂️ Trim Verbose Skill Descriptions` to keep fixed overhead low.

---

## ⚡ Key Features

- **🚀 Output Token Compression (`lite`, `full`, `compact`, `ultra`, `nano`)**: New **`compact`** mode sits right between `full` and `ultra` — shorter 1-line bullets, zero recaps, still fully readable with no cryptic math symbols.
- **🛡️ Native Antigravity Quota Guard (`PreToolUse`, <15 ms Node)**:
  - Blocks unranged reads of lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `go.sum`, `Cargo.lock`), minified/map bundles (`*.min.js`, `*.map`), large data/log dumps (`>100 KB` `.log/.sql/.csv/.json/.jsonl/.xml/.svg/.har`), `>350 KB` unranged files, and direct images in heavy sessions.
- **⏱️ Zero-Token Context & Idle Cache Watchdog + 1-Shot Cold-Cache Brake (`PreInvocation`)**:
  - Reads exact live context tokens from the last 64 KB of `transcript.jsonl` (<2 ms) — **0 tokens injected to the model**.
  - **1-Shot Cold-Cache Brake + 3-Button Interactive Prompt**: When resuming a heavy (`>=120k`) idle (`>=4m`) thread, stops the turn **before calling the model (0 tokens burned)** and pops up a zero-polling IDE notification with 3 choices: **`New Chat + Context`** (auto-creates via official `ConversationService/CreateConversation` when available + copies ~1k handoff), **`Compact Current Chat`** (copies `/compact`), or **`Continue Here`** (unlocks resend immediately).
  - One-shot `user_markdown` alerts for Tier 1/Tier 2 context growth, Prompt Cache drops (`<35%`), and smart suggestions to switch to `compact`/`ultra`.
- **🔄 One-Click Fresh-Chat Handoff (`Copy Fresh-Chat Handoff`)**:
  - Builds a ~500–1,200 token local summary (`transcript.jsonl` + git branch/status) in <10 ms with 0 tokens so starting a fresh chat takes 2 seconds instead of paying 200k uncached.
- **📊 Real Antigravity Session Stats + 7-Day Telemetry + Cache-Drop Forensics**:
  - Reads native Antigravity `PLANNER_RESPONSE` fields (`input_tokens`, `cache_read_tokens`, `output_tokens`).
  - Displays current context window, Cache Hit %, estimated output tokens saved, **7-day cumulative totals**, and **per-cause Cache Drop Forensics** (`Idle TTL`, `Model switch`, `Image/media`, `Async/system msg`).
- **🚦 Smart Status Bar Health Hub**:
  - Passively shows live context + cache health (`🦖 Caveman: compact · ~48k · 94%`, or `· ~180k · cold` when idle TTL expired) with semantic background colors (`normal`, `warning`, `error`).
- **📂 Pure-Node Offline File Compressor (<5 ms, 0 Python, 0 Tokens)**:
  - Compresses `.md`/`.txt`/`.typ`/`.tex` docs directly in Node.js with automatic out-of-tree backups (preserves YAML frontmatter, fenced code blocks, inline backticks, URLs, and paths). Optional Claude `--llm` mode also supported.
- **✂️ Trim Verbose Skill Descriptions**:
  - Multi-select QuickPick trims bloated YAML `description` frontmatter across installed skills offline (with automatic backups) to slash fixed per-turn system-prompt overhead.
- **🧹 Sanitized Diffs (`Generate Commit Message` & `Code Review`)**:
  - Automatically excludes lockfiles and minified/map assets from git diffs and caps huge diffs at 24 KB + `--stat`.
- **🔄 Auto-Sync Plugin, Skills & Rules on Upgrade**:
  - Upgrading the `.vsix` automatically updates installed hooks, libraries, bundled skills, and active rules while preserving your chosen intensity.

---

## 📊 Intensity Levels

| Level | Badge | Est. Output Saved | Rule Description | Example Output |
| :--- | :---: | :---: | :--- | :--- |
| **lite** | ⬜ | ~35% | Drop filler/hedging. Keep full sentences. | *"Wrap in `useMemo` to prevent re-renders caused by new object references."* |
| **full** | 🟦 | ~65% | Classic caveman (default). Drop articles, pronouns, filler. Fragments OK. | *"New object ref each render. Inline object prop = re-render. Use `useMemo`."* |
| **compact** | 🟪 | ~73% | Tighter than `full`, still readable. 1-line bullets, zero intros/recaps, no cryptic symbols. | *"Inline object prop creates new ref -> re-render. Fix: wrap in `useMemo`."* |
| **ultra** | 🟥 | ~80% | Telegraphic shorthand. Keywords, arrows (`→`), max 10–15 prose words. | *"Inline obj prop → new ref → re-render. `useMemo`."* |
| **nano** | 🔥 | ~90% | Maximum compression. Logic/math symbols (`∴`, `∵`, `⇒`, `∅`), zero prose. | *"obj ref ⇒ re-render. `useMemo`."* |
| **wenyan-lite** | 🟨 | ~75% | Classical Chinese grammar, light compression. | *"組件頻重繪，以每繪新生對象參照故。以 useMemo 包之。"* |
| **wenyan-full** | 🟧 | ~85% | Fully 文言文 (Classical Chinese). | *"每繪新生對象參照，故重繪；以 useMemo 包之則免。"* |
| **wenyan-ultra** | 🟫 | ~90% | Extreme Classical Chinese shorthand. | *"新參照→重繪。useMemo Wrap。"* |

---

## ⚙️ Bundled Skills (7)

When Caveman Mode is active, Antigravity automatically syncs these 7 slimmed skills into `~/.gemini/config/skills/`:

1. **`/caveman [lite|full|compact|ultra|nano|wenyan]`**: Switch response compression intensity.
2. **`/caveman-commit`**: Terse Conventional Commits message (`<=50` char subject, why over what).
3. **`/caveman-review`**: One-line actionable diff findings (`L42: bug: user null. Add guard.`).
4. **`/caveman-compress <file>`**: Compress markdown/text reference docs offline (`--local`, 0 tokens) or via `--llm`.
5. **`/cavecrew`**: Antigravity subagent delegation guide (`research`/`self`/`define_subagent`) enforcing compact bullet returns.
6. **`/caveman-help`**: One-shot quick-reference card for modes, skills, and Antigravity settings.
7. **`/caveman-stats`**: Reads real Antigravity `transcript.jsonl` (`PLANNER_RESPONSE`) telemetry for current session stats.

---

## ⌨️ Extension Commands

Click `🦖 Caveman` in the Status Bar or press `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS):

- **`🦖 Caveman: Open Menu`**: QuickPick hub (toggle, switch intensity, run tools).
- **`🦖 Caveman: Activate`** / **`🛑 Caveman: Deactivate`**: Enable or cleanly remove rules + skills.
- **`🦖 Caveman: Compress Active File`**: Compresses active markdown/text file offline in pure Node (<5 ms, 0 tokens) with out-of-tree backup.
- **`🦖 Caveman: Generate Commit Message`**: Copies sanitized staged/unstaged diff (lockfiles/maps excluded, 24 KB cap) wrapped in `/caveman-commit`.
- **`🦖 Caveman: Code Review`**: Copies sanitized file/workspace diff (24 KB cap) wrapped in `/caveman-review`.
- **`🦖 Caveman: Show Session Stats`**: Displays live session tokens, Cache Hit %, Cache-Drop Forensics, estimated output savings, and 7-day cumulative stats.
- **`🔄 Caveman: Copy Fresh-Chat Handoff`**: Copies a compact ~1k-token handoff summary (recent goals + assistant state + git status, 0 tokens) ready to paste into a new chat.
- **`🩺 Caveman: Audit Token Overhead`**: Reports always-on rule tokens, installed skill frontmatter tokens, enabled MCP servers, recent cache hit health, duplicate skills, and slow sync Python hooks.
- **`✂️ Caveman: Trim Verbose Skill Descriptions`**: Multi-select offline trimmer for heavy (`>=100 tok/turn`) skill YAML descriptions.
- **`🛡️ Caveman: Install/Update Quota Guard Plugin`**: Installs/updates native Antigravity hooks in `~/.gemini/config/plugins/antigravity-caveman/`.

---

## 🛠️ Installation & Settings

### Option 1: Install from `.vsix` (Recommended)
1. Download the latest `.vsix` from the [Releases page](https://github.com/Davissss2/Antigravity-Caveman-/releases).
2. In Antigravity IDE / VS Code: `Extensions` → `...` → `Install from VSIX...`.

### Option 2: Build from Source
```bash
git clone https://github.com/Davissss2/Antigravity-Caveman-.git
cd Antigravity-Caveman-
npm run lint && npm test
npm run package
```

### Visual IDE Settings (`antigravityCaveman.*`)
Synced automatically to `~/.gemini/config/plugins/antigravity-caveman/config.json`:

- `antigravityCaveman.defaultIntensity`: `lite` | `full` | `compact` | `ultra` | `nano` | `wenyan-*`
- `antigravityCaveman.compress.mode`: `auto` | `local` (pure Node, 0 tokens, no Python) | `llm` (Python + Claude)
- `antigravityCaveman.quotaGuard.enabled` / `maxUnrangedKB` (`350`) / `maxDataDumpKB` (`100`) / `imageGuardSessionKB` (`500`)
- `antigravityCaveman.watchdog.enabled` / `tier1KB` (`500`) / `tier2KB` (`1000`) / `turnWarn` (`20`) / `coldCacheAction` (`off` default | `ask` | `auto-new-chat` | `warn-only`) / `coldBrakeMinTokens` (`120000`)
- `antigravityCaveman.statusBar.showSessionSize`: show passive context + cache hit / `cold` badge on focus

Environment overrides (`CAVEMAN_QUOTA_GUARD=0`, `CAVEMAN_MAX_UNRANGED_KB`, `CAVEMAN_MAX_DATADUMP_KB`, `CAVEMAN_IMAGE_GUARD_KB`, `CAVEMAN_WATCHDOG=0`) take precedence over `config.json`.

---

## 🔗 Links & Contributing

| | |
|---|---|
| 📦 **Repository** | [github.com/Davissss2/Antigravity-Caveman-](https://github.com/Davissss2/Antigravity-Caveman-) |
| 🏷️ **Releases** | [Download latest .vsix](https://github.com/Davissss2/Antigravity-Caveman-/releases) |
| 📜 **Changelog** | [CHANGELOG.md](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/CHANGELOG.md) |
| ⚖️ **License** | [MIT](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/LICENSE) |
| 🙏 **Based on** | [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman) |

PRs welcome — run `npm run lint && npm test` before submitting.

*Made with 🦖 by [Davissss2](https://github.com/Davissss2) — based on [caveman](https://github.com/JuliusBrussee/caveman) by Julius Brussee.*
