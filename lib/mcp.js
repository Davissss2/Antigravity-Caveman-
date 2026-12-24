'use strict';

const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { SKIP_DIRS } = require('./snapshot');
const { BLOCKED_LOCKFILES, BLOAT_FILE_REGEX, BINARY_ARCHIVE_EXT_REGEX } = require('./quota');
const { DIFF_EXCLUDE_PATHSPECS } = require('./transcript');

const MAX_TOOL_OUTPUT_CHARS = 6000;
const MAX_SCAN_OPS = 8;
const MAX_CHECK_CMDS = 6;
const MAX_SLICE_LINES = 200;

const DESTRUCTIVE_CMD_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f\b|\brm\s+-[a-z]*f[a-z]*r\b/i,
  /\brmdir\s+\/s\b|\bdel\s+\/[a-z]*s\b/i,
  /\bRemove-Item\b[^\n]*-Recurse\b/i,
  /\bgit\s+push\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bgit\s+checkout\s+--\s+\./i,
  /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i,
  /\b(format|mkfs|fdisk|diskpart|shutdown|reboot)\b/i,
  /\bdd\s+if=/i
];

// Ultra-lean MCP tool schemas (<240 tokens total)
const CAVEMAN_TOOL_DEFS = [
  {
    name: 'caveman_scan',
    description: 'Batch read-only repo probe (tree|grep|outline|slices|git) in 1 call. Output capped 6KB.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Workspace absolute path' },
        ops: {
          type: 'array',
          description: 'Up to 8 ops: {op:"tree"|"grep"|"outline"|"slices"|"git", pattern?, path?, paths?, start?, end?, max?}',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['tree', 'grep', 'outline', 'slices', 'git'] },
              pattern: { type: 'string' },
              path: { type: 'string' },
              paths: { type: 'array', items: { type: 'string' } },
              start: { type: 'integer' },
              end: { type: 'integer' },
              max: { type: 'integer' }
            },
            required: ['op']
          }
        }
      },
      required: ['cwd', 'ops']
    }
  },
  {
    name: 'caveman_check',
    description: 'Run up to 6 lint/test/build checks in parallel; returns pass summary or failures only (capped 6KB). Blocks destructive commands.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Workspace absolute path' },
        cmds: { type: 'array', items: { type: 'string' }, description: 'Shell commands to run in parallel' },
        timeoutMs: { type: 'integer', description: 'Per-command timeout ms (default 30000)' }
      },
      required: ['cwd', 'cmds']
    }
  }
];

let cachedRgAvailable = null;

function isRgAvailable() {
  if (cachedRgAvailable !== null) return cachedRgAvailable;
  try {
    const res = cp.spawnSync('rg', ['--version'], {
      timeout: 1500,
      windowsHide: true,
      stdio: 'ignore'
    });
    cachedRgAvailable = res.status === 0;
  } catch (_) {
    cachedRgAvailable = false;
  }
  return cachedRgAvailable;
}

function isDestructiveCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return true;
  return DESTRUCTIVE_CMD_PATTERNS.some((re) => re.test(s));
}

function capOutput(text, maxChars = MAX_TOOL_OUTPUT_CHARS) {
  const str = String(text || '');
  if (str.length <= maxChars) return str;
  const dropped = str.length - maxChars;
  return `${str.slice(0, maxChars - 48)}\n...[truncated ${dropped} chars; narrow query/range]`;
}

function resolveSafePath(cwd, relOrAbs) {
  const root = path.resolve(cwd);
  const full = path.isAbsolute(relOrAbs) ? path.resolve(relOrAbs) : path.resolve(root, relOrAbs);
  return { root, full };
}

function shouldSkipScanFile(name) {
  const lower = name.toLowerCase();
  if (BLOCKED_LOCKFILES.has(lower)) return true;
  if (BLOAT_FILE_REGEX.test(lower)) return true;
  if (BINARY_ARCHIVE_EXT_REGEX.test(lower)) return true;
  if (/\.(png|jpe?g|webp|gif|ico|bmp|pdf|xlsx?|docx?|pptx?|mp3|mp4|wav|webm|woff2?|ttf|eot)$/i.test(lower)) return true;
  return false;
}

function opTree(cwd, spec) {
  const target = spec.path ? resolveSafePath(cwd, spec.path).full : path.resolve(cwd);
  const max = Math.min(120, Math.max(10, Number(spec.max) || 60));
  const files = [];
  const omitted = new Map();

  function walk(dir, depth) {
    if (files.length >= max || depth > 4) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    entries.sort((a, b) => (a.isDirectory() !== b.isDirectory() ? (a.isDirectory() ? -1 : 1) : a.name.localeCompare(b.name)));
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(target, full).replace(/\\/g, '/');
      if (e.isDirectory()) {
        if (files.length >= max) {
          omitted.set(rel, (omitted.get(rel) || 0) + 1);
          continue;
        }
        walk(full, depth + 1);
      } else if (e.isFile()) {
        if (files.length >= max) return;
        files.push(rel);
      }
    }
  }

  walk(target, 0);
  if (files.length === 0) return '(empty)';
  const suffix = omitted.size > 0 ? `\n...capped at ${max} files` : '';
  return files.join('\n') + suffix;
}

function opGrepNode(searchRoot, pattern, maxMatches) {
  let re;
  try {
    re = new RegExp(pattern, 'i');
  } catch (_) {
    const escaped = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = new RegExp(escaped, 'i');
  }
  const matches = [];

  function walk(dir, depth) {
    if (matches.length >= maxMatches || depth > 6) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of entries) {
      if (matches.length >= maxMatches) return;
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        if (shouldSkipScanFile(e.name)) continue;
        try {
          const st = fs.statSync(full);
          if (st.size === 0 || st.size > 512 * 1024) continue;
          const raw = fs.readFileSync(full, 'utf-8');
          const lines = raw.split(/\r?\n/);
          const rel = path.relative(searchRoot, full).replace(/\\/g, '/');
          for (let i = 0; i < lines.length; i++) {
            if (re.test(lines[i])) {
              matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
              if (matches.length >= maxMatches) return;
            }
          }
        } catch (_) { /* ignore unreadable */ }
      }
    }
  }

  if (fs.existsSync(searchRoot) && fs.statSync(searchRoot).isFile()) {
    try {
      const raw = fs.readFileSync(searchRoot, 'utf-8');
      const lines = raw.split(/\r?\n/);
      const base = path.basename(searchRoot);
      for (let i = 0; i < lines.length && matches.length < maxMatches; i++) {
        if (re.test(lines[i])) {
          matches.push(`${base}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
        }
      }
    } catch (_) { /* ignore */ }
  } else {
    walk(searchRoot, 0);
  }
  return matches;
}

function opGrep(cwd, spec) {
  const pattern = String(spec.pattern || '').trim();
  if (!pattern) return '(missing pattern)';
  const searchRoot = spec.path ? resolveSafePath(cwd, spec.path).full : path.resolve(cwd);
  const max = Math.min(80, Math.max(5, Number(spec.max) || 35));

  if (isRgAvailable()) {
    try {
      const args = [
        '--no-heading',
        '--line-number',
        '--ignore-case',
        '--max-filesize', '512K',
        '--max-count', '10',
        '--glob', '!node_modules/**',
        '--glob', '!.git/**',
        '--glob', '!dist/**',
        '--glob', '!build/**',
        '--glob', '!*.min.*',
        '--glob', '!*.map',
        '--glob', '!*lock*',
        '--',
        pattern,
        searchRoot
      ];
      const res = cp.spawnSync('rg', args, {
        cwd: path.resolve(cwd),
        timeout: 4000,
        encoding: 'utf-8',
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024
      });
      if (res.status === 0 || res.status === 1) {
        const lines = (res.stdout || '').split(/\r?\n/).filter(Boolean);
        if (lines.length === 0) return '(no matches)';
        const rootNorm = path.resolve(cwd);
        const trimmed = lines.slice(0, max).map((line) => {
          const clean = line.startsWith(rootNorm)
            ? line.slice(rootNorm.length).replace(/^[\\/]/, '')
            : line;
          return clean.replace(/\\/g, '/').slice(0, 180);
        });
        const more = lines.length > max ? `\n...(+${lines.length - max} more)` : '';
        return trimmed.join('\n') + more;
      }
    } catch (_) {
      // Fallback to pure Node grep below
    }
  }

  const matches = opGrepNode(searchRoot, pattern, max);
  return matches.length ? matches.join('\n') : '(no matches)';
}

const OUTLINE_REGEXES = [
  /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/,
  /^\s*(?:export\s+)?class\s+([A-Za-z0-9_$]+)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/,
  /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z0-9_$]+)/,
  /^\s*(?:async\s+)?def\s+([A-Za-z0-9_]+)\s*\(/,
  /^\s*(?:public|private|protected|static|\s)*function\s+([A-Za-z0-9_]+)\s*\(/,
  /^\s*(?:func|type)\s+(?:\([^)]+\)\s+)?([A-Za-z0-9_]+)/,
  /^\s*(?:pub\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl)\s+([A-Za-z0-9_]+)/,
  /^(#{1,3}\s+.+)$/
];

function outlineSingleFile(filePath, relLabel, maxSymbols = 50) {
  try {
    const st = fs.statSync(filePath);
    if (st.size > 512 * 1024) return `${relLabel}: (skipped >512KB)`;
    const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/);
    const hits = [];
    for (let i = 0; i < lines.length && hits.length < maxSymbols; i++) {
      const line = lines[i];
      for (const re of OUTLINE_REGEXES) {
        const m = line.match(re);
        if (m) {
          hits.push(`L${i + 1}: ${line.trim().slice(0, 90)}`);
          break;
        }
      }
    }
    return `${relLabel} (${lines.length}L):\n${hits.length ? hits.join('\n') : '  (no top-level symbols)'}`;
  } catch (err) {
    return `${relLabel}: error (${err.code || err.message})`;
  }
}

function opOutline(cwd, spec) {
  const list = Array.isArray(spec.paths) && spec.paths.length > 0
    ? spec.paths
    : (spec.path ? [spec.path] : []);
  if (list.length === 0) return '(missing path/paths)';
  const max = Math.min(80, Math.max(10, Number(spec.max) || 40));
  return list.slice(0, 6).map((p) => {
    const { root, full } = resolveSafePath(cwd, p);
    const rel = path.relative(root, full).replace(/\\/g, '/') || path.basename(full);
    return outlineSingleFile(full, rel, max);
  }).join('\n\n');
}

function opSlices(cwd, spec) {
  if (!spec.path) return '(missing path)';
  const { root, full } = resolveSafePath(cwd, spec.path);
  const rel = path.relative(root, full).replace(/\\/g, '/') || path.basename(full);
  if (shouldSkipScanFile(path.basename(full))) {
    return `${rel}: skipped (binary/lockfile/minified)`;
  }
  try {
    const lines = fs.readFileSync(full, 'utf-8').split(/\r?\n/);
    const start = Math.max(1, Number(spec.start) || 1);
    const reqEnd = Number(spec.end) || (start + 79);
    const end = Math.min(lines.length, Math.max(start, Math.min(reqEnd, start + MAX_SLICE_LINES - 1)));
    const body = [];
    for (let i = start; i <= end; i++) {
      body.push(`${i}|${lines[i - 1]}`);
    }
    return `${rel} L${start}-${end}/${lines.length}:\n${body.join('\n')}`;
  } catch (err) {
    return `${rel}: error (${err.code || err.message})`;
  }
}

function opGit(cwd, spec) {
  const mode = String(spec.pattern || 'status').trim().toLowerCase();
  let args;
  if (mode === 'status') args = ['status', '--short'];
  else if (mode === 'diff-stat') args = ['diff', '--stat', '--', '.', ...DIFF_EXCLUDE_PATHSPECS];
  else if (mode === 'diff') args = ['diff', '--', '.', ...DIFF_EXCLUDE_PATHSPECS];
  else if (mode === 'staged') args = ['diff', '--cached', '--', '.', ...DIFF_EXCLUDE_PATHSPECS];
  else if (mode === 'log') args = ['log', '-n', String(Math.min(20, Number(spec.max) || 8)), '--oneline'];
  else return `(unsupported git op "${mode}"; use status|diff-stat|diff|staged|log)`;

  try {
    const out = cp.execFileSync('git', args, {
      cwd: path.resolve(cwd),
      timeout: 4000,
      encoding: 'utf-8',
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024
    }).trim();
    return out || '(clean/empty)';
  } catch (err) {
    return `git error: ${(err.stderr || err.message || '').toString().trim().slice(0, 200)}`;
  }
}

function runCavemanScan(args = {}) {
  const cwd = args.cwd ? path.resolve(String(args.cwd)) : process.cwd();
  const ops = Array.isArray(args.ops) ? args.ops.slice(0, MAX_SCAN_OPS) : [];
  if (ops.length === 0) {
    return 'caveman_scan: ops array required.';
  }
  const sections = [];
  for (let i = 0; i < ops.length; i++) {
    const spec = ops[i] || {};
    const label = `## [${spec.op || 'unknown'}]${spec.pattern ? ` ${spec.pattern}` : ''}${spec.path ? ` (${spec.path})` : ''}`;
    let out;
    if (spec.op === 'tree') out = opTree(cwd, spec);
    else if (spec.op === 'grep') out = opGrep(cwd, spec);
    else if (spec.op === 'outline') out = opOutline(cwd, spec);
    else if (spec.op === 'slices') out = opSlices(cwd, spec);
    else if (spec.op === 'git') out = opGit(cwd, spec);
    else out = `(unknown op "${spec.op}")`;
    sections.push(`${label}\n${out}`);
  }
  return capOutput(sections.join('\n\n'));
}

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

function condenseFailureOutput(stdout, stderr, maxChars = 1800) {
  const combined = stripAnsi([stderr, stdout].filter(Boolean).join('\n')).trim();
  if (!combined) return '(no output)';
  const lines = combined.split(/\r?\n/).filter((l) => l.trim().length > 0);
  // Keep failure-signal lines + tail context
  const signalLines = lines.filter((l) => /(error|fail|✖|assertion|exception|traceback|exit|ts\d{4}|syntaxerror|typeerror|referenceerror)/i.test(l));
  const picked = signalLines.length > 0
    ? [...signalLines.slice(0, 20), ...lines.slice(-10)]
    : lines.slice(-25);
  const deduped = Array.from(new Set(picked));
  return capOutput(deduped.join('\n'), maxChars);
}

function runSingleCheck(cmd, cwd, timeoutMs) {
  return new Promise((resolve) => {
    if (isDestructiveCommand(cmd)) {
      resolve({
        cmd,
        ok: false,
        blocked: true,
        ms: 0,
        output: '[BLOCKED] Destructive command refused by caveman_check guard.'
      });
      return;
    }
    const t0 = Date.now();
    cp.exec(cmd, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf-8'
    }, (err, stdout, stderr) => {
      const ms = Date.now() - t0;
      if (!err) {
        const summaryLine = stripAnsi(stdout || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-2)
          .join(' | ')
          .slice(0, 140);
        resolve({ cmd, ok: true, blocked: false, ms, output: summaryLine });
        return;
      }
      resolve({
        cmd,
        ok: false,
        blocked: false,
        code: typeof err.code === 'number' ? err.code : 1,
        ms,
        output: condenseFailureOutput(stdout, stderr)
      });
    });
  });
}

async function runCavemanCheck(args = {}) {
  const cwd = args.cwd ? path.resolve(String(args.cwd)) : process.cwd();
  const cmds = Array.isArray(args.cmds)
    ? args.cmds.map((c) => String(c || '').trim()).filter(Boolean).slice(0, MAX_CHECK_CMDS)
    : [];
  if (cmds.length === 0) {
    return 'caveman_check: cmds array required.';
  }
  const timeoutMs = Math.min(120000, Math.max(2000, Number(args.timeoutMs) || 30000));
  const t0 = Date.now();
  const results = await Promise.all(cmds.map((cmd) => runSingleCheck(cmd, cwd, timeoutMs)));
  const wallMs = Date.now() - t0;
  const passed = results.filter((r) => r.ok).length;

  const lines = [`Checks: ${passed}/${results.length} passed (${wallMs}ms)`];
  for (const r of results) {
    if (r.ok) {
      lines.push(`[PASS] ${r.cmd} (${r.ms}ms)${r.output ? ` — ${r.output}` : ''}`);
    } else if (r.blocked) {
      lines.push(`[BLOCKED] ${r.cmd}\n${r.output}`);
    } else {
      lines.push(`[FAIL exit ${r.code}] ${r.cmd} (${r.ms}ms)\n${r.output}`);
    }
  }
  return capOutput(lines.join('\n'));
}

module.exports = {
  MAX_TOOL_OUTPUT_CHARS,
  CAVEMAN_TOOL_DEFS,
  isDestructiveCommand,
  capOutput,
  runCavemanScan,
  runCavemanCheck
};
