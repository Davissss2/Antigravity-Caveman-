'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CAVEMAN_START,
  CAVEMAN_END,
  INTENSITIES,
  buildCavemanBlock,
  upsertCavemanBlock,
  removeCavemanBlock,
  parseIntensity,
  isCompressibleFile,
  parseSessionLog,
  estimateSavings,
  checkReadFileQuota,
  evaluateWatchdog,
  auditAntigravityOverhead,
  DEFAULT_PLUGIN_CONFIG,
  loadPluginConfig,
  formatSessionBadge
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

test('parseSessionLog handles Claude and Antigravity JSONL entries and malformed lines', () => {
  const raw = [
    'not-valid-json',
    JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-4-5', usage: { output_tokens: 200, cache_read_input_tokens: 1000 } } }),
    JSON.stringify({ role: 'assistant', model: 'gemini-2.5-pro', usage: { outputTokens: 150, cacheReadInputTokens: 500 } })
  ].join('\n');

  const stats = parseSessionLog(raw);
  assert.equal(stats.turns, 2);
  assert.equal(stats.outputTokens, 350);
  assert.equal(stats.cacheReadTokens, 1500);
  assert.equal(stats.model, 'gemini-2.5-pro');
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

test('formatSessionBadge formats compact token estimate only above threshold', () => {
  assert.equal(formatSessionBadge(10 * 1024), '');
  assert.equal(formatSessionBadge(450 * 1024), ' · ~100k');
});

test('evaluateWatchdog warns once per tier and stays silent below thresholds', () => {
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
});

test('auditAntigravityOverhead detects heavy rules, duplicate skills, and slow Python hooks', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-audit-'));
  try {
    fs.mkdirSync(path.join(tmp, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'rules', 'bloated.md'), 'x'.repeat(12000));

    fs.mkdirSync(path.join(tmp, 'skills', 'dup-skill'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'skills', 'dup-skill', 'SKILL.md'), '# Skill');

    const pluginDir = path.join(tmp, 'plugins', 'slow-plugin');
    fs.mkdirSync(path.join(pluginDir, 'skills', 'dup-skill'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'skills', 'dup-skill', 'SKILL.md'), '# Skill');
    fs.writeFileSync(path.join(pluginDir, 'hooks.json'), JSON.stringify({
      slow: {
        PreInvocation: [{ type: 'command', command: 'py -3 hook.py' }]
      }
    }));

    const report = auditAntigravityOverhead({ configDir: tmp });
    assert.ok(report.totalRuleTokens >= 3000);
    assert.equal(report.duplicateSkills.length, 1);
    assert.equal(report.duplicateSkills[0].name, 'dup-skill');
    assert.equal(report.slowHooks.length, 1);
    assert.ok(report.warnings.length >= 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
