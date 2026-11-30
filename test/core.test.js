'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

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
  estimateSavings
} = require('../lib/core');

test('buildCavemanBlock includes markers and valid intensity', () => {
  for (const level of Object.keys(INTENSITIES)) {
    const block = buildCavemanBlock(level);
    assert.ok(block.startsWith(CAVEMAN_START));
    assert.ok(block.endsWith(CAVEMAN_END));
    assert.equal(parseIntensity(block), level);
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
