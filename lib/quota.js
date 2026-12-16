'use strict';

const fs = require('fs');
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
  'go.sum',
  'uv.lock',
  'flake.lock',
  'podfile.lock',
  'package.resolved',
  'mix.lock',
  'gradle.lockfile',
  'packages.lock.json',
  'pipfile.lock',
  'pdm.lock',
  'shrinkwrap.yaml'
]);

const BLOAT_FILE_REGEX = /\.(min\.(js|css)|bundle\.js|js\.map|css\.map)$/i;
const BINARY_ARCHIVE_EXT_REGEX = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|wasm|sqlite|sqlite3|db|parquet|avro|pb|bin|exe|dll|so|dylib|dmg|iso|mp4|mov|mkv|avi|mp3|wav|flac)$/i;
const DATA_DUMP_EXT_REGEX = /\.(log|sql|csv|tsv|json|jsonl|ndjson|xml|svg|har|dump)$/i;
const EXEMPT_CONFIG_JSON = new Set([
  'package.json',
  'tsconfig.json',
  'jsconfig.json',
  'composer.json',
  'manifest.json',
  'settings.json',
  'launch.json',
  'tasks.json',
  'plugin.json',
  'hooks.json'
]);
const IMAGE_FILE_REGEX = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i;
const GENERATED_DIR_REGEX = /(^|[\\/])(node_modules|\.next|\.nuxt|\.svelte-kit|\.venv|coverage|\.turbo|dist|build|vendor)([\\/]|$)/i;

function readCavemanIgnorePatterns(targetPath, workspacePath) {
  const dirsToCheck = [];
  const seen = new Set();
  const addDir = (d) => {
    if (!d) return;
    const resolved = path.resolve(d);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      dirsToCheck.push(resolved);
    }
  };

  if (targetPath && typeof targetPath === 'string') {
    let cur = path.dirname(path.resolve(targetPath));
    for (let i = 0; i < 6; i++) {
      addDir(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  if (workspacePath && typeof workspacePath === 'string') {
    addDir(workspacePath);
  }

  const patterns = [];
  for (const dir of dirsToCheck) {
    const ignoreFile = path.join(dir, '.cavemanignore');
    try {
      if (!fs.existsSync(ignoreFile)) continue;
      const raw = fs.readFileSync(ignoreFile, 'utf-8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        patterns.push(trimmed);
      }
      break;
    } catch (_) {
      // Ignore unreadable .cavemanignore
    }
  }
  return patterns;
}

function isImageFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  return IMAGE_FILE_REGEX.test(path.basename(filePath).toLowerCase());
}

function matchSimplePattern(filePath, pattern) {
  if (!filePath || !pattern || typeof pattern !== 'string') return false;
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  const normalizedPath = String(filePath).replace(/\\/g, '/');
  const base = path.basename(normalizedPath);
  const normalizedPat = trimmed.replace(/\\/g, '/');
  const escaped = normalizedPat
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '__DOUBLE_STAR__')
    .replace(/\*/g, '[^/]*')
    .replace(/__DOUBLE_STAR__/g, '.*')
    .replace(/\?/g, '.');
  try {
    const re = new RegExp(`^${escaped}$`, 'i');
    if (normalizedPat.includes('/')) {
      return re.test(normalizedPath) || new RegExp(`(^|/)${escaped}$`, 'i').test(normalizedPath);
    }
    return re.test(base) || re.test(normalizedPath);
  } catch (_) {
    return false;
  }
}

function matchesAnyPattern(filePath, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  return patterns.some((p) => matchSimplePattern(filePath, p));
}

function estimateBlockedTokens(size, fallbackTokens) {
  if (typeof size === 'number' && size > 0) {
    return Math.max(1000, Math.round(size / 4));
  }
  return fallbackTokens;
}

function checkReadFileQuota(args, getFileSize, opts = {}) {
  const filePath = args.Path || args.AbsolutePath || args.path || '';
  if (!filePath || typeof filePath !== 'string') {
    return { decision: 'allow' };
  }

  if (matchesAnyPattern(filePath, opts.allowPatterns)) {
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
  const getSizeOnce = (() => {
    let computed = false;
    let cached = null;
    return () => {
      if (!computed) {
        computed = true;
        cached = typeof getFileSize === 'function' ? getFileSize(filePath) : null;
      }
      return cached;
    };
  })();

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
        category: 'heavy_image',
        estTokensAvoided: Math.max(25000, estTokK * 1000),
        reason: `[caveman-quota-guard] Direct image read "${base}" blocked in heavy session (~${estTokK}k tokens) to avoid breaking Prompt Cache (3-7x TTFT/quota spike). Delegate image analysis to a subagent returning text-only findings or run /compact first.`
      };
    }
    return { decision: 'allow' };
  }

  if (base === 'bun.lockb') {
    return {
      decision: 'deny',
      category: 'lockfile',
      estTokensAvoided: estimateBlockedTokens(getSizeOnce(), 25000),
      reason: '[caveman-quota-guard] Binary lockfile blocked. Query package.json instead.'
    };
  }

  if (BINARY_ARCHIVE_EXT_REGEX.test(base)) {
    return {
      decision: 'deny',
      category: 'binary',
      estTokensAvoided: estimateBlockedTokens(getSizeOnce(), 30000),
      reason: `[caveman-quota-guard] Binary/archive/database file "${base}" blocked to save quota. Inspect metadata or query via CLI tools instead.`
    };
  }

  if (BLOCKED_LOCKFILES.has(base) && !hasSmallRange) {
    return {
      decision: 'deny',
      category: 'lockfile',
      estTokensAvoided: estimateBlockedTokens(getSizeOnce(), 35000),
      reason: `[caveman-quota-guard] Lockfile "${base}" blocked to save quota. Use search or pass StartLine/EndLine (<=200 lines).`
    };
  }

  if (BLOAT_FILE_REGEX.test(base) && !hasSmallRange) {
    return {
      decision: 'deny',
      category: 'minified',
      estTokensAvoided: estimateBlockedTokens(getSizeOnce(), 25000),
      reason: `[caveman-quota-guard] Minified/map asset "${base}" blocked to save quota. Read source file or pass small line range.`
    };
  }

  if (!hasSmallRange && matchesAnyPattern(filePath, opts.extraBlockPatterns)) {
    return {
      decision: 'deny',
      category: 'custom_block',
      estTokensAvoided: estimateBlockedTokens(getSizeOnce(), 15000),
      reason: `[caveman-quota-guard] File "${base}" matches user extraBlockPatterns. Pass StartLine/EndLine (<=200 lines) or adjust antigravityCaveman.quotaGuard.extraBlockPatterns.`
    };
  }

  const size = getSizeOnce();
  if (typeof size === 'number' && !hasSmallRange) {
    if (GENERATED_DIR_REGEX.test(filePath) && size > maxGeneratedBytes) {
      return {
        decision: 'deny',
        category: 'generated',
        estTokensAvoided: estimateBlockedTokens(size, 40000),
        reason: `[caveman-quota-guard] Large generated/vendor file (${Math.round(size / 1024)} KB) blocked. Use search or StartLine/EndLine (<=200 lines).`
      };
    }
    if (DATA_DUMP_EXT_REGEX.test(base) && !EXEMPT_CONFIG_JSON.has(base) && size > maxDataDumpBytes) {
      return {
        decision: 'deny',
        category: 'datadump',
        estTokensAvoided: estimateBlockedTokens(size, 30000),
        reason: `[caveman-quota-guard] Large data/log file "${base}" (${Math.round(size / 1024)} KB) blocked without line bounds. Use search or pass StartLine/EndLine (<=200 lines).`
      };
    }
    if (size > maxUnrangedBytes) {
      return {
        decision: 'deny',
        category: 'large_file',
        estTokensAvoided: estimateBlockedTokens(size, 90000),
        reason: `[caveman-quota-guard] File "${base}" is ${Math.round(size / 1024)} KB without line bounds. Use outline/search or pass StartLine/EndLine (<=200 lines).`
      };
    }
  }

  return { decision: 'allow' };
}

function createEmptyGuardStats() {
  return {
    blockedCount: 0,
    estTokensAvoided: 0,
    byCategory: {},
    lastBlockedAt: 0,
    recent: []
  };
}

function readQuotaGuardStats(statsPath) {
  const empty = createEmptyGuardStats();
  if (!statsPath) return empty;
  try {
    if (!fs.existsSync(statsPath)) return empty;
    const parsed = JSON.parse(fs.readFileSync(statsPath, 'utf-8'));
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      blockedCount: Math.max(0, Number(parsed.blockedCount) || 0),
      estTokensAvoided: Math.max(0, Number(parsed.estTokensAvoided) || 0),
      byCategory: (parsed.byCategory && typeof parsed.byCategory === 'object') ? parsed.byCategory : {},
      lastBlockedAt: Number(parsed.lastBlockedAt) || 0,
      recent: Array.isArray(parsed.recent) ? parsed.recent.slice(-10) : []
    };
  } catch (_) {
    return empty;
  }
}

function recordQuotaGuardBlock(statsPath, verdict, filePath) {
  if (!statsPath || !verdict || verdict.decision !== 'deny') return null;
  try {
    const stats = readQuotaGuardStats(statsPath);
    const category = verdict.category || 'other';
    const avoided = Math.max(0, Number(verdict.estTokensAvoided) || 0);
    const now = Date.now();
    stats.blockedCount += 1;
    stats.estTokensAvoided += avoided;
    stats.byCategory[category] = (Number(stats.byCategory[category]) || 0) + 1;
    stats.lastBlockedAt = now;
    stats.recent.push({
      ts: now,
      file: filePath ? path.basename(String(filePath)) : 'unknown',
      category,
      estTokensAvoided: avoided
    });
    if (stats.recent.length > 10) {
      stats.recent = stats.recent.slice(-10);
    }
    fs.mkdirSync(path.dirname(statsPath), { recursive: true });
    const tmpPath = `${statsPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(stats, null, 2) + '\n', 'utf-8');
      fs.renameSync(tmpPath, statsPath);
    } catch (writeErr) {
      try { fs.unlinkSync(tmpPath); } catch (_) { /* ignore */ }
      throw writeErr;
    }
    return stats;
  } catch (_) {
    return null;
  }
}

function resetQuotaGuardStats(statsPath) {
  if (!statsPath) return false;
  try {
    if (fs.existsSync(statsPath)) {
      fs.unlinkSync(statsPath);
    }
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  BLOCKED_LOCKFILES,
  BLOAT_FILE_REGEX,
  BINARY_ARCHIVE_EXT_REGEX,
  DATA_DUMP_EXT_REGEX,
  IMAGE_FILE_REGEX,
  GENERATED_DIR_REGEX,
  isImageFilePath,
  readCavemanIgnorePatterns,
  matchSimplePattern,
  matchesAnyPattern,
  checkReadFileQuota,
  readQuotaGuardStats,
  recordQuotaGuardBlock,
  resetQuotaGuardStats
};
