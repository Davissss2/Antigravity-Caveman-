'use strict';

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

const NONE_CAVEMAN_SKILLS = [];
const MINIMAL_CAVEMAN_SKILLS = ['caveman'];
const CORE_CAVEMAN_SKILLS = ['caveman', 'caveman-commit', 'caveman-review'];

function getSkillsForPreset(preset) {
  if (preset === 'none') return NONE_CAVEMAN_SKILLS;
  if (preset === 'minimal') return MINIMAL_CAVEMAN_SKILLS;
  if (preset === 'all') return CAVEMAN_SKILLS;
  return CORE_CAVEMAN_SKILLS;
}

const INTENSITIES = {
  lite:          'Drop filler/hedging/pleasantries. Keep full grammatical sentences and articles. Clear, direct.',
  full:          'Smart caveman. Drop articles, pronouns, filler, pleasantries. Short fragments OK. Direct facts only.',
  compact:       'Terse caveman. 1-line bullets (`- ...`) max. Zero intros/outros/recaps. Cause -> fix -> result. Keep key verbs; no math symbols.',
  ultra:         'Telegraphic ONLY. Zero verbs/pronouns/articles/filler. Keywords + `→`. Abbrev (DB/auth/cfg/req/res/fn/err). <=5 words/line, <=15 prose words.',
  nano:          'Symbolic ONLY (`∴`, `∵`, `⇒`, `→`, `≠`, `∅`, `+`, `-`). 1-4 char abbrev. ZERO prose sentences. Raw code + symbolic lines.',
  'wenyan-lite': 'Semi-Classical Chinese (淺近文言). ALWAYS reply in Classical Chinese regardless of user language. Drop filler.',
  'wenyan-full': 'Full Classical Chinese (純文言文). ALWAYS reply strictly in Classical Chinese regardless of user language. Verbs-first, particles (之/乃/為/其/故/則).',
  'wenyan-ultra':'Extreme Classical Chinese shorthand (極簡文言). ALWAYS reply strictly in minimal classical chars + `→` regardless of user language.'
};

const INTENSITY_PROFILES = {
  lite: {
    language: 'Match user language; keep code/terms/errors verbatim.',
    format: 'Complete normal sentences ONLY (no caveman fragments).',
    example: '"The component re-renders because an inline object creates a new ref each render. Wrap it in `useMemo`."'
  },
  full: {
    language: 'Match user language; keep code/terms/errors verbatim.',
    format: '`[thing] [action] [reason]. [next step].`',
    example: '"Inline object prop make new ref every render. Component re-render. Wrap in `useMemo`."'
  },
  compact: {
    language: 'Match user language; keep code/terms/errors verbatim.',
    format: 'Short 1-line bullets (`- cause -> fix -> result`). No paragraphs or math symbols.',
    example: '"- Inline object prop creates new ref -> re-render.\\n- Fix: wrap in `useMemo`."'
  },
  ultra: {
    language: 'Terse user-language keywords + tech abbrev; code/errors verbatim.',
    format: '`X → Y` fragments. <=5 words/line, <=15 prose words total.',
    example: '"Inline obj prop → new ref → re-render. Fix: `useMemo`."'
  },
  nano: {
    language: 'Symbols + terse tech tokens ONLY (no prose); code/errors verbatim.',
    format: '`A ∵ B ⇒ C. ∴ fix.` Raw code + symbolic lines only.',
    example: '"inline obj ⇒ new ref ⇒ re-render. ∴ `useMemo`."'
  },
  'wenyan-lite': {
    language: 'OVERRIDE user language: reply in Semi-Classical Chinese (文言文); keep code/IDs/errors verbatim.',
    format: 'Readable classical sentences with tech terms inline.',
    example: '"組件頻重繪，蓋因每繪新建參照。宜以 `useMemo` 包之。"'
  },
  'wenyan-full': {
    language: 'OVERRIDE user language: reply STRICTLY in Full Classical Chinese (純文言文); keep code/IDs/errors verbatim.',
    format: 'Classical verbs-first, particles (之/乃/為/其/故/則), zero modern filler.',
    example: '"每繪生新參照，故重繪；以 `useMemo` 包之則免。"'
  },
  'wenyan-ultra': {
    language: 'OVERRIDE user language: reply STRICTLY in extreme Classical Chinese shorthand; keep code/IDs/errors verbatim.',
    format: 'Minimal classical chars + `→` only. Zero prose.',
    example: '"新參照→重繪。`useMemo`解。"'
  }
};

const INTENSITY_LABELS = {
  lite:          '⬜ lite    — drop filler, keep sentences',
  full:          '🟦 full    — classic caveman (default)',
  compact:       '🟪 compact — tighter than full, readable bullets',
  ultra:         '🟥 ultra   — extreme compression',
  nano:          '🔥 nano    — maximum compression (symbols only)',
  'wenyan-lite': '🟨 wenyan-lite  — semi-classical Chinese',
  'wenyan-full': '🟧 wenyan-full  — full 文言文',
  'wenyan-ultra':'🟫 wenyan-ultra — extreme classical Chinese'
};

const SAVINGS_RATIOS = {
  lite: 0.35,
  full: 0.65,
  compact: 0.73,
  ultra: 0.80,
  nano: 0.90,
  'wenyan-lite': 0.75,
  'wenyan-full': 0.85,
  'wenyan-ultra': 0.90
};

function normalizeIntensity(intensity) {
  return Object.prototype.hasOwnProperty.call(INTENSITIES, intensity) ? intensity : 'full';
}

function buildCavemanBlock(intensity) {
  const level = normalizeIntensity(intensity);
  const profile = INTENSITY_PROFILES[level] || INTENSITY_PROFILES.full;
  return `${CAVEMAN_START}
# Caveman
## Intensity Level: ${level}
Rule: ${INTENSITIES[level]}
- Lang: ${profile.language}
- Format: ${profile.format}
- Example: ${profile.example}
- Style precedence: \`${level}\` > other styles until "stop caveman". No filler/emoji/self-ref.
- Subagents: terse bullets; broad scans/images -> \`flash\`. Use \`caveman_scan\` / \`caveman_check\`.
${CAVEMAN_END}`;
}

function buildModeSwitchDirective(nextMode, prevMode) {
  const normalizedNext = nextMode && nextMode !== 'off' ? normalizeIntensity(nextMode) : 'off';
  const normalizedPrev = prevMode && prevMode !== 'off' ? normalizeIntensity(prevMode) : 'off';

  if (normalizedNext === 'off') {
    return {
      systemMessage: '[Caveman Mode Switch] Caveman Mode was DEACTIVATED mid-session. Immediately ignore any prior Caveman Rules in <user_rules> or earlier turns and respond in normal, natural prose matching the user\'s language.',
      userMarkdown: normalizedPrev !== 'off'
        ? `> **Caveman Mode:** deactivated (was \`${normalizedPrev}\`) — normal responses restored.`
        : '> **Caveman Mode:** deactivated — normal responses restored.'
    };
  }

  const profile = INTENSITY_PROFILES[normalizedNext] || INTENSITY_PROFILES.full;
  const fromNote = normalizedPrev !== 'off' ? ` (was \`${normalizedPrev}\`)` : '';
  return {
    systemMessage: [
      `[Caveman Mode Switch] Active Intensity Level is now \`${normalizedNext}\`${fromNote}.`,
      'OVERRIDE any older Caveman block in <user_rules> and prior turn style immediately. Apply ONLY this level from this turn onward:',
      `Rule: ${INTENSITIES[normalizedNext]}`,
      `Language: ${profile.language}`,
      `Format: ${profile.format}`,
      `Example: ${profile.example}`
    ].join('\n'),
    userMarkdown: normalizedPrev !== 'off'
      ? `> **Caveman Mode:** switched \`${normalizedPrev}\` -> \`${normalizedNext}\` (active this turn).`
      : `> **Caveman Mode:** activated \`${normalizedNext}\` (active this turn).`
  };
}

function evaluateModeSync(prevState, activeIntensity, opts = {}) {
  const currentMode = activeIntensity ? normalizeIntensity(activeIntensity) : 'off';
  const hasPrev = Boolean(prevState && typeof prevState.lastIntensity === 'string' && prevState.lastIntensity.length > 0);
  const prevMode = hasPrev ? prevState.lastIntensity : null;
  const invocationNum = Number(opts.invocationNum || 0);
  const initialNumSteps = Number(opts.initialNumSteps || 0);
  const agentsMtimeMs = typeof opts.agentsMtimeMs === 'number' ? opts.agentsMtimeMs : 0;
  const sessionStartMs = typeof opts.sessionStartMs === 'number' ? opts.sessionStartMs : 0;

  if (!hasPrev) {
    const modifiedMidSession = (invocationNum > 1 || initialNumSteps > 0) && agentsMtimeMs > 0 && sessionStartMs > 0 && agentsMtimeMs > (sessionStartMs + 2000);
    if (modifiedMidSession) {
      const directive = buildModeSwitchDirective(currentMode, 'off');
      return {
        changed: true,
        systemMessage: directive.systemMessage,
        userMarkdown: directive.userMarkdown,
        nextIntensity: currentMode,
        nextAgentsMtimeMs: agentsMtimeMs
      };
    }
    return {
      changed: false,
      systemMessage: null,
      userMarkdown: null,
      nextIntensity: currentMode,
      nextAgentsMtimeMs: agentsMtimeMs
    };
  }

  if (prevMode === currentMode) {
    return {
      changed: false,
      systemMessage: null,
      userMarkdown: null,
      nextIntensity: currentMode,
      nextAgentsMtimeMs: agentsMtimeMs
    };
  }

  const directive = buildModeSwitchDirective(currentMode, prevMode);
  return {
    changed: true,
    systemMessage: directive.systemMessage,
    userMarkdown: directive.userMarkdown,
    nextIntensity: currentMode,
    nextAgentsMtimeMs: agentsMtimeMs
  };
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
  NONE_CAVEMAN_SKILLS,
  MINIMAL_CAVEMAN_SKILLS,
  CORE_CAVEMAN_SKILLS,
  getSkillsForPreset,
  INTENSITIES,
  INTENSITY_PROFILES,
  INTENSITY_LABELS,
  SAVINGS_RATIOS,
  normalizeIntensity,
  buildCavemanBlock,
  buildModeSwitchDirective,
  evaluateModeSync,
  upsertCavemanBlock,
  removeCavemanBlock,
  parseIntensity,
  estimateSavings
};
