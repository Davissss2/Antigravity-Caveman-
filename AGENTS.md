# Antigravity Caveman — Agent Workflow & Guardrails

## 1. Mandatory Change Workflow

Follow these steps in order on every task:

1. **Inspect First**: Read target file(s), callers, and related tests before proposing or editing. Never guess exports, config keys, or paths.
2. **Plan Before Coding (Non-Trivial Changes)**: If a change touches >2 files, adds/renames commands or settings, alters hook behavior, or changes UX, present a short plan (files, behavior, tests) and wait for user approval before editing. Skip approval only for tiny, unambiguous single-file fixes.
3. **Check Invariants**: Verify the change obeys every rule in Section 2.
4. **Minimal Diff**: Keep edits strictly scoped to the request. No unrelated refactors, formatting churn, or speculative features.
5. **Verify Before Reporting**: Run every applicable check in Section 4. Never claim done with unverified edits or failing tests.
6. **Concise Report**: State changed files, behavior change, and exact verification results.

## 2. Project Invariants (Do Not Break)

- **Zero npm Dependencies**: Pure CommonJS Node.js (`'use strict'`). Never add runtime `dependencies` to `package.json`.
- **Fast Hook Cold-Start (<5s)**: `hooks/quota-guard.js` and `hooks/context-watchdog.js` MUST import only needed `lib/*.js` submodules directly — never `lib/core.js`. Wrap fs/JSON/hook logic in defensive `try/catch` so hooks fail open and never crash Antigravity.
- **Modular Core**: Put domain logic in `lib/<domain>.js` and re-export public helpers through `lib/core.js` (do not bloat `extension.js` with pure logic).
- **Dual Distribution Sync**: Ships as VS Code extension (`extension.js`, `package.json`) and native Antigravity plugin (`plugin.json`, `hooks.json`, `hooks/`, `lib/`). If adding runtime files or `lib/` submodules, update `syncNativePluginFiles()` and `autoSyncInstalledPlugin()` in `extension.js`.
- **Settings & Commands Sync**: Adding or changing settings/commands requires updating `package.json` (`contributes`), `lib/config.js` (defaults/normalization), `writePluginConfigFile()` in `extension.js` (if hook-consumed), and `README.md`.
- **Lint Coverage**: Any new `.js` file must be added to the `lint` script in `package.json`.
- **Token & Bundle Hygiene**: Keep `skills/*/SKILL.md` frontmatter `description` concise (injected every turn). Keep dev-only files (`AGENTS.md`, `.agents/**`) excluded in `.vscodeignore`.
- **Cross-Platform & Isolated Tests**: Use `path.join()` / `os.homedir()`. Tests must use temp dirs (`fs.mkdtempSync`) and never mutate real `~/.gemini` state.

## 3. Project Map

- `extension.js`: VS Code activation, commands, status bar, menus, plugin/skill sync, file watchers.
- `lib/`: `config.js`, `modes.js`, `transcript.js`, `quota.js`, `watchdog.js`, `compress.js`, `audit.js`, `savings.js`, `dashboard.js`, `core.js` (barrel).
- `hooks/`: `quota-guard.js` (`PreToolUse`), `context-watchdog.js` (`PreInvocation`); wired in `hooks.json`.
- `skills/`: Bundled Caveman skills (`minimal` / `core` / `all` presets) + Python compressor in `skills/caveman-compress/scripts/`.
- `test/core.test.js`: Node native `node:test` unit suite.
- `.github/workflows/`: `ci.yml` (lint, test, py_compile, vsix) and `release.yml` (tag `v*` -> GitHub Release + optional Open VSX).
- `.agents/skills/caveman-release/SKILL.md`: On-demand release runbook (use when bumping versions or publishing).

## 4. Verification Gate

Run before reporting completion:

- Always: `npm run lint` and `npm test` (add/update tests in `test/core.test.js` for logic changes or bug fixes).
- If `skills/caveman-compress/scripts/*.py` touched: `python -m py_compile skills/caveman-compress/scripts/*.py`.
- If `package.json`, `plugin.json`, `hooks.json`, `.vscodeignore`, or shipped assets touched: `npm run package`.
