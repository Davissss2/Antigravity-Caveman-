'use strict';

const path = require('path');

const BLOCKED_LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'composer.lock',
  'cargo.lock',
  'poetry.lock',
  'gemfile.lock',
  'bun.lock',
  'bun.lockb',
  'go.sum'
]);

const BLOAT_FILE_REGEX = /\.(min\.(js|css)|bundle\.js|js\.map|css\.map)$/i;
const DATA_DUMP_EXT_REGEX = /\.(log|sql|csv|tsv|json|jsonl|ndjson|xml|svg|har|dump)$/i;
const IMAGE_FILE_REGEX = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i;
const GENERATED_DIR_REGEX = /(^|[\\/])(node_modules|\.next|dist|build|vendor)([\\/]|$)/i;

function isImageFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  return IMAGE_FILE_REGEX.test(path.basename(filePath).toLowerCase());
}

function checkReadFileQuota(args, getFileSize, opts = {}) {
  const filePath = args.Path || args.AbsolutePath || args.path || '';
  if (!filePath || typeof filePath !== 'string') {
    return { decision: 'allow' };
  }

  const startLine = Number(args.StartLine || args.startLine || 0);
  const endLine   = Number(args.EndLine || args.endLine || 0);
  const hasSmallRange = startLine > 0 && endLine >= startLine && (endLine - startLine) <= 200;

  const base = path.basename(filePath).toLowerCase();
  const maxUnrangedBytes = opts.maxUnrangedBytes || 350 * 1024;
  const maxDataDumpBytes = opts.maxDataDumpBytes || 100 * 1024;
  const maxGeneratedBytes = opts.maxGeneratedBytes || 150 * 1024;
  const imageGuardSessionBytes = opts.imageGuardSessionBytes || 500 * 1024;
  const imageGuardTokens = opts.imageGuardTokens || Math.round(((imageGuardSessionBytes / 1024) / 4.5) * 1000);

  if (IMAGE_FILE_REGEX.test(base)) {
    const hasExactCtx = typeof opts.contextTokens === 'number' && opts.contextTokens > 0;
    const heavyByTokens = hasExactCtx && opts.contextTokens >= imageGuardTokens;
    const heavyBySize = !hasExactCtx && typeof opts.transcriptSizeBytes === 'number' && opts.transcriptSizeBytes >= imageGuardSessionBytes;
    if (heavyByTokens || heavyBySize) {
      const estTokK = hasExactCtx
        ? Math.round(opts.contextTokens / 1000)
        : Math.round((opts.transcriptSizeBytes / 1024) / 4.5);
      return {
        decision: 'deny',
        reason: `[caveman-quota-guard] Direct image read "${base}" blocked in heavy session (~${estTokK}k tokens) to avoid breaking Prompt Cache (3-7x TTFT/quota spike). Delegate image analysis to a subagent returning text-only findings or run /compact first.`
      };
    }
    return { decision: 'allow' };
  }

  if (base === 'bun.lockb') {
    return {
      decision: 'deny',
      reason: '[caveman-quota-guard] Binary lockfile blocked. Query package.json instead.'
    };
  }

  if (BLOCKED_LOCKFILES.has(base) && !hasSmallRange) {
    return {
      decision: 'deny',
      reason: `[caveman-quota-guard] Lockfile "${base}" blocked to save quota. Use search or pass StartLine/EndLine (<=200 lines).`
    };
  }

  if (BLOAT_FILE_REGEX.test(base) && !hasSmallRange) {
    return {
      decision: 'deny',
      reason: `[caveman-quota-guard] Minified/map asset "${base}" blocked to save quota. Read source file or pass small line range.`
    };
  }

  const size = typeof getFileSize === 'function' ? getFileSize(filePath) : null;
  if (typeof size === 'number' && !hasSmallRange) {
    if (GENERATED_DIR_REGEX.test(filePath) && size > maxGeneratedBytes) {
      return {
        decision: 'deny',
        reason: `[caveman-quota-guard] Large generated/vendor file (${Math.round(size / 1024)} KB) blocked. Use search or StartLine/EndLine (<=200 lines).`
      };
    }
    if (DATA_DUMP_EXT_REGEX.test(base) && size > maxDataDumpBytes) {
      return {
        decision: 'deny',
        reason: `[caveman-quota-guard] Large data/log file "${base}" (${Math.round(size / 1024)} KB) blocked without line bounds. Use search or pass StartLine/EndLine (<=200 lines).`
      };
    }
    if (size > maxUnrangedBytes) {
      return {
        decision: 'deny',
        reason: `[caveman-quota-guard] File "${base}" is ${Math.round(size / 1024)} KB without line bounds. Use outline/search or pass StartLine/EndLine (<=200 lines).`
      };
    }
  }

  return { decision: 'allow' };
}

module.exports = {
  BLOCKED_LOCKFILES,
  BLOAT_FILE_REGEX,
  DATA_DUMP_EXT_REGEX,
  IMAGE_FILE_REGEX,
  GENERATED_DIR_REGEX,
  isImageFilePath,
  checkReadFileQuota
};
