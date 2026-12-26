import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../dist/safety.js';
import { harness, data, denied, SECRET, APP } from './helpers.mjs';

const ALL = 'apps:write,files:write,env:write,deploy,git:write,lifecycle,delete';

test('real MCP discovery defaults to fourteen read tools; disabled mutations cannot be called', async t => {
  const h = await harness(t);
  const { tools } = await h.client.listTools();
  assert.equal(tools.length, 14);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint));
  assert.ok(!tools.some(tool => tool.name === 'delete_app'));
  await denied(() => h.call('delete_app', { appId: APP.id, expectedName: APP.name, confirm: true }));
  assert.equal(h.calls.length, 0);
  assert.equal(data(await h.call('list_apps')).apps.length, 2);
  const policy = await h.client.readResource({ uri: 'injectcloud://policy' });
  assert.equal(JSON.parse(policy.contents[0].text).readOnly, true);
  const prompts = await h.client.listPrompts();
  assert.equal(prompts.prompts[0].name, 'deploy-github');
});

test('app allowlist filters discovery and denies another app before any API request', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_APP_IDS: APP.id, INJECTCLOUD_MCP_CAPABILITIES: ALL } });
  const names = (await h.client.listTools()).tools.map(tool => tool.name);
  for (const name of ['create_app', 'list_github_repos', 'list_github_branches', 'detect_github_stack']) assert.ok(!names.includes(name));
  const listed = data(await h.call('list_apps'));
  assert.deepEqual(listed.apps.map(app => app.id), [APP.id]);
  const count = h.calls.length;
  for (const name of ['get_app', 'read_file', 'deploy_github']) {
    const result = await h.call(name, { appId: 'app_other', ...(name === 'read_file' ? { path: 'index.js' } : {}), ...(name === 'deploy_github' ? { repoUrl: 'https://github.com/owner/repo', confirm: true } : {}) });
    assert.equal(data(result).error.code, 'APP_NOT_ALLOWED');
  }
  assert.equal(h.calls.length, count);
});

test('strict schemas reject owner spoofing, path identifiers and missing confirmation', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: ALL } });
  await denied(() => h.call('get_app', { appId: APP.id, userId: 'other-user' }));
  await denied(() => h.call('get_app', { appId: '../other' }));
  await denied(() => h.call('list_github_branches', { owner: '..', repo: 'repo' }));
  await denied(() => h.call('deploy_github', { appId: APP.id, repoUrl: 'https://github.com/../repo', confirm: true }));
  await denied(() => h.call('create_app', { name: 'demo', type: 'WEB' }));
  assert.equal(h.calls.length, 0);
});

test('app, logs, env, files and audit outputs omit credentials', async t => {
  const h = await harness(t);
  const app = data(await h.call('get_app', { appId: APP.id }));
  assert.equal(app.app.webhookSecret, undefined);
  assert.equal(app.app.deployDir, undefined);
  const env = data(await h.call('list_env', { appId: APP.id }));
  assert.deepEqual(env.variables, [{ id: 'var1', key: 'TOKEN', masked: false }]);
  const logs = data(await h.call('get_logs', { appId: APP.id }));
  assert.equal(logs.untrustedContent, true);
  assert.match(logs.logs[0].logs, /REDACTED/);
  const tree = data(await h.call('list_files', { appId: APP.id }));
  assert.equal(tree.tree.length, 1);
  assert.equal(tree.tree[0].children[0].path, 'src/index.ts');
  assert.ok(!JSON.stringify([app, env, logs, tree, h.audit]).includes(SECRET));
  assert.ok(h.audit.every(entry => Object.keys(entry).every(key => ['tool', 'ok', 'code', 'durationMs'].includes(key))));
});

test('API authorization and revocation are checked again for every tool operation', async t => {
  let revoked = false;
  const h = await harness(t, { respond: () => revoked ? Response.json({ message: SECRET }, { status: 401 }) : undefined });
  assert.ok(!((await h.call('get_app', { appId: APP.id })).isError));
  revoked = true;
  const result = await h.call('get_app', { appId: APP.id });
  assert.equal(result.isError, true);
  assert.equal(data(result).error.code, 'UNAUTHORIZED');
  assert.equal(h.calls.length, 2);
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test('create and GitHub deploy use actual API payloads and report acceptance, not completion', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: 'apps:write,deploy' } });
  const created = await h.call('create_app', { name: 'demo', type: 'WEB', ramLimit: 256, confirm: true });
  assert.equal(created.isError, false);
  assert.deepEqual(h.calls[0].body, { name: 'demo', type: 'WEB', runtime: 'auto', ramLimit: 256 });
  const result = data(await h.call('deploy_github', { appId: APP.id, repoUrl: 'https://github.com/owner/demo.git', branch: 'release/v1', confirm: true }));
  assert.equal(result.accepted, true);
  assert.equal(result.completed, false);
  assert.equal(h.calls[1].path, '/api/apps/app_owned/deploy');
  assert.deepEqual(h.calls[1].body, { sourceType: 'github', repoUrl: 'https://github.com/owner/demo.git', branch: 'release/v1' });
  assert.equal(h.calls.length, 2);
});

test('file write checks freshness and never overwrites after a conflict', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: 'files:write' } });
  const read = data(await h.call('read_file', { appId: APP.id, path: 'src/index.ts' }));
  const result = data(await h.call('write_file', { appId: APP.id, path: 'src/index.ts', content: 'export const value = 2;\n', expectedSha256: read.sha256, confirm: true }));
  assert.equal(result.saved, true);
  assert.equal(result.deployed, false);
  assert.equal(h.calls.at(-1).method, 'PUT');
  const writes = h.calls.filter(call => call.method === 'PUT').length;
  const conflict = await h.call('write_file', { appId: APP.id, path: 'src/index.ts', content: 'overwrite', expectedSha256: sha256('changed'), confirm: true });
  assert.equal(data(conflict).error.code, 'CONFLICT');
  assert.equal(h.calls.filter(call => call.method === 'PUT').length, writes);
});

test('a file containing masked values cannot be overwritten with a partial reconstruction', async t => {
  const original = `DISCORD_TOKEN=${SECRET}\nconst x = 1;`;
  const h = await harness(t, {
    env: { INJECTCLOUD_MCP_CAPABILITIES: 'files:write' },
    respond: call => call.path.includes('/files/read?') ? Response.json({ content: original }) : undefined,
  });
  const result = await h.call('write_file', { appId: APP.id, path: 'config.js', content: 'const x = 2;', expectedSha256: sha256(original), confirm: true });
  assert.equal(data(result).error.code, 'SENSITIVE_CONTENT');
  assert.ok(h.calls.every(call => call.method === 'GET'));
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test('sensitive paths and redacted replacements cannot reach the API', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: ALL } });
  for (const path of ['.env', '../escape', 'private.pem', '.git/config']) {
    assert.equal((await h.call('read_file', { appId: APP.id, path })).isError, true);
    assert.equal((await h.call('create_path', { appId: APP.id, path, type: 'file', confirm: true })).isError, true);
    assert.equal((await h.call('delete_path', { appId: APP.id, path, confirmPath: path, confirm: true })).isError, true);
  }
  assert.equal(data(await h.call('write_file', { appId: APP.id, path: 'src/index.ts', content: '[REDACTED]', expectedSha256: sha256(''), confirm: true })).error.code, 'REDACTED_CONTENT');
  assert.equal(h.calls.length, 0);
});

test('create, rename and delete paths use scoped API routes with explicit confirmations', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: 'files:write,delete' } });
  const created = data(await h.call('create_path', { appId: APP.id, path: 'new.ts', type: 'file', confirm: true }));
  assert.equal(created.sha256, sha256(''));
  assert.deepEqual(h.calls[0].body, { path: 'new.ts', type: 'file', overwrite: false });
  await h.call('rename_path', { appId: APP.id, from: 'new.ts', to: 'renamed.ts', confirm: true });
  assert.equal(h.calls[1].path, '/api/apps/app_owned/files/rename');
  assert.equal(data(await h.call('delete_path', { appId: APP.id, path: 'renamed.ts', confirmPath: 'other.ts', confirm: true })).error.code, 'CONFIRMATION_MISMATCH');
  assert.equal(h.calls.length, 2);
  await h.call('delete_path', { appId: APP.id, path: 'renamed.ts', confirmPath: 'renamed.ts', confirm: true });
  assert.equal(h.calls[2].path, '/api/apps/app_owned/files/delete?path=renamed.ts');
});

test('secretRef stays out of output, uses masked storage, and cannot read arbitrary process env', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: 'env:write' } });
  const result = await h.call('set_env', { appId: APP.id, key: 'DISCORD_TOKEN', secretRef: 'INJECTCLOUD_SECRET_TEST', confirm: true });
  assert.equal(result.isError, false);
  assert.deepEqual(h.calls[0].body, { key: 'DISCORD_TOKEN', value: SECRET, masked: true });
  assert.ok(!JSON.stringify([result, h.audit]).includes(SECRET));
  assert.equal(data(result).applied, false);
  assert.equal(data(await h.call('set_env', { appId: APP.id, key: 'TOKEN', value: 'one', secretRef: 'INJECTCLOUD_SECRET_TEST', confirm: true })).error.code, 'INVALID_INPUT');
  assert.equal(data(await h.call('set_env', { appId: APP.id, key: 'TOKEN', secretRef: 'INJECTCLOUD_SECRET_MISSING', confirm: true })).error.code, 'SECRET_UNAVAILABLE');
  await denied(() => h.call('set_env', { appId: APP.id, key: 'TOKEN', secretRef: 'INJECTCLOUD_API_KEY', confirm: true }));
  assert.equal(h.calls.length, 1);
});

test('restart, apply-env and deletion require matching app name; restart route is not invented', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: 'lifecycle,delete' } });
  const mismatch = await h.call('restart_app', { appId: APP.id, expectedName: 'wrong', confirm: true });
  assert.equal(data(mismatch).error.code, 'CONFIRMATION_MISMATCH');
  assert.ok(h.calls.every(call => call.method === 'GET'));
  await h.call('restart_app', { appId: APP.id, expectedName: APP.name, confirm: true });
  assert.equal(h.calls.at(-1).path, '/api/apps/restart');
  assert.deepEqual(h.calls.at(-1).body, { id: APP.id });
  await h.call('apply_env', { appId: APP.id, expectedName: APP.name, confirm: true });
  assert.equal(h.calls.at(-1).path, '/api/apps/app_owned/env/apply');
  await h.call('delete_app', { appId: APP.id, expectedName: APP.name, confirm: true });
  assert.equal(h.calls.at(-1).method, 'DELETE');
});

test('commit explicitly requires full review and describes its push side effect', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: 'git:write' } });
  const { tools } = await h.client.listTools();
  const tool = tools.find(tool => tool.name === 'commit_changes');
  assert.match(tool.description, /commit AND PUSH/);
  assert.equal(tool.annotations.destructiveHint, true);
  await denied(() => h.call('commit_changes', { appId: APP.id, message: 'test', confirm: true }));
  assert.equal(h.calls.length, 0);
  const result = data(await h.call('commit_changes', { appId: APP.id, message: 'test', reviewedAllChanges: true, confirm: true }));
  assert.equal(result.pushedWhenCommitted, true);
  assert.equal(h.calls[0].path, '/api/apps/app_owned/commit');
  assert.deepEqual(h.calls[0].body, { message: 'test' });
});

test('an audit sink failure cannot report a successful mutation as failed', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: 'deploy' }, audit: () => { throw new Error('sink unavailable'); } });
  const result = await h.call('rebuild_app', { appId: APP.id, confirm: true });
  assert.equal(result.isError, false);
  assert.equal(data(result).accepted, true);
  assert.equal(h.calls.length, 1);
});

test('large logs are bounded and sensitive file content stays redacted across pages', async t => {
  const h = await harness(t, { respond: call => {
    if (call.path.endsWith('/logs')) return Response.json([{ logs: 'x'.repeat(80_000) }]);
    if (call.path.includes('/files/read?')) return Response.json({ content: `TOKEN=${SECRET}\nconst safe = 1;` });
  } });
  const logs = data(await h.call('get_logs', { appId: APP.id }));
  assert.equal(logs.logs[0].logs.length, 64_000);
  assert.equal(logs.truncated, true);
  const read = data(await h.call('read_file', { appId: APP.id, path: 'config.js', maxChars: 10 }));
  assert.equal(read.redacted, true);
  assert.equal(read.nextOffset, 10);
  assert.ok(!JSON.stringify(read).includes(SECRET));
});

test('remaining discovery and mutation tools match the existing route contracts', async t => {
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: ALL } });
  const names = (await h.client.listTools()).tools.map(tool => tool.name);
  assert.equal(names.length, 36);
  // The API refuses API keys on the GitHub account routes (denyApiKey): those tools are not offered.
  for (const name of ['list_github_repos', 'list_github_branches', 'detect_github_stack', 'sync_github_webhook']) assert.ok(!names.includes(name), name);
  const check = async (name, args, method, path, body) => {
    const result = await h.call(name, args);
    assert.equal(result.isError, false, name);
    const call = h.calls.at(-1);
    assert.equal(call.method, method);
    assert.equal(call.path, path);
    if (body !== undefined) assert.deepEqual(call.body, body);
    assert.ok(!JSON.stringify(result).includes(SECRET));
  };
  await check('get_metrics', { appId: APP.id }, 'GET', '/api/apps/app_owned/metrics');
  await check('deploy_image', { appId: APP.id, image: 'example/demo:v1', confirm: true }, 'POST', '/api/apps/app_owned/deploy', { sourceType: 'image', imageUrl: 'example/demo:v1' });
  await check('start_app', { appId: APP.id, expectedName: APP.name, confirm: true }, 'POST', '/api/apps/app_owned/start', {});
  await check('stop_app', { appId: APP.id, expectedName: APP.name, confirm: true }, 'POST', '/api/apps/app_owned/stop', {});
  await check('delete_env', { appId: APP.id, variableId: 'var1', confirm: true }, 'DELETE', '/api/apps/app_owned/env/var1');
});

test('coverage tools (1.1.0): backups, databases, domains, deployments, stats, teams, crons', async t => {
  const respond = (call) => {
    if (call.method === 'GET' && /\/backups$/.test(call.path)) return Response.json({ backups: [{ id: 'bk1', name: 'b', sizeMb: 3, status: 'COMPLETED', isAutomatic: false, format: 'zip', createdAt: '2026-12-25T00:00:00Z', filePath: '/private/x' }] });
    if (call.method === 'GET' && call.path === '/api/databases') return Response.json({ databases: [{ id: 'db1', name: 'main', type: 'postgres', status: 'RUNNING', ramLimit: 256, connectionString: 'postgres://u:p@h/db', dbUser: 'u', vizUrl: 'https://x' }], limits: { totalRamMB: 1024, usedRamMB: 256, availableRamMB: 768 } });
    if (call.method === 'GET' && /\/domains\/app\//.test(call.path)) return Response.json({ domains: [{ id: 'd1', domain: 'ex.com', sslStatus: 'active', verified: true }] });
    if (call.method === 'GET' && /\/deployments$/.test(call.path)) return Response.json({ deployments: [{ id: 'dep1', status: 'succeeded', commitSha: 'abc1234', createdAt: '2026-12-25T00:00:00Z' }] });
    if (call.method === 'GET' && call.path === '/api/stats') return Response.json({ plan: 'BASIC', apps: 2 });
    if (call.method === 'GET' && call.path === '/api/teams') return Response.json({ teams: [{ id: 't1', name: 'Team', role: 'OWNER' }] });
    if (call.method === 'GET' && /\/schedules$/.test(call.path)) return Response.json({ schedules: [{ id: 's1', type: 'COMMAND', command: 'npm run backup', hour: 3, minute: 0, timezone: 'UTC', enabled: true, intervalMinutes: null, lastRunAt: null, lastStatus: null }] });
    return undefined;
  };
  const h = await harness(t, { env: { INJECTCLOUD_MCP_CAPABILITIES: ALL }, respond });
  const names = (await h.client.listTools()).tools.map(tool => tool.name);
  for (const name of ['list_backups', 'list_databases', 'list_app_domains', 'list_deployments', 'get_account_stats', 'list_teams', 'list_crons', 'create_backup', 'restore_backup', 'rollback_deploy', 'update_app', 'create_cron', 'delete_cron']) assert.ok(names.includes(name), name);

  const backups = data(await h.call('list_backups', { appId: APP.id }));
  assert.equal(backups.backups[0].id, 'bk1');
  assert.equal(backups.backups[0].filePath, undefined);
  const dbs = data(await h.call('list_databases'));
  assert.equal(dbs.databases[0].name, 'main');
  assert.equal(dbs.databases[0].connectionString, undefined);
  assert.equal(dbs.databases[0].dbUser, undefined);
  assert.equal(dbs.databases[0].vizUrl, undefined);
  const domains = data(await h.call('list_app_domains', { appId: APP.id }));
  assert.equal(domains.domains[0].domain, 'ex.com');
  const deps = data(await h.call('list_deployments', { appId: APP.id }));
  assert.equal(deps.deployments[0].id, 'dep1');
  const stats = data(await h.call('get_account_stats'));
  assert.equal(stats.plan, 'BASIC');
  const teams = data(await h.call('list_teams'));
  assert.equal(teams.teams[0].role, 'OWNER');
  const crons = data(await h.call('list_crons', { appId: APP.id }));
  assert.equal(crons.schedules[0].type, 'COMMAND');

  // create_cron valida antes de qualquer chamada à API
  const before = h.calls.length;
  const bad = data(await h.call('create_cron', { appId: APP.id, type: 'COMMAND', hour: 3, confirm: true }));
  assert.equal(bad.error.code, 'INVALID_INPUT');
  assert.equal(h.calls.length, before);
  const made = data(await h.call('create_cron', { appId: APP.id, type: 'COMMAND', command: 'npm run backup', intervalMinutes: 60, confirm: true }));
  assert.equal(made.schedule, undefined); // fixture genérica responde ok:true; o pick fica vazio, sem erro
  const post = h.calls.find(c => c.method === 'POST' && /\/schedules$/.test(c.path));
  assert.equal(post.body.command, 'npm run backup');
  assert.equal(post.body.intervalMinutes, 60);
});
