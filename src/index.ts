#!/usr/bin/env node
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { loadConfig } from './config.js';
import { InjectCloudApi } from './api.js';
import { Redactor } from './safety.js';
import { createServer, type Audit } from './server.js';
import { listenHttp } from './http.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--http' && arg !== '--stdio') || args.includes('--http') && args.includes('--stdio')) {
    throw new Error('Usage: injectcloud-mcp [--stdio | --http]');
  }
  const config = await loadConfig(process.env, args.includes('--http'));
  const redactor = new Redactor();
  for (const secret of config.secrets.values()) redactor.remember(secret);
  const api = new InjectCloudApi(config, redactor);
  // Metadata only. Never log arguments, bodies, upstream errors, credentials or tool output.
  const audit: Audit = entry => process.stderr.write(JSON.stringify({ event: 'mcp.tool', ...entry }) + '\n');
  const handle = config.http
    ? await listenHttp(config, api, audit)
    : serveStdio(() => createServer(config, api, audit), { transport: new StdioServerTransport(undefined, undefined, { maxBufferSize: 512 * 1024 }) });
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    void handle.close().then(() => { process.exitCode = 0; }).catch(() => { process.exitCode = 1; });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  process.stderr.write(JSON.stringify({ event: 'mcp.ready', transport: config.http ? 'http' : 'stdio', readOnly: config.capabilities.size === 0 }) + '\n');
}

main().catch(() => {
  // Avoid logging a thrown credential-file error or URL with sensitive contents.
  process.stderr.write('InjectCloud MCP could not start. Check the documented configuration and private credential files.\n');
  process.exitCode = 1;
});
