'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CAVEMAN_START,
  CAVEMAN_END,
  CAVEMAN_SKILLS,
  getSkillsForPreset,
  INTENSITIES,
  INTENSITY_PROFILES,
  SAVINGS_RATIOS,
  buildCavemanBlock,
  buildModeSwitchDirective,
  evaluateModeSync,
  upsertCavemanBlock,
  removeCavemanBlock,
  parseIntensity,
  isCompressibleFile,
  isSensitiveCompressPath,
  compressProseSegment,
  compressMarkdownLocal,
  validateCompressedMarkdown,
  compressSkillFrontmatter,
  parseAndAnalyzeSessionLog,
  parseSessionLog,
  analyzeSessionCacheDrops,
  getCachedSessionAnalysisAsync,
  readTailSessionMetrics,
  readTailSessionMetricsAsync,
  readTailText,
  aggregateRecentSessions,
  aggregateRecentSessionsAsync,
  parseLsEndpoint,
  buildFreshChatHandoff,
  estimateSavings,
  resolvePricingProfile,
  estimateCostMetrics,
  estimateAggregateCostMetrics,
  formatUsd,
  formatCompactTokens,
  buildSavingsCardMarkdown,
  buildDashboardHtml,
  buildDailyChartSvg,
  isImageFilePath,
  readCavemanIgnorePatterns,
  matchSimplePattern,
  checkReadFileQuota,
  readQuotaGuardStats,
  recordQuotaGuardBlock,
  resetQuotaGuardStats,
  evaluateWatchdog,
  pruneStaleWatchdogStates,
  auditAntigravityOverhead,
  auditAntigravityOverheadAsync,
  DEFAULT_PLUGIN_CONFIG,
  normalizeSkillsPreset,
  loadPluginConfig,
  getColdCacheStatus,
  isSessionCacheCold,
  formatLocalDateKey,
  formatSessionBadge,
  getSessionHealthLevel,
  DIFF_EXCLUDE_PATHSPECS,
  capDiffOutput,
  buildWorkspaceSnapshot,
  CAVEMAN_TOOL_DEFS,
  isDestructiveCommand,
  runCavemanScan,
  runCavemanCheck
} = require('../lib/core');

test('buildCavemanBlock includes markers, valid intensity, and stays compact (<150 est tokens)', () => {
  for (const level of Object.keys(INTENSITIES)) {
    const block = buildCavemanBlock(level);
    assert.ok(block.startsWith(CAVEMAN_START));
    assert.ok(block.endsWith(CAVEMAN_END));
    assert.equal(parseIntensity(block), level);
    assert.ok(block.length / 4 < 170, `block for ${level} should stay compact`);
  }
  assert.equal(parseIntensity(buildCavemanBlock('invalid-level')), 'full');
});

test('upsertCavemanBlock preserves surrounding rules and replaces existing block', () => {
  const blockFull = buildCavemanBlock('full');
  const blockNano = buildCavemanBlock('nano');

  const initial = '# Custom User Rules\nAlways use strict mode.\n';
  const withCaveman = upsertCavemanBlock(initial, blockFull);
  assert.ok(withCaveman.includes('# Custom User Rules'));
  assert.equal(parseIntensity(withCaveman), 'full');

  const updated = upsertCavemanBlock(withCaveman + '\n# Footer Rule\n', blockNano);
  assert.ok(updated.includes('# Custom User Rules'));
  assert.ok(updated.includes('# Footer Rule'));
  assert.equal(parseIntensity(updated), 'nano');
  assert.equal(updated.split(CAVEMAN_START).length - 1, 1);
});

test('upsertCavemanBlock and removeCavemanBlock handle missing closing marker safely', () => {
  const broken = `# Top\n\n${CAVEMAN_START}\n# Orphaned block without end`;
  const repaired = upsertCavemanBlock(broken, buildCavemanBlock('ultra'));
  assert.ok(repaired.startsWith('# Top'));
  assert.ok(repaired.includes(CAVEMAN_END));
  assert.equal(parseIntensity(repaired), 'ultra');

  const cleaned = removeCavemanBlock(broken);
  assert.equal(cleaned, '# Top');
});

test('removeCavemanBlock strips block and keeps surrounding content intact', () => {
  const combined = `# Before\n\n${buildCavemanBlock('lite')}\n\n# After`;
  assert.equal(removeCavemanBlock(combined), '# Before\n\n# After');
  assert.equal(removeCavemanBlock(buildCavemanBlock('full')), '');
});

test('isCompressibleFile accepts natural language docs and rejects code/backups', () => {
  assert.equal(isCompressibleFile('CLAUDE.md'), true);
  assert.equal(isCompressibleFile('/repo/docs/notes.txt'), true);
  assert.equal(isCompressibleFile('/repo/README'), true);
  assert.equal(isCompressibleFile('CLAUDE.original.md'), false);
  assert.equal(isCompressibleFile('extension.js'), false);
  assert.equal(isCompressibleFile('config.json'), false);
});

test('parseSessionLog handles Antigravity top-level PLANNER_RESPONSE and Claude JSONL', () => {
  const agyRaw = [
    'not-valid-json',
    JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'hi' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-neon-high', input_tokens: 10000, cache_read_tokens: 90000, output_tokens: 500 }),
    JSON.stringify({ type: 'GENERIC', source: 'MODEL', content: 'tool result echo' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-neon-high', input_tokens: 5000, cache_read_tokens: 115000, output_tokens: 700 })
  ].join('\n');

  const agyStats = parseSessionLog(agyRaw);
  assert.equal(agyStats.turns, 2);
  assert.equal(agyStats.inputTokens, 15000);
  assert.equal(agyStats.cacheReadTokens, 205000);
  assert.equal(agyStats.totalInputTokens, 220000);
  assert.equal(agyStats.outputTokens, 1200);
  assert.equal(agyStats.lastContextTokens, 120000);
  assert.ok(agyStats.cacheHitRate > 0.93);
  assert.equal(agyStats.model, 'gemini-4-neon-high');

  const claudeRaw = [
    JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-4-5', usage: { input_tokens: 300, output_tokens: 200, cache_read_input_tokens: 1000 } } }),
    JSON.stringify({ role: 'assistant', model: 'gemini-2.5-pro', usage: { outputTokens: 150, cacheReadInputTokens: 500 } })
  ].join('\n');

  const stats = parseSessionLog(claudeRaw);
  assert.equal(stats.turns, 2);
  assert.equal(stats.outputTokens, 350);
  assert.equal(stats.cacheReadTokens, 1500);
  assert.equal(stats.model, 'gemini-2.5-pro');
});

test('compact intensity sits between full and ultra', () => {
  assert.ok(INTENSITIES.compact);
  assert.ok(SAVINGS_RATIOS.compact > SAVINGS_RATIOS.full);
  assert.ok(SAVINGS_RATIOS.compact < SAVINGS_RATIOS.ultra);
  const block = buildCavemanBlock('compact');
  assert.equal(parseIntensity(block), 'compact');
  assert.ok(block.includes('Subagents:'));
});

test('readTailSessionMetrics extracts latest context tokens and cache hit from JSONL tail', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-tail-'));
  try {
    const logPath = path.join(tmp, 'transcript.jsonl');
    const lines = [
      JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: 20000, cache_read_tokens: 0, output_tokens: 400 }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: 4000, cache_read_tokens: 46000, output_tokens: 300 }),
      JSON.stringify({ type: 'GENERIC', source: 'MODEL', content: 'done' })
    ];
    fs.writeFileSync(logPath, lines.join('\n') + '\n', 'utf-8');

    const tail = readTailSessionMetrics(logPath);
    assert.equal(tail.lastContextTokens, 50000);
    assert.equal(tail.lastInputTokens, 4000);
    assert.equal(tail.lastCacheReadTokens, 46000);
    assert.ok(Math.abs(tail.lastCacheHitRate - 0.92) < 0.001);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('estimateSavings computes expected ratio and handles zero tokens', () => {
  const nano = estimateSavings(100, 'nano');
  assert.equal(nano.ratio, 0.9);
  assert.equal(nano.estNormal, 1000);
  assert.equal(nano.estSaved, 900);

  const empty = estimateSavings(0, 'full');
  assert.equal(empty.estSaved, 0);
});

test('checkReadFileQuota blocks lockfiles, minified assets, and huge unranged files', () => {
  assert.equal(checkReadFileQuota({ Path: '/repo/package-lock.json' }).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/package-lock.json', StartLine: 1, EndLine: 50 }).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/dist/app.min.js' }).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/bun.lockb', StartLine: 1, EndLine: 10 }).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/huge.json' }, () => 500 * 1024).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/huge.json', StartLine: 1, EndLine: 100 }, () => 500 * 1024).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/src/index.js' }, () => 8 * 1024).decision, 'allow');
});

test('checkReadFileQuota blocks direct image reads only in heavy sessions to protect Prompt Cache', () => {
  const smallSession = checkReadFileQuota(
    { Path: '/repo/screenshot.png' },
    () => 40 * 1024,
    { transcriptSizeBytes: 120 * 1024, imageGuardSessionBytes: 500 * 1024 }
  );
  assert.equal(smallSession.decision, 'allow');

  const heavySession = checkReadFileQuota(
    { Path: '/repo/screenshot.png' },
    () => 40 * 1024,
    { transcriptSizeBytes: 600 * 1024, imageGuardSessionBytes: 500 * 1024 }
  );
  assert.equal(heavySession.decision, 'deny');
  assert.ok(heavySession.reason.includes('Prompt Cache'));

  // Exact context tokens trigger image guard even if fileSizeBytes not supplied
  const heavyByTokens = checkReadFileQuota(
    { Path: '/repo/ui.webp' },
    () => 30 * 1024,
    { contextTokens: 130000, imageGuardSessionBytes: 500 * 1024 }
  );
  assert.equal(heavyByTokens.decision, 'deny');

  // Data/log dump guard blocks >48KB unranged dumps, allows small json, normal <=80KB code, and ranged reads
  assert.equal(checkReadFileQuota({ Path: '/repo/dump.sql' }, () => 60 * 1024).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/dump.sql', StartLine: 1, EndLine: 100 }, () => 60 * 1024).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/package.json' }, () => 5 * 1024).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/app.js' }, () => 50 * 1024).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/app.js' }, () => 95 * 1024).decision, 'deny');
});

test('hooks/quota-guard.js outputs explicit decision:allow for permitted reads and deny for blocked files', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'quota-guard.js');

  const allowRes = cp.spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify({ toolCall: { args: { Path: path.join(__dirname, '..', 'package.json') } } }),
    encoding: 'utf-8'
  });
  assert.equal(allowRes.status, 0);
  assert.deepEqual(JSON.parse(allowRes.stdout), { decision: 'allow' });

  const tmpStats = path.join(os.tmpdir(), `caveman-guard-test-${Date.now()}.json`);
  try {
    const denyRes = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ toolCall: { args: { Path: '/repo/package-lock.json' } } }),
      env: { ...process.env, CAVEMAN_GUARD_STATS_PATH: tmpStats },
      encoding: 'utf-8'
    });
    assert.equal(denyRes.status, 0);
    const denyPayload = JSON.parse(denyRes.stdout);
    assert.equal(denyPayload.decision, 'deny');
    assert.ok(denyPayload.reason.includes('Lockfile'));
  } finally {
    fs.rmSync(tmpStats, { force: true });
  }
});

test('loadPluginConfig merges valid config.json and falls back cleanly on missing/invalid file', () => {
  const def = loadPluginConfig(null);
  assert.equal(def.maxUnrangedKB, DEFAULT_PLUGIN_CONFIG.maxUnrangedKB);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-cfg-'));
  try {
    const cfgPath = path.join(tmp, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ maxUnrangedKB: 200, watchdogEnabled: false }));
    const loaded = loadPluginConfig(cfgPath);
    assert.equal(loaded.maxUnrangedKB, 200);
    assert.equal(loaded.watchdogEnabled, false);
    assert.equal(loaded.quotaGuardEnabled, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('formatSessionBadge prefers exact context tokens + cache hit/cold and falls back to file size', () => {
  assert.equal(formatSessionBadge(10 * 1024), '');
  assert.equal(formatSessionBadge(450 * 1024), ' · ~100k');
  assert.equal(formatSessionBadge(10 * 1024, 48200), ' · ~48k');
  assert.equal(formatSessionBadge(10 * 1024, 48200, 0.942), ' · ~48k · 94%');
  assert.equal(formatSessionBadge(10 * 1024, 180000, 0.94, true), ' · ~180k · cold');
});

test('isSessionCacheCold and analyzeSessionCacheDrops detect idle TTL and model switches', () => {
  const now = Date.parse('2026-12-01T08:10:00Z');
  assert.equal(isSessionCacheCold(Date.parse('2026-12-01T08:08:00Z'), 150000, { nowMs: now }), false);
  assert.equal(isSessionCacheCold(Date.parse('2026-12-01T08:04:00Z'), 40000, { nowMs: now }), false);
  assert.equal(isSessionCacheCold(Date.parse('2026-12-01T08:04:00Z'), 150000, { nowMs: now }), true);

  const log = [
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-01T08:00:00Z', model: 'm1', input_tokens: 20000, cache_read_tokens: 0, output_tokens: 200 }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-01T08:00:15Z', model: 'm1', input_tokens: 2000, cache_read_tokens: 20000, output_tokens: 200 }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-01T08:06:00Z', model: 'm1', input_tokens: 25000, cache_read_tokens: 0, output_tokens: 200 }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-01T08:06:10Z', model: 'm2', input_tokens: 26000, cache_read_tokens: 0, output_tokens: 200 })
  ].join('\n');

  const drops = analyzeSessionCacheDrops(log);
  assert.equal(drops.dropCount, 2);
  assert.equal(drops.causes.idleTtl.count, 1);
  assert.equal(drops.causes.idleTtl.uncachedTokens, 25000);
  assert.equal(drops.causes.modelSwitch.count, 1);
  assert.equal(drops.causes.modelSwitch.uncachedTokens, 26000);

  const coldWatch = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 5 },
    { lastTier: 0 },
    () => 200 * 1024,
    {
      nowMs: now,
      coldCacheAction: 'warn-only',
      metrics: { fileSizeBytes: 200 * 1024, lastContextTokens: 100000, lastCacheHitRate: 0.90, lastTimestampMs: Date.parse('2026-12-01T08:04:00Z') }
    }
  );
  assert.ok(coldWatch.userMarkdown && coldWatch.userMarkdown.includes('Idle Cache'));
  assert.equal(coldWatch.terminate, false);
  assert.equal(coldWatch.nextState.coldCacheWarned, true);

  // Default (off) never interrupts or warns on cold idle
  const defaultOff = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 10, lastUserInput: 'fix login bug' },
    { lastTier: 1 },
    () => 300 * 1024,
    {
      nowMs: now,
      metrics: { fileSizeBytes: 300 * 1024, lastContextTokens: 180000, lastCacheHitRate: 0.92, lastTimestampMs: Date.parse('2026-12-01T08:03:00Z') }
    }
  );
  assert.equal(defaultOff.terminate, false);
  assert.equal(defaultOff.userMarkdown, null);

  // 1-shot Cold-Cache Brake fires on >=120k cold session, skips /compact, and allows resend
  const coldTs = Date.parse('2026-12-01T08:03:00Z');
  const brake1 = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 10, lastUserInput: 'fix login bug' },
    { lastTier: 1 },
    () => 300 * 1024,
    {
      nowMs: now,
      coldBrakeEnabled: true,
      coldBrakeMinTokens: 120000,
      metrics: { fileSizeBytes: 300 * 1024, lastContextTokens: 180000, lastCacheHitRate: 0.92, lastTimestampMs: coldTs }
    }
  );
  assert.equal(brake1.terminate, true);
  assert.ok(brake1.errorMessage && brake1.errorMessage.includes('Cold-Cache Brake'));
  assert.equal(brake1.nextState.coldBrakeLastTs, coldTs);

  // Immediate resend passes through (same lastTimestampMs)
  const brakeResend = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 11, lastUserInput: 'fix login bug' },
    brake1.nextState,
    () => 300 * 1024,
    {
      nowMs: now + 5000,
      coldBrakeEnabled: true,
      coldBrakeMinTokens: 120000,
      metrics: { fileSizeBytes: 300 * 1024, lastContextTokens: 180000, lastCacheHitRate: 0.92, lastTimestampMs: coldTs }
    }
  );
  assert.equal(brakeResend.terminate, false);

  // /compact is never blocked
  const compactPass = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 10, lastUserInput: '/compact' },
    { lastTier: 1 },
    () => 300 * 1024,
    {
      nowMs: now,
      coldCacheAction: 'ask',
      coldBrakeMinTokens: 120000,
      metrics: { fileSizeBytes: 300 * 1024, lastContextTokens: 180000, lastCacheHitRate: 0.92, lastTimestampMs: coldTs }
    }
  );
  assert.equal(compactPass.terminate, false);

  // warn-only never blocks, shows silent reminder
  const warnOnly = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 10, lastUserInput: 'continue' },
    { lastTier: 1 },
    () => 300 * 1024,
    {
      nowMs: now,
      coldCacheAction: 'warn-only',
      coldBrakeMinTokens: 120000,
      metrics: { fileSizeBytes: 300 * 1024, lastContextTokens: 180000, lastCacheHitRate: 0.92, lastTimestampMs: coldTs }
    }
  );
  assert.equal(warnOnly.terminate, false);
  assert.ok(warnOnly.userMarkdown && warnOnly.userMarkdown.includes('Idle Cache'));

  // off disables both brake and idle alert completely
  const offMode = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 10, lastUserInput: 'continue' },
    { lastTier: 1 },
    () => 300 * 1024,
    {
      nowMs: now,
      coldCacheAction: 'off',
      coldBrakeMinTokens: 120000,
      metrics: { fileSizeBytes: 300 * 1024, lastContextTokens: 180000, lastCacheHitRate: 0.92, lastTimestampMs: coldTs }
    }
  );
  assert.equal(offMode.terminate, false);
  assert.equal(offMode.userMarkdown, null);
});

test('buildFreshChatHandoff extracts concise goals, assistant state, git status, and pending task', () => {
  const transcript = [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nFix quota guard allow contract\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Updated hooks/quota-guard.js to return decision:allow.' }),
    JSON.stringify({ type: 'USER_INPUT', content: 'Add compact mode' })
  ].join('\n');

  const handoff = buildFreshChatHandoff(transcript, {
    workspaceName: 'Antigravity Caveman',
    gitBranch: 'master',
    gitStatus: ' M lib/core.js\n M extension.js',
    pendingPrompt: 'Run final release build'
  });
  assert.ok(handoff.text.includes('Antigravity Caveman'));
  assert.ok(handoff.text.includes('Fix quota guard allow contract'));
  assert.ok(handoff.text.includes('Updated hooks/quota-guard.js'));
  assert.ok(handoff.text.includes('M lib/core.js'));
  assert.ok(handoff.text.includes('Run final release build'));
  assert.ok(handoff.estTokens > 20 && handoff.estTokens < 500);
});

test('hooks/context-watchdog.js emits official PreInvocation terminate+errorMessage on cold heavy session', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'context-watchdog.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-wd-'));
  try {
    const logPath = path.join(tmp, 'transcript.jsonl');
    const oldTs = new Date(Date.now() - 8 * 60 * 1000).toISOString();
    fs.writeFileSync(
      logPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: oldTs, input_tokens: 10000, cache_read_tokens: 170000, output_tokens: 400 }) + '\n',
      'utf-8'
    );

    const convId = `test-cold-${Date.now()}`;
    const signalPath = path.join(tmp, 'cold-brake-signal.json');
    const res1 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, transcriptPath: logPath, invocationNum: 12, lastUserInput: 'continue feature' }),
      env: { ...process.env, CAVEMAN_COLD_CACHE_ACTION: 'ask', CAVEMAN_BRAKE_SIGNAL_PATH: signalPath },
      encoding: 'utf-8'
    });
    assert.equal(res1.status, 0);
    const out1 = JSON.parse(res1.stdout);
    assert.equal(out1.terminationBehavior, 'terminate');
    assert.ok(out1.injectSteps[0].errorMessage.userMessage.includes('Cold-Cache Brake'));
    assert.ok(fs.existsSync(signalPath), 'should write cold-brake-signal.json for IDE 3-button prompt');
    const sig = JSON.parse(fs.readFileSync(signalPath, 'utf-8'));
    assert.equal(sig.pendingPrompt, 'continue feature');
    assert.equal(sig.contextTokens, 180000);

    // Second send passes through without terminating
    const res2 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, transcriptPath: logPath, invocationNum: 13, lastUserInput: 'continue feature' }),
      env: { ...process.env, CAVEMAN_COLD_CACHE_ACTION: 'ask', CAVEMAN_BRAKE_SIGNAL_PATH: signalPath },
      encoding: 'utf-8'
    });
    assert.equal(res2.status, 0);
    const out2 = JSON.parse(res2.stdout);
    assert.notEqual(out2.terminationBehavior, 'terminate');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('getSessionHealthLevel flags warning on high context and critical on tier2 or low cache hit', () => {
  assert.equal(getSessionHealthLevel(40000, 0.92), 'normal');
  assert.equal(getSessionHealthLevel(130000, 0.92), 'warning');
  assert.equal(getSessionHealthLevel(240000, 0.92), 'critical');
  assert.equal(getSessionHealthLevel(45000, 0.30), 'critical');
});

test('capDiffOutput keeps short diffs intact and caps huge diffs with stat header', () => {
  assert.ok(DIFF_EXCLUDE_PATHSPECS.some((p) => p.includes('package-lock.json')));
  const small = capDiffOutput('diff --git a/a.js b/a.js', 'a.js | 2 +-', 1000);
  assert.equal(small.truncated, false);
  assert.equal(small.text, 'diff --git a/a.js b/a.js');

  const big = capDiffOutput('x'.repeat(30000), 'src/app.js | 500 +++', 4000);
  assert.equal(big.truncated, true);
  assert.ok(big.text.startsWith('src/app.js | 500 +++'));
  assert.ok(big.text.includes('truncated'));
  assert.ok(big.text.length <= 4200);
});

test('evaluateWatchdog quiet default suppresses Tier 1/Cache Drop spam and verbose mode supports tiers + cooldown', () => {
  // Default 'quiet' mode: stays completely silent at Tier 1 (~175k) and on Cache Drop (<35%)
  const quietTier1 = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 12 },
    { lastTier: 0 },
    () => 750 * 1024,
    { metrics: { fileSizeBytes: 750 * 1024, lastContextTokens: 175000, lastCacheHitRate: 0.12 } }
  );
  assert.equal(quietTier1.userMarkdown, null);
  assert.equal(quietTier1.nextState.lastTier, 0);

  // Default 'quiet' mode fires a single concise 1-line banner only at critical Tier 2 (~260k)
  const quietTier2 = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 15 },
    quietTier1.nextState,
    () => 1200 * 1024,
    { metrics: { fileSizeBytes: 1200 * 1024, lastContextTokens: 265000, lastCacheHitRate: 0.90 } }
  );
  assert.ok(quietTier2.userMarkdown && quietTier2.userMarkdown.includes('/compact'));
  assert.equal(quietTier2.userMarkdown.includes('\n'), false);
  assert.equal(quietTier2.nextState.lastTier, 2);

  // 'off' mode never emits inline chat banners even at >300k
  const offMode = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 20 },
    { lastTier: 0 },
    () => 1500 * 1024,
    { verbosity: 'off', metrics: { fileSizeBytes: 1500 * 1024, lastContextTokens: 320000, lastCacheHitRate: 0.10 } }
  );
  assert.equal(offMode.userMarkdown, null);

  // 'verbose' mode emits Tier 1, Tier 2, and Cache Drop alerts with cooldown protection
  const low = evaluateWatchdog({ transcriptPath: 't.jsonl', invocationNum: 5 }, { lastTier: 0 }, () => 100 * 1024, { verbosity: 'verbose' });
  assert.equal(low.userMarkdown, null);
  assert.equal(low.nextState.lastTier, 0);

  const tier1 = evaluateWatchdog({ transcriptPath: 't.jsonl', invocationNum: 12 }, { lastTier: 0 }, () => 800 * 1024, { verbosity: 'verbose' });
  assert.ok(tier1.userMarkdown && tier1.userMarkdown.includes('/compact'));
  assert.equal(tier1.nextState.lastTier, 1);

  // Cooldown blocks back-to-back banner 2 invocations later
  const cooled = evaluateWatchdog({ transcriptPath: 't.jsonl', invocationNum: 14 }, tier1.nextState, () => 1300 * 1024, { verbosity: 'verbose' });
  assert.equal(cooled.userMarkdown, null);

  // After cooldown passes, Tier 2 fires once
  const tier2 = evaluateWatchdog({ transcriptPath: 't.jsonl', invocationNum: 22 }, tier1.nextState, () => 1300 * 1024, { verbosity: 'verbose' });
  assert.ok(tier2.userMarkdown && tier2.userMarkdown.includes('/compact'));
  assert.equal(tier2.nextState.lastTier, 2);

  // Cache drop warning fires once in verbose mode when hit rate < 35% on >=20k context after turn 3
  const cacheDrop = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 4 },
    { lastTier: 0, cacheDropWarned: false },
    () => 80 * 1024,
    { verbosity: 'verbose', metrics: { fileSizeBytes: 80 * 1024, lastContextTokens: 45000, lastCacheHitRate: 0.15 } }
  );
  assert.ok(cacheDrop.userMarkdown && cacheDrop.userMarkdown.includes('Caveman Cache'));
  assert.equal(cacheDrop.nextState.cacheDropWarned, true);

  const cacheDropRepeat = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 15 },
    cacheDrop.nextState,
    () => 90 * 1024,
    { verbosity: 'verbose', metrics: { fileSizeBytes: 90 * 1024, lastContextTokens: 48000, lastCacheHitRate: 0.10 } }
  );
  assert.equal(cacheDropRepeat.userMarkdown, null);

  // Suggests compact/ultra when running full in verbose mode
  const withModeHint = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 12 },
    { lastTier: 0 },
    () => 800 * 1024,
    { verbosity: 'verbose', activeIntensity: 'full' }
  );
  assert.ok(withModeHint.userMarkdown && withModeHint.userMarkdown.includes('`compact`'));
});

test('compressMarkdownLocal compresses prose offline while preserving frontmatter, code blocks, and links', () => {
  const src = [
    '---',
    'name: sample',
    'description: Keep frontmatter verbatim.',
    '---',
    '',
    '# Title',
    '',
    'In order to really utilize the `myFunc` helper, you should basically read [docs](https://example.com/a/the/doc).',
    '',
    '```js',
    'const a = "the really basically untouched code";',
    '```',
    '',
    '- Make sure to check `./the/path/file.md` con el fin de evitar errores.'
  ].join('\n');

  const res = compressMarkdownLocal(src);
  assert.ok(res.compressed.includes('description: Keep frontmatter verbatim.'));
  assert.ok(res.compressed.includes('const a = "the really basically untouched code";'));
  assert.ok(res.compressed.includes('[docs](https://example.com/a/the/doc)'));
  assert.ok(res.compressed.includes('`myFunc`'));
  assert.ok(res.compressed.includes('`./the/path/file.md`'));
  assert.ok(res.compressedBytes < res.originalBytes);
  assert.ok(res.savedPct > 0);

  assert.equal(isSensitiveCompressPath('/repo/.env.local'), true);
  assert.equal(isSensitiveCompressPath('/home/u/.ssh/id_rsa'), true);
  assert.equal(isSensitiveCompressPath('/repo/README.md'), false);
});

test('compressSkillFrontmatter trims YAML description only and preserves skill body', () => {
  const skill = [
    '---',
    'name: verbose-skill',
    'description: >',
    '  In order to basically really help you should always utilize the tool',
    '  in addition to checking `config.json` con el objetivo de ahorrar tokens.',
    '---',
    '',
    '# Body stays untouched',
    'The body should stay verbatim.'
  ].join('\n');

  const res = compressSkillFrontmatter(skill);
  assert.ok(res.savedTokens > 0);
  assert.ok(res.updated.includes('name: verbose-skill'));
  assert.ok(res.updated.includes('`config.json`'));
  assert.ok(res.updated.includes('The body should stay verbatim.'));
});

test('aggregateRecentSessions sums multi-session telemetry over recent brain logs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-agg-'));
  try {
    for (const [id, inTok, cacheTok, outTok] of [['s1', 10000, 90000, 1000], ['s2', 20000, 180000, 2000]]) {
      const logsDir = path.join(tmp, id, '.system_generated', 'logs');
      fs.mkdirSync(logsDir, { recursive: true });
      fs.writeFileSync(
        path.join(logsDir, 'transcript.jsonl'),
        JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: inTok, cache_read_tokens: cacheTok, output_tokens: outTok }) + '\n'
      );
    }
    const agg = aggregateRecentSessions(tmp, 7, 10);
    assert.equal(agg.sessionsCount, 2);
    assert.equal(agg.totalTurns, 2);
    assert.equal(agg.outputTokens, 3000);
    assert.equal(agg.heavySessions, 1);
    assert.ok(Math.abs(agg.cacheHitRate - 0.9) < 0.001);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('auditAntigravityOverhead detects heavy rules, duplicate skills, and slow Python hooks', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-audit-'));
  try {
    fs.mkdirSync(path.join(tmp, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'rules', 'bloated.md'), 'x'.repeat(12000));

    fs.mkdirSync(path.join(tmp, 'skills', 'dup-skill'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'skills', 'dup-skill', 'SKILL.md'), '---\nname: dup-skill\ndescription: ' + 'word '.repeat(120) + '\n---\n# Skill');

    const pluginDir = path.join(tmp, 'plugins', 'slow-plugin');
    fs.mkdirSync(path.join(pluginDir, 'skills', 'dup-skill'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'skills', 'dup-skill', 'SKILL.md'), '---\nname: dup-skill\ndescription: short\n---\n# Skill');
    fs.writeFileSync(path.join(pluginDir, 'hooks.json'), JSON.stringify({
      slow: {
        PreInvocation: [{ type: 'command', command: 'py -3 hook.py' }]
      }
    }));

    const mcpPath = path.join(tmp, 'mcp_config.json');
    fs.writeFileSync(mcpPath, JSON.stringify({
      mcpServers: { a: {}, b: {}, c: {}, d: {}, e: {}, f: {} }
    }));

    const report = auditAntigravityOverhead({ configDir: tmp, mcpConfigPaths: [mcpPath] });
    assert.ok(report.totalRuleTokens >= 3000);
    assert.ok(report.totalSkillTokens > 120);
    assert.equal(report.mcpServers.length, 6);
    assert.equal(report.duplicateSkills.length, 1);
    assert.equal(report.duplicateSkills[0].name, 'dup-skill');
    assert.equal(report.slowHooks.length, 1);
    assert.ok(report.warnings.length >= 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildCavemanBlock generates distinct, contradiction-free per-mode instructions and examples', () => {
  const lite = buildCavemanBlock('lite');
  const full = buildCavemanBlock('full');
  const compact = buildCavemanBlock('compact');
  const ultra = buildCavemanBlock('ultra');
  const nano = buildCavemanBlock('nano');
  const wenyanFull = buildCavemanBlock('wenyan-full');

  // Every mode has a concrete inline example and profile
  for (const level of Object.keys(INTENSITIES)) {
    const block = buildCavemanBlock(level);
    assert.ok(INTENSITY_PROFILES[level], `missing profile for ${level}`);
    assert.ok(block.includes('- Example: '), `missing Example for ${level}`);
    assert.ok(block.includes('Style precedence:'), `missing Style precedence for ${level}`);
  }

  // No internal contradictions across modes
  assert.ok(!lite.includes('[thing] [action]'), 'lite must not force caveman fragments');
  assert.ok(full.includes('[thing] [action]'), 'full keeps classic caveman fragment format');
  assert.ok(!compact.includes('[thing] [action]'), 'compact uses 1-line bullets instead of generic full format');
  assert.ok(!ultra.includes('[thing] [action]'), 'ultra must not force verb-action sentence template');
  assert.ok(!nano.includes('[thing] [action]'), 'nano must not force prose template');
  assert.ok(!nano.includes("Preserve user's language"), 'nano must not contradict symbolic-only rule');
  assert.ok(wenyanFull.includes('OVERRIDE user language'), 'wenyan-full must override user language');
  assert.ok(!wenyanFull.includes("Preserve user's language"), 'wenyan-full must not preserve non-Chinese prose');
});

test('evaluateModeSync emits one-shot directive only when intensity changes or toggles mid-session', () => {
  // Turn 1 fresh session: record intensity silently (0 tokens)
  const t1 = evaluateModeSync({ lastTier: 0 }, 'compact', { invocationNum: 1, agentsMtimeMs: 1000, sessionStartMs: 1000 });
  assert.equal(t1.changed, false);
  assert.equal(t1.systemMessage, null);
  assert.equal(t1.nextIntensity, 'compact');

  // Turn 2 unchanged: still silent (0 tokens)
  const t2 = evaluateModeSync({ lastTier: 0, lastIntensity: 'compact' }, 'compact', { invocationNum: 2 });
  assert.equal(t2.changed, false);
  assert.equal(t2.systemMessage, null);

  // Turn 3 switched compact -> wenyan-full: emits override directive
  const t3 = evaluateModeSync({ lastTier: 0, lastIntensity: 'compact' }, 'wenyan-full', { invocationNum: 3 });
  assert.equal(t3.changed, true);
  assert.ok(t3.systemMessage.includes('wenyan-full'));
  assert.ok(t3.systemMessage.includes('OVERRIDE'));
  assert.ok(t3.userMarkdown.includes('compact'));
  assert.ok(t3.userMarkdown.includes('wenyan-full'));
  assert.equal(t3.nextIntensity, 'wenyan-full');

  // Turn 4 deactivated mid-session (wenyan-full -> off): restores normal prose
  const t4 = evaluateModeSync({ lastTier: 0, lastIntensity: 'wenyan-full' }, null, { invocationNum: 4 });
  assert.equal(t4.changed, true);
  assert.ok(t4.systemMessage.includes('DEACTIVATED'));
  assert.ok(t4.userMarkdown.includes('deactivated'));
  assert.equal(t4.nextIntensity, 'off');

  // Turn 5 re-activated mid-session (off -> nano)
  const t5 = evaluateModeSync({ lastTier: 0, lastIntensity: 'off' }, 'nano', { invocationNum: 5 });
  assert.equal(t5.changed, true);
  assert.ok(t5.systemMessage.includes('nano'));
  assert.ok(t5.userMarkdown.includes('activated'));
  assert.equal(t5.nextIntensity, 'nano');

  // Existing session after upgrade (no lastIntensity yet) where AGENTS.md was edited after session start
  const upgraded = evaluateModeSync({ lastTier: 0 }, 'ultra', {
    invocationNum: 4,
    agentsMtimeMs: 20000,
    sessionStartMs: 10000
  });
  assert.equal(upgraded.changed, true);
  assert.ok(upgraded.systemMessage.includes('ultra'));
  assert.equal(upgraded.nextIntensity, 'ultra');
});

test('context-watchdog hook live-syncs mid-session intensity changes and stays silent when unchanged', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'context-watchdog.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-modesync-'));
  const agentsPath = path.join(tmp, 'AGENTS.md');
  const convId = `modesync-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  function runHook(invocationNum) {
    const res = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, invocationNum }),
      encoding: 'utf-8',
      env: { ...process.env, CAVEMAN_AGENTS_PATH: agentsPath, CAVEMAN_COLD_BRAKE: '0' }
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  }

  try {
    fs.writeFileSync(agentsPath, buildCavemanBlock('compact'), 'utf-8');
    // Turn 1: baseline recorded, 0 injected steps
    assert.deepEqual(runHook(1), {});

    // Turn 2: unchanged mode -> still 0 injected steps
    assert.deepEqual(runHook(2), {});

    // User switches to nano mid-chat
    fs.writeFileSync(agentsPath, buildCavemanBlock('nano'), 'utf-8');
    const switched = runHook(3);
    assert.ok(Array.isArray(switched.injectSteps) && switched.injectSteps.length === 1);
    assert.ok(switched.injectSteps[0].systemMessage.systemMessage.includes('`nano`'));
    assert.ok(switched.injectSteps[0].systemMessage.metadata.user_markdown.includes('compact'));

    // Turn 4: still nano -> 0 injected steps
    assert.deepEqual(runHook(4), {});

    // User deactivates Caveman mid-chat
    fs.rmSync(agentsPath, { force: true });
    const deactivated = runHook(5);
    assert.ok(Array.isArray(deactivated.injectSteps) && deactivated.injectSteps.length === 1);
    assert.ok(deactivated.injectSteps[0].systemMessage.systemMessage.includes('DEACTIVATED'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compressProseSegment and compressMarkdownLocal preserve $ patterns, Spanish "a", CRLF, and validate structure', () => {
  // $-pattern corruption regression ($&, $1, $$ inside protected spans)
  const dollarLine = 'In order to use `$&` and `$1` with `$$var` at https://example.com/?q=$1&x=$& simply run it.';
  const dollarOut = compressProseSegment(dollarLine);
  assert.ok(dollarOut.includes('`$&`'), 'must preserve $& verbatim');
  assert.ok(dollarOut.includes('`$1`'), 'must preserve $1 verbatim');
  assert.ok(dollarOut.includes('`$$var`'), 'must preserve $$var verbatim');
  assert.ok(dollarOut.includes('https://example.com/?q=$1&x=$&'), 'must preserve URL with $ patterns');

  // Spanish preposition "a" must not be stripped
  const es = 'Con el fin de ir a produccion y conectar a Redis sin embargo hay que revisar la tabla.';
  const esOut = compressProseSegment(es);
  assert.ok(esOut.includes('ir a produccion'), `Spanish "a" lost: ${esOut}`);
  assert.ok(esOut.includes('conectar a Redis'), `Spanish "a" before Redis lost: ${esOut}`);
  assert.ok(esOut.includes('pero'), 'Spanish phrase replacement should still run');

  // English articles still stripped on English text
  const en = 'In order to use a helper for the service, read an example.';
  const enOut = compressProseSegment(en);
  assert.equal(enOut, 'to use helper for service, read example.');

  // CRLF preservation (no false dirty diff on Windows files)
  const crlfDoc = '# Title\r\n\r\n```js\r\nconst x = 1;\r\n```\r\n';
  const crlfRes = compressMarkdownLocal(crlfDoc);
  assert.equal(crlfRes.compressed, crlfDoc);
  assert.equal(crlfRes.valid, true);

  // Structural validator detects broken heading/URL
  assert.equal(validateCompressedMarkdown('# A\nhttps://a.test', '# A\nhttps://a.test').isValid, true);
  assert.equal(validateCompressedMarkdown('# A\nhttps://a.test', '# B\nhttps://a.test').isValid, false);
  assert.equal(validateCompressedMarkdown('# A\nhttps://a.test', '# A\n').isValid, false);
});

test('isSensitiveCompressPath blocks token/key/password filename patterns matching Python guard', () => {
  assert.equal(isSensitiveCompressPath('/repo/prod_api_keys.md'), true);
  assert.equal(isSensitiveCompressPath('/repo/aws-tokens.txt'), true);
  assert.equal(isSensitiveCompressPath('/repo/db_password_notes.md'), true);
  assert.equal(isSensitiveCompressPath('/repo/private-key-backup.md'), true);
  assert.equal(isSensitiveCompressPath('/repo/architecture.md'), false);
});

test('readTailSessionMetrics expands tail window past >64KB tool output and readTailText slices cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-tail-expand-'));
  try {
    const logPath = path.join(tmp, 'transcript.jsonl');
    const planner = JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-01T10:00:00Z',
      input_tokens: 8000,
      cache_read_tokens: 92000,
      output_tokens: 350
    });
    const bigToolDump = JSON.stringify({ type: 'GENERIC', content: 'x'.repeat(90000) });
    fs.writeFileSync(logPath, `${planner}\n${bigToolDump}\n`, 'utf-8');

    const tail = readTailSessionMetrics(logPath, 65536);
    assert.equal(tail.lastContextTokens, 100000);
    assert.ok(Math.abs(tail.lastCacheHitRate - 0.92) < 0.001);

    const sliced = readTailText(logPath, 100000);
    assert.ok(sliced.includes('GENERIC'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseAndAnalyzeSessionLog matches single-pass stats and drops, and parseLsEndpoint handles http/https/IPv6', () => {
  const log = [
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-01T08:00:00Z', model: 'm1', input_tokens: 20000, cache_read_tokens: 0, output_tokens: 100 }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-01T08:06:00Z', model: 'm2', input_tokens: 25000, cache_read_tokens: 0, output_tokens: 200 })
  ].join('\n');

  const combined = parseAndAnalyzeSessionLog(log);
  assert.deepEqual(combined.stats, parseSessionLog(log));
  assert.deepEqual(combined.drops, analyzeSessionCacheDrops(log));

  assert.deepEqual(parseLsEndpoint('127.0.0.1:4321'), { protocol: 'http:', hostname: '127.0.0.1', port: 4321 });
  assert.deepEqual(parseLsEndpoint('https://localhost:8443'), { protocol: 'https:', hostname: 'localhost', port: 8443 });
  assert.deepEqual(parseLsEndpoint('[::1]:9000'), { protocol: 'http:', hostname: '::1', port: 9000 });
  assert.equal(parseLsEndpoint(''), null);
});

test('evaluateWatchdog resets warnings after compaction and pruneStaleWatchdogStates removes old files', () => {
  const tier2 = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 25 },
    { lastTier: 0 },
    () => 1200 * 1024,
    { metrics: { fileSizeBytes: 1200 * 1024, lastContextTokens: 265000, lastCacheHitRate: 0.9 } }
  );
  assert.equal(tier2.nextState.lastTier, 2);

  // After /compact drops context to 30k, monotonic flags reset
  const afterCompact = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 26 },
    tier2.nextState,
    () => 1250 * 1024,
    { metrics: { fileSizeBytes: 1250 * 1024, lastContextTokens: 30000, lastCacheHitRate: 0.9 } }
  );
  assert.equal(afterCompact.nextState.lastTier, 0);
  assert.equal(afterCompact.userMarkdown, null);

  // Growing back past tier1 fires warning again in verbose mode
  const regrown = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 30 },
    afterCompact.nextState,
    () => 1400 * 1024,
    { verbosity: 'verbose', metrics: { fileSizeBytes: 1400 * 1024, lastContextTokens: 170000, lastCacheHitRate: 0.9 } }
  );
  assert.equal(regrown.nextState.lastTier, 1);
  assert.ok(regrown.userMarkdown && regrown.userMarkdown.includes('/compact'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-prune-'));
  try {
    const oldFile = path.join(tmp, 'caveman-watchdog-old123.json');
    const freshFile = path.join(tmp, 'caveman-watchdog-new123.json');
    const otherFile = path.join(tmp, 'unrelated.json');
    fs.writeFileSync(oldFile, '{}');
    fs.writeFileSync(freshFile, '{}');
    fs.writeFileSync(otherFile, '{}');
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldFile, tenDaysAgo, tenDaysAgo);

    const removed = pruneStaleWatchdogStates(tmp, 7 * 24 * 60 * 60 * 1000);
    assert.equal(removed, 1);
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(fs.existsSync(freshFile), true);
    assert.equal(fs.existsSync(otherFile), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('context-watchdog preserves modeSync across Cold-Cache Brake terminate until effective resend', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'context-watchdog.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-brake-sync-'));
  try {
    const agentsPath = path.join(tmp, 'AGENTS.md');
    const logPath = path.join(tmp, 'transcript.jsonl');
    const signalPath = path.join(tmp, 'cold-brake-signal.json');
    const convId = `brake-sync-${Date.now()}`;

    fs.writeFileSync(agentsPath, buildCavemanBlock('compact'), 'utf-8');
    const freshTs = new Date(Date.now() - 30 * 1000).toISOString();
    fs.writeFileSync(
      logPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: freshTs, input_tokens: 10000, cache_read_tokens: 170000, output_tokens: 300 }) + '\n',
      'utf-8'
    );

    const env = {
      ...process.env,
      CAVEMAN_AGENTS_PATH: agentsPath,
      CAVEMAN_COLD_CACHE_ACTION: 'ask',
      CAVEMAN_BRAKE_SIGNAL_PATH: signalPath
    };

    // Turn 1 establishes baseline compact
    const r1 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, transcriptPath: logPath, invocationNum: 1, lastUserInput: 'start' }),
      env,
      encoding: 'utf-8'
    });
    assert.equal(r1.status, 0);

    // Session cools down AND user switches mode to ultra at the same time
    const coldTs = new Date(Date.now() - 8 * 60 * 1000).toISOString();
    fs.writeFileSync(
      logPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: coldTs, input_tokens: 10000, cache_read_tokens: 170000, output_tokens: 300 }) + '\n',
      'utf-8'
    );
    fs.writeFileSync(agentsPath, buildCavemanBlock('ultra'), 'utf-8');

    // Turn 2 terminates with Cold-Cache Brake
    const r2 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, transcriptPath: logPath, invocationNum: 2, lastUserInput: 'continue' }),
      env,
      encoding: 'utf-8'
    });
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.terminationBehavior, 'terminate');

    // Turn 3 resend MUST still deliver the ultra modeSync directive
    const r3 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, transcriptPath: logPath, invocationNum: 3, lastUserInput: 'continue' }),
      env,
      encoding: 'utf-8'
    });
    const out3 = JSON.parse(r3.stdout);
    assert.notEqual(out3.terminationBehavior, 'terminate');
    assert.ok(Array.isArray(out3.injectSteps) && out3.injectSteps.some((s) => s.systemMessage && s.systemMessage.systemMessage.includes('`ultra`')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('isImageFilePath and aggregateRecentSessionsAsync match sync expectations', async () => {
  assert.equal(isImageFilePath('/repo/shot.png'), true);
  assert.equal(isImageFilePath('/repo/shot.WEBP'), true);
  assert.equal(isImageFilePath('/repo/index.js'), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-agg-async-'));
  try {
    const logsDir = path.join(tmp, 's1', '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(
      path.join(logsDir, 'transcript.jsonl'),
      JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: 15000, cache_read_tokens: 185000, output_tokens: 900 }) + '\n'
    );
    const syncAgg = aggregateRecentSessions(tmp, 7, 10);
    const asyncAgg = await aggregateRecentSessionsAsync(tmp, 7, 10);
    assert.deepEqual(asyncAgg, syncAgg);
    assert.equal(asyncAgg.daily.length, 7);
    assert.equal(asyncAgg.daily.reduce((s, d) => s + d.turns, 0), 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkReadFileQuota allows large images (>350 KB) in light sessions instead of asking for line bounds', () => {
  const light = checkReadFileQuota(
    { Path: '/repo/assets/hero-banner.jpg' },
    () => 480 * 1024,
    { contextTokens: 25000, imageGuardSessionBytes: 500 * 1024 }
  );
  assert.equal(light.decision, 'allow');

  const heavy = checkReadFileQuota(
    { Path: '/repo/assets/hero-banner.jpg' },
    () => 480 * 1024,
    { contextTokens: 150000, imageGuardSessionBytes: 500 * 1024 }
  );
  assert.equal(heavy.decision, 'deny');
  assert.match(heavy.reason, /Prompt Cache/i);
});

test('estimateCostMetrics and buildSavingsCardMarkdown compute USD equivalents and shareable summary', () => {
  const opus = resolvePricingProfile('claude-opus-4-6');
  assert.equal(opus.id, 'claude-opus');
  const pro = resolvePricingProfile('gemini-3-pro');
  assert.equal(pro.id, 'gemini-pro');

  const metrics = estimateCostMetrics({
    inputTokens: 100000,
    cacheReadTokens: 1000000,
    outputTokens: 100000,
    mode: 'compact',
    model: 'claude-sonnet-4'
  });
  assert.ok(metrics.outputSavedTokens > 250000);
  assert.ok(metrics.outputSavedUsd > 3.5);
  assert.ok(metrics.cacheSavedUsd > 2.5);
  assert.ok(metrics.totalSavedUsd > 6.0);
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.004), '<$0.01');
  assert.equal(formatCompactTokens(1500000), '1.50M');

  const card = buildSavingsCardMarkdown({
    mode: 'compact',
    agg7d: {
      sessionsCount: 12,
      totalTurns: 340,
      inputTokens: 100000,
      cacheReadTokens: 1000000,
      totalInputTokens: 1100000,
      outputTokens: 100000,
      cacheHitRate: 1000000 / 1100000
    },
    costMetrics: metrics
  });
  assert.match(card, /Antigravity Caveman/);
  assert.match(card, /compact/);
  assert.match(card, /90\.9%/);
  assert.match(card, /github\.com\/Davissss2\/Antigravity-Caveman-/);
});

test('buildDashboardHtml renders strict CSP, escapes untrusted strings, and draws 7-day SVG', () => {
  const daily = [
    { date: '2026-12-03', sessions: 1, turns: 18, outputTokens: 12000, cacheHitRate: 0.92 },
    { date: '2026-12-04', sessions: 2, turns: 42, outputTokens: 31000, cacheHitRate: 0.78 }
  ];
  const svg = buildDailyChartSvg(daily);
  assert.match(svg, /<svg/);
  assert.match(svg, /<polyline/);

  const html = buildDashboardHtml({
    version: '3.0.0',
    activeMode: 'compact',
    coldCacheAction: 'ask',
    pluginInstalled: true,
    sessionLabel: '<script>alert(1)</script>',
    sessionStats: {
      model: 'claude-sonnet-4',
      turns: 20,
      inputTokens: 40000,
      cacheReadTokens: 500000,
      totalInputTokens: 540000,
      outputTokens: 15000,
      lastContextTokens: 68000,
      cacheHitRate: 500000 / 540000
    },
    drops: { dropCount: 0, totalDropUncachedTokens: 0, causes: {} },
    agg7d: {
      sessionsCount: 3,
      totalTurns: 60,
      inputTokens: 80000,
      cacheReadTokens: 920000,
      totalInputTokens: 1000000,
      outputTokens: 43000,
      cacheHitRate: 0.92,
      daily
    }
  }, 'nonce123');

  assert.match(html, /script-src 'nonce-nonce123'/);
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.match(html, /Copy Savings Card/);
  assert.match(html, /Star on GitHub/);
});

test('getColdCacheStatus returns structured cold flag and idleMinutes for Dashboard & badge', () => {
  const now = Date.parse('2026-12-01T08:15:00Z');
  const cold = getColdCacheStatus(Date.parse('2026-12-01T08:05:00Z'), 140000, { nowMs: now });
  assert.equal(cold.cold, true);
  assert.equal(cold.idleMinutes, 10);

  const warm = getColdCacheStatus(Date.parse('2026-12-01T08:13:00Z'), 140000, { nowMs: now });
  assert.equal(warm.cold, false);
  assert.equal(warm.idleMinutes, 2);

  const light = getColdCacheStatus(Date.parse('2026-12-01T08:00:00Z'), 30000, { nowMs: now });
  assert.equal(light.cold, false);
});

test('estimateAggregateCostMetrics weights USD per model instead of single latest model', () => {
  const agg = {
    inputTokens: 200000,
    cacheReadTokens: 2000000,
    outputTokens: 200000,
    byModel: [
      { model: 'gemini-2.5-flash', sessions: 5, turns: 100, inputTokens: 150000, cacheReadTokens: 1500000, outputTokens: 150000, cacheHitRate: 0.909 },
      { model: 'claude-opus-4-6', sessions: 1, turns: 10, inputTokens: 50000, cacheReadTokens: 500000, outputTokens: 50000, cacheHitRate: 0.909 }
    ]
  };

  const weighted = estimateAggregateCostMetrics(agg, 'compact', 'claude-opus-4-6');
  const naiveOpus = estimateCostMetrics({
    inputTokens: agg.inputTokens,
    cacheReadTokens: agg.cacheReadTokens,
    outputTokens: agg.outputTokens,
    mode: 'compact',
    model: 'claude-opus-4-6'
  });

  assert.equal(weighted.modelBreakdown.length, 2);
  assert.equal(weighted.pricing.id, 'per-model');
  assert.ok(weighted.totalSavedUsd < naiveOpus.totalSavedUsd * 0.5, 'weighted multi-model cost must not inflate Flash sessions to Opus pricing');
});

test('parseSessionLog supports Gemini usageMetadata and records lastTimestampMs', () => {
  const raw = JSON.stringify({
    type: 'PLANNER_RESPONSE',
    created_at: '2026-12-10T12:30:00Z',
    model: 'gemini-2.5-pro',
    usageMetadata: { promptTokenCount: 50000, cachedContentTokenCount: 40000, candidatesTokenCount: 600 }
  });
  const stats = parseSessionLog(raw);
  assert.equal(stats.inputTokens, 10000);
  assert.equal(stats.cacheReadTokens, 40000);
  assert.equal(stats.outputTokens, 600);
  assert.equal(stats.lastTimestampMs, Date.parse('2026-12-10T12:30:00Z'));
});

test('Quota Guard v3.1 blocks extended lockfiles, binary/DB blobs, honors allow/block patterns, and records stats', () => {
  assert.equal(checkReadFileQuota({ Path: '/repo/uv.lock' }).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/flake.lock' }).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/data/app.sqlite' }).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/data/app.sqlite', StartLine: 1, EndLine: 20 }).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/dist/bundle.zip' }).category, 'binary');

  // allowPatterns overrides lockfile block
  assert.equal(matchSimplePattern('/repo/fixtures/big.json', 'fixtures/*.json'), true);
  assert.equal(
    checkReadFileQuota({ Path: '/repo/Cargo.lock' }, () => 120000, { allowPatterns: ['Cargo.lock'] }).decision,
    'allow'
  );

  // extraBlockPatterns blocks custom unranged reads, allows small range
  const customDeny = checkReadFileQuota(
    { Path: '/repo/generated/schema.graphql' },
    () => 40000,
    { extraBlockPatterns: ['generated/**'] }
  );
  assert.equal(customDeny.decision, 'deny');
  assert.equal(customDeny.category, 'custom_block');
  assert.equal(
    checkReadFileQuota(
      { Path: '/repo/generated/schema.graphql', StartLine: 1, EndLine: 50 },
      () => 40000,
      { extraBlockPatterns: ['generated/**'] }
    ).decision,
    'allow'
  );

  // Hook writes guard-stats.json on deny
  const hookPath = path.join(__dirname, '..', 'hooks', 'quota-guard.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-guard-stats-'));
  try {
    const statsPath = path.join(tmp, 'guard-stats.json');
    const res = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ toolCall: { args: { Path: '/repo/uv.lock' } } }),
      env: { ...process.env, CAVEMAN_GUARD_STATS_PATH: statsPath },
      encoding: 'utf-8'
    });
    assert.equal(res.status, 0);
    const stats = readQuotaGuardStats(statsPath);
    assert.equal(stats.blockedCount, 1);
    assert.ok(stats.estTokensAvoided >= 1000);
    assert.equal(stats.byCategory.lockfile, 1);
    assert.equal(stats.recent[0].file, 'uv.lock');

    const card = buildSavingsCardMarkdown({ mode: 'compact', guardStats: stats });
    assert.match(card, /Quota Guard blocked: \*\*1\*\*/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildFreshChatHandoff v2 extracts touched files from tool calls and recent test errors', () => {
  const transcript = [
    JSON.stringify({ type: 'USER_INPUT', content: 'Fix auth token refresh' }),
    JSON.stringify({ type: 'TOOL_CALL', toolCall: { name: 'edit_file', args: { Path: '/repo/src/auth.js' } } }),
    JSON.stringify({ type: 'TOOL_RESULT', content: 'FAIL test/auth.test.js\nAssertionError: expected 200 to equal 401' })
  ].join('\n');

  const handoff = buildFreshChatHandoff(transcript, { workspaceName: 'App', gitBranch: 'fix/auth' });
  assert.ok(handoff.text.includes('/repo/src/auth.js'));
  assert.ok(handoff.text.includes('AssertionError'));
});

test('Dashboard v3.1 renders cold status, wenyan mode selector, hooks CTA banner, timeframe buttons, and guard/overhead cards', () => {
  const html = buildDashboardHtml({
    version: '3.1.0',
    activeMode: 'wenyan-full',
    pluginInstalled: false,
    rangeDays: 30,
    isCold: true,
    idleMinutes: 9,
    sessionStats: {
      model: 'claude-sonnet-4',
      turns: 15,
      inputTokens: 20000,
      cacheReadTokens: 160000,
      totalInputTokens: 180000,
      outputTokens: 8000,
      lastContextTokens: 145000,
      cacheHitRate: 0.888
    },
    cost7d: {
      outputSavedTokens: 50000,
      outputSavedUsd: 0.75,
      cacheSavedUsd: 2.1,
      totalSavedUsd: 2.85,
      outputSavingsRatio: 0.85,
      pricing: { label: 'Per-model weighted (2 tiers)' },
      modelBreakdown: [
        { model: 'claude-sonnet-4', sessions: 2, turns: 25, cacheHitRate: 0.9, totalSavedUsd: 2.5 }
      ]
    },
    agg7d: {
      sessionsCount: 2,
      totalTurns: 25,
      inputTokens: 20000,
      cacheReadTokens: 160000,
      totalInputTokens: 180000,
      outputTokens: 8000,
      cacheHitRate: 0.888,
      daily: [{ date: formatLocalDateKey(Date.now()), sessions: 2, turns: 25, outputTokens: 8000, cacheHitRate: 0.888 }]
    },
    guardStats: { blockedCount: 4, estTokensAvoided: 120000, byCategory: { lockfile: 3, binary: 1 } },
    overheadSummary: { totalRuleTokens: 900, totalSkillTokens: 450, skillsCount: 7, mcpCount: 2, warnings: [] }
  }, 'nonce310');

  assert.match(html, /COLD · 9m idle/);
  assert.match(html, /Install Hooks Now/);
  assert.match(html, /option value="wenyan-full" selected/);
  assert.match(html, /data-action="setRange" data-days="30"/);
  assert.match(html, /Quota Guard Shield/);
  assert.match(html, /data-action="resetGuardStats"/);
  assert.match(html, /\.tone-neutral/);
  assert.match(html, /120\.0k tok avoided/);
  assert.match(html, /Per-Model Breakdown \(30d\)/);
  assert.match(html, /Overhead Audit Summary/);
});

test('compressMarkdownLocal preserves multi-blank lines inside fenced code blocks without failing validation', () => {
  const doc = [
    '# Notes',
    '',
    'In order to basically test this, you should really keep the code fence intact.',
    '',
    '```js',
    'const a = 1;',
    '',
    '',
    'const b = 2;',
    '```',
    '',
    '',
    '',
    'Trailing prose.'
  ].join('\n');

  const res = compressMarkdownLocal(doc);
  assert.equal(res.valid, true);
  assert.ok(res.compressed.includes('const a = 1;\n\n\nconst b = 2;'), 'code fence multi-blank lines must stay verbatim');
  assert.ok(!res.compressed.includes('\n\n\nTrailing prose.'), 'prose multi-blank lines should still collapse');
  assert.ok(res.savedPct > 0);
});

test('resetQuotaGuardStats clears stats file, pricing handles DeepSeek/Codex, and handoff reads tool_name/tool_input', () => {
  assert.equal(resolvePricingProfile('deepseek-r1').id, 'deepseek');
  assert.equal(resolvePricingProfile('gpt-5-codex').id, 'gpt-frontier');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-reset-'));
  try {
    const p = path.join(tmp, 'guard-stats.json');
    recordQuotaGuardBlock(p, { decision: 'deny', category: 'binary', estTokensAvoided: 20000 }, '/repo/a.sqlite');
    assert.equal(readQuotaGuardStats(p).blockedCount, 1);
    assert.equal(resetQuotaGuardStats(p), true);
    assert.equal(readQuotaGuardStats(p).blockedCount, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const raw = JSON.stringify({
    type: 'TOOL_CALL',
    tool_name: 'write_file',
    tool_input: { path: '/repo/lib/new.js' }
  });
  const handoff = buildFreshChatHandoff(raw);
  assert.ok(handoff.text.includes('/repo/lib/new.js'));
});

test('getSkillsForPreset trims default skill catalog overhead and normalizes unknown presets', () => {
  assert.deepEqual(getSkillsForPreset('minimal'), ['caveman']);
  assert.deepEqual(getSkillsForPreset('core'), ['caveman', 'caveman-commit', 'caveman-review']);
  assert.equal(getSkillsForPreset('all').length, CAVEMAN_SKILLS.length);
  assert.equal(normalizeSkillsPreset('unknown'), 'core');
  assert.equal(DEFAULT_PLUGIN_CONFIG.skillsPreset, 'core');
  assert.equal(DEFAULT_PLUGIN_CONFIG.statusBarHighlightHealth, false);
});

test('Quota Guard exempts common config JSON files from 48KB dump cap and honors .cavemanignore', () => {
  // Common config JSON >48KB but <80KB is allowed; arbitrary data JSON >48KB is blocked
  assert.equal(checkReadFileQuota({ Path: '/repo/package.json' }, () => 60 * 1024).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/tsconfig.json' }, () => 60 * 1024).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/data-export.json' }, () => 60 * 1024).decision, 'deny');

  // .cavemanignore allows project-specific files through quota-guard hook
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-ignore-'));
  try {
    fs.writeFileSync(path.join(tmp, '.cavemanignore'), '# allow large locale json\nlocales/*.json\n', 'utf-8');
    const localesDir = path.join(tmp, 'locales');
    fs.mkdirSync(localesDir, { recursive: true });
    const bigLocale = path.join(localesDir, 'es.json');
    fs.writeFileSync(bigLocale, 'a'.repeat(150 * 1024), 'utf-8');

    const patterns = readCavemanIgnorePatterns(bigLocale, tmp);
    assert.deepEqual(patterns, ['locales/*.json']);

    const hookPath = path.join(__dirname, '..', 'hooks', 'quota-guard.js');
    const res = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ toolCall: { args: { Path: bigLocale } }, workspacePath: tmp }),
      encoding: 'utf-8'
    });
    assert.equal(res.status, 0);
    assert.deepEqual(JSON.parse(res.stdout), { decision: 'allow' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('context-watchdog suppresses modeSync user_markdown in silent/off mode and skips transcript I/O', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'context-watchdog.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-silent-wd-'));
  try {
    const agentsPath = path.join(tmp, 'AGENTS.md');
    const convId = `silent-wd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(agentsPath, buildCavemanBlock('compact'), 'utf-8');

    const baseEnv = {
      ...process.env,
      CAVEMAN_AGENTS_PATH: agentsPath,
      CAVEMAN_WATCHDOG_VERBOSITY: 'off',
      CAVEMAN_COLD_CACHE_ACTION: 'off'
    };

    const r1 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, invocationNum: 1, transcriptPath: '/nonexistent/log.jsonl' }),
      env: baseEnv,
      encoding: 'utf-8'
    });
    assert.equal(r1.status, 0);
    assert.deepEqual(JSON.parse(r1.stdout), {});

    // Switch intensity mid-chat while verbosity=off: systemMessage delivered, user_markdown omitted
    fs.writeFileSync(agentsPath, buildCavemanBlock('ultra'), 'utf-8');
    const r2 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, invocationNum: 2, transcriptPath: '/nonexistent/log.jsonl' }),
      env: baseEnv,
      encoding: 'utf-8'
    });
    assert.equal(r2.status, 0);
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.injectSteps.length, 1);
    assert.ok(out2.injectSteps[0].systemMessage.systemMessage.includes('`ultra`'));
    assert.equal(out2.injectSteps[0].systemMessage.metadata.user_markdown, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('async transcript tail, cached analysis, and async overhead audit match sync behavior', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-async-perf-'));
  try {
    const logPath = path.join(tmp, 'transcript.jsonl');
    const line = JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-10T10:00:00Z',
      model: 'gemini-3-pro',
      input_tokens: 10000,
      cache_read_tokens: 90000,
      output_tokens: 400
    });
    fs.writeFileSync(logPath, `${line}\n`, 'utf-8');

    const syncTail = readTailSessionMetrics(logPath);
    const asyncTail = await readTailSessionMetricsAsync(logPath);
    assert.deepEqual(asyncTail, syncTail);

    const a1 = await getCachedSessionAnalysisAsync(logPath);
    const a2 = await getCachedSessionAnalysisAsync(logPath);
    assert.equal(a1, a2, 'unchanged transcript should return cached analysis object reference');
    assert.equal(a1.stats.turns, 1);

    fs.mkdirSync(path.join(tmp, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'rules', 'r.md'), '# Rule\nKeep it short.\n', 'utf-8');
    const syncAudit = auditAntigravityOverhead({ configDir: tmp });
    const asyncAudit = await auditAntigravityOverheadAsync({ configDir: tmp });
    assert.equal(asyncAudit.totalRuleTokens, syncAudit.totalRuleTokens);
    assert.deepEqual(asyncAudit.warnings, syncAudit.warnings);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Dashboard v3.2 renders Silent Mode and Skills Preset controls and reflects silent watchdog', () => {
  const html = buildDashboardHtml({
    version: '3.2.0',
    activeMode: 'compact',
    silentMode: true,
    skillsPreset: 'minimal',
    watchdogVerbosity: 'quiet',
    coldCacheAction: 'off',
    pluginInstalled: true
  }, 'nonce320');

  assert.match(html, /Silent Mode: ON/);
  assert.match(html, /Skills: minimal/);
  assert.match(html, /Watchdog: silent/);
  assert.match(html, /data-command="caveman\.toggleSilentMode"/);
  assert.match(html, /data-command="caveman\.configureSkillsPreset"/);
});

test('context-watchdog mtime fast-path preserves mode when AGENTS.md is old and detects edits immediately', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'context-watchdog.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-mtime-'));
  try {
    const agentsPath = path.join(tmp, 'AGENTS.md');
    const convId = `mtime-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(agentsPath, buildCavemanBlock('compact'), 'utf-8');
    const oldDate = new Date(Date.now() - 60 * 1000);
    fs.utimesSync(agentsPath, oldDate, oldDate);

    const env = { ...process.env, CAVEMAN_AGENTS_PATH: agentsPath, CAVEMAN_COLD_CACHE_ACTION: 'off' };
    const r1 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, invocationNum: 1 }),
      env,
      encoding: 'utf-8'
    });
    assert.equal(r1.status, 0);
    assert.deepEqual(JSON.parse(r1.stdout), {});

    // Turn 2: unchanged old AGENTS.md -> mtime fast-path keeps mode silent
    const r2 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, invocationNum: 2 }),
      env,
      encoding: 'utf-8'
    });
    assert.equal(r2.status, 0);
    assert.deepEqual(JSON.parse(r2.stdout), {});

    // Turn 3: file updated -> change detected immediately
    fs.writeFileSync(agentsPath, buildCavemanBlock('nano'), 'utf-8');
    const r3 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, invocationNum: 3 }),
      env,
      encoding: 'utf-8'
    });
    assert.equal(r3.status, 0);
    const out3 = JSON.parse(r3.stdout);
    assert.equal(out3.injectSteps.length, 1);
    assert.ok(out3.injectSteps[0].systemMessage.systemMessage.includes('`nano`'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('context-watchdog preserves modeSync after Cold-Cache Brake even with settled (>2s) AGENTS.md mtime and prunes stale brake signals', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'context-watchdog.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-brake-settled-'));
  try {
    const agentsPath = path.join(tmp, 'AGENTS.md');
    const logPath = path.join(tmp, 'transcript.jsonl');
    const signalPath = path.join(tmp, 'cold-brake-signal.json');
    const convId = `brake-settled-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    fs.writeFileSync(agentsPath, buildCavemanBlock('compact'), 'utf-8');
    const oldMtime1 = new Date(Date.now() - 60 * 1000);
    fs.utimesSync(agentsPath, oldMtime1, oldMtime1);

    const freshTs = new Date(Date.now() - 30 * 1000).toISOString();
    fs.writeFileSync(
      logPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: freshTs, input_tokens: 10000, cache_read_tokens: 170000, output_tokens: 300 }) + '\n',
      'utf-8'
    );

    const env = {
      ...process.env,
      CAVEMAN_AGENTS_PATH: agentsPath,
      CAVEMAN_COLD_CACHE_ACTION: 'ask',
      CAVEMAN_BRAKE_SIGNAL_PATH: signalPath
    };

    const r1 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, transcriptPath: logPath, invocationNum: 1, lastUserInput: 'start' }),
      env,
      encoding: 'utf-8'
    });
    assert.equal(r1.status, 0);

    // Switch mode AND backdate mtime >2s so fast-path would fire if fingerprint were not reverted
    fs.writeFileSync(agentsPath, buildCavemanBlock('ultra'), 'utf-8');
    const settledMtime = new Date(Date.now() - 10 * 1000);
    fs.utimesSync(agentsPath, settledMtime, settledMtime);

    const coldTs = new Date(Date.now() - 8 * 60 * 1000).toISOString();
    fs.writeFileSync(
      logPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: coldTs, input_tokens: 10000, cache_read_tokens: 170000, output_tokens: 300 }) + '\n',
      'utf-8'
    );

    // Turn 2: Cold-Cache Brake terminates and writes signal
    const r2 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, transcriptPath: logPath, invocationNum: 2, lastUserInput: 'continue' }),
      env,
      encoding: 'utf-8'
    });
    assert.equal(JSON.parse(r2.stdout).terminationBehavior, 'terminate');
    assert.ok(fs.existsSync(signalPath), 'brake signal should exist after terminate');

    // Backdate signal >30s to verify automatic stale signal cleanup on next hook invocation
    const staleSignalDate = new Date(Date.now() - 60 * 1000);
    fs.utimesSync(signalPath, staleSignalDate, staleSignalDate);

    // Turn 3: resend MUST still inject ultra despite >2s settled AGENTS.md mtime, and prune stale signal
    const r3 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, transcriptPath: logPath, invocationNum: 3, lastUserInput: 'continue' }),
      env,
      encoding: 'utf-8'
    });
    const out3 = JSON.parse(r3.stdout);
    assert.notEqual(out3.terminationBehavior, 'terminate');
    assert.ok(
      Array.isArray(out3.injectSteps) && out3.injectSteps.some((s) => s.systemMessage && s.systemMessage.systemMessage.includes('`ultra`')),
      'must still deliver ultra switch when AGENTS.md mtime is >2s old'
    );
    assert.equal(fs.existsSync(signalPath), false, 'stale cold-brake-signal.json (>30s) must be pruned');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pricing avoids gpt-pro collision, supports hydrogen/carbon, watchdog off silences idle banner, and atomic guard stats leave no tmp files', () => {
  assert.equal(resolvePricingProfile('gpt-5-pro').id, 'gpt-frontier');
  assert.equal(resolvePricingProfile('o3-pro').id, 'gpt-frontier');
  assert.equal(resolvePricingProfile('hydrogen-fast').id, 'gemini-4-hydrogen');
  assert.equal(resolvePricingProfile('gemini-4-neon-high').id, 'gemini-4-neon');
  assert.equal(resolvePricingProfile('carbon-high').id, 'gemini-4-neon');
  assert.equal(resolvePricingProfile('helium-medium').id, 'gemini-flash');
  assert.equal(resolvePricingProfile('claude-opus-4-6').output, 25.0);

  const now = Date.parse('2026-12-01T08:10:00Z');
  const silentIdle = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 5 },
    { lastTier: 0 },
    () => 200 * 1024,
    {
      nowMs: now,
      verbosity: 'off',
      coldCacheAction: 'ask',
      coldBrakeMinTokens: 120000,
      metrics: { fileSizeBytes: 200 * 1024, lastContextTokens: 95000, lastCacheHitRate: 0.90, lastTimestampMs: Date.parse('2026-12-01T08:04:00Z') }
    }
  );
  assert.equal(silentIdle.terminate, false);
  assert.equal(silentIdle.userMarkdown, null);

  const pkgVersion = require('../package.json').version;
  const html = buildDashboardHtml({ activeMode: 'compact' }, 'nonce1');
  assert.ok(html.includes(`v${pkgVersion}`), 'dashboard fallback version must match package.json');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-atomic-stats-'));
  try {
    const statsPath = path.join(tmp, 'guard-stats.json');
    recordQuotaGuardBlock(statsPath, { decision: 'deny', category: 'lockfile', estTokensAvoided: 35000 }, '/repo/package-lock.json');
    const files = fs.readdirSync(tmp);
    assert.deepEqual(files, ['guard-stats.json']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Quota Guard v3.4 rewrites PDFs to page_text, protects media/spreadsheets from StartLine clamp, and honors payload.cwd', () => {
  // PDF without ContentLayers -> clamped to page_text, NEVER StartLine/EndLine
  const pdfVerdict = checkReadFileQuota(
    { Path: '/docs/FRA 2633614.pdf' },
    () => 900 * 1024,
    { largeReadAction: 'clamp', pdfTextFirst: true }
  );
  assert.equal(pdfVerdict.decision, 'allow');
  assert.equal(pdfVerdict.clamped, true);
  assert.equal(pdfVerdict.category, 'pdf_text');
  assert.deepEqual(pdfVerdict.overwrite.DocumentOptions.ContentLayers, ['page_text']);
  assert.equal(pdfVerdict.overwrite.StartLine, undefined);
  assert.equal(pdfVerdict.overwrite.EndLine, undefined);

  // Explicit page_image in light session -> allowed intact; heavy session -> downgraded to low res
  const pdfImgLight = checkReadFileQuota(
    { Path: '/docs/spec.pdf', DocumentOptions: { ContentLayers: ['page_image'], StartPage: 1, EndPage: 3 } },
    () => 900 * 1024,
    { contextTokens: 40000 }
  );
  assert.equal(pdfImgLight.decision, 'allow');
  assert.equal(pdfImgLight.clamped, undefined);

  const pdfImgHeavy = checkReadFileQuota(
    { Path: '/docs/spec.pdf', DocumentOptions: { ContentLayers: ['page_image'], StartPage: 1, EndPage: 10 } },
    () => 900 * 1024,
    { contextTokens: 150000 }
  );
  assert.equal(pdfImgHeavy.decision, 'allow');
  assert.equal(pdfImgHeavy.clamped, true);
  assert.equal(pdfImgHeavy.overwrite.DocumentOptions.MediaResolution, 'low');
  assert.equal(pdfImgHeavy.overwrite.DocumentOptions.EndPage, 5);

  // Spreadsheets and native audio/video NEVER get StartLine/EndLine or binary block
  for (const mediaPath of ['/data/report.xlsx', '/media/clip.mp4', '/media/call.mp3', '/media/demo.webm']) {
    const res = checkReadFileQuota({ Path: mediaPath }, () => 2 * 1024 * 1024, { largeReadAction: 'clamp' });
    assert.equal(res.decision, 'allow', `${mediaPath} should be allowed`);
    assert.equal(res.overwrite, undefined, `${mediaPath} must not receive StartLine/EndLine`);
  }

  // Text files >80KB auto-clamp to 200 lines in clamp mode
  const bigCode = checkReadFileQuota({ Path: '/repo/src/big.ts' }, () => 95 * 1024, { largeReadAction: 'clamp' });
  assert.equal(bigCode.decision, 'allow');
  assert.equal(bigCode.clamped, true);
  assert.deepEqual(bigCode.overwrite, { StartLine: 1, EndLine: 200 });

  // Hook resolves .cavemanignore using Antigravity's payload.cwd and stores stats in PLUGIN_DATA
  const hookPath = path.join(__dirname, '..', 'hooks', 'quota-guard.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-cwd-ignore-'));
  try {
    const wsDir = path.join(tmp, 'ws');
    const pluginDataDir = path.join(tmp, 'pdata');
    const nested = path.join(wsDir, 'a', 'b', 'c', 'd', 'e', 'f', 'g');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(wsDir, '.cavemanignore'), 'allowed.pdf\n', 'utf-8');
    const allowedPdf = path.join(nested, 'allowed.pdf');
    const guardedPdf = path.join(nested, 'invoice.pdf');
    fs.writeFileSync(allowedPdf, 'x'.repeat(200 * 1024));
    fs.writeFileSync(guardedPdf, 'x'.repeat(200 * 1024));

    const rAllow = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ toolCall: { args: { Path: allowedPdf } }, cwd: wsDir }),
      env: { ...process.env, PLUGIN_DATA: pluginDataDir },
      encoding: 'utf-8'
    });
    assert.equal(rAllow.status, 0);
    assert.deepEqual(JSON.parse(rAllow.stdout), { decision: 'allow' });

    const rClamp = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ toolCall: { args: { Path: guardedPdf } }, cwd: wsDir }),
      env: { ...process.env, PLUGIN_DATA: pluginDataDir },
      encoding: 'utf-8'
    });
    assert.equal(rClamp.status, 0);
    const parsed = JSON.parse(rClamp.stdout);
    assert.equal(parsed.decision, 'allow');
    assert.deepEqual(parsed.overwrite.DocumentOptions.ContentLayers, ['page_text']);
    const stats = readQuotaGuardStats(path.join(pluginDataDir, 'guard-stats.json'));
    assert.equal(stats.clampedCount, 1);
    assert.equal(stats.byCategory.pdf_text, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('context-watchdog v3.4 fast-exits on intra-turn tool loops (invocationNum 1..4) and syncs mode on invocationNum 0 with initialNumSteps', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'context-watchdog.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-fastloop-'));
  try {
    const agentsPath = path.join(tmp, 'AGENTS.md');
    const pluginDataDir = path.join(tmp, 'pdata');
    const convId = `fastloop-${Date.now()}`;
    fs.writeFileSync(agentsPath, buildCavemanBlock('full'), 'utf-8');
    const env = { ...process.env, CAVEMAN_AGENTS_PATH: agentsPath, PLUGIN_DATA: pluginDataDir, CAVEMAN_COLD_CACHE_ACTION: 'off' };

    // Turn 1 start (invocationNum 0) seeds state
    const t1 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, invocationNum: 0, initialNumSteps: 0 }),
      env,
      encoding: 'utf-8'
    });
    assert.equal(t1.status, 0);
    assert.deepEqual(JSON.parse(t1.stdout), {});

    // Switch mode during tool loop: invocationNum 1..4 fast-exit with {} (zero disk I/O)
    fs.writeFileSync(agentsPath, buildCavemanBlock('compact'), 'utf-8');
    for (const inv of [1, 2, 3, 4]) {
      const loopRes = cp.spawnSync(process.execPath, [hookPath], {
        input: JSON.stringify({ conversationId: convId, invocationNum: inv, initialNumSteps: inv * 2 }),
        env,
        encoding: 'utf-8'
      });
      assert.equal(loopRes.status, 0);
      assert.deepEqual(JSON.parse(loopRes.stdout), {});
    }

    // Turn 2 start (invocationNum 0, initialNumSteps 10) delivers the mode switch immediately
    const t2 = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ conversationId: convId, invocationNum: 0, initialNumSteps: 10 }),
      env,
      encoding: 'utf-8'
    });
    assert.equal(t2.status, 0);
    const out2 = JSON.parse(t2.stdout);
    assert.equal(out2.injectSteps.length, 1);
    assert.ok(out2.injectSteps[0].systemMessage.systemMessage.includes('`compact`'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('audit v3.4 skips disabled plugins in config.json, tracks hotHooks & heavyRules, and skillsPreset none returns empty', async () => {
  assert.deepEqual(getSkillsForPreset('none'), []);
  assert.equal(normalizeSkillsPreset('none'), 'none');
  assert.equal(DEFAULT_PLUGIN_CONFIG.compressMode, 'local');
  assert.equal(DEFAULT_PLUGIN_CONFIG.maxUnrangedKB, 80);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-audit34-'));
  try {
    fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({
      plugins: {
        'disabled-plug': { enabled: false },
        'active-plug': { enabled: true }
      }
    }), 'utf-8');

    const disDir = path.join(tmp, 'plugins', 'disabled-plug');
    const actDir = path.join(tmp, 'plugins', 'active-plug');
    fs.mkdirSync(path.join(disDir, 'rules'), { recursive: true });
    fs.mkdirSync(path.join(disDir, 'skills', 'ghost-skill'), { recursive: true });
    fs.mkdirSync(path.join(actDir, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(disDir, 'rules', 'AGENTS.md'), 'x'.repeat(8000), 'utf-8');
    fs.writeFileSync(path.join(disDir, 'skills', 'ghost-skill', 'SKILL.md'), '---\nname: ghost-skill\ndescription: huge\n---\n', 'utf-8');
    fs.writeFileSync(path.join(actDir, 'rules', 'AGENTS.md'), 'y'.repeat(4000), 'utf-8');
    fs.writeFileSync(path.join(actDir, 'hooks.json'), JSON.stringify({
      'hot-one': { enabled: true, PreInvocation: [{ type: 'command', command: 'node a.js' }] }
    }), 'utf-8');

    const report = await auditAntigravityOverheadAsync({ configDir: tmp });
    assert.equal(report.disabledPluginsCount, 1);
    assert.equal(report.skills.some((s) => s.name === 'ghost-skill'), false, 'disabled plugin skills must be skipped');
    assert.equal(report.rules.some((r) => r.filePath.includes('disabled-plug')), false, 'disabled plugin rules must be skipped');
    assert.equal(report.heavyRules.length, 1);
    assert.equal(report.hotHooks.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Dashboard v3.4 renders Burn Split, Quick Hook Toggles, and 1-click Compress Heavy Rules', () => {
  const html = buildDashboardHtml({
    version: '3.4.0',
    activeMode: 'full',
    pluginInstalled: true,
    quotaGuardEnabled: true,
    quotaGuardPdfTextFirst: true,
    watchdogEnabled: false,
    skillsPreset: 'none',
    cost7d: {
      outputSavedTokens: 10000,
      outputSavedUsd: 0.15,
      cacheSavedUsd: 0.40,
      totalSavedUsd: 0.55,
      estimatedSpendUsd: 1.0,
      actualInputUsd: 0.25,
      actualCacheReadUsd: 0.20,
      actualOutputUsd: 0.55,
      outputSavingsRatio: 0.65,
      pricing: { label: 'Pro-class' },
      modelBreakdown: []
    },
    agg7d: { sessionsCount: 1, totalTurns: 5, inputTokens: 10000, cacheReadTokens: 80000, totalInputTokens: 90000, outputTokens: 5000, cacheHitRate: 0.89, daily: [] },
    overheadSummary: { totalRuleTokens: 2000, totalSkillTokens: 300, skillsCount: 3, heavyRulesCount: 2, verboseSkillsCount: 1, mcpCount: 2, warnings: [] }
  }, 'nonce340');

  assert.match(html, /Quota Burn Split &amp; Next Best Action/);
  assert.match(html, /Watchdog Hook: OFF \(0ms\)/);
  assert.match(html, /PDF Text-First: ON/);
  assert.match(html, /data-action="toggleSetting" data-key="quotaGuard\.pdfTextFirst"/);
  assert.match(html, /Compress 2 Heavy Rule\(s\)/);
  assert.match(html, /Switch to compact/);
});

test('SessionStart snapshot and hook emit compact <=250-token repo map and skip bloat dirs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-snap-'));
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'demo-app',
      dependencies: { react: '^18.0.0' },
      scripts: { lint: 'eslint .', test: 'node --test' }
    }), 'utf-8');
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'app.js'), 'export function main() {}\n', 'utf-8');
    fs.writeFileSync(path.join(tmp, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n', 'utf-8');

    const snap = buildWorkspaceSnapshot(tmp, { skipGit: true });
    assert.ok(snap && snap.includes('[Caveman Repo Map]'));
    assert.ok(snap.includes('Node+React'));
    assert.ok(snap.includes('npm:lint,test'));
    assert.ok(snap.includes('src/'));
    assert.equal(snap.includes('node_modules'), false);
    assert.ok(snap.length <= 950, 'snapshot must stay <=950 chars (~235 tokens)');

    const hookPath = path.join(__dirname, '..', 'hooks', 'session-start.js');
    const rOn = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ cwd: tmp }),
      encoding: 'utf-8'
    });
    assert.equal(rOn.status, 0);
    const outOn = JSON.parse(rOn.stdout);
    assert.equal(outOn.injectSteps.length, 1);
    assert.ok(outOn.injectSteps[0].systemMessage.systemMessage.includes('[Caveman Repo Map]'));

    const rOff = cp.spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify({ cwd: tmp }),
      env: { ...process.env, CAVEMAN_SESSION_MAP: '0' },
      encoding: 'utf-8'
    });
    assert.equal(rOff.status, 0);
    assert.deepEqual(JSON.parse(rOff.stdout), {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('MCP caveman_scan and caveman_check obey schema/output budgets and block destructive commands', async () => {
  const schemaEstTokens = Math.round(JSON.stringify(CAVEMAN_TOOL_DEFS).length / 4);
  assert.ok(schemaEstTokens < 350, `MCP tool schema should stay ultra-lean (got ~${schemaEstTokens} tok)`);

  assert.equal(isDestructiveCommand('rm -rf /tmp/foo'), true);
  assert.equal(isDestructiveCommand('git push origin main'), true);
  assert.equal(isDestructiveCommand('git reset --hard HEAD~1'), true);
  assert.equal(isDestructiveCommand('DROP TABLE users;'), true);
  assert.equal(isDestructiveCommand('npm test'), false);
  assert.equal(isDestructiveCommand('node --check extension.js'), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-mcp-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'auth.js'), [
      'export function loginUser(id) {',
      '  return id ? "ok" : "err";',
      '}',
      'class TokenStore {',
      '  get() { return 1; }',
      '}'
    ].join('\n'), 'utf-8');
    fs.writeFileSync(path.join(tmp, 'package-lock.json'), '{"loginUser": true}\n', 'utf-8');

    const scanOut = runCavemanScan({
      cwd: tmp,
      ops: [
        { op: 'tree' },
        { op: 'grep', pattern: 'loginUser' },
        { op: 'outline', paths: ['src/auth.js'] },
        { op: 'slices', path: 'src/auth.js', start: 1, end: 3 }
      ]
    });
    assert.ok(scanOut.includes('src/auth.js'));
    assert.ok(scanOut.includes('L1: export function loginUser(id)'));
    assert.ok(scanOut.includes('1|export function loginUser(id) {'));
    assert.equal(scanOut.includes('package-lock.json:1'), false, 'grep must skip lockfiles');
    assert.ok(scanOut.length <= 6000);

    const checkOut = await runCavemanCheck({
      cwd: tmp,
      cmds: [
        'node -e "console.log(\'all-good\')"',
        'node -e "console.error(\'Error: boom\'); process.exit(2)"',
        'git push origin main'
      ]
    });
    assert.match(checkOut, /Checks: 1\/3 passed/);
    assert.match(checkOut, /\[PASS\].*all-good/);
    assert.match(checkOut, /\[FAIL exit 2\].*Error: boom/s);
    assert.match(checkOut, /\[BLOCKED\] git push origin main/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('mcp/server.js handles JSON-RPC initialize, tools/list, and tools/call over stdio', () => {
  const serverPath = path.join(__dirname, '..', 'mcp', 'server.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-mcp-rpc-'));
  try {
    fs.writeFileSync(path.join(tmp, 'hello.js'), 'function greet() { return "hi"; }\n', 'utf-8');
    const rpcIn = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'caveman_scan', arguments: { cwd: tmp, ops: [{ op: 'outline', path: 'hello.js' }] } }
      })
    ].join('\n') + '\n';

    const res = cp.spawnSync(process.execPath, [serverPath], {
      input: rpcIn,
      encoding: 'utf-8',
      timeout: 5000
    });
    assert.equal(res.status, 0);
    const msgs = res.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(msgs.length, 3);
    assert.equal(msgs[0].id, 1);
    assert.equal(msgs[0].result.serverInfo.name, 'antigravity-caveman');
    assert.equal(msgs[1].id, 2);
    assert.deepEqual(msgs[1].result.tools.map((t) => t.name), ['caveman_scan', 'caveman_check']);
    assert.equal(msgs[2].id, 3);
    assert.ok(msgs[2].result.content[0].text.includes('L1: function greet()'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Dashboard v3.5 renders MCP Scan/Check and Session Map toggles', () => {
  const html = buildDashboardHtml({
    version: '3.5.0',
    activeMode: 'compact',
    pluginInstalled: true,
    mcpEnabled: false,
    sessionMapEnabled: true
  }, 'nonce350');
  assert.match(html, /MCP Scan\/Check: OFF \(0 tok\)/);
  assert.match(html, /Session Map: ON/);
  assert.match(html, /data-action="toggleSetting" data-key="mcp\.enabled"/);
  assert.match(html, /data-action="toggleSetting" data-key="sessionMap\.enabled"/);
});
