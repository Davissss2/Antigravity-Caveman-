'use strict';

const fs = require('fs');
const path = require('path');
const { checkReadFileQuota, loadPluginConfig, readTailSessionMetrics } = require('../lib/core');

const ALLOW_RESPONSE = '{"decision":"allow"}';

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
    process.stdout.write(ALLOW_RESPONSE);
    return;
  }

  const raw = await readStdin();
  if (!raw.trim()) {
    process.stdout.write(ALLOW_RESPONSE);
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (_) {
    process.stdout.write(ALLOW_RESPONSE);
    return;
  }

  const args = (payload.toolCall && payload.toolCall.args) || {};
  const maxKb = Number(process.env.CAVEMAN_MAX_UNRANGED_KB) || Number(cfg.maxUnrangedKB) || 350;
  const maxDataDumpKb = Number(process.env.CAVEMAN_MAX_DATADUMP_KB) || Number(cfg.maxDataDumpKB) || 100;
  const imageGuardKb = Number(process.env.CAVEMAN_IMAGE_GUARD_KB) || Number(cfg.imageGuardSessionKB) || 500;
  const tailMetrics = payload.transcriptPath ? readTailSessionMetrics(payload.transcriptPath) : null;
  const transcriptSizeBytes = tailMetrics
    ? tailMetrics.fileSizeBytes
    : (payload.transcriptPath ? safeStatSize(payload.transcriptPath) : null);

  const verdict = checkReadFileQuota(args, safeStatSize, {
    maxUnrangedBytes: maxKb * 1024,
    maxDataDumpBytes: maxDataDumpKb * 1024,
    imageGuardSessionBytes: imageGuardKb * 1024,
    transcriptSizeBytes,
    contextTokens: tailMetrics ? tailMetrics.lastContextTokens : null
  });

  if (verdict.decision === 'deny') {
    process.stdout.write(JSON.stringify({
      decision: 'deny',
      reason: verdict.reason
    }));
    return;
  }

  process.stdout.write(ALLOW_RESPONSE);
}

main().catch(() => {
  process.stdout.write(ALLOW_RESPONSE);
});
