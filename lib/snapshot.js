'use strict';

const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'dist',
  'build',
  'out',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
  '.turbo',
  '.cache',
  '.idea',
  '.vscode'
]);

function detectStack(cwd) {
  const tags = [];
  const scripts = [];
  const exists = (rel) => {
    try { return fs.existsSync(path.join(cwd, rel)); } catch (_) { return false; }
  };

  if (exists('package.json')) {
    tags.push('Node');
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf-8'));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.typescript || exists('tsconfig.json')) tags.push('TS');
      if (deps.next) tags.push('Next.js');
      else if (deps.react) tags.push('React');
      else if (deps.vue) tags.push('Vue');
      else if (deps.svelte) tags.push('Svelte');
      if (deps.tailwindcss) tags.push('Tailwind');
      if (deps.vite) tags.push('Vite');
      if (pkg.engines && pkg.engines.vscode) tags.push('VSCode-Ext');
      const s = pkg.scripts || {};
      for (const k of ['lint', 'test', 'build', 'typecheck', 'check']) {
        if (s[k]) scripts.push(k);
      }
    } catch (_) { /* ignore malformed package.json */ }
  }
  if (exists('pyproject.toml') || exists('requirements.txt')) tags.push('Python');
  if (exists('composer.json')) tags.push('PHP');
  if (exists('Cargo.toml')) tags.push('Rust');
  if (exists('go.mod')) tags.push('Go');
  if (exists('Dockerfile') || exists('docker-compose.yml')) tags.push('Docker');
  if (exists('plugin.json') && exists('hooks.json')) tags.push('AGY-Plugin');

  return { tags, scripts };
}

function listCompactTree(cwd, maxEntries = 36) {
  const items = [];
  let top;
  try {
    top = fs.readdirSync(cwd, { withFileTypes: true });
  } catch (_) {
    return items;
  }
  top.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  for (const entry of top) {
    if (items.length >= maxEntries) break;
    if (SKIP_DIRS.has(entry.name)) continue;
    if (entry.isDirectory()) {
      let children = [];
      try {
        children = fs.readdirSync(path.join(cwd, entry.name), { withFileTypes: true })
          .filter((c) => !SKIP_DIRS.has(c.name))
          .sort((a, b) => (a.isDirectory() !== b.isDirectory() ? (a.isDirectory() ? -1 : 1) : a.name.localeCompare(b.name)));
      } catch (_) { /* ignore */ }
      const preview = children.slice(0, 6).map((c) => (c.isDirectory() ? `${c.name}/` : c.name));
      const more = children.length > 6 ? `, +${children.length - 6}` : '';
      items.push(preview.length ? `${entry.name}/ (${preview.join(', ')}${more})` : `${entry.name}/`);
    } else if (entry.isFile()) {
      items.push(entry.name);
    }
  }
  return items;
}

function readGitBrief(cwd) {
  try {
    if (!fs.existsSync(path.join(cwd, '.git'))) return null;
    const branch = cp.execFileSync('git', ['branch', '--show-current'], {
      cwd,
      timeout: 1500,
      encoding: 'utf-8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    const statusRaw = cp.execFileSync('git', ['status', '--short'], {
      cwd,
      timeout: 1500,
      encoding: 'utf-8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    const dirtyLines = statusRaw ? statusRaw.split(/\r?\n/).filter(Boolean) : [];
    return {
      branch: branch || 'detached',
      dirtyCount: dirtyLines.length
    };
  } catch (_) {
    return null;
  }
}

function buildWorkspaceSnapshot(cwd, opts = {}) {
  if (!cwd || typeof cwd !== 'string') return null;
  let resolved;
  try {
    resolved = path.resolve(cwd);
    if (!fs.statSync(resolved).isDirectory()) return null;
  } catch (_) {
    return null;
  }

  const maxChars = Math.max(300, Number(opts.maxChars) || 950);
  const name = path.basename(resolved) || resolved;
  const { tags, scripts } = detectStack(resolved);
  const tree = listCompactTree(resolved, Number(opts.maxEntries) || 32);
  if (tree.length === 0 && tags.length === 0) return null;

  const git = opts.skipGit ? null : readGitBrief(resolved);
  const headerParts = [`[Caveman Repo Map] ${name}`];
  if (tags.length) headerParts.push(`stack:${tags.join('+')}`);
  if (git) headerParts.push(`git:${git.branch}${git.dirtyCount > 0 ? `(${git.dirtyCount} dirty)` : '(clean)'}`);
  if (scripts.length) headerParts.push(`npm:${scripts.join(',')}`);

  const lines = [headerParts.join(' | ')];
  if (tree.length) {
    lines.push(`Layout: ${tree.join(' · ')}`);
  }

  let text = lines.join('\n');
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars - 3)}...`;
  }
  return text;
}

module.exports = {
  SKIP_DIRS,
  detectStack,
  listCompactTree,
  buildWorkspaceSnapshot
};
