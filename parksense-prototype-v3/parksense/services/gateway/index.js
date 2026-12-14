'use strict';
// API Gateway: single public entry point. TLS would terminate here in production (T-2).
// Verifies the JWT, checks roles, rate-limits, load-balances reservation replicas with failover, writes the audit trail (ADR-005).
const http = require('node:http'); const fs = require('node:fs'); const path = require('node:path'); const { randomUUID } = require('node:crypto');
const { ports, secret, t } = require('../../common/config'); const jwt = require('../../common/jwt'); const { agent, request } = require('../../common/http');
const log = require('../../common/log')('gateway');
const up = (port) => ({ port, healthy: true, downUntil: 0, served: 0 });
const upstreams = { auth: [up(ports.auth)], reservation: [up(ports.reservation), up(ports.reservation2)], availability: [up(ports.availability)] };
const ANY = ['driver', 'operator', 'admin'];
const ROUTES = [
  { m: /^(POST)$/, re: /^\/auth\/(register|login|admin\/login)$/, to: 'auth', pub: true },
  { m: /^GET$/, re: /^\/lots(\/[^/]+\/(spots|events))?$/, to: 'availability', roles: ANY },
  { m: /./, re: /^\/reservations(\/[^/]+(\/payment)?)?$/, to: 'reservation', roles: ['driver'] },
  { m: /^GET$/, re: /^\/admin\/lots\/[^/]+\/dashboard$/, to: 'reservation', roles: ['operator', 'admin'] },
  { m: /^POST$/, re: /^\/admin\/spots\/[^/]+\/override$/, to: 'reservation', roles: ['operator', 'admin'] },
  { m: /./, re: /^\/admin\/.+$/, to: 'reservation', roles: ['admin'] },
  { m: /^POST$/, re: /^\/gate\/validate$/, to: 'reservation', roles: ['operator', 'admin'] },
];
const buckets = new Map();                                    // token bucket per principal (rate limiting)
function allow(key) {
  const now = Date.now(); const b = buckets.get(key) || { tokens: t.rateBurst, at: now };
  b.tokens = Math.min(t.rateBurst, b.tokens + ((now - b.at) / 1000) * t.rateRps); b.at = now;
  if (b.tokens < 1) { buckets.set(key, b); return false; } b.tokens -= 1; buckets.set(key, b); return true;
}
const audit = (actor, action, resource, detail) => request(`http://127.0.0.1:${ports.auth}/internal/audit`, { method: 'POST', body: { actor, action, resource, detail }, timeoutMs: 2000 }).catch(() => {});
function send(res, status, code, message, extra = {}) { const b = JSON.stringify({ error: { code, message, ...extra } }); res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b), ...(status === 429 ? { 'Retry-After': '1' } : {}) }); res.end(b); }

function pick(list) {                                          // round robin over healthy replicas
  const now = Date.now(); const ok = list.filter((u) => u.healthy && u.downUntil <= now); const pool = ok.length ? ok : list;
  const u = pool.reduce((a, b) => (a.served <= b.served ? a : b)); u.served++; return u;
}
function proxy(req, res, body, list, attempt, tried, ident) {
  const node = pick(list.filter((u) => !tried.has(u)).length ? list.filter((u) => !tried.has(u)) : list); tried.add(node);
  const headers = { ...req.headers, host: `127.0.0.1:${node.port}`, 'x-trace-id': req.traceId };
  delete headers['x-user-id']; delete headers['x-user-role']; delete headers.authorization;
  if (ident) { headers['x-user-id'] = ident.sub; headers['x-user-role'] = ident.role; }
  const pr = http.request({ agent, hostname: '127.0.0.1', port: node.port, path: req.url.replace(/([?&])token=[^&]*&?/, '$1').replace(/[?&]$/, ''), method: req.method, headers }, (ures) => {
    res.writeHead(ures.statusCode, ures.headers); ures.pipe(res); res.on('close', () => ures.destroy());
  });
  pr.setTimeout(40000, () => pr.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
  pr.on('error', (e) => {
    node.downUntil = Date.now() + 3000;                       // passive health check: skip this replica for 3 s
    if (!res.headersSent && tried.size < list.length) return proxy(req, res, body, list, attempt + 1, tried, ident);   // failover to the next replica
    if (!res.headersSent) send(res, 503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable', { traceId: req.traceId });
  });
  if (body && body.length) pr.write(body); pr.end();
}

const LANDING = `<!doctype html><html><head><meta charset="utf-8"><title>ParkSense</title><style>body{font-family:Arial,sans-serif;max-width:560px;margin:60px auto;color:#1f2933}h1{color:#1F3A5F}a{display:block;margin:10px 0;padding:14px;border:1px solid #ccd;border-radius:8px;text-decoration:none;color:#1F3A5F;font-size:18px}small{color:#667}</style></head><body><h1>ParkSense</h1><p>The system is running.</p><a href="/app">Driver app</a><a href="/admin">Admin dashboard (operator / admin, needs a 2FA code)</a><a href="/health">System health (JSON)</a><small>All other addresses are the REST API and need a login token.</small></body></html>`;
http.createServer(async (req, res) => {
  req.traceId = randomUUID(); const u = new URL(req.url, 'http://x'); const p = u.pathname;
  if (req.method === 'GET' && p === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(LANDING); }
  if (p === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, upstreams: Object.fromEntries(Object.entries(upstreams).map(([k, v]) => [k, v.map((n) => ({ port: n.port, healthy: n.healthy, served: n.served }))])) })); }
  if (req.method === 'GET' && (p === '/app' || p === '/admin')) { const f = path.join(__dirname, '../../clients', p === '/app' ? 'driver-app.html' : 'admin.html'); res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(fs.readFileSync(f)); }
  const route = ROUTES.find((r) => r.m.test(req.method) && r.re.test(p));
  if (!route) return send(res, 404, 'NOT_FOUND', 'Unknown route');
  let ident = null;
  if (!route.pub) {
    const auth = req.headers.authorization || ''; const tok = auth.startsWith('Bearer ') ? auth.slice(7) : (p.endsWith('/events') ? u.searchParams.get('token') : null);
    ident = jwt.verify(tok, secret);
    if (!ident) { audit(null, 'REJECTED_401', p, `${req.method} from ${req.socket.remoteAddress}`); return send(res, 401, 'UNAUTHENTICATED', 'Missing, expired or invalid token', { traceId: req.traceId }); }
    if (!route.roles.includes(ident.role)) { audit(ident.sub, 'REJECTED_403', p, `${req.method} role ${ident.role}`); return send(res, 403, 'FORBIDDEN', 'Your role may not use this endpoint', { traceId: req.traceId }); }
  }
  if (!allow(ident ? ident.sub : req.socket.remoteAddress)) return send(res, 429, 'RATE_LIMITED', 'Too many requests', { traceId: req.traceId });
  const chunks = []; if (!['GET', 'HEAD', 'DELETE'].includes(req.method)) for await (const c of req) chunks.push(c);
  proxy(req, res, Buffer.concat(chunks), upstreams[route.to], 0, new Set(), ident);
}).listen(ports.gateway, '127.0.0.1', () => log('listening', { port: ports.gateway }));

setInterval(() => { for (const list of Object.values(upstreams)) for (const n of list) request(`http://127.0.0.1:${n.port}/health`, { timeoutMs: 800 }).then((r) => { n.healthy = r.status < 500; }).catch(() => { n.healthy = false; }); }, 1000).unref();
