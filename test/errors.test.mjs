// 1.0.1 — failures found by running the MCP against the real InjectCloud API (18/11):
// the API reason was hidden ("HTTP 403. Check permissions…"), so the user could not tell a
// missing "deploy" scope from a stopped app or a restart already in progress.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../dist/safety.js';
import { harness, data, API_KEY, SECRET, APP } from './helpers.mjs';

const ALL = 'apps:write,files:write,env:write,deploy,git:write,lifecycle,delete';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

test('missing API key scope: tells which scope to add', async t => {
  const h = await harness(t, {
    env: { INJECTCLOUD_MCP_CAPABILITIES: ALL },
    respond: call => (/\/rebuild$/.test(call.path) ? json(403, { error: 'API key sem permissão para este recurso', required: ['deploy', 'rm -rf'], scopes: ['apps', 'env'] }) : undefined),
  });
  const result = await h.call('rebuild_app', { appId: APP.id, confirm: true });
  assert.equal(result.isError, true);
  const { error } = data(result);
  assert.equal(error.code, 'MISSING_SCOPE');
  assert.equal(error.status, 403);
  assert.deepEqual(error.requiredScopes, ['deploy']);
  assert.match(error.message, /API key sem permissão para este recurso\. Create an API key that includes the scope\(s\): deploy\.$/);
});

test('4xx reason from the API is shown (stopped app, restart in progress, no deploy yet)', async t => {
  const reasons = {
    '/env/apply': [409, { error: 'App está parada. Inicie o app antes de aplicar variáveis.' }, 'CONFLICT'],
    '/apps/restart': [400, { error: 'Restart já em andamento' }, 'INVALID_REQUEST'],
    '/files/read': [409, { error: 'Este app ainda não tem arquivos. Faça o primeiro deploy (ZIP, GitHub, template ou imagem).', code: 'NO_DEPLOY_FILES' }, 'CONFLICT'],
  };
  const h = await harness(t, {
    env: { INJECTCLOUD_MCP_CAPABILITIES: ALL },
    respond: call => {
      for (const [suffix, [status, body]] of Object.entries(reasons)) if (call.path.split('?')[0].endsWith(suffix)) return json(status, body);
      return undefined;
    },
  });
  const apply = data(await h.call('apply_env', { appId: APP.id, expectedName: APP.name, confirm: true })).error;
  assert.equal(apply.code, 'CONFLICT');
  assert.equal(apply.message, 'InjectCloud (HTTP 409): App está parada. Inicie o app antes de aplicar variáveis.');
  const restart = data(await h.call('restart_app', { appId: APP.id, expectedName: APP.name, confirm: true })).error;
  assert.equal(restart.code, 'INVALID_REQUEST');
  assert.match(restart.message, /Restart já em andamento/);
  const read = data(await h.call('read_file', { appId: APP.id, path: 'index.js' })).error;
  assert.equal(read.apiCode, 'NO_DEPLOY_FILES');
  assert.match(read.message, /primeiro deploy/);
});

test('API error text is redacted, stripped of control characters and capped', async t => {
  const h = await harness(t, {
    respond: call => (/\/metrics$/.test(call.path)
      ? json(400, { error: `chave ${API_KEY} e segredo ${SECRET}\u001b[31m token=abc123 ` + 'x'.repeat(1000) }) : undefined),
  });
  const { error } = data(await h.call('get_metrics', { appId: APP.id }));
  assert.ok(!error.message.includes(API_KEY));
  assert.ok(!error.message.includes(SECRET));
  assert.ok(!error.message.includes('abc123'));
  assert.ok(!/\u001b/.test(error.message));
  assert.ok(error.message.length < 400);
});

test('HTML error pages, oversized bodies and 5xx bodies are never echoed', async t => {
  const pages = {
    '/metrics': new Response(`<html>${SECRET} /var/lib/injectcloud</html>`, { status: 403, headers: { 'content-type': 'text/html' } }),
    '/logs': json(400, { error: 'y'.repeat(20_000) }),
  };
  const h = await harness(t, {
    env: { INJECTCLOUD_MCP_CAPABILITIES: ALL },
    respond: call => {
      for (const [suffix, response] of Object.entries(pages)) if (call.path.endsWith(suffix)) return response;
      if (/\/rebuild$/.test(call.path)) return json(500, { error: `stack at /var/lib/injectcloud ${SECRET}` });
      return undefined;
    },
  });
  const html = data(await h.call('get_metrics', { appId: APP.id })).error;
  assert.equal(html.code, 'FORBIDDEN');
  assert.match(html.message, /HTTP 403\)\. Check permissions/);
  const big = data(await h.call('get_logs', { appId: APP.id })).error;
  assert.ok(!big.message.includes('yyyy'));
  const crash = data(await h.call('rebuild_app', { appId: APP.id, confirm: true })).error;
  assert.equal(crash.code, 'OUTCOME_UNKNOWN');
  assert.ok(!crash.message.includes('/var/lib') && !crash.message.includes(SECRET));
});

test('write_file passes the file mtime so the API refuses a write after a concurrent change', async t => {
  const content = 'export const value = 1;\n';
  const h = await harness(t, {
    env: { INJECTCLOUD_MCP_CAPABILITIES: 'files:write' },
    respond: call => {
      if (call.method === 'GET' && /\/files\/read\?/.test(call.path)) return Response.json({ content, mtimeMs: 1731960000123.5 });
      if (call.method === 'PUT') return json(409, { error: 'O arquivo foi alterado depois que você o abriu (deploy ou outra aba).', code: 'FILE_CHANGED' });
      return undefined;
    },
  });
  const { error } = data(await h.call('write_file', { appId: APP.id, path: 'index.js', content: 'x', expectedSha256: sha256(content), confirm: true }));
  const put = h.calls.find(call => call.method === 'PUT');
  assert.deepEqual(put.body, { path: 'index.js', content: 'x', expectedMtimeMs: 1731960000123.5 });
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.apiCode, 'FILE_CHANGED');
});

test('GitHub account tools are not offered: the API refuses API keys on those routes', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: ALL } });
  const names = (await h.client.listTools()).tools.map(tool => tool.name);
  for (const name of ['list_github_repos', 'list_github_branches', 'detect_github_stack', 'sync_github_webhook']) {
    assert.ok(!names.includes(name), name);
  }
  assert.ok(names.includes('deploy_github'));
  assert.ok(!h.calls.some(call => call.path.startsWith('/api/github/')));
});
