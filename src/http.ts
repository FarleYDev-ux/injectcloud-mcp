import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Config } from './config.js';
import type { InjectCloudApi } from './api.js';
import { createServer, type Audit } from './server.js';
import { MCP_VERSION } from './server.js';

const BODY_LIMIT = 512 * 1024;
const MAX_INFLIGHT = 8;
const hash = (value: string) => createHash('sha256').update(value).digest();

/** Dedicated-account gateway. The MCP token is distinct from the upstream API key. */
export function createGateway(config: Config, api: InjectCloudApi, audit?: Audit) {
  const http = config.http;
  if (!http) throw new Error('HTTP configuration is required.');
  const allowedHosts = new Set([http.publicUrl.host, `localhost:${http.port}`, `127.0.0.1:${http.port}`, `[::1]:${http.port}`]);
  const handler = createMcpHandler(() => createServer(config, api, audit), { responseMode: 'auto', maxSubscriptions: 0, maxRequestBodySize: BODY_LIMIT });
  let inflight = 0;
  let tokens = 60;
  let lastRefill = Date.now();
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' };
  const reject = (status: number, code: string, extra: Record<string, string> = {}) => Response.json({ error: code }, { status, headers: { ...headers, ...extra } });

  return {
    close: () => handler.close(),
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const host = request.headers.get('host') ?? url.host;
      if (!allowedHosts.has(host) || !allowedHosts.has(url.host)) return reject(403, 'invalid_host');
      const origin = request.headers.get('origin');
      if (origin && origin !== http.publicUrl.origin) return reject(403, 'invalid_origin');
      if (url.pathname === '/healthz' && request.method === 'GET') {
        return Response.json({ ok: true, service: 'injectcloud-mcp', version: MCP_VERSION }, { headers });
      }
      if (url.pathname !== '/mcp' || url.search) return reject(404, 'not_found');
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers,
        ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id',
      } });
      // Fixed-memory token bucket. No attacker-controlled per-IP/session maps.
      const now = Date.now(); tokens = Math.min(60, tokens + (now - lastRefill) / 1000); lastRefill = now;
      if (tokens < 1) return reject(429, 'rate_limited', { 'Retry-After': '1' });
      tokens--;
      const authorization = request.headers.get('authorization') ?? '';
      if (!/^Bearer icmcp_[a-f0-9]{64}$/.test(authorization)) return reject(401, 'unauthorized', { 'WWW-Authenticate': 'Bearer realm="injectcloud-mcp"' });
      try {
        const expected = await http.token(); // A file-backed token can be revoked/rotated without restart.
        api.redactor.remember(expected);
        if (!timingSafeEqual(hash(authorization.slice(7)), hash(expected))) return reject(401, 'unauthorized', { 'WWW-Authenticate': 'Bearer realm="injectcloud-mcp"' });
      } catch { return reject(503, 'authentication_unavailable'); }
      if (request.method !== 'POST') return reject(405, 'method_not_allowed', { Allow: 'POST, OPTIONS' });
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return reject(415, 'json_required');
      if (request.headers.get('content-encoding') && request.headers.get('content-encoding') !== 'identity') return reject(415, 'compression_not_supported');
      if (Number(request.headers.get('content-length')) > BODY_LIMIT) return reject(413, 'request_too_large');
      if (inflight >= MAX_INFLIGHT) return reject(429, 'too_many_inflight_requests', { 'Retry-After': '1' });
      inflight++;
      let transferred = false;
      let released = false;
      let abortStream: (() => void) | undefined;
      const release = () => {
        if (released) return;
        released = true;
        inflight--;
        if (abortStream) request.signal.removeEventListener('abort', abortStream);
      };
      try {
        const reader = request.body?.getReader();
        let size = 0;
        const chunks: Uint8Array[] = [];
        try {
          if (reader) while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > BODY_LIMIT) { await reader.cancel(); return reject(413, 'request_too_large'); }
            chunks.push(value);
          }
        } finally { reader?.releaseLock(); }
        const body = Buffer.concat(chunks);
        let parsed: unknown;
        try { parsed = JSON.parse(body.toString('utf8')); } catch { return reject(400, 'invalid_json'); }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(400, 'single_json_rpc_request_required');
        const safeHeaders = new Headers(request.headers);
        safeHeaders.delete('authorization'); // Never pass the gateway token into the SDK/tool context or upstream API.
        const forwarded = new Request(request.url, { method: 'POST', headers: safeHeaders, body, signal: request.signal });
        const response = await handler.fetch(forwarded, { parsedBody: parsed });
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
        if (origin) { response.headers.set('Access-Control-Allow-Origin', origin); response.headers.set('Vary', 'Origin'); }
        if (!response.body) return response;
        // Legacy clients receive SSE: handler.fetch can resolve before the tool finishes.
        // Keep the concurrency slot until the response is consumed, cancelled or disconnected.
        const responseReader = response.body.getReader();
        abortStream = () => { void responseReader.cancel().catch(() => {}).finally(release); };
        request.signal.addEventListener('abort', abortStream, { once: true });
        if (request.signal.aborted) abortStream();
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await responseReader.read();
              if (done) { release(); controller.close(); }
              else controller.enqueue(value);
            } catch { release(); controller.error(new Error('MCP response interrupted.')); }
          },
          async cancel() { try { await responseReader.cancel(); } finally { release(); } },
        });
        transferred = true;
        return new Response(stream, { status: response.status, headers: response.headers });
      } catch { return reject(500, 'request_failed'); }
      finally { if (!transferred) release(); }
    },
  };
}

export async function listenHttp(config: Config, api: InjectCloudApi, audit?: Audit) {
  const http = config.http;
  if (!http) throw new Error('HTTP configuration is required.');
  const gateway = createGateway(config, api, audit);
  const server = createHttpServer({ maxHeaderSize: 16 * 1024 }, (req: IncomingMessage, res: ServerResponse) => {
    const abort = new AbortController();
    const disconnect = () => { if (!res.writableFinished) abort.abort(); };
    const timer = setTimeout(() => { abort.abort(); req.destroy(); res.destroy(); }, config.timeoutMs + 10_000);
    timer.unref();
    res.once('close', disconnect);
    req.once('aborted', disconnect);
    const run = async () => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) headers.set(key, value.join(', '));
        else if (value !== undefined) headers.set(key, value);
      }
      // Resolve only a relative request target; absolute URLs supplied by clients are rejected.
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) { res.writeHead(400); res.end(); return; }
      const target = new URL(req.url, http.publicUrl.origin);
      const request = new Request(target, {
        method: req.method, headers, signal: abort.signal,
        ...(['GET', 'HEAD'].includes(req.method ?? 'GET') ? {} : { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: 'half' }),
      } as RequestInit);
      const response = await gateway.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res);
      else res.end();
    };
    void run().catch(() => { if (!res.headersSent) res.writeHead(500, { 'Cache-Control': 'no-store' }); res.end(); }).finally(() => {
      clearTimeout(timer); res.off('close', disconnect); req.off('aborted', disconnect);
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 5000;
  server.maxRequestsPerSocket = 100;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(http.port, http.host, () => { server.off('error', reject); resolve(); }); });
  return { server, close: async () => {
    await gateway.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  } };
}
