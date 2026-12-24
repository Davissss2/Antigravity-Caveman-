# Changelog

## 3.5.0

- **Zero-Dependency Ultra-Lean MCP Server (`mcp/server.js`, `lib/mcp.js`, `mcp_config.json`)**:
  - Ships 2 high-leverage eager tools (<240 tokens schema total, 6 KB hard output cap, zero npm dependencies, zero extra `AGENTS.md` bloat):
    - `caveman_scan`: 1-call batched read-only repo probe (`tree`, `grep` with `rg` fast-path + Node fallback, multi-language `outline`, bounded `slices`, and lockfile-filtered `git`), replacing 4–6 sequential shell/read turns.
    - `caveman_check`: runs up to 6 `lint`/`test`/`build` commands in parallel, collapses passing output to 1 line, returns condensed failures only, and blocks destructive commands (`rm -rf`, `git push`, `git reset --hard`, `DROP TABLE`, etc.).
- **1-Shot `SessionStart` Repo Micro-Map & Subagent Routing (`hooks/session-start.js`, `lib/snapshot.js`, `lib/modes.js`)**:
  - Injects a compact ~200-token workspace map once at session startup (stack, 2-level layout, npm scripts, git branch/dirty count) — cached for the entire session to skip initial exploration turns.
  - Added 1-line speed/quota routing hint inside Caveman's `AGENTS.md` block (batch via `caveman_scan`, verify via `caveman_check`, delegate broad scans/images to `flash` subagent).
- **1-Click Dashboard Toggles (`lib/dashboard.js`, `extension.js`, `package.json`)**:
  - Added `MCP Scan/Check` (`antigravityCaveman.mcp.enabled`) and `Session Map` (`antigravityCaveman.sessionMap.enabled`) toggles in Dashboard & Settings, syncing `mcp_config.json` and `hooks.json` directly (0 schemas / 0 spawns when OFF).

## 3.4.0

- **Quota Guard v2 — PDF Text-First, Media Fix & Realistic Thresholds (`lib/quota.js`, `hooks/quota-guard.js`, `lib/config.js`)**:
  - Fixed critical bug injecting invalid `StartLine`/`EndLine` onto PDFs, spreadsheets, and native audio/video files (which broke `read_file` and caused token-burning retry loops).
  - Added `antigravityCaveman.quotaGuard.pdfTextFirst` (default `true`): rewrites `read_file` PDF/DOCX/PPTX calls without explicit `DocumentOptions.ContentLayers` to `["page_text"]` (up to 10 pages), saving ~85% tokens and protecting Prompt Cache; downgrades explicit `page_image` / spreadsheet `visual` layers to `MediaResolution: "low"` in heavy sessions.
  - Lowered default unranged text clamp thresholds to match `read_file`'s 46 KB / 800-line ceiling (`maxUnrangedKB: 80`, `maxDataDumpKB: 48`, `maxGeneratedBytes: 64 KB`).
  - Fixed `.cavemanignore` workspace lookup to read Antigravity's `payload.cwd` / `payload.workspacePaths[0]` and added `PLUGIN_DATA` persistence for `guard-stats.json`.
- **Zero-Spawn Hook Sync & `PreInvocation` Fast-Exit (`hooks/context-watchdog.js`, `extension.js`, `lib/modes.js`)**:
  - `writePluginConfigFile()` now syncs `enabled` flags directly into installed `hooks.json` so disabled hooks incur **0 Node.js process spawns (0 ms)** and upgrades never re-enable disabled hooks.
  - Added zero-I/O fast-exit in `context-watchdog.js` on intra-turn tool loops (`invocationNum > 0` with `initialNumSteps`), sampling context growth only every 5th round and skipping `modeSync`/`coldCache` until the next turn (`invocationNum === 0`).
  - Fixed mid-session `modeSync` detection on Turn 2+ when Antigravity resets `invocationNum` to `0` (`initialNumSteps > 0`).
- **Leaner Fixed Overhead & Actionable Quota Tools (`lib/audit.js`, `lib/savings.js`, `lib/dashboard.js`, `lib/modes.js`, `extension.js`, `skills/`)**:
  - Tightened `AGENTS.md` Caveman block and trimmed core skill YAML descriptions; added `skillsPreset: "none"` (0 skill frontmatter tokens/turn).
  - Defaulted `compress.mode` to `'local'` (pure Node.js offline, <5 ms, zero `claude`/`python` subprocess probes) and removed deprecated legacy Cold-Cache toggles.
  - Fixed `lib/audit.js` counting disabled plugins from `config.json`, added active hot-path hook detection, and added 1-click `Compress Heavy Always-On Rules` (`caveman.compressHeavyRules`).
  - Added Dashboard `Quota Burn Split & Next Best Action` widget, inline 1-click hook toggles, always-on passive `· cold` Status Bar badge, updated Gemini 4 `Neon` (`$3/$0.15/$15`) and `Hydrogen` (`$1.50/$0.075/$7.50`) reference pricing, and fixed `Show Session Stats` omitting `clampedCount`.

## 3.3.1

- **Cache-Write Telemetry, Audit Dedupe & Cross-Platform CI (`lib/transcript.js`, `lib/savings.js`, `lib/audit.js`, `extension.js`, `.github/workflows/ci.yml`)**:
  - Wired `cache_creation_input_tokens` / `cacheWriteTokens` end-to-end across transcript parsing, tail metrics, multi-session aggregation, and Claude 1.25x spend estimation.
  - Deduplicated pure overhead audit logic between sync and async paths in `lib/audit.js`.
  - Expanded GitHub CI to an `ubuntu-latest` + `windows-latest` matrix with automated `vsce ls` leak checking.

## 3.3.0

- **Quota Guard Auto-Clamp & Security (`lib/quota.js`, `hooks/quota-guard.js`, `hooks/context-watchdog.js`, `lib/config.js`, `package.json`)**:
  - Added `antigravityCaveman.quotaGuard.largeReadAction` (`clamp` default | `deny`): auto-clamps large unranged or `>200`-line text reads (`large_file`, `datadump`, `generated`) to 200 lines via `PreToolUse` `overwrite` (saving a retry turn) and tracks `clampedCount` in `guard-stats.json`.
  - Hardened minified/map blocking (`*.min.js`, `*.min.css`, `*.bundle.js`, `*.map`) to block even 1-line ranged reads.
  - Security: stopped persisting `ANTIGRAVITY_CSRF_TOKEN` in `cold-brake-signal.json` on disk (POSIX `0o600` is ignored on Windows ACLs); extension uses in-memory env token when available or falls back to clipboard handoff.
- **Dashboard Incremental Refresh & 1-Click Allow (`lib/dashboard.js`, `extension.js`)**:
  - Switched Dashboard updates to `webview.postMessage` body patching (`buildDashboardBodyHtml`) preserving scroll position and eliminating full-DOM reload flicker.
  - Added `Recent Quota Guard Activity` panel showing recent `DENY`/`CLAMP` events with 1-click `Allow` (writes to `.cavemanignore` or global `quotaGuard.allowPatterns`).
- **Pricing Expansion (`lib/savings.js`)**:
  - Added `helium` and `orchestrator` model aliases plus optional `cacheWriteTokens` cost accounting (1.25x input on Claude).

## 3.2.1

- **Hook & Lifecycle Hardening (`hooks/context-watchdog.js`, `extension.js`, `lib/quota.js`)**:
  - Fixed mid-chat mode switches being silently dropped after a Cold-Cache Brake when `AGENTS.md` mtime was >2s old: deferring `modeSync` now preserves `agentsMtimeMs`, `agentsSize`, and `agentsPath` alongside `lastIntensity`.
  - Made `cold-brake-signal.json` writes atomic (`tmp` + `renameSync`) and added automatic >30s TTL pruning in both `context-watchdog.js` and `extension.js` activation so unclaimed signals never linger on disk.
  - Fixed `startColdBrakeWatcher` leaking `context.subscriptions` disposables and orphan debounce timers across repeated configuration changes.
  - Expanded `autoSyncInstalledPlugin` self-healing checks to cover all 6 hook/core submodules (`config.js`, `modes.js`, `quota.js`, `savings.js`, `transcript.js`, `watchdog.js`).
  - Made `recordQuotaGuardBlock` writes to `guard-stats.json` atomic to prevent JSON corruption under parallel `read_file` bursts.
- **Pricing, Watchdog & Version Polish (`lib/savings.js`, `lib/watchdog.js`, `lib/dashboard.js`)**:
  - Reordered `gpt-frontier` ahead of `gemini-pro` so `gpt-*-pro` / `o3-pro` no longer collide with Gemini Pro, added `hydrogen` / `carbon` model matching, and updated Opus reference pricing to `$5/$0.50/$25`.
  - Respected `watchdog.verbosity = 'off'` on inline `Idle Cache` banners when `coldCacheAction` is active below the brake threshold.
  - Replaced hardcoded version fallbacks in `lib/dashboard.js` and `extension.js` with dynamic `package.json` lookup.

## 3.2.0

- **Faster Hooks, Silent Mode & Skills Presets (`hooks/`, `lib/`, `extension.js`, `package.json`)**:
  - Added master Silent Mode (`antigravityCaveman.silentMode`), Skills Preset selector (`minimal` / `core` / `all`), faster hook cold-start paths (mtime fast-path + lazy transcript loading), async transcript/overhead caching, and CI/Release workflow hardening.

## 3.1.1

- **Quiet-by-Default Watchdog (`antigravityCaveman.watchdog.verbosity`, `lib/watchdog.js`, `extension.js`, `lib/dashboard.js`)**:
  - Eliminated mid-chat banner spam during autonomous agent loops: new default **`quiet`** emits at most **1 single-line critical alert** above `~255k` tokens (no Tier 1 or Cache Drop banners cluttering the chat; Status Bar and Dashboard still show live health passively).
  - Added 3 modes (`quiet` default | `off` zero inline chat banners | `verbose` full Tier 1/Tier 2/Cache Drop alerts with an 8-step anti-spam cooldown), configurable in 1 click from the Status Bar menu (`🔕 Watchdog Alerts`) or Dashboard (`Watchdog: quiet`).
  - Raised default Watchdog thresholds (`tier1KB: 700` ~155k, `tier2KB: 1150` ~255k, `turnWarn: 30`) to match modern large-context sessions.

## 3.1.0

- **Critical Dashboard & Telemetry Fixes (`extension.js`, `lib/transcript.js`, `lib/savings.js`, `lib/compress.js`)**:
  - Fixed `COLD` badge never appearing in Dashboard (`isSessionCacheCold` returned boolean instead of `{ cold, idleMinutes }` -> added `getColdCacheStatus` using exact last turn timestamp).
  - Fixed multi-session USD savings skew by weighting per-model pricing (`estimateAggregateCostMetrics`, plus DeepSeek & Codex tiers) instead of applying only the latest session's model to all 7d/30d sessions.
  - Fixed `findLatestSessionLogAsync` unnecessarily scanning `~/.gemini/config/projects` and `~/.claude/projects` on every focus even when a brain transcript already existed.
  - Fixed `compressMarkdownLocal` collapsing 3+ blank lines inside fenced code blocks (which caused post-compression fence validation to abort compression); blank-line collapsing now runs only outside fences.
  - Fixed concurrent Dashboard render races (`dashboardRenderSeq`) and added 15s Overhead Audit caching during rapid timeframe switches.
  - Switched daily trend bucketing to local timezone (`formatLocalDateKey`), deduplicated async/sync aggregation helpers, parallelized transcript parsing in batches of 6, and added Gemini `usageMetadata` support.
- **Quota Guard Shield & Extended Filters (`lib/quota.js`, `hooks/quota-guard.js`, `lib/config.js`)**:
  - Persists block telemetry (`guard-stats.json`) with blocked count, category breakdown, estimated tokens avoided, and 1-click Dashboard reset (surfaced in Dashboard, `Show Session Stats`, and Savings Card).
  - Added extended lockfiles (`uv.lock`, `flake.lock`, `Podfile.lock`, `Package.resolved`, `mix.lock`, `gradle.lockfile`, `packages.lock.json`, `pipfile.lock`, `pdm.lock`, `shrinkwrap.yaml`), binary/DB/archive blocking (`.sqlite`, `.db`, `.parquet`, `.wasm`, `.zip`, etc.), extended generated dirs (`.nuxt`, `.svelte-kit`, `.venv`, `coverage`, `.turbo`), and user-configurable `allowPatterns` / `extraBlockPatterns`.
- **Dashboard v2 & Onboarding (`lib/dashboard.js`, `extension.js`, `package.json`)**:
  - Added `24h` / `7d` / `30d` timeframe selector, Classical Chinese (`wenyan-*`) dropdown switcher, Quota Guard Shield KPI, Per-Model Breakdown card, inline Overhead Audit Summary card, passive focus auto-refresh, one-click `Install Hooks Now` banner, and one-time first-run onboarding toast.
  - Added Explorer context menu (`Compress Active File` on `.md`/`.txt`/`.typ`/`.tex`) and Editor context menu (`Code Review` on selection).
- **Smart Handoff v2 (`lib/transcript.js`)**: Extracts modified files from edit tool calls (`toolCall`, `tool_calls`, `tool_name`/`tool_input`) and recent test/error lines in addition to user goals and assistant notes.

## 3.0.0

- **Interactive Quota Dashboard (`📈 Caveman: Open Quota Dashboard`, `lib/dashboard.js`)**: Zero-dependency dark VS Code Webview Dashboard with live intensity quick-switcher pills (`lite`, `full`, `compact`, `ultra`, `nano`, `off`), 4 KPI hero cards, 7-day daily turns & Prompt Cache trend SVG chart, visual Cache-Drop Forensics breakdown, one-click tool actions, and strict CSP + HTML escaping.
- **API-Equivalent USD Savings Estimator (`lib/savings.js`)**: Automatically maps active model families (Opus, Sonnet, Haiku, Gemini Pro/Flash, GPT, Frontier ref) to transparent public reference rates and displays estimated API-equivalent USD saved across both output compression and Prompt Cache hits in the Dashboard and `Show Session Stats`.
- **Shareable Savings Card (`📋 Caveman: Copy Savings Card`)**: One-click command and Dashboard button that copies a clean Markdown summary of your 7-day Cache Hit %, output tokens saved, and API-equivalent USD saved ready to share in GitHub, X, Discord, or Reddit.
- **Quota Guard Image Bug Fix (`lib/quota.js`)**: Fixed >350 KB images in light sessions falling through to the text `maxUnrangedBytes` rule (which asked for `StartLine/EndLine` on binary images). Heavy-session image cache protection remains active.
- **Visual Assets & 1-Command Installer (`assets/`, `README.md`)**: Added custom GitHub hero banner, `1280x640` OpenGraph social preview, retina SVG Before-vs-After telemetry graphic, side-by-side token benchmark, and PowerShell/Bash 1-line `.vsix` installers.

## 2.9.0

- **Modular Core & Faster Hook Startup (`lib/config.js`, `lib/modes.js`, `lib/transcript.js`, `lib/quota.js`, `lib/watchdog.js`, `lib/compress.js`, `lib/audit.js`)**: Split monolithic `lib/core.js` into focused submodules (keeping `lib/core.js` as a backwards-compatible barrel). `hooks/quota-guard.js` now skips transcript I/O completely for non-image `read_file` calls, and `hooks/context-watchdog.js` reads only the last 512 KB for `auto-new-chat` handoffs.
- **Non-Blocking Extension I/O (`extension.js`)**: Converted `findLatestSessionLog`, `updateStatusBar` (5s TTL cache + single rule read), `showStatsCommand` (single-pass parsing + cached async 7-day aggregation), `findPythonCommand`, and `hasClaudeBackend` (with Windows `.cmd` support) to async so Alt-Tab and stats never freeze the Extension Host.
- **Security & Multi-Window Reliability (`extension.js`, `hooks/context-watchdog.js`)**: `cold-brake-signal.json` is written with mode `0o600`, omits `csrfToken` when auto-handoff already succeeded, and is claimed atomically by the focused window and deleted immediately from disk. Plugin sync copies in-place without deleting `hooks/` or `lib/` first, avoiding `MODULE_NOT_FOUND` races.
- **Compressor & Watchdog Bug Fixes (`lib/compress.js`, `lib/watchdog.js`, `lib/transcript.js`)**: Fixed `$&`/`$1`/`$$` replacement corruption in protected code/URLs, stopped stripping Spanish `"a"`, preserved CRLF endings, added `SENSITIVE_NAME_TOKENS` + 500 KB cap + post-compression structural validation + non-overwriting hashed backups, added progressive tail expansion (64 KB -> 256 KB -> 1 MB), compaction state reset + stale temp cleanup, `modeSync` preservation across Cold-Cache `terminate`, `GEMINI.md` hook fallback, `http`/`https`/IPv6 endpoint parsing, and `defaultIntensity` preselection.

## 2.8.0

- **Fixed Distinct Intensity Modes (`lib/core.js`, `skills/caveman/SKILL.md`)**: Replaced the shared boilerplate rule block with contradiction-free per-mode profiles (`INTENSITY_PROFILES`) and concrete inline 1-line examples for all 8 modes (`lite`, `full`, `compact`, `ultra`, `nano`, `wenyan-lite`, `wenyan-full`, `wenyan-ultra`). Fixes `lite` being forced into caveman fragments, `ultra`/`nano` being contradicted by `[thing] [action]`, `wenyan-*` being overridden by "Preserve user's language", and other plugins' generic brevity rules flattening all modes into one style.
- **Live Mid-Chat Mode Switching (`hooks/context-watchdog.js`)**: Antigravity snapshots `<RULE[user_global]>` (`CustomizationSnapshot`) per conversation, so editing `AGENTS.md` mid-chat never took effect in an active chat. `PreInvocation` now tracks `lastIntensity` per conversation and injects a 1-shot `systemMessage` directive (plus inline `user_markdown` confirmation) ONLY when intensity actually changes or Caveman is activated/deactivated — applying immediately on the next turn with 0 tokens and 0 Prompt Cache impact when unchanged.
- **Clean Native Plugin Sync (`extension.js`)**: Cleans stale destination `hooks/` and `lib/` directories before copying during plugin install/upgrade, preventing nested duplicate folders.

## 2.7.0

- **Unified Cold-Cache Mode Control (`antigravityCaveman.watchdog.coldCacheAction`, default `off`)**: Off by default so it never interrupts unless enabled. Switch anytime between `off` (disabled), `ask` (1-shot brake + interactive buttons), `auto-new-chat` (automatic fresh-chat handoff with zero prompts), or `warn-only` (silent reminder, never blocks).
- **One-Click Disable & Menu Switcher**: Added `Disable Brake` button directly inside the Cold-Cache popup and `❄️ Cold-Cache Action: <mode>` right inside the Status Bar menu (`caveman.configureColdCache`).

## 2.6.0

- **Interactive 3-Button Cold-Cache Prompt (`extension.js` + `hooks/context-watchdog.js`)**: When the 1-shot Cold-Cache Brake fires (0 tokens burned), the extension listens via zero-polling `fs.watch` on `cold-brake-signal.json` and pops up a 3-button IDE notification:
  - **`New Chat + Context`**: Builds a compact ~1k-token handoff (goals + assistant state + git status + pending prompt), automatically spawns a new chat via official `ConversationService/CreateConversation` when available, and copies to clipboard as guaranteed fallback.
  - **`Compact Current Chat`**: Copies `/compact` to clipboard for instant 1-paste execution.
  - **`Continue Here`**: Re-copies your pending prompt so resending immediately proceeds through the unlocked 1-shot brake.

## 2.5.0

- **1-Shot Cold-Cache Brake (`PreInvocation` `terminationBehavior: "terminate"`)**: Stops turns **before calling the model (0 tokens burned)** when resuming a heavy (`>=120k`) cold (`>=4m` idle) conversation, preventing accidental 120k–350k uncached input spikes. Strictly 1-shot per idle pause — resending proceeds immediately, and `/compact` is never blocked.
- **Official Auto-Handoff (`ConversationService/CreateConversation`)**: Optional `antigravityCaveman.watchdog.autoHandoffEnabled` automatically spawns a clean new conversation pre-seeded with a ~1k-token local Node handoff summary when Cold-Cache Brake triggers (~99% cheaper than cold `/compact`).
- **One-Click `🔄 Caveman: Copy Fresh-Chat Handoff`**: Extracts recent user goals, latest assistant state, git branch, and `git status --short` in <10 ms (0 tokens) ready to paste into a brand-new chat.

## 2.4.0

- **Idle Prompt-Cache TTL Detector (`isSessionCacheCold`)**: Status Bar now flags heavy idle sessions (`>=80k` context idle `>=4 min`) as `· ~XXk · cold` BEFORE you send the next prompt, and Context Watchdog emits a one-shot zero-token alert when resuming a cold heavy thread so you can `/compact` or start a fresh chat instead of paying 100% uncached input.
- **Cache-Drop Forensics in `Caveman Stats` (`analyzeSessionCacheDrops`)**: Diagnoses every session cache drop (`hit <70%`) by root cause (`Idle TTL >3m`, `Model switch`, `Image/media`, `Async/system msg`, `Compaction/shrink`) with exact uncached token burn per cause.
- **Empirical Quota & Cache Guide in README**: Documented real Antigravity transcript telemetry (25 sessions / 3,203 turns), honest total quota savings ranges (20–35% output-only, 45–70% full stack), and the 5-Rule Prompt Cache Playbook.

## 2.3.0

- **Auto-Sync Bundled Skills & Rules on Upgrade**: `autoSyncInstalledPlugin()` now refreshes `~/.gemini/config/skills/` and active `AGENTS.md` micro-rules whenever the extension upgrades, preventing stale skill definitions after `.vsix` updates.
- **Diff Sanitizer & 24 KB Token Cap (`Generate Commit Message` & `Code Review`)**: Automatically excludes lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `Cargo.lock`, `go.sum`) and minified/map assets from copied diffs, prepending `--stat` and capping huge diffs at 24 KB to protect context/quota.
- **Smart Status Bar Health & Cache Hit %**: Shows live context + Prompt Cache Hit % (`· ~48k · 94%`) and adapts background color semantically (`normal` <110k, `warning` >=110k, `error` >=220k or Cache Hit <50%).
- **Mid-Session Cache-Reset Notice**: Switching intensity during a heavy active chat (>50k tokens) now warns that updating `AGENTS.md` invalidates Prompt Cache on the next turn.

## 2.2.0

- **Critical Fix — `PreToolUse` Quota Guard Allow Contract (`hooks/quota-guard.js`)**: Antigravity requires `{"decision":"allow"}` for permitted tool calls; returning `{}` caused silent denials on normal `read_file` calls. Fixed across all non-deny/fallback paths.
- **Fixed Antigravity Session Stats (`lib/core.js`, `extension.js`, `skills/caveman-stats`)**: `parseSessionLog()` now reads native Antigravity top-level `PLANNER_RESPONSE` fields (`input_tokens`, `cache_read_tokens`, `output_tokens`), excludes `GENERIC` tool echoes from turn counts, computes **Prompt Cache Hit %** and **Current Context Window**, and eliminates `0` / `N/A` reports.
- **New `compact` Intensity Mode**: Added readable intermediate mode between `full` and `ultra` (~73% estimated output savings) — shorter one-line bullets with zero intros/recaps and no cryptic math symbols.
- **Real-Token Tail Reader (`readTailSessionMetrics`)**: Status Bar badge, Image Cache-Killer Guard, and Context Watchdog now read exact live context tokens from the last 64 KB of `transcript.jsonl` (<2 ms) instead of guessing by file size, and Watchdog alerts once on Prompt Cache drops (<35% hit rate).
- **Data/Log Dump Quota Guard**: Blocks unranged reads of large data dumps (`.log`, `.sql`, `.csv`, `.json`, `.jsonl`, `.xml`, `.svg`, `.har` > `100 KB` default, configurable via `antigravityCaveman.quotaGuard.maxDataDumpKB`) without affecting normal code files.
- **Lower Fixed Token Overhead**: Slimmed YAML `description` frontmatter across all 7 bundled skills (~40-50% smaller per-turn progressive disclosure footprint), added compact subagent return rule to `AGENTS.md`, and modernized `cavecrew`, `caveman-stats`, `caveman-compress`, and `caveman-help` for native Antigravity.
- **Expanded Overhead Auditor & Faster Log Lookup**: `Audit Token Overhead` now reports per-turn skill frontmatter tokens, enabled MCP server count, and recent session Cache Hit health; `findLatestSessionLog()` uses fast O(N) Antigravity `brain/` scanning preferring compact `transcript.jsonl`.
- **Pure-Node Offline Compressor & Skill Description Trimmer**: Ported deterministic `--local` markdown compression directly into `lib/core.js` (<5 ms, 0 tokens, zero Python dependency), added `✂️ Caveman: Trim Verbose Skill Descriptions` command with automatic out-of-tree backups, added 7-day cumulative telemetry to `Caveman Stats`, and added smart `compact`/`ultra` mode hints to Context Watchdog warnings.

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
