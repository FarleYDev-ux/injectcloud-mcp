import { createHash } from 'node:crypto';

export class SafeError extends Error {
  constructor(public readonly code: string, message: string, public readonly status?: number,
    public readonly details?: Readonly<Record<string, unknown>>) { super(message); }
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SafeError('INVALID_RESPONSE', 'Unexpected API response.');
  return value as Record<string, unknown>;
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new SafeError('INVALID_RESPONSE', 'Unexpected API list response.');
  return value;
}

export function pick(value: unknown, fields: readonly string[]): Record<string, unknown> {
  const source = object(value);
  return Object.fromEntries(fields.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));
}

/** App-relative paths only. Credentials must use the write-only env tools. */
export function safePath(value: string): string {
  if (!value || value.length > 512 || /[\\%\u0000-\u001f\u007f]/.test(value) || value.startsWith('/') || value.includes(':')) {
    throw new SafeError('INVALID_PATH', 'Use a relative app path without encoded characters.');
  }
  const parts = value.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) throw new SafeError('INVALID_PATH', 'Empty segments and path traversal are not allowed.');
  if (parts.some(p => /^(?:\.env(?:\..*)?|\.envrc|\.git|\.git-credentials|\.ssh|\.aws|\.azure|\.docker|\.gnupg|\.kube|\.npmrc|\.yarnrc(?:\.yml)?|\.pypirc|\.netrc|\.pgpass|\.my\.cnf|application_default_credentials\.json|credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)(?:\..*)?)$/i.test(p)) || /\.(?:pem|key|p12|pfx|keystore)$/i.test(value)) {
    throw new SafeError('SENSITIVE_PATH', 'Credential files are not exposed through MCP. Use the environment tools or the dashboard.');
  }
  return parts.join('/');
}

export function sha256(value: string): string { return createHash('sha256').update(value).digest('hex'); }

export class Redactor {
  private readonly known = new Set<string>();
  remember(value: string): void {
    if (value.length < 4) return;
    this.known.add(value);
    if (this.known.size > 128) this.known.delete(this.known.values().next().value!);
  }
  text(value: string): string {
    let result = value;
    for (const secret of this.known) result = result.split(secret).join('[REDACTED]');
    return result
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, '[REDACTED PRIVATE KEY]')
      .replace(/\b(?:ic_[a-f\d]{64}|icmcp_[a-f\d]{64}|gh[pousr]_[\w]{16,}|github_pat_[\w]+|sk_(?:live|test)_[\w]+)\b/gi, '[REDACTED]')
      .replace(/\beyJ[\w-]{1,1024}\.[\w-]{1,8192}\.[\w-]{1,2048}\b/g, '[REDACTED]')
      .replace(/(\b[a-z][a-z\d+.-]{0,30}:\/\/)[^\s/@]+@/gi, '$1[REDACTED]@')
      .replace(/(\b(?:[\w-]{0,127}[_-])?(?:authorization|password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|token)(?:[_-][\w-]{0,127})?\b["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, '$1[REDACTED]')
      .replace(/\bBearer\s+[\w.+/=-]+/gi, 'Bearer [REDACTED]');
  }
  json(value: unknown, depth = 0): unknown {
    if (depth > 16) return '[TRUNCATED]';
    if (typeof value === 'string') return this.text(value);
    if (Array.isArray(value)) return value.slice(0, 500).map(v => this.json(v, depth + 1));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
        /password|secret|authorization|(^|_)token($|_)|api.?key|private.?key/i.test(key) ? '[REDACTED]' : this.json(item, depth + 1),
      ]));
    }
    return value;
  }
}
