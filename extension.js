'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

const {
  CAVEMAN_START,
  CAVEMAN_SKILLS,
  INTENSITY_LABELS,
  buildCavemanBlock,
  upsertCavemanBlock,
  removeCavemanBlock,
  parseIntensity,
  isCompressibleFile,
  isSensitiveCompressPath,
  compressMarkdownLocal,
  compressSkillFrontmatter,
  parseSessionLog,
  analyzeSessionCacheDrops,
  readTailSessionMetrics,
  aggregateRecentSessions,
  buildFreshChatHandoff,
  createHandoffConversation,
  estimateSavings,
  auditAntigravityOverhead,
  isSessionCacheCold,
  formatSessionBadge,
  getSessionHealthLevel,
  DIFF_EXCLUDE_PATHSPECS,
  capDiffOutput
} = require('./lib/core');

// ── Paths ──────────────────────────────────────────────────────────────────
const GLOBAL_CONFIG_DIR = path.join(os.homedir(), '.gemini', 'config');
const SKILLS_DIR        = path.join(GLOBAL_CONFIG_DIR, 'skills');
const PLUGINS_DIR       = path.join(GLOBAL_CONFIG_DIR, 'plugins');
const PLUGIN_DEST_DIR   = path.join(PLUGINS_DIR, 'antigravity-caveman');
const AGENTS_MD         = path.join(GLOBAL_CONFIG_DIR, 'AGENTS.md');
const GEMINI_MD         = path.join(os.homedir(), '.gemini', 'GEMINI.md');
const GIT_MAX_BUFFER    = 10 * 1024 * 1024; // 10 MB
const BRAKE_SIGNAL_FILE = 'cold-brake-signal.json';

let statsChannel = null;
let brakeWatcher = null;
let lastHandledBrakeId = '';

// ── State helpers ──────────────────────────────────────────────────────────
function readFileSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf-8');
  } catch (_) {
    // Ignore unreadable files
  }
  return '';
}

function isActive() {
  return readFileSafe(AGENTS_MD).includes(CAVEMAN_START)
      || readFileSafe(GEMINI_MD).includes(CAVEMAN_START);
}

function getIntensity() {
  const fromAgents = parseIntensity(readFileSafe(AGENTS_MD));
  if (fromAgents) return fromAgents;
  const fromGemini = parseIntensity(readFileSafe(GEMINI_MD));
  return fromGemini || 'full';
}

// ── File operations ────────────────────────────────────────────────────────
function installSkills(extensionPath) {
  if (!fs.existsSync(SKILLS_DIR)) fs.mkdirSync(SKILLS_DIR, { recursive: true });
  for (const skill of CAVEMAN_SKILLS) {
    const src  = path.join(extensionPath, 'skills', skill);
    const dest = path.join(SKILLS_DIR, skill);
    if (fs.existsSync(src)) {
      fs.cpSync(src, dest, { recursive: true, force: true });
    }
  }
}

function updateRuleFile(filePath, dirPath, block) {
  const updated = upsertCavemanBlock(readFileSafe(filePath), block);
  if (dirPath && !fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
  fs.writeFileSync(filePath, updated, 'utf-8');
}

function removeRuleFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = readFileSafe(filePath);
  if (!content.includes(CAVEMAN_START)) return;

  const cleaned = removeCavemanBlock(content);
  if (!cleaned.trim()) fs.rmSync(filePath, { force: true });
  else fs.writeFileSync(filePath, `${cleaned}\n`, 'utf-8');
}

function removeSkills() {
  for (const skill of CAVEMAN_SKILLS) {
    const dest = path.join(SKILLS_DIR, skill);
    if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  }
}

function getClaudeFlagPath() {
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return { claudeDir, flagPath: path.join(claudeDir, '.caveman-active') };
}

function writeAgentsMd(intensity) {
  const block = buildCavemanBlock(intensity);

  // Clean old GEMINI.md to avoid duplicate global rules in UI and confusion
  removeRuleFile(GEMINI_MD);

  // Write only to AGENTS.md (user-facing global rules file)
  updateRuleFile(AGENTS_MD, path.dirname(AGENTS_MD), block);

  // Write flag file for terminal hook synchronization
  try {
    const { claudeDir, flagPath } = getClaudeFlagPath();
    if (!fs.existsSync(claudeDir)) fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(flagPath, intensity, 'utf-8');
  } catch (_) {
    // Ignore flag sync errors
  }
}

function removeFromAgentsMd() {
  removeRuleFile(AGENTS_MD);
  removeRuleFile(GEMINI_MD);

  try {
    const { flagPath } = getClaudeFlagPath();
    if (fs.existsSync(flagPath)) fs.unlinkSync(flagPath);
  } catch (_) {
    // Ignore flag cleanup errors
  }
}

// ── Settings & Status bar ──────────────────────────────────────────────────
function getExtensionConfig() {
  const cfg = vscode.workspace.getConfiguration('antigravityCaveman');
  return {
    defaultIntensity: cfg.get('defaultIntensity', 'full'),
    compressMode: cfg.get('compress.mode', 'auto'),
    quotaGuardEnabled: cfg.get('quotaGuard.enabled', true),
    maxUnrangedKB: cfg.get('quotaGuard.maxUnrangedKB', 350),
    maxDataDumpKB: cfg.get('quotaGuard.maxDataDumpKB', 100),
    imageGuardSessionKB: cfg.get('quotaGuard.imageGuardSessionKB', 500),
    watchdogEnabled: cfg.get('watchdog.enabled', true),
    watchdogTier1KB: cfg.get('watchdog.tier1KB', 500),
    watchdogTier2KB: cfg.get('watchdog.tier2KB', 1000),
    watchdogTurnWarn: cfg.get('watchdog.turnWarn', 20),
    coldCacheAction: cfg.get('watchdog.coldCacheAction', 'off'),
    coldBrakeEnabled: cfg.get('watchdog.coldBrakeEnabled', false),
    coldBrakeMinTokens: cfg.get('watchdog.coldBrakeMinTokens', 120000),
    autoHandoffEnabled: cfg.get('watchdog.autoHandoffEnabled', false),
    showSessionSize: cfg.get('statusBar.showSessionSize', true)
  };
}

function writePluginConfigFile() {
  if (!fs.existsSync(PLUGIN_DEST_DIR)) return;
  try {
    const extCfg = getExtensionConfig();
    const pluginCfg = {
      quotaGuardEnabled: extCfg.quotaGuardEnabled,
      maxUnrangedKB: extCfg.maxUnrangedKB,
      maxDataDumpKB: extCfg.maxDataDumpKB,
      imageGuardSessionKB: extCfg.imageGuardSessionKB,
      watchdogEnabled: extCfg.watchdogEnabled,
      watchdogTier1KB: extCfg.watchdogTier1KB,
      watchdogTier2KB: extCfg.watchdogTier2KB,
      watchdogTurnWarn: extCfg.watchdogTurnWarn,
      coldCacheAction: extCfg.coldCacheAction,
      coldBrakeEnabled: extCfg.coldBrakeEnabled,
      coldBrakeMinTokens: extCfg.coldBrakeMinTokens,
      autoHandoffEnabled: extCfg.autoHandoffEnabled,
      compressMode: extCfg.compressMode
    };
    fs.writeFileSync(path.join(PLUGIN_DEST_DIR, 'config.json'), JSON.stringify(pluginCfg, null, 2) + '\n', 'utf-8');
  } catch (_) {
    // Ignore config sync failures
  }
}

function syncNativePluginFiles(extensionPath) {
  fs.mkdirSync(PLUGIN_DEST_DIR, { recursive: true });
  const itemsToCopy = ['plugin.json', 'hooks.json', 'icon.png', 'hooks', 'lib'];
  for (const item of itemsToCopy) {
    const src = path.join(extensionPath, item);
    const dest = path.join(PLUGIN_DEST_DIR, item);
    if (fs.existsSync(src)) {
      fs.cpSync(src, dest, { recursive: true, force: true });
    }
  }
  writePluginConfigFile();
}

function autoSyncInstalledPlugin(extensionPath) {
  const srcManifestPath = path.join(extensionPath, 'plugin.json');
  if (!fs.existsSync(srcManifestPath)) return;
  try {
    const bundled = JSON.parse(fs.readFileSync(srcManifestPath, 'utf-8'));
    const destManifestPath = path.join(PLUGIN_DEST_DIR, 'plugin.json');
    const pluginInstalled = fs.existsSync(destManifestPath);
    let versionChanged = false;

    if (pluginInstalled) {
      const installed = JSON.parse(fs.readFileSync(destManifestPath, 'utf-8'));
      if (installed.version !== bundled.version) {
        versionChanged = true;
        syncNativePluginFiles(extensionPath);
      } else if (!fs.existsSync(path.join(PLUGIN_DEST_DIR, 'config.json'))) {
        writePluginConfigFile();
      }
    }

    // Keep installed skills & AGENTS.md rules fresh on extension upgrade
    const markerPath = path.join(SKILLS_DIR, '.caveman-version');
    const syncedSkillVersion = readFileSafe(markerPath).trim();
    if (isActive() && (versionChanged || syncedSkillVersion !== bundled.version)) {
      installSkills(extensionPath);
      writeAgentsMd(getIntensity());
      try {
        fs.mkdirSync(SKILLS_DIR, { recursive: true });
        fs.writeFileSync(markerPath, bundled.version, 'utf-8');
      } catch (_) {
        // Ignore version marker write error
      }
    }
  } catch (_) {
    // Ignore auto-sync errors
  }
}

function updateStatusBar(bar) {
  const extCfg = getExtensionConfig();
  let sessionSuffix = '';
  let health = 'normal';
  let detailLine = '';
  let isCold = false;
  if (extCfg.showSessionSize) {
    try {
      const latest = findLatestSessionLog();
      if (latest) {
        const tail = readTailSessionMetrics(latest);
        if (tail) {
          isCold = isSessionCacheCold(tail.lastTimestampMs, tail.lastContextTokens);
          sessionSuffix = formatSessionBadge(tail.fileSizeBytes, tail.lastContextTokens, tail.lastCacheHitRate, isCold);
          health = getSessionHealthLevel(tail.lastContextTokens, tail.lastCacheHitRate, {
            tier1Tokens: Math.round((extCfg.watchdogTier1KB / 4.5) * 1000),
            tier2Tokens: Math.round((extCfg.watchdogTier2KB / 4.5) * 1000)
          });
          if (isCold && health === 'normal') {
            health = tail.lastContextTokens >= 150000 ? 'critical' : 'warning';
          }
          if (tail.lastContextTokens > 0) {
            const cacheStr = typeof tail.lastCacheHitRate === 'number'
              ? ` | Cache hit: ${Math.round(tail.lastCacheHitRate * 100)}%`
              : '';
            const coldStr = isCold
              ? ` | Cache COLD (idle >=4m — prefer fresh chat or /compact)`
              : '';
            detailLine = `\nContext: ~${Math.round(tail.lastContextTokens / 1000)}k tokens${cacheStr}${coldStr}`;
          }
        }
      }
    } catch (_) {
      // Ignore stat errors
    }
  }

  if (isActive()) {
    const intensity = getIntensity();
    bar.text = `🦖 Caveman: ${intensity}${sessionSuffix}`;
    const healthHint = health === 'critical'
      ? '\nHigh context or low cache hit — run /compact or start a new chat.'
      : (health === 'warning' ? '\nSession growing — consider /compact soon.' : '');
    bar.tooltip = `Caveman Mode ACTIVE (${intensity})${detailLine}${healthHint}\nClick to open menu.`;
    if (health === 'critical') {
      bar.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    } else if (health === 'warning') {
      bar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      bar.backgroundColor = undefined;
    }
  } else {
    bar.text = `👤 Caveman: off${sessionSuffix}`;
    bar.tooltip = `Caveman Mode OFF${detailLine}\nClick to activate.`;
    bar.backgroundColor = health === 'critical'
      ? new vscode.ThemeColor('statusBarItem.errorBackground')
      : undefined;
  }
}

// ── Main menu ──────────────────────────────────────────────────────────────
async function openMenu(bar, extensionPath) {
  const active = isActive();
  const items  = [];

  if (active) {
    const cur = getIntensity();
    items.push({ label: '🛑 Deactivate Caveman Mode', action: 'deactivate' });
    items.push({ label: 'Change intensity', kind: vscode.QuickPickItemKind.Separator });
    for (const [key, label] of Object.entries(INTENSITY_LABELS)) {
      items.push({
        label: (key === cur ? '$(check) ' : '       ') + label,
        action: 'intensity',
        intensity: key
      });
    }
  } else {
    items.push({ label: '🦖 Activate Caveman Mode', action: 'activate_prompt' });
  }

  items.push({ label: 'Tools', kind: vscode.QuickPickItemKind.Separator });
  items.push({ label: '📂 Compress Active File', action: 'cmd', command: 'caveman.compressActiveFile' });
  items.push({ label: '📝 Generate Commit Message', action: 'cmd', command: 'caveman.generateCommit' });
  items.push({ label: '🔍 Code Review', action: 'cmd', command: 'caveman.codeReview' });
  items.push({ label: '📊 Show Session Stats', action: 'cmd', command: 'caveman.showStats' });
  items.push({ label: '🔄 Copy Fresh-Chat Handoff', action: 'cmd', command: 'caveman.copyHandoff' });
  items.push({ label: `❄️ Cold-Cache Action: ${getExtensionConfig().coldCacheAction}`, action: 'cmd', command: 'caveman.configureColdCache' });
  items.push({ label: '🩺 Audit Token Overhead', action: 'cmd', command: 'caveman.auditOverhead' });
  items.push({ label: '✂️ Trim Verbose Skill Descriptions', action: 'cmd', command: 'caveman.trimSkillDescriptions' });
  items.push({ label: '🛡️ Install/Update Quota Guard Plugin', action: 'cmd', command: 'caveman.installPlugin' });

  const pick = await vscode.window.showQuickPick(items, {
    title: '🦖 Caveman Mode',
    placeHolder: active ? `Active — intensity: ${getIntensity()}` : 'Inactive'
  });
  if (!pick) return;

  if (pick.action === 'cmd') {
    await vscode.commands.executeCommand(pick.command);
    return;
  }

  if (pick.action === 'deactivate') {
    removeSkills();
    removeFromAgentsMd();
    vscode.window.showInformationMessage('🛑 Caveman Mode deactivated. AI back to normal.');
  } else if (pick.action === 'activate_prompt') {
    const intensityPick = await vscode.window.showQuickPick(
      Object.entries(INTENSITY_LABELS).map(([key, label]) => ({ label, key })),
      { title: '🦖 Choose intensity level', placeHolder: 'full = classic caveman (recommended)' }
    );
    if (!intensityPick) return;
    installSkills(extensionPath);
    writeAgentsMd(intensityPick.key);
    vscode.window.showInformationMessage(`🦖 Caveman Mode activated! Intensity: ${intensityPick.key}`);
  } else if (pick.action === 'intensity') {
    installSkills(extensionPath);
    writeAgentsMd(pick.intensity);
    let cacheNote = '';
    try {
      const latest = findLatestSessionLog();
      const tail = latest ? readTailSessionMetrics(latest) : null;
      if (tail && tail.lastContextTokens >= 50000) {
        cacheNote = ` (Note: active chat is ~${Math.round(tail.lastContextTokens / 1000)}k tokens — rule edit resets Prompt Cache on next turn; best for new chat or after /compact.)`;
      }
    } catch (_) {
      // Ignore cache note error
    }
    vscode.window.showInformationMessage(`🦖 Intensity changed to: ${pick.intensity}${cacheNote}`);
  }

  updateStatusBar(bar);
}

// ── Python & Git helpers ───────────────────────────────────────────────────
function findPythonCommand() {
  const candidates = os.platform() === 'win32'
    ? [{ cmd: 'python', args: [] }, { cmd: 'py', args: ['-3'] }, { cmd: 'python3', args: [] }]
    : [{ cmd: 'python3', args: [] }, { cmd: 'python', args: [] }];

  for (const candidate of candidates) {
    const res = cp.spawnSync(candidate.cmd, [...candidate.args, '--version'], {
      encoding: 'utf-8',
      timeout: 3000
    });
    if (!res.error && res.status === 0) return candidate;
  }
  return null;
}

function execGit(args, cwd) {
  return new Promise((resolve, reject) => {
    cp.execFile('git', args, { cwd, maxBuffer: GIT_MAX_BUFFER, encoding: 'utf-8' }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve(stdout || '');
    });
  });
}

function getWorkspacePath(uri) {
  if (uri) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) return folder.uri.fsPath;
  }
  const editor = vscode.window.activeTextEditor;
  if (editor) {
    const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
    if (folder) return folder.uri.fsPath;
  }
  if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
    return vscode.workspace.workspaceFolders[0].uri.fsPath;
  }
  return null;
}

function getLocalBackupPath(filePath) {
  const base = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'caveman-compress', 'backups')
    : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'caveman-compress', 'backups');
  const parentName = path.basename(path.dirname(filePath)) || 'root';
  const stem = path.basename(filePath, path.extname(filePath));
  return path.join(base, parentName, `${stem}.original.md`);
}

function runNodeLocalCompress(filePath) {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const result = compressMarkdownLocal(raw);
  if (result.compressed === raw) {
    return { changed: false, savedPct: 0, backupPath: null };
  }
  const backupPath = getLocalBackupPath(filePath);
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.writeFileSync(backupPath, raw, 'utf-8');
  fs.writeFileSync(filePath, result.compressed, 'utf-8');
  return { changed: true, savedPct: result.savedPct, backupPath };
}

function hasClaudeBackend() {
  if (process.env.ANTHROPIC_API_KEY) return true;
  const check = cp.spawnSync('claude', ['--version'], { encoding: 'utf-8', timeout: 2500 });
  return check.status === 0;
}

// ── Compress command ───────────────────────────────────────────────────────
async function compressActiveFile(extensionPath) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('❌ No active editor found.');
    return;
  }

  if (editor.document.isDirty) {
    const saved = await editor.document.save();
    if (!saved) {
      vscode.window.showWarningMessage('⚠️ Save the file before compressing.');
      return;
    }
  }

  const filePath = editor.document.fileName;
  if (!fs.existsSync(filePath)) {
    vscode.window.showErrorMessage('❌ File does not exist on disk.');
    return;
  }

  if (isSensitiveCompressPath(filePath)) {
    vscode.window.showErrorMessage('❌ Refused: sensitive/secret file path cannot be compressed.');
    return;
  }

  if (!isCompressibleFile(filePath)) {
    vscode.window.showErrorMessage('❌ File is not a compressible natural language file (.md, .txt, .typ, .tex) or is a backup.');
    return;
  }

  const compressMode = getExtensionConfig().compressMode || 'auto';
  const useNodeLocal = compressMode === 'local'
    || (compressMode === 'auto' && (!hasClaudeBackend() || !findPythonCommand()));

  if (useNodeLocal) {
    try {
      const res = runNodeLocalCompress(filePath);
      if (!res.changed) {
        vscode.window.showInformationMessage('🦖 File already compact — no changes needed.');
      } else {
        vscode.window.showInformationMessage(
          `🦖 Compressed offline (0 tokens, -${res.savedPct}% bytes). Backup: ${res.backupPath}`
        );
      }
    } catch (err) {
      vscode.window.showErrorMessage(`❌ Local compression failed: ${err.message}`);
    }
    return;
  }

  const python = findPythonCommand();
  if (!python) {
    vscode.window.showErrorMessage('❌ Python 3 not found in PATH for LLM mode. Switch antigravityCaveman.compress.mode to "local" for zero-dependency offline compression.');
    return;
  }

  const installedSkillPath = path.join(SKILLS_DIR, 'caveman-compress');
  const bundledSkillPath = path.join(extensionPath, 'skills', 'caveman-compress');
  const skillPath = fs.existsSync(installedSkillPath) ? installedSkillPath : bundledSkillPath;

  if (!fs.existsSync(skillPath)) {
    vscode.window.showErrorMessage('❌ caveman-compress skill is not installed. Please activate Caveman Mode first.');
    return;
  }

  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: '🦖 Caveman compressing file...',
    cancellable: false
  }, async () => {
    return new Promise((resolve) => {
      const modeFlag = `--${compressMode}`;
      const child = cp.spawn(python.cmd, [...python.args, '-m', 'scripts', modeFlag, filePath], {
        cwd: skillPath,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const finish = (fn) => {
        if (settled) return;
        settled = true;
        fn();
        resolve();
      };

      child.stdout.on('data', (data) => { stdout += data.toString(); });
      child.stderr.on('data', (data) => { stderr += data.toString(); });

      child.on('error', (err) => {
        finish(() => {
          vscode.window.showErrorMessage(`❌ Failed to launch Python (${python.cmd}): ${err.message}`);
        });
      });

      child.on('close', (code) => {
        finish(() => {
          if (code === 0) {
            vscode.window.showInformationMessage('🦖 File compressed successfully! Backup created.');
          } else {
            const detail = (stderr || stdout || 'Unknown error').trim().slice(0, 600);
            vscode.window.showErrorMessage(`❌ Compression failed (code ${code}):\n${detail}`);
          }
        });
      });
    });
  });
}

// ── Commit message command ─────────────────────────────────────────────────
async function generateCommitMessageCommand() {
  const cwd = getWorkspacePath();
  if (!cwd) {
    vscode.window.showErrorMessage('❌ No workspace open.');
    return;
  }

  try {
    let diffArgs = ['diff', '--cached', '--', '.', ...DIFF_EXCLUDE_PATHSPECS];
    let statArgs = ['diff', '--cached', '--stat', '--', '.', ...DIFF_EXCLUDE_PATHSPECS];
    let diff = (await execGit(diffArgs, cwd)).trim();
    let msg = '🦖 Staged changes compiled and copied to clipboard (lockfiles/maps excluded)!';

    if (!diff) {
      diffArgs = ['diff', '--', '.', ...DIFF_EXCLUDE_PATHSPECS];
      statArgs = ['diff', '--stat', '--', '.', ...DIFF_EXCLUDE_PATHSPECS];
      diff = (await execGit(diffArgs, cwd)).trim();
      if (diff) {
        msg = '⚠️ No staged changes. Unstaged changes compiled and copied to clipboard!';
      } else {
        const status = (await execGit(['status', '--short'], cwd)).trim();
        diff = status || 'No changes.';
        statArgs = null;
        msg = '⚠️ No diff found. Git status copied to clipboard!';
      }
    }

    const stat = statArgs ? (await execGit(statArgs, cwd).catch(() => '')).trim() : '';
    const capped = capDiffOutput(diff, stat, 24000);
    if (capped.truncated) {
      msg += ` (Capped to 24 KB to protect context window.)`;
    }

    const prompt = `/caveman-commit\nGenerate a conventional commit message for the following changes:\n\n\`\`\`diff\n${capped.text}\n\`\`\``;
    await vscode.env.clipboard.writeText(prompt);
    vscode.window.showInformationMessage(msg);
  } catch (err) {
    vscode.window.showErrorMessage(`❌ Failed to run git: ${err.stderr || err.message}`);
  }
}

// ── Code review command ────────────────────────────────────────────────────
async function codeReviewCommand() {
  const editor = vscode.window.activeTextEditor;
  const cwd = getWorkspacePath(editor ? editor.document.uri : undefined);

  const copyPrompt = async (codeContent, successMsg, statText = '') => {
    const capped = capDiffOutput(codeContent, statText, 24000);
    const note = capped.truncated ? ' (Capped to 24 KB to protect context window.)' : '';
    const prompt = `/caveman-review\nReview the following changes/code:\n\n\`\`\`\n${capped.text}\n\`\`\``;
    await vscode.env.clipboard.writeText(prompt);
    vscode.window.showInformationMessage(`${successMsg}${note}`);
  };

  if (editor && fs.existsSync(editor.document.fileName)) {
    const filePath = editor.document.fileName;
    const baseName = path.basename(filePath);
    let diff = '';

    try {
      diff = (await execGit(['diff', 'HEAD', '--', filePath], cwd || path.dirname(filePath))).trim();
    } catch (_) {
      // File may be untracked or outside git repo — fall back to selection/full text
    }

    if (diff) {
      await copyPrompt(diff, `🦖 Diff for ${baseName} compiled and copied to clipboard!`);
      return;
    }

    const selection = editor.document.getText(editor.selection).trim();
    if (selection) {
      await copyPrompt(selection, `🦖 Selected code in ${baseName} compiled and copied to clipboard!`);
      return;
    }

    const fullText = editor.document.getText().trim();
    if (fullText) {
      await copyPrompt(fullText, `🦖 Full content of ${baseName} compiled and copied to clipboard!`);
    } else {
      vscode.window.showWarningMessage(`⚠️ ${baseName} is empty — nothing to review.`);
    }
    return;
  }

  if (cwd) {
    try {
      const diff = (await execGit(['diff', '--', '.', ...DIFF_EXCLUDE_PATHSPECS], cwd)).trim();
      if (diff) {
        const stat = (await execGit(['diff', '--stat', '--', '.', ...DIFF_EXCLUDE_PATHSPECS], cwd).catch(() => '')).trim();
        await copyPrompt(diff, '🦖 Workspace diff compiled and copied to clipboard (lockfiles/maps excluded)!', stat);
      } else {
        vscode.window.showWarningMessage('⚠️ No active editor and no git diff in workspace to review.');
      }
    } catch (err) {
      vscode.window.showErrorMessage(`❌ Failed to run git diff: ${err.stderr || err.message}`);
    }
    return;
  }

  vscode.window.showErrorMessage('❌ No active editor and no open workspace.');
}

// ── Stats command ──────────────────────────────────────────────────────────
function findLatestSessionLog() {
  let latestFile = null;
  let latestMtime = 0;

  const considerFile = (fullPath) => {
    try {
      const stat = fs.statSync(fullPath);
      if (stat.size > 0 && stat.mtimeMs > latestMtime) {
        latestMtime = stat.mtimeMs;
        latestFile = fullPath;
      }
    } catch (_) {
      // Ignore stat races
    }
  };

  // Fast O(N) scan for Antigravity brain transcripts (prefer compact transcript.jsonl)
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  if (fs.existsSync(brainDir)) {
    try {
      for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const logsDir = path.join(brainDir, entry.name, '.system_generated', 'logs');
        const compactLog = path.join(logsDir, 'transcript.jsonl');
        const fullLog = path.join(logsDir, 'transcript_full.jsonl');
        if (fs.existsSync(compactLog)) {
          considerFile(compactLog);
        } else if (fs.existsSync(fullLog)) {
          considerFile(fullLog);
        }
      }
    } catch (_) {
      // Ignore unreadable brain directory
    }
  }

  // Fallback recursive scan for CLI / Claude Code project logs
  const fallbackRoots = [
    path.join(os.homedir(), '.gemini', 'config', 'projects'),
    path.join(os.homedir(), '.claude', 'projects')
  ];

  function scanDir(dir, depth) {
    if (depth > 3 || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        scanDir(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        considerFile(fullPath);
      }
    }
  }

  for (const root of fallbackRoots) {
    scanDir(root, 0);
  }

  return latestFile;
}

function getStatsChannel(context) {
  if (!statsChannel) {
    statsChannel = vscode.window.createOutputChannel('🦖 Caveman Stats');
    if (context) context.subscriptions.push(statsChannel);
  }
  return statsChannel;
}

function showStatsCommand(context) {
  const latestFile = findLatestSessionLog();
  const channel = getStatsChannel(context);
  channel.clear();
  channel.show(true);

  channel.appendLine('========================================');
  channel.appendLine('🦖 Caveman Stats');
  channel.appendLine('========================================');

  if (!latestFile) {
    channel.appendLine('No active session logs found.');
    channel.appendLine('Start a conversation with the AI to track stats.');
    return;
  }

  try {
    const raw = fs.readFileSync(latestFile, 'utf-8');
    const stats = parseSessionLog(raw);
    const cachePct = stats.totalInputTokens > 0
      ? `${(stats.cacheHitRate * 100).toFixed(1)}%`
      : 'N/A';

    // Show short session identifier (folder UUID for Antigravity logs)
    const parts = latestFile.split(path.sep);
    const logsIdx = parts.lastIndexOf('.system_generated');
    const sessionLabel = logsIdx > 0
      ? `${parts[logsIdx - 1].slice(0, 8)} (${path.basename(latestFile)})`
      : path.basename(latestFile);

    channel.appendLine(`Session:          ${sessionLabel}`);
    channel.appendLine(`Model:            ${stats.model}`);
    channel.appendLine(`Model turns:      ${stats.turns}`);
    if (stats.lastContextTokens > 0) {
      channel.appendLine(`Current context:  ~${stats.lastContextTokens.toLocaleString()} tokens`);
    }
    channel.appendLine('----------------------------------------');
    channel.appendLine(`Uncached input:   ${stats.inputTokens.toLocaleString()}`);
    channel.appendLine(`Cache-read input: ${stats.cacheReadTokens.toLocaleString()}`);
    channel.appendLine(`Cache hit rate:   ${cachePct}`);
    channel.appendLine(`Output tokens:    ${stats.outputTokens.toLocaleString()}`);
    channel.appendLine('----------------------------------------');

    const activeMode = isActive() ? getIntensity() : 'off';
    channel.appendLine(`Active Mode:       ${activeMode}`);

    if (activeMode !== 'off') {
      const { ratio, estSaved } = estimateSavings(stats.outputTokens, activeMode);
      channel.appendLine(`Estimated savings: ~${Math.round(ratio * 100)}% output`);
      if (stats.outputTokens > 0) {
        channel.appendLine(`Tokens saved:      ~${estSaved.toLocaleString()} output tokens`);
      } else {
        channel.appendLine('Tokens saved:      N/A (no token usage logged in this session file)');
      }
    } else {
      channel.appendLine('Caveman Mode is not active.');
    }

    if (stats.totalInputTokens > 0 && stats.cacheHitRate < 0.70) {
      channel.appendLine('----------------------------------------');
      channel.appendLine('Tip: Cache hit <70%. Avoid mid-session model switches, rule edits, or direct image reads.');
    } else if (stats.lastContextTokens >= 150000) {
      channel.appendLine('----------------------------------------');
      channel.appendLine('Tip: Context >150k tokens. Run /compact or start a new chat to cut quadratic input burn.');
    }

    const drops = analyzeSessionCacheDrops(raw);
    if (drops.dropCount > 0) {
      const labels = {
        idleTtl: 'Idle TTL (>3m)',
        modelSwitch: 'Model switch',
        mediaImage: 'Image/media',
        asyncSystem: 'Async/system msg',
        compaction: 'Compaction/shrink',
        other: 'Other prefix shift'
      };
      channel.appendLine('----------------------------------------');
      channel.appendLine(`Cache drop forensics (${drops.dropCount} drops, ~${drops.totalDropUncachedTokens.toLocaleString()} uncached tok):`);
      for (const [k, v] of Object.entries(drops.causes)) {
        if (v.count > 0) {
          channel.appendLine(`  - ${labels[k]}: ${v.count}x (~${v.uncachedTokens.toLocaleString()} uncached tok)`);
        }
      }
    }

    // 7-day aggregate telemetry across Antigravity sessions
    const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    const agg = aggregateRecentSessions(brainDir, 7, 50);
    if (agg.sessionsCount > 0) {
      const aggCachePct = agg.totalInputTokens > 0 ? `${(agg.cacheHitRate * 100).toFixed(1)}%` : 'N/A';
      channel.appendLine('----------------------------------------');
      channel.appendLine(`Last 7 days (${agg.sessionsCount} sessions, ${agg.totalTurns} turns):`);
      channel.appendLine(`  Avg cache hit:    ${aggCachePct} (${agg.heavySessions} heavy >150k)`);
      channel.appendLine(`  Total output:     ${agg.outputTokens.toLocaleString()} tokens`);
      if (activeMode !== 'off' && agg.outputTokens > 0) {
        const aggSavings = estimateSavings(agg.outputTokens, activeMode);
        channel.appendLine(`  Est. saved (7d):  ~${aggSavings.estSaved.toLocaleString()} output tokens`);
      }
    }
    channel.appendLine('========================================');
  } catch (err) {
    channel.appendLine(`❌ Error reading stats: ${err.message}`);
  }
}

async function copyHandoffCommand() {
  const latestFile = findLatestSessionLog();
  if (!latestFile) {
    vscode.window.showWarningMessage('⚠️ No active session log found to build a handoff summary.');
    return;
  }

  try {
    const raw = fs.readFileSync(latestFile, 'utf-8');
    const tail = readTailSessionMetrics(latestFile);
    const cwd = getWorkspacePath();
    let gitBranch = '';
    let gitStatus = '';
    if (cwd) {
      gitBranch = (await execGit(['branch', '--show-current'], cwd).catch(() => '')).trim();
      gitStatus = (await execGit(['status', '--short'], cwd).catch(() => '')).trim();
    }

    const handoff = buildFreshChatHandoff(raw, {
      workspaceName: cwd ? path.basename(cwd) : '',
      gitBranch,
      gitStatus
    });

    await vscode.env.clipboard.writeText(handoff.text);
    const ctxNote = (tail && tail.lastContextTokens > 0)
      ? ` vs ~${Math.round(tail.lastContextTokens / 1000)}k active chat`
      : '';
    vscode.window.showInformationMessage(
      `🔄 Fresh-Chat Handoff copied (~${handoff.estTokens} tokens${ctxNote}). Open a new chat and paste!`
    );
  } catch (err) {
    vscode.window.showErrorMessage(`❌ Failed to build handoff summary: ${err.message}`);
  }
}

async function trimSkillDescriptionsCommand() {
  const report = auditAntigravityOverhead({
    configDir: GLOBAL_CONFIG_DIR,
    agentsSkillsDir: path.join(os.homedir(), '.agents', 'skills'),
    workspacePath: getWorkspacePath()
  });

  const verbose = report.skills.filter((s) => s.estTokens >= 100);
  if (verbose.length === 0) {
    vscode.window.showInformationMessage('🦖 All installed skill descriptions are already compact (<100 tok/turn).');
    return;
  }

  const picks = await vscode.window.showQuickPick(
    verbose.map((s) => ({
      label: s.name,
      description: `~${s.estTokens} tok/turn`,
      detail: s.filePath,
      picked: s.estTokens >= 120,
      skill: s
    })),
    {
      canPickMany: true,
      title: '✂️ Trim Verbose Skill Descriptions (YAML frontmatter only)',
      placeHolder: 'Select skills to compress offline (backups saved automatically)'
    }
  );
  if (!picks || picks.length === 0) return;

  let trimmedCount = 0;
  let totalSaved = 0;

  for (const item of picks) {
    try {
      const fp = item.skill.filePath;
      const raw = fs.readFileSync(fp, 'utf-8');
      const res = compressSkillFrontmatter(raw);
      if (res.savedTokens > 0 && res.updated !== raw) {
        const backupPath = getLocalBackupPath(fp);
        fs.mkdirSync(path.dirname(backupPath), { recursive: true });
        fs.writeFileSync(backupPath, raw, 'utf-8');
        fs.writeFileSync(fp, res.updated, 'utf-8');
        trimmedCount++;
        totalSaved += res.savedTokens;
      }
    } catch (_) {
      // Skip unwritable skill files
    }
  }

  if (trimmedCount === 0) {
    vscode.window.showInformationMessage('🦖 Selected skill descriptions were already dense — no tokens saved.');
  } else {
    vscode.window.showInformationMessage(
      `✂️ Trimmed ${trimmedCount} skill(s): saved ~${totalSaved} tokens/turn (~${totalSaved * 20} tokens per 20-turn chat).`
    );
  }
}

async function runNewChatHandoffFromSignal(signal, ctxK) {
  const logPath = (signal.transcriptPath && fs.existsSync(signal.transcriptPath))
    ? signal.transcriptPath
    : findLatestSessionLog();
  const raw = logPath ? readFileSafe(logPath) : '';
  const cwd = getWorkspacePath();
  let gitBranch = '';
  let gitStatus = '';
  if (cwd) {
    gitBranch = (await execGit(['branch', '--show-current'], cwd).catch(() => '')).trim();
    gitStatus = (await execGit(['status', '--short'], cwd).catch(() => '')).trim();
  }
  const handoff = buildFreshChatHandoff(raw, {
    workspaceName: cwd ? path.basename(cwd) : '',
    gitBranch,
    gitStatus,
    pendingPrompt: signal.pendingPrompt || ''
  });

  const createdId = signal.autoCreatedId || await createHandoffConversation(handoff.text, {
    lsAddress: signal.lsAddress,
    csrfToken: signal.csrfToken,
    projectId: signal.projectId
  });
  await vscode.env.clipboard.writeText(handoff.text);

  if (createdId) {
    vscode.window.showInformationMessage(
      `🔄 Fresh chat (${String(createdId).slice(0, 8)}) ready with ~${handoff.estTokens} token handoff (also copied to clipboard).`
    );
  } else {
    vscode.window.showInformationMessage(
      `🔄 Handoff copied (~${handoff.estTokens} tokens vs ~${ctxK}k cold chat). Open a new chat and press Ctrl+V!`
    );
  }
}

async function configureColdCacheCommand() {
  const current = getExtensionConfig().coldCacheAction || 'off';
  const options = [
    { key: 'off', label: '🚫 off — completely disabled (default)' },
    { key: 'ask', label: '💬 ask — 1-shot brake + interactive buttons' },
    { key: 'auto-new-chat', label: '⚡ auto-new-chat — automatic handoff to fresh chat (no popup)' },
    { key: 'warn-only', label: '🔔 warn-only — silent 0-token reminder, never blocks' }
  ].map((o) => ({
    label: (o.key === current ? '$(check) ' : '       ') + o.label,
    key: o.key
  }));

  const pick = await vscode.window.showQuickPick(options, {
    title: '❄️ Cold-Cache Protection Mode',
    placeHolder: `Current: ${current}`
  });
  if (!pick) return;

  const cfg = vscode.workspace.getConfiguration('antigravityCaveman');
  await cfg.update('watchdog.coldCacheAction', pick.key, vscode.ConfigurationTarget.Global);
  writePluginConfigFile();
  vscode.window.showInformationMessage(`❄️ Cold-Cache Action set to: ${pick.key}`);
}

async function handleColdBrakeSignal(signalPath) {
  let signal;
  try {
    if (!fs.existsSync(signalPath)) return;
    signal = JSON.parse(fs.readFileSync(signalPath, 'utf-8'));
  } catch (_) {
    return;
  }

  if (!signal || !signal.id || signal.id === lastHandledBrakeId) return;
  if (signal.timestamp && (Date.now() - signal.timestamp) > 30000) return;
  lastHandledBrakeId = signal.id;

  const action = signal.action || getExtensionConfig().coldCacheAction || 'off';
  if (action === 'off' || action === 'warn-only') return;

  const ctxK = signal.contextTokens ? Math.round(signal.contextTokens / 1000) : 120;
  const idleMin = signal.idleMin || 4;

  if (action === 'auto-new-chat') {
    await runNewChatHandoffFromSignal(signal, ctxK);
    return;
  }

  const choice = await vscode.window.showWarningMessage(
    `❄️ Cold Cache (~${ctxK}k ctx, idle ${idleMin}m) — 0 tokens burned. How do you want to continue?`,
    'New Chat + Context',
    'Compact Current Chat',
    'Continue Here',
    'Disable Brake'
  );

  if (choice === 'New Chat + Context') {
    await runNewChatHandoffFromSignal(signal, ctxK);
  } else if (choice === 'Compact Current Chat') {
    await vscode.env.clipboard.writeText('/compact');
    vscode.window.showInformationMessage(
      '📋 "/compact" copied — press Ctrl+V + Enter in the chat box to compact this session.'
    );
  } else if (choice === 'Continue Here') {
    if (signal.pendingPrompt) {
      await vscode.env.clipboard.writeText(signal.pendingPrompt);
    }
    vscode.window.showInformationMessage(
      '🦖 Brake unlocked for this pause — resend your message to continue in the current chat.'
    );
  } else if (choice === 'Disable Brake') {
    const cfg = vscode.workspace.getConfiguration('antigravityCaveman');
    await cfg.update('watchdog.coldCacheAction', 'off', vscode.ConfigurationTarget.Global);
    writePluginConfigFile();
    vscode.window.showInformationMessage('🚫 Cold-Cache Brake disabled. Re-enable anytime from Caveman menu.');
  }
}

function startColdBrakeWatcher(context) {
  if (brakeWatcher) {
    try { brakeWatcher.close(); } catch (_) { /* ignore */ }
    brakeWatcher = null;
  }
  if (!fs.existsSync(PLUGIN_DEST_DIR)) return;
  const signalPath = path.join(PLUGIN_DEST_DIR, BRAKE_SIGNAL_FILE);
  try {
    let debounceTimer = null;
    brakeWatcher = fs.watch(PLUGIN_DEST_DIR, (_eventType, filename) => {
      if (filename && String(filename) !== BRAKE_SIGNAL_FILE) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        handleColdBrakeSignal(signalPath).catch(() => {});
      }, 120);
    });
    if (context) {
      context.subscriptions.push({
        dispose: () => {
          if (brakeWatcher) {
            try { brakeWatcher.close(); } catch (_) { /* ignore */ }
            brakeWatcher = null;
          }
        }
      });
    }
  } catch (_) {
    // Ignore watcher init failures on unsupported filesystems
  }
}

function installNativePluginCommand(extensionPath) {
  try {
    syncNativePluginFiles(extensionPath);
    startColdBrakeWatcher();
    vscode.window.showInformationMessage(
      `🛡️ Antigravity Caveman Plugin installed (${PLUGIN_DEST_DIR}). Quota Guard & Context Watchdog active.`
    );
  } catch (err) {
    vscode.window.showErrorMessage(`❌ Failed to install Antigravity plugin: ${err.message}`);
  }
}

function auditOverheadCommand(context) {
  const channel = getStatsChannel(context);
  channel.clear();
  channel.show(true);

  const report = auditAntigravityOverhead({
    configDir: GLOBAL_CONFIG_DIR,
    agentsSkillsDir: path.join(os.homedir(), '.agents', 'skills'),
    workspacePath: getWorkspacePath(),
    mcpConfigPaths: [
      path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json'),
      path.join(GLOBAL_CONFIG_DIR, 'mcp_config.json')
    ],
    brainDir: path.join(os.homedir(), '.gemini', 'antigravity', 'brain')
  });

  const fixedPerTurn = report.totalRuleTokens + report.totalSkillTokens;

  channel.appendLine('========================================');
  channel.appendLine('🩺 Antigravity Caveman — Token Overhead Audit');
  channel.appendLine('========================================');
  channel.appendLine(`Always-on rules overhead:   ~${report.totalRuleTokens.toLocaleString()} tokens/turn`);
  channel.appendLine(`Skill frontmatter overhead: ~${report.totalSkillTokens.toLocaleString()} tokens/turn (${report.skills.length} skills)`);
  channel.appendLine(`Combined fixed overhead:    ~${fixedPerTurn.toLocaleString()} tokens/turn (~${(fixedPerTurn * 20).toLocaleString()} over 20 turns)`);
  if (report.mcpServers.length > 0) {
    channel.appendLine(`Enabled MCP servers:        ${report.mcpServers.length} (${report.mcpServers.map((m) => m.name).join(', ')})`);
  }
  if (report.sessionSummary) {
    const avgCachePct = (report.sessionSummary.avgCacheHitRate * 100).toFixed(1);
    channel.appendLine(`Recent sessions (${report.sessionSummary.sessionsAnalyzed}):       ${avgCachePct}% avg Cache Hit | ${report.sessionSummary.heavySessions} heavy (>150k)`);
  }
  channel.appendLine('----------------------------------------');
  channel.appendLine('Active always-on rule files:');
  if (report.rules.length === 0) {
    channel.appendLine('  (none)');
  } else {
    for (const r of report.rules) {
      channel.appendLine(`  ~${String(r.estTokens).padStart(5)} tok  (${Math.round(r.bytes / 1024)} KB)  ${r.filePath}`);
    }
  }

  if (report.skills.length > 0) {
    channel.appendLine('----------------------------------------');
    channel.appendLine('Top skill descriptions (injected every turn):');
    for (const s of report.skills.slice(0, 8)) {
      channel.appendLine(`  ~${String(s.estTokens).padStart(4)} tok  ${s.name}`);
    }
  }

  channel.appendLine('----------------------------------------');
  if (report.warnings.length === 0) {
    channel.appendLine('OK: No bloated rules/skills, duplicate skills, cache issues, or slow sync Python hooks detected.');
  } else {
    channel.appendLine(`Findings (${report.warnings.length}):`);
    for (const w of report.warnings) {
      channel.appendLine(`  - ${w}`);
    }
  }

  const pluginInstalled = fs.existsSync(path.join(PLUGIN_DEST_DIR, 'hooks.json'));
  channel.appendLine('----------------------------------------');
  channel.appendLine(`Quota Guard & Watchdog Plugin: ${pluginInstalled ? 'INSTALLED' : 'NOT INSTALLED (run "Caveman: Install/Update Quota Guard Plugin")'}`);
  channel.appendLine('========================================');
}

// ── Activate extension ─────────────────────────────────────────────────────
function activate(context) {
  autoSyncInstalledPlugin(context.extensionPath);

  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  bar.command = 'caveman.menu';
  updateStatusBar(bar);
  bar.show();
  context.subscriptions.push(bar);

  // Keep status bar synced when AGENTS.md is changed in another window or CLI
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) updateStatusBar(bar);
    })
  );

  // Sync VS Code Settings changes directly into the native plugin config.json
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityCaveman')) {
        writePluginConfigFile();
        updateStatusBar(bar);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.menu', () => openMenu(bar, context.extensionPath))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.activate', async () => {
      const pick = await vscode.window.showQuickPick(
        Object.entries(INTENSITY_LABELS).map(([key, label]) => ({ label, key })),
        { title: '🦖 Choose intensity level', placeHolder: 'full = classic caveman (recommended)' }
      );
      if (!pick) return;
      installSkills(context.extensionPath);
      writeAgentsMd(pick.key);
      updateStatusBar(bar);
      vscode.window.showInformationMessage(`🦖 Caveman Mode activated! Intensity: ${pick.key}`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.deactivate', () => {
      removeSkills();
      removeFromAgentsMd();
      updateStatusBar(bar);
      vscode.window.showInformationMessage('🛑 Caveman Mode deactivated.');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.compressActiveFile', () => {
      return compressActiveFile(context.extensionPath);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.generateCommit', generateCommitMessageCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.codeReview', codeReviewCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.showStats', () => showStatsCommand(context))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.copyHandoff', copyHandoffCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.configureColdCache', configureColdCacheCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.auditOverhead', () => auditOverheadCommand(context))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.trimSkillDescriptions', trimSkillDescriptionsCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.installPlugin', () => installNativePluginCommand(context.extensionPath))
  );

  startColdBrakeWatcher(context);
}

function deactivate() {
  statsChannel = null;
  if (brakeWatcher) {
    try { brakeWatcher.close(); } catch (_) { /* ignore */ }
    brakeWatcher = null;
  }
}

module.exports = { activate, deactivate };
