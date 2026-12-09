'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeColdCacheAction } = require('./config');
const { isSessionCacheCold } = require('./transcript');

function evaluateWatchdog(input, prevState, getFileSize, opts = {}) {
  const tier1Bytes  = opts.tier1Bytes || 500 * 1024;   // ~110k tokens w/ JSONL overhead
  const tier2Bytes  = opts.tier2Bytes || 1000 * 1024;  // ~220k tokens
  const tier1Tokens = opts.tier1Tokens || Math.round(((tier1Bytes / 1024) / 4.5) * 1000);
  const tier2Tokens = opts.tier2Tokens || Math.round(((tier2Bytes / 1024) / 4.5) * 1000);
  const turnWarn    = opts.turnWarn || 20;

  const transcriptPath   = input && input.transcriptPath;
  const invocationNum    = Number((input && input.invocationNum) || 0);
  const lastUserInput    = String((input && input.lastUserInput) || '').trim();
  const prevLastTier     = Number((prevState && prevState.lastTier) || 0);
  const prevCtxTokens    = Number((prevState && prevState.lastContextTokens) || 0);
  let lastTier           = prevLastTier;
  let cacheDropWarned    = Boolean(prevState && prevState.cacheDropWarned);
  let coldCacheWarned    = Boolean(prevState && prevState.coldCacheWarned);
  const coldBrakeLastTs  = Number((prevState && prevState.coldBrakeLastTs) || 0);
  const metrics          = opts.metrics || null;
  const coldCacheAction  = normalizeColdCacheAction(opts.coldCacheAction, opts.coldBrakeEnabled, opts.autoHandoffEnabled);
  const coldBrakeEnabled = coldCacheAction === 'ask' || coldCacheAction === 'auto-new-chat';
  const coldBrakeMinTok  = Number(opts.coldBrakeMinTokens) || 120000;

  const exactTokens = metrics && typeof metrics.lastContextTokens === 'number' && metrics.lastContextTokens > 0
    ? metrics.lastContextTokens
    : null;
  const sizeBytes = (metrics && typeof metrics.fileSizeBytes === 'number')
    ? metrics.fileSizeBytes
    : (transcriptPath && typeof getFileSize === 'function' ? getFileSize(transcriptPath) : null);

  // Reset monotonic warning flags after /compact or substantial context shrink
  const compacted = exactTokens !== null && (
    (prevLastTier > 0 && exactTokens < tier1Tokens * 0.7)
    || (prevCtxTokens >= tier1Tokens && exactTokens < prevCtxTokens * 0.6)
  );
  if (compacted) {
    lastTier = 0;
    cacheDropWarned = false;
    coldCacheWarned = false;
  }

  let tier = 0;
  if (exactTokens !== null) {
    if (exactTokens >= tier2Tokens) tier = 2;
    else if (exactTokens >= tier1Tokens || (!compacted && invocationNum >= turnWarn && prevLastTier === 0)) tier = 1;
  } else if (typeof sizeBytes === 'number' && sizeBytes >= tier2Bytes) {
    tier = 2;
  } else if ((typeof sizeBytes === 'number' && sizeBytes >= tier1Bytes) || invocationNum >= turnWarn) {
    tier = 1;
  }

  const nextState = {
    lastTier: Math.max(lastTier, tier),
    cacheDropWarned,
    coldCacheWarned,
    coldBrakeLastTs,
    lastContextTokens: exactTokens !== null ? exactTokens : prevCtxTokens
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
  } else if (
    coldCacheWarned
    && exactTokens !== null
    && metrics
    && !isSessionCacheCold(metrics.lastTimestampMs, exactTokens, { nowMs: opts.nowMs })
  ) {
    // Session warmed back up -> allow future idle alert if it cools down again later
    nextState.coldCacheWarned = false;
  }

  return {
    userMarkdown: messages.length ? messages.join('\n\n') : null,
    terminate: false,
    errorMessage: null,
    nextState
  };
}

function pruneStaleWatchdogStates(tmpDir, maxAgeMs = 7 * 24 * 60 * 60 * 1000, nowMs = Date.now()) {
  let removed = 0;
  if (!tmpDir) return removed;
  try {
    for (const entry of fs.readdirSync(tmpDir)) {
      if (!entry.startsWith('caveman-watchdog-') || !entry.endsWith('.json')) continue;
      const full = path.join(tmpDir, entry);
      try {
        const st = fs.statSync(full);
        if ((nowMs - st.mtimeMs) > maxAgeMs) {
          fs.unlinkSync(full);
          removed++;
        }
      } catch (_) {
        // Ignore race or locked file
      }
    }
  } catch (_) {
    // Ignore unreadable tmpDir
  }
  return removed;
}

module.exports = {
  evaluateWatchdog,
  pruneStaleWatchdogStates
};
