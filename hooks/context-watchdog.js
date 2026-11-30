'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { evaluateWatchdog } = require('../lib/core');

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
  if (process.env.CAVEMAN_WATCHDOG === '0') {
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
  const result = evaluateWatchdog(payload, prevState, (filePath) => {
    try {
      return fs.statSync(filePath).size;
    } catch (_) {
      return null;
    }
  });

  if (result.nextState && result.nextState.lastTier !== prevState.lastTier) {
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
