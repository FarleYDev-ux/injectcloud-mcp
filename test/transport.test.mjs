import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer as createNetServer } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { loadConfig } from '../dist/config.js';
import { InjectCloudApi } from '../dist/api.js';
import { Redactor } from '../dist/safety.js';
import { createGateway, listenHttp } from '../dist/http.js';
import { baseEnv, API_KEY, MCP_TOKEN, SECRET, harness, data } from './helpers.mjs';

async function rpcBody(response) {
  const text = await response.text();
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const message = text.split('\n').find(line => line.startsWith('data: '));
    return JSON.parse(message.slice(6));
  }
  return JSON.parse(text);
}

async function gatewayFor(t) {
  const config = await loadConfig(baseEnv, true);
  const api = new InjectCloudApi(config, new Redactor(), async () => { throw new Error('Unexpected upstream API call'); });
  const gateway = createGateway(config, api);
  t.after(() => gateway.close());
  const post = (body, headers = {}, url = config.http.publicUrl.href) => gateway.fetch(new Request(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${MCP_TOKEN}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
  return { gateway, post };
}

test('HTTP rejects missing/wrong tokens, API-key substitution, DNS rebinding and foreign origins', async t => {
  const { post } = await gatewayFor(t);
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  assert.equal((await post(request, { Authorization: '' })).status, 401);
  assert.equal((await post(request, { Authorization: `Bearer ${API_KEY}` })).status, 401);
  assert.equal((await post(request, { Authorization: `Bearer icmcp_${'0'.repeat(64)}` })).status, 401);
  assert.equal((await post(request, { Host: 'attacker.example' })).status, 403);
  assert.equal((await post(request, { Origin: 'https://attacker.example' })).status, 403);
  assert.equal((await post(request, {}, 'https://attacker.example/mcp')).status, 403);
});

test('HTTP validates content types, body limits, JSON shape and paths', async t => {
  const { post, gateway } = await gatewayFor(t);
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  assert.equal((await post(message, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(message, { 'Content-Encoding': 'gzip' })).status, 415);
  assert.equal((await post('not-json')).status, 400);
  assert.equal((await post([message])).status, 400);
  assert.equal((await post(' '.repeat(512 * 1024 + 1))).status, 413);
  assert.equal((await post(message, { 'content-length': '600000' })).status, 413);
  assert.equal((await post(message, {}, 'https://mcp.example.test/mcp?token=x')).status, 404);
  assert.equal((await gateway.fetch(new Request('https://mcp.example.test/mcp', { headers: { Authorization: `Bearer ${MCP_TOKEN}` } }))).status, 405);
  const health = await gateway.fetch(new Request('https://mcp.example.test/healthz'));
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await health.json(), { ok: true, service: 'injectcloud-mcp', version: '1.1.0' });
});

test('legacy 2025-11-25 initialize and tool discovery work alongside current SDK clients', async t => {
  const { post } = await gatewayFor(t);
  const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'legacy-test', version: '1' } } });
  assert.equal(init.status, 200);
  assert.equal((await rpcBody(init)).result.protocolVersion, '2025-11-25');
  const result = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'mcp-protocol-version': '2025-11-25' });
  assert.equal(result.status, 200);
  assert.equal((await rpcBody(result)).result.tools.length, 14);
});

test('HTTP token rotation takes effect on the next request without creating sessions', async t => {
  const config = await loadConfig(baseEnv, true);
  let current = MCP_TOKEN;
  config.http.token = async () => current;
  const gateway = createGateway(config, new InjectCloudApi(config, new Redactor()));
  t.after(() => gateway.close());
  const send = () => gateway.fetch(new Request(config.http.publicUrl, {
    method: 'POST', headers: { Authorization: `Bearer ${MCP_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }));
  const success = await send();
  assert.equal(success.status, 200);
  assert.equal(success.headers.get('mcp-session-id'), null);
  await success.text();
  current = `icmcp_${'1'.repeat(64)}`;
  assert.equal((await send()).status, 401);
});

test('HTTP has a bounded request rate, including invalid authentication attempts', async t => {
  const { post } = await gatewayFor(t);
  let limited = false;
  for (let i = 0; i < 65; i++) {
    const response = await post({}, { Authorization: '' });
    if (response.status === 429) { limited = true; assert.equal(response.headers.get('retry-after'), '1'); break; }
  }
  assert.equal(limited, true);
});

test('HTTP request cancellation propagates to the upstream API without replay', async t => {
  let apiSignal;
  let started;
  const pending = new Promise(resolve => { started = resolve; });
  const h = await harness(t, { respond: call => {
    apiSignal = call.signal;
    started();
    return new Promise((_, reject) => call.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  } });
  const controller = new AbortController();
  const request = h.gateway.fetch(new Request(h.config.http.publicUrl, {
    method: 'POST', signal: controller.signal,
    headers: { Authorization: `Bearer ${MCP_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_app', arguments: { appId: 'app_owned' } } }),
  }));
  await pending;
  controller.abort();
  await (await request).text();
  assert.equal(apiSignal.aborted, true);
  assert.equal(h.calls.length, 1);
});

test('legacy SSE calls retain the eight-request concurrency limit until completion', async t => {
  const config = await loadConfig(baseEnv, true);
  let count = 0;
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const api = new InjectCloudApi(config, new Redactor(), async () => {
    if (++count === 8) ready();
    await pending;
    return Response.json({ id: 'app_owned', name: 'demo' });
  });
  const gateway = createGateway(config, api);
  t.after(async () => { finish(); await gateway.close(); });
  const call = id => gateway.fetch(new Request(config.http.publicUrl, {
    method: 'POST', headers: { Authorization: `Bearer ${MCP_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'get_app', arguments: { appId: 'app_owned' } } }),
  }));
  const requests = Array.from({ length: 8 }, (_, i) => call(i + 1));
  await started;
  assert.equal((await call(9)).status, 429);
  assert.equal(count, 8);
  finish();
  const responses = await Promise.all(requests);
  await Promise.all(responses.map(response => response.text()));
  const recovered = await call(10);
  assert.equal(recovered.status, 200);
  await recovered.text();
});

test('STDIO process completes SDK handshake and emits no credentials in diagnostics', async t => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))], env: baseEnv, stderr: 'pipe' });
  let stderr = '';
  transport.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const client = new Client({ name: 'stdio-test', version: '1' });
  t.after(() => client.close());
  await client.connect(transport);
  assert.equal((await client.listTools()).tools.length, 14);
  assert.equal((await client.listResources()).resources[0].uri, 'injectcloud://policy');
  assert.equal((await client.getPrompt({ name: 'deploy-github', arguments: { repository: 'owner/demo', appName: 'demo' } })).messages.length, 1);
  for (const secret of [API_KEY, MCP_TOKEN, SECRET]) assert.ok(!stderr.includes(secret));
  assert.match(stderr, /mcp.ready/);
});

test('actual Node HTTP listener serves MCP and closes cleanly; upstream stays simulated', async t => {
  const config = await loadConfig(baseEnv, true);
  const probe = createNetServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  config.http.port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const handle = await listenHttp(config, new InjectCloudApi(config, new Redactor(), async () => Response.json([])));
  t.after(() => handle.close());
  const url = new URL(`http://127.0.0.1:${handle.server.address().port}/mcp`);
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${MCP_TOKEN}` } } });
  const client = new Client({ name: 'http-listener-test', version: '1' });
  t.after(() => client.close());
  await client.connect(transport);
  assert.equal((await client.listTools()).tools.length, 14);
  assert.deepEqual(data(await client.callTool({ name: 'list_apps', arguments: {} })).apps, []);
});
