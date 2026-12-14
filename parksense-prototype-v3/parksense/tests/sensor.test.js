'use strict';
// QAS-4 integration test with accelerated timings (heartbeat 400 ms, fault after 1.2 s, scan every 200 ms).
process.env.PORT_BASE = '5300';
const test = require('node:test'); const assert = require('node:assert/strict');
const { start } = require('../tools/stack'); const { seed } = require('../tools/seed'); const { call, login, adminLogin, window, until } = require('./helpers/api');
const { SensorFleet } = require('../services/sensor-simulator/fleet');
let S, G, fleet, driver, admin;
test.before(async () => {
  S = await start({ portBase: 5300, dataDir: '/tmp/ps-sensor', clean: true, env: { FAULT_AFTER_MS: '1200', SCAN_MS: '200', BROKER_BACKOFF_MS: '100,200,300' } });
  G = S.gateway; admin = await seed(G); driver = await login(G, 'driver@parksense.test', 'Driver#123');
  await until(async () => (await call(G, 'GET', '/lots?lat=30.0444&lng=31.2357&radiusKm=1', { token: driver })).body.length > 0);   // read model has the lot
  const spots = Array.from({ length: 6 }, (_, i) => ({ lotId: 'CAIRO-DT', spotId: `CAIRO-DT-S00${i + 1}` }));
  fleet = new SensorFleet({ spots, heartbeatMs: 400, tickMs: 100 }); await fleet.announce(); fleet.start();
});
test.after(async () => { fleet.stop(); await S.stop(); });
const spotStatus = async (id) => { const r = await call(G, 'GET', '/lots/CAIRO-DT/spots', { token: driver }); return Array.isArray(r.body) ? r.body.find((s) => s.id === id) || {} : {}; };
test('QAS-4: a silent sensor is flagged UNKNOWN, cannot be booked, admin is alerted, other spots keep working, spot recovers', async () => {
  assert.ok(await until(async () => (await spotStatus('CAIRO-DT-S001')).status === 'FREE'), 'sensors reported');
  fleet.kill('CAIRO-DT-S001');
  assert.ok(await until(async () => (await spotStatus('CAIRO-DT-S001')).status === 'UNKNOWN', 5000), 'spot flagged UNKNOWN');
  const r = await call(G, 'POST', '/reservations', { token: driver, key: 's-1', body: { spotId: 'CAIRO-DT-S001', ...window(), paymentToken: 'tok_ok' } });
  assert.equal(r.status, 422); assert.equal(r.body.error.code, 'SPOT_UNKNOWN_STATE');
  assert.ok(await until(async () => (await (await fetch(`http://127.0.0.1:${S.ports.notification}/internal/notifications?template=SENSOR_FAULT_ALERT`)).json()).length > 0), 'administrator alerted');
  assert.equal((await spotStatus('CAIRO-DT-S002')).status, 'FREE');
  await fleet.setState('CAIRO-DT-S002', 'OCCUPIED'); assert.ok(await until(async () => (await spotStatus('CAIRO-DT-S002')).status === 'OCCUPIED'), 'other spots still update');
  const dash = await call(G, 'GET', '/admin/lots/CAIRO-DT/dashboard', { token: admin }); assert.ok(dash.body.alerts.some((a) => a.spotId === 'CAIRO-DT-S001'));
  fleet.revive('CAIRO-DT-S001'); assert.ok(await until(async () => (await spotStatus('CAIRO-DT-S001')).status === 'FREE', 5000), 'spot recovered');
  assert.equal((await call(G, 'POST', '/reservations', { token: driver, key: 's-2', body: { spotId: 'CAIRO-DT-S001', ...window(), paymentToken: 'tok_ok' } })).status, 201);
});
test('A MALFUNCTIONING sensor is flagged immediately', async () => {
  await fleet.malfunction('CAIRO-DT-S003');
  assert.ok(await until(async () => (await spotStatus('CAIRO-DT-S003')).status === 'UNKNOWN', 3000));
  await fleet.setState('CAIRO-DT-S003', 'FREE'); assert.ok(await until(async () => (await spotStatus('CAIRO-DT-S003')).status === 'FREE', 3000));
});
