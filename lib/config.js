'use strict';

const fs = require('fs');

const COLD_CACHE_ACTIONS = new Set(['ask', 'auto-new-chat', 'warn-only', 'off']);

const DEFAULT_PLUGIN_CONFIG = {
  quotaGuardEnabled: true,
  maxUnrangedKB: 350,
  maxDataDumpKB: 100,
  imageGuardSessionKB: 500,
  quotaGuardAllowPatterns: [],
  quotaGuardBlockPatterns: [],
  watchdogEnabled: true,
  watchdogTier1KB: 500,
  watchdogTier2KB: 1000,
  watchdogTurnWarn: 20,
  coldCacheAction: 'off',
  coldBrakeEnabled: false,
  coldBrakeMinTokens: 120000,
  autoHandoffEnabled: false,
  compressMode: 'auto'
};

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
  DEFAULT_PLUGIN_CONFIG,
  normalizeColdCacheAction,
  loadPluginConfig
};
