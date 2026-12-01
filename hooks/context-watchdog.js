'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { evaluateWatchdog, loadPluginConfig, readTailSessionMetrics, parseIntensity } = require('../lib/core');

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
    activeIntensity
  });

  if (
    result.nextState
    && (
      result.nextState.lastTier !== prevState.lastTier
      || Boolean(result.nextState.cacheDropWarned) !== Boolean(prevState.cacheDropWarned)
      || Boolean(result.nextState.coldCacheWarned) !== Boolean(prevState.coldCacheWarned)
    )
  ) {
    writeState(stateFile, result.nextState);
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
