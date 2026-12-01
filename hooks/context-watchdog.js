'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  evaluateWatchdog,
  loadPluginConfig,
  readTailSessionMetrics,
  parseIntensity,
  buildFreshChatHandoff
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

function createHandoffConversation(handoffText) {
  return new Promise((resolve) => {
    const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
    const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
    if (!lsAddr || !csrf) {
      resolve(null);
      return;
    }

    const [host, portStr] = lsAddr.split(':');
    const port = Number(portStr);
    if (!host || !port) {
      resolve(null);
      return;
    }

    const bodyObj = {
      title: 'Caveman Handoff',
      tags: ['caveman-handoff'],
      prompt: [{ text: handoffText }]
    };
    if (process.env.ANTIGRAVITY_PROJECT_ID) {
      bodyObj.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
    }
    const body = JSON.stringify(bodyObj);

    const req = http.request({
      hostname: host,
      port,
      path: '/product.v1.ConversationService/CreateConversation',
      method: 'POST',
      timeout: 2500,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf
      }
    }, (res) => {
      let resp = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => { resp += chunk; });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const parsed = JSON.parse(resp);
            resolve((parsed && parsed.conversation && parsed.conversation.id) || 'created');
            return;
          } catch (_) {
            resolve('created');
            return;
          }
        }
        resolve(null);
      });
    });

    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.write(body);
    req.end();
  });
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

  const coldBrakeEnabled = process.env.CAVEMAN_COLD_BRAKE === '0'
    ? false
    : (cfg.coldBrakeEnabled !== false);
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
    coldBrakeEnabled,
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
    if (cfg.autoHandoffEnabled && payload.transcriptPath && fs.existsSync(payload.transcriptPath)) {
      try {
        const rawLog = fs.readFileSync(payload.transcriptPath, 'utf-8');
        const handoff = buildFreshChatHandoff(rawLog, {
          pendingPrompt: payload.lastUserInput || ''
        });
        const createdId = await createHandoffConversation(handoff.text);
        if (createdId) {
          msg += ` Auto-handoff created a fresh conversation (${String(createdId).slice(0, 8)}) with ~${handoff.estTokens} token summary in your sidebar.`;
        }
      } catch (_) {
        // Ignore auto-handoff failures; brake message still protects quota
      }
    }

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
