'use strict';

const fs = require('fs');
const path = require('path');

const CAVEMAN_START = '<!-- CAVEMAN_START -->';
const CAVEMAN_END   = '<!-- CAVEMAN_END -->';

const CAVEMAN_SKILLS = [
  'caveman',
  'caveman-commit',
  'caveman-review',
  'caveman-compress',
  'cavecrew',
  'caveman-help',
  'caveman-stats'
];

const INTENSITIES = {
  lite:          'No filler/hedging. Keep articles + full sentences. Tight, direct.',
  full:          'Smart caveman. Drop articles, pronouns, filler, pleasantries. Fragments OK. Short synonyms. Direct technical facts only.',
  compact:       'Terse caveman. Shorter than full, still readable. One-line bullets max. Zero intros/outros/recaps/obvious context. State cause -> fix -> result only. Keep key verbs; no cryptic math symbols.',
  ultra:         'Telegraphic. Zero verbs/pronouns/articles/filler. Keywords + symbols (X → Y). Abbreviate prose (DB/auth/req/res/fn/err). Max 3 words/line, <=15 prose words. Code/diff only.',
  nano:          'Symbolic only. Single-char abbrev + logic/math (∴, ∵, ⇒, ∅, +, -). Zero prose. Raw code blocks only.',
  'wenyan-lite': 'Semi-classical Chinese. Drop filler/hedging, keep classical grammar register.',
  'wenyan-full': 'Full 文言文. 80-90% char reduction. Classical verbs-first + particles (之/乃/為/其).',
  'wenyan-ultra':'Extreme classical Chinese shorthand. Max compression.'
};

const INTENSITY_LABELS = {
  lite:          '⬜ lite    — drop filler, keep sentences',
  full:          '🟦 full    — classic caveman (default)',
  compact:       '🟪 compact — tighter than full, readable bullets',
  ultra:         '🟥 ultra   — extreme compression',
  nano:          '🔥 nano    — maximum compression (symbols only)',
  'wenyan-lite': '🟨 wenyan-lite  — semi-classical Chinese',
  'wenyan-full': '🟧 wenyan-full  — full 文言文',
  'wenyan-ultra':'🟫 wenyan-ultra — extreme classical Chinese'
};

const SAVINGS_RATIOS = {
  lite: 0.35,
  full: 0.65,
  compact: 0.73,
  ultra: 0.80,
  nano: 0.90,
  'wenyan-lite': 0.75,
  'wenyan-full': 0.85,
  'wenyan-ultra': 0.90
};

const COMPRESSIBLE_EXTS = new Set(['.md', '.txt', '.typ', '.typst', '.tex']);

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

const COLD_CACHE_ACTIONS = new Set(['ask', 'auto-new-chat', 'warn-only', 'off']);

const DEFAULT_PLUGIN_CONFIG = {
  quotaGuardEnabled: true,
  maxUnrangedKB: 350,
  maxDataDumpKB: 100,
  imageGuardSessionKB: 500,
  watchdogEnabled: true,
  watchdogTier1KB: 500,
  watchdogTier2KB: 1000,
  watchdogTurnWarn: 20,
  coldCacheAction: 'off',
  coldBrakeEnabled: false,
  coldBrakeMinTokens: 120000,
  autoHandoffEnabled: false,
  compressMode: 'auto'
};

function normalizeColdCacheAction(action, coldBrakeEnabled) {
  if (typeof action === 'string' && COLD_CACHE_ACTIONS.has(action)) {
    return action;
  }
  if (coldBrakeEnabled === true) return 'ask';
  return 'off';
}

function loadPluginConfig(configPath) {
  const cfg = { ...DEFAULT_PLUGIN_CONFIG };
  if (configPath && fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        Object.assign(cfg, parsed);
      }
    } catch (_) {
      // Fallback to defaults on invalid config
    }
  }
  return cfg;
}

function isSessionCacheCold(lastTimestampMs, contextTokens, opts = {}) {
  const minContextTokens = opts.minContextTokens || 80000;
  const idleThresholdMs = opts.idleThresholdMs || 4 * 60 * 1000;
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();
  if (typeof contextTokens !== 'number' || contextTokens < minContextTokens) return false;
  if (typeof lastTimestampMs !== 'number' || lastTimestampMs <= 0) return false;
  return (nowMs - lastTimestampMs) >= idleThresholdMs;
}

function formatSessionBadge(sizeBytes, contextTokens, cacheHitRate, isCold) {
  if (typeof contextTokens === 'number' && contextTokens >= 10000) {
    const exactK = Math.max(1, Math.round(contextTokens / 1000));
    if (isCold) {
      return ` · ~${exactK}k · cold`;
    }
    const cachePart = typeof cacheHitRate === 'number'
      ? ` · ${Math.round(cacheHitRate * 100)}%`
      : '';
    return ` · ~${exactK}k${cachePart}`;
  }
  if (typeof sizeBytes !== 'number' || sizeBytes < 45 * 1024) return '';
  const estTokK = Math.max(1, Math.round((sizeBytes / 1024) / 4.5));
  return ` · ~${estTokK}k`;
}

function getSessionHealthLevel(contextTokens, cacheHitRate, opts = {}) {
  const tier1Tokens = opts.tier1Tokens || 110000;
  const tier2Tokens = opts.tier2Tokens || 220000;
  const hasCtx = typeof contextTokens === 'number' && contextTokens > 0;
  if (hasCtx && contextTokens >= tier2Tokens) return 'critical';
  if (hasCtx && contextTokens >= 20000 && typeof cacheHitRate === 'number' && cacheHitRate < 0.50) {
    return 'critical';
  }
  if (hasCtx && contextTokens >= tier1Tokens) return 'warning';
  return 'normal';
}

const DIFF_EXCLUDE_PATHSPECS = [
  ':(exclude)package-lock.json',
  ':(exclude)pnpm-lock.yaml',
  ':(exclude)yarn.lock',
  ':(exclude)bun.lock',
  ':(exclude)bun.lockb',
  ':(exclude)go.sum',
  ':(exclude)Cargo.lock',
  ':(exclude)composer.lock',
  ':(exclude)*.min.js',
  ':(exclude)*.min.css',
  ':(exclude)*.map'
];

function capDiffOutput(diffText, statText, maxChars = 24000) {
  const diff = String(diffText || '');
  if (diff.length <= maxChars) {
    return { text: diff, truncated: false, droppedChars: 0 };
  }
  const statHeader = statText ? `${String(statText).trim()}\n\n` : '';
  const budget = Math.max(2000, maxChars - statHeader.length - 160);
  const sliced = diff.slice(0, budget);
  const droppedChars = diff.length - sliced.length;
  const droppedKB = Math.max(1, Math.round(droppedChars / 1024));
  return {
    text: `${statHeader}${sliced}\n\n[... truncated ~${droppedKB} KB to protect context window & quota ...]`,
    truncated: true,
    droppedChars
  };
}

function normalizeIntensity(intensity) {
  return Object.prototype.hasOwnProperty.call(INTENSITIES, intensity) ? intensity : 'full';
}

function buildCavemanBlock(intensity) {
  const level = normalizeIntensity(intensity);
  return `${CAVEMAN_START}
# Caveman Rules (Active)
## Intensity Level: ${level}
Rule: ${INTENSITIES[level]}
- Persist every turn until "stop caveman" / "normal mode".
- Preserve user's language, exact tech terms, code blocks, quoted errors.
- No filler, tool narration, decorative tables/emoji, or self-reference to style.
- Subagents: demand terse bullet findings only (no prose recaps).
- Format: \`[thing] [action] [reason]. [next step].\`
${CAVEMAN_END}`;
}

function upsertCavemanBlock(existingContent, block) {
  const content = existingContent || '';
  const startIdx = content.indexOf(CAVEMAN_START);
  if (startIdx !== -1) {
    const endIdx = content.indexOf(CAVEMAN_END, startIdx + CAVEMAN_START.length);
    const sliceEnd = endIdx !== -1 ? endIdx + CAVEMAN_END.length : content.length;
    return content.substring(0, startIdx) + block + content.substring(sliceEnd);
  }
  return content.trim() ? `${content.trim()}\n\n${block}\n` : `${block}\n`;
}

function removeCavemanBlock(existingContent) {
  const content = existingContent || '';
  const startIdx = content.indexOf(CAVEMAN_START);
  if (startIdx === -1) return content;

  const endIdx = content.indexOf(CAVEMAN_END, startIdx + CAVEMAN_START.length);
  const sliceEnd = endIdx !== -1 ? endIdx + CAVEMAN_END.length : content.length;
  const pre  = content.substring(0, startIdx).trim();
  const post = content.substring(sliceEnd).trim();
  return [pre, post].filter(Boolean).join('\n\n');
}

function parseIntensity(content) {
  if (!content || !content.includes(CAVEMAN_START)) return null;
  const m = content.match(/## Intensity Level: ([a-zA-Z0-9-]+)/);
  return m ? normalizeIntensity(m[1]) : 'full';
}

function isCompressibleFile(filePath) {
  if (!filePath) return false;
  const base = path.basename(filePath).toLowerCase();
  if (base.endsWith('.original.md')) return false;
  const ext = path.extname(filePath).toLowerCase();
  return ext === '' || COMPRESSIBLE_EXTS.has(ext);
}

function extractEntryUsage(entry) {
  if (!entry || typeof entry !== 'object') {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  }
  const usage = entry.usage || (entry.message && entry.message.usage) || null;
  const inputTokens = Number(
    (usage && (usage.input_tokens ?? usage.inputTokens))
    ?? entry.input_tokens
    ?? entry.inputTokens
    ?? 0
  ) || 0;
  const outputTokens = Number(
    (usage && (usage.output_tokens ?? usage.outputTokens))
    ?? entry.output_tokens
    ?? entry.outputTokens
    ?? 0
  ) || 0;
  const cacheReadTokens = Number(
    (usage && (usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? usage.cache_read_tokens ?? usage.cacheReadTokens))
    ?? entry.cache_read_tokens
    ?? entry.cacheReadTokens
    ?? entry.cache_read_input_tokens
    ?? entry.cacheReadInputTokens
    ?? 0
  ) || 0;
  return { inputTokens, outputTokens, cacheReadTokens };
}

function isModelTurnEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.type === 'PLANNER_RESPONSE') return true;
  if (entry.type === 'assistant' || entry.role === 'assistant') return true;
  if (entry.source === 'MODEL' && !entry.type) return true;
  return false;
}

function parseSessionLog(rawText) {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let lastContextTokens = 0;
  let lastCacheHitRate = null;
  let turns = 0;
  let model = 'unknown';

  if (!rawText) {
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      totalInputTokens: 0,
      cacheHitRate: 0,
      lastContextTokens,
      lastCacheHitRate,
      turns,
      model
    };
  }

  for (const line of rawText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (isModelTurnEntry(entry)) {
        turns++;
      }

      const step = extractEntryUsage(entry);
      if (step.inputTokens || step.outputTokens || step.cacheReadTokens) {
        inputTokens += step.inputTokens;
        outputTokens += step.outputTokens;
        cacheReadTokens += step.cacheReadTokens;
        const stepCtx = step.inputTokens + step.cacheReadTokens;
        if (stepCtx > 0) {
          lastContextTokens = stepCtx;
          lastCacheHitRate = step.cacheReadTokens / stepCtx;
        }
      }

      const entryModel = entry.model || (entry.message && entry.message.model);
      if (entryModel) {
        model = entryModel;
      }
    } catch (_) {
      // Ignore malformed JSONL lines
    }
  }

  const totalInputTokens = inputTokens + cacheReadTokens;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalInputTokens,
    cacheHitRate,
    lastContextTokens,
    lastCacheHitRate,
    turns,
    model
  };
}

function analyzeSessionCacheDrops(rawText) {
  const causes = {
    idleTtl: { count: 0, uncachedTokens: 0 },
    modelSwitch: { count: 0, uncachedTokens: 0 },
    mediaImage: { count: 0, uncachedTokens: 0 },
    asyncSystem: { count: 0, uncachedTokens: 0 },
    compaction: { count: 0, uncachedTokens: 0 },
    other: { count: 0, uncachedTokens: 0 }
  };
  let dropCount = 0;
  let totalDropUncachedTokens = 0;

  if (!rawText) {
    return { dropCount, totalDropUncachedTokens, causes };
  }

  let prev = null;
  let hadSysMsg = false;
  let hadMedia = false;

  for (const line of rawText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (_) {
      continue;
    }

    if (entry.type === 'SYSTEM_MESSAGE') hadSysMsg = true;
    if (Array.isArray(entry.media) && entry.media.length > 0) hadMedia = true;
    if (!isModelTurnEntry(entry)) continue;

    const step = extractEntryUsage(entry);
    const ctx = step.inputTokens + step.cacheReadTokens;
    const ts = entry.created_at ? Date.parse(entry.created_at) : (entry.timestamp ? Date.parse(entry.timestamp) : 0);
    const entryModel = entry.model || (entry.message && entry.message.model) || 'unknown';

    if (prev && ctx > 0) {
      const hit = step.cacheReadTokens / ctx;
      if (hit < 0.70 && step.inputTokens >= 5000) {
        const gapSec = (ts && prev.ts) ? Math.max(0, Math.round((ts - prev.ts) / 1000)) : 0;
        let key = 'other';
        if (entryModel !== 'unknown' && prev.model !== 'unknown' && entryModel !== prev.model) {
          key = 'modelSwitch';
        } else if (ctx < prev.ctx * 0.75) {
          key = 'compaction';
        } else if (gapSec >= 180) {
          key = 'idleTtl';
        } else if (hadMedia) {
          key = 'mediaImage';
        } else if (hadSysMsg) {
          key = 'asyncSystem';
        }
        causes[key].count++;
        causes[key].uncachedTokens += step.inputTokens;
        dropCount++;
        totalDropUncachedTokens += step.inputTokens;
      }
    }

    if (ctx > 0) {
      prev = { ctx, ts, model: entryModel };
    }
    hadSysMsg = false;
    hadMedia = false;
  }

  return { dropCount, totalDropUncachedTokens, causes };
}

function readTailSessionMetrics(filePath, tailBytes = 65536) {
  if (!filePath) return null;
  let fd = null;
  try {
    const stat = fs.statSync(filePath);
    const fileSizeBytes = stat.size;
    if (fileSizeBytes <= 0) {
      return { fileSizeBytes: 0, lastContextTokens: 0, lastInputTokens: 0, lastCacheReadTokens: 0, lastCacheHitRate: null, lastTimestampMs: stat.mtimeMs };
    }
    const readSize = Math.min(fileSizeBytes, tailBytes);
    const startPos = fileSizeBytes - readSize;
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readSize, startPos);

    const chunk = buf.toString('utf-8');
    const lines = chunk.split(/\r?\n/);
    // Drop possibly truncated first line when reading mid-file
    const startIdx = startPos > 0 ? 1 : 0;

    for (let i = lines.length - 1; i >= startIdx; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        const step = extractEntryUsage(entry);
        const ctx = step.inputTokens + step.cacheReadTokens;
        if (ctx > 0) {
          const parsedTs = entry.created_at ? Date.parse(entry.created_at) : (entry.timestamp ? Date.parse(entry.timestamp) : NaN);
          return {
            fileSizeBytes,
            lastContextTokens: ctx,
            lastInputTokens: step.inputTokens,
            lastCacheReadTokens: step.cacheReadTokens,
            lastCacheHitRate: step.cacheReadTokens / ctx,
            lastTimestampMs: Number.isFinite(parsedTs) ? parsedTs : stat.mtimeMs
          };
        }
      } catch (_) {
        // Ignore partial or non-JSON line
      }
    }

    return { fileSizeBytes, lastContextTokens: 0, lastInputTokens: 0, lastCacheReadTokens: 0, lastCacheHitRate: null, lastTimestampMs: stat.mtimeMs };
  } catch (_) {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
  }
}

function estimateSavings(outputTokens, mode) {
  if (!mode || mode === 'off' || outputTokens <= 0) {
    return { ratio: 0, estNormal: outputTokens, estSaved: 0 };
  }
  const ratio = SAVINGS_RATIOS[mode] || 0.65;
  const estNormal = Math.round(outputTokens / (1 - ratio));
  const estSaved = Math.max(0, estNormal - outputTokens);
  return { ratio, estNormal, estSaved };
}

// ── Quota Guard (PreToolUse for read_file/view_file) ───────────────────────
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

// ── Context Watchdog (PreInvocation, 0-token user_markdown) ────────────────
function evaluateWatchdog(input, prevState, getFileSize, opts = {}) {
  const tier1Bytes  = opts.tier1Bytes || 500 * 1024;   // ~110k tokens w/ JSONL overhead
  const tier2Bytes  = opts.tier2Bytes || 1000 * 1024;  // ~220k tokens
  const tier1Tokens = opts.tier1Tokens || Math.round(((tier1Bytes / 1024) / 4.5) * 1000);
  const tier2Tokens = opts.tier2Tokens || Math.round(((tier2Bytes / 1024) / 4.5) * 1000);
  const turnWarn    = opts.turnWarn || 20;

  const transcriptPath   = input && input.transcriptPath;
  const invocationNum    = Number((input && input.invocationNum) || 0);
  const lastUserInput    = String((input && input.lastUserInput) || '').trim();
  const lastTier         = Number((prevState && prevState.lastTier) || 0);
  const cacheDropWarned  = Boolean(prevState && prevState.cacheDropWarned);
  const coldCacheWarned  = Boolean(prevState && prevState.coldCacheWarned);
  const coldBrakeLastTs  = Number((prevState && prevState.coldBrakeLastTs) || 0);
  const metrics          = opts.metrics || null;
  const coldCacheAction  = normalizeColdCacheAction(opts.coldCacheAction, opts.coldBrakeEnabled);
  const coldBrakeEnabled = coldCacheAction === 'ask' || coldCacheAction === 'auto-new-chat';
  const coldBrakeMinTok  = Number(opts.coldBrakeMinTokens) || 120000;

  const exactTokens = metrics && typeof metrics.lastContextTokens === 'number' && metrics.lastContextTokens > 0
    ? metrics.lastContextTokens
    : null;
  const sizeBytes = (metrics && typeof metrics.fileSizeBytes === 'number')
    ? metrics.fileSizeBytes
    : (transcriptPath && typeof getFileSize === 'function' ? getFileSize(transcriptPath) : null);

  let tier = 0;
  if (exactTokens !== null) {
    if (exactTokens >= tier2Tokens) tier = 2;
    else if (exactTokens >= tier1Tokens || invocationNum >= turnWarn) tier = 1;
  } else if (typeof sizeBytes === 'number' && sizeBytes >= tier2Bytes) {
    tier = 2;
  } else if ((typeof sizeBytes === 'number' && sizeBytes >= tier1Bytes) || invocationNum >= turnWarn) {
    tier = 1;
  }

  const nextState = {
    lastTier: Math.max(lastTier, tier),
    cacheDropWarned,
    coldCacheWarned,
    coldBrakeLastTs
  };
  const messages = [];

  // 1-shot Cold-Cache Brake: stop BEFORE model call (0 tokens burned) on heavy idle session
  const isCompactCmd = /^\/compact\b/i.test(lastUserInput);
  if (
    coldBrakeEnabled
    && !isCompactCmd
    && exactTokens !== null
    && exactTokens >= coldBrakeMinTok
    && metrics
    && isSessionCacheCold(metrics.lastTimestampMs, exactTokens, {
      minContextTokens: coldBrakeMinTok,
      nowMs: opts.nowMs
    })
    && coldBrakeLastTs !== metrics.lastTimestampMs
  ) {
    const idleMin = Math.max(1, Math.round(((opts.nowMs || Date.now()) - metrics.lastTimestampMs) / 60000));
    const ctxK = Math.round(exactTokens / 1000);
    nextState.coldBrakeLastTs = metrics.lastTimestampMs;
    nextState.coldCacheWarned = true;
    return {
      userMarkdown: null,
      terminate: true,
      errorMessage: `[Caveman Cold-Cache Brake — 0 tokens burned] Session is ~${ctxK}k tokens and idle ~${idleMin}m (Prompt Cache TTL expired). Continuing here would re-pay ~${ctxK}k uncached tokens. Recommended: open a fresh chat (use "Caveman: Copy Fresh-Chat Handoff") or run /compact — or resend your message to proceed anyway.`,
      nextState
    };
  }

  if (tier > lastTier) {
    let sizeLabel;
    if (exactTokens !== null) {
      sizeLabel = `~${Math.round(exactTokens / 1000)}k context tokens`;
    } else if (typeof sizeBytes === 'number') {
      const kb = Math.round(sizeBytes / 1024);
      sizeLabel = `~${Math.round(kb / 4.5)}k tokens (${kb} KB log)`;
    } else {
      sizeLabel = `${invocationNum} steps`;
    }

    const modeHint = (opts.activeIntensity === 'full' || opts.activeIntensity === 'lite')
      ? ' Tip: switch to `compact` or `ultra` mode to trim remaining output tokens.'
      : '';

    messages.push(tier === 2
      ? `> **Caveman Quota Watchdog (High):** Session reached ${sizeLabel}. Run \`/compact\` or start a fresh chat now to avoid quadratic input quota burn and cache misses.${modeHint}`
      : `> **Caveman Quota Watchdog:** Session growing (${sizeLabel}). Consider \`/compact\` before starting a new phase to preserve quota and prompt cache.${modeHint}`);
  }

  if (
    !cacheDropWarned
    && invocationNum >= 3
    && exactTokens !== null
    && exactTokens >= 20000
    && typeof metrics.lastCacheHitRate === 'number'
    && metrics.lastCacheHitRate < 0.35
  ) {
    const pct = Math.round(metrics.lastCacheHitRate * 100);
    messages.push(`> **Caveman Cache Watchdog:** Prompt Cache hit dropped to ${pct}% on ~${Math.round(exactTokens / 1000)}k context. Avoid mid-session model switches, rule edits, or direct image reads to protect quota.`);
    nextState.cacheDropWarned = true;
  }

  if (
    coldCacheAction !== 'off'
    && !coldCacheWarned
    && exactTokens !== null
    && metrics
    && isSessionCacheCold(metrics.lastTimestampMs, exactTokens, { nowMs: opts.nowMs })
  ) {
    const idleMin = Math.max(1, Math.round(((opts.nowMs || Date.now()) - metrics.lastTimestampMs) / 60000));
    messages.push(`> **Caveman Idle Cache Alert:** Session was idle ~${idleMin}m at ~${Math.round(exactTokens / 1000)}k context (server Prompt Cache TTL likely expired). Run \`/compact\` or start a fresh chat for new phases to avoid paying full uncached input.`);
    nextState.coldCacheWarned = true;
  }

  return {
    userMarkdown: messages.length ? messages.join('\n\n') : null,
    terminate: false,
    errorMessage: null,
    nextState
  };
}

function buildFreshChatHandoff(rawTranscript, opts = {}) {
  const maxChars = opts.maxChars || 4000;
  const userGoals = [];
  const assistantNotes = [];

  if (rawTranscript) {
    for (const line of String(rawTranscript).split(/\r?\n/)) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (_) {
        continue;
      }

      if (entry.type === 'USER_INPUT' || entry.role === 'user') {
        const raw = typeof entry.content === 'string'
          ? entry.content
          : (entry.message && typeof entry.message.content === 'string' ? entry.message.content : '');
        const cleaned = raw
          .replace(/<\/?USER_REQUEST>/gi, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (cleaned && !/^\/compact\b/i.test(cleaned)) {
          userGoals.push(cleaned.slice(0, 180));
        }
      } else if (isModelTurnEntry(entry)) {
        const raw = typeof entry.content === 'string'
          ? entry.content
          : (entry.message && typeof entry.message.content === 'string' ? entry.message.content : '');
        const cleaned = raw.replace(/\s+/g, ' ').trim();
        if (cleaned) {
          assistantNotes.push(cleaned.slice(0, 220));
        }
      }
    }
  }

  const lines = [
    '# Context Handoff (Caveman Fresh-Chat Summary)',
    'Continuing prior session with fresh Prompt Cache.'
  ];

  if (opts.workspaceName || opts.gitBranch) {
    const ws = opts.workspaceName ? `Workspace: ${opts.workspaceName}` : '';
    const br = opts.gitBranch ? `Branch: ${opts.gitBranch}` : '';
    lines.push([ws, br].filter(Boolean).join(' | '));
  }

  const recentGoals = userGoals.slice(-5);
  if (recentGoals.length > 0) {
    lines.push('', '## Recent user goals');
    for (const g of recentGoals) {
      lines.push(`- ${g}`);
    }
  }

  const recentNotes = assistantNotes.slice(-2);
  if (recentNotes.length > 0) {
    lines.push('', '## Latest assistant state');
    for (const n of recentNotes) {
      lines.push(`- ${n}`);
    }
  }

  const gitStatus = String(opts.gitStatus || '').trim();
  if (gitStatus) {
    const statusLines = gitStatus.split(/\r?\n/).slice(0, 15);
    lines.push('', '## Modified files (git status --short)', '```', ...statusLines, '```');
  }

  const pending = String(opts.pendingPrompt || '').trim();
  if (pending) {
    lines.push('', '## Next task to execute now', pending);
  }

  let text = lines.join('\n').trim();
  if (text.length > maxChars) {
    text = text.slice(0, maxChars - 40) + '\n[... truncated for compact handoff ...]';
  }
  return {
    text,
    estTokens: estimateTokensFromBytes(Buffer.byteLength(text, 'utf-8'))
  };
}

// ── Token Overhead Auditor ─────────────────────────────────────────────────
function estimateTokensFromBytes(bytes) {
  return Math.round((bytes || 0) / 4);
}

function walkFiles(dir, filterFn, results = [], maxDepth = 4, depth = 0) {
  if (depth > maxDepth || !dir || !fs.existsSync(dir)) return results;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return results;
  }
  for (const entry of entries) {
    if (entry.name === '_disabled_backup' || entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, filterFn, results, maxDepth, depth + 1);
    } else if (entry.isFile() && filterFn(full, entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function extractSkillFrontmatterBytes(skillMdPath) {
  try {
    const raw = fs.readFileSync(skillMdPath, 'utf-8');
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (m) return Buffer.byteLength(m[1], 'utf-8');
    return Math.min(Buffer.byteLength(raw, 'utf-8'), 400);
  } catch (_) {
    return 0;
  }
}

function auditAntigravityOverhead({ configDir, agentsSkillsDir, workspacePath, mcpConfigPaths, brainDir }) {
  const rules = [];
  const ruleFiles = walkFiles(
    configDir,
    (full, name) => /\.md$/i.test(name) && (/([\\/])rules\1/i.test(full) || name.toUpperCase() === 'AGENTS.MD')
  );

  if (workspacePath) {
    const wsAgents = path.join(workspacePath, '.agents', 'rules');
    for (const f of walkFiles(wsAgents, (_, name) => /\.md$/i.test(name), [], 2)) {
      ruleFiles.push(f);
    }
    const wsAgentsMd = path.join(workspacePath, 'AGENTS.md');
    if (fs.existsSync(wsAgentsMd)) ruleFiles.push(wsAgentsMd);
  }

  for (const filePath of ruleFiles) {
    try {
      const stat = fs.statSync(filePath);
      rules.push({
        filePath,
        bytes: stat.size,
        estTokens: estimateTokensFromBytes(stat.size)
      });
    } catch (_) {
      // Skip unreadable file
    }
  }
  rules.sort((a, b) => b.bytes - a.bytes);

  const totalRuleTokens = rules.reduce((sum, r) => sum + r.estTokens, 0);

  // Detect duplicate skills & measure frontmatter overhead (injected every turn)
  const skillLocations = new Map();
  const skillDescriptions = [];
  const seenSkillPaths = new Set();

  const registerSkillsIn = (dir) => {
    if (!dir || !fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const skillDir = path.join(dir, entry.name);
        const skillMd = path.join(skillDir, 'SKILL.md');
        if (!fs.existsSync(skillMd)) continue;
        const resolved = path.resolve(skillMd);
        if (seenSkillPaths.has(resolved)) continue;
        seenSkillPaths.add(resolved);

        if (!skillLocations.has(entry.name)) skillLocations.set(entry.name, []);
        skillLocations.get(entry.name).push(skillDir);

        const fmBytes = extractSkillFrontmatterBytes(skillMd);
        skillDescriptions.push({
          name: entry.name,
          filePath: skillMd,
          bytes: fmBytes,
          estTokens: estimateTokensFromBytes(fmBytes)
        });
      }
    } catch (_) {
      // Ignore
    }
  };

  registerSkillsIn(path.join(configDir || '', 'skills'));
  registerSkillsIn(agentsSkillsDir);
  if (workspacePath) {
    registerSkillsIn(path.join(workspacePath, '.agents', 'skills'));
  }

  const pluginsDir = path.join(configDir || '', 'plugins');
  const slowHooks = [];
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const plugin of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!plugin.isDirectory()) continue;
        const pRoot = path.join(pluginsDir, plugin.name);
        registerSkillsIn(path.join(pRoot, 'skills'));
        const hooksFile = path.join(pRoot, 'hooks.json');
        if (fs.existsSync(hooksFile)) {
          try {
            const hooksJson = JSON.parse(fs.readFileSync(hooksFile, 'utf-8'));
            for (const [hookName, cfg] of Object.entries(hooksJson)) {
              if (!cfg || cfg.enabled === false) continue;
              const events = ['PreInvocation', 'PreToolUse', 'PostToolUse'];
              for (const ev of events) {
                if (!Array.isArray(cfg[ev])) continue;
                const flatHandlers = cfg[ev].flatMap((item) => Array.isArray(item.hooks) ? item.hooks : [item]);
                for (const h of flatHandlers) {
                  if (h && typeof h.command === 'string' && /\b(py|python|python3)\b/i.test(h.command)) {
                    slowHooks.push({
                      plugin: plugin.name,
                      hook: hookName,
                      event: ev,
                      command: h.command
                    });
                  }
                }
              }
            }
          } catch (_) {
            // Ignore malformed hooks.json
          }
        }
      }
    } catch (_) {
      // Ignore
    }
  }

  skillDescriptions.sort((a, b) => b.estTokens - a.estTokens);
  const totalSkillTokens = skillDescriptions.reduce((sum, s) => sum + s.estTokens, 0);

  // Inspect MCP servers config if paths provided
  const mcpServers = [];
  const seenMcp = new Set();
  for (const cfgPath of (mcpConfigPaths || [])) {
    if (!cfgPath || !fs.existsSync(cfgPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      const map = parsed.mcpServers || parsed.servers || {};
      for (const [name, def] of Object.entries(map)) {
        if (def && def.disabled === true) continue;
        if (seenMcp.has(name)) continue;
        seenMcp.add(name);
        mcpServers.push({ name, configPath: cfgPath });
      }
    } catch (_) {
      // Ignore invalid mcp_config.json
    }
  }

  // Optional recent session cache health check
  let sessionSummary = null;
  if (brainDir && fs.existsSync(brainDir)) {
    try {
      const candidates = [];
      for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const logPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        if (!fs.existsSync(logPath)) continue;
        try {
          const st = fs.statSync(logPath);
          if (st.size > 0) candidates.push({ logPath, mtimeMs: st.mtimeMs });
        } catch (_) { /* ignore */ }
      }
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const recent = candidates.slice(0, 10);
      let sumIn = 0;
      let sumCache = 0;
      let sumOut = 0;
      let heavyCount = 0;
      let analyzed = 0;
      for (const c of recent) {
        try {
          const parsed = parseSessionLog(fs.readFileSync(c.logPath, 'utf-8'));
          if (parsed.totalInputTokens > 0 || parsed.outputTokens > 0) {
            analyzed++;
            sumIn += parsed.inputTokens;
            sumCache += parsed.cacheReadTokens;
            sumOut += parsed.outputTokens;
            if (parsed.lastContextTokens >= 150000) heavyCount++;
          }
        } catch (_) { /* ignore */ }
      }
      if (analyzed > 0) {
        const totIn = sumIn + sumCache;
        sessionSummary = {
          sessionsAnalyzed: analyzed,
          avgCacheHitRate: totIn > 0 ? sumCache / totIn : 0,
          totalOutputTokens: sumOut,
          heavySessions: heavyCount
        };
      }
    } catch (_) {
      // Ignore brain scan errors
    }
  }

  const duplicateSkills = [];
  for (const [name, locations] of skillLocations.entries()) {
    if (locations.length > 1) {
      duplicateSkills.push({ name, locations });
    }
  }

  const warnings = [];
  for (const r of rules) {
    if (r.estTokens >= 2500) {
      warnings.push(`Heavy always-on rule (${r.estTokens} est tokens/turn): ${r.filePath}`);
    }
  }
  for (const s of skillDescriptions) {
    if (s.estTokens >= 120) {
      warnings.push(`Verbose skill description "${s.name}" (~${s.estTokens} tok/turn): trim YAML description`);
    }
  }
  if (totalSkillTokens >= 1500) {
    warnings.push(`Large skill catalog frontmatter (~${totalSkillTokens} est tokens/turn across ${skillDescriptions.length} skills)`);
  }
  if (mcpServers.length >= 6) {
    warnings.push(`${mcpServers.length} enabled MCP servers add fixed tool-schema overhead every turn`);
  }
  if (sessionSummary && sessionSummary.avgCacheHitRate < 0.70) {
    warnings.push(`Low avg Prompt Cache hit (${Math.round(sessionSummary.avgCacheHitRate * 100)}% over ${sessionSummary.sessionsAnalyzed} recent sessions)`);
  }
  for (const d of duplicateSkills) {
    warnings.push(`Duplicate skill "${d.name}" in ${d.locations.length} locations`);
  }
  for (const sh of slowHooks) {
    warnings.push(`Sync Python hook on ${sh.event} (${sh.plugin}/${sh.hook}) adds ~250-600ms latency per step`);
  }

  return {
    rules,
    totalRuleTokens,
    skills: skillDescriptions,
    totalSkillTokens,
    mcpServers,
    sessionSummary,
    duplicateSkills,
    slowHooks,
    warnings
  };
}

// ── Pure-Node Offline Markdown Compressor & Skill Description Trimmer ──────
const SENSITIVE_BASENAME_REGEX = /^(\.env(\..+)?|\.netrc|credentials(\..+)?|secrets?(\..+)?|passwords?(\..+)?|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|authorized_keys|known_hosts|.*\.(pem|key|p12|pfx|crt|cer|jks|keystore|asc|gpg))$/i;
const SENSITIVE_PATH_PARTS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker']);
const PROTECT_SPAN_REGEX = /`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)]+|(?:\.\/|\.\.\/|\/|[A-Za-z]:\\)[\w\-/\\.]+/g;

const LOCAL_PHRASE_REPLACEMENTS = [
  [/\bin order to\b/gi, 'to'],
  [/\bmake sure to\b/gi, 'ensure'],
  [/\bthe reason (?:is )?(?:that|because)\b/gi, 'because'],
  [/\bdue to the fact that\b/gi, 'because'],
  [/\bat this point in time\b/gi, 'now'],
  [/\ba large number of\b/gi, 'many'],
  [/\bwith respect to\b/gi, 'for'],
  [/\bin addition to\b/gi, 'plus'],
  [/\byou should always\b/gi, ''],
  [/\byou should\b/gi, ''],
  [/\bplease note that\b/gi, ''],
  [/\bit is important to\b/gi, ''],
  [/\bit might be worth\b/gi, ''],
  [/\byou could consider\b/gi, ''],
  [/\bremember to\b/gi, ''],
  [/\bimplement a solution for\b/gi, 'fix'],
  [/\butilize\b/gi, 'use'],
  [/\bextensive\b/gi, 'big'],
  [/\bcon el objetivo de\b/gi, 'para'],
  [/\bcon el fin de\b/gi, 'para'],
  [/\bes importante que\b/gi, ''],
  [/\baseg[uú]rate de\b/gi, ''],
  [/\bpor lo tanto\b/gi, '=>'],
  [/\bsin embargo\b/gi, 'pero'],
  [/\bten en cuenta que\b/gi, ''],
  [/\bde forma autom[aá]tica\b/gi, 'auto'],
  [/\bpara poder\b/gi, 'para']
];

const LOCAL_FILLER_REGEX = /\b(?:just|really|basically|actually|simply|essentially|generally|literally|definitely|certainly|furthermore|additionally|moreover|however|b[aá]sicamente|realmente|simplemente|actualmente|literalmente|esencialmente|adem[aá]s)\b/gi;
const LOCAL_ARTICLE_REGEX = /\b(?:the|an|a)\b(?=\s+[A-Za-z])/gi;

function isSensitiveCompressPath(filePath) {
  if (!filePath) return false;
  const base = path.basename(filePath);
  if (SENSITIVE_BASENAME_REGEX.test(base)) return true;
  const parts = path.resolve(filePath).split(path.sep).map((p) => p.toLowerCase());
  return parts.some((p) => SENSITIVE_PATH_PARTS.has(p));
}

function compressProseSegment(text) {
  const tokens = [];
  let masked = String(text || '').replace(PROTECT_SPAN_REGEX, (m) => {
    const idx = tokens.length;
    tokens.push(m);
    return `\x00P${idx}\x00`;
  });

  for (const [re, repl] of LOCAL_PHRASE_REPLACEMENTS) {
    masked = masked.replace(re, repl);
  }
  masked = masked.replace(LOCAL_FILLER_REGEX, '');
  masked = masked.replace(LOCAL_ARTICLE_REGEX, '');

  masked = masked
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])\s*\1+/g, '$1')
    .replace(/^\s*[,;:]\s*/, '')
    .trim();

  for (let i = 0; i < tokens.length; i++) {
    masked = masked.replace(`\x00P${i}\x00`, tokens[i]);
  }
  return masked;
}

function compressMarkdownLocal(rawText) {
  const original = String(rawText || '');
  const fmMatch = original.match(/^(---\r?\n[\s\S]*?\r?\n---\r?\n)([\s\S]*)$/);
  const frontmatter = fmMatch ? fmMatch[1] : '';
  const body = fmMatch ? fmMatch[2] : original;

  const lines = body.split(/\r?\n/);
  const out = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (!inFence && fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[2][0];
      fenceLen = fenceMatch[2].length;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        inFence = false;
      }
      continue;
    }

    // Preserve empty lines, headings, horizontal rules, markdown table dividers, and indented code
    if (
      !line.trim()
      || /^\s*#{1,6}\s/.test(line)
      || /^\s*([-*_])\1{2,}\s*$/.test(line)
      || /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(line)
      || /^(?: {4}|\t)/.test(line)
    ) {
      out.push(line);
      continue;
    }

    // Preserve bullet / numbered / blockquote prefix
    const prefixMatch = line.match(/^(\s*(?:[-*+]|\d+\.|>)\s+(?:\[[ xX]\]\s+)?)(.*)$/);
    if (prefixMatch) {
      const compressedLine = compressProseSegment(prefixMatch[2]);
      out.push(compressedLine ? `${prefixMatch[1]}${compressedLine}` : line);
      continue;
    }

    // Preserve markdown table rows (compress cell prose lightly without breaking pipes)
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.split('|');
      const rebuilt = cells.map((cell, idx) => {
        if (idx === 0 || idx === cells.length - 1) return cell;
        const c = compressProseSegment(cell);
        return ` ${c || cell.trim()} `;
      }).join('|');
      out.push(rebuilt);
      continue;
    }

    const compressedLine = compressProseSegment(line);
    out.push(compressedLine || line);
  }

  const collapsed = out.join('\n').replace(/\n{3,}/g, '\n\n');
  const compressed = frontmatter + collapsed;
  const originalBytes = Buffer.byteLength(original, 'utf-8');
  const compressedBytes = Buffer.byteLength(compressed, 'utf-8');
  const savedPct = originalBytes > 0
    ? Math.max(0, Math.round(((originalBytes - compressedBytes) / originalBytes) * 100))
    : 0;

  return { compressed, originalBytes, compressedBytes, savedPct };
}

function compressSkillFrontmatter(rawText) {
  const original = String(rawText || '');
  const fmMatch = original.match(/^(---\r?\n)([\s\S]*?)(\r?\n---)([\s\S]*)$/);
  if (!fmMatch) {
    return { updated: original, beforeTokens: 0, afterTokens: 0, savedTokens: 0 };
  }

  const [, openDelim, fmBody, closeDelim, rest] = fmMatch;
  const beforeTokens = estimateTokensFromBytes(Buffer.byteLength(fmBody, 'utf-8'));

  const lines = fmBody.split(/\r?\n/);
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const descMatch = line.match(/^description\s*:\s*(.*)$/);
    if (!descMatch) {
      out.push(line);
      i++;
      continue;
    }

    const inlineVal = descMatch[1].trim();
    if (inlineVal === '>' || inlineVal === '|' || inlineVal === '>-' || inlineVal === '|-' || inlineVal === '') {
      const blockLines = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || !lines[i].trim())) {
        if (lines[i].trim()) blockLines.push(lines[i].trim());
        i++;
      }
      const joined = blockLines.join(' ');
      const compressed = compressProseSegment(joined);
      out.push('description: >');
      out.push(`  ${compressed || joined}`);
    } else {
      const stripped = inlineVal.replace(/^["']|["']$/g, '');
      const compressed = compressProseSegment(stripped);
      out.push(`description: >`);
      out.push(`  ${compressed || stripped}`);
      i++;
    }
  }

  const newFmBody = out.join('\n');
  const afterTokens = estimateTokensFromBytes(Buffer.byteLength(newFmBody, 'utf-8'));
  const updated = `${openDelim}${newFmBody}${closeDelim}${rest}`;
  return {
    updated,
    beforeTokens,
    afterTokens,
    savedTokens: Math.max(0, beforeTokens - afterTokens)
  };
}

function aggregateRecentSessions(brainDir, days = 7, maxSessions = 50) {
  const empty = {
    sessionsCount: 0,
    totalTurns: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    totalInputTokens: 0,
    outputTokens: 0,
    cacheHitRate: 0,
    heavySessions: 0
  };
  if (!brainDir || !fs.existsSync(brainDir)) return empty;

  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const candidates = [];

  try {
    for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const logsDir = path.join(brainDir, entry.name, '.system_generated', 'logs');
      const compactLog = path.join(logsDir, 'transcript.jsonl');
      const fullLog = path.join(logsDir, 'transcript_full.jsonl');
      const target = fs.existsSync(compactLog) ? compactLog : (fs.existsSync(fullLog) ? fullLog : null);
      if (!target) continue;
      try {
        const st = fs.statSync(target);
        if (st.size > 0 && st.mtimeMs >= cutoffMs) {
          candidates.push({ target, mtimeMs: st.mtimeMs });
        }
      } catch (_) { /* ignore */ }
    }
  } catch (_) {
    return empty;
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = candidates.slice(0, maxSessions);

  let sessionsCount = 0;
  let totalTurns = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let heavySessions = 0;

  for (const c of selected) {
    try {
      const parsed = parseSessionLog(fs.readFileSync(c.target, 'utf-8'));
      if (parsed.turns > 0 || parsed.outputTokens > 0 || parsed.totalInputTokens > 0) {
        sessionsCount++;
        totalTurns += parsed.turns;
        inputTokens += parsed.inputTokens;
        cacheReadTokens += parsed.cacheReadTokens;
        outputTokens += parsed.outputTokens;
        if (parsed.lastContextTokens >= 150000) heavySessions++;
      }
    } catch (_) { /* ignore */ }
  }

  const totalInputTokens = inputTokens + cacheReadTokens;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

  return {
    sessionsCount,
    totalTurns,
    inputTokens,
    cacheReadTokens,
    totalInputTokens,
    outputTokens,
    cacheHitRate,
    heavySessions
  };
}

function createHandoffConversation(handoffText, opts = {}) {
  return new Promise((resolve) => {
    const lsAddr = opts.lsAddress || process.env.ANTIGRAVITY_LS_ADDRESS;
    const csrf = opts.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN;
    const projectId = opts.projectId || process.env.ANTIGRAVITY_PROJECT_ID;
    if (!lsAddr || !csrf) {
      resolve(null);
      return;
    }

    const [host, portStr] = String(lsAddr).split(':');
    const port = Number(portStr);
    if (!host || !port) {
      resolve(null);
      return;
    }

    const bodyObj = {
      title: opts.title || 'Caveman Handoff',
      tags: ['caveman-handoff'],
      prompt: [{ text: handoffText }]
    };
    if (projectId) {
      bodyObj.projectId = projectId;
    }
    const body = JSON.stringify(bodyObj);

    const http = require('http');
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

module.exports = {
  CAVEMAN_START,
  CAVEMAN_END,
  CAVEMAN_SKILLS,
  INTENSITIES,
  INTENSITY_LABELS,
  SAVINGS_RATIOS,
  normalizeIntensity,
  buildCavemanBlock,
  upsertCavemanBlock,
  removeCavemanBlock,
  parseIntensity,
  isCompressibleFile,
  isSensitiveCompressPath,
  compressProseSegment,
  compressMarkdownLocal,
  compressSkillFrontmatter,
  parseSessionLog,
  analyzeSessionCacheDrops,
  readTailSessionMetrics,
  aggregateRecentSessions,
  buildFreshChatHandoff,
  createHandoffConversation,
  estimateSavings,
  checkReadFileQuota,
  evaluateWatchdog,
  auditAntigravityOverhead,
  DEFAULT_PLUGIN_CONFIG,
  loadPluginConfig,
  normalizeColdCacheAction,
  isSessionCacheCold,
  formatSessionBadge,
  getSessionHealthLevel,
  DIFF_EXCLUDE_PATHSPECS,
  capDiffOutput
};
