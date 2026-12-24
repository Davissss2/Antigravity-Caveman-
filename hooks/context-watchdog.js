'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const STATE_SUBDIR = process.env.PLUGIN_DATA
  ? path.join(process.env.PLUGIN_DATA, 'watchdog')
  : path.join(os.tmpdir(), 'caveman-watchdog');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

function getStateFile(conversationId) {
  const hash = crypto.createHash('sha1').update(String(conversationId || 'default')).digest('hex').slice(0, 12);
  return path.join(STATE_SUBDIR, `caveman-watchdog-${hash}.json`);
}

function readState(stateFile) {
  try {
    if (fs.existsSync(stateFile)) return { exists: true, state: JSON.parse(fs.readFileSync(stateFile, 'utf-8')) };
  } catch (_) {
    // Ignore stale state
  }
  return { exists: false, state: { lastTier: 0 } };
}

function writeState(stateFile, state) {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state), { encoding: 'utf-8', mode: 0o600 });
  } catch (_) {
    // Ignore write failure
  }
}

function writeBrakeSignal(signalPath, data) {
  let tmpPath = '';
  try {
    fs.mkdirSync(path.dirname(signalPath), { recursive: true });
    tmpPath = `${signalPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(data), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, signalPath);
  } catch (_) {
    if (tmpPath) {
      try { fs.unlinkSync(tmpPath); } catch (_e) { /* ignore */ }
    }
  }
}

function pruneStaleBrakeSignal(signalPath, maxAgeMs = 30000, nowMs = Date.now()) {
  if (!signalPath) return;
  try {
    const stat = fs.statSync(signalPath);
    if ((nowMs - stat.mtimeMs) > maxAgeMs) {
      fs.unlinkSync(signalPath);
    }
  } catch (_) {
    // Signal absent or already claimed
  }
}

function readActiveIntensity(prevState, parseIntensity) {
  const candidates = process.env.CAVEMAN_AGENTS_PATH
    ? [process.env.CAVEMAN_AGENTS_PATH]
    : [
        path.join(os.homedir(), '.gemini', 'config', 'AGENTS.md'),
        path.join(os.homedir(), '.gemini', 'GEMINI.md')
      ];

  const now = Date.now();
  for (const filePath of candidates) {
    try {
      const stat = fs.statSync(filePath);
      const mtimeMs = stat.mtimeMs || 0;
      const size = stat.size || 0;
      // Fast-path: skip readFileSync + regex when rule file mtime & size are unchanged and settled (>2s old)
      if (
        prevState
        && prevState.lastIntensity
        && prevState.lastIntensity !== 'off'
        && prevState.agentsPath === filePath
        && Number(prevState.agentsMtimeMs || 0) === mtimeMs
        && Number(prevState.agentsSize || -1) === size
        && (now - mtimeMs) > 2000
      ) {
        return { activeIntensity: prevState.lastIntensity, agentsMtimeMs: mtimeMs, agentsSize: size, agentsPath: filePath };
      }
      const content = fs.readFileSync(filePath, 'utf-8');
      const parsed = parseIntensity(content);
      if (parsed) {
        return { activeIntensity: parsed, agentsMtimeMs: mtimeMs, agentsSize: size, agentsPath: filePath };
      }
    } catch (_) {
      // Ignore missing or unreadable rule file
    }
  }
  return { activeIntensity: null, agentsMtimeMs: 0, agentsSize: 0, agentsPath: '' };
}

function readSessionStartMs(transcriptPath) {
  if (!transcriptPath) return 0;
  let fd = null;
  try {
    const stat = fs.statSync(transcriptPath);
    if (stat.size <= 0) return stat.birthtimeMs || 0;
    const readSize = Math.min(stat.size, 4096);
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(transcriptPath, 'r');
    fs.readSync(fd, buf, 0, readSize, 0);
    const head = buf.toString('utf-8');
    for (const line of head.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        const rawTs = entry.created_at || entry.timestamp;
        if (rawTs) {
          const parsed = Date.parse(rawTs);
          if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
      } catch (_) {
        // Skip malformed header lines
      }
    }
    return stat.birthtimeMs || 0;
  } catch (_) {
    return 0;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
  }
}

async function main() {
  const raw = await readStdin();
  if (!raw.trim()) {
    process.stdout.write('{}');
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (_) {
    process.stdout.write('{}');
    return;
  }

  // Ultra-fast zero-I/O exit on intra-turn tool-loop continuations (invocationNum > 0).
  // Real Antigravity sends invocationNum=0 at every user turn start and 1,2,3... after tool calls.
  // Only sample mid-loop context bloat every 5th round; skip config/modeSync/coldCache/disk completely otherwise.
  const invocationNum = Number(payload.invocationNum || 0);
  const isIntraTurnLoop = invocationNum > 0 && typeof payload.initialNumSteps === 'number';
  if (isIntraTurnLoop && (invocationNum % 5 !== 0)) {
    process.stdout.write('{}');
    return;
  }

  const { loadPluginConfig, normalizeColdCacheAction, normalizeWatchdogVerbosity } = require('../lib/config');
  const cfg = loadPluginConfig(path.join(__dirname, '..', 'config.json'));
  const watchdogEnabled = process.env.CAVEMAN_WATCHDOG !== '0' && cfg.watchdogEnabled;
  const modeSyncEnabled = !isIntraTurnLoop && process.env.CAVEMAN_MODE_SYNC !== '0' && cfg.watchdogModeSync !== false;

  if (!watchdogEnabled && !modeSyncEnabled) {
    process.stdout.write('{}');
    return;
  }

  const { evaluateWatchdog, pruneStaleWatchdogStates } = require('../lib/watchdog');
  const { evaluateModeSync, parseIntensity } = require('../lib/modes');

  const stateFile = getStateFile(payload.conversationId || payload.transcriptPath);
  const signalPath = process.env.CAVEMAN_BRAKE_SIGNAL_PATH
    || path.join(__dirname, '..', 'cold-brake-signal.json');
  if (!isIntraTurnLoop) {
    pruneStaleBrakeSignal(signalPath);
  }
  const { exists: stateExisted, state: prevState } = readState(stateFile);
  if (!stateExisted && !isIntraTurnLoop && fs.existsSync(STATE_SUBDIR)) {
    // Prune orphaned watchdog temp files (>7d) inside dedicated subdir (never scans whole %TEMP%)
    pruneStaleWatchdogStates(STATE_SUBDIR);
  }

  const silentMode = process.env.CAVEMAN_SILENT_MODE === '1' || Boolean(cfg.silentMode);
  const watchdogVerbosity = silentMode
    ? 'off'
    : normalizeWatchdogVerbosity(process.env.CAVEMAN_WATCHDOG_VERBOSITY || cfg.watchdogVerbosity);

  let coldCacheAction = isIntraTurnLoop
    ? 'off'
    : normalizeColdCacheAction(
        process.env.CAVEMAN_COLD_CACHE_ACTION || cfg.coldCacheAction,
        cfg.coldBrakeEnabled,
        cfg.autoHandoffEnabled
      );
  if (process.env.CAVEMAN_COLD_BRAKE === '0' || (silentMode && !process.env.CAVEMAN_COLD_CACHE_ACTION)) {
    coldCacheAction = 'off';
  }

  const { activeIntensity, agentsMtimeMs, agentsSize, agentsPath } = modeSyncEnabled
    ? readActiveIntensity(prevState, parseIntensity)
    : {
        activeIntensity: prevState.lastIntensity && prevState.lastIntensity !== 'off' ? prevState.lastIntensity : null,
        agentsMtimeMs: Number(prevState.agentsMtimeMs || 0),
        agentsSize: Number(prevState.agentsSize || 0),
        agentsPath: prevState.agentsPath || ''
      };

  const modeSync = modeSyncEnabled
    ? evaluateModeSync(prevState, activeIntensity, {
        invocationNum,
        initialNumSteps: payload.initialNumSteps,
        agentsMtimeMs,
        sessionStartMs: prevState.lastIntensity ? 0 : readSessionStartMs(payload.transcriptPath)
      })
    : { changed: false, systemMessage: null, userMarkdown: null, nextIntensity: prevState.lastIntensity, nextAgentsMtimeMs: agentsMtimeMs };

  const injectSteps = [];
  if (modeSync.changed && modeSync.systemMessage) {
    const showModeBanner = !silentMode && watchdogVerbosity !== 'off' && Boolean(modeSync.userMarkdown);
    injectSteps.push({
      systemMessage: {
        systemMessage: modeSync.systemMessage,
        metadata: showModeBanner ? { user_markdown: modeSync.userMarkdown } : {}
      }
    });
  }

  // Fast exit with zero transcript disk I/O when watchdog alerts and cold-cache protection are both off
  if (!watchdogEnabled || (watchdogVerbosity === 'off' && coldCacheAction === 'off')) {
    if (
      modeSync.nextIntensity !== prevState.lastIntensity
      || Number(modeSync.nextAgentsMtimeMs || 0) !== Number(prevState.agentsMtimeMs || 0)
      || Number(agentsSize || 0) !== Number(prevState.agentsSize || 0)
      || (agentsPath || '') !== (prevState.agentsPath || '')
    ) {
      writeState(stateFile, {
        ...prevState,
        lastIntensity: modeSync.nextIntensity,
        agentsMtimeMs: modeSync.nextAgentsMtimeMs,
        agentsSize,
        agentsPath
      });
    }
    process.stdout.write(injectSteps.length ? JSON.stringify({ injectSteps }) : '{}');
    return;
  }

  // Lazy load transcript utilities only when watchdog actually inspects transcript metrics
  const {
    readTailSessionMetrics,
    readTailText,
    buildFreshChatHandoff,
    createHandoffConversation
  } = require('../lib/transcript');

  const tailMetrics = payload.transcriptPath ? readTailSessionMetrics(payload.transcriptPath) : null;

  const coldBrakeMinTokens = Number(process.env.CAVEMAN_COLD_BRAKE_MIN_TOKENS)
    || Number(cfg.coldBrakeMinTokens)
    || 120000;

  const result = evaluateWatchdog(payload, prevState, (filePath) => {
    try {
      return fs.statSync(filePath).size;
    } catch (_) {
      return null;
    }
  }, {
    tier1Bytes: (Number(cfg.watchdogTier1KB) || 700) * 1024,
    tier2Bytes: (Number(cfg.watchdogTier2KB) || 1150) * 1024,
    turnWarn: Number(cfg.watchdogTurnWarn) || 30,
    verbosity: watchdogVerbosity,
    metrics: tailMetrics,
    activeIntensity,
    coldCacheAction,
    coldBrakeMinTokens
  });

  // When Cold-Cache Brake terminates the turn, modeSync injectSteps are not delivered to the model;
  // preserve prevState.lastIntensity AND file fingerprint so readActiveIntensity does not fast-path
  // back to the stale intensity on the next effective turn.
  const deferModeSync = Boolean(result.terminate && modeSync.changed);
  const mergedState = {
    ...(result.nextState || prevState),
    lastIntensity: deferModeSync ? prevState.lastIntensity : modeSync.nextIntensity,
    agentsMtimeMs: deferModeSync ? Number(prevState.agentsMtimeMs || 0) : modeSync.nextAgentsMtimeMs,
    agentsSize: deferModeSync ? Number(prevState.agentsSize || 0) : agentsSize,
    agentsPath: deferModeSync ? (prevState.agentsPath || '') : agentsPath
  };

  if (
    mergedState.lastTier !== prevState.lastTier
    || Boolean(mergedState.cacheDropWarned) !== Boolean(prevState.cacheDropWarned)
    || Boolean(mergedState.coldCacheWarned) !== Boolean(prevState.coldCacheWarned)
    || Number(mergedState.coldBrakeLastTs || 0) !== Number(prevState.coldBrakeLastTs || 0)
    || Number(mergedState.lastAlertInvocation || 0) !== Number(prevState.lastAlertInvocation || 0)
    || Number(mergedState.lastContextTokens || 0) !== Number(prevState.lastContextTokens || 0)
    || mergedState.lastIntensity !== prevState.lastIntensity
    || Number(mergedState.agentsMtimeMs || 0) !== Number(prevState.agentsMtimeMs || 0)
    || Number(mergedState.agentsSize || 0) !== Number(prevState.agentsSize || 0)
    || (mergedState.agentsPath || '') !== (prevState.agentsPath || '')
  ) {
    writeState(stateFile, mergedState);
  }

  if (result.terminate && result.errorMessage) {
    let msg = result.errorMessage;
    let createdId = null;
    if (coldCacheAction === 'auto-new-chat' && payload.transcriptPath && fs.existsSync(payload.transcriptPath)) {
      try {
        // Read only the tail (<=512 KB) to stay well within the 5s hook timeout on huge logs
        const tailLog = readTailText(payload.transcriptPath, 512 * 1024);
        const handoff = buildFreshChatHandoff(tailLog, {
          pendingPrompt: payload.lastUserInput || ''
        });
        createdId = await createHandoffConversation(handoff.text);
        if (createdId) {
          msg += ` Auto-handoff created a fresh conversation (${String(createdId).slice(0, 8)}) with ~${handoff.estTokens} token summary in your sidebar.`;
        }
      } catch (_) {
        // Ignore auto-handoff failures; brake message still protects quota
      }
    }

    // Signal the VS Code extension to display interactive prompt or auto-copy handoff (0 polling).
    // Security: NEVER write csrfToken to disk (POSIX mode 0o600 is ignored on Windows ACLs).
    const idleMin = tailMetrics && tailMetrics.lastTimestampMs
      ? Math.max(1, Math.round((Date.now() - tailMetrics.lastTimestampMs) / 60000))
      : 4;
    writeBrakeSignal(signalPath, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      action: coldCacheAction,
      conversationId: payload.conversationId || '',
      transcriptPath: payload.transcriptPath || '',
      contextTokens: tailMetrics ? tailMetrics.lastContextTokens : 0,
      idleMin,
      pendingPrompt: payload.lastUserInput || '',
      autoCreatedId: createdId,
      lsAddress: createdId ? '' : (process.env.ANTIGRAVITY_LS_ADDRESS || ''),
      projectId: createdId ? '' : (process.env.ANTIGRAVITY_PROJECT_ID || '')
    });

    process.stdout.write(JSON.stringify({
      injectSteps: [
        {
          errorMessage: {
            userMessage: msg
          }
        }
      ],
      terminationBehavior: 'terminate'
    }));
    return;
  }

  if (result.userMarkdown) {
    injectSteps.push({
      systemMessage: {
        systemMessage: '',
        metadata: {
          user_markdown: result.userMarkdown
        }
      }
    });
  }

  if (injectSteps.length > 0) {
    process.stdout.write(JSON.stringify({ injectSteps }));
    return;
  }

  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
