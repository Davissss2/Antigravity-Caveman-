'use strict';

const fs = require('fs');
const { checkReadFileQuota } = require('../lib/core');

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
  if (process.env.CAVEMAN_QUOTA_GUARD === '0') {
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
  const maxKb = Number(process.env.CAVEMAN_MAX_UNRANGED_KB) || 350;
  const verdict = checkReadFileQuota(args, (filePath) => {
    try {
      return fs.statSync(filePath).size;
    } catch (_) {
      return null;
    }
  }, { maxUnrangedBytes: maxKb * 1024 });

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
