import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

// The fixture only accepts requests on loopback. No Studio account is needed.
const bin = fileURLToPath(new URL('../bin/darkgen-mcp.mjs', import.meta.url));
for (const [tool, kind, expect] of [
  ['models_list', 'expired', 2],
  ['pricing_quote', 'expired', 2],
  ['image_generate', 'expired', 1],
  ['video_generate', 'expired', 1],
  ['unknown_tool', 'expired', 1],
  ['pricing_quote', 'wrong-error', 1],
  ['pricing_quote', 'second-404', 2],
  ['mixed', 'expired', 1],
]) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/mcp?profile=core');
    const msg = JSON.parse(input);
    const send = (status, body, more = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...more });
      res.end(JSON.stringify(body));
    };
    if (msg.method === 'initialize')
      return send(
        200,
        {
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'loopback', version: '1.0' },
          },
        },
        { 'Mcp-Session-Id': 'expired-test' },
      );
    if (msg.method === 'notifications/initialized') {
      res.writeHead(202);
      res.end();
      return;
    }
    calls.push([msg, req.headers['mcp-session-id']]);
    if (calls.length === 1 || kind === 'second-404')
      return send(404, {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32004,
          message: 'Missing session',
          data: {
            code:
              kind === 'wrong-error'
                ? 'MODEL_NOT_FOUND'
                : 'MCP_SESSION_NOT_FOUND',
          },
        },
      });
    send(200, {
      jsonrpc: '2.0',
      id: 2,
      result: { content: [{ type: 'text', text: 'recovered' }] },
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const args = {
      timeout: 8000,
      env: {
        PATH: process.env.PATH,
        DARKGEN_MCP_URL: 'http://127.0.0.1:' + server.address().port + '/mcp',
        DARKGEN_API_KEY: 'synthetic-fixture-key',
      },
    };
    const child = spawn(process.execPath, [bin, '--profile', 'core'], args);
    const done = once(child, 'close');
    let out = '',
      err = '';
    child.stdout.on('data', (x) => (out += x));
    child.stderr.on('data', (x) => (err += x));
    const req = (method, id, params) => ({
      jsonrpc: '2.0',
      method,
      id,
      params,
    });
    const call = (name, id) => req('tools/call', id, { name, arguments: {} });
    const batch =
      tool === 'mixed'
        ? [call('pricing_quote', 2), call('image_generate', 3)]
        : call(tool, 2);
    child.stdin.end(
      [
        req('initialize', 1, {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'offline', version: '1' },
        }),
        req('notifications/initialized'),
        batch,
      ]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n',
    );
    assert.equal((await done)[0], 0);
    assert(!(out + err).includes(args.env.DARKGEN_API_KEY));
    assert.equal(calls.length, expect, tool + ' ' + kind);
    assert.equal(calls[0][1], 'expired-test');
    if (expect === 2) {
      assert.deepEqual(calls[1], [calls[0][0], undefined]);
    }
    assert.equal(
      out.includes('recovered'),
      expect === 2 && kind !== 'second-404',
    );
    console.log('PASS', tool, kind, calls.length);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
