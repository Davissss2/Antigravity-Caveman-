'use strict';

const fs = require('fs');
const path = require('path');

const sessionParseCache = new Map();
const MAX_SESSION_CACHE_ENTRIES = 200;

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

function parseAndAnalyzeSessionLog(rawText) {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let lastContextTokens = 0;
  let lastCacheHitRate = null;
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
        totalInputTokens: 0,
        cacheHitRate: 0,
        lastContextTokens,
        lastCacheHitRate,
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
    const stepCtx = step.inputTokens + step.cacheReadTokens;
    if (step.inputTokens || step.outputTokens || step.cacheReadTokens) {
      inputTokens += step.inputTokens;
      outputTokens += step.outputTokens;
      cacheReadTokens += step.cacheReadTokens;
      if (stepCtx > 0) {
        lastContextTokens = stepCtx;
        lastCacheHitRate = step.cacheReadTokens / stepCtx;
      }
    }

    const entryModel = entry.model || (entry.message && entry.message.model) || 'unknown';
    if (entryModel !== 'unknown') {
      model = entryModel;
    }

    if (modelTurn) {
      const ts = entry.created_at ? Date.parse(entry.created_at) : (entry.timestamp ? Date.parse(entry.timestamp) : 0);
      if (prev && stepCtx > 0) {
        const hit = step.cacheReadTokens / stepCtx;
        if (hit < 0.70 && step.inputTokens >= 5000) {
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
          causes[key].uncachedTokens += step.inputTokens;
          dropCount++;
          totalDropUncachedTokens += step.inputTokens;
        }
      }
      if (stepCtx > 0) {
        prev = { ctx: stepCtx, ts, model: entryModel };
      }
      hadSysMsg = false;
      hadMedia = false;
    }
  }

  const totalInputTokens = inputTokens + cacheReadTokens;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

  return {
    stats: {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      totalInputTokens,
      cacheHitRate,
      lastContextTokens,
      lastCacheHitRate,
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
      const ctx = step.inputTokens + step.cacheReadTokens;
      if (ctx > 0) {
        const parsedTs = entry.created_at ? Date.parse(entry.created_at) : (entry.timestamp ? Date.parse(entry.timestamp) : NaN);
        return {
          fileSizeBytes,
          lastContextTokens: ctx,
          lastInputTokens: step.inputTokens,
          lastCacheReadTokens: step.cacheReadTokens,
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

function buildDailySeries(dailyMap, days) {
  const daily = [];
  if (!dailyMap || dailyMap.size === 0) return daily;
  const daySpan = Math.min(14, Math.max(1, Math.round(days)));
  const todayUtc = new Date();
  for (let offset = daySpan - 1; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(
      todayUtc.getUTCFullYear(),
      todayUtc.getUTCMonth(),
      todayUtc.getUTCDate() - offset
    ));
    const key = dt.toISOString().slice(0, 10);
    const b = dailyMap.get(key) || {
      date: key,
      sessions: 0,
      turns: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0
    };
    const dayTotalIn = b.inputTokens + b.cacheReadTokens;
    daily.push({
      ...b,
      totalInputTokens: dayTotalIn,
      cacheHitRate: dayTotalIn > 0 ? b.cacheReadTokens / dayTotalIn : 0
    });
  }
  return daily;
}

function recordDailyBucket(dailyMap, mtimeMs, parsed) {
  const dayKey = new Date(mtimeMs).toISOString().slice(0, 10);
  const bucket = dailyMap.get(dayKey) || {
    date: dayKey,
    sessions: 0,
    turns: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0
  };
  bucket.sessions += 1;
  bucket.turns += parsed.turns;
  bucket.inputTokens += parsed.inputTokens;
  bucket.cacheReadTokens += parsed.cacheReadTokens;
  bucket.outputTokens += parsed.outputTokens;
  dailyMap.set(dayKey, bucket);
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
    heavySessions: 0,
    daily: []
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
  let outputTokens = 0;
  let heavySessions = 0;
  const dailyMap = new Map();

  for (const c of selected) {
    try {
      const parsed = getCachedParsedSession(c.target, c.size, c.mtimeMs, () => fs.readFileSync(c.target, 'utf-8'));
      if (parsed.turns > 0 || parsed.outputTokens > 0 || parsed.totalInputTokens > 0) {
        sessionsCount++;
        totalTurns += parsed.turns;
        inputTokens += parsed.inputTokens;
        cacheReadTokens += parsed.cacheReadTokens;
        outputTokens += parsed.outputTokens;
        if (parsed.lastContextTokens >= 150000) heavySessions++;
        recordDailyBucket(dailyMap, c.mtimeMs, parsed);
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
    heavySessions,
    daily: buildDailySeries(dailyMap, days)
  };
}

async function aggregateRecentSessionsAsync(brainDir, days = 7, maxSessions = 50) {
  const empty = {
    sessionsCount: 0,
    totalTurns: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    totalInputTokens: 0,
    outputTokens: 0,
    cacheHitRate: 0,
    heavySessions: 0,
    daily: []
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
  let outputTokens = 0;
  let heavySessions = 0;
  const dailyMap = new Map();

  for (const c of selected) {
    try {
      const cached = sessionParseCache.get(c.target);
      let parsed;
      if (cached && cached.size === c.size && cached.mtimeMs === c.mtimeMs) {
        parsed = cached.parsed;
      } else {
        const raw = await fs.promises.readFile(c.target, 'utf-8');
        parsed = parseSessionLog(raw);
        if (sessionParseCache.size >= MAX_SESSION_CACHE_ENTRIES) {
          const oldestKey = sessionParseCache.keys().next().value;
          if (oldestKey) sessionParseCache.delete(oldestKey);
        }
        sessionParseCache.set(c.target, { size: c.size, mtimeMs: c.mtimeMs, parsed });
      }
      if (parsed.turns > 0 || parsed.outputTokens > 0 || parsed.totalInputTokens > 0) {
        sessionsCount++;
        totalTurns += parsed.turns;
        inputTokens += parsed.inputTokens;
        cacheReadTokens += parsed.cacheReadTokens;
        outputTokens += parsed.outputTokens;
        if (parsed.lastContextTokens >= 150000) heavySessions++;

        const dayKey = new Date(c.mtimeMs).toISOString().slice(0, 10);
        const bucket = dailyMap.get(dayKey) || {
          date: dayKey,
          sessions: 0,
          turns: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0
        };
        bucket.sessions += 1;
        bucket.turns += parsed.turns;
        bucket.inputTokens += parsed.inputTokens;
        bucket.cacheReadTokens += parsed.cacheReadTokens;
        bucket.outputTokens += parsed.outputTokens;
        dailyMap.set(dayKey, bucket);
      }
    } catch (_) { /* ignore */ }
  }

  const totalInputTokens = inputTokens + cacheReadTokens;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

  // Build ordered daily series covering up to `days` calendar days when data exists
  const daily = [];
  if (dailyMap.size > 0) {
    const daySpan = Math.min(14, Math.max(1, Math.round(days)));
    const todayUtc = new Date();
    for (let offset = daySpan - 1; offset >= 0; offset--) {
      const dt = new Date(Date.UTC(
        todayUtc.getUTCFullYear(),
        todayUtc.getUTCMonth(),
        todayUtc.getUTCDate() - offset
      ));
      const key = dt.toISOString().slice(0, 10);
      const b = dailyMap.get(key) || {
        date: key,
        sessions: 0,
        turns: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0
      };
      const dayTotalIn = b.inputTokens + b.cacheReadTokens;
      daily.push({
        ...b,
        totalInputTokens: dayTotalIn,
        cacheHitRate: dayTotalIn > 0 ? b.cacheReadTokens / dayTotalIn : 0
      });
    }
  }

  return {
    sessionsCount,
    totalTurns,
    inputTokens,
    cacheReadTokens,
    totalInputTokens,
    outputTokens,
    cacheHitRate,
    heavySessions,
    daily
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
  isSessionCacheCold,
  formatSessionBadge,
  getSessionHealthLevel,
  capDiffOutput,
  extractEntryUsage,
  isModelTurnEntry,
  parseAndAnalyzeSessionLog,
  parseSessionLog,
  analyzeSessionCacheDrops,
  readTailSessionMetrics,
  readTailText,
  buildFreshChatHandoff,
  aggregateRecentSessions,
  aggregateRecentSessionsAsync,
  parseLsEndpoint,
  createHandoffConversation
};
