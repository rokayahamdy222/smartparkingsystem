'use strict';
// Tiny HTTP toolkit: router, JSON helpers and a client with timeouts (no external dependencies).
const http = require('node:http');
const agent = new http.Agent({ keepAlive: true, maxSockets: 2048 });

function json(res, status, obj, headers = {}) {
  if (res.headersSent) return;
  const body = obj === undefined ? '' : JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
}
// One error body for every service (Milestone 2, section 4.4)
function fail(res, status, code, message, extra = {}) {
  json(res, status, { error: { code, message, traceId: res.req && res.req.headers['x-trace-id'], ...extra } });
}
class HttpError extends Error {
  constructor(status, code, message, extra) { super(message || code); this.status = status; this.code = code; this.extra = extra || {}; }
}

class App {
  constructor(name) { this.name = name; this.routes = []; }
  route(method, path, handler) {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handler });
  }
  get(p, h) { this.route('GET', p, h); } post(p, h) { this.route('POST', p, h); }
  put(p, h) { this.route('PUT', p, h); } patch(p, h) { this.route('PATCH', p, h); } delete(p, h) { this.route('DELETE', p, h); }
  listen(port, cb) {
    this.server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://x');
      req.path = u.pathname; req.query = Object.fromEntries(u.searchParams);
      const r = this.routes.find((r) => r.method === req.method && r.re.test(u.pathname));
      if (!r) return fail(res, 404, 'NOT_FOUND', 'Unknown route');
      const m = r.re.exec(u.pathname); req.params = {}; r.keys.forEach((k, i) => (req.params[k] = decodeURIComponent(m[i + 1])));
      try {
        if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
          const chunks = []; for await (const c of req) chunks.push(c);
          const raw = Buffer.concat(chunks).toString();
          try { req.body = raw ? JSON.parse(raw) : {}; } catch { return fail(res, 400, 'VALIDATION_ERROR', 'Body is not valid JSON'); }
        }
        await r.handler(req, res);
      } catch (e) {
        if (e instanceof HttpError) return fail(res, e.status, e.code, e.message, e.extra);
        console.error(this.name, 'unhandled', e);
        fail(res, 500, 'INTERNAL_ERROR', 'Unexpected error');
      }
    });
    this.server.keepAliveTimeout = 30000;
    this.server.listen(port, '127.0.0.1', cb);
    return this.server;
  }
}

// Client: resolves {status, headers, body}; rejects with err.code on network error / timeout
function request(url, { method = 'GET', headers = {}, body, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ agent, hostname: u.hostname, port: u.port, path: u.pathname + u.search, method,
      headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const raw = Buffer.concat(chunks).toString(); let b = raw; try { b = raw ? JSON.parse(raw) : {}; } catch { /* text */ } resolve({ status: res.statusCode, headers: res.headers, body: b }); });
    });
    req.setTimeout(timeoutMs, () => { const e = new Error('timeout'); e.code = 'ETIMEDOUT'; req.destroy(e); });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
module.exports = { App, json, fail, HttpError, request, agent };
