'use strict';

const { formatUsd, formatCompactTokens, REPO_URL } = require('./savings');

let cachedPkgVersion = '';
function getDefaultVersion() {
  if (cachedPkgVersion) return cachedPkgVersion;
  try {
    cachedPkgVersion = require('../package.json').version || 'dev';
  } catch (_) {
    cachedPkgVersion = 'dev';
  }
  return cachedPkgVersion;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildDailyChartSvg(daily = []) {
  if (!Array.isArray(daily) || daily.length === 0) {
    return '<div class="empty-chart">No multi-day Antigravity sessions logged yet. Start chatting to populate telemetry.</div>';
  }

  const width = 560;
  const height = 148;
  const padX = 24;
  const padTop = 18;
  const padBottom = 26;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const maxTurns = Math.max(1, ...daily.map((d) => Number(d.turns || 0)));
  const slotW = plotW / daily.length;
  const barW = Math.min(38, Math.max(6, slotW * 0.56));
  const labelStride = daily.length > 14 ? 5 : (daily.length > 8 ? 2 : 1);

  const bars = [];
  const linePoints = [];

  daily.forEach((d, idx) => {
    const turns = Number(d.turns || 0);
    const hitPct = Math.round(Number(d.cacheHitRate || 0) * 100);
    const barH = turns > 0 ? Math.max(6, Math.round((turns / maxTurns) * plotH)) : 3;
    const cx = padX + idx * slotW + slotW / 2;
    const x = cx - barW / 2;
    const y = padTop + (plotH - barH);

    const fill = turns === 0
      ? 'rgba(148, 163, 184, 0.16)'
      : hitPct >= 85
        ? '#10b981'
        : hitPct >= 65
          ? '#f59e0b'
          : '#ef4444';

    const label = escapeHtml(String(d.date || '').slice(5));
    const showAxis = (idx % labelStride === 0) || idx === daily.length - 1;
    const showVal = turns > 0 && daily.length <= 14;
    const title = escapeHtml(`${d.date}: ${turns} turns, ${hitPct}% cache hit, ${formatCompactTokens(d.outputTokens)} output tok`);

    bars.push(
      `<g>`,
      `<title>${title}</title>`,
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="4" fill="${fill}" opacity="0.88" />`,
      showVal
        ? `<text x="${cx.toFixed(1)}" y="${Math.max(12, y - 5).toFixed(1)}" text-anchor="middle" class="chart-val">${turns}</text>`
        : '',
      showAxis
        ? `<text x="${cx.toFixed(1)}" y="${(height - 8).toFixed(1)}" text-anchor="middle" class="chart-axis">${label}</text>`
        : '',
      `</g>`
    );

    if (turns > 0) {
      const py = padTop + plotH - (Math.min(100, Math.max(0, hitPct)) / 100) * plotH;
      linePoints.push(`${cx.toFixed(1)},${py.toFixed(1)}`);
    }
  });

  const polyline = linePoints.length >= 2
    ? `<polyline fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${linePoints.join(' ')}" />`
    : '';

  return `<svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Turns and cache hit rate trend">
    <line x1="${padX}" y1="${padTop + plotH}" x2="${width - padX}" y2="${padTop + plotH}" stroke="rgba(148,163,184,0.22)" stroke-width="1" />
    ${bars.join('')}
    ${polyline}
  </svg>`;
}

function buildForensicsRows(drops) {
  if (!drops || !drops.dropCount) {
    return `<div class="forensics-clean">
      <span class="dot dot-ok"></span>
      <span>Zero cache drops detected in current session — optimal Prompt Cache prefix hygiene.</span>
    </div>`;
  }

  const labels = {
    idleTtl: 'Idle TTL (>3m)',
    modelSwitch: 'Model switch',
    mediaImage: 'Image / media read',
    asyncSystem: 'Async / system msg',
    compaction: 'Compaction / shrink',
    other: 'Other prefix shift'
  };

  const total = Math.max(1, Number(drops.totalDropUncachedTokens || 0));
  const items = Object.entries(drops.causes || {})
    .filter(([, v]) => v && v.count > 0)
    .sort((a, b) => (b[1].uncachedTokens || 0) - (a[1].uncachedTokens || 0));

  return items.map(([key, v]) => {
    const pct = Math.min(100, Math.max(6, Math.round(((v.uncachedTokens || 0) / total) * 100)));
    return `<div class="forensics-row">
      <div class="forensics-meta">
        <span>${escapeHtml(labels[key] || key)}</span>
        <span class="mono">${v.count}x · ~${escapeHtml(formatCompactTokens(v.uncachedTokens))} uncached</span>
      </div>
      <div class="bar-track"><div class="bar-fill bar-warn" style="width:${pct}%"></div></div>
    </div>`;
  }).join('');
}

function buildModelBreakdownHtml(modelBreakdown) {
  if (!Array.isArray(modelBreakdown) || modelBreakdown.length === 0) {
    return '<div class="empty-chart">No per-model session breakdown yet.</div>';
  }
  return modelBreakdown.slice(0, 5).map((m) => {
    const hitPct = `${Math.round(Number(m.cacheHitRate || 0) * 100)}%`;
    return `<div class="list-row">
      <div>
        <div class="mono row-main">${escapeHtml(m.model)}</div>
        <div class="muted">${m.sessions} sess · ${m.turns} turns · ${hitPct} cache</div>
      </div>
      <div class="mono tone-ok row-val">${escapeHtml(formatUsd(m.totalSavedUsd))}</div>
    </div>`;
  }).join('');
}

function buildBurnSplitHtml(primaryCost, opts = {}) {
  const inputUsd = Math.max(0, Number((primaryCost && primaryCost.actualInputUsd) || 0));
  const cacheUsd = Math.max(0, Number((primaryCost && primaryCost.actualCacheReadUsd) || 0));
  const outputUsd = Math.max(0, Number((primaryCost && primaryCost.actualOutputUsd) || 0));
  const total = inputUsd + cacheUsd + outputUsd;
  if (total <= 0) {
    return '<div class="empty-chart">Send a few turns to inspect where quota is actually spent (Uncached Input vs Cache vs Output).</div>';
  }
  const inPct = Math.round((inputUsd / total) * 100);
  const cachePct = Math.round((cacheUsd / total) * 100);
  const outPct = Math.max(0, 100 - inPct - cachePct);

  let advice = 'Optimal balance — Prompt Cache healthy and output compressed.';
  let actionBtn = '';
  if (opts.isCold || Number(opts.ctxTokens || 0) >= 150000) {
    advice = opts.isCold
      ? 'Active session cache is COLD — start a fresh chat instead of re-paying uncached context.'
      : 'Context >150k tokens — copy a Fresh-Chat Handoff or run /compact before the next phase.';
    actionBtn = '<button class="btn btn-primary" data-action="runCommand" data-command="caveman.copyHandoff">Copy Handoff</button>';
  } else if (inPct >= 55) {
    advice = `${inPct}% of spend is uncached input — avoid mid-chat model switches, direct images, or >4m idle pauses.`;
    if (opts.coldCacheAction === 'off') {
      actionBtn = '<button class="btn" data-action="runCommand" data-command="caveman.configureColdCache">Set Cold-Cache Warn</button>';
    }
  } else if (outPct >= 45 && ['off', 'lite', 'full'].includes(opts.activeMode || 'off')) {
    advice = `${outPct}% of spend is output tokens — switch to compact/ultra for an immediate cut.`;
    actionBtn = '<button class="btn btn-primary" data-action="switchIntensity" data-mode="compact">Switch to compact</button>';
  } else if (opts.overhead && Number(opts.overhead.heavyRulesCount || 0) > 0) {
    advice = `${opts.overhead.heavyRulesCount} heavy always-on rule file(s) add fixed input every turn.`;
    actionBtn = '<button class="btn" data-action="runCommand" data-command="caveman.compressHeavyRules">Compress Rules</button>';
  }

  return `<div class="split-bar" role="img" aria-label="Spend split: ${inPct}% uncached input, ${cachePct}% cache read, ${outPct}% output">
      <div class="split-seg split-in" style="width:${inPct}%" title="Uncached input: ${escapeHtml(formatUsd(inputUsd))} (${inPct}%)"></div>
      <div class="split-seg split-cache" style="width:${cachePct}%" title="Cache read: ${escapeHtml(formatUsd(cacheUsd))} (${cachePct}%)"></div>
      <div class="split-seg split-out" style="width:${outPct}%" title="Output: ${escapeHtml(formatUsd(outputUsd))} (${outPct}%)"></div>
    </div>
    <div class="split-legend">
      <span><i class="dot dot-warn"></i> Uncached Input <strong>${inPct}%</strong> (${escapeHtml(formatUsd(inputUsd))})</span>
      <span><i class="dot dot-cyan"></i> Cache Read <strong>${cachePct}%</strong> (${escapeHtml(formatUsd(cacheUsd))})</span>
      <span><i class="dot dot-accent"></i> Output <strong>${outPct}%</strong> (${escapeHtml(formatUsd(outputUsd))})</span>
    </div>
    <div class="advice-row">
      <span class="muted">${escapeHtml(advice)}</span>
      ${actionBtn}
    </div>`;
}

function buildOverheadSummaryHtml(overhead) {
  if (!overhead) {
    return '<div class="empty-chart">Run Overhead Audit to inspect always-on rules, skills, and MCPs.</div>';
  }
  const fixedPerTurn = Number(overhead.totalRuleTokens || 0) + Number(overhead.totalSkillTokens || 0);
  const warnCount = Array.isArray(overhead.warnings) ? overhead.warnings.length : 0;
  const warnTone = warnCount === 0 ? 'tone-ok' : (warnCount >= 3 ? 'tone-danger' : 'tone-warn');
  const warnList = warnCount > 0
    ? `<div class="warn-list">${overhead.warnings.slice(0, 3).map((w) => `<div class="warn-item">• ${escapeHtml(w)}</div>`).join('')}</div>`
    : '<div class="forensics-clean"><span class="dot dot-ok"></span><span>Clean fixed overhead — no bloated rules or duplicate skills.</span></div>';

  const quickFixes = [];
  if (Number(overhead.heavyRulesCount || 0) > 0) {
    quickFixes.push(`<button class="link-btn" data-action="runCommand" data-command="caveman.compressHeavyRules">Compress ${overhead.heavyRulesCount} Heavy Rule(s)</button>`);
  }
  if (Number(overhead.verboseSkillsCount || 0) > 0) {
    quickFixes.push(`<button class="link-btn" data-action="runCommand" data-command="caveman.trimSkillDescriptions">Trim ${overhead.verboseSkillsCount} Verbose Skill(s)</button>`);
  }
  const fixRow = quickFixes.length > 0
    ? `<div style="margin-top:8px;">${quickFixes.join(' · ')}</div>`
    : '';

  return `<div class="kv-grid" style="margin-bottom:10px;">
    <div class="kv"><span>Always-on rules</span><strong class="mono">~${escapeHtml(formatCompactTokens(overhead.totalRuleTokens))} tok</strong></div>
    <div class="kv"><span>Skill frontmatter</span><strong class="mono">~${escapeHtml(formatCompactTokens(overhead.totalSkillTokens))} tok (${overhead.skillsCount || 0})</strong></div>
    <div class="kv"><span>Fixed / turn</span><strong class="mono">~${escapeHtml(formatCompactTokens(fixedPerTurn))} tok</strong></div>
    <div class="kv"><span>MCPs / Findings</span><strong class="mono ${warnTone}">${overhead.mcpCount || 0} MCP · ${warnCount} warn</strong></div>
  </div>${warnList}${fixRow}`;
}

function buildGuardStatsHtml(guardStats) {
  const blocked = guardStats ? Number(guardStats.blockedCount || 0) : 0;
  const clamped = guardStats ? Number(guardStats.clampedCount || 0) : 0;
  if (!guardStats || (blocked === 0 && clamped === 0)) {
    return '<div class="muted" style="margin-top:4px;">0 heavy reads blocked/clamped yet</div>';
  }
  const cats = Object.entries(guardStats.byCategory || {})
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ');
  return `<div class="kpi-sub">${escapeHtml(cats || `${blocked + clamped} reads guarded`)}</div>`;
}

function buildRecentGuardHtml(guardStats) {
  const recent = guardStats && Array.isArray(guardStats.recent) ? guardStats.recent : [];
  if (recent.length === 0) {
    return '<div class="empty-chart">No recent Quota Guard interventions yet.</div>';
  }
  return recent.slice(-5).reverse().map((item) => {
    const file = String((item && item.file) || 'unknown');
    const category = String((item && item.category) || 'other');
    const action = item && item.action === 'clamp' ? 'clamp' : 'deny';
    const avoided = formatCompactTokens(item && item.estTokensAvoided);
    const badgeCls = action === 'clamp' ? 'badge-neutral' : 'badge-warn';
    const badgeLabel = action === 'clamp' ? 'CLAMP' : 'DENY';
    return `<div class="list-row">
      <div>
        <div class="mono row-main"><span class="badge ${badgeCls}" style="margin-right:6px;">${badgeLabel}</span>${escapeHtml(file)}</div>
        <div class="muted">${escapeHtml(category)} · ~${escapeHtml(avoided)} tok avoided</div>
      </div>
      <button class="link-btn" data-action="allowGuardPattern" data-pattern="${escapeHtml(file)}">Allow</button>
    </div>`;
  }).join('');
}

function buildDashboardBodyHtml(data = {}) {
  const version = escapeHtml(data.version || getDefaultVersion());
  const activeMode = data.activeMode || 'off';
  const isActive = activeMode !== 'off';
  const silentMode = Boolean(data.silentMode);
  const skillsPreset = escapeHtml(data.skillsPreset || 'core');
  const watchdogVerbosity = escapeHtml(silentMode ? 'silent' : (data.watchdogVerbosity || 'quiet'));
  const coldCacheAction = escapeHtml(data.coldCacheAction || 'off');
  const quotaGuardEnabled = data.quotaGuardEnabled !== false;
  const quotaGuardPdfTextFirst = data.quotaGuardPdfTextFirst !== false;
  const mcpEnabled = data.mcpEnabled !== false;
  const sessionMapEnabled = data.sessionMapEnabled !== false;
  const watchdogEnabled = data.watchdogEnabled !== false;
  const pluginInstalled = Boolean(data.pluginInstalled);
  const rangeDays = [1, 7, 30].includes(Number(data.rangeDays)) ? Number(data.rangeDays) : 7;
  const rangeLabel = rangeDays === 1 ? '24h' : `${rangeDays}d`;
  const session = data.sessionStats || null;
  const drops = data.drops || null;
  const agg = data.agg7d || null;
  const cost7d = data.cost7d || null;
  const costSession = data.costSession || null;
  const guardStats = data.guardStats || null;
  const overhead = data.overheadSummary || null;
  const isCold = Boolean(data.isCold);
  const idleMinutes = Number(data.idleMinutes || 0);

  const primaryCost = (agg && agg.sessionsCount > 0 && cost7d) ? cost7d : (costSession || {
    outputSavedTokens: 0,
    outputSavedUsd: 0,
    cacheSavedUsd: 0,
    totalSavedUsd: 0,
    combinedSavingsPct: 0,
    pricing: { label: 'Frontier ref ($3/$0.30/$15)' },
    modelBreakdown: []
  });
  const scopeTag = (agg && agg.sessionsCount > 0)
    ? `${rangeLabel} · ${agg.sessionsCount} sessions · ${agg.totalTurns} turns`
    : (session ? `Current · ${session.turns} turns` : 'No sessions yet');

  const cacheRate = (agg && agg.totalInputTokens > 0)
    ? agg.cacheHitRate
    : (session && session.totalInputTokens > 0 ? session.cacheHitRate : 0);
  const hasCacheData = Boolean((agg && agg.totalInputTokens > 0) || (session && session.totalInputTokens > 0));
  const cachePctNum = Math.round(cacheRate * 1000) / 10;
  const cachePctText = hasCacheData ? `${cachePctNum.toFixed(1)}%` : 'N/A';
  const cacheTone = !hasCacheData ? 'neutral' : (cachePctNum >= 85 ? 'ok' : (cachePctNum >= 65 ? 'warn' : 'danger'));

  const ctxTokens = session ? Number(session.lastContextTokens || 0) : 0;
  const ctxText = ctxTokens > 0 ? `~${formatCompactTokens(ctxTokens)}` : 'N/A';
  const ctxStatus = isCold
    ? `COLD · ${idleMinutes}m idle`
    : ctxTokens >= 220000
      ? 'CRITICAL (>220k)'
      : ctxTokens >= 110000
        ? 'HEAVY (>110k)'
        : ctxTokens > 0
          ? 'HEALTHY'
          : 'IDLE';
  const ctxTone = isCold || ctxTokens >= 220000
    ? 'danger'
    : ctxTokens >= 110000
      ? 'warn'
      : 'ok';

  const quickModes = ['lite', 'full', 'compact', 'ultra', 'nano'];
  const wenyanModes = ['wenyan-lite', 'wenyan-full', 'wenyan-ultra'];
  const isWenyanActive = wenyanModes.includes(activeMode);
  const wenyanSelect = `<select class="pill pill-select ${isWenyanActive ? 'pill-active' : ''}" data-action="switchIntensitySelect" aria-label="Classical Chinese modes">
    <option value="" ${!isWenyanActive ? 'selected' : ''}>wenyan ▾</option>
    ${wenyanModes.map((m) => `<option value="${escapeHtml(m)}" ${m === activeMode ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
  </select>`;
  const modeButtons = quickModes.map((m) => {
    const cls = m === activeMode ? 'pill pill-active' : 'pill';
    return `<button class="${cls}" data-action="switchIntensity" data-mode="${escapeHtml(m)}">${escapeHtml(m)}</button>`;
  }).join('') + wenyanSelect + `<button class="${!isActive ? 'pill pill-off-active' : 'pill pill-off'}" data-action="deactivate">off</button>`;

  const rangeButtons = [
    { days: 1, label: '24h' },
    { days: 7, label: '7d' },
    { days: 30, label: '30d' }
  ].map((r) => {
    const cls = r.days === rangeDays ? 'range-btn range-btn-active' : 'range-btn';
    return `<button class="${cls}" data-action="setRange" data-days="${r.days}">${r.label}</button>`;
  }).join('');

  const hooksBannerHtml = !pluginInstalled
    ? `<div class="banner-warn">
        <div>
          <strong>Native Quota Guard &amp; Watchdog Hooks are not installed yet.</strong>
          <div class="muted">Install once to auto-clamp/block huge lockfiles &amp; dumps, protect Prompt Cache, and enable live mid-chat intensity switching.</div>
        </div>
        <button class="btn btn-primary" data-action="runCommand" data-command="caveman.installPlugin">Install Hooks Now</button>
      </div>`
    : '';

  const sessionDetailHtml = session
    ? `<div class="kv-grid">
        <div class="kv"><span>Session</span><strong class="mono">${escapeHtml(data.sessionLabel || 'active')}</strong></div>
        <div class="kv"><span>Model</span><strong class="mono">${escapeHtml(session.model || 'unknown')}</strong></div>
        <div class="kv"><span>Uncached input</span><strong class="mono">${escapeHtml(formatCompactTokens(session.inputTokens))}</strong></div>
        <div class="kv"><span>Cache-read input</span><strong class="mono">${escapeHtml(formatCompactTokens(session.cacheReadTokens))}</strong></div>
        <div class="kv"><span>Output tokens</span><strong class="mono">${escapeHtml(formatCompactTokens(session.outputTokens))}</strong></div>
        <div class="kv"><span>Session Cache Hit</span><strong class="mono">${session.totalInputTokens > 0 ? `${(session.cacheHitRate * 100).toFixed(1)}%` : 'N/A'}</strong></div>
      </div>`
    : '<div class="empty-chart">No active Antigravity transcript found yet.</div>';

  const chartSvg = buildDailyChartSvg(agg && agg.daily ? agg.daily : []);
  const burnSplitHtml = buildBurnSplitHtml(primaryCost, {
    isCold,
    ctxTokens,
    activeMode,
    coldCacheAction: data.coldCacheAction || 'off',
    overhead
  });
  const forensicsHtml = buildForensicsRows(drops);
  const modelBreakdownHtml = buildModelBreakdownHtml(primaryCost.modelBreakdown || []);
  const overheadHtml = buildOverheadSummaryHtml(overhead);
  const guardBlockedCount = guardStats ? Number(guardStats.blockedCount || 0) : 0;
  const guardClampedCount = guardStats ? Number(guardStats.clampedCount || 0) : 0;
  const guardTotalCount = guardBlockedCount + guardClampedCount;
  const guardAvoidedTokens = guardStats ? Number(guardStats.estTokensAvoided || 0) : 0;
  const recentGuardHtml = buildRecentGuardHtml(guardStats);
  const pricingLabel = escapeHtml(primaryCost.pricing ? primaryCost.pricing.label : 'Frontier ref');
  const guardHeadline = guardClampedCount > 0
    ? `${guardBlockedCount} <span class="muted" style="font-size:12px;">blocked</span> · ${guardClampedCount} <span class="muted" style="font-size:12px;">clamped</span>`
    : `${guardBlockedCount} <span class="muted" style="font-size:12px;">blocked</span>`;

  return `<div class="header">
      <div class="brand">
        <h1>Antigravity Caveman</h1>
        <span class="badge ${isActive ? 'badge-ok' : 'badge-neutral'}">${isActive ? `Active · ${escapeHtml(activeMode)}` : 'Inactive'}</span>
        <span class="badge ${pluginInstalled ? 'badge-ok' : 'badge-warn'}">${pluginInstalled ? 'Hooks Active' : 'Hooks Not Installed'}</span>
      </div>
      <div class="mode-bar" aria-label="Quick intensity switcher">
        ${modeButtons}
      </div>
    </div>

    ${hooksBannerHtml}

    <div class="kpi-grid">
      <div class="card">
        <div class="kpi-label">Est. API-Equiv. Saved</div>
        <div class="kpi-value tone-ok">${escapeHtml(formatUsd(primaryCost.totalSavedUsd))}</div>
        <div class="kpi-sub">${escapeHtml(formatUsd(primaryCost.outputSavedUsd))} output + ${escapeHtml(formatUsd(primaryCost.cacheSavedUsd))} cache</div>
      </div>
      <div class="card">
        <div class="kpi-label">Prompt Cache Hit</div>
        <div class="kpi-value tone-${cacheTone}">${escapeHtml(cachePctText)}</div>
        <div class="kpi-sub">${escapeHtml(scopeTag)}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Output Tokens Saved</div>
        <div class="kpi-value tone-accent">~${escapeHtml(formatCompactTokens(primaryCost.outputSavedTokens))}</div>
        <div class="kpi-sub">Mode cut: ${Math.round((primaryCost.outputSavingsRatio || 0) * 100)}% output</div>
      </div>
      <div class="card">
        <div class="kpi-label">Current Context</div>
        <div class="kpi-value tone-${ctxTone}">${escapeHtml(ctxText)}</div>
        <div class="kpi-sub">${escapeHtml(ctxStatus)}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Quota Guard Shield${guardTotalCount > 0 ? '<button class="link-btn" data-action="resetGuardStats">reset</button>' : ''}</div>
        <div class="kpi-value tone-${guardTotalCount > 0 ? 'ok' : 'neutral'}">${guardHeadline}</div>
        <div class="kpi-sub">${guardAvoidedTokens > 0 ? `~${escapeHtml(formatCompactTokens(guardAvoidedTokens))} tok avoided` : 'Active file/image guard'}</div>
        ${buildGuardStatsHtml(guardStats)}
      </div>
    </div>

    <div class="hook-strip" aria-label="Quick hook toggles">
      <span class="muted" style="margin-right:4px;">Tools &amp; Hooks:</span>
      <button class="pill ${mcpEnabled ? 'pill-ok-active' : ''}" data-action="toggleSetting" data-key="mcp.enabled">MCP Scan/Check: ${mcpEnabled ? 'ON' : 'OFF (0 tok)'}</button>
      <button class="pill ${sessionMapEnabled ? 'pill-ok-active' : ''}" data-action="toggleSetting" data-key="sessionMap.enabled">Session Map: ${sessionMapEnabled ? 'ON' : 'OFF'}</button>
      <button class="pill ${quotaGuardEnabled ? 'pill-ok-active' : ''}" data-action="toggleSetting" data-key="quotaGuard.enabled">Quota Guard: ${quotaGuardEnabled ? 'ON' : 'OFF'}</button>
      <button class="pill ${quotaGuardPdfTextFirst ? 'pill-ok-active' : ''}" data-action="toggleSetting" data-key="quotaGuard.pdfTextFirst">PDF Text-First: ${quotaGuardPdfTextFirst ? 'ON' : 'OFF'}</button>
      <button class="pill ${watchdogEnabled ? 'pill-ok-active' : ''}" data-action="toggleSetting" data-key="watchdog.enabled">Watchdog Hook: ${watchdogEnabled ? 'ON' : 'OFF (0ms)'}</button>
      <button class="pill" data-action="runCommand" data-command="caveman.configureSkillsPreset">Skills: ${skillsPreset}</button>
    </div>

    <div class="card" style="margin-bottom:16px;">
      <div class="card-title">
        <span>Quota Burn Split &amp; Next Best Action (${escapeHtml(rangeLabel)})</span>
        <span class="muted">Where API-equiv. spend goes</span>
      </div>
      ${burnSplitHtml}
    </div>

    <div class="main-grid">
      <div class="card">
        <div class="card-title">
          <span>${escapeHtml(rangeLabel)} Turns &amp; Cache Trend</span>
          <span class="range-group" aria-label="Timeframe">${rangeButtons}</span>
        </div>
        ${chartSvg}
      </div>
      <div class="card">
        <div class="card-title">
          <span>Current Session Telemetry</span>
          <span class="muted">${escapeHtml(scopeTag)}</span>
        </div>
        ${sessionDetailHtml}
      </div>
    </div>

    <div class="main-grid">
      <div class="card">
        <div class="card-title">
          <span>Per-Model Breakdown (${escapeHtml(rangeLabel)})</span>
          <span class="muted">Weighted USD by model tier</span>
        </div>
        ${modelBreakdownHtml}
      </div>
      <div class="card">
        <div class="card-title">
          <span>Overhead Audit Summary</span>
          <span class="muted">Fixed prompt cost / turn</span>
        </div>
        ${overheadHtml}
      </div>
    </div>

    <div class="main-grid">
      <div class="card">
        <div class="card-title">
          <span>Cache-Drop Forensics (Current Session)</span>
          <span class="muted">${drops && drops.dropCount ? `${drops.dropCount} drops · ~${formatCompactTokens(drops.totalDropUncachedTokens)} uncached tok` : 'Clean prefix'}</span>
        </div>
        ${forensicsHtml}
      </div>
      <div class="card">
        <div class="card-title">
          <span>Recent Quota Guard Activity</span>
          <span class="muted">1-click .cavemanignore</span>
        </div>
        ${recentGuardHtml}
      </div>
    </div>

    <div class="actions">
      <button class="btn btn-primary" data-action="copySavingsCard">Copy Savings Card</button>
      <button class="btn" data-action="runCommand" data-command="caveman.copyHandoff">Copy Fresh-Chat Handoff</button>
      <button class="btn" data-action="runCommand" data-command="caveman.auditOverhead">Full Overhead Audit</button>
      <button class="btn" data-action="runCommand" data-command="caveman.compressHeavyRules">Compress Heavy Rules</button>
      <button class="btn" data-action="runCommand" data-command="caveman.trimSkillDescriptions">Trim Skill Descriptions</button>
      <button class="btn" data-action="runCommand" data-command="caveman.toggleSilentMode">Silent Mode: ${silentMode ? 'ON' : 'OFF'}</button>
      <button class="btn" data-action="runCommand" data-command="caveman.configureSkillsPreset">Skills: ${skillsPreset}</button>
      <button class="btn" data-action="runCommand" data-command="caveman.configureWatchdog">Watchdog: ${watchdogVerbosity}</button>
      <button class="btn" data-action="runCommand" data-command="caveman.configureColdCache">Cold-Cache: ${coldCacheAction}</button>
      <button class="btn" data-action="refresh">Refresh</button>
    </div>

    <div class="footer">
      <span>v${version} · Pricing ref: ${pricingLabel} · Zero telemetry sent off-device</span>
      <button class="star-link" data-action="openExternal" data-url="${escapeHtml(REPO_URL)}">Star on GitHub</button>
    </div>`;
}

function buildDashboardHtml(data = {}, nonce = '') {
  const bodyHtml = buildDashboardBodyHtml(data);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeHtml(nonce)}';" />
  <title>Antigravity Caveman Dashboard</title>
  <style>
    :root {
      --bg: var(--vscode-editor-background, #0d1117);
      --panel: var(--vscode-sideBar-background, #161b22);
      --border: var(--vscode-panel-border, rgba(148, 163, 184, 0.2));
      --fg: var(--vscode-editor-foreground, #e6edf3);
      --muted: var(--vscode-descriptionForeground, #8b949e);
      --ok: #10b981;
      --warn: #f59e0b;
      --danger: #ef4444;
      --accent: #a855f7;
      --cyan: #38bdf8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px 24px 28px;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      line-height: 1.45;
    }
    .wrap { max-width: 980px; margin: 0 auto; }
    .header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 18px;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand h1 { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .badge-ok { color: var(--ok); border-color: rgba(16,185,129,0.4); background: rgba(16,185,129,0.12); }
    .badge-warn { color: var(--warn); border-color: rgba(245,158,11,0.4); background: rgba(245,158,11,0.12); }
    .badge-danger { color: var(--danger); border-color: rgba(239,68,68,0.4); background: rgba(239,68,68,0.12); }
    .badge-neutral { color: var(--muted); background: rgba(148,163,184,0.1); }
    .mode-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .pill {
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--fg);
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      transition: transform 0.08s ease, border-color 0.12s ease;
    }
    .pill:hover { border-color: var(--accent); transform: translateY(-1px); }
    .pill-active { background: rgba(168,85,247,0.22); border-color: var(--accent); color: #e9d5ff; }
    .pill-ok-active { background: rgba(16,185,129,0.16); border-color: rgba(16,185,129,0.55); color: #a7f3d0; }
    .pill-off-active { background: rgba(239,68,68,0.18); border-color: var(--danger); color: #fecaca; }
    .hook-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 14px; }
    .split-bar { display: flex; height: 10px; border-radius: 999px; overflow: hidden; background: rgba(148,163,184,0.15); margin-bottom: 8px; }
    .split-seg { height: 100%; }
    .split-in { background: linear-gradient(90deg, #f59e0b, #ef4444); }
    .split-cache { background: #38bdf8; }
    .split-out { background: #a855f7; }
    .split-legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 11px; color: var(--muted); margin-bottom: 8px; }
    .split-legend strong { color: var(--fg); }
    .dot-warn { background: #f59e0b; }
    .dot-cyan { background: #38bdf8; }
    .dot-accent { background: #a855f7; }
    .advice-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; padding-top: 6px; border-top: 1px solid rgba(148,163,184,0.12); }
    .pill-select { appearance: none; padding-right: 12px; }
    .pill-select option { background: var(--bg); color: var(--fg); }
    .banner-warn {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding: 12px 14px;
      margin-bottom: 16px;
      border-radius: 10px;
      border: 1px solid rgba(245,158,11,0.45);
      background: rgba(245,158,11,0.1);
      font-size: 12px;
    }
    .range-group { display: inline-flex; gap: 4px; }
    .range-btn {
      cursor: pointer;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--muted);
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
    }
    .range-btn:hover { color: var(--fg); border-color: var(--cyan); }
    .range-btn-active { color: var(--cyan); border-color: var(--cyan); background: rgba(56,189,248,0.12); }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }
    .list-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 7px 0;
      border-bottom: 1px solid rgba(148,163,184,0.12);
    }
    .list-row:last-child { border-bottom: none; padding-bottom: 0; }
    .row-main { font-size: 12px; font-weight: 600; word-break: break-all; }
    .row-val { font-size: 13px; font-weight: 700; white-space: nowrap; }
    .warn-list { display: flex; flex-direction: column; gap: 4px; }
    .warn-item { font-size: 11px; color: var(--warn); }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .kpi-value { font-size: 26px; font-weight: 700; margin: 6px 0 4px; letter-spacing: -0.02em; }
    .kpi-sub { font-size: 12px; color: var(--muted); }
    .tone-ok { color: var(--ok); }
    .tone-warn { color: var(--warn); }
    .tone-danger { color: var(--danger); }
    .tone-accent { color: #c084fc; }
    .tone-neutral { color: var(--muted); }
    .link-btn {
      cursor: pointer;
      background: transparent;
      border: none;
      padding: 0;
      margin-left: 6px;
      color: var(--cyan);
      font-size: 11px;
      text-decoration: underline;
    }
    .main-grid {
      display: grid;
      grid-template-columns: 1.25fr 1fr;
      gap: 12px;
      margin-bottom: 16px;
    }
    @media (max-width: 760px) { .main-grid { grid-template-columns: 1fr; } }
    .card-title {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
      font-weight: 600;
      margin: 0 0 12px;
    }
    .muted { color: var(--muted); font-weight: 400; font-size: 11px; }
    .mono { font-family: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace); }
    .chart-svg { width: 100%; height: auto; display: block; }
    .chart-val { fill: var(--fg); font-size: 10px; font-weight: 600; }
    .chart-axis { fill: var(--muted); font-size: 10px; }
    .empty-chart { color: var(--muted); font-size: 12px; padding: 18px 8px; text-align: center; }
    .kv-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; }
    .kv { background: rgba(148,163,184,0.06); border-radius: 7px; padding: 8px 10px; }
    .kv span { display: block; font-size: 11px; color: var(--muted); }
    .kv strong { font-size: 13px; }
    .forensics-clean { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--ok); padding: 8px 0; }
    .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
    .dot-ok { background: var(--ok); }
    .forensics-row { margin-bottom: 10px; }
    .forensics-meta { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px; }
    .bar-track { height: 7px; border-radius: 999px; background: rgba(148,163,184,0.15); overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; }
    .bar-warn { background: linear-gradient(90deg, #f59e0b, #ef4444); }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 16px;
    }
    .btn {
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--fg);
      padding: 7px 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
    }
    .btn:hover { border-color: var(--cyan); }
    .btn-primary {
      background: linear-gradient(135deg, rgba(16,185,129,0.22), rgba(56,189,248,0.22));
      border-color: rgba(16,185,129,0.55);
    }
    .footer {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
      font-size: 11px;
      color: var(--muted);
    }
    .star-link {
      cursor: pointer;
      background: transparent;
      border: 1px solid rgba(245,158,11,0.45);
      color: #fbbf24;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
    }
    .star-link:hover { background: rgba(245,158,11,0.14); }
  </style>
</head>
<body>
  <div class="wrap" id="dashboard-root">
    ${bodyHtml}
  </div>

  <script nonce="${escapeHtml(nonce)}">
    const vscode = acquireVsCodeApi();
    document.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      vscode.postMessage({
        action,
        mode: btn.getAttribute('data-mode') || undefined,
        days: btn.getAttribute('data-days') ? Number(btn.getAttribute('data-days')) : undefined,
        command: btn.getAttribute('data-command') || undefined,
        pattern: btn.getAttribute('data-pattern') || undefined,
        key: btn.getAttribute('data-key') || undefined,
        url: btn.getAttribute('data-url') || undefined
      });
    });
    document.addEventListener('change', (event) => {
      const sel = event.target.closest('select[data-action="switchIntensitySelect"]');
      if (!sel || !sel.value) return;
      vscode.postMessage({ action: 'switchIntensity', mode: sel.value });
    });
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || msg.type !== 'updateBody' || typeof msg.bodyHtml !== 'string') return;
      const root = document.getElementById('dashboard-root');
      if (!root) return;
      const scrollY = window.scrollY;
      root.innerHTML = msg.bodyHtml;
      window.scrollTo(0, scrollY);
    });
  </script>
</body>
</html>`;
}

module.exports = {
  escapeHtml,
  buildDailyChartSvg,
  buildBurnSplitHtml,
  buildForensicsRows,
  buildRecentGuardHtml,
  buildDashboardBodyHtml,
  buildDashboardHtml
};
