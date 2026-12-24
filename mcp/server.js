'use strict';

const { CAVEMAN_TOOL_DEFS, runCavemanScan, runCavemanCheck } = require('../lib/mcp');

let pkgVersion = '3.5.0';
try {
  pkgVersion = require('../package.json').version || pkgVersion;
} catch (_) {
  try {
    pkgVersion = require('../plugin.json').version || pkgVersion;
  } catch (_e) { /* fallback */ }
}

function sendMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendError(id, code, message) {
  if (id === undefined || id === null) return;
  sendMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (method === 'initialize') {
    sendMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'antigravity-caveman', version: pkgVersion }
      }
    });
    return;
  }

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  if (method === 'ping') {
    if (id !== undefined) sendMessage({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    sendMessage({
      jsonrpc: '2.0',
      id,
      result: { tools: CAVEMAN_TOOL_DEFS }
    });
    return;
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      let text;
      if (name === 'caveman_scan') {
        text = runCavemanScan(args);
      } else if (name === 'caveman_check') {
        text = await runCavemanCheck(args);
      } else {
        sendError(id, -32601, `Unknown tool: ${name}`);
        return;
      }
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: String(text || '') }]
        }
      });
    } catch (err) {
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Error: ${err && err.message ? err.message : String(err)}` }]
        }
      });
    }
    return;
  }

  if (id !== undefined) {
    sendError(id, -32601, `Method not found: ${method}`);
  }
}

let buffer = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  while (true) {
    // Support Content-Length framing if client uses LSP-style headers
    if (buffer.startsWith('Content-Length:')) {
      const sepIdx = buffer.indexOf('\r\n\r\n');
      if (sepIdx === -1) break;
      const header = buffer.slice(0, sepIdx);
      const lenMatch = header.match(/Content-Length:\s*(\d+)/i);
      if (!lenMatch) {
        buffer = buffer.slice(sepIdx + 4);
        continue;
      }
      const byteLen = Number(lenMatch[1]);
      const rest = buffer.slice(sepIdx + 4);
      if (Buffer.byteLength(rest, 'utf-8') < byteLen) break;
      const payload = Buffer.from(rest, 'utf-8').subarray(0, byteLen).toString('utf-8');
      buffer = Buffer.from(rest, 'utf-8').subarray(byteLen).toString('utf-8');
      try {
        handleRequest(JSON.parse(payload)).catch(() => {});
      } catch (_) { /* ignore malformed */ }
      continue;
    }

    const nlIdx = buffer.indexOf('\n');
    if (nlIdx === -1) break;
    const line = buffer.slice(0, nlIdx).trim();
    buffer = buffer.slice(nlIdx + 1);
    if (!line) continue;
    try {
      handleRequest(JSON.parse(line)).catch(() => {});
    } catch (_) { /* ignore malformed */ }
  }
});

process.stdin.on('error', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
