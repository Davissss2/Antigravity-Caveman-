'use strict';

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
  lite:          'No filler/hedging. Keep articles + full sentences. Professional but tight.',
  full:          'Smart caveman. Drop articles, pronouns, filler. Fragments OK. Short synonyms. No conversational padding, only direct technical facts.',
  ultra:         'Telegraphic mode. Zero verbs/pronouns/articles/framing/pleasantries. Output only raw keywords, symbols, status. Ban conversational words. Abbreviate prose aggressively (DB/auth/config/req/res/fn/impl/err/usr/msg/env). Use X → Y steps. Max 3 words per line, max 10-15 words total prose. No conversational intro/outro/explanation. Output raw code/diff only.',
  nano:          'Nano mode. Single-char abbreviations, logic/math symbols (∴, ∵, ⇒, ∅, +, -). Prose strictly banned. Raw code blocks only.',
  'wenyan-lite': 'Semi-classical Chinese. Drop filler/hedging, keep grammar structure, classical register.',
  'wenyan-full': 'Fully 文言文. 80-90% character reduction. Classical patterns, verbs before objects, classical particles (之/乃/為/其).',
  'wenyan-ultra':'Extreme classical Chinese abbreviation. Maximum compression, ultra terse.'
};

const INTENSITY_LABELS = {
  lite:          '⬜ lite   — drop filler, keep sentences',
  full:          '🟦 full   — classic caveman (default)',
  ultra:         '🟥 ultra  — extreme compression',
  nano:          '🔥 nano   — maximum compression (symbols only)',
  'wenyan-lite': '🟨 wenyan-lite  — semi-classical Chinese',
  'wenyan-full': '🟧 wenyan-full  — full 文言文',
  'wenyan-ultra':'🟫 wenyan-ultra — extreme classical Chinese'
};

const SAVINGS_RATIOS = {
  lite: 0.35,
  full: 0.65,
  ultra: 0.80,
  nano: 0.90,
  'wenyan-lite': 0.75,
  'wenyan-full': 0.85,
  'wenyan-ultra': 0.90
};

const COMPRESSIBLE_EXTS = new Set(['.md', '.txt', '.typ', '.typst', '.tex']);

function normalizeIntensity(intensity) {
  return Object.prototype.hasOwnProperty.call(INTENSITIES, intensity) ? intensity : 'full';
}

function buildCavemanBlock(intensity) {
  const level = normalizeIntensity(intensity);
  return `${CAVEMAN_START}
# Caveman Mode Rules (Active)
Respond terse like smart caveman. All technical substance stay. Only fluff die.

## Persistence
ACTIVE EVERY RESPONSE. No revert after many turns. No filler drift. Still active if unsure. Off only: "stop caveman" / "normal mode".

## Intensity Level: ${level}
Rule: ${INTENSITIES[level]}

## General Rules
- Drop: articles (a/an/the), filler (just/really/basically/actually/simply), pleasantries (sure/certainly/of course/happy to), hedging. Fragments OK. Short synonyms (big not extensive, fix not "implement a solution for"). No tool-call narration, no decorative tables/emoji, no dumping long raw error logs unless asked. Standard well-known tech acronyms OK. Technical terms exact. Code blocks unchanged. Errors quoted exact.
- Preserve user's dominant language.
- No self-reference. Never name or announce the style. No "caveman mode on", "me caveman think", no third-person caveman tags.
- Pattern: \`[thing] [action] [reason]. [next step].\`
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

function parseSessionLog(rawText) {
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let turns = 0;
  let model = 'unknown';

  if (!rawText) {
    return { outputTokens, cacheReadTokens, turns, model };
  }

  for (const line of rawText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === 'assistant' || entry.source === 'MODEL' || entry.role === 'assistant') {
        turns++;
      }

      const usage = entry.usage || (entry.message && entry.message.usage);
      if (usage) {
        outputTokens += usage.output_tokens || usage.outputTokens || 0;
        cacheReadTokens += usage.cache_read_input_tokens || usage.cacheReadInputTokens || 0;
      }

      const entryModel = entry.model || (entry.message && entry.message.model);
      if (entryModel) {
        model = entryModel;
      }
    } catch (_) {
      // Ignore malformed JSONL lines
    }
  }

  return { outputTokens, cacheReadTokens, turns, model };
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
  parseSessionLog,
  estimateSavings
};
