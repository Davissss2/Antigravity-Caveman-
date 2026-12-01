'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  evaluateWatchdog,
  loadPluginConfig,
  normalizeColdCacheAction,
  readTailSessionMetrics,
  parseIntensity,
  buildFreshChatHandoff,
  createHandoffConversation
} = require('../lib/core');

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
  return path.join(os.tmpdir(), `caveman-watchdog-${hash}.json`);
}

function readState(stateFile) {
  try {
    if (fs.existsSync(stateFile)) return JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
  } catch (_) {
    // Ignore stale state
  }
  return { lastTier: 0 };
}

function writeState(stateFile, state) {
  try {
    fs.writeFileSync(stateFile, JSON.stringify(state), 'utf-8');
  } catch (_) {
    // Ignore write failure
  }
}

function writeBrakeSignal(signalPath, data) {
  try {
    fs.mkdirSync(path.dirname(signalPath), { recursive: true });
    fs.writeFileSync(signalPath, JSON.stringify(data), 'utf-8');
  } catch (_) {
    // Ignore signal write errors
  }
}

async function main() {
  const cfg = loadPluginConfig(path.join(__dirname, '..', 'config.json'));
  if (process.env.CAVEMAN_WATCHDOG === '0' || !cfg.watchdogEnabled) {
    process.stdout.write('{}');
    return;
  }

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

  const stateFile = getStateFile(payload.conversationId || payload.transcriptPath);
  const prevState = readState(stateFile);
  const tailMetrics = payload.transcriptPath ? readTailSessionMetrics(payload.transcriptPath) : null;
  let activeIntensity = null;
  try {
    const agentsPath = path.join(os.homedir(), '.gemini', 'config', 'AGENTS.md');
    if (fs.existsSync(agentsPath)) {
      activeIntensity = parseIntensity(fs.readFileSync(agentsPath, 'utf-8'));
    }
  } catch (_) {
    // Ignore unreadable AGENTS.md
  }

  let coldCacheAction = normalizeColdCacheAction(
    process.env.CAVEMAN_COLD_CACHE_ACTION || cfg.coldCacheAction,
    cfg.coldBrakeEnabled
  );
  if (process.env.CAVEMAN_COLD_BRAKE === '0') {
    coldCacheAction = 'off';
  } else if (coldCacheAction === 'ask' && cfg.autoHandoffEnabled) {
    coldCacheAction = 'auto-new-chat';
  }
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
    tier1Bytes: (Number(cfg.watchdogTier1KB) || 500) * 1024,
    tier2Bytes: (Number(cfg.watchdogTier2KB) || 1000) * 1024,
    turnWarn: Number(cfg.watchdogTurnWarn) || 20,
    metrics: tailMetrics,
    activeIntensity,
    coldCacheAction,
    coldBrakeMinTokens
  });

  if (
    result.nextState
    && (
      result.nextState.lastTier !== prevState.lastTier
      || Boolean(result.nextState.cacheDropWarned) !== Boolean(prevState.cacheDropWarned)
      || Boolean(result.nextState.coldCacheWarned) !== Boolean(prevState.coldCacheWarned)
      || Number(result.nextState.coldBrakeLastTs || 0) !== Number(prevState.coldBrakeLastTs || 0)
    )
  ) {
    writeState(stateFile, result.nextState);
  }

  if (result.terminate && result.errorMessage) {
    let msg = result.errorMessage;
    let createdId = null;
    if (coldCacheAction === 'auto-new-chat' && payload.transcriptPath && fs.existsSync(payload.transcriptPath)) {
      try {
        const rawLog = fs.readFileSync(payload.transcriptPath, 'utf-8');
        const handoff = buildFreshChatHandoff(rawLog, {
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

    // Signal the VS Code extension to display interactive prompt or auto-copy handoff (0 polling)
    const signalPath = process.env.CAVEMAN_BRAKE_SIGNAL_PATH
      || path.join(__dirname, '..', 'cold-brake-signal.json');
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
      lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS || '',
      csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN || '',
      projectId: process.env.ANTIGRAVITY_PROJECT_ID || ''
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
    process.stdout.write(JSON.stringify({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: '',
            metadata: {
              user_markdown: result.userMarkdown
            }
          }
        }
      ]
    }));
    return;
  }

  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
