'use strict';

const { estimateSavings } = require('./modes');

const REPO_URL = 'https://github.com/Davissss2/Antigravity-Caveman-';

// Public reference API pricing ($ per 1M tokens) used for transparent API-equivalent estimates.
const PRICING_PROFILES = [
  { id: 'claude-opus',   match: /opus/i,                label: 'Opus-class ($15/$1.50/$75)',       input: 15.0, cacheRead: 1.50,  output: 75.0 },
  { id: 'claude-sonnet', match: /sonnet/i,              label: 'Sonnet-class ($3/$0.30/$15)',      input: 3.0,  cacheRead: 0.30,  output: 15.0 },
  { id: 'claude-haiku',  match: /haiku/i,               label: 'Haiku-class ($0.80/$0.08/$4)',     input: 0.80, cacheRead: 0.08,  output: 4.0  },
  { id: 'gemini-flash',  match: /flash/i,               label: 'Flash-class ($0.30/$0.03/$2.50)',  input: 0.30, cacheRead: 0.03,  output: 2.50 },
  { id: 'gemini-pro',    match: /gemini|neon|pro/i,     label: 'Pro-class ($1.25/$0.125/$10)',     input: 1.25, cacheRead: 0.125, output: 10.0 },
  { id: 'gpt-frontier',  match: /gpt|o1|o3|o4/i,        label: 'GPT-class ($2.50/$0.25/$10)',      input: 2.50, cacheRead: 0.25,  output: 10.0 },
  { id: 'frontier-ref',  match: /.*/,                   label: 'Frontier ref ($3/$0.30/$15)',      input: 3.0,  cacheRead: 0.30,  output: 15.0 }
];

function resolvePricingProfile(modelName) {
  const name = String(modelName || '').trim();
  if (name && name.toLowerCase() !== 'unknown') {
    for (const profile of PRICING_PROFILES) {
      if (profile.id !== 'frontier-ref' && profile.match.test(name)) {
        return {
          id: profile.id,
          label: profile.label,
          input: profile.input,
          cacheRead: profile.cacheRead,
          output: profile.output
        };
      }
    }
  }
  const fallback = PRICING_PROFILES[PRICING_PROFILES.length - 1];
  return {
    id: fallback.id,
    label: fallback.label,
    input: fallback.input,
    cacheRead: fallback.cacheRead,
    output: fallback.output
  };
}

function estimateCostMetrics(opts = {}) {
  const inputTokens = Math.max(0, Number(opts.inputTokens || 0));
  const cacheReadTokens = Math.max(0, Number(opts.cacheReadTokens || 0));
  const outputTokens = Math.max(0, Number(opts.outputTokens || 0));
  const mode = opts.mode || 'off';
  const pricing = resolvePricingProfile(opts.model);

  const outputSavings = estimateSavings(outputTokens, mode);
  const outputSavedTokens = outputSavings.estSaved;

  const actualInputUsd = (inputTokens / 1e6) * pricing.input;
  const actualCacheUsd = (cacheReadTokens / 1e6) * pricing.cacheRead;
  const actualOutputUsd = (outputTokens / 1e6) * pricing.output;
  const estimatedSpendUsd = actualInputUsd + actualCacheUsd + actualOutputUsd;

  const outputSavedUsd = (outputSavedTokens / 1e6) * pricing.output;
  const cacheSavedUsd = (cacheReadTokens / 1e6) * Math.max(0, pricing.input - pricing.cacheRead);
  const totalSavedUsd = outputSavedUsd + cacheSavedUsd;

  const unoptimizedUsd = estimatedSpendUsd + totalSavedUsd;
  const combinedSavingsPct = unoptimizedUsd > 0
    ? Math.min(99, Math.round((totalSavedUsd / unoptimizedUsd) * 100))
    : 0;

  return {
    pricing,
    outputSavingsRatio: outputSavings.ratio,
    outputSavedTokens,
    outputSavedUsd,
    cacheSavedUsd,
    totalSavedUsd,
    estimatedSpendUsd,
    combinedSavingsPct
  };
}

function formatUsd(amount) {
  const val = Number(amount || 0);
  if (!Number.isFinite(val) || val <= 0) return '$0.00';
  if (val < 0.01) return '<$0.01';
  if (val >= 100) return `$${val.toFixed(0)}`;
  return `$${val.toFixed(2)}`;
}

function formatCompactTokens(tokens) {
  const n = Math.max(0, Number(tokens || 0));
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

function buildSavingsCardMarkdown(opts = {}) {
  const mode = opts.mode || 'off';
  const agg = opts.agg7d || null;
  const session = opts.sessionStats || null;
  const repoUrl = opts.repoUrl || REPO_URL;

  const use7d = Boolean(agg && (agg.sessionsCount > 0 || agg.totalTurns > 0));
  const scopeLabel = use7d ? `Last 7 days (${agg.sessionsCount} sessions, ${agg.totalTurns} turns)` : 'Current session';

  const metricsSource = use7d
    ? {
        inputTokens: agg.inputTokens,
        cacheReadTokens: agg.cacheReadTokens,
        outputTokens: agg.outputTokens,
        totalInputTokens: agg.totalInputTokens,
        cacheHitRate: agg.cacheHitRate,
        model: session ? session.model : 'unknown'
      }
    : {
        inputTokens: session ? session.inputTokens : 0,
        cacheReadTokens: session ? session.cacheReadTokens : 0,
        outputTokens: session ? session.outputTokens : 0,
        totalInputTokens: session ? session.totalInputTokens : 0,
        cacheHitRate: session ? session.cacheHitRate : 0,
        model: session ? session.model : 'unknown'
      };

  const cost = opts.costMetrics || estimateCostMetrics({
    inputTokens: metricsSource.inputTokens,
    cacheReadTokens: metricsSource.cacheReadTokens,
    outputTokens: metricsSource.outputTokens,
    mode,
    model: metricsSource.model
  });

  const cacheHitStr = metricsSource.totalInputTokens > 0
    ? `${(metricsSource.cacheHitRate * 100).toFixed(1)}%`
    : 'N/A';

  const lines = [
    `🦖 **Antigravity Caveman** — ${scopeLabel}`,
    `- Mode: \`${mode}\` | Prompt Cache Hit: **${cacheHitStr}**`,
    `- Output tokens saved: **~${formatCompactTokens(cost.outputSavedTokens)}** (${Math.round(cost.outputSavingsRatio * 100)}% output cut)`,
    `- Est. API-equiv. saved: **${formatUsd(cost.totalSavedUsd)}** (${formatUsd(cost.outputSavedUsd)} output + ${formatUsd(cost.cacheSavedUsd)} cache)`,
    `- Track & cut AI quota burn: ${repoUrl}`
  ];

  return lines.join('\n');
}

module.exports = {
  REPO_URL,
  PRICING_PROFILES,
  resolvePricingProfile,
  estimateCostMetrics,
  formatUsd,
  formatCompactTokens,
  buildSavingsCardMarkdown
};
