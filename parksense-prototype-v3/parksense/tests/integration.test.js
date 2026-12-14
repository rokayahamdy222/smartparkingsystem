'use strict';
// Integration tests across component boundaries: the real services run as separate processes.
process.env.PORT_BASE = '5100';
const test = require('node:test'); const assert = require('node:assert/strict');
const { start } = require('../tools/stack'); const { seed } = require('../tools/seed'); const { call, login, adminLogin, window, until, sleep } = require('./helpers/api');
let S, G, admin, d1, d2, operator;
const gw = () => G;
test.before(async () => {
  S = await start({ portBase: 5100, dataDir: '/tmp/ps-int', clean: true, env: { PAY_BACKOFF_MS: '10', HOLD_MS: '1500', EXPIRY_SCAN_MS: '300', BREAKER_RESET_MS: '800', BROKER_BACKOFF_MS: '100,200,300' } });
  G = S.gateway; admin = await seed(G);
  d1 = await login(G, 'driver@parksense.test', 'Driver#123'); d2 = await login(G, 'driver2@parksense.test', 'Driver#123');
  operator = await adminLogin(G, 'operator@parksense.test', 'Operator#123', 'GEZDGNBVGY3TQOJQ');
  await until(async () => (await call(G, 'GET', '/lots?lat=30.0444&lng=31.2357&radiusKm=1', { token: d1 })).body.length > 0);
});
test.after(async () => { await S.stop(); });
const reserve = (token, spot, key, extra = {}) => call(G, 'POST', '/reservations', { token, key, body: { spotId: spot, ...window(), paymentToken: 'tok_ok', ...extra } });

test('UC-01..UC-08 core flow: register, search, reserve+pay, availability and notification update', async () => {
  assert.equal((await call(G, 'POST', '/auth/register', { body: { email: 'new@test.com', password: 'Passw0rd!', consent: true } })).status, 201);
  assert.equal((await call(G, 'POST', '/auth/register', { body: { email: 'x@test.com', password: 'Passw0rd!' } })).body.error.code, 'CONSENT_REQUIRED');
  const before = (await call(G, 'GET', '/lots?lat=30.0444&lng=31.2357&radiusKm=1', { token: d1 })).body.find((l) => l.id === 'CAIRO-DT');
  const r = await reserve(d1, 'CAIRO-DT-S010', 'core-1'); assert.equal(r.status, 201); assert.equal(r.body.status, 'CONFIRMED'); assert.equal(r.body.price, 20);
  const after = await until(async () => { const l = (await call(G, 'GET', '/lots?lat=30.0444&lng=31.2357&radiusKm=1', { token: d1 })).body.find((x) => x.id === 'CAIRO-DT'); return l.free === before.free - 1 && l; });
  assert.ok(after, 'availability read model updated through the broker');
  const note = await until(async () => { const n = await (await fetch(`http://127.0.0.1:${S.ports.notification}/internal/notifications?template=BOOKING_CONFIRMED`)).json(); return n.find((x) => x.text.includes(r.body.reservationId)); });
  assert.ok(note, 'confirmation notification sent');
  assert.equal((await call(G, 'GET', '/reservations', { token: d1 })).body.length >= 1, true);
  const replay = await reserve(d1, 'CAIRO-DT-S010', 'core-1'); assert.equal(replay.status, 200); assert.equal(replay.body.reservationId, r.body.reservationId);
  const ext = await call(G, 'PATCH', `/reservations/${r.body.reservationId}`, { token: d1, body: { endTime: new Date(Date.now() + 3 * 3600e3).toISOString() } }); assert.equal(ext.status, 200);
  assert.equal((await call(G, 'DELETE', `/reservations/${r.body.reservationId}`, { token: d1 })).status, 204);
  const freed = await until(async () => (await call(G, 'GET', '/lots?lat=30.0444&lng=31.2357&radiusKm=1', { token: d1 })).body.find((x) => x.id === 'CAIRO-DT').free === before.free);
  assert.ok(freed, 'cancelling frees the spot');
});
test('QAS-2: 20 simultaneous requests for the same spot give exactly one reservation', async () => {
  const w = window(2, 1); const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => call(G, 'POST', '/reservations', { token: i % 2 ? d1 : d2, key: 'c-' + i, body: { spotId: 'CAIRO-DT-S011', ...w, paymentToken: 'tok_ok' } })));
  assert.equal(rs.filter((x) => x.status === 201).length, 1);
  assert.equal(rs.filter((x) => x.status === 409 && x.body.error.code === 'SPOT_UNAVAILABLE').length, 19);
  assert.ok(rs.find((x) => x.status === 409).body.error.alternatives.sameLot.length > 0, 'alternatives are offered');
});
test('QAS-5: authentication, roles and resource-level authorization', async () => {
  assert.equal((await call(G, 'GET', '/lots?lat=1&lng=1&radiusKm=1')).status, 401);
  assert.equal((await call(G, 'GET', '/lots?lat=1&lng=1&radiusKm=1', { token: d1 + 'x' })).status, 401);
  const mine = await reserve(d1, 'CAIRO-DT-S012', 'sec-1'); assert.equal(mine.status, 201);
  assert.equal((await call(G, 'GET', `/reservations/${mine.body.reservationId}`, { token: d2 })).status, 403);
  assert.equal((await call(G, 'DELETE', `/reservations/${mine.body.reservationId}`, { token: d2 })).status, 403);
  assert.equal((await call(G, 'GET', '/admin/lots', { token: d1 })).status, 403);
  assert.equal((await call(G, 'GET', '/admin/lots', { token: operator })).status, 403);          // operator is not an admin
  assert.equal((await call(G, 'GET', '/admin/lots/CAIRO-DT/dashboard', { token: operator })).status, 200);
  assert.equal((await call(G, 'POST', '/auth/admin/login', { body: { email: 'admin@parksense.test', password: 'Admin#123', totp: '000000' } })).status, 401);   // wrong 2FA
  const audit = await until(async () => { const a = await (await fetch(`http://127.0.0.1:${S.ports.auth}/internal/audit?limit=50`)).json(); return a.some((x) => x.action === 'REJECTED_403') && a.some((x) => x.action === 'REJECTED_401'); });
  assert.ok(audit, 'rejected requests are written to the audit log');
});
test('T-7: payment outage keeps the spot held, breaker fails fast, retry succeeds after recovery', async () => {
  const mode = (m) => fetch(`http://127.0.0.1:${S.ports.mockgw}/_mode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: m }) });
  await mode('down');
  const r = await reserve(d1, 'CAIRO-DT-S013', 'pay-1'); assert.equal(r.status, 503); assert.equal(r.body.error.code, 'PAYMENT_TEMPORARILY_UNAVAILABLE'); const id = r.body.error.reservationId; assert.ok(id);
  assert.equal((await reserve(d2, 'CAIRO-DT-S013', 'pay-2')).status, 409, 'the held spot cannot be taken by someone else');
  await mode('ok'); await sleep(900);                                                             // breaker reset time
  const ok = await call(G, 'POST', `/reservations/${id}/payment`, { token: d1, body: { paymentToken: 'tok_ok' } }); assert.equal(ok.status, 201); assert.equal(ok.body.status, 'CONFIRMED');
  const declined = await reserve(d1, 'CAIRO-DT-S014', 'pay-3', { paymentToken: 'tok_declined' }); assert.equal(declined.status, 402);
  assert.equal((await reserve(d2, 'CAIRO-DT-S014', 'pay-4')).status, 201, 'declined payment releases the spot');
});
test('ADR-003: an unpaid hold expires and the spot is released', async () => {
  await fetch(`http://127.0.0.1:${S.ports.mockgw}/_mode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'down' }) });
  const r = await reserve(d1, 'CAIRO-DT-S015', 'hold-1'); assert.equal(r.status, 503);
  await fetch(`http://127.0.0.1:${S.ports.mockgw}/_mode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'ok' }) });
  await sleep(2300);
  assert.equal((await reserve(d2, 'CAIRO-DT-S015', 'hold-2')).status, 201);
});
test('UC-10/UC-11: operator override blocks booking, admin changes pricing, admin creates a lot without code change (T-9)', async () => {
  assert.equal((await call(G, 'POST', '/admin/spots/CAIRO-DT-S016/override', { token: operator, body: { status: 'OUT_OF_SERVICE' } })).status, 200);
  assert.equal((await reserve(d1, 'CAIRO-DT-S016', 'ov-1')).status, 409);
  assert.equal((await call(G, 'PUT', '/admin/lots/NASR-CITY/pricing', { token: admin, body: { ratePerHour: 30 } })).status, 200);
  assert.equal((await reserve(d1, 'NASR-CITY-S001', 'pr-1')).body.price, 30);
  assert.equal((await call(G, 'POST', '/admin/lots', { token: admin, body: { id: 'NEW-LOT', name: 'New', lat: 30.1, lng: 31.3, ratePerHour: 10, spotCount: 3 } })).status, 201);
  assert.ok(await until(async () => (await call(G, 'GET', '/lots?lat=30.1&lng=31.3&radiusKm=1', { token: d1 })).body.some((l) => l.id === 'NEW-LOT')), 'new lot becomes searchable');
});
test('Validation and error format', async () => {
  const bad = await call(G, 'GET', '/lots?lat=abc', { token: d1 }); assert.equal(bad.status, 400); assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
  assert.equal((await call(G, 'POST', '/reservations', { token: d1, body: {} })).status, 400);
  assert.equal((await reserve(d1, 'NO-SUCH-SPOT', 'v-1')).status, 404);
});
test('Broker: acknowledged messages leave the queues and nothing is dead-lettered', async () => {
  await sleep(500); const qs = await (await fetch(`http://127.0.0.1:${S.ports.broker}/queues`)).json();
  for (const q of qs) { assert.equal(q.depth, 0, q.name + ' is empty'); assert.equal(q.deadLetters, 0, q.name + ' has no dead letters'); }
});
