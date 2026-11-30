'use strict';

const fs = require('fs');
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
  lite:          'No filler/hedging. Keep articles + full sentences. Tight, direct.',
  full:          'Smart caveman. Drop articles, pronouns, filler, pleasantries. Fragments OK. Short synonyms. Direct technical facts only.',
  ultra:         'Telegraphic. Zero verbs/pronouns/articles/filler. Keywords + symbols (X → Y). Abbreviate prose (DB/auth/req/res/fn/err). Max 3 words/line, <=15 prose words. Code/diff only.',
  nano:          'Symbolic only. Single-char abbrev + logic/math (∴, ∵, ⇒, ∅, +, -). Zero prose. Raw code blocks only.',
  'wenyan-lite': 'Semi-classical Chinese. Drop filler/hedging, keep classical grammar register.',
  'wenyan-full': 'Full 文言文. 80-90% char reduction. Classical verbs-first + particles (之/乃/為/其).',
  'wenyan-ultra':'Extreme classical Chinese shorthand. Max compression.'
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

const BLOCKED_LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'composer.lock',
  'cargo.lock',
  'poetry.lock',
  'gemfile.lock',
  'bun.lock',
  'bun.lockb',
  'go.sum'
]);

const BLOAT_FILE_REGEX = /\.(min\.(js|css)|bundle\.js|js\.map|css\.map)$/i;
const IMAGE_FILE_REGEX = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i;
const GENERATED_DIR_REGEX = /(^|[\\/])(node_modules|\.next|dist|build|vendor)([\\/]|$)/i;

const DEFAULT_PLUGIN_CONFIG = {
  quotaGuardEnabled: true,
  maxUnrangedKB: 350,
  imageGuardSessionKB: 500,
  watchdogEnabled: true,
  watchdogTier1KB: 500,
  watchdogTier2KB: 1000,
  watchdogTurnWarn: 20,
  compressMode: 'auto'
};

function loadPluginConfig(configPath) {
  const cfg = { ...DEFAULT_PLUGIN_CONFIG };
  if (configPath && fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        Object.assign(cfg, parsed);
      }
    } catch (_) {
      // Fallback to defaults on invalid config
    }
  }
  return cfg;
}

function formatSessionBadge(sizeBytes) {
  if (typeof sizeBytes !== 'number' || sizeBytes < 45 * 1024) return '';
  const estTokK = Math.max(1, Math.round((sizeBytes / 1024) / 4.5));
  return ` · ~${estTokK}k`;
}

function normalizeIntensity(intensity) {
  return Object.prototype.hasOwnProperty.call(INTENSITIES, intensity) ? intensity : 'full';
}

function buildCavemanBlock(intensity) {
  const level = normalizeIntensity(intensity);
  return `${CAVEMAN_START}
# Caveman Rules (Active)
## Intensity Level: ${level}
Rule: ${INTENSITIES[level]}
- Persist every turn until "stop caveman" / "normal mode".
- Preserve user's language, exact tech terms, code blocks, quoted errors.
- No filler, tool narration, decorative tables/emoji, or self-reference to style.
- Format: \`[thing] [action] [reason]. [next step].\`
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

// ── Quota Guard (PreToolUse for read_file/view_file) ───────────────────────
function checkReadFileQuota(args, getFileSize, opts = {}) {
  const filePath = args.Path || args.AbsolutePath || args.path || '';
  if (!filePath || typeof filePath !== 'string') {
    return { decision: 'allow' };
  }

  const startLine = Number(args.StartLine || args.startLine || 0);
  const endLine   = Number(args.EndLine || args.endLine || 0);
  const hasSmallRange = startLine > 0 && endLine >= startLine && (endLine - startLine) <= 200;

  const base = path.basename(filePath).toLowerCase();
  const maxUnrangedBytes = opts.maxUnrangedBytes || 350 * 1024;
  const maxGeneratedBytes = opts.maxGeneratedBytes || 150 * 1024;
  const imageGuardSessionBytes = opts.imageGuardSessionBytes || 500 * 1024;

  if (IMAGE_FILE_REGEX.test(base) && typeof opts.transcriptSizeBytes === 'number' && opts.transcriptSizeBytes >= imageGuardSessionBytes) {
    const estTokK = Math.round((opts.transcriptSizeBytes / 1024) / 4.5);
    return {
      decision: 'deny',
      reason: `[caveman-quota-guard] Direct image read "${base}" blocked in heavy session (~${estTokK}k tokens) to avoid breaking Prompt Cache (3-7x TTFT/quota spike). Delegate image analysis to a subagent returning text-only findings or run /compact first.`
    };
  }

  if (base === 'bun.lockb') {
    return {
      decision: 'deny',
      reason: '[caveman-quota-guard] Binary lockfile blocked. Query package.json instead.'
    };
  }

  if (BLOCKED_LOCKFILES.has(base) && !hasSmallRange) {
    return {
      decision: 'deny',
      reason: `[caveman-quota-guard] Lockfile "${base}" blocked to save quota. Use search or pass StartLine/EndLine (<=200 lines).`
    };
  }

  if (BLOAT_FILE_REGEX.test(base) && !hasSmallRange) {
    return {
      decision: 'deny',
      reason: `[caveman-quota-guard] Minified/map asset "${base}" blocked to save quota. Read source file or pass small line range.`
    };
  }

  const size = typeof getFileSize === 'function' ? getFileSize(filePath) : null;
  if (typeof size === 'number' && !hasSmallRange) {
    if (GENERATED_DIR_REGEX.test(filePath) && size > maxGeneratedBytes) {
      return {
        decision: 'deny',
        reason: `[caveman-quota-guard] Large generated/vendor file (${Math.round(size / 1024)} KB) blocked. Use search or StartLine/EndLine (<=200 lines).`
      };
    }
    if (size > maxUnrangedBytes) {
      return {
        decision: 'deny',
        reason: `[caveman-quota-guard] File "${base}" is ${Math.round(size / 1024)} KB without line bounds. Use outline/search or pass StartLine/EndLine (<=200 lines).`
      };
    }
  }

  return { decision: 'allow' };
}

// ── Context Watchdog (PreInvocation, 0-token user_markdown) ────────────────
function evaluateWatchdog(input, prevState, getFileSize, opts = {}) {
  const tier1Bytes = opts.tier1Bytes || 500 * 1024;   // ~100k-125k tokens w/ JSONL overhead
  const tier2Bytes = opts.tier2Bytes || 1000 * 1024;  // ~200k-250k tokens
  const turnWarn   = opts.turnWarn || 20;

  const transcriptPath = input && input.transcriptPath;
  const invocationNum  = Number((input && input.invocationNum) || 0);
  const lastTier       = Number((prevState && prevState.lastTier) || 0);
  const sizeBytes      = transcriptPath && typeof getFileSize === 'function'
    ? getFileSize(transcriptPath)
    : null;

  let tier = 0;
  if (typeof sizeBytes === 'number' && sizeBytes >= tier2Bytes) {
    tier = 2;
  } else if ((typeof sizeBytes === 'number' && sizeBytes >= tier1Bytes) || invocationNum >= turnWarn) {
    tier = 1;
  }

  if (tier <= lastTier) {
    return { userMarkdown: null, nextState: { lastTier } };
  }

  const kb = typeof sizeBytes === 'number' ? Math.round(sizeBytes / 1024) : null;
  const estTokK = kb !== null ? Math.round(kb / 4.5) : null;
  const sizeLabel = estTokK !== null ? `~${estTokK}k tokens (${kb} KB log)` : `${invocationNum} steps`;

  const userMarkdown = tier === 2
    ? `> **Caveman Quota Watchdog (High):** Session reached ${sizeLabel}. Run \`/compact\` or start a fresh chat now to avoid quadratic input quota burn and cache misses.`
    : `> **Caveman Quota Watchdog:** Session growing (${sizeLabel}). Consider \`/compact\` before starting a new phase to preserve quota and prompt cache.`;

  return {
    userMarkdown,
    nextState: { lastTier: tier }
  };
}

// ── Token Overhead Auditor ─────────────────────────────────────────────────
function estimateTokensFromBytes(bytes) {
  return Math.round((bytes || 0) / 4);
}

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

function auditAntigravityOverhead({ configDir, agentsSkillsDir, workspacePath }) {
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

  // Detect duplicate skills across global skills/ and plugins/*/skills/
  const skillLocations = new Map();
  const registerSkillsIn = (dir) => {
    if (!dir || !fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const skillMd = path.join(dir, entry.name, 'SKILL.md');
        if (!fs.existsSync(skillMd)) continue;
        if (!skillLocations.has(entry.name)) skillLocations.set(entry.name, []);
        skillLocations.get(entry.name).push(path.join(dir, entry.name));
      }
    } catch (_) {
      // Ignore
    }
  };

  registerSkillsIn(path.join(configDir || '', 'skills'));
  registerSkillsIn(agentsSkillsDir);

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
  for (const d of duplicateSkills) {
    warnings.push(`Duplicate skill "${d.name}" in ${d.locations.length} locations`);
  }
  for (const sh of slowHooks) {
    warnings.push(`Sync Python hook on ${sh.event} (${sh.plugin}/${sh.hook}) adds ~250-600ms latency per step`);
  }

  return {
    rules,
    totalRuleTokens,
    duplicateSkills,
    slowHooks,
    warnings
  };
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
  estimateSavings,
  checkReadFileQuota,
  evaluateWatchdog,
  auditAntigravityOverhead,
  DEFAULT_PLUGIN_CONFIG,
  loadPluginConfig,
  formatSessionBadge
};
