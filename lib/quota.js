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
const BINARY_ARCHIVE_EXT_REGEX = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|wasm|sqlite|sqlite3|db|parquet|avro|pb|bin|exe|dll|so|dylib|dmg|iso|mov|mkv|avi)$/i;
const DOCUMENT_FILE_REGEX = /\.(pdf|docx?|pptx?|odt|odp)$/i;
const SPREADSHEET_FILE_REGEX = /\.(xlsx?|ods)$/i;
const MEDIA_NATIVE_REGEX = /\.(mp3|wav|m4a|aac|ogg|opus|flac|mp4|webm)$/i;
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

function isDocumentFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  return DOCUMENT_FILE_REGEX.test(path.basename(filePath).toLowerCase());
}

function isSpreadsheetFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  return SPREADSHEET_FILE_REGEX.test(path.basename(filePath).toLowerCase());
}

function isNativeMediaFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  return MEDIA_NATIVE_REGEX.test(path.basename(filePath).toLowerCase());
}

function resolveGuardStatsPath(pluginDir, env = process.env) {
  if (env && env.CAVEMAN_GUARD_STATS_PATH) return env.CAVEMAN_GUARD_STATS_PATH;
  if (env && env.PLUGIN_DATA) return path.join(env.PLUGIN_DATA, 'guard-stats.json');
  return path.join(pluginDir || '.', 'guard-stats.json');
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

function buildClampOverwrite(args, maxLines = 200) {
  const useCamel = (args.startLine !== undefined || args.endLine !== undefined)
    && args.StartLine === undefined
    && args.EndLine === undefined;
  const startKey = useCamel ? 'startLine' : 'StartLine';
  const endKey = useCamel ? 'endLine' : 'EndLine';
  const rawStart = Number(args.StartLine || args.startLine || 0);
  const clampedStart = Number.isFinite(rawStart) && rawStart > 0 ? Math.floor(rawStart) : 1;
  const clampedEnd = clampedStart + maxLines - 1;
  return {
    [startKey]: clampedStart,
    [endKey]: clampedEnd
  };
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
  const largeReadAction = opts.largeReadAction === 'clamp' ? 'clamp' : 'deny';
  const pdfTextFirst = opts.pdfTextFirst !== false;
  const maxUnrangedBytes = opts.maxUnrangedBytes || 80 * 1024;
  const maxDataDumpBytes = opts.maxDataDumpBytes || 48 * 1024;
  const maxGeneratedBytes = opts.maxGeneratedBytes || 64 * 1024;
  const imageGuardSessionBytes = opts.imageGuardSessionBytes || 500 * 1024;
  const imageGuardTokens = opts.imageGuardTokens || Math.round(((imageGuardSessionBytes / 1024) / 4.5) * 1000);
  const isHeavySession = () => {
    const hasExactCtx = typeof opts.contextTokens === 'number' && opts.contextTokens > 0;
    const heavyByTokens = hasExactCtx && opts.contextTokens >= imageGuardTokens;
    const heavyBySize = !hasExactCtx && typeof opts.transcriptSizeBytes === 'number' && opts.transcriptSizeBytes >= imageGuardSessionBytes;
    return {
      heavy: heavyByTokens || heavyBySize,
      estTokK: hasExactCtx
        ? Math.round(opts.contextTokens / 1000)
        : (typeof opts.transcriptSizeBytes === 'number' ? Math.round((opts.transcriptSizeBytes / 1024) / 4.5) : 0)
    };
  };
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
    const sess = isHeavySession();
    if (sess.heavy) {
      return {
        decision: 'deny',
        category: 'heavy_image',
        estTokensAvoided: Math.max(25000, sess.estTokK * 1000),
        reason: `[caveman-quota-guard] Direct image read "${base}" blocked in heavy session (~${sess.estTokK}k tokens) to avoid breaking Prompt Cache (3-7x TTFT/quota spike). Delegate image analysis to a subagent returning text-only findings or run /compact first.`
      };
    }
    return { decision: 'allow' };
  }

  // Native page-based documents (PDF/DOCX/PPTX): NEVER inject StartLine/EndLine (invalid on binary docs).
  // Default Antigravity layer is page_image (expensive vision tokens + cache killer); rewrite to page_text unless explicit.
  if (DOCUMENT_FILE_REGEX.test(base)) {
    const docOpts = (args.DocumentOptions && typeof args.DocumentOptions === 'object') ? args.DocumentOptions : null;
    const hasExplicitLayers = Boolean(docOpts && Array.isArray(docOpts.ContentLayers) && docOpts.ContentLayers.length > 0);
    const rawStartPage = docOpts && Number(docOpts.StartPage);
    const rawEndPage = docOpts && Number(docOpts.EndPage);
    const startPage = Number.isFinite(rawStartPage) && rawStartPage > 0 ? Math.floor(rawStartPage) : 1;
    const requestedEnd = Number.isFinite(rawEndPage) && rawEndPage >= startPage ? Math.floor(rawEndPage) : (startPage + 9);
    const clampedEnd = Math.min(requestedEnd, startPage + 9);

    if (!hasExplicitLayers && pdfTextFirst) {
      return {
        decision: 'allow',
        clamped: true,
        category: 'pdf_text',
        estTokensAvoided: 20000,
        overwrite: {
          DocumentOptions: {
            ...(docOpts || {}),
            ContentLayers: ['page_text'],
            StartPage: startPage,
            EndPage: clampedEnd
          }
        },
        reason: `[caveman-quota-guard] Rewrote "${base}" to page_text (pages ${startPage}-${clampedEnd}) to save ~85% tokens and protect Prompt Cache. Pass DocumentOptions.ContentLayers=["page_image"] explicitly if visual layout is needed.`
      };
    }

    if (hasExplicitLayers && docOpts.ContentLayers.includes('page_image')) {
      const sess = isHeavySession();
      if (sess.heavy && docOpts.MediaResolution !== 'low') {
        const heavyEnd = Math.min(requestedEnd, startPage + 4);
        return {
          decision: 'allow',
          clamped: true,
          category: 'heavy_doc_image',
          estTokensAvoided: Math.max(15000, (heavyEnd - startPage + 1) * 3000),
          overwrite: {
            DocumentOptions: {
              ...docOpts,
              MediaResolution: 'low',
              StartPage: startPage,
              EndPage: heavyEnd
            }
          },
          reason: `[caveman-quota-guard] Downgraded "${base}" page_image read to low resolution (pages ${startPage}-${heavyEnd}) in heavy session (~${sess.estTokK}k tokens) to protect quota.`
        };
      }
    }
    return { decision: 'allow' };
  }

  // Native spreadsheets (XLSX/XLS/ODS): NEVER inject StartLine/EndLine; only downgrade visual layer in heavy sessions.
  if (SPREADSHEET_FILE_REGEX.test(base)) {
    const sheetOpts = (args.SpreadsheetOptions && typeof args.SpreadsheetOptions === 'object') ? args.SpreadsheetOptions : null;
    if (sheetOpts && Array.isArray(sheetOpts.ContentLayers) && sheetOpts.ContentLayers.includes('visual')) {
      const sess = isHeavySession();
      if (sess.heavy && sheetOpts.MediaResolution !== 'low') {
        return {
          decision: 'allow',
          clamped: true,
          category: 'heavy_sheet_visual',
          estTokensAvoided: 12000,
          overwrite: {
            SpreadsheetOptions: {
              ...sheetOpts,
              MediaResolution: 'low'
            }
          },
          reason: `[caveman-quota-guard] Downgraded "${base}" visual spreadsheet render to low resolution in heavy session (~${sess.estTokK}k tokens).`
        };
      }
    }
    return { decision: 'allow' };
  }

  // Native audio/video formats supported by read_file (AudioOptions/VideoOptions): NEVER inject StartLine/EndLine.
  if (MEDIA_NATIVE_REGEX.test(base)) {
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

  if (BLOAT_FILE_REGEX.test(base)) {
    return {
      decision: 'deny',
      category: 'minified',
      estTokensAvoided: estimateBlockedTokens(getSizeOnce(), 25000),
      reason: `[caveman-quota-guard] Minified/map asset "${base}" blocked to save quota (even single-line ranges can load hundreds of KB). Read source file instead.`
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
    const respondLarge = (category, fallbackTok, denyReason) => {
      if (largeReadAction === 'clamp') {
        const overwrite = buildClampOverwrite(args, 200);
        const s = overwrite.StartLine || overwrite.startLine;
        const e = overwrite.EndLine || overwrite.endLine;
        return {
          decision: 'allow',
          clamped: true,
          category,
          estTokensAvoided: Math.max(1000, Math.round(estimateBlockedTokens(size, fallbackTok) * 0.7)),
          overwrite,
          reason: `[caveman-quota-guard] Auto-clamped "${base}" (${Math.round(size / 1024)} KB) to lines ${s}-${e} to protect quota.`
        };
      }
      return {
        decision: 'deny',
        category,
        estTokensAvoided: estimateBlockedTokens(size, fallbackTok),
        reason: denyReason
      };
    };

    if (GENERATED_DIR_REGEX.test(filePath) && size > maxGeneratedBytes) {
      return respondLarge(
        'generated',
        40000,
        `[caveman-quota-guard] Large generated/vendor file (${Math.round(size / 1024)} KB) blocked. Use search or StartLine/EndLine (<=200 lines).`
      );
    }
    if (DATA_DUMP_EXT_REGEX.test(base) && !EXEMPT_CONFIG_JSON.has(base) && size > maxDataDumpBytes) {
      return respondLarge(
        'datadump',
        30000,
        `[caveman-quota-guard] Large data/log file "${base}" (${Math.round(size / 1024)} KB) blocked without line bounds. Use search or pass StartLine/EndLine (<=200 lines).`
      );
    }
    if (size > maxUnrangedBytes) {
      return respondLarge(
        'large_file',
        90000,
        `[caveman-quota-guard] File "${base}" is ${Math.round(size / 1024)} KB without line bounds. Use outline/search or pass StartLine/EndLine (<=200 lines).`
      );
    }
  }

  return { decision: 'allow' };
}

function createEmptyGuardStats() {
  return {
    blockedCount: 0,
    clampedCount: 0,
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
      clampedCount: Math.max(0, Number(parsed.clampedCount) || 0),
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
  if (!statsPath || !verdict || (verdict.decision !== 'deny' && !verdict.clamped)) return null;
  try {
    const stats = readQuotaGuardStats(statsPath);
    const category = verdict.category || 'other';
    const avoided = Math.max(0, Number(verdict.estTokensAvoided) || 0);
    const now = Date.now();
    const isClamp = Boolean(verdict.clamped && verdict.decision !== 'deny');
    if (isClamp) {
      stats.clampedCount += 1;
    } else {
      stats.blockedCount += 1;
    }
    stats.estTokensAvoided += avoided;
    stats.byCategory[category] = (Number(stats.byCategory[category]) || 0) + 1;
    stats.lastBlockedAt = now;
    stats.recent.push({
      ts: now,
      file: filePath ? path.basename(String(filePath)) : 'unknown',
      category,
      action: isClamp ? 'clamp' : 'deny',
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
  DOCUMENT_FILE_REGEX,
  SPREADSHEET_FILE_REGEX,
  MEDIA_NATIVE_REGEX,
  DATA_DUMP_EXT_REGEX,
  IMAGE_FILE_REGEX,
  GENERATED_DIR_REGEX,
  isImageFilePath,
  isDocumentFilePath,
  isSpreadsheetFilePath,
  isNativeMediaFilePath,
  resolveGuardStatsPath,
  readCavemanIgnorePatterns,
  matchSimplePattern,
  matchesAnyPattern,
  checkReadFileQuota,
  readQuotaGuardStats,
  recordQuotaGuardBlock,
  resetQuotaGuardStats
};
