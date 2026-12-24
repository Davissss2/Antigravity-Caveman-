'use strict';

const { estimateSavings } = require('./modes');

const REPO_URL = 'https://github.com/Davissss2/Antigravity-Caveman-';

// Public reference API pricing ($ per 1M tokens) used for transparent API-equivalent estimates.
const PRICING_PROFILES = [
  { id: 'claude-opus',   match: /opus/i,                                     label: 'Opus-class ($5/$0.50/$25)',       input: 5.0,  cacheRead: 0.50,  cacheWrite: 6.25, output: 25.0 },
  { id: 'claude-sonnet', match: /sonnet/i,                                   label: 'Sonnet-class ($3/$0.30/$15)',     input: 3.0,  cacheRead: 0.30,  cacheWrite: 3.75, output: 15.0 },
  { id: 'claude-haiku',  match: /haiku/i,                                    label: 'Haiku-class ($0.80/$0.08/$4)',    input: 0.80, cacheRead: 0.08,  cacheWrite: 1.00, output: 4.0  },
  { id: 'gpt-frontier',  match: /gpt|codex|\bo[134](?:[-.\s]|$)/i,           label: 'GPT-class ($2.50/$0.25/$10)',     input: 2.50, cacheRead: 0.25,  cacheWrite: 2.50, output: 10.0 },
  { id: 'deepseek',          match: /deepseek/i,                     label: 'DeepSeek ($0.27/$0.07/$1.10)',     input: 0.27, cacheRead: 0.07,  cacheWrite: 0.27, output: 1.10 },
  { id: 'gemini-4-neon',     match: /neon|carbon|orchestrator/i,     label: 'Neon-class ($3/$0.15/$15)',        input: 3.00, cacheRead: 0.15,  cacheWrite: 3.00, output: 15.0 },
  { id: 'gemini-4-hydrogen', match: /hydrogen/i,                     label: 'Hydrogen-class ($1.50/$0.075/$7.50)', input: 1.50, cacheRead: 0.075, cacheWrite: 1.50, output: 7.50 },
  { id: 'gemini-flash',      match: /flash|helium/i,                 label: 'Flash-class ($0.30/$0.03/$2.50)',  input: 0.30, cacheRead: 0.03,  cacheWrite: 0.30, output: 2.50 },
  { id: 'gemini-pro',        match: /gemini|\bpro\b/i,               label: 'Pro-class ($1.25/$0.125/$10)',     input: 1.25, cacheRead: 0.125, cacheWrite: 1.25, output: 10.0 },
  { id: 'frontier-ref',  match: /.*/,                                        label: 'Frontier ref ($3/$0.30/$15)',     input: 3.0,  cacheRead: 0.30,  cacheWrite: 3.75, output: 15.0 }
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
          cacheWrite: profile.cacheWrite,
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
    cacheWrite: fallback.cacheWrite,
    output: fallback.output
  };
}

function estimateCostMetrics(opts = {}) {
  const inputTokens = Math.max(0, Number(opts.inputTokens || 0));
  const cacheReadTokens = Math.max(0, Number(opts.cacheReadTokens || 0));
  const cacheWriteTokens = Math.max(0, Number(opts.cacheWriteTokens || 0));
  const outputTokens = Math.max(0, Number(opts.outputTokens || 0));
  const mode = opts.mode || 'off';
  const pricing = resolvePricingProfile(opts.model);

  const outputSavings = estimateSavings(outputTokens, mode);
  const outputSavedTokens = outputSavings.estSaved;

  const actualInputUsd = (inputTokens / 1e6) * pricing.input;
  const actualCacheUsd = (cacheReadTokens / 1e6) * pricing.cacheRead;
  const cacheWriteRate = typeof pricing.cacheWrite === 'number' ? pricing.cacheWrite : pricing.input;
  const actualCacheWriteUsd = (cacheWriteTokens / 1e6) * cacheWriteRate;
  const actualOutputUsd = (outputTokens / 1e6) * pricing.output;
  const estimatedSpendUsd = actualInputUsd + actualCacheUsd + actualCacheWriteUsd + actualOutputUsd;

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
    actualInputUsd: actualInputUsd + actualCacheWriteUsd,
    actualCacheReadUsd: actualCacheUsd,
    actualOutputUsd,
    combinedSavingsPct
  };
}

function estimateAggregateCostMetrics(agg, mode = 'off', fallbackModel = 'unknown') {
  if (!agg || typeof agg !== 'object') {
    return estimateCostMetrics({ mode, model: fallbackModel });
  }
  const models = Array.isArray(agg.byModel) && agg.byModel.length > 0 ? agg.byModel : null;
  if (!models) {
    const single = estimateCostMetrics({
      inputTokens: agg.inputTokens,
      cacheReadTokens: agg.cacheReadTokens,
      cacheWriteTokens: agg.cacheWriteTokens,
      outputTokens: agg.outputTokens,
      mode,
      model: fallbackModel
    });
    return { ...single, modelBreakdown: [] };
  }

  let outputSavedTokens = 0;
  let outputSavedUsd = 0;
  let cacheSavedUsd = 0;
  let estimatedSpendUsd = 0;
  let actualInputUsd = 0;
  let actualCacheReadUsd = 0;
  let actualOutputUsd = 0;
  let outputSavingsRatio = 0;
  const modelBreakdown = [];

  for (const m of models) {
    const item = estimateCostMetrics({
      inputTokens: m.inputTokens,
      cacheReadTokens: m.cacheReadTokens,
      cacheWriteTokens: m.cacheWriteTokens,
      outputTokens: m.outputTokens,
      mode,
      model: m.model !== 'unknown' ? m.model : fallbackModel
    });
    outputSavedTokens += item.outputSavedTokens;
    outputSavedUsd += item.outputSavedUsd;
    cacheSavedUsd += item.cacheSavedUsd;
    estimatedSpendUsd += item.estimatedSpendUsd;
    actualInputUsd += item.actualInputUsd;
    actualCacheReadUsd += item.actualCacheReadUsd;
    actualOutputUsd += item.actualOutputUsd;
    outputSavingsRatio = item.outputSavingsRatio;
    modelBreakdown.push({
      model: m.model,
      profileId: item.pricing.id,
      pricingLabel: item.pricing.label,
      sessions: m.sessions || 0,
      turns: m.turns || 0,
      cacheHitRate: m.cacheHitRate || 0,
      outputTokens: m.outputTokens || 0,
      totalSavedUsd: item.totalSavedUsd,
      estimatedSpendUsd: item.estimatedSpendUsd
    });
  }

  modelBreakdown.sort((a, b) => (b.totalSavedUsd - a.totalSavedUsd) || (b.turns - a.turns));
  const totalSavedUsd = outputSavedUsd + cacheSavedUsd;
  const unoptimizedUsd = estimatedSpendUsd + totalSavedUsd;
  const combinedSavingsPct = unoptimizedUsd > 0
    ? Math.min(99, Math.round((totalSavedUsd / unoptimizedUsd) * 100))
    : 0;

  const uniqueProfiles = new Set(modelBreakdown.map((m) => m.profileId));
  const pricing = uniqueProfiles.size === 1
    ? resolvePricingProfile(models[0].model !== 'unknown' ? models[0].model : fallbackModel)
    : { id: 'per-model', label: `Per-model weighted (${uniqueProfiles.size} tiers)` };

  return {
    pricing,
    outputSavingsRatio,
    outputSavedTokens,
    outputSavedUsd,
    cacheSavedUsd,
    totalSavedUsd,
    estimatedSpendUsd,
    actualInputUsd,
    actualCacheReadUsd,
    actualOutputUsd,
    combinedSavingsPct,
    modelBreakdown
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

  const rangeDays = Number(opts.rangeDays || 7);
  const use7d = Boolean(agg && (agg.sessionsCount > 0 || agg.totalTurns > 0));
  const scopeLabel = use7d
    ? `Last ${rangeDays === 1 ? '24h' : `${rangeDays} days`} (${agg.sessionsCount} sessions, ${agg.totalTurns} turns)`
    : 'Current session';

  const metricsSource = use7d
    ? {
        inputTokens: agg.inputTokens,
        cacheReadTokens: agg.cacheReadTokens,
        cacheWriteTokens: agg.cacheWriteTokens || 0,
        outputTokens: agg.outputTokens,
        totalInputTokens: agg.totalInputTokens,
        cacheHitRate: agg.cacheHitRate,
        model: session ? session.model : 'unknown'
      }
    : {
        inputTokens: session ? session.inputTokens : 0,
        cacheReadTokens: session ? session.cacheReadTokens : 0,
        cacheWriteTokens: session ? (session.cacheWriteTokens || 0) : 0,
        outputTokens: session ? session.outputTokens : 0,
        totalInputTokens: session ? session.totalInputTokens : 0,
        cacheHitRate: session ? session.cacheHitRate : 0,
        model: session ? session.model : 'unknown'
      };

  const cost = opts.costMetrics || (use7d
    ? estimateAggregateCostMetrics(agg, mode, metricsSource.model)
    : estimateCostMetrics({
        inputTokens: metricsSource.inputTokens,
        cacheReadTokens: metricsSource.cacheReadTokens,
        cacheWriteTokens: metricsSource.cacheWriteTokens,
        outputTokens: metricsSource.outputTokens,
        mode,
        model: metricsSource.model
      }));

  const cacheHitStr = metricsSource.totalInputTokens > 0
    ? `${(metricsSource.cacheHitRate * 100).toFixed(1)}%`
    : 'N/A';

  const lines = [
    `🦖 **Antigravity Caveman** — ${scopeLabel}`,
    `- Mode: \`${mode}\` | Prompt Cache Hit: **${cacheHitStr}**`,
    `- Output tokens saved: **~${formatCompactTokens(cost.outputSavedTokens)}** (${Math.round(cost.outputSavingsRatio * 100)}% output cut)`,
    `- Est. API-equiv. saved: **${formatUsd(cost.totalSavedUsd)}** (${formatUsd(cost.outputSavedUsd)} output + ${formatUsd(cost.cacheSavedUsd)} cache)`
  ];

  const guardStats = opts.guardStats || null;
  const blocked = guardStats ? Number(guardStats.blockedCount || 0) : 0;
  const clamped = guardStats ? Number(guardStats.clampedCount || 0) : 0;
  if (guardStats && (blocked > 0 || clamped > 0)) {
    const headline = blocked > 0
      ? `Quota Guard blocked: **${blocked}** heavy reads${clamped > 0 ? ` (+${clamped} clamped)` : ''}`
      : `Quota Guard clamped: **${clamped}** heavy reads`;
    lines.push(`- ${headline} (~${formatCompactTokens(guardStats.estTokensAvoided)} tok avoided)`);
  }

  lines.push(`- Track & cut AI quota burn: ${repoUrl}`);

  return lines.join('\n');
}

module.exports = {
  REPO_URL,
  PRICING_PROFILES,
  resolvePricingProfile,
  estimateCostMetrics,
  estimateAggregateCostMetrics,
  formatUsd,
  formatCompactTokens,
  buildSavingsCardMarkdown
};
