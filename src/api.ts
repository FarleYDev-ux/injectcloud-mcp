import type { Config } from './config.js';
import { Redactor, SafeError } from './safety.js';

export type Fetcher = typeof fetch;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;
/** API key scopes the backend knows (middleware/auth API_KEY_SCOPES). Anything else is dropped. */
const KNOWN_SCOPES = new Set(['apps', 'deploy', 'env', 'databases', 'domains', 'storage', 'stats', 'teams', 'keys']);

export interface ApiErrorInfo { message?: string; code?: string; requiredScopes?: string[] }

/**
 * The reason the API gave for a 4xx, so the user knows what to fix ("API key without the deploy
 * scope", "App is stopped", "Restart already in progress"). Only a small JSON body is read; HTML
 * pages and anything else are ignored. The message is redacted, stripped of control characters
 * and capped. 5xx bodies are never read (the API already replaces internal errors there).
 */
export async function readApiError(response: Response, redactor: Redactor): Promise<ApiErrorInfo> {
  try {
    if (!/application\/json/i.test(response.headers.get('content-type') ?? '')) return {};
    if (Number(response.headers.get('content-length')) > MAX_ERROR_BYTES) return {};
    const reader = response.body?.getReader();
    if (!reader) return {};
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_ERROR_BYTES) return {};
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
    const info: ApiErrorInfo = {};
    if (typeof body.error === 'string') {
      const clean = redactor.text(body.error).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
      if (clean) info.message = clean.length > 300 ? clean.slice(0, 299) + '…' : clean;
    }
    if (typeof body.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(body.code)) info.code = body.code;
    if (Array.isArray(body.required)) {
      const scopes = body.required.filter((v): v is string => typeof v === 'string' && KNOWN_SCOPES.has(v));
      if (scopes.length) info.requiredScopes = scopes;
    }
    return info;
  } catch { return {}; }
}

export class InjectCloudApi {
  constructor(private readonly config: Config, public readonly redactor: Redactor, private readonly fetcher: Fetcher = fetch) {}

  async request(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (!path.startsWith('/') || path.startsWith('//') || /[\\\r\n#]/.test(path)) throw new SafeError('INVALID_ROUTE', 'Invalid API route.');
    const url = new URL(path.slice(1), this.config.apiUrl);
    if (url.origin !== this.config.apiUrl.origin || !url.pathname.startsWith('/api/')) throw new SafeError('INVALID_ROUTE', 'API route escaped its configured base.');
    const mutation = method !== 'GET';
    const key = await this.config.apiKey();
    this.redactor.remember(key);
    const requestSignal = AbortSignal.any([AbortSignal.timeout(this.config.timeoutMs), ...(signal ? [signal] : [])]);
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method, redirect: 'error', signal: requestSignal,
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'Content-Type': 'application/json', 'X-IC-Lang': this.config.language },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new SafeError(mutation ? 'OUTCOME_UNKNOWN' : 'API_UNAVAILABLE', mutation
        ? 'The operation may have reached the API. Check app status before retrying; no automatic retry was made.'
        : 'The InjectCloud API did not respond. Check the connection and try again.');
    }
    if (!response.ok) {
      // Never echo 5xx diagnostics or HTML error pages; 4xx JSON reasons are written for users.
      if (mutation && response.status >= 500) {
        await response.body?.cancel().catch(() => {});
        throw new SafeError('OUTCOME_UNKNOWN', 'The API failed after receiving the operation. Check status before retrying; no automatic retry was made.', response.status);
      }
      const info = response.status < 500 ? await readApiError(response, this.redactor) : {};
      if (response.status >= 500) await response.body?.cancel().catch(() => {});
      const codes: Record<number, string> = { 400: 'INVALID_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 413: 'TOO_LARGE', 415: 'UNSUPPORTED_CONTENT', 429: 'RATE_LIMITED' };
      const code = info.requiredScopes ? 'MISSING_SCOPE' : (codes[response.status] ?? 'API_ERROR');
      const hint = info.requiredScopes
        ? ` Create an API key that includes the scope(s): ${info.requiredScopes.join(', ')}.`
        : response.status === 401 ? ' Check that the API key is valid and was not revoked.' : '';
      const message = info.message
        ? `InjectCloud (HTTP ${response.status}): ${info.message}.${hint}`.replace(/\.\./g, '.')
        : `InjectCloud rejected the request (HTTP ${response.status}).${hint || ' Check permissions, plan limits and the dashboard.'}`;
      throw new SafeError(code, message, response.status, {
        ...(info.code ? { apiCode: info.code } : {}),
        ...(info.requiredScopes ? { requiredScopes: info.requiredScopes } : {}),
      });
    }
    let text = '';
    const reader = response.body?.getReader();
    try {
      if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) throw new Error('size');
      if (reader) {
        const decoder = new TextDecoder();
        let size = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_RESPONSE_BYTES) throw new Error('size');
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      }
    } catch {
      await reader?.cancel().catch(() => {});
      throw new SafeError(mutation ? 'OUTCOME_UNKNOWN' : 'INVALID_RESPONSE', 'API response was interrupted or exceeded the size limit. Check status before retrying a mutation.');
    } finally { reader?.releaseLock(); }
    let data: unknown;
    try { data = text ? JSON.parse(text) : {}; } catch {
      throw new SafeError(mutation ? 'OUTCOME_UNKNOWN' : 'INVALID_RESPONSE', 'The API returned an invalid JSON response.');
    }
    return data;
  }
}
