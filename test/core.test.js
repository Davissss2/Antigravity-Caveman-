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
  INTENSITIES,
  SAVINGS_RATIOS,
  buildCavemanBlock,
  upsertCavemanBlock,
  removeCavemanBlock,
  parseIntensity,
  isCompressibleFile,
  isSensitiveCompressPath,
  compressMarkdownLocal,
  compressSkillFrontmatter,
  parseSessionLog,
  analyzeSessionCacheDrops,
  readTailSessionMetrics,
  aggregateRecentSessions,
  buildFreshChatHandoff,
  estimateSavings,
  checkReadFileQuota,
  evaluateWatchdog,
  auditAntigravityOverhead,
  DEFAULT_PLUGIN_CONFIG,
  loadPluginConfig,
  isSessionCacheCold,
  formatSessionBadge,
  getSessionHealthLevel,
  DIFF_EXCLUDE_PATHSPECS,
  capDiffOutput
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

  // Data/log dump guard blocks >100KB unranged dumps, allows small json and ranged reads
  assert.equal(checkReadFileQuota({ Path: '/repo/dump.sql' }, () => 150 * 1024).decision, 'deny');
  assert.equal(checkReadFileQuota({ Path: '/repo/dump.sql', StartLine: 1, EndLine: 100 }, () => 150 * 1024).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/package.json' }, () => 5 * 1024).decision, 'allow');
  assert.equal(checkReadFileQuota({ Path: '/repo/app.js' }, () => 150 * 1024).decision, 'allow');
});

test('hooks/quota-guard.js outputs explicit decision:allow for permitted reads and deny for blocked files', () => {
  const hookPath = path.join(__dirname, '..', 'hooks', 'quota-guard.js');

  const allowRes = cp.spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify({ toolCall: { args: { Path: path.join(__dirname, '..', 'package.json') } } }),
    encoding: 'utf-8'
  });
  assert.equal(allowRes.status, 0);
  assert.deepEqual(JSON.parse(allowRes.stdout), { decision: 'allow' });

  const denyRes = cp.spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify({ toolCall: { args: { Path: '/repo/package-lock.json' } } }),
    encoding: 'utf-8'
  });
  assert.equal(denyRes.status, 0);
  const denyPayload = JSON.parse(denyRes.stdout);
  assert.equal(denyPayload.decision, 'deny');
  assert.ok(denyPayload.reason.includes('Lockfile'));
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
  assert.ok(coldWatch.userMarkdown && coldWatch.userMarkdown.includes('Idle Cache Alert'));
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
  assert.ok(warnOnly.userMarkdown && warnOnly.userMarkdown.includes('Idle Cache Alert'));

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

test('evaluateWatchdog warns once per tier, uses real context tokens, and detects cache drops', () => {
  const low = evaluateWatchdog({ transcriptPath: 't.jsonl', invocationNum: 5 }, { lastTier: 0 }, () => 100 * 1024);
  assert.equal(low.userMarkdown, null);
  assert.equal(low.nextState.lastTier, 0);

  const tier1 = evaluateWatchdog({ transcriptPath: 't.jsonl', invocationNum: 12 }, { lastTier: 0 }, () => 600 * 1024);
  assert.ok(tier1.userMarkdown && tier1.userMarkdown.includes('/compact'));
  assert.equal(tier1.nextState.lastTier, 1);

  const repeat1 = evaluateWatchdog({ transcriptPath: 't.jsonl', invocationNum: 13 }, tier1.nextState, () => 700 * 1024);
  assert.equal(repeat1.userMarkdown, null);

  const tier2 = evaluateWatchdog({ transcriptPath: 't.jsonl', invocationNum: 18 }, tier1.nextState, () => 1200 * 1024);
  assert.ok(tier2.userMarkdown && tier2.userMarkdown.includes('High'));
  assert.equal(tier2.nextState.lastTier, 2);

  // Cache drop warning fires once when hit rate < 35% on >=20k context after turn 3
  const cacheDrop = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 4 },
    { lastTier: 0, cacheDropWarned: false },
    () => 80 * 1024,
    { metrics: { fileSizeBytes: 80 * 1024, lastContextTokens: 45000, lastCacheHitRate: 0.15 } }
  );
  assert.ok(cacheDrop.userMarkdown && cacheDrop.userMarkdown.includes('Cache Watchdog'));
  assert.equal(cacheDrop.nextState.cacheDropWarned, true);

  const cacheDropRepeat = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 5 },
    cacheDrop.nextState,
    () => 90 * 1024,
    { metrics: { fileSizeBytes: 90 * 1024, lastContextTokens: 48000, lastCacheHitRate: 0.10 } }
  );
  assert.equal(cacheDropRepeat.userMarkdown, null);

  // Suggests compact/ultra when running full in heavy session
  const withModeHint = evaluateWatchdog(
    { transcriptPath: 't.jsonl', invocationNum: 12 },
    { lastTier: 0 },
    () => 600 * 1024,
    { activeIntensity: 'full' }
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
