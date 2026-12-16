---
name: caveman-release
description: >-
  Release runbook for Antigravity Caveman. Use when bumping versions,
  updating CHANGELOG.md, auditing the VSIX package, or tagging a release.
---

# Antigravity Caveman Release Runbook

## Steps

1. Confirm the target SemVer version (`X.Y.Z`) and release scope with the user.
2. Sync version string in both manifests:
   - `package.json` (`"version"`)
   - `plugin.json` (`"version"`)
3. Update `CHANGELOG.md` with concise user-facing entries (and `README.md` if commands, settings, or presets changed).
4. Run the full CI verification matrix locally:
   - `npm run lint`
   - `npm test`
   - `python -m py_compile skills/caveman-compress/scripts/*.py`
   - `npm run package`
5. Audit packaged files with `npx --yes @vscode/vsce ls` and confirm no dev/test files (`AGENTS.md`, `.agents/`, `test/`, `*.vsix`) are included.
6. Stop and ask the user before committing, tagging `vX.Y.Z`, or pushing (pushing `v*` triggers `.github/workflows/release.yml`).
