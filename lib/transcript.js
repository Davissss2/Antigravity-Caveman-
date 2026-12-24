'use strict';

const fs = require('fs');
const path = require('path');

const sessionParseCache = new Map();
const MAX_SESSION_CACHE_ENTRIES = 200;
const sessionAnalysisCache = new Map();
const MAX_ANALYSIS_CACHE_ENTRIES = 50;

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

function estimateTokensFromBytes(bytes) {
  return Math.round((bytes || 0) / 4);
}

function getColdCacheStatus(lastTimestampMs, contextTokens, opts = {}) {
  const minContextTokens = opts.minContextTokens || 80000;
  const idleThresholdMs = opts.idleThresholdMs || 4 * 60 * 1000;
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();
  if (typeof lastTimestampMs !== 'number' || lastTimestampMs <= 0) {
    return { cold: false, idleMinutes: 0 };
  }
  const idleMs = Math.max(0, nowMs - lastTimestampMs);
  const idleMinutes = Math.round(idleMs / 60000);
  const cold = typeof contextTokens === 'number'
    && contextTokens >= minContextTokens
    && idleMs >= idleThresholdMs;
  return { cold, idleMinutes: cold ? Math.max(1, idleMinutes) : idleMinutes };
}

function isSessionCacheCold(lastTimestampMs, contextTokens, opts = {}) {
  return getColdCacheStatus(lastTimestampMs, contextTokens, opts).cold;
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

function extractEntryUsage(entry) {
  if (!entry || typeof entry !== 'object') {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  }
  const usage = entry.usage || entry.usageMetadata || (entry.message && entry.message.usage) || null;
  let cacheReadTokens = Number(
    (usage && (usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? usage.cache_read_tokens ?? usage.cacheReadTokens ?? usage.cachedContentTokenCount))
    ?? entry.cache_read_tokens
    ?? entry.cacheReadTokens
    ?? entry.cache_read_input_tokens
    ?? entry.cacheReadInputTokens
    ?? entry.cachedContentTokenCount
    ?? 0
  ) || 0;
  let cacheWriteTokens = Number(
    (usage && (usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens ?? usage.cache_write_tokens ?? usage.cacheWriteTokens))
    ?? entry.cache_creation_input_tokens
    ?? entry.cacheCreationInputTokens
    ?? entry.cache_write_tokens
    ?? entry.cacheWriteTokens
    ?? 0
  ) || 0;
  let inputTokens = Number(
    (usage && (usage.input_tokens ?? usage.inputTokens))
    ?? entry.input_tokens
    ?? entry.inputTokens
    ?? 0
  ) || 0;
  if (!inputTokens && usage && typeof usage.promptTokenCount === 'number' && usage.promptTokenCount > 0) {
    inputTokens = Math.max(0, usage.promptTokenCount - cacheReadTokens);
  }
  const outputTokens = Number(
    (usage && (usage.output_tokens ?? usage.outputTokens ?? usage.candidatesTokenCount))
    ?? entry.output_tokens
    ?? entry.outputTokens
    ?? entry.candidatesTokenCount
    ?? 0
  ) || 0;
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
}

function isModelTurnEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.type === 'PLANNER_RESPONSE') return true;
  if (entry.type === 'assistant' || entry.role === 'assistant') return true;
  if (entry.source === 'MODEL' && !entry.type) return true;
  return false;
}

function parseAndAnalyzeSessionLog(rawText) {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let lastContextTokens = 0;
  let lastCacheHitRate = null;
  let lastTimestampMs = 0;
  let turns = 0;
  let model = 'unknown';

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
    return {
      stats: {
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        totalInputTokens: 0,
        cacheHitRate: 0,
        lastContextTokens,
        lastCacheHitRate,
        lastTimestampMs,
        turns,
        model
      },
      drops: { dropCount, totalDropUncachedTokens, causes }
    };
  }

  let prev = null;
  let hadSysMsg = false;
  let hadMedia = false;

  for (const line of String(rawText).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (_) {
      continue;
    }

    if (entry.type === 'SYSTEM_MESSAGE') hadSysMsg = true;
    if (Array.isArray(entry.media) && entry.media.length > 0) hadMedia = true;

    const modelTurn = isModelTurnEntry(entry);
    if (modelTurn) {
      turns++;
    }

    const step = extractEntryUsage(entry);
    const stepUncached = step.inputTokens + step.cacheWriteTokens;
    const stepCtx = stepUncached + step.cacheReadTokens;
    const entryTs = entry.created_at ? Date.parse(entry.created_at) : (entry.timestamp ? Date.parse(entry.timestamp) : 0);
    if (step.inputTokens || step.outputTokens || step.cacheReadTokens || step.cacheWriteTokens) {
      inputTokens += step.inputTokens;
      outputTokens += step.outputTokens;
      cacheReadTokens += step.cacheReadTokens;
      cacheWriteTokens += step.cacheWriteTokens;
      if (stepCtx > 0) {
        lastContextTokens = stepCtx;
        lastCacheHitRate = step.cacheReadTokens / stepCtx;
        if (Number.isFinite(entryTs) && entryTs > 0) {
          lastTimestampMs = entryTs;
        }
      }
    }

    const entryModel = entry.model || (entry.message && entry.message.model) || 'unknown';
    if (entryModel !== 'unknown') {
      model = entryModel;
    }

    if (modelTurn) {
      const ts = Number.isFinite(entryTs) ? entryTs : 0;
      if (prev && stepCtx > 0) {
        const hit = step.cacheReadTokens / stepCtx;
        if (hit < 0.70 && stepUncached >= 5000) {
          const gapSec = (ts && prev.ts) ? Math.max(0, Math.round((ts - prev.ts) / 1000)) : 0;
          let key = 'other';
          if (entryModel !== 'unknown' && prev.model !== 'unknown' && entryModel !== prev.model) {
            key = 'modelSwitch';
          } else if (stepCtx < prev.ctx * 0.75) {
            key = 'compaction';
          } else if (gapSec >= 180) {
            key = 'idleTtl';
          } else if (hadMedia) {
            key = 'mediaImage';
          } else if (hadSysMsg) {
            key = 'asyncSystem';
          }
          causes[key].count++;
          causes[key].uncachedTokens += stepUncached;
          dropCount++;
          totalDropUncachedTokens += stepUncached;
        }
      }
      if (stepCtx > 0) {
        prev = { ctx: stepCtx, ts, model: entryModel };
      }
      hadSysMsg = false;
      hadMedia = false;
    }
  }

  const totalInputTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

  return {
    stats: {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalInputTokens,
      cacheHitRate,
      lastContextTokens,
      lastCacheHitRate,
      lastTimestampMs,
      turns,
      model
    },
    drops: { dropCount, totalDropUncachedTokens, causes }
  };
}

function parseSessionLog(rawText) {
  return parseAndAnalyzeSessionLog(rawText).stats;
}

function analyzeSessionCacheDrops(rawText) {
  return parseAndAnalyzeSessionLog(rawText).drops;
}

function scanChunkForLastUsage(chunk, dropFirstLine, fileSizeBytes, fallbackMtimeMs) {
  const lines = chunk.split(/\r?\n/);
  const startIdx = dropFirstLine ? 1 : 0;
  for (let i = lines.length - 1; i >= startIdx; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      const step = extractEntryUsage(entry);
      const ctx = step.inputTokens + step.cacheReadTokens + step.cacheWriteTokens;
      if (ctx > 0) {
        const parsedTs = entry.created_at ? Date.parse(entry.created_at) : (entry.timestamp ? Date.parse(entry.timestamp) : NaN);
        return {
          fileSizeBytes,
          lastContextTokens: ctx,
          lastInputTokens: step.inputTokens,
          lastCacheReadTokens: step.cacheReadTokens,
          lastCacheWriteTokens: step.cacheWriteTokens,
          lastCacheHitRate: step.cacheReadTokens / ctx,
          lastTimestampMs: Number.isFinite(parsedTs) ? parsedTs : fallbackMtimeMs
        };
      }
    } catch (_) {
      // Ignore partial or non-JSON line
    }
  }
  return null;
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
    fd = fs.openSync(filePath, 'r');

    // Progressive tail expansion handles large tool outputs (>64KB) trailing the latest PLANNER_RESPONSE
    const baseWindow = Math.max(4096, Number(tailBytes) || 65536);
    const windows = [baseWindow, baseWindow * 4, baseWindow * 16];
    let triedSize = 0;

    for (const win of windows) {
      const readSize = Math.min(fileSizeBytes, win);
      if (readSize <= triedSize) break;
      triedSize = readSize;
      const startPos = fileSizeBytes - readSize;
      const buf = Buffer.alloc(readSize);
      fs.readSync(fd, buf, 0, readSize, startPos);
      const found = scanChunkForLastUsage(buf.toString('utf-8'), startPos > 0, fileSizeBytes, stat.mtimeMs);
      if (found) return found;
      if (startPos === 0) break;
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

async function readTailSessionMetricsAsync(filePath, tailBytes = 65536) {
  if (!filePath) return null;
  let fh = null;
  try {
    const stat = await fs.promises.stat(filePath);
    const fileSizeBytes = stat.size;
    if (fileSizeBytes <= 0) {
      return { fileSizeBytes: 0, lastContextTokens: 0, lastInputTokens: 0, lastCacheReadTokens: 0, lastCacheHitRate: null, lastTimestampMs: stat.mtimeMs };
    }
    fh = await fs.promises.open(filePath, 'r');

    const baseWindow = Math.max(4096, Number(tailBytes) || 65536);
    const windows = [baseWindow, baseWindow * 4, baseWindow * 16];
    let triedSize = 0;

    for (const win of windows) {
      const readSize = Math.min(fileSizeBytes, win);
      if (readSize <= triedSize) break;
      triedSize = readSize;
      const startPos = fileSizeBytes - readSize;
      const buf = Buffer.alloc(readSize);
      await fh.read(buf, 0, readSize, startPos);
      const found = scanChunkForLastUsage(buf.toString('utf-8'), startPos > 0, fileSizeBytes, stat.mtimeMs);
      if (found) return found;
      if (startPos === 0) break;
    }

    return { fileSizeBytes, lastContextTokens: 0, lastInputTokens: 0, lastCacheReadTokens: 0, lastCacheHitRate: null, lastTimestampMs: stat.mtimeMs };
  } catch (_) {
    return null;
  } finally {
    if (fh !== null) {
      try { await fh.close(); } catch (_) { /* ignore */ }
    }
  }
}

async function getCachedSessionAnalysisAsync(filePath) {
  if (!filePath) return null;
  const stat = await fs.promises.stat(filePath);
  const cached = sessionAnalysisCache.get(filePath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached;
  }
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const analyzed = parseAndAnalyzeSessionLog(raw);
  const entry = {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    stats: analyzed.stats,
    drops: analyzed.drops
  };
  if (sessionAnalysisCache.size >= MAX_ANALYSIS_CACHE_ENTRIES) {
    const oldestKey = sessionAnalysisCache.keys().next().value;
    if (oldestKey) sessionAnalysisCache.delete(oldestKey);
  }
  sessionAnalysisCache.set(filePath, entry);
  if (sessionParseCache.size >= MAX_SESSION_CACHE_ENTRIES) {
    const oldestKey = sessionParseCache.keys().next().value;
    if (oldestKey) sessionParseCache.delete(oldestKey);
  }
  sessionParseCache.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, parsed: analyzed.stats });
  return entry;
}

function readTailText(filePath, maxBytes = 512 * 1024) {
  if (!filePath) return '';
  let fd = null;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size <= 0) return '';
    const readSize = Math.min(stat.size, maxBytes);
    const startPos = stat.size - readSize;
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readSize, startPos);
    const text = buf.toString('utf-8');
    if (startPos > 0) {
      const firstNl = text.indexOf('\n');
      return firstNl !== -1 ? text.slice(firstNl + 1) : '';
    }
    return text;
  } catch (_) {
    return '';
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
  }
}

const EDIT_TOOL_NAME_REGEX = /(edit_file|write_file|apply_edits|replace_file_content|multi_replace_file_content|write_to_file|create_file|patch)/i;
const ERROR_SNIPPET_REGEX = /\b(AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|ENOENT|EACCES|UnhandledPromiseRejection|FAIL\b|FAILED\b|Exit code [1-9]\d*|Error:)/;

function collectTouchedPathsFromObj(obj, touchedSet) {
  if (!obj || typeof obj !== 'object') return;
  const directPath = obj.Path || obj.AbsolutePath || obj.TargetFile || obj.filePath || obj.path;
  if (typeof directPath === 'string' && directPath.trim()) {
    touchedSet.add(directPath.trim());
  }
  if (Array.isArray(obj.edits)) {
    for (const ed of obj.edits) {
      if (ed && typeof ed.path === 'string' && ed.path.trim()) {
        touchedSet.add(ed.path.trim());
      }
    }
  }
}

function extractToolContextFromEntry(entry, touchedSet, recentErrors) {
  if (!entry || typeof entry !== 'object') return;

  const calls = [];
  if (Array.isArray(entry.tool_calls)) calls.push(...entry.tool_calls);
  if (Array.isArray(entry.toolCalls)) calls.push(...entry.toolCalls);
  if (entry.toolCall && typeof entry.toolCall === 'object') calls.push(entry.toolCall);
  if ((entry.name || entry.tool_name || entry.toolName) && (entry.args || entry.arguments || entry.input || entry.tool_input || entry.toolInput)) {
    calls.push({
      name: entry.name || entry.tool_name || entry.toolName,
      args: entry.args || entry.arguments || entry.input || entry.tool_input || entry.toolInput
    });
  }
  if (entry.message && Array.isArray(entry.message.content)) {
    for (const part of entry.message.content) {
      if (part && (part.type === 'tool_use' || part.name)) {
        calls.push({ name: part.name, args: part.input || part.args });
      }
    }
  }

  for (const call of calls) {
    if (!call || typeof call !== 'object') continue;
    const fnName = String(call.name || (call.function && call.function.name) || '');
    if (!EDIT_TOOL_NAME_REGEX.test(fnName)) continue;
    let args = call.args || call.input || (call.function && call.function.arguments);
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch (_) { args = null; }
    }
    collectTouchedPathsFromObj(args, touchedSet);
  }

  const rawText = typeof entry.error === 'string'
    ? entry.error
    : (typeof entry.output === 'string'
      ? entry.output
      : (entry.type !== 'USER_INPUT' && !isModelTurnEntry(entry) && typeof entry.content === 'string' ? entry.content : ''));
  if (rawText && ERROR_SNIPPET_REGEX.test(rawText)) {
    const matchedLines = rawText
      .split(/\r?\n/)
      .filter((l) => ERROR_SNIPPET_REGEX.test(l))
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 2);
    if (matchedLines.length > 0) {
      const clean = matchedLines.join(' | ').slice(0, 220);
      if (clean && recentErrors[recentErrors.length - 1] !== clean) {
        recentErrors.push(clean);
      }
    }
  }
}

function buildFreshChatHandoff(rawTranscript, opts = {}) {
  const maxChars = opts.maxChars || 4000;
  const userGoals = [];
  const assistantNotes = [];
  const touchedFiles = new Set();
  const recentErrors = [];

  if (rawTranscript) {
    for (const line of String(rawTranscript).split(/\r?\n/)) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (_) {
        continue;
      }

      extractToolContextFromEntry(entry, touchedFiles, recentErrors);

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
  } else if (touchedFiles.size > 0) {
    const filesList = Array.from(touchedFiles).slice(-10);
    lines.push('', '## Files touched in session');
    for (const fp of filesList) {
      lines.push(`- ${fp}`);
    }
  }

  const lastErrors = recentErrors.slice(-2);
  if (lastErrors.length > 0) {
    lines.push('', '## Recent errors / test output');
    for (const errLine of lastErrors) {
      lines.push(`- ${errLine}`);
    }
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

function getCachedParsedSession(filePath, size, mtimeMs, readFn) {
  const cached = sessionParseCache.get(filePath);
  if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
    return cached.parsed;
  }
  const parsed = parseSessionLog(readFn());
  if (sessionParseCache.size >= MAX_SESSION_CACHE_ENTRIES) {
    const oldestKey = sessionParseCache.keys().next().value;
    if (oldestKey) sessionParseCache.delete(oldestKey);
  }
  sessionParseCache.set(filePath, { size, mtimeMs, parsed });
  return parsed;
}

function formatLocalDateKey(msOrDate) {
  const d = msOrDate instanceof Date ? msOrDate : new Date(msOrDate);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildDailySeries(dailyMap, days) {
  const daily = [];
  if (!dailyMap || dailyMap.size === 0) return daily;
  const daySpan = Math.min(30, Math.max(1, Math.round(days)));
  const now = new Date();
  for (let offset = daySpan - 1; offset >= 0; offset--) {
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = formatLocalDateKey(dt);
    const b = dailyMap.get(key) || {
      date: key,
      sessions: 0,
      turns: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0
    };
    const dayTotalIn = b.inputTokens + b.cacheReadTokens + (b.cacheWriteTokens || 0);
    daily.push({
      ...b,
      totalInputTokens: dayTotalIn,
      cacheHitRate: dayTotalIn > 0 ? b.cacheReadTokens / dayTotalIn : 0
    });
  }
  return daily;
}

function recordDailyBucket(dailyMap, mtimeMs, parsed) {
  const dayKey = formatLocalDateKey(mtimeMs);
  const bucket = dailyMap.get(dayKey) || {
    date: dayKey,
    sessions: 0,
    turns: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0
  };
  bucket.sessions += 1;
  bucket.turns += parsed.turns;
  bucket.inputTokens += parsed.inputTokens;
  bucket.cacheReadTokens += parsed.cacheReadTokens;
  bucket.cacheWriteTokens += parsed.cacheWriteTokens || 0;
  bucket.outputTokens += parsed.outputTokens;
  dailyMap.set(dayKey, bucket);
}

function recordModelBucket(modelMap, parsed) {
  const key = parsed.model || 'unknown';
  const bucket = modelMap.get(key) || {
    model: key,
    sessions: 0,
    turns: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0
  };
  bucket.sessions += 1;
  bucket.turns += parsed.turns;
  bucket.inputTokens += parsed.inputTokens;
  bucket.cacheReadTokens += parsed.cacheReadTokens;
  bucket.cacheWriteTokens += parsed.cacheWriteTokens || 0;
  bucket.outputTokens += parsed.outputTokens;
  modelMap.set(key, bucket);
}

function finalizeModelBreakdown(modelMap) {
  return Array.from(modelMap.values())
    .map((m) => {
      const totalInputTokens = m.inputTokens + m.cacheReadTokens + (m.cacheWriteTokens || 0);
      return {
        ...m,
        totalInputTokens,
        cacheHitRate: totalInputTokens > 0 ? m.cacheReadTokens / totalInputTokens : 0
      };
    })
    .sort((a, b) => (b.turns - a.turns) || (b.outputTokens - a.outputTokens) || a.model.localeCompare(b.model));
}

function aggregateRecentSessions(brainDir, days = 7, maxSessions = 50) {
  const empty = {
    sessionsCount: 0,
    totalTurns: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalInputTokens: 0,
    outputTokens: 0,
    cacheHitRate: 0,
    heavySessions: 0,
    daily: [],
    byModel: []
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
          candidates.push({ target, size: st.size, mtimeMs: st.mtimeMs });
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
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let heavySessions = 0;
  const dailyMap = new Map();
  const modelMap = new Map();

  for (const c of selected) {
    try {
      const parsed = getCachedParsedSession(c.target, c.size, c.mtimeMs, () => fs.readFileSync(c.target, 'utf-8'));
      if (parsed.turns > 0 || parsed.outputTokens > 0 || parsed.totalInputTokens > 0) {
        sessionsCount++;
        totalTurns += parsed.turns;
        inputTokens += parsed.inputTokens;
        cacheReadTokens += parsed.cacheReadTokens;
        cacheWriteTokens += parsed.cacheWriteTokens || 0;
        outputTokens += parsed.outputTokens;
        if (parsed.lastContextTokens >= 150000) heavySessions++;
        recordDailyBucket(dailyMap, c.mtimeMs, parsed);
        recordModelBucket(modelMap, parsed);
      }
    } catch (_) { /* ignore */ }
  }

  const totalInputTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

  return {
    sessionsCount,
    totalTurns,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalInputTokens,
    outputTokens,
    cacheHitRate,
    heavySessions,
    daily: buildDailySeries(dailyMap, days),
    byModel: finalizeModelBreakdown(modelMap)
  };
}

async function aggregateRecentSessionsAsync(brainDir, days = 7, maxSessions = 50) {
  const empty = {
    sessionsCount: 0,
    totalTurns: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalInputTokens: 0,
    outputTokens: 0,
    cacheHitRate: 0,
    heavySessions: 0,
    daily: [],
    byModel: []
  };
  if (!brainDir) return empty;

  let entries;
  try {
    entries = await fs.promises.readdir(brainDir, { withFileTypes: true });
  } catch (_) {
    return empty;
  }

  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const candidates = [];

  await Promise.all(entries.map(async (entry) => {
    if (!entry.isDirectory()) return;
    const logsDir = path.join(brainDir, entry.name, '.system_generated', 'logs');
    for (const name of ['transcript.jsonl', 'transcript_full.jsonl']) {
      const target = path.join(logsDir, name);
      try {
        const st = await fs.promises.stat(target);
        if (st.size > 0 && st.mtimeMs >= cutoffMs) {
          candidates.push({ target, size: st.size, mtimeMs: st.mtimeMs });
        }
        return;
      } catch (_) {
        // Try fallback filename
      }
    }
  }));

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = candidates.slice(0, maxSessions);

  let sessionsCount = 0;
  let totalTurns = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let heavySessions = 0;
  const dailyMap = new Map();
  const modelMap = new Map();

  // Bounded parallel reads (6 concurrent files) for fast multi-session aggregation without FD spikes
  const BATCH_SIZE = 6;
  for (let i = 0; i < selected.length; i += BATCH_SIZE) {
    const batch = selected.slice(i, i + BATCH_SIZE);
    const parsedBatch = await Promise.all(batch.map(async (c) => {
      try {
        const cached = sessionParseCache.get(c.target);
        if (cached && cached.size === c.size && cached.mtimeMs === c.mtimeMs) {
          return { c, parsed: cached.parsed };
        }
        const raw = await fs.promises.readFile(c.target, 'utf-8');
        const parsed = parseSessionLog(raw);
        if (sessionParseCache.size >= MAX_SESSION_CACHE_ENTRIES) {
          const oldestKey = sessionParseCache.keys().next().value;
          if (oldestKey) sessionParseCache.delete(oldestKey);
        }
        sessionParseCache.set(c.target, { size: c.size, mtimeMs: c.mtimeMs, parsed });
        return { c, parsed };
      } catch (_) {
        return null;
      }
    }));

    for (const item of parsedBatch) {
      if (!item || !item.parsed) continue;
      const { c, parsed } = item;
      if (parsed.turns > 0 || parsed.outputTokens > 0 || parsed.totalInputTokens > 0) {
        sessionsCount++;
        totalTurns += parsed.turns;
        inputTokens += parsed.inputTokens;
        cacheReadTokens += parsed.cacheReadTokens;
        cacheWriteTokens += parsed.cacheWriteTokens || 0;
        outputTokens += parsed.outputTokens;
        if (parsed.lastContextTokens >= 150000) heavySessions++;
        recordDailyBucket(dailyMap, c.mtimeMs, parsed);
        recordModelBucket(modelMap, parsed);
      }
    }
  }

  const totalInputTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

  return {
    sessionsCount,
    totalTurns,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalInputTokens,
    outputTokens,
    cacheHitRate,
    heavySessions,
    daily: buildDailySeries(dailyMap, days),
    byModel: finalizeModelBreakdown(modelMap)
  };
}

function parseLsEndpoint(lsAddr) {
  const raw = String(lsAddr || '').trim();
  if (!raw) return null;
  try {
    const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
    if (!u.hostname || !port) return null;
    return {
      protocol: u.protocol,
      hostname: u.hostname.replace(/^\[|\]$/g, ''),
      port
    };
  } catch (_) {
    return null;
  }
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

    const endpoint = parseLsEndpoint(lsAddr);
    if (!endpoint) {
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

    const transport = endpoint.protocol === 'https:' ? require('https') : require('http');
    const req = transport.request({
      hostname: endpoint.hostname,
      port: endpoint.port,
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
  DIFF_EXCLUDE_PATHSPECS,
  estimateTokensFromBytes,
  getColdCacheStatus,
  isSessionCacheCold,
  formatLocalDateKey,
  formatSessionBadge,
  getSessionHealthLevel,
  capDiffOutput,
  extractEntryUsage,
  isModelTurnEntry,
  parseAndAnalyzeSessionLog,
  parseSessionLog,
  analyzeSessionCacheDrops,
  getCachedParsedSession,
  getCachedSessionAnalysisAsync,
  readTailSessionMetrics,
  readTailSessionMetricsAsync,
  readTailText,
  buildFreshChatHandoff,
  aggregateRecentSessions,
  aggregateRecentSessionsAsync,
  parseLsEndpoint,
  createHandoffConversation
};
