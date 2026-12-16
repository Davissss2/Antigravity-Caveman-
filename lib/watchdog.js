'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeColdCacheAction, normalizeWatchdogVerbosity } = require('./config');
const { isSessionCacheCold } = require('./transcript');

function evaluateWatchdog(input, prevState, getFileSize, opts = {}) {
  const tier1Bytes  = opts.tier1Bytes || 700 * 1024;   // ~155k tokens w/ JSONL overhead
  const tier2Bytes  = opts.tier2Bytes || 1150 * 1024;  // ~255k tokens
  const tier1Tokens = opts.tier1Tokens || Math.round(((tier1Bytes / 1024) / 4.5) * 1000);
  const tier2Tokens = opts.tier2Tokens || Math.round(((tier2Bytes / 1024) / 4.5) * 1000);
  const turnWarn    = opts.turnWarn || 30;
  const verbosity   = normalizeWatchdogVerbosity(opts.verbosity);
  const minAlertGap = typeof opts.minAlertGap === 'number' ? opts.minAlertGap : 8;

  const transcriptPath   = input && input.transcriptPath;
  const invocationNum    = Number((input && input.invocationNum) || 0);
  const lastUserInput    = String((input && input.lastUserInput) || '').trim();
  const prevLastTier     = Number((prevState && prevState.lastTier) || 0);
  const prevCtxTokens    = Number((prevState && prevState.lastContextTokens) || 0);
  const prevAlertInv     = Number((prevState && prevState.lastAlertInvocation) || 0);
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
    lastAlertInvocation: compacted ? 0 : prevAlertInv,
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

  // Inline chat banners respect verbosity:
  // - 'off': zero inline banners (Status Bar & Dashboard still track live health silently)
  // - 'quiet' (default): at most 1 single-line banner at Tier 2 critical threshold (no Tier 1 or Cache Drop spam)
  // - 'verbose': Tier 1 + Tier 2 + Cache Drop alerts, rate-limited by minAlertGap invocations
  const inCooldown = prevAlertInv > 0 && invocationNum > 0 && (invocationNum - prevAlertInv) < minAlertGap;

  if (verbosity !== 'off') {
    const shouldEmitTier = tier > lastTier && (
      verbosity === 'verbose'
        ? !inCooldown
        : tier === 2 // quiet mode: single critical alert only
    );

    if (shouldEmitTier) {
      let sizeLabel;
      if (exactTokens !== null) {
        sizeLabel = `~${Math.round(exactTokens / 1000)}k ctx`;
      } else if (typeof sizeBytes === 'number') {
        const kb = Math.round(sizeBytes / 1024);
        sizeLabel = `~${Math.round(kb / 4.5)}k ctx`;
      } else {
        sizeLabel = `${invocationNum} steps`;
      }

      const modeHint = verbosity === 'verbose' && (opts.activeIntensity === 'full' || opts.activeIntensity === 'lite')
        ? ' Switch to `compact`/`ultra` to trim output.'
        : '';

      messages.push(tier === 2
        ? `> **Caveman:** ${sizeLabel} — run \`/compact\` or start a fresh chat when ready.${modeHint}`
        : `> **Caveman:** ${sizeLabel} — consider \`/compact\` before a new phase.${modeHint}`);
      nextState.lastAlertInvocation = invocationNum || prevAlertInv;
    }

    if (
      verbosity === 'verbose'
      && !inCooldown
      && messages.length === 0
      && !cacheDropWarned
      && invocationNum >= 3
      && exactTokens !== null
      && exactTokens >= 20000
      && typeof metrics.lastCacheHitRate === 'number'
      && metrics.lastCacheHitRate < 0.35
    ) {
      const pct = Math.round(metrics.lastCacheHitRate * 100);
      messages.push(`> **Caveman Cache:** hit dropped to ${pct}% (~${Math.round(exactTokens / 1000)}k ctx) — avoid model switches or direct image reads.`);
      nextState.cacheDropWarned = true;
      nextState.lastAlertInvocation = invocationNum || prevAlertInv;
    }
  }

  // Keep monotonic lastTier aligned in quiet mode so Tier 1 doesn't mask future Tier 2
  if (verbosity === 'quiet' && tier === 1 && prevLastTier === 0) {
    nextState.lastTier = 0;
  }

  if (
    verbosity !== 'off'
    && coldCacheAction !== 'off'
    && !coldCacheWarned
    && exactTokens !== null
    && metrics
    && isSessionCacheCold(metrics.lastTimestampMs, exactTokens, { nowMs: opts.nowMs })
  ) {
    const idleMin = Math.max(1, Math.round(((opts.nowMs || Date.now()) - metrics.lastTimestampMs) / 60000));
    messages.push(`> **Caveman Idle Cache:** idle ${idleMin}m at ~${Math.round(exactTokens / 1000)}k ctx — prefer \`/compact\` or a fresh chat.`);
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
