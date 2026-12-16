'use strict';

const fs = require('fs');

const COLD_CACHE_ACTIONS = new Set(['ask', 'auto-new-chat', 'warn-only', 'off']);
const WATCHDOG_VERBOSITIES = new Set(['quiet', 'off', 'verbose']);
const SKILLS_PRESETS = new Set(['minimal', 'core', 'all']);

const DEFAULT_PLUGIN_CONFIG = {
  silentMode: false,
  skillsPreset: 'core',
  statusBarHighlightHealth: false,
  quotaGuardEnabled: true,
  maxUnrangedKB: 350,
  maxDataDumpKB: 100,
  imageGuardSessionKB: 500,
  quotaGuardAllowPatterns: [],
  quotaGuardBlockPatterns: [],
  watchdogEnabled: true,
  watchdogVerbosity: 'quiet',
  watchdogTier1KB: 700,
  watchdogTier2KB: 1150,
  watchdogTurnWarn: 30,
  coldCacheAction: 'off',
  coldBrakeEnabled: false,
  coldBrakeMinTokens: 120000,
  autoHandoffEnabled: false,
  compressMode: 'auto'
};

function normalizeSkillsPreset(preset) {
  if (typeof preset === 'string' && SKILLS_PRESETS.has(preset)) {
    return preset;
  }
  return 'core';
}

function normalizeWatchdogVerbosity(verbosity) {
  if (typeof verbosity === 'string' && WATCHDOG_VERBOSITIES.has(verbosity)) {
    return verbosity;
  }
  return 'quiet';
}

function normalizeColdCacheAction(action, coldBrakeEnabled, autoHandoffEnabled) {
  if (typeof action === 'string' && COLD_CACHE_ACTIONS.has(action)) {
    return action;
  }
  if (coldBrakeEnabled === true) {
    return autoHandoffEnabled === true ? 'auto-new-chat' : 'ask';
  }
  return 'off';
}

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

module.exports = {
  COLD_CACHE_ACTIONS,
  WATCHDOG_VERBOSITIES,
  SKILLS_PRESETS,
  DEFAULT_PLUGIN_CONFIG,
  normalizeColdCacheAction,
  normalizeWatchdogVerbosity,
  normalizeSkillsPreset,
  loadPluginConfig
};
