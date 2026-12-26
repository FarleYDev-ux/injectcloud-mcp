import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadConfig, checkedUrl } from '../dist/config.js';
import { safePath, Redactor } from '../dist/safety.js';
import { InjectCloudApi } from '../dist/api.js';
import { API_KEY, MCP_TOKEN, SECRET, baseEnv } from './helpers.mjs';

test('configuration defaults to read-only and rejects ambiguous or unsafe configuration', async () => {
  const config = await loadConfig(baseEnv);
  assert.equal(config.capabilities.size, 0);
  assert.equal(config.apiUrl.href, 'https://api.example.test/api/');
  for (const change of [
    { INJECTCLOUD_API_KEY_FILE: '/not-used' },
    { INJECTCLOUD_API_KEY: MCP_TOKEN },
    { INJECTCLOUD_MCP_CAPABILITIES: 'admin' },
    { INJECTCLOUD_MCP_APP_IDS: '' },
    { INJECTCLOUD_MCP_LANGUAGE: 'fr' },
    { INJECTCLOUD_MCP_TIMEOUT_MS: '0' },
    { INJECTCLOUD_API_URL: 'http://remote.example/api' },
    { INJECTCLOUD_API_URL: 'https://example.test/api?token=unsafe' },
    { INJECTCLOUD_API_URL: 'https://example.test/another-api' },
  ]) await assert.rejects(loadConfig({ ...baseEnv, ...change }));
  await assert.rejects(loadConfig({ ...baseEnv, INJECTCLOUD_MCP_TOKEN: API_KEY }, true));
  assert.throws(() => checkedUrl('https://user:password@example.test/api', false));
  assert.throws(() => checkedUrl('http://localhost/api', false));
  assert.equal(checkedUrl('http://127.0.0.1/api', true).protocol, 'http:');
});

test('private credential files support rotation and reject unsafe permissions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ic-mcp-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'api-key');
  await writeFile(path, API_KEY, { mode: 0o600 });
  const config = await loadConfig({ ...baseEnv, INJECTCLOUD_API_KEY: undefined, INJECTCLOUD_API_KEY_FILE: path });
  assert.equal(await config.apiKey(), API_KEY);
  const rotated = `ic_${randomBytes(32).toString('hex')}`;
  await writeFile(path, rotated);
  assert.equal(await config.apiKey(), rotated);
  if (process.platform !== 'win32') {
    await chmod(path, 0o644);
    await assert.rejects(config.apiKey());
  }
});

test('paths reject traversal, encoded variants and credential files', () => {
  for (const path of ['../x', '/etc/passwd', 'x/../y', './x', 'x//y', 'x\\y', 'x%2fy', 'x\u0000', '.env', '.env.local', '.envrc', 'src/.git/config', '.ssh/id_rsa', 'aws/secrets.json', 'private.pem', 'credentials.json', '.docker/config.json', '.git-credentials', '.pgpass', 'application_default_credentials.json']) {
    assert.throws(() => safePath(path));
  }
  for (const path of ['src/index.ts', 'package.json', '.gitignore', 'public/arquivo com espaço.txt']) assert.equal(safePath(path), path);
});

test('redaction removes known values, credential assignments and credentialed URLs', () => {
  const redactor = new Redactor();
  redactor.remember(SECRET);
  const text = redactor.text(`${API_KEY}\n${MCP_TOKEN}\n${SECRET}\nDISCORD_TOKEN=some-private-value\nDATABASE_PASSWORD="other-private-value"\npostgres://user:db-pass@db:5432/app\nBearer bearer-value`);
  for (const value of [API_KEY, MCP_TOKEN, SECRET, 'some-private-value', 'other-private-value', 'db-pass', 'bearer-value']) assert.ok(!text.includes(value));
  assert.match(text, /REDACTED/);
  assert.equal(redactor.json({ webhookSecret: SECRET }).webhookSecret, '[REDACTED]');
});

test('hostile long log tokens do not trigger quadratic redaction work', () => {
  const redactor = new Redactor();
  const hostile = ['x'.repeat(128_000), 'a-'.repeat(64_000), 'https://' + 'a:'.repeat(64_000), 'eyJ-'.repeat(32_000)];
  const start = performance.now();
  for (const value of hostile) assert.equal(redactor.text(value), value);
  assert.ok(performance.now() - start < 2000, 'Bounded log inputs must not block the gateway for seconds');
});

test('API errors omit upstream diagnostics and never retry mutations', async () => {
  const config = await loadConfig(baseEnv);
  let requests = 0;
  const api = new InjectCloudApi(config, new Redactor(), async () => { requests++; throw new Error(SECRET); });
  await assert.rejects(api.request('POST', '/apps/app_owned/deploy', {}), error => error.code === 'OUTCOME_UNKNOWN' && !error.message.includes(SECRET));
  assert.equal(requests, 1);
  await assert.rejects(api.request('GET', '/apps'), error => error.code === 'API_UNAVAILABLE');
  const forbidden = new InjectCloudApi(config, new Redactor(), async () => new Response(`<html>${SECRET}</html>`, { status: 403 }));
  await assert.rejects(forbidden.request('GET', '/apps'), error => error.code === 'FORBIDDEN' && error.status === 403 && !error.message.includes(SECRET));
  const failedMutation = new InjectCloudApi(config, new Redactor(), async () => Response.json({ secret: SECRET }, { status: 500 }));
  await assert.rejects(failedMutation.request('POST', '/apps', {}), error => error.code === 'OUTCOME_UNKNOWN');
});

test('API refuses base escapes and oversized responses', async () => {
  const config = await loadConfig(baseEnv);
  let requests = 0;
  const api = new InjectCloudApi(config, new Redactor(), async () => { requests++; return new Response('too large', { headers: { 'content-length': '5000000' } }); });
  for (const path of ['//evil.test', '/../outside', '/x\\y', '/x#fragment']) await assert.rejects(api.request('GET', path));
  assert.equal(requests, 0);
  await assert.rejects(api.request('GET', '/apps'), error => error.code === 'INVALID_RESPONSE');
});
