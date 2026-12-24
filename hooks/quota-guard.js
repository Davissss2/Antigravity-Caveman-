'use strict';

const fs = require('fs');
const path = require('path');
const {
  checkReadFileQuota,
  isImageFilePath,
  isDocumentFilePath,
  isSpreadsheetFilePath,
  resolveGuardStatsPath,
  readCavemanIgnorePatterns,
  matchesAnyPattern,
  recordQuotaGuardBlock
} = require('../lib/quota');
const { loadPluginConfig, normalizeLargeReadAction } = require('../lib/config');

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
  const targetPath = args.Path || args.AbsolutePath || args.path || '';
  const maxKb = Number(process.env.CAVEMAN_MAX_UNRANGED_KB) || Number(cfg.maxUnrangedKB) || 80;
  const maxDataDumpKb = Number(process.env.CAVEMAN_MAX_DATADUMP_KB) || Number(cfg.maxDataDumpKB) || 48;
  const imageGuardKb = Number(process.env.CAVEMAN_IMAGE_GUARD_KB) || Number(cfg.imageGuardSessionKB) || 500;
  const largeReadAction = normalizeLargeReadAction(
    process.env.CAVEMAN_LARGE_READ_ACTION || cfg.quotaGuardLargeReadAction
  );
  const pdfTextFirst = process.env.CAVEMAN_PDF_TEXT_FIRST === '0'
    ? false
    : (cfg.quotaGuardPdfTextFirst !== false);

  // Lazy transcript require + read: only load transcript module when target involves visual/image layers
  const docExplicitImage = isDocumentFilePath(targetPath)
    && args.DocumentOptions
    && Array.isArray(args.DocumentOptions.ContentLayers)
    && args.DocumentOptions.ContentLayers.includes('page_image');
  const sheetExplicitVisual = isSpreadsheetFilePath(targetPath)
    && args.SpreadsheetOptions
    && Array.isArray(args.SpreadsheetOptions.ContentLayers)
    && args.SpreadsheetOptions.ContentLayers.includes('visual');

  let tailMetrics = null;
  let transcriptSizeBytes = null;
  if (payload.transcriptPath && (isImageFilePath(targetPath) || docExplicitImage || sheetExplicitVisual)) {
    const { readTailSessionMetrics } = require('../lib/transcript');
    tailMetrics = readTailSessionMetrics(payload.transcriptPath);
    transcriptSizeBytes = tailMetrics
      ? tailMetrics.fileSizeBytes
      : safeStatSize(payload.transcriptPath);
  }

  const verdict = checkReadFileQuota(args, safeStatSize, {
    maxUnrangedBytes: maxKb * 1024,
    maxDataDumpBytes: maxDataDumpKb * 1024,
    imageGuardSessionBytes: imageGuardKb * 1024,
    largeReadAction,
    pdfTextFirst,
    transcriptSizeBytes,
    contextTokens: tailMetrics ? tailMetrics.lastContextTokens : null,
    allowPatterns: cfg.quotaGuardAllowPatterns,
    extraBlockPatterns: cfg.quotaGuardBlockPatterns
  });

  if (verdict.decision === 'deny' || verdict.clamped) {
    // Lazy .cavemanignore lookup only when initial verdict is deny/clamp (saves 6 stat syscalls on normal reads)
    const workspaceDir = payload.cwd
      || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0])
      || payload.workspacePath
      || '';
    const ignorePatterns = readCavemanIgnorePatterns(targetPath, workspaceDir);
    if (ignorePatterns.length > 0 && matchesAnyPattern(targetPath, ignorePatterns)) {
      process.stdout.write(ALLOW_RESPONSE);
      return;
    }

    const statsPath = resolveGuardStatsPath(path.join(__dirname, '..'));
    recordQuotaGuardBlock(statsPath, verdict, targetPath);

    if (verdict.clamped && verdict.overwrite) {
      process.stdout.write(JSON.stringify({
        decision: 'allow',
        overwrite: verdict.overwrite,
        reason: verdict.reason
      }));
      return;
    }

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
