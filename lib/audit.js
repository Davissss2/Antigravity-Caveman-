'use strict';

const fs = require('fs');
const path = require('path');
const { estimateTokensFromBytes, getCachedParsedSession, getCachedSessionAnalysisAsync } = require('./transcript');

function walkFiles(dir, filterFn, results = [], maxDepth = 4, depth = 0) {
  if (depth > maxDepth || !dir || !fs.existsSync(dir)) return results;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return results;
  }
  for (const entry of entries) {
    if (entry.name === '_disabled_backup' || entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, filterFn, results, maxDepth, depth + 1);
    } else if (entry.isFile() && filterFn(full, entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function extractSkillFrontmatterBytes(skillMdPath) {
  try {
    const raw = fs.readFileSync(skillMdPath, 'utf-8');
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (m) return Buffer.byteLength(m[1], 'utf-8');
    return Math.min(Buffer.byteLength(raw, 'utf-8'), 400);
  } catch (_) {
    return 0;
  }
}

function auditAntigravityOverhead({ configDir, agentsSkillsDir, workspacePath, mcpConfigPaths, brainDir }) {
  const rules = [];
  const ruleFiles = walkFiles(
    configDir,
    (full, name) => /\.md$/i.test(name) && (/([\\/])rules\1/i.test(full) || name.toUpperCase() === 'AGENTS.MD')
  );

  if (workspacePath) {
    const wsAgents = path.join(workspacePath, '.agents', 'rules');
    for (const f of walkFiles(wsAgents, (_, name) => /\.md$/i.test(name), [], 2)) {
      ruleFiles.push(f);
    }
    const wsAgentsMd = path.join(workspacePath, 'AGENTS.md');
    if (fs.existsSync(wsAgentsMd)) ruleFiles.push(wsAgentsMd);
  }

  for (const filePath of ruleFiles) {
    try {
      const stat = fs.statSync(filePath);
      rules.push({
        filePath,
        bytes: stat.size,
        estTokens: estimateTokensFromBytes(stat.size)
      });
    } catch (_) {
      // Skip unreadable file
    }
  }
  rules.sort((a, b) => b.bytes - a.bytes);

  const totalRuleTokens = rules.reduce((sum, r) => sum + r.estTokens, 0);

  const skillLocations = new Map();
  const skillDescriptions = [];
  const seenSkillPaths = new Set();

  const registerSkillsIn = (dir) => {
    if (!dir || !fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const skillDir = path.join(dir, entry.name);
        const skillMd = path.join(skillDir, 'SKILL.md');
        if (!fs.existsSync(skillMd)) continue;
        const resolved = path.resolve(skillMd);
        if (seenSkillPaths.has(resolved)) continue;
        seenSkillPaths.add(resolved);

        if (!skillLocations.has(entry.name)) skillLocations.set(entry.name, []);
        skillLocations.get(entry.name).push(skillDir);

        const fmBytes = extractSkillFrontmatterBytes(skillMd);
        skillDescriptions.push({
          name: entry.name,
          filePath: skillMd,
          bytes: fmBytes,
          estTokens: estimateTokensFromBytes(fmBytes)
        });
      }
    } catch (_) {
      // Ignore
    }
  };

  registerSkillsIn(path.join(configDir || '', 'skills'));
  registerSkillsIn(agentsSkillsDir);
  if (workspacePath) {
    registerSkillsIn(path.join(workspacePath, '.agents', 'skills'));
  }

  const pluginsDir = path.join(configDir || '', 'plugins');
  const slowHooks = [];
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const plugin of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!plugin.isDirectory()) continue;
        const pRoot = path.join(pluginsDir, plugin.name);
        registerSkillsIn(path.join(pRoot, 'skills'));
        const hooksFile = path.join(pRoot, 'hooks.json');
        if (fs.existsSync(hooksFile)) {
          try {
            const hooksJson = JSON.parse(fs.readFileSync(hooksFile, 'utf-8'));
            for (const [hookName, cfg] of Object.entries(hooksJson)) {
              if (!cfg || cfg.enabled === false) continue;
              const events = ['PreInvocation', 'PreToolUse', 'PostToolUse'];
              for (const ev of events) {
                if (!Array.isArray(cfg[ev])) continue;
                const flatHandlers = cfg[ev].flatMap((item) => Array.isArray(item.hooks) ? item.hooks : [item]);
                for (const h of flatHandlers) {
                  if (h && typeof h.command === 'string' && /\b(py|python|python3)\b/i.test(h.command)) {
                    slowHooks.push({
                      plugin: plugin.name,
                      hook: hookName,
                      event: ev,
                      command: h.command
                    });
                  }
                }
              }
            }
          } catch (_) {
            // Ignore malformed hooks.json
          }
        }
      }
    } catch (_) {
      // Ignore
    }
  }

  skillDescriptions.sort((a, b) => b.estTokens - a.estTokens);
  const totalSkillTokens = skillDescriptions.reduce((sum, s) => sum + s.estTokens, 0);

  const mcpServers = [];
  const seenMcp = new Set();
  for (const cfgPath of (mcpConfigPaths || [])) {
    if (!cfgPath || !fs.existsSync(cfgPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      const map = parsed.mcpServers || parsed.servers || {};
      for (const [name, def] of Object.entries(map)) {
        if (def && def.disabled === true) continue;
        if (seenMcp.has(name)) continue;
        seenMcp.add(name);
        mcpServers.push({ name, configPath: cfgPath });
      }
    } catch (_) {
      // Ignore invalid mcp_config.json
    }
  }

  let sessionSummary = null;
  if (brainDir && fs.existsSync(brainDir)) {
    try {
      const candidates = [];
      for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const logPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        if (!fs.existsSync(logPath)) continue;
        try {
          const st = fs.statSync(logPath);
          if (st.size > 0) candidates.push({ logPath, size: st.size, mtimeMs: st.mtimeMs });
        } catch (_) { /* ignore */ }
      }
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const recent = candidates.slice(0, 10);
      let sumIn = 0;
      let sumCache = 0;
      let sumOut = 0;
      let heavyCount = 0;
      let analyzed = 0;
      for (const c of recent) {
        try {
          const parsed = getCachedParsedSession(c.logPath, c.size, c.mtimeMs, () => fs.readFileSync(c.logPath, 'utf-8'));
          if (parsed.totalInputTokens > 0 || parsed.outputTokens > 0) {
            analyzed++;
            sumIn += parsed.inputTokens;
            sumCache += parsed.cacheReadTokens;
            sumOut += parsed.outputTokens;
            if (parsed.lastContextTokens >= 150000) heavyCount++;
          }
        } catch (_) { /* ignore */ }
      }
      if (analyzed > 0) {
        const totIn = sumIn + sumCache;
        sessionSummary = {
          sessionsAnalyzed: analyzed,
          avgCacheHitRate: totIn > 0 ? sumCache / totIn : 0,
          totalOutputTokens: sumOut,
          heavySessions: heavyCount
        };
      }
    } catch (_) {
      // Ignore brain scan errors
    }
  }

  const duplicateSkills = [];
  for (const [name, locations] of skillLocations.entries()) {
    if (locations.length > 1) {
      duplicateSkills.push({ name, locations });
    }
  }

  const warnings = [];
  for (const r of rules) {
    if (r.estTokens >= 2500) {
      warnings.push(`Heavy always-on rule (${r.estTokens} est tokens/turn): ${r.filePath}`);
    }
  }
  for (const s of skillDescriptions) {
    if (s.estTokens >= 120) {
      warnings.push(`Verbose skill description "${s.name}" (~${s.estTokens} tok/turn): trim YAML description`);
    }
  }
  if (totalSkillTokens >= 1500) {
    warnings.push(`Large skill catalog frontmatter (~${totalSkillTokens} est tokens/turn across ${skillDescriptions.length} skills)`);
  }
  if (mcpServers.length >= 6) {
    warnings.push(`${mcpServers.length} enabled MCP servers add fixed tool-schema overhead every turn`);
  }
  if (sessionSummary && sessionSummary.avgCacheHitRate < 0.70) {
    warnings.push(`Low avg Prompt Cache hit (${Math.round(sessionSummary.avgCacheHitRate * 100)}% over ${sessionSummary.sessionsAnalyzed} recent sessions)`);
  }
  for (const d of duplicateSkills) {
    warnings.push(`Duplicate skill "${d.name}" in ${d.locations.length} locations`);
  }
  for (const sh of slowHooks) {
    warnings.push(`Sync Python hook on ${sh.event} (${sh.plugin}/${sh.hook}) adds ~250-600ms latency per step`);
  }

  return {
    rules,
    totalRuleTokens,
    skills: skillDescriptions,
    totalSkillTokens,
    mcpServers,
    sessionSummary,
    duplicateSkills,
    slowHooks,
    warnings
  };
}

async function walkFilesAsync(dir, filterFn, results = [], maxDepth = 4, depth = 0) {
  if (depth > maxDepth || !dir) return results;
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (_) {
    return results;
  }
  await Promise.all(entries.map(async (entry) => {
    if (entry.name === '_disabled_backup' || entry.name === 'node_modules' || entry.name === '.git') {
      return;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFilesAsync(full, filterFn, results, maxDepth, depth + 1);
    } else if (entry.isFile() && filterFn(full, entry.name)) {
      results.push(full);
    }
  }));
  return results;
}

async function extractSkillFrontmatterBytesAsync(skillMdPath) {
  try {
    const raw = await fs.promises.readFile(skillMdPath, 'utf-8');
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (m) return Buffer.byteLength(m[1], 'utf-8');
    return Math.min(Buffer.byteLength(raw, 'utf-8'), 400);
  } catch (_) {
    return 0;
  }
}

async function auditAntigravityOverheadAsync({ configDir, agentsSkillsDir, workspacePath, mcpConfigPaths, brainDir }) {
  const ruleFiles = await walkFilesAsync(
    configDir,
    (full, name) => /\.md$/i.test(name) && (/([\\/])rules\1/i.test(full) || name.toUpperCase() === 'AGENTS.MD')
  );

  if (workspacePath) {
    const wsAgents = path.join(workspacePath, '.agents', 'rules');
    const wsRuleFiles = await walkFilesAsync(wsAgents, (_, name) => /\.md$/i.test(name), [], 2);
    ruleFiles.push(...wsRuleFiles);
    const wsAgentsMd = path.join(workspacePath, 'AGENTS.md');
    try {
      await fs.promises.access(wsAgentsMd);
      ruleFiles.push(wsAgentsMd);
    } catch (_) { /* ignore */ }
  }

  const rules = (await Promise.all(ruleFiles.map(async (filePath) => {
    try {
      const stat = await fs.promises.stat(filePath);
      return {
        filePath,
        bytes: stat.size,
        estTokens: estimateTokensFromBytes(stat.size)
      };
    } catch (_) {
      return null;
    }
  }))).filter(Boolean);
  rules.sort((a, b) => b.bytes - a.bytes);
  const totalRuleTokens = rules.reduce((sum, r) => sum + r.estTokens, 0);

  const skillLocations = new Map();
  const skillDescriptions = [];
  const seenSkillPaths = new Set();

  const registerSkillsInAsync = async (dir) => {
    if (!dir) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    await Promise.all(entries.map(async (entry) => {
      if (!entry.isDirectory()) return;
      const skillDir = path.join(dir, entry.name);
      const skillMd = path.join(skillDir, 'SKILL.md');
      try {
        await fs.promises.access(skillMd);
      } catch (_) {
        return;
      }
      const resolved = path.resolve(skillMd);
      if (seenSkillPaths.has(resolved)) return;
      seenSkillPaths.add(resolved);

      if (!skillLocations.has(entry.name)) skillLocations.set(entry.name, []);
      skillLocations.get(entry.name).push(skillDir);

      const fmBytes = await extractSkillFrontmatterBytesAsync(skillMd);
      skillDescriptions.push({
        name: entry.name,
        filePath: skillMd,
        bytes: fmBytes,
        estTokens: estimateTokensFromBytes(fmBytes)
      });
    }));
  };

  await Promise.all([
    registerSkillsInAsync(path.join(configDir || '', 'skills')),
    registerSkillsInAsync(agentsSkillsDir),
    workspacePath ? registerSkillsInAsync(path.join(workspacePath, '.agents', 'skills')) : Promise.resolve()
  ]);

  const pluginsDir = path.join(configDir || '', 'plugins');
  const slowHooks = [];
  try {
    const plugins = await fs.promises.readdir(pluginsDir, { withFileTypes: true });
    await Promise.all(plugins.map(async (plugin) => {
      if (!plugin.isDirectory()) return;
      const pRoot = path.join(pluginsDir, plugin.name);
      await registerSkillsInAsync(path.join(pRoot, 'skills'));
      const hooksFile = path.join(pRoot, 'hooks.json');
      try {
        const hooksJson = JSON.parse(await fs.promises.readFile(hooksFile, 'utf-8'));
        for (const [hookName, cfg] of Object.entries(hooksJson)) {
          if (!cfg || cfg.enabled === false) continue;
          for (const ev of ['PreInvocation', 'PreToolUse', 'PostToolUse']) {
            if (!Array.isArray(cfg[ev])) continue;
            const flatHandlers = cfg[ev].flatMap((item) => Array.isArray(item.hooks) ? item.hooks : [item]);
            for (const h of flatHandlers) {
              if (h && typeof h.command === 'string' && /\b(py|python|python3)\b/i.test(h.command)) {
                slowHooks.push({
                  plugin: plugin.name,
                  hook: hookName,
                  event: ev,
                  command: h.command
                });
              }
            }
          }
        }
      } catch (_) {
        // Ignore missing or malformed hooks.json
      }
    }));
  } catch (_) {
    // Ignore missing pluginsDir
  }

  skillDescriptions.sort((a, b) => b.estTokens - a.estTokens);
  const totalSkillTokens = skillDescriptions.reduce((sum, s) => sum + s.estTokens, 0);

  const mcpServers = [];
  const seenMcp = new Set();
  for (const cfgPath of (mcpConfigPaths || [])) {
    if (!cfgPath) continue;
    try {
      const parsed = JSON.parse(await fs.promises.readFile(cfgPath, 'utf-8'));
      const map = parsed.mcpServers || parsed.servers || {};
      for (const [name, def] of Object.entries(map)) {
        if (def && def.disabled === true) continue;
        if (seenMcp.has(name)) continue;
        seenMcp.add(name);
        mcpServers.push({ name, configPath: cfgPath });
      }
    } catch (_) {
      // Ignore missing or invalid mcp_config.json
    }
  }

  let sessionSummary = null;
  if (brainDir) {
    try {
      const entries = await fs.promises.readdir(brainDir, { withFileTypes: true });
      const candidates = [];
      await Promise.all(entries.map(async (entry) => {
        if (!entry.isDirectory()) return;
        const logPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const st = await fs.promises.stat(logPath);
          if (st.size > 0) candidates.push({ logPath, mtimeMs: st.mtimeMs });
        } catch (_) { /* ignore */ }
      }));
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const recent = candidates.slice(0, 10);
      const analyzedList = await Promise.all(recent.map((c) => getCachedSessionAnalysisAsync(c.logPath).catch(() => null)));
      let sumIn = 0;
      let sumCache = 0;
      let sumOut = 0;
      let heavyCount = 0;
      let analyzed = 0;
      for (const item of analyzedList) {
        if (!item || !item.stats) continue;
        const parsed = item.stats;
        if (parsed.totalInputTokens > 0 || parsed.outputTokens > 0) {
          analyzed++;
          sumIn += parsed.inputTokens;
          sumCache += parsed.cacheReadTokens;
          sumOut += parsed.outputTokens;
          if (parsed.lastContextTokens >= 150000) heavyCount++;
        }
      }
      if (analyzed > 0) {
        const totIn = sumIn + sumCache;
        sessionSummary = {
          sessionsAnalyzed: analyzed,
          avgCacheHitRate: totIn > 0 ? sumCache / totIn : 0,
          totalOutputTokens: sumOut,
          heavySessions: heavyCount
        };
      }
    } catch (_) {
      // Ignore brain scan errors
    }
  }

  const duplicateSkills = [];
  for (const [name, locations] of skillLocations.entries()) {
    if (locations.length > 1) {
      duplicateSkills.push({ name, locations });
    }
  }

  const warnings = [];
  for (const r of rules) {
    if (r.estTokens >= 2500) {
      warnings.push(`Heavy always-on rule (${r.estTokens} est tokens/turn): ${r.filePath}`);
    }
  }
  for (const s of skillDescriptions) {
    if (s.estTokens >= 120) {
      warnings.push(`Verbose skill description "${s.name}" (~${s.estTokens} tok/turn): trim YAML description`);
    }
  }
  if (totalSkillTokens >= 1500) {
    warnings.push(`Large skill catalog frontmatter (~${totalSkillTokens} est tokens/turn across ${skillDescriptions.length} skills)`);
  }
  if (mcpServers.length >= 6) {
    warnings.push(`${mcpServers.length} enabled MCP servers add fixed tool-schema overhead every turn`);
  }
  if (sessionSummary && sessionSummary.avgCacheHitRate < 0.70) {
    warnings.push(`Low avg Prompt Cache hit (${Math.round(sessionSummary.avgCacheHitRate * 100)}% over ${sessionSummary.sessionsAnalyzed} recent sessions)`);
  }
  for (const d of duplicateSkills) {
    warnings.push(`Duplicate skill "${d.name}" in ${d.locations.length} locations`);
  }
  for (const sh of slowHooks) {
    warnings.push(`Sync Python hook on ${sh.event} (${sh.plugin}/${sh.hook}) adds ~250-600ms latency per step`);
  }

  return {
    rules,
    totalRuleTokens,
    skills: skillDescriptions,
    totalSkillTokens,
    mcpServers,
    sessionSummary,
    duplicateSkills,
    slowHooks,
    warnings
  };
}

module.exports = {
  walkFiles,
  extractSkillFrontmatterBytes,
  auditAntigravityOverhead,
  auditAntigravityOverheadAsync
};
