# 🦖 Antigravity Caveman Mode — Save up to 75% of your AI Tokens!

> **"Why use many token when few do trick"**

[![CI](https://github.com/Davissss2/Antigravity-Caveman-/actions/workflows/ci.yml/badge.svg)](https://github.com/Davissss2/Antigravity-Caveman-/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Davissss2/Antigravity-Caveman-?style=flat&label=Release)](https://github.com/Davissss2/Antigravity-Caveman-/releases)
[![Stars](https://img.shields.io/github/stars/Davissss2/Antigravity-Caveman-?style=flat)](https://github.com/Davissss2/Antigravity-Caveman-/stargazers)
[![Issues](https://img.shields.io/github/issues/Davissss2/Antigravity-Caveman-?style=flat&label=Issues)](https://github.com/Davissss2/Antigravity-Caveman-/issues)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat)](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/LICENSE)

Antigravity Caveman is a lightweight, zero-dependency extension that optimizes context window usage and response speed in Antigravity IDE (and VS Code-based editors). It injects global conciseness rules into `~/.gemini/config/AGENTS.md` and deploys 7 specialized agent skills so models respond with maximum density while keeping 100% technical accuracy.

---

## ⚡ Key Features

- **🚀 Token Reduction**: Cut ~65–90% of output tokens depending on intensity level (`full`, `compact`, `ultra`, `nano`) for faster responses.
- **🛡️ Native Antigravity Quota Guard (`PreToolUse`)**: Ultra-fast (<15 ms Node) hook blocks accidental full reads of lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`), minified bundles (`*.min.js`, `*.map`), large data/log dumps (`>100 KB` `.log/.sql/.csv/.json/.svg`), `>350 KB` unranged files, and direct `.png/.jpg/.webp` image reads in heavy sessions (protecting Prompt Cache against 3–7x TTFT/quota spikes).
- **⏱️ Zero-Token Context & Cache Watchdog (`PreInvocation`)**: Reads exact context tokens from transcript tail (<2 ms) and alerts via `user_markdown` on `/compact` thresholds or Prompt Cache drops — injecting **0 tokens** to the model.
- **📊 Real Antigravity Session Stats**: Reads native Antigravity `PLANNER_RESPONSE` token telemetry (`input_tokens`, `cache_read_tokens`, `output_tokens`), showing real Cache Hit %, live context size, and estimated output tokens saved.
- **🎛️ Visual IDE Settings + Auto-Sync Plugin**: Configure all guard/watchdog thresholds and offline compression mode from VS Code Settings UI (`antigravityCaveman.*`), auto-synced to the native plugin on every upgrade.
- **🩺 Token Overhead Auditor**: Scans `~/.gemini/config/`, `.agents/`, `mcp_config.json`, and recent session logs to expose bloated always-on rules, skill frontmatter overhead, MCP count, duplicate skills, cache drops, and slow synchronous Python hooks.
- **📂 One-Click Pure-Node Offline File Compression**: Compress markdown/text docs (`CLAUDE.md`, notes) in <5 ms with **0 Python dependency / 0 API key / 0 tokens** (`--local` or `auto` offline) or Claude LLM (`--llm`), with automatic out-of-tree backups.
- **✂️ Trim Verbose Skill Descriptions**: One-click multi-select tool compresses bloated YAML `description` frontmatter across installed skills to cut fixed per-turn system-prompt overhead.
- **🌐 Universal Language Support**: Compresses style, not language — Spanish, English, Portuguese, French, etc. stay intact.
- **🦖 Built-in Status Bar Hub**: Toggle Caveman Mode, switch intensity, run audits, or install the native hooks plugin directly from the Status Bar.
- **🛠️ 7 Specialized Skills Included**: Auto-installed into `~/.gemini/config/skills/` on activation and cleanly removed on deactivation.

---

## 📊 Intensity Levels

| Level | Badge | Rule Description | Example Output |
| :--- | :---: | :--- | :--- |
| **lite** | ⬜ | Drop filler/hedging. Keep full sentences. | *"Wrap in `useMemo` to prevent re-renders caused by new object references."* |
| **full** | 🟦 | Classic caveman (default). Drop articles, pronouns, filler. Fragments OK. | *"New object ref each render. Inline object prop = re-render. Use `useMemo`."* |
| **compact** | 🟪 | Tighter than `full`, still readable. One-line bullets, zero intros/recaps, no cryptic symbols. | *"Inline object prop creates new ref -> re-render. Fix: wrap in `useMemo`."* |
| **ultra** | 🟥 | Telegraphic shorthand. Keywords, arrows (`→`), max 10–15 prose words. | *"Inline obj prop → new ref → re-render. `useMemo`."* |
| **nano** | 🔥 | Maximum compression. Logic/math symbols (`∴`, `∵`, `⇒`, `∅`), zero prose. | *"obj ref ⇒ re-render. `useMemo`."* |
| **wenyan-lite** | 🟨 | Classical Chinese grammar, light compression. | *"組件頻重繪，以每繪新生對象參照故。以 useMemo 包之。"* |
| **wenyan-full** | 🟧 | Fully 文言文 (Classical Chinese). | *"每繪新生對象參照，故重繪；以 useMemo 包之則免。"* |
| **wenyan-ultra** | 🟫 | Extreme Classical Chinese shorthand. | *"新參照→重繪。useMemo Wrap。"* |

---

## ⚙️ Skills Guide

When Caveman Mode is active, Antigravity automatically loads these 7 skills:

1. **`/caveman [lite|full|compact|ultra|nano|wenyan]`**: Switch the current conversation's compression level.
2. **`/caveman-commit`**: Analyzes staged/unstaged changes and generates a Conventional Commit message (≤50 chars) focusing on *why*.
3. **`/caveman-review`**: Audits a diff or file and outputs terse one-line findings: `L123: 🔴 bug: user can be null. Add guard.`
4. **`/caveman-compress <file>`**: Compresses markdown/text reference files into caveman prose while preserving code blocks, URLs, and frontmatter.
5. **`/cavecrew`**: Presets guide to delegate work to compressed subagents (`investigator`, `builder`, `reviewer`).
6. **`/caveman-help`**: Displays a one-shot quick-reference card of all modes and skills.
7. **`/caveman-stats`**: Reports session token usage and estimated savings.

---

## ⌨️ Extension Commands

Click `🦖 Caveman` in the Status Bar or press `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS):

- **`🦖 Caveman: Open Menu`**: Opens the Status Bar QuickPick hub (toggle, intensity switch, and all tools).
- **`🦖 Caveman: Activate`**: Pick an intensity level and enable rules + skills.
- **`🛑 Caveman: Deactivate`**: Revert AI to normal mode and clean up rules/skills.
- **`🦖 Caveman: Compress Active File`**: Saves and compresses the active markdown/text document (auto-detects `python`/`py`/`python3`).
- **`🦖 Caveman: Generate Commit Message`**: Gathers staged diff (fallback: unstaged diff → `git status --short`), wraps it in `/caveman-commit`, and copies to clipboard.
- **`🦖 Caveman: Code Review`**: Gathers `git diff HEAD` for the active file (fallback: selection → full file → workspace diff), wraps it in `/caveman-review`, and copies to clipboard.
- **`🦖 Caveman: Show Session Stats`**: Scans Antigravity/Gemini/Claude `.jsonl` session logs and displays tokens, turns, and estimated savings in the `🦖 Caveman Stats` Output Channel.
- **`🩺 Caveman: Audit Token Overhead`**: Audits always-on rules, duplicate skills, and slow sync hooks across `~/.gemini/config/` and active workspace `.agents/`.
- **`🛡️ Caveman: Install/Update Quota Guard Plugin`**: Installs the native Antigravity plugin (`plugin.json` + `hooks.json` + Node hooks) into `~/.gemini/config/plugins/antigravity-caveman/`.

---

## 🛠️ Installation & Requirements

### Option 1: Install from `.vsix` (Recommended)
1. Download the latest `.vsix` from the [Releases page](https://github.com/Davissss2/Antigravity-Caveman-/releases).
2. In Antigravity IDE / VS Code: `Extensions` → `...` → `Install from VSIX...`.

### Option 2: Build from Source
```bash
git clone https://github.com/Davissss2/Antigravity-Caveman-.git
cd Antigravity-Caveman-
npm test
npm run package
```
This generates `antigravity-caveman-<version>.vsix` ready to install via `Install from VSIX...`.

### Optional Requirements (`Compress Active File`)
- **Python 3** in `PATH` (`python`, `python3`, or Windows `py -3`).
- **Offline mode works out of the box** (zero API key, zero external tokens). If `ANTHROPIC_API_KEY` or `claude` CLI is present, `--auto` uses LLM compression; pass `--local` to force offline compression.

### Settings & Environment Overrides
Configure directly in **IDE Settings → Extensions → Antigravity Caveman** (`antigravityCaveman.*`), synced automatically to `~/.gemini/config/plugins/antigravity-caveman/config.json`:
- `antigravityCaveman.compress.mode`: `auto` | `local` | `llm`
- `antigravityCaveman.quotaGuard.enabled` / `maxUnrangedKB` (350) / `imageGuardSessionKB` (500)
- `antigravityCaveman.watchdog.enabled` / `tier1KB` (500) / `tier2KB` (1000) / `turnWarn` (20)
- `antigravityCaveman.statusBar.showSessionSize`: show passive `~XXk` session badge on focus

Environment variables (`CAVEMAN_QUOTA_GUARD=0`, `CAVEMAN_MAX_UNRANGED_KB`, `CAVEMAN_IMAGE_GUARD_KB`, `CAVEMAN_WATCHDOG=0`) override `config.json`.

### Automated Publishing (GitHub Releases + Open VSX)
Pushing a `v*` tag triggers [release.yml](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/.github/workflows/release.yml) to build and attach the `.vsix` to GitHub Releases — and automatically publishes to **Open VSX** when the `OVSX_PAT` repository secret is configured.

---

## 🔗 Links

| | |
|---|---|
| 📦 **Repository** | [github.com/Davissss2/Antigravity-Caveman-](https://github.com/Davissss2/Antigravity-Caveman-) |
| 🏷️ **Releases** | [Download latest .vsix](https://github.com/Davissss2/Antigravity-Caveman-/releases) |
| 🐛 **Report a Bug** | [Open Bug Report](https://github.com/Davissss2/Antigravity-Caveman-/issues/new?template=bug_report.md) |
| 💡 **Request a Feature** | [Request Feature](https://github.com/Davissss2/Antigravity-Caveman-/issues/new?template=feature_request.md) |
| 📋 **All Issues** | [github.com/.../issues](https://github.com/Davissss2/Antigravity-Caveman-/issues) |
| 📜 **Changelog** | [CHANGELOG.md](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/CHANGELOG.md) |
| ⚖️ **License** | [MIT](https://github.com/Davissss2/Antigravity-Caveman-/blob/master/LICENSE) |
| 🙏 **Based on** | [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman) |

---

## 🤝 Contributing

Pull requests welcome! Open an issue first for large changes.

1. Fork the repo
2. Create your branch: `git checkout -b feat/my-feature`
3. Run checks: `npm run lint && npm test`
4. Commit: `git commit -m 'feat: add my feature'`
5. Push: `git push origin feat/my-feature`
6. Open a Pull Request

---

*Made with 🦖 by [Davissss2](https://github.com/Davissss2) — based on [caveman](https://github.com/JuliusBrussee/caveman) by Julius Brussee.*
