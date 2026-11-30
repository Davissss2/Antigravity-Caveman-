'use strict';

const fs = require('fs');
const path = require('path');
const { checkReadFileQuota, loadPluginConfig } = require('../lib/core');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

function safeStatSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch (_) {
    return null;
  }
}

async function main() {
  const cfg = loadPluginConfig(path.join(__dirname, '..', 'config.json'));
  if (process.env.CAVEMAN_QUOTA_GUARD === '0' || !cfg.quotaGuardEnabled) {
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

  const args = (payload.toolCall && payload.toolCall.args) || {};
  const maxKb = Number(process.env.CAVEMAN_MAX_UNRANGED_KB) || Number(cfg.maxUnrangedKB) || 350;
  const imageGuardKb = Number(process.env.CAVEMAN_IMAGE_GUARD_KB) || Number(cfg.imageGuardSessionKB) || 500;
  const transcriptSizeBytes = payload.transcriptPath ? safeStatSize(payload.transcriptPath) : null;

  const verdict = checkReadFileQuota(args, safeStatSize, {
    maxUnrangedBytes: maxKb * 1024,
    imageGuardSessionBytes: imageGuardKb * 1024,
    transcriptSizeBytes
  });

  if (verdict.decision === 'deny') {
    process.stdout.write(JSON.stringify({
      decision: 'deny',
      reason: verdict.reason
    }));
    return;
  }

  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
