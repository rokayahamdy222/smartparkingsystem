'use strict';
const totp = require('../../common/totp');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(base, method, p, { token, body, key } = {}) {
  const r = await fetch(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let b = text; try { b = text ? JSON.parse(text) : {}; } catch { /* text */ }
  return { status: r.status, body: b };
}
const login = async (base, email, password) => (await call(base, 'POST', '/auth/login', { body: { email, password } })).body.token;
const adminLogin = async (base, email = 'admin@parksense.test', password = 'Admin#123', secret = 'JBSWY3DPEHPK3PXP') => (await call(base, 'POST', '/auth/admin/login', { body: { email, password, totp: totp.generate(secret) } })).body.token;
const window = (fromH = 1, hours = 1) => { const base = Date.now(); return { startTime: new Date(base + fromH * 3600e3).toISOString(), endTime: new Date(base + (fromH + hours) * 3600e3).toISOString() }; };
async function until(fn, ms = 5000, step = 50) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return v; await sleep(step); } }
module.exports = { call, login, adminLogin, window, until, sleep };
