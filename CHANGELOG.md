# Changelog

## 2.1.0

- **Image Cache-Killer Guard**: `hooks/quota-guard.js` now detects direct reads of `.png/.jpg/.webp/.gif` images when the active session transcript exceeds `imageGuardSessionKB` (default 500 KB / ~110k tokens) and blocks them with a prompt-cache protection hint (delegate to read-only subagent or `/compact`).
- **Visual IDE Settings (`contributes.configuration`)**: Added `antigravityCaveman.*` settings for compression mode (`auto|local|llm`), Quota Guard thresholds, Watchdog tiers, and Status Bar session badge — synced live to `~/.gemini/config/plugins/antigravity-caveman/config.json`.
- **Auto-Sync Installed Plugin**: Extension activation automatically upgrades installed plugin hooks/libs whenever a newer `.vsix` version is installed.
- **Status Bar Session Badge**: Passively shows approximate active session size (`· ~XXk`) on window focus with zero background polling.
- **Open VSX Release Automation**: Added optional `ovsx publish` step to `.github/workflows/release.yml` (activates when `OVSX_PAT` secret is set).

## 2.0.0

- **Native Antigravity Plugin (`plugin.json` + `hooks.json`)**: Adds zero-dependency, <15 ms Node lifecycle hooks installable directly via `🛡️ Caveman: Install/Update Quota Guard Plugin`:
  - **`PreToolUse` Quota Guard (`hooks/quota-guard.js`)**: Blocks unranged reads of lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, etc.), minified/map assets, and huge (>350 KB) files to prevent accidental 20k–80k input token spikes.
  - **`PreInvocation` Context Watchdog (`hooks/context-watchdog.js`)**: Monitors session log growth and shows one-shot `user_markdown` `/compact` nudges with **0 model tokens** and zero prompt-cache invalidation.
- **Token Overhead Auditor (`🩺 Caveman: Audit Token Overhead`)**: Scans `~/.gemini/config/` and `.agents/` to report fixed always-on rule tokens per turn, duplicate skills, and slow synchronous Python hooks.
- **Offline Deterministic Compressor (`caveman-compress --local`)**: Compresses markdown prose locally with zero API key and zero external tokens while preserving frontmatter, code blocks, inline code, URLs, paths, and headings; auto-fallback when Claude CLI/API is unavailable.
- **Slimmer `AGENTS.md` Rule Block**: Cut Caveman's own injected system-prompt block by ~55% (~120 tokens vs ~282 tokens) while keeping 100% rule fidelity.

## 1.7.0

- **Core Architecture & Unit Tests**: Extracted pure rule/parsing logic into `lib/core.js` with zero-dependency unit test suite (`npm test`) and syntax linting (`npm run lint`).
- **Fixed `AGENTS.md` marker corruption edge case**: Safely handles missing `<!-- CAVEMAN_END -->` closing markers when updating or removing rules.
- **Fixed `Compress Active File` reliability**: Added `child.on('error')` handling (prevents infinite progress hang if Python is missing), auto-detection of `python`/`py -3`/`python3`, auto-save for dirty buffers, fallback to bundled skill path, and guard against compressing `.original.md` backups.
- **Safer Git execution**: Switched `generateCommit` and `codeReview` from shell `exec` to `execFile` with a 10 MB buffer (fixes special-character filenames and large diffs) and improved multi-root workspace resolution.
- **Improved Session Stats**: Reuses a single `OutputChannel` (fixes channel leak), scans `~/.gemini/antigravity/brain` alongside Gemini/Claude project logs, and handles zero-token sessions cleanly.
- **Enhanced Status Bar UX**: Syncs status bar state on window focus and adds quick-access Tools entries directly inside the Status Bar menu.
- **GitHub & Packaging Polish**: Fixed broken `main` links in `README.md`, synced `nano` mode across docs and skills, optimized `icon.png` size, added `.github/` issue/PR templates, CI workflow, and automated `.vsix` GitHub Release workflow.

## 1.6.0

- **Fixed mode-switching sync bug**: Changing caveman intensity (e.g. from `nano` to `ultra` or vice versa) or deactivating it via VS Code Status Bar Menu or web dashboard now correctly synchronizes the `.caveman-active` flag file, ensuring active terminal sessions immediately reflect the updated style rules instead of staying locked to the previous mode.
- **Detailed Documentation**: Fully updated and improved the README.md and codebase instructions for all commands, capabilities, and settings.

## 1.5.0

- **Fixed Rules Target Path**: Writes strictly to `~/.gemini/config/AGENTS.md` instead of `GEMINI.md` so Antigravity IDE immediately loads the custom rule configurations.
- **Enhanced ultra mode**: Strictly bans conversational words, limits prose to 10-15 tokens, and outputs code/diffs only.
- **Added nano mode**: Extreme symbolic compression level using mathematical and logical symbols (∴, ∵, ⇒, ∅, +, -) for maximum token savings with zero prose.
- **Dynamic Context VS Code Commands**:
  - `🦖 Caveman: Generate Commit Message`: Automatically runs `git diff --cached` (falls back to unstaged diff / status), formats the prompt, and copies it to the clipboard.
  - `🦖 Caveman: Code Review`: Dynamically compiles active file diff (falls back to selection / full text), formats the review request, and copies it to the clipboard.
  - `🦖 Caveman: Show Session Stats`: Scans session logs and displays actual token metrics, turns, and estimated savings in a custom VS Code Output Channel.

## 1.3.0

- **full** mode now drops articles, pronouns and filler — less chatter, only technical facts.
- **ultra** mode now fully telegraphic: zero verbs/pronouns/articles, raw keywords only, X → Y causality, max 3-5 words per line.
- Updated SKILL.md intensity table to reflect new definitions.
- Packaged as `antigravity-caveman-1.3.0.vsix`.

## 1.2.0

- Added MIT License (Davissss2 + Julius Brussee) and aligned publisher metadata.
- Added GitHub links, badges, and contributing guidelines to README.

## 1.1.0

- Ported missing skills: `cavecrew`, `caveman-help`, `caveman-stats`.
- Added command `caveman.compressActiveFile` (`🦖 Caveman: Compress Active File`) to run Python compress script on current file.
- Added README.md and CHANGELOG.md documentation.

## 1.0.0

- Initial release.
- Status bar item and QuickPick menu.
- Caveman modes: `lite`, `full`, `ultra`, `wenyan-lite`, `wenyan-full`, `wenyan-ultra`.
- Core skills: `caveman`, `caveman-commit`, `caveman-review`, `caveman-compress`.
