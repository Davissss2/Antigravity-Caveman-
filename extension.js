'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const crypto = require('crypto');

const {
  CAVEMAN_START,
  CAVEMAN_SKILLS,
  INTENSITY_LABELS,
  MAX_COMPRESS_FILE_BYTES,
  normalizeIntensity,
  buildCavemanBlock,
  upsertCavemanBlock,
  removeCavemanBlock,
  parseIntensity,
  isCompressibleFile,
  isSensitiveCompressPath,
  compressMarkdownLocal,
  compressSkillFrontmatter,
  parseAndAnalyzeSessionLog,
  readTailSessionMetrics,
  readTailText,
  aggregateRecentSessionsAsync,
  buildFreshChatHandoff,
  createHandoffConversation,
  estimateSavings,
  estimateCostMetrics,
  estimateAggregateCostMetrics,
  formatUsd,
  buildSavingsCardMarkdown,
  buildDashboardHtml,
  auditAntigravityOverhead,
  readQuotaGuardStats,
  resetQuotaGuardStats,
  getColdCacheStatus,
  isSessionCacheCold,
  formatSessionBadge,
  getSessionHealthLevel,
  DIFF_EXCLUDE_PATHSPECS,
  capDiffOutput
} = require('./lib/core');

// ── Paths & constants ──────────────────────────────────────────────────────
const GLOBAL_CONFIG_DIR   = path.join(os.homedir(), '.gemini', 'config');
const SKILLS_DIR          = path.join(GLOBAL_CONFIG_DIR, 'skills');
const PLUGINS_DIR         = path.join(GLOBAL_CONFIG_DIR, 'plugins');
const PLUGIN_DEST_DIR     = path.join(PLUGINS_DIR, 'antigravity-caveman');
const AGENTS_MD           = path.join(GLOBAL_CONFIG_DIR, 'AGENTS.md');
const GEMINI_MD           = path.join(os.homedir(), '.gemini', 'GEMINI.md');
const GIT_MAX_BUFFER      = 10 * 1024 * 1024; // 10 MB
const BRAKE_SIGNAL_FILE   = 'cold-brake-signal.json';
const GUARD_STATS_FILE    = path.join(PLUGIN_DEST_DIR, 'guard-stats.json');
const LOG_SCAN_CACHE_MS   = 5000;
const OVERHEAD_CACHE_MS   = 15000;

let statsChannel = null;
let dashboardPanel = null;
let dashboardRangeDays = 7;
let dashboardRenderSeq = 0;
let overheadCache = { data: null, ts: 0 };
let brakeWatcher = null;
let lastHandledBrakeId = '';
let statusBarUpdateRunning = false;
let latestLogCache = { path: null, ts: 0 };
let cachedPythonCmd = undefined;
let cachedClaudeBackend = undefined;

// ── State helpers ──────────────────────────────────────────────────────────
function readFileSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf-8');
  } catch (_) {
    // Ignore unreadable files
  }
  return '';
}

function getCavemanRuleState() {
  const agentsContent = readFileSafe(AGENTS_MD);
  if (agentsContent.includes(CAVEMAN_START)) {
    return { active: true, intensity: parseIntensity(agentsContent) || 'full' };
  }
  const geminiContent = readFileSafe(GEMINI_MD);
  if (geminiContent.includes(CAVEMAN_START)) {
    return { active: true, intensity: parseIntensity(geminiContent) || 'full' };
  }
  return { active: false, intensity: 'full' };
}

function isActive() {
  return getCavemanRuleState().active;
}

function getIntensity() {
  return getCavemanRuleState().intensity;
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
    defaultIntensity: normalizeIntensity(cfg.get('defaultIntensity', 'full')),
    compressMode: cfg.get('compress.mode', 'auto'),
    quotaGuardEnabled: cfg.get('quotaGuard.enabled', true),
    maxUnrangedKB: cfg.get('quotaGuard.maxUnrangedKB', 350),
    maxDataDumpKB: cfg.get('quotaGuard.maxDataDumpKB', 100),
    imageGuardSessionKB: cfg.get('quotaGuard.imageGuardSessionKB', 500),
    quotaGuardAllowPatterns: cfg.get('quotaGuard.allowPatterns', []),
    quotaGuardBlockPatterns: cfg.get('quotaGuard.extraBlockPatterns', []),
    watchdogEnabled: cfg.get('watchdog.enabled', true),
    watchdogVerbosity: cfg.get('watchdog.verbosity', 'quiet'),
    watchdogTier1KB: cfg.get('watchdog.tier1KB', 700),
    watchdogTier2KB: cfg.get('watchdog.tier2KB', 1150),
    watchdogTurnWarn: cfg.get('watchdog.turnWarn', 30),
    coldCacheAction: cfg.get('watchdog.coldCacheAction', 'off'),
    coldBrakeEnabled: cfg.get('watchdog.coldBrakeEnabled', false),
    coldBrakeMinTokens: cfg.get('watchdog.coldBrakeMinTokens', 120000),
    autoHandoffEnabled: cfg.get('watchdog.autoHandoffEnabled', false),
    showSessionSize: cfg.get('statusBar.showSessionSize', true)
  };
}

async function migrateLegacyColdCacheSettings() {
  try {
    const cfg = vscode.workspace.getConfiguration('antigravityCaveman');
    const actionInspect = cfg.inspect('watchdog.coldCacheAction');
    const hasExplicitAction = Boolean(
      actionInspect && (actionInspect.globalValue !== undefined || actionInspect.workspaceValue !== undefined)
    );
    if (hasExplicitAction) return;

    const legacyBrake = cfg.get('watchdog.coldBrakeEnabled', false);
    const legacyAuto = cfg.get('watchdog.autoHandoffEnabled', false);
    if (legacyBrake) {
      const migrated = legacyAuto ? 'auto-new-chat' : 'ask';
      await cfg.update('watchdog.coldCacheAction', migrated, vscode.ConfigurationTarget.Global);
      writePluginConfigFile();
    }
  } catch (_) {
    // Ignore migration errors
  }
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
      quotaGuardAllowPatterns: Array.isArray(extCfg.quotaGuardAllowPatterns) ? extCfg.quotaGuardAllowPatterns : [],
      quotaGuardBlockPatterns: Array.isArray(extCfg.quotaGuardBlockPatterns) ? extCfg.quotaGuardBlockPatterns : [],
      watchdogEnabled: extCfg.watchdogEnabled,
      watchdogVerbosity: extCfg.watchdogVerbosity,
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

function pruneRemovedFiles(srcDir, destDir) {
  if (!fs.existsSync(destDir)) return;
  try {
    for (const entry of fs.readdirSync(destDir, { withFileTypes: true })) {
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (!fs.existsSync(srcPath)) {
        fs.rmSync(destPath, { recursive: true, force: true });
      } else if (entry.isDirectory()) {
        pruneRemovedFiles(srcPath, destPath);
      }
    }
  } catch (_) {
    // Ignore cleanup errors
  }
}

function syncNativePluginFiles(extensionPath) {
  fs.mkdirSync(PLUGIN_DEST_DIR, { recursive: true });
  const itemsToCopy = ['plugin.json', 'hooks.json', 'icon.png', 'hooks', 'lib'];
  for (const item of itemsToCopy) {
    const src = path.join(extensionPath, item);
    const dest = path.join(PLUGIN_DEST_DIR, item);
    if (fs.existsSync(src)) {
      // Copy in place without removing destination directory first to avoid MODULE_NOT_FOUND races during hook runs
      fs.cpSync(src, dest, { recursive: true, force: true });
      if (fs.statSync(src).isDirectory()) {
        pruneRemovedFiles(src, dest);
      }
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
      const missingSubmodule = !fs.existsSync(path.join(PLUGIN_DEST_DIR, 'lib', 'quota.js'))
        || !fs.existsSync(path.join(PLUGIN_DEST_DIR, 'lib', 'savings.js'));
      if (installed.version !== bundled.version || missingSubmodule) {
        versionChanged = true;
        syncNativePluginFiles(extensionPath);
      } else if (!fs.existsSync(path.join(PLUGIN_DEST_DIR, 'config.json'))) {
        writePluginConfigFile();
      }
    }

    // Keep installed skills & AGENTS.md rules fresh on extension upgrade
    const markerPath = path.join(SKILLS_DIR, '.caveman-version');
    const syncedSkillVersion = readFileSafe(markerPath).trim();
    const state = getCavemanRuleState();
    if (state.active && (versionChanged || syncedSkillVersion !== bundled.version)) {
      installSkills(extensionPath);
      writeAgentsMd(state.intensity);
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

async function updateStatusBar(bar, opts = {}) {
  if (statusBarUpdateRunning && !opts.force) return;
  statusBarUpdateRunning = true;

  try {
    const extCfg = getExtensionConfig();
    const ruleState = getCavemanRuleState();
    let sessionSuffix = '';
    let health = 'normal';
    let detailLine = '';
    let isCold = false;

    if (extCfg.showSessionSize) {
      try {
        const latest = await findLatestSessionLogAsync(Boolean(opts.force));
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
                ? ' | Cache COLD (idle >=4m — prefer fresh chat or /compact)'
                : '';
              detailLine = `\nContext: ~${Math.round(tail.lastContextTokens / 1000)}k tokens${cacheStr}${coldStr}`;
            }
          }
        }
      } catch (_) {
        // Ignore stat errors
      }
    }

    if (ruleState.active) {
      const intensity = ruleState.intensity;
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
  } finally {
    statusBarUpdateRunning = false;
  }
}

function buildIntensityPickItems(defaultIntensity) {
  const def = normalizeIntensity(defaultIntensity);
  const entries = Object.entries(INTENSITY_LABELS);
  const sorted = [
    ...entries.filter(([k]) => k === def),
    ...entries.filter(([k]) => k !== def)
  ];
  return sorted.map(([key, label]) => ({
    label: key === def ? `$(star-full) ${label}` : label,
    description: key === def ? 'configured default' : undefined,
    key
  }));
}

// ── Main menu ──────────────────────────────────────────────────────────────
async function openMenu(bar, extensionPath) {
  const ruleState = getCavemanRuleState();
  const extCfg = getExtensionConfig();
  const items  = [];

  if (ruleState.active) {
    const cur = ruleState.intensity;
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
    items.push({
      label: `🦖 Activate Caveman Mode (default: ${extCfg.defaultIntensity})`,
      action: 'activate_prompt'
    });
  }

  items.push({ label: 'Tools', kind: vscode.QuickPickItemKind.Separator });
  items.push({ label: '📈 Open Quota Dashboard', action: 'cmd', command: 'caveman.openDashboard' });
  items.push({ label: '📋 Copy Savings Card', action: 'cmd', command: 'caveman.copySavingsCard' });
  items.push({ label: '📊 Show Session Stats', action: 'cmd', command: 'caveman.showStats' });
  items.push({ label: '📂 Compress Active File', action: 'cmd', command: 'caveman.compressActiveFile' });
  items.push({ label: '📝 Generate Commit Message', action: 'cmd', command: 'caveman.generateCommit' });
  items.push({ label: '🔍 Code Review', action: 'cmd', command: 'caveman.codeReview' });
  items.push({ label: '🔄 Copy Fresh-Chat Handoff', action: 'cmd', command: 'caveman.copyHandoff' });
  items.push({ label: `🔕 Watchdog Alerts: ${extCfg.watchdogVerbosity}`, action: 'cmd', command: 'caveman.configureWatchdog' });
  items.push({ label: `❄️ Cold-Cache Action: ${extCfg.coldCacheAction}`, action: 'cmd', command: 'caveman.configureColdCache' });
  items.push({ label: '🩺 Audit Token Overhead', action: 'cmd', command: 'caveman.auditOverhead' });
  items.push({ label: '✂️ Trim Verbose Skill Descriptions', action: 'cmd', command: 'caveman.trimSkillDescriptions' });
  items.push({ label: '🛡️ Install/Update Quota Guard Plugin', action: 'cmd', command: 'caveman.installPlugin' });

  const pick = await vscode.window.showQuickPick(items, {
    title: '🦖 Caveman Mode',
    placeHolder: ruleState.active ? `Active — intensity: ${ruleState.intensity}` : 'Inactive'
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
      buildIntensityPickItems(extCfg.defaultIntensity),
      {
        title: '🦖 Choose intensity level',
        placeHolder: `Default: ${extCfg.defaultIntensity}`
      }
    );
    if (!intensityPick) return;
    installSkills(extensionPath);
    writeAgentsMd(intensityPick.key);
    vscode.window.showInformationMessage(`🦖 Caveman Mode activated! Intensity: ${intensityPick.key}`);
  } else if (pick.action === 'intensity') {
    installSkills(extensionPath);
    writeAgentsMd(pick.intensity);
    const pluginInstalled = fs.existsSync(path.join(PLUGIN_DEST_DIR, 'hooks.json'));
    const syncNote = pluginInstalled
      ? ' (live-synced on next turn without resetting Prompt Cache prefix)'
      : ' (start a new chat or run "Install/Update Quota Guard Plugin" for instant mid-chat switching)';
    vscode.window.showInformationMessage(`🦖 Intensity changed to: ${pick.intensity}${syncNote}`);
  }

  await updateStatusBar(bar, { force: true });
}

// ── Python & Git helpers ───────────────────────────────────────────────────
function spawnCheckAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      const child = cp.spawn(cmd, args, {
        stdio: 'ignore',
        windowsHide: true,
        shell: Boolean(opts.shell)
      });
      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) { /* ignore */ }
        finish(false);
      }, opts.timeoutMs || 3000);
      child.on('error', () => { clearTimeout(timer); finish(false); });
      child.on('close', (code) => { clearTimeout(timer); finish(code === 0); });
    } catch (_) {
      finish(false);
    }
  });
}

async function findPythonCommandAsync() {
  if (cachedPythonCmd !== undefined) return cachedPythonCmd;
  const candidates = os.platform() === 'win32'
    ? [{ cmd: 'python', args: [] }, { cmd: 'py', args: ['-3'] }, { cmd: 'python3', args: [] }]
    : [{ cmd: 'python3', args: [] }, { cmd: 'python', args: [] }];

  for (const candidate of candidates) {
    const ok = await spawnCheckAsync(candidate.cmd, [...candidate.args, '--version'], { timeoutMs: 2500 });
    if (ok) {
      cachedPythonCmd = candidate;
      return candidate;
    }
  }
  cachedPythonCmd = null;
  return null;
}

async function hasClaudeBackendAsync() {
  if (process.env.ANTHROPIC_API_KEY) return true;
  if (cachedClaudeBackend !== undefined) return cachedClaudeBackend;
  const ok = await spawnCheckAsync('claude', ['--version'], {
    timeoutMs: 2500,
    shell: process.platform === 'win32'
  });
  cachedClaudeBackend = ok;
  return ok;
}

function execGit(args, cwd) {
  return new Promise((resolve, reject) => {
    cp.execFile('git', args, { cwd, maxBuffer: GIT_MAX_BUFFER, encoding: 'utf-8', windowsHide: true }, (err, stdout, stderr) => {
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
  const resolvedDir = path.dirname(path.resolve(filePath));
  const parentName = path.basename(resolvedDir) || 'root';
  const dirHash = crypto.createHash('sha1').update(resolvedDir).digest('hex').slice(0, 8);
  const stem = path.basename(filePath, path.extname(filePath));
  const primary = path.join(base, `${parentName}-${dirHash}`, `${stem}.original.md`);

  // Never overwrite the original virgin backup; write a timestamped backup on re-compression
  if (!fs.existsSync(primary)) {
    return primary;
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(base, `${parentName}-${dirHash}`, `${stem}.${ts}.original.md`);
}

function runNodeLocalCompress(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_COMPRESS_FILE_BYTES) {
    throw new Error(`File too large to compress safely (max ${Math.round(MAX_COMPRESS_FILE_BYTES / 1024)} KB).`);
  }
  const raw = fs.readFileSync(filePath, 'utf-8');
  const result = compressMarkdownLocal(raw);
  if (!result.valid) {
    throw new Error(`Compression validation failed: ${(result.validationErrors || []).join('; ')}`);
  }
  if (result.compressed === raw) {
    return { changed: false, savedPct: 0, backupPath: null };
  }
  const backupPath = getLocalBackupPath(filePath);
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.writeFileSync(backupPath, raw, 'utf-8');
  fs.writeFileSync(filePath, result.compressed, 'utf-8');
  return { changed: true, savedPct: result.savedPct, backupPath };
}

// ── Compress command ───────────────────────────────────────────────────────
async function compressActiveFile(extensionPath, targetUri) {
  let filePath = '';
  if (targetUri && targetUri.fsPath) {
    filePath = targetUri.fsPath;
    const openDoc = vscode.workspace.textDocuments.find((d) => d.fileName === filePath);
    if (openDoc && openDoc.isDirty) {
      const saved = await openDoc.save();
      if (!saved) {
        vscode.window.showWarningMessage('⚠️ Save the file before compressing.');
        return;
      }
    }
  } else {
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
    filePath = editor.document.fileName;
  }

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
  let python = null;
  let useNodeLocal = compressMode === 'local';

  if (!useNodeLocal && compressMode === 'auto') {
    const [hasClaude, pyCmd] = await Promise.all([
      hasClaudeBackendAsync(),
      findPythonCommandAsync()
    ]);
    python = pyCmd;
    if (!hasClaude || !python) {
      useNodeLocal = true;
    }
  }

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

  if (!python) {
    python = await findPythonCommandAsync();
  }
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
        windowsHide: true,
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
      msg += ' (Capped to 24 KB to protect context window.)';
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

// ── Async Session Log Finder (with TTL cache) ──────────────────────────────
async function findLatestSessionLogAsync(bypassCache = false) {
  const now = Date.now();
  if (!bypassCache && latestLogCache.ts > 0 && (now - latestLogCache.ts) < LOG_SCAN_CACHE_MS) {
    if (!latestLogCache.path || fs.existsSync(latestLogCache.path)) {
      return latestLogCache.path;
    }
  }

  let latestFile = null;
  let latestMtime = 0;

  const considerFile = async (fullPath) => {
    try {
      const stat = await fs.promises.stat(fullPath);
      if (stat.size > 0 && stat.mtimeMs > latestMtime) {
        latestMtime = stat.mtimeMs;
        latestFile = fullPath;
      }
    } catch (_) {
      // Ignore stat races
    }
  };

  // Fast async scan for Antigravity brain transcripts (prefer compact transcript.jsonl)
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  try {
    const entries = await fs.promises.readdir(brainDir, { withFileTypes: true });
    await Promise.all(entries.map(async (entry) => {
      if (!entry.isDirectory()) return;
      const logsDir = path.join(brainDir, entry.name, '.system_generated', 'logs');
      const compactLog = path.join(logsDir, 'transcript.jsonl');
      try {
        const st = await fs.promises.stat(compactLog);
        if (st.size > 0 && st.mtimeMs > latestMtime) {
          latestMtime = st.mtimeMs;
          latestFile = compactLog;
        }
        return;
      } catch (_) {
        // Fallback to transcript_full.jsonl
      }
      await considerFile(path.join(logsDir, 'transcript_full.jsonl'));
    }));
  } catch (_) {
    // Ignore unreadable brain directory
  }

  // Fallback recursive scan for CLI / Claude Code project logs only if no recent brain log found
  const fallbackRoots = [
    path.join(os.homedir(), '.gemini', 'config', 'projects'),
    path.join(os.homedir(), '.claude', 'projects')
  ];

  async function scanDirAsync(dir, depth) {
    if (depth > 3) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }

    await Promise.all(entries.map(async (entry) => {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') return;
        await scanDirAsync(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        await considerFile(fullPath);
      }
    }));
  }

  if (!latestFile) {
    for (const root of fallbackRoots) {
      await scanDirAsync(root, 0);
    }
  }

  latestLogCache = { path: latestFile, ts: Date.now() };
  return latestFile;
}

function getStatsChannel(context) {
  if (!statsChannel) {
    statsChannel = vscode.window.createOutputChannel('🦖 Caveman Stats');
    if (context) context.subscriptions.push(statsChannel);
  }
  return statsChannel;
}

async function showStatsCommand(context) {
  const channel = getStatsChannel(context);
  channel.clear();
  channel.show(true);

  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Window,
    title: '🦖 Loading Caveman session stats...'
  }, async () => {
    const latestFile = await findLatestSessionLogAsync(true);

    channel.appendLine('========================================');
    channel.appendLine('🦖 Caveman Stats');
    channel.appendLine('========================================');

    if (!latestFile) {
      channel.appendLine('No active session logs found.');
      channel.appendLine('Start a conversation with the AI to track stats.');
      return;
    }

    try {
      const raw = await fs.promises.readFile(latestFile, 'utf-8');
      // Single-pass parsing + cache drop forensics
      const { stats, drops } = parseAndAnalyzeSessionLog(raw);
      const cachePct = stats.totalInputTokens > 0
        ? `${(stats.cacheHitRate * 100).toFixed(1)}%`
        : 'N/A';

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

      const ruleState = getCavemanRuleState();
      const activeMode = ruleState.active ? ruleState.intensity : 'off';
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

      // 7-day aggregate telemetry across Antigravity sessions (async + cached)
      const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
      const agg = await aggregateRecentSessionsAsync(brainDir, 7, 50);
      if (agg.sessionsCount > 0) {
        const aggCachePct = agg.totalInputTokens > 0 ? `${(agg.cacheHitRate * 100).toFixed(1)}%` : 'N/A';
        channel.appendLine('----------------------------------------');
        channel.appendLine(`Last 7 days (${agg.sessionsCount} sessions, ${agg.totalTurns} turns):`);
        channel.appendLine(`  Avg cache hit:    ${aggCachePct} (${agg.heavySessions} heavy >150k)`);
        channel.appendLine(`  Total output:     ${agg.outputTokens.toLocaleString()} tokens`);
        if (activeMode !== 'off' && agg.outputTokens > 0) {
          const aggSavings = estimateSavings(agg.outputTokens, activeMode);
          const aggCost = estimateAggregateCostMetrics(agg, activeMode, stats.model);
          channel.appendLine(`  Est. saved (7d):  ~${aggSavings.estSaved.toLocaleString()} output tokens`);
          channel.appendLine(`  API-equiv. saved: ~${formatUsd(aggCost.totalSavedUsd)} (${formatUsd(aggCost.outputSavedUsd)} output + ${formatUsd(aggCost.cacheSavedUsd)} cache)`);
        }
      }

      const guardStats = readQuotaGuardStats(GUARD_STATS_FILE);
      if (guardStats.blockedCount > 0) {
        channel.appendLine('----------------------------------------');
        channel.appendLine(`Quota Guard blocks: ${guardStats.blockedCount} (~${guardStats.estTokensAvoided.toLocaleString()} tokens avoided)`);
      }
      channel.appendLine('========================================');
    } catch (err) {
      channel.appendLine(`❌ Error reading stats: ${err.message}`);
    }
  });
}

async function collectDashboardTelemetry(extensionPath, rangeDays = dashboardRangeDays, opts = {}) {
  const days = [1, 7, 30].includes(Number(rangeDays)) ? Number(rangeDays) : 7;
  const ruleState = getCavemanRuleState();
  const activeMode = ruleState.active ? ruleState.intensity : 'off';
  const extCfg = getExtensionConfig();
  const pluginInstalled = fs.existsSync(path.join(PLUGIN_DEST_DIR, 'hooks.json'));

  let version = '3.1.1';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf-8'));
    if (pkg.version) version = pkg.version;
  } catch (_) { /* ignore */ }

  let sessionStats = null;
  let drops = null;
  let sessionLabel = null;
  let isCold = false;
  let idleMinutes = 0;

  const latestFile = await findLatestSessionLogAsync(true);
  if (latestFile) {
    try {
      const [raw, stat] = await Promise.all([
        fs.promises.readFile(latestFile, 'utf-8'),
        fs.promises.stat(latestFile)
      ]);
      const analyzed = parseAndAnalyzeSessionLog(raw);
      sessionStats = analyzed.stats;
      drops = analyzed.drops;

      const parts = latestFile.split(path.sep);
      const logsIdx = parts.lastIndexOf('.system_generated');
      sessionLabel = logsIdx > 0
        ? `${parts[logsIdx - 1].slice(0, 8)} (${path.basename(latestFile)})`
        : path.basename(latestFile);

      const lastTurnTs = sessionStats.lastTimestampMs || stat.mtimeMs;
      const coldCheck = getColdCacheStatus(lastTurnTs, sessionStats.lastContextTokens);
      isCold = coldCheck.cold;
      idleMinutes = coldCheck.idleMinutes;
    } catch (_) { /* ignore */ }
  }

  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  const maxSessions = days >= 30 ? 150 : 50;
  const agg7d = await aggregateRecentSessionsAsync(brainDir, days, maxSessions);

  const modelHint = sessionStats ? sessionStats.model : 'unknown';
  const costSession = sessionStats
    ? estimateCostMetrics({
        inputTokens: sessionStats.inputTokens,
        cacheReadTokens: sessionStats.cacheReadTokens,
        outputTokens: sessionStats.outputTokens,
        mode: activeMode,
        model: modelHint
      })
    : null;
  const cost7d = agg7d && agg7d.sessionsCount > 0
    ? estimateAggregateCostMetrics(agg7d, activeMode, modelHint)
    : null;

  const guardStats = readQuotaGuardStats(GUARD_STATS_FILE);
  let overheadSummary = null;
  const nowMs = Date.now();
  if (!opts.bypassOverheadCache && overheadCache.data && (nowMs - overheadCache.ts) < OVERHEAD_CACHE_MS) {
    overheadSummary = overheadCache.data;
  } else {
    try {
      const audit = auditAntigravityOverhead({
        configDir: GLOBAL_CONFIG_DIR,
        agentsSkillsDir: path.join(os.homedir(), '.agents', 'skills'),
        workspacePath: getWorkspacePath(),
        mcpConfigPaths: [
          path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json'),
          path.join(GLOBAL_CONFIG_DIR, 'mcp_config.json')
        ]
      });
      overheadSummary = {
        totalRuleTokens: audit.totalRuleTokens,
        totalSkillTokens: audit.totalSkillTokens,
        skillsCount: audit.skills.length,
        mcpCount: audit.mcpServers.length,
        warnings: audit.warnings
      };
      overheadCache = { data: overheadSummary, ts: nowMs };
    } catch (_) { /* ignore */ }
  }

  return {
    version,
    activeMode,
    watchdogVerbosity: extCfg.watchdogVerbosity,
    coldCacheAction: extCfg.coldCacheAction,
    pluginInstalled,
    rangeDays: days,
    sessionLabel,
    sessionStats,
    drops,
    agg7d,
    costSession,
    cost7d,
    guardStats,
    overheadSummary,
    isCold,
    idleMinutes
  };
}

async function copySavingsCardCommand(extensionPath) {
  const data = await collectDashboardTelemetry(extensionPath, dashboardRangeDays);
  const card = buildSavingsCardMarkdown({
    mode: data.activeMode,
    rangeDays: data.rangeDays,
    sessionStats: data.sessionStats,
    agg7d: data.agg7d,
    costMetrics: (data.agg7d && data.agg7d.sessionsCount > 0) ? data.cost7d : data.costSession,
    guardStats: data.guardStats
  });
  await vscode.env.clipboard.writeText(card);
  vscode.window.showInformationMessage('📋 Savings Card copied to clipboard! Ready to paste in GitHub, X, Discord, or Reddit.');
}

async function openDashboardCommand(context, bar) {
  if (dashboardPanel) {
    dashboardPanel.reveal(vscode.ViewColumn.One);
  } else {
    dashboardPanel = vscode.window.createWebviewPanel(
      'antigravityCavemanDashboard',
      '🦖 Antigravity Caveman Dashboard',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    dashboardPanel.onDidDispose(() => {
      dashboardPanel = null;
    }, null, context.subscriptions);

    dashboardPanel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.action === 'switchIntensity' && msg.mode) {
        installSkills(context.extensionPath);
        writeAgentsMd(normalizeIntensity(msg.mode));
        await updateStatusBar(bar, { force: true });
        await renderDashboard(context.extensionPath);
      } else if (msg.action === 'deactivate') {
        removeSkills();
        removeFromAgentsMd();
        await updateStatusBar(bar, { force: true });
        await renderDashboard(context.extensionPath);
      } else if (msg.action === 'setRange' && [1, 7, 30].includes(Number(msg.days))) {
        dashboardRangeDays = Number(msg.days);
        await renderDashboard(context.extensionPath);
      } else if (msg.action === 'resetGuardStats') {
        resetQuotaGuardStats(GUARD_STATS_FILE);
        await renderDashboard(context.extensionPath);
      } else if (msg.action === 'copySavingsCard') {
        await copySavingsCardCommand(context.extensionPath);
      } else if (msg.action === 'runCommand' && typeof msg.command === 'string' && msg.command.startsWith('caveman.')) {
        await vscode.commands.executeCommand(msg.command);
        await renderDashboard(context.extensionPath, { bypassOverheadCache: true });
      } else if (msg.action === 'refresh') {
        await renderDashboard(context.extensionPath, { bypassOverheadCache: true });
      } else if (msg.action === 'openExternal' && typeof msg.url === 'string' && /^https:\/\//i.test(msg.url)) {
        await vscode.env.openExternal(vscode.Uri.parse(msg.url));
      }
    }, null, context.subscriptions);
  }

  await renderDashboard(context.extensionPath, { bypassOverheadCache: true });
}

async function renderDashboard(extensionPath, opts = {}) {
  if (!dashboardPanel) return;
  const seq = ++dashboardRenderSeq;
  const nonce = crypto.randomBytes(16).toString('hex');
  const data = await collectDashboardTelemetry(extensionPath, dashboardRangeDays, opts);
  if (!dashboardPanel || seq !== dashboardRenderSeq) return;
  dashboardPanel.webview.html = buildDashboardHtml(data, nonce);
}

async function copyHandoffCommand() {
  const latestFile = await findLatestSessionLogAsync(true);
  if (!latestFile) {
    vscode.window.showWarningMessage('⚠️ No active session log found to build a handoff summary.');
    return;
  }

  try {
    const tailLog = readTailText(latestFile, 512 * 1024);
    const tail = readTailSessionMetrics(latestFile);
    const cwd = getWorkspacePath();
    let gitBranch = '';
    let gitStatus = '';
    if (cwd) {
      [gitBranch, gitStatus] = await Promise.all([
        execGit(['branch', '--show-current'], cwd).then((s) => s.trim()).catch(() => ''),
        execGit(['status', '--short'], cwd).then((s) => s.trim()).catch(() => '')
      ]);
    }

    const handoff = buildFreshChatHandoff(tailLog, {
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
    : await findLatestSessionLogAsync(true);
  const tailLog = logPath ? readTailText(logPath, 512 * 1024) : '';
  const cwd = getWorkspacePath();
  let gitBranch = '';
  let gitStatus = '';
  if (cwd) {
    [gitBranch, gitStatus] = await Promise.all([
      execGit(['branch', '--show-current'], cwd).then((s) => s.trim()).catch(() => ''),
      execGit(['status', '--short'], cwd).then((s) => s.trim()).catch(() => '')
    ]);
  }
  const handoff = buildFreshChatHandoff(tailLog, {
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

async function configureWatchdogCommand() {
  const current = getExtensionConfig().watchdogVerbosity || 'quiet';
  const options = [
    { key: 'quiet', label: '🔕 quiet — max 1 single-line critical alert (>255k ctx, default)' },
    { key: 'off', label: '🚫 off — zero inline chat banners (Status Bar & Dashboard only)' },
    { key: 'verbose', label: '🔔 verbose — Tier 1, Tier 2, and Cache Drop alerts (rate-limited)' }
  ].map((o) => ({
    label: (o.key === current ? '$(check) ' : '       ') + o.label,
    key: o.key
  }));

  const pick = await vscode.window.showQuickPick(options, {
    title: '🔕 Watchdog Inline Alert Level',
    placeHolder: `Current: ${current}`
  });
  if (!pick) return;

  const cfg = vscode.workspace.getConfiguration('antigravityCaveman');
  await cfg.update('watchdog.verbosity', pick.key, vscode.ConfigurationTarget.Global);
  writePluginConfigFile();
  vscode.window.showInformationMessage(`🔕 Watchdog Alerts set to: ${pick.key}`);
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

function claimBrakeSignalAtomically(signalPath) {
  const claimedPath = `${signalPath}.claimed.${process.pid}.${Date.now()}`;
  try {
    fs.renameSync(signalPath, claimedPath);
  } catch (_) {
    // Another window already claimed or signal no longer exists
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(claimedPath, 'utf-8'));
  } catch (_) {
    return null;
  } finally {
    // Always wipe claimed signal file (containing csrfToken) immediately from disk
    try { fs.unlinkSync(claimedPath); } catch (_) { /* ignore */ }
  }
}

async function handleColdBrakeSignal(signalPath) {
  if (!fs.existsSync(signalPath)) return;

  // Let the focused window win multi-window races first
  if (!vscode.window.state.focused) {
    await new Promise((r) => setTimeout(r, 250));
    if (!fs.existsSync(signalPath)) return;
  }

  const signal = claimBrakeSignalAtomically(signalPath);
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
    brakeWatcher.on('error', () => {
      if (brakeWatcher) {
        try { brakeWatcher.close(); } catch (_) { /* ignore */ }
        brakeWatcher = null;
      }
    });
    if (context) {
      context.subscriptions.push({
        dispose: () => {
          if (debounceTimer) clearTimeout(debounceTimer);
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

function installNativePluginCommand(context) {
  try {
    syncNativePluginFiles(context.extensionPath);
    startColdBrakeWatcher(context);
    vscode.window.showInformationMessage(
      `🛡️ Antigravity Caveman Plugin installed (${PLUGIN_DEST_DIR}). Quota Guard & Context Watchdog active.`
    );
  } catch (err) {
    vscode.window.showErrorMessage(`❌ Failed to install Antigravity plugin: ${err.message}`);
  }
}

async function auditOverheadCommand(context) {
  const channel = getStatsChannel(context);
  channel.clear();
  channel.show(true);

  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Window,
    title: '🩺 Running Caveman token overhead audit...'
  }, async () => {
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
  });
}

async function maybeShowHooksOnboarding(context, bar) {
  try {
    if (!context || !context.globalState) return;
    const key = 'caveman.onboardingHooksPrompted';
    if (context.globalState.get(key)) return;
    const pluginInstalled = fs.existsSync(path.join(PLUGIN_DEST_DIR, 'hooks.json'));
    if (pluginInstalled) {
      await context.globalState.update(key, true);
      return;
    }
    await context.globalState.update(key, true);
    const choice = await vscode.window.showInformationMessage(
      '🦖 Antigravity Caveman: Install native Quota Guard & Watchdog hooks for automatic lockfile blocking, Prompt Cache protection, and live mode switching?',
      'Install Hooks (Recommended)',
      'Open Dashboard'
    );
    if (choice === 'Install Hooks (Recommended)') {
      installNativePluginCommand(context);
      await updateStatusBar(bar, { force: true });
    } else if (choice === 'Open Dashboard') {
      await openDashboardCommand(context, bar);
    }
  } catch (_) {
    // Ignore onboarding notification errors
  }
}

// ── Activate extension ─────────────────────────────────────────────────────
function activate(context) {
  autoSyncInstalledPlugin(context.extensionPath);
  migrateLegacyColdCacheSettings().catch(() => {});

  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  bar.command = 'caveman.menu';
  bar.show();
  context.subscriptions.push(bar);
  updateStatusBar(bar, { force: true }).catch(() => {});

  // Keep status bar & visible dashboard synced when window regains focus
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        updateStatusBar(bar).catch(() => {});
        if (dashboardPanel && dashboardPanel.visible) {
          renderDashboard(context.extensionPath).catch(() => {});
        }
      }
    })
  );

  // Sync VS Code Settings changes directly into the native plugin config.json
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityCaveman')) {
        writePluginConfigFile();
        updateStatusBar(bar, { force: true }).catch(() => {});
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.menu', () => openMenu(bar, context.extensionPath))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.activate', async () => {
      const def = getExtensionConfig().defaultIntensity;
      const pick = await vscode.window.showQuickPick(
        buildIntensityPickItems(def),
        { title: '🦖 Choose intensity level', placeHolder: `Default: ${def}` }
      );
      if (!pick) return;
      installSkills(context.extensionPath);
      writeAgentsMd(pick.key);
      await updateStatusBar(bar, { force: true });
      vscode.window.showInformationMessage(`🦖 Caveman Mode activated! Intensity: ${pick.key}`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.deactivate', async () => {
      removeSkills();
      removeFromAgentsMd();
      await updateStatusBar(bar, { force: true });
      vscode.window.showInformationMessage('🛑 Caveman Mode deactivated.');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.compressActiveFile', (uri) => {
      return compressActiveFile(context.extensionPath, uri);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.generateCommit', generateCommitMessageCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.codeReview', codeReviewCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.openDashboard', () => openDashboardCommand(context, bar))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.copySavingsCard', () => copySavingsCardCommand(context.extensionPath))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.showStats', () => showStatsCommand(context))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.copyHandoff', copyHandoffCommand)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('caveman.configureWatchdog', configureWatchdogCommand)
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
    vscode.commands.registerCommand('caveman.installPlugin', () => installNativePluginCommand(context))
  );

  startColdBrakeWatcher(context);
  maybeShowHooksOnboarding(context, bar).catch(() => {});
}

function deactivate() {
  statsChannel = null;
  if (dashboardPanel) {
    try { dashboardPanel.dispose(); } catch (_) { /* ignore */ }
    dashboardPanel = null;
  }
  if (brakeWatcher) {
    try { brakeWatcher.close(); } catch (_) { /* ignore */ }
    brakeWatcher = null;
  }
}

module.exports = { activate, deactivate };
