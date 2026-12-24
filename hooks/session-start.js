'use strict';

const path = require('path');
const { loadPluginConfig } = require('../lib/config');
const { buildWorkspaceSnapshot } = require('../lib/snapshot');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main() {
  const cfg = loadPluginConfig(path.join(__dirname, '..', 'config.json'));
  if (process.env.CAVEMAN_SESSION_MAP === '0' || cfg.sessionMapEnabled === false) {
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

  const cwd = payload.cwd
    || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0])
    || '';
  if (!cwd) {
    process.stdout.write('{}');
    return;
  }

  const snapshot = buildWorkspaceSnapshot(cwd);
  if (!snapshot) {
    process.stdout.write('{}');
    return;
  }

  process.stdout.write(JSON.stringify({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: snapshot
        }
      }
    ]
  }));
}

main().catch(() => {
  process.stdout.write('{}');
});
