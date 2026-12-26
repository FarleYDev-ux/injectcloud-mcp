// Execute depois de configurar um servidor MCP próprio. Este exemplo só lista apps.
import { readFile } from 'node:fs/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { checkedUrl } from '../dist/config.js';

const client = new Client({ name: 'injectcloud-readonly-example', version: '1.0.1' });
try {
  if (!process.env.INJECTCLOUD_MCP_PUBLIC_URL || !process.env.INJECTCLOUD_MCP_TOKEN_FILE) throw new Error('Configuration missing');
  const url = checkedUrl(process.env.INJECTCLOUD_MCP_PUBLIC_URL, process.env.INJECTCLOUD_MCP_LOCAL_HTTP === 'true');
  if (url.pathname !== '/mcp') throw new Error('Invalid endpoint');
  const token = (await readFile(process.env.INJECTCLOUD_MCP_TOKEN_FILE, 'utf8')).trim();
  if (!/^icmcp_[a-f0-9]{64}$/.test(token)) throw new Error('Use the MCP token, not the platform API key');
  await client.connect(new StreamableHTTPClientTransport(url, {
    requestInit: { redirect: 'error', headers: { Authorization: `Bearer ${token}` } },
  }));
  const result = await client.callTool({ name: 'list_apps', arguments: { limit: 10 } });
  process.stdout.write(JSON.stringify(result.structuredContent ?? result.content, null, 2) + '\n');
  if (result.isError) process.exitCode = 1;
} catch {
  process.stderr.write('Falha ao conectar ao MCP. Confira URL, TLS e token exclusivo do gateway.\n');
  process.exitCode = 1;
} finally { await client.close(); }
