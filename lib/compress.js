'use strict';

const path = require('path');

const COMPRESSIBLE_EXTS = new Set(['.md', '.txt', '.typ', '.typst', '.tex']);
const MAX_COMPRESS_FILE_BYTES = 500 * 1024;

const SENSITIVE_BASENAME_REGEX = /^(\.env(\..+)?|\.netrc|credentials(\..+)?|secrets?(\..+)?|passwords?(\..+)?|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|authorized_keys|known_hosts|.*\.(pem|key|p12|pfx|crt|cer|jks|keystore|asc|gpg))$/i;
const SENSITIVE_PATH_PARTS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker']);
const SENSITIVE_NAME_TOKENS = [
  'secret',
  'credential',
  'password',
  'passwd',
  'apikey',
  'accesskey',
  'token',
  'privatekey'
];

const PROTECT_SPAN_REGEX = /`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)]+|(?:\.\/|\.\.\/|\/|[A-Za-z]:\\)[\w\-/\\.]+/g;

const LOCAL_PHRASE_REPLACEMENTS = [
  [/\bin order to\b/gi, 'to'],
  [/\bmake sure to\b/gi, 'ensure'],
  [/\bthe reason (?:is )?(?:that|because)\b/gi, 'because'],
  [/\bdue to the fact that\b/gi, 'because'],
  [/\bat this point in time\b/gi, 'now'],
  [/\ba large number of\b/gi, 'many'],
  [/\bwith respect to\b/gi, 'for'],
  [/\bin addition to\b/gi, 'plus'],
  [/\byou should always\b/gi, ''],
  [/\byou should\b/gi, ''],
  [/\bplease note that\b/gi, ''],
  [/\bit is important to\b/gi, ''],
  [/\bit might be worth\b/gi, ''],
  [/\byou could consider\b/gi, ''],
  [/\bremember to\b/gi, ''],
  [/\bimplement a solution for\b/gi, 'fix'],
  [/\butilize\b/gi, 'use'],
  [/\bextensive\b/gi, 'big'],
  [/\bcon el objetivo de\b/gi, 'para'],
  [/\bcon el fin de\b/gi, 'para'],
  [/\bes importante que\b/gi, ''],
  [/\baseg[uú]rate de\b/gi, ''],
  [/\bpor lo tanto\b/gi, '=>'],
  [/\bsin embargo\b/gi, 'pero'],
  [/\bten en cuenta que\b/gi, ''],
  [/\bde forma autom[aá]tica\b/gi, 'auto'],
  [/\bpara poder\b/gi, 'para']
];

const LOCAL_FILLER_REGEX = /\b(?:just|really|basically|actually|simply|essentially|generally|literally|definitely|certainly|furthermore|additionally|moreover|however|b[aá]sicamente|realmente|simplemente|actualmente|literalmente|esencialmente|adem[aá]s)\b/gi;
const LOCAL_EN_THE_AN_REGEX = /\b(?:the|an)\b(?=\s+[A-Za-z])/gi;
const LOCAL_EN_A_REGEX = /\ba\b(?=\s+[a-z])/g;
const LOCAL_EN_A_START_REGEX = /^A(?=\s+[a-z])/;
const ROMANCE_INDICATOR_REGEX = /[áéíóúüñçãõ¿¡]|\b(?:el|la|los|las|un|una|unos|unas|del|al|para|por|con|sin|que|como|pero|donde|cuando|desde|hasta|sobre|entre|hacia|este|esta|estos|estas|ese|esa|eso|puede|debe|hacer|usar|ir|ver|son|hay|muy|mas|conectar|enviar|acceder|pasar|volver|apuntar|llamar|migrar|subir|bajar|cambiar|mover|copiar|llevar|evitar|crear|leer|escribir|guardar|borrar)\b/i;

function estimateTokensFromBytes(bytes) {
  return Math.round((bytes || 0) / 4);
}

function isCompressibleFile(filePath) {
  if (!filePath) return false;
  const base = path.basename(filePath).toLowerCase();
  if (base.endsWith('.original.md')) return false;
  const ext = path.extname(filePath).toLowerCase();
  return ext === '' || COMPRESSIBLE_EXTS.has(ext);
}

function isSensitiveCompressPath(filePath) {
  if (!filePath) return false;
  const base = path.basename(filePath);
  if (SENSITIVE_BASENAME_REGEX.test(base)) return true;
  const parts = path.resolve(filePath).split(path.sep).map((p) => p.toLowerCase());
  if (parts.some((p) => SENSITIVE_PATH_PARTS.has(p))) return true;
  const normalizedBase = base.toLowerCase().replace(/[_\-\s.]/g, '');
  return SENSITIVE_NAME_TOKENS.some((tok) => normalizedBase.includes(tok));
}

function isLikelyRomanceProse(text) {
  return ROMANCE_INDICATOR_REGEX.test(String(text || ''));
}

function compressProseSegment(text) {
  const tokens = [];
  let masked = String(text || '').replace(PROTECT_SPAN_REGEX, (m) => {
    const idx = tokens.length;
    tokens.push(m);
    return `\x00P${idx}\x00`;
  });

  const romance = isLikelyRomanceProse(masked);

  for (const [re, repl] of LOCAL_PHRASE_REPLACEMENTS) {
    masked = masked.replace(re, repl);
  }
  masked = masked.replace(LOCAL_FILLER_REGEX, '');
  masked = masked.replace(LOCAL_EN_THE_AN_REGEX, '');
  if (!romance) {
    masked = masked.replace(LOCAL_EN_A_REGEX, '');
    masked = masked.replace(LOCAL_EN_A_START_REGEX, '');
  }

  masked = masked
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])\s*\1+/g, '$1')
    .replace(/^\s*[,;:]\s*/, '')
    .trim();

  for (let i = 0; i < tokens.length; i++) {
    // Function replacement avoids $-pattern corruption ($&, $1, $$) inside code/URLs
    masked = masked.replace(`\x00P${i}\x00`, () => tokens[i]);
  }
  return masked;
}

function extractStructureSignature(text) {
  const lines = String(text || '').split(/\r?\n/);
  const headings = [];
  const fences = [];
  const urls = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let curFence = [];

  for (const line of lines) {
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (!inFence && fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[2][0];
      fenceLen = fenceMatch[2].length;
      curFence = [line];
      continue;
    }
    if (inFence) {
      curFence.push(line);
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        fences.push(curFence.join('\n'));
        curFence = [];
        inFence = false;
      }
      continue;
    }
    if (/^\s*#{1,6}\s/.test(line)) {
      headings.push(line.trim());
    }
    const foundUrls = line.match(/https?:\/\/[^\s)]+/g);
    if (foundUrls) {
      for (const u of foundUrls) urls.push(u);
    }
  }
  if (inFence && curFence.length) {
    fences.push(curFence.join('\n'));
  }
  return { headings, fences, urls };
}

function validateCompressedMarkdown(original, compressed) {
  const before = extractStructureSignature(original);
  const after = extractStructureSignature(compressed);
  const errors = [];

  if (before.headings.length !== after.headings.length || before.headings.some((h, i) => h !== after.headings[i])) {
    errors.push('Heading mismatch after compression');
  }
  if (before.fences.length !== after.fences.length || before.fences.some((f, i) => f !== after.fences[i])) {
    errors.push('Code fence mismatch after compression');
  }
  const afterUrlSet = new Set(after.urls);
  for (const u of before.urls) {
    if (!afterUrlSet.has(u)) {
      errors.push(`Missing URL after compression: ${u}`);
      break;
    }
  }
  return { isValid: errors.length === 0, errors };
}

function compressMarkdownLocal(rawText) {
  const original = String(rawText || '');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const fmMatch = original.match(/^(---\r?\n[\s\S]*?\r?\n---\r?\n)([\s\S]*)$/);
  const frontmatter = fmMatch ? fmMatch[1] : '';
  const body = fmMatch ? fmMatch[2] : original;

  const lines = body.split(/\r?\n/);
  const out = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let consecutiveBlanks = 0;

  for (const line of lines) {
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (!inFence && fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[2][0];
      fenceLen = fenceMatch[2].length;
      consecutiveBlanks = 0;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        inFence = false;
      }
      continue;
    }

    if (!line.trim()) {
      consecutiveBlanks++;
      if (consecutiveBlanks <= 1) {
        out.push(line);
      }
      continue;
    }
    consecutiveBlanks = 0;

    if (
      /^\s*#{1,6}\s/.test(line)
      || /^\s*([-*_])\1{2,}\s*$/.test(line)
      || /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(line)
      || /^(?: {4}|\t)/.test(line)
    ) {
      out.push(line);
      continue;
    }

    const prefixMatch = line.match(/^(\s*(?:[-*+]|\d+\.|>)\s+(?:\[[ xX]\]\s+)?)(.*)$/);
    if (prefixMatch) {
      const compressedLine = compressProseSegment(prefixMatch[2]);
      out.push(compressedLine ? `${prefixMatch[1]}${compressedLine}` : line);
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.split('|');
      const rebuilt = cells.map((cell, idx) => {
        if (idx === 0 || idx === cells.length - 1) return cell;
        const c = compressProseSegment(cell);
        return ` ${c || cell.trim()} `;
      }).join('|');
      out.push(rebuilt);
      continue;
    }

    const compressedLine = compressProseSegment(line);
    out.push(compressedLine || line);
  }

  const collapsed = out.join(eol);
  const compressed = frontmatter + collapsed;
  const validation = validateCompressedMarkdown(original, compressed);
  const safeCompressed = validation.isValid ? compressed : original;

  const originalBytes = Buffer.byteLength(original, 'utf-8');
  const compressedBytes = Buffer.byteLength(safeCompressed, 'utf-8');
  const savedPct = originalBytes > 0
    ? Math.max(0, Math.round(((originalBytes - compressedBytes) / originalBytes) * 100))
    : 0;

  return {
    compressed: safeCompressed,
    originalBytes,
    compressedBytes,
    savedPct,
    valid: validation.isValid,
    validationErrors: validation.errors
  };
}

function compressSkillFrontmatter(rawText) {
  const original = String(rawText || '');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const fmMatch = original.match(/^(---\r?\n)([\s\S]*?)(\r?\n---)([\s\S]*)$/);
  if (!fmMatch) {
    return { updated: original, beforeTokens: 0, afterTokens: 0, savedTokens: 0 };
  }

  const [, openDelim, fmBody, closeDelim, rest] = fmMatch;
  const beforeTokens = estimateTokensFromBytes(Buffer.byteLength(fmBody, 'utf-8'));

  const lines = fmBody.split(/\r?\n/);
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const descMatch = line.match(/^description\s*:\s*(.*)$/);
    if (!descMatch) {
      out.push(line);
      i++;
      continue;
    }

    const inlineVal = descMatch[1].trim();
    if (inlineVal === '>' || inlineVal === '|' || inlineVal === '>-' || inlineVal === '|-' || inlineVal === '') {
      const blockLines = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || !lines[i].trim())) {
        if (lines[i].trim()) blockLines.push(lines[i].trim());
        i++;
      }
      const joined = blockLines.join(' ');
      const compressed = compressProseSegment(joined);
      out.push('description: >');
      out.push(`  ${compressed || joined}`);
    } else {
      const stripped = inlineVal.replace(/^["']|["']$/g, '');
      const compressed = compressProseSegment(stripped);
      out.push('description: >');
      out.push(`  ${compressed || stripped}`);
      i++;
    }
  }

  const newFmBody = out.join(eol);
  const afterTokens = estimateTokensFromBytes(Buffer.byteLength(newFmBody, 'utf-8'));
  const updated = `${openDelim}${newFmBody}${closeDelim}${rest}`;
  return {
    updated,
    beforeTokens,
    afterTokens,
    savedTokens: Math.max(0, beforeTokens - afterTokens)
  };
}

module.exports = {
  COMPRESSIBLE_EXTS,
  MAX_COMPRESS_FILE_BYTES,
  isCompressibleFile,
  isSensitiveCompressPath,
  isLikelyRomanceProse,
  compressProseSegment,
  validateCompressedMarkdown,
  compressMarkdownLocal,
  compressSkillFrontmatter
};
