<p align="center">
  <img src="https://github.com/Davissss2/Antigravity-Caveman-/raw/HEAD/assets/hero-banner.jpg" alt="Antigravity Caveman — Cut 45-70% of Real AI Quota Burn" width="100%" />
</p>

<h1 align="center">🦖 Antigravity Caveman</h1>

<p align="center">
  <strong>Cut 45–70% of Your Real AI Quota Burn in Antigravity IDE — Zero Dependencies</strong><br/>
  <em>"Why use many token when few do trick"</em>
</p>

<p align="center">
  <a href="https://github.com/Davissss2/Antigravity-Caveman-/actions/workflows/ci.yml"><img src="https://github.com/Davissss2/Antigravity-Caveman-/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/Davissss2/Antigravity-Caveman-/releases"><img src="https://img.shields.io/github/v/release/Davissss2/Antigravity-Caveman-?style=flat&label=Release&color=10b981" alt="Release" /></a>
  <a href="https://open-vsx.org/extension/Davissss2/antigravity-caveman"><img src="https://img.shields.io/open-vsx/v/Davissss2/antigravity-caveman?label=Open%20VSX&color=a855f7" alt="Open VSX" /></a>
  <a href="https://github.com/Davissss2/Antigravity-Caveman-/stargazers"><img src="https://img.shields.io/github/stars/Davissss2/Antigravity-Caveman-?style=flat&color=f59e0b" alt="Stars" /></a>
  <a href="https://github.com/Davissss2/Antigravity-Caveman-/blob/master/LICENSE"><img src="https://img.shields.io/badge/License-MIT-38bdf8.svg?style=flat" alt="MIT License" /></a>
</p>

---

**Antigravity Caveman** is a zero-dependency IDE extension + native `<15 ms` Node.js plugin that attacks **both sides of real AI quota burn**:

1. **Output tokens** — 8 distinct compression levels (`lite`, `full`, `compact`, `ultra`, `nano`, `wenyan-*`) cut **65–90% of output tokens** with instant mid-chat switching and zero loss of technical accuracy.
2. **Input & Prompt Cache quota** — native `<15 ms` lifecycle hooks (`Quota Guard` + `Context & Cache Watchdog`), an interactive **Quota Dashboard**, **API-equivalent USD savings estimator**, and a **0-token Cold-Cache Brake** eliminate the silent 100k–350k uncached token spikes that actually drain daily quota.

<p align="center">
  <img src="https://github.com/Davissss2/Antigravity-Caveman-/raw/HEAD/assets/quota-architecture.png" alt="Before vs After Antigravity Caveman Quota Burn" width="100%" />
</p>

---

## ⚡ See the Difference in 5 Seconds

**Prompt:** *"Why does my React component keep re-rendering on every parent update?"*

| Mode | Output | Est. Tokens | Cut |
| :--- | :--- | :---: | :---: |
| **Normal AI** | *"Your React component is re-rendering on every parent update because you are passing an inline object literal as a prop. In JavaScript, object literals create a brand-new reference on every render cycle, which causes `React.memo` shallow equality checks to fail. To fix this, wrap the object in `useMemo` so the reference stays stable across renders."* | **~66 tok** | baseline |
| **`compact`** | `- Inline object prop creates new ref -> breaks React.memo -> re-render.`<br/>`- Fix: wrap object in useMemo.` | **~21 tok** | **−68%** |
| **`nano`** | `inline obj ⇒ new ref ⇒ ≠ memo ⇒ re-render. ∴ useMemo.` | **~14 tok** | **−79%** |

Multiply that across 300+ engineering turns per week — **plus** stopping 200k uncached Prompt Cache misses — and your daily quota lasts **2× to 3× longer**.

---

## 🚀 Quick Install (30 Seconds)

### Option 1: 1-Line Install from Latest GitHub Release

**Windows (PowerShell):**
```powershell
$u=(irm https://api.github.com/repos/Davissss2/Antigravity-Caveman-/releases/latest).assets|? name -like '*.vsix'|select -First 1 -exp browser_download_url; $f="$env:TEMP\antigravity-caveman.vsix"; irm $u -OutFile $f; antigravity --install-extension $f
```

**macOS / Linux (Bash):**
```bash
URL=$(curl -s https://api.github.com/repos/Davissss2/Antigravity-Caveman-/releases/latest | grep -oE 'https://[^"]+\.vsix' | head -n 1) && curl -sL "$URL" -o /tmp/antigravity-caveman.vsix && antigravity --install-extension /tmp/antigravity-caveman.vsix
```
*(Replace `antigravity` with `code` if installing in standard VS Code.)*

### Option 2: Manual `.vsix` Install
1. Download the latest `.vsix` from the [Releases page](https://github.com/Davissss2/Antigravity-Caveman-/releases).
2. In Antigravity IDE / VS Code: `Extensions` → `...` → `Install from VSIX...`.
3. Click **`🦖 Caveman`** in the bottom Status Bar → **Activate** + **Install/Update Quota Guard Plugin**.

### Option 3: Build from Source
```bash
git clone https://github.com/Davissss2/Antigravity-Caveman-.git
cd Antigravity-Caveman-
npm run lint && npm test
npm run package
```

---

## 📈 Real-World Quota Telemetry (25 Sessions / 3,203 Turns)

Most token-saving tools only trim output text. Empirical Antigravity transcript telemetry (**25 real coding sessions / 3,203 model turns**) shows where quota actually goes:

| Metric (25 real sessions, 3,203 turns) | Volume | Why it matters for quota |
| :--- | :---: | :--- |
| **Cached input (`cache_read_tokens`)** | **560.96 M** | Cheap per token (~10–25% of uncached cost), but grows quadratically if sessions drift past 150k–350k |
| **Uncached input (`input_tokens`)** | **41.21 M** | **69% (28.4 M)** came from cache drops: idle TTL expiry (`10.4 M`), async/system prefix shifts (`5.7 M`), direct images (`1.8 M`), mid-session model switches (`1.6 M`) |
| **Model output (`output_tokens`)** | **4.49 M** | Highest quota weight (~4–5× input token cost) and directly controls response latency |

### Realistic Quota Reduction by Layer

| Optimization Layer | Token / Metric Impact | Realistic Total Quota Saved |
| :--- | :--- | :---: |
| **1. Output Compression (`full` / `compact`)** | **−65% to −73%** output tokens (~2–3× faster replies) | **~20–35%** |
| **2. Quota Guard (`PreToolUse`)** | Blocks lockfiles, `>100 KB` `.log/.sql/.json/.csv` dumps, `>350 KB` unranged reads, and heavy-session direct images (avoids 50k–100k × remaining turns) | **~10–20%** |
| **3. Context & Idle Cache-TTL Watchdog** | Keeps chats under ~120k–150k via `/compact` and flags `cold` sessions after `>=4 min` idle (avoids re-warming 150k–350k uncached context) | **~15–25%** |
| **4. Fixed Overhead Hygiene** | Slimmed skill YAML descriptions + `Trim Verbose Skill Descriptions` + 24 KB sanitized diffs | **~3–8%** |
| **Combined Full Stack** | Output compression + small context + **93–95% Prompt Cache hit** | **~45–70% total quota saved** |

> *Honest math:* Output compression alone saves **~20–35%** of total quota because input dominates long threads. Combining Caveman output modes with Quota Guard + Cache/Context Watchdog delivers **~45–70%** real quota savings across multi-turn engineering sessions.

---

## ✨ What's Inside (v3.1)

<p align="center">
  <img src="https://github.com/Davissss2/Antigravity-Caveman-/raw/HEAD/assets/dashboard-preview.png" alt="Antigravity Caveman Interactive Quota Dashboard" width="100%" />
</p>

- **📈 Interactive Quota Dashboard v2 (`Caveman: Open Quota Dashboard`)**:
  - Sleek dark Webview Dashboard with live intensity switcher (`lite` / `full` / `compact` / `ultra` / `nano` / `wenyan-*` / `off`), **`24h` / `7d` / `30d` timeframe selector**, **Quota Guard Shield KPI** (with 1-click reset), **Per-Model Breakdown**, inline **Overhead Audit Summary**, local-timezone turns & Prompt Cache trend SVG chart, visual **Cache-Drop Forensics**, passive auto-refresh on focus, and one-click `Install Hooks Now` banner.
- **💵 Per-Model Weighted USD Savings Estimator + Shareable Savings Card**:
  - Weights API-equivalent USD savings per session model (Opus, Sonnet, Haiku, Gemini Pro/Flash, DeepSeek, GPT/Codex) across both output compression and Prompt Cache hits instead of applying a single model tier globally.
  - Click **`Copy Savings Card`** to copy a clean Markdown telemetry summary (including Quota Guard blocked stats) ready for GitHub, X, Discord, or Reddit.
- **🚀 8 Distinct Output Compression Modes + Live Mid-Chat Switching**:
  - Contradiction-free per-mode rule profiles (`lite`, `full`, `compact`, `ultra`, `nano`, `wenyan-lite`, `wenyan-full`, `wenyan-ultra`).
  - Switching intensity mid-chat applies **immediately on the next turn** via a 1-shot `PreInvocation` directive — **0 extra tokens and 0 Prompt Cache reset** when unchanged.
- **🛡️ Native Antigravity Quota Guard (`PreToolUse`, <15 ms Node)**:
  - Auto-clamps (`largeReadAction: "clamp"`, default) large unranged text files (`>350 KB`), data/log dumps (`>100 KB`), and generated directories (`node_modules`, `.next`, `.nuxt`, `.svelte-kit`, `.venv`, `coverage`, `.turbo`, `dist`, `build`) to 200 lines via `PreToolUse` `overwrite` (saves a retry turn) — or hard-blocks in `"deny"` mode.
  - Strictly blocks lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `go.sum`, `Cargo.lock`, `uv.lock`, `flake.lock`, `Podfile.lock`, `Package.resolved`, `mix.lock`, `gradle.lockfile`, etc.), binary/archive/database blobs (`.sqlite`, `.db`, `.parquet`, `.wasm`, `.zip`, etc.), minified/map bundles (`*.min.js`, `*.map`, even with line bounds), and direct images in heavy sessions (`>=110k` tokens).
  - Supports `.cavemanignore`, `allowPatterns` & `extraBlockPatterns`, and logs block/clamp telemetry (`guard-stats.json`) into the Dashboard (with 1-click Allow) and Savings Card.
- **⏱️ Zero-Token Context & Idle Cache Watchdog + 1-Shot Cold-Cache Brake (`PreInvocation`)**:
  - Reads exact live context tokens from the tail of `transcript.jsonl` (<2 ms) — **0 tokens injected to the model**.
  - Optional **`coldCacheAction`** (`off` default | `ask` | `auto-new-chat` | `warn-only`): stops cold heavy threads (`>=120k` idle `>=4m`) **before calling the model (0 tokens burned)** and offers 3 choices: **`New Chat + Context`** (~1k Smart Handoff v2 extracting goals, touched files from tool calls, recent errors, and git status via official `ConversationService/CreateConversation`), **`Compact Current Chat`**, or **`Continue Here`**.
- **🚦 Smart Status Bar Health Hub + Right-Click Context Menus**:
  - Passively shows live context + cache health (`🦖 Caveman: compact · ~48k · 94%`, or `· ~180k · cold`) with semantic background colors (`normal`, `warning`, `error`).
  - Right-click any `.md`/`.txt`/`.typ`/`.tex` file in Explorer to compress offline, or right-click selected code in the Editor for instant `/caveman-review`.
- **📂 Pure-Node Offline File Compressor (<5 ms, 0 Python, 0 Tokens)**:
  - Compresses `.md`/`.txt`/`.typ`/`.tex` docs locally with non-overwriting backups, sensitive-file guardrails, and exact structural preservation (YAML frontmatter, code blocks including multi-blank-line fences, inline backticks, URLs, paths).
- **🩺 Overhead Auditor & Skill Description Trimmer**:
  - Audits always-on rules, skill YAML frontmatter tokens, enabled MCP servers, duplicate skills, and slow Python hooks — plus multi-select offline trimming for bloated skill descriptions.

---

## 🛡️ 5-Rule Prompt Cache Playbook (Keep Cache Hit >93%)

Every time Prompt Cache breaks on a 200k-token chat, the next single turn pays **~200k uncached input tokens** (up to 10× normal turn cost). Caveman automates detection for all 5 causes:

1. **Don't resume cold heavy chats (`>=80k` idle `>=4 min`)**: Watch the Status Bar for **`· cold`** — copy a ~1k Fresh-Chat Handoff or run `/compact` instead of re-warming 200k uncached tokens.
2. **Compact at ~120k–150k tokens (don't drift to 350k)**: Re-warming a 40k session costs 40k; a miss at 350k costs **8.75× more**.
3. **Never switch models or edit `AGENTS.md` mid-heavy-session**: Changing model or system prefix invalidates 100% of cached input.
4. **Delegate screenshots/images in heavy sessions**: Direct `.png/.jpg/.webp` reads above ~110k tokens fragment Prompt Cache and spike TTFT 3–7×. Quota Guard blocks them automatically and nudges subagent delegation.
5. **Keep fixed per-turn overhead lean**: Always-on rules and every installed skill's YAML `description` are injected every turn. Run `🩺 Audit Token Overhead` and `✂️ Trim Verbose Skill Descriptions`.

---

## 📊 Intensity Levels

| Level | Badge | Est. Output Saved | Rule Description | Example Output |
| :--- | :---: | :---: | :--- | :--- |
| **lite** | ⬜ | ~35% | Drop filler/hedging. Keep full sentences. | *"Wrap in `useMemo` to prevent re-renders caused by new object references."* |
| **full** | 🟦 | ~65% | Classic caveman (default). Drop articles, pronouns, filler. Fragments OK. | *"New object ref each render. Inline object prop = re-render. Use `useMemo`."* |
| **compact** | 🟪 | ~73% | Tighter than `full`, still readable. 1-line bullets, zero intros/recaps, no cryptic symbols. | *"- Inline object prop creates new ref -> re-render. Fix: wrap in `useMemo`."* |
| **ultra** | 🟥 | ~80% | Telegraphic shorthand. Keywords, arrows (`→`), max 15 prose words. | *"Inline obj prop → new ref → re-render. `useMemo`."* |
| **nano** | 🔥 | ~90% | Maximum compression. Logic/math symbols (`∴`, `∵`, `⇒`, `∅`), zero prose. | *"inline obj ⇒ new ref ⇒ re-render. ∴ `useMemo`."* |
| **wenyan-lite** | 🟨 | ~75% | Classical Chinese grammar, light compression. | *"組件頻重繪，以每繪新生對象參照故。以 useMemo 包之。"* |
| **wenyan-full** | 🟧 | ~85% | Fully 文言文 (Classical Chinese). | *"每繪新生對象參照，故重繪；以 useMemo 包之則免。"* |
| **wenyan-ultra** | 🟫 | ~90% | Extreme Classical Chinese shorthand. | *"新參照→重繪。`useMemo`解。"* |

---

## ⚙️ Bundled Skills (7) & Commands

When Caveman Mode is active, Antigravity syncs 7 slimmed skills into `~/.gemini/config/skills/`:

`/caveman` · `/caveman-commit` · `/caveman-review` · `/caveman-compress` · `/cavecrew` · `/caveman-help` · `/caveman-stats`

### Extension Commands (`Ctrl+Shift+P` or click `🦖 Caveman` in Status Bar)

- **`📈 Caveman: Open Quota Dashboard`** — Interactive Webview Dashboard (KPIs, USD estimate, 7-day chart, forensics, live switcher).
- **`📋 Caveman: Copy Savings Card`** — Copy shareable 7-day token & USD savings summary.
- **`🦖 Caveman: Open Menu`** / **`Activate`** / **`Deactivate`** — Toggle Caveman Mode or change intensity.
- **`📊 Caveman: Show Session Stats`** — Output Channel report with Cache Hit %, USD estimate, Cache-Drop Forensics, and 7-day totals.
- **`🔄 Caveman: Copy Fresh-Chat Handoff`** — Build ~1k-token local handoff summary (`transcript.jsonl` + git status, 0 tokens).
- **`❄️ Caveman: Configure Cold-Cache Action`** — Switch between `off`, `ask`, `auto-new-chat`, `warn-only`.
- **`📂 Caveman: Compress Active File`** — Offline pure-Node markdown compression (<5 ms, 0 tokens, out-of-tree backup).
- **`📝 Caveman: Generate Commit Message`** / **`🔍 Code Review`** — Sanitized diffs (lockfiles/maps excluded, 24 KB cap).
- **`🩺 Caveman: Audit Token Overhead`** / **`✂️ Trim Verbose Skill Descriptions`** — Audit & slim fixed per-turn prompt bloat.
- **`🛡️ Caveman: Install/Update Quota Guard Plugin`** — Install/sync native Antigravity hooks in `~/.gemini/config/plugins/antigravity-caveman/`.

---

## ⚙️ Visual IDE Settings (`antigravityCaveman.*`)

Synced automatically to `~/.gemini/config/plugins/antigravity-caveman/config.json`:

- `antigravityCaveman.defaultIntensity`: `lite` | `full` | `compact` | `ultra` | `nano` | `wenyan-*`
- `antigravityCaveman.compress.mode`: `auto` | `local` (pure Node, 0 tokens) | `llm` (Python + Claude)
- `antigravityCaveman.quotaGuard.enabled` / `maxUnrangedKB` (`350`) / `maxDataDumpKB` (`100`) / `imageGuardSessionKB` (`500`) / `allowPatterns` (`[]`) / `extraBlockPatterns` (`[]`)
- `antigravityCaveman.watchdog.enabled` / `verbosity` (`quiet` default | `off` | `verbose`) / `tier1KB` (`700`) / `tier2KB` (`1150`) / `turnWarn` (`30`) / `coldCacheAction` (`off` default | `ask` | `auto-new-chat` | `warn-only`) / `coldBrakeMinTokens` (`120000`)
- `antigravityCaveman.statusBar.showSessionSize`: passive context + cache hit / `cold` badge on focus

Environment overrides (`CAVEMAN_QUOTA_GUARD=0`, `CAVEMAN_MAX_UNRANGED_KB`, `CAVEMAN_MAX_DATADUMP_KB`, `CAVEMAN_IMAGE_GUARD_KB`, `CAVEMAN_WATCHDOG=0`) take precedence over `config.json`.

---

## 🔗 Links & Contributing

| | |
|---|---|
| 📦 **Repository** | [github.com/Davissss2/Antigravity-Caveman-](https://github.com/Davissss2/Antigravity-Caveman-) |
| 🏷️ **Releases** | [Download latest .vsix](https://github.com/Davissss2/Antigravity-Caveman-/releases) |
| 📜 **Changelog** | [CHANGELOG.md](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/CHANGELOG.md) |
| ⚖️ **License** | [MIT](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/LICENSE) |
| 🙏 **Inspired by** | [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman) |

If Antigravity Caveman saves you daily quota, consider **starring the repo** so other Antigravity developers can find it! PRs welcome — run `npm run lint && npm test` before submitting.
