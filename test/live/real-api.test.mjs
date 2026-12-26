// Test against a REAL InjectCloud API (not part of `npm test`). This is how the 1.0.0 failures
// were found: the simulated API accepted routes the real one refuses.
//
//   INJECTCLOUD_LIVE_API_URL=https://injectcloud.space/api \
//   INJECTCLOUD_LIVE_API_KEY_FILE=/private/path/test.key \
//   [INJECTCLOUD_LIVE_FILES_APP_ID=<app with a deploy, for file tools>] \
//   npm run test:live
//
// Use a dedicated test account or key. The test creates ONE app named mcp-live-*, changes only
// that app, and deletes it at the end. With FILES_APP_ID it creates and removes only the folder
// mcp-live-<random>/ in that app. Deploy tools are called only when the key lacks the deploy scope
// (to check the message); with the scope they are skipped, so nothing is deployed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const API = process.env.INJECTCLOUD_LIVE_API_URL;
const KEY_FILE = process.env.INJECTCLOUD_LIVE_API_KEY_FILE;
const FILES_APP = process.env.INJECTCLOUD_LIVE_FILES_APP_ID;
const skip = !API || !KEY_FILE ? 'set INJECTCLOUD_LIVE_API_URL and INJECTCLOUD_LIVE_API_KEY_FILE' : false;

test('MCP against the real API: every tool works or explains why', { skip, timeout: 120_000 }, async t => {
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(API);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../../dist/index.js', import.meta.url)), '--stdio'],
    env: {
      PATH: process.env.PATH ?? '', INJECTCLOUD_API_URL: API, INJECTCLOUD_API_KEY_FILE: KEY_FILE,
      INJECTCLOUD_MCP_CAPABILITIES: 'apps:write,files:write,env:write,deploy,git:write,lifecycle,delete',
      INJECTCLOUD_SECRET_LIVE: `live_${randomBytes(12).toString('hex')}`,
      ...(local ? { INJECTCLOUD_MCP_LOCAL_HTTP: 'true' } : {}),
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'injectcloud-live-test', version: '1' });
  await client.connect(transport);
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { ok: !r.isError, d: r.structuredContent ?? JSON.parse(r.content[0].text) };
  };
  /** A failure must carry the API reason, never only the generic text. */
  const explained = (r, name) => {
    assert.equal(r.ok, false, name);
    assert.doesNotMatch(r.d.error.message, /Check permissions, plan limits and the dashboard\.$/, `${name}: generic message`);
  };

  const name = `mcp-live-${randomBytes(3).toString('hex')}`;
  const created = await call('create_app', { name, type: 'BOT', runtime: 'nodejs', confirm: true });
  assert.ok(created.ok, JSON.stringify(created.d));
  const id = created.d.app.id;
  t.after(async () => { await call('delete_app', { appId: id, expectedName: name, confirm: true }).catch(() => {}); });

  for (const [tool, args] of [['list_apps', {}], ['get_app', { appId: id }], ['get_metrics', { appId: id }], ['get_logs', { appId: id, limit: 5 }], ['list_files', { appId: id }]]) {
    const r = await call(tool, args);
    assert.ok(r.ok, `${tool}: ${JSON.stringify(r.d)}`);
  }

  // New app, no deploy yet: the reason must be "no files yet", not "app not found".
  const noFiles = await call('read_file', { appId: id, path: 'index.js' });
  explained(noFiles, 'read_file without deploy');
  assert.equal(noFiles.d.error.apiCode, 'NO_DEPLOY_FILES');

  const direct = await call('set_env', { appId: id, key: 'MCP_LIVE_DIRECT', value: 'live-value-123', confirm: true });
  assert.ok(direct.ok, JSON.stringify(direct.d));
  assert.ok((await call('set_env', { appId: id, key: 'MCP_LIVE_REF', secretRef: 'INJECTCLOUD_SECRET_LIVE', confirm: true })).ok);
  const envs = await call('list_env', { appId: id });
  assert.ok(envs.ok);
  assert.ok(!JSON.stringify(envs.d).includes('live-value-123'), 'values must never be listed');

  explained(await call('apply_env', { appId: id, expectedName: name, confirm: true }), 'apply_env on a stopped app');
  assert.ok((await call('start_app', { appId: id, expectedName: name, confirm: true })).ok);
  const restart = await call('restart_app', { appId: id, expectedName: name, confirm: true });
  if (!restart.ok) explained(restart, 'restart_app');
  assert.ok((await call('stop_app', { appId: id, expectedName: name, confirm: true })).ok);

  const rebuild = await call('rebuild_app', { appId: id, confirm: true });
  if (rebuild.d.error?.code === 'MISSING_SCOPE') {
    assert.deepEqual(rebuild.d.error.requiredScopes, ['deploy']);
    for (const [tool, args] of [['commit_changes', { message: 'live', reviewedAllChanges: true }], ['deploy_image', { image: 'nginx:1.27-alpine' }]]) {
      const r = await call(tool, { appId: id, ...args, confirm: true });
      assert.equal(r.d.error?.code, 'MISSING_SCOPE', tool);
    }
  } else if (!rebuild.ok) {
    explained(rebuild, 'rebuild_app without source');
  }

  const variable = envs.d.variables.find(v => v.key === 'MCP_LIVE_DIRECT');
  assert.ok((await call('delete_env', { appId: id, variableId: variable.id, confirm: true })).ok);

  if (FILES_APP) {
    const dir = `mcp-live-${randomBytes(3).toString('hex')}`;
    t.after(async () => { await call('delete_path', { appId: FILES_APP, path: dir, confirmPath: dir, confirm: true }).catch(() => {}); });
    assert.ok((await call('create_path', { appId: FILES_APP, path: dir, type: 'dir', confirm: true })).ok);
    assert.ok((await call('create_path', { appId: FILES_APP, path: `${dir}/a.txt`, type: 'file', confirm: true })).ok);
    explained(await call('create_path', { appId: FILES_APP, path: `${dir}/a.txt`, type: 'file', confirm: true }), 'create over existing');
    const read = await call('read_file', { appId: FILES_APP, path: `${dir}/a.txt` });
    assert.ok(read.ok);
    assert.ok((await call('write_file', { appId: FILES_APP, path: `${dir}/a.txt`, content: 'live\n', expectedSha256: read.d.sha256, confirm: true })).ok);
    assert.equal((await call('write_file', { appId: FILES_APP, path: `${dir}/a.txt`, content: 'stale\n', expectedSha256: read.d.sha256, confirm: true })).d.error.code, 'CONFLICT');
    assert.ok((await call('rename_path', { appId: FILES_APP, from: `${dir}/a.txt`, to: `${dir}/b.txt`, confirm: true })).ok);
    assert.equal((await call('read_file', { appId: FILES_APP, path: `${dir}/b.txt` })).d.content, 'live\n');
    assert.ok((await call('delete_path', { appId: FILES_APP, path: dir, confirmPath: dir, confirm: true })).ok);
  }

  assert.ok((await call('delete_app', { appId: id, expectedName: name, confirm: true })).ok);
});
