import { readFile, stat } from 'node:fs/promises';

export const CAPABILITIES = ['apps:write', 'files:write', 'env:write', 'deploy', 'git:write', 'lifecycle', 'delete'] as const;
export type Capability = typeof CAPABILITIES[number];
export type SecretReader = () => Promise<string>;
export interface Config {
  apiUrl: URL;
  apiKey: SecretReader;
  capabilities: ReadonlySet<Capability>;
  appIds: ReadonlySet<string> | null;
  language: 'pt' | 'en' | 'es';
  timeoutMs: number;
  secrets: ReadonlyMap<string, string>;
  http?: { host: string; port: number; publicUrl: URL; token: SecretReader };
}

function integer(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error('Invalid MCP numeric configuration.');
  return n;
}

export function checkedUrl(raw: string, localHttp: boolean): URL {
  const url = new URL(raw);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(localHttp && loopback && url.protocol === 'http:')) {
    throw new Error('HTTPS is required. HTTP is only allowed on loopback with INJECTCLOUD_MCP_LOCAL_HTTP=true.');
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('URLs cannot contain credentials, queries or fragments.');
  return url;
}

function credential(env: NodeJS.ProcessEnv, name: string, pattern: RegExp): SecretReader {
  const inline = env[name];
  const file = env[`${name}_FILE`];
  if (!!inline === !!file) throw new Error(`Set exactly one of ${name} or ${name}_FILE.`);
  return async () => {
    let value = inline;
    if (file) {
      const info = await stat(file);
      if (!info.isFile() || info.size > 4096) throw new Error(`Invalid credential file for ${name}.`);
      if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
        throw new Error(`Credential file for ${name} must be private (chmod 600).`);
      }
      value = (await readFile(file, 'utf8')).trim();
    }
    if (!value || !pattern.test(value)) throw new Error(`Invalid ${name} format.`);
    return value;
  };
}

export async function loadConfig(env: NodeJS.ProcessEnv = process.env, http = false): Promise<Config> {
  const apiUrl = checkedUrl(env.INJECTCLOUD_API_URL ?? 'https://injectcloud.space/api', env.INJECTCLOUD_MCP_LOCAL_HTTP === 'true');
  if (!/^\/api\/?$/.test(apiUrl.pathname)) throw new Error('INJECTCLOUD_API_URL must end in /api.');
  apiUrl.pathname = '/api/';
  const rawCaps = (env.INJECTCLOUD_MCP_CAPABILITIES ?? '').split(',').map(v => v.trim()).filter(Boolean);
  if (rawCaps.some(v => !(CAPABILITIES as readonly string[]).includes(v))) throw new Error('Unknown MCP capability.');
  const ids = env.INJECTCLOUD_MCP_APP_IDS?.split(',').map(v => v.trim()).filter(Boolean);
  if (ids && (!ids.length || ids.some(v => !/^[a-zA-Z0-9_-]{1,80}$/.test(v)))) throw new Error('Invalid MCP app allowlist.');
  const language = env.INJECTCLOUD_MCP_LANGUAGE ?? 'pt';
  if (language !== 'pt' && language !== 'en' && language !== 'es') throw new Error('MCP language must be pt, en or es.');
  const apiKey = credential(env, 'INJECTCLOUD_API_KEY', /^ic_[a-f0-9]{64}$/);
  await apiKey();
  const config: Config = {
    apiUrl, apiKey, language,
    capabilities: new Set(rawCaps as Capability[]), appIds: ids ? new Set(ids) : null,
    timeoutMs: integer(env.INJECTCLOUD_MCP_TIMEOUT_MS, 20_000, 1000, 60_000),
    secrets: new Map(Object.entries(env).filter((entry): entry is [string, string] => /^INJECTCLOUD_SECRET_[A-Z0-9_]+$/.test(entry[0]) && typeof entry[1] === 'string')),
  };
  if (http) {
    if (!env.INJECTCLOUD_MCP_PUBLIC_URL) throw new Error('HTTP mode requires INJECTCLOUD_MCP_PUBLIC_URL.');
    const publicUrl = checkedUrl(env.INJECTCLOUD_MCP_PUBLIC_URL, env.INJECTCLOUD_MCP_LOCAL_HTTP === 'true');
    if (publicUrl.pathname !== '/mcp') throw new Error('The public MCP URL must end in /mcp.');
    const token = credential(env, 'INJECTCLOUD_MCP_TOKEN', /^icmcp_[a-f0-9]{64}$/);
    await token();
    config.http = { host: env.INJECTCLOUD_MCP_HOST ?? '127.0.0.1', port: integer(env.INJECTCLOUD_MCP_PORT, 3100, 1, 65535), publicUrl, token };
  }
  return config;
}
