'use strict';
// Sensor simulator CLI: simulates all spots of the seeded lots. Control endpoint (port base+7):
//   POST /fail {spotId}   POST /recover {spotId}   POST /malfunction {spotId}
const { App, json, request } = require('../../common/http'); const { ports, t, B } = require('../../common/config'); const { SensorFleet } = require('./fleet');
(async () => {
  let snap; for (;;) { try { const r = await request(`http://127.0.0.1:${ports.reservation}/internal/snapshot`); if (r.status === 200 && r.body.spots.length) { snap = r.body; break; } } catch { /* wait */ } await new Promise((r) => setTimeout(r, 1000)); }
  const fleet = new SensorFleet({ spots: snap.spots.map((s) => ({ lotId: s.lotId, spotId: s.id })), heartbeatMs: t.heartbeatMs });
  await fleet.announce(); fleet.start();
  setInterval(() => { const all = [...fleet.sensors.values()].filter((s) => s.alive); const s = all[Math.floor(Math.random() * all.length)]; if (s) fleet.setState(s.spotId, s.state === 'FREE' ? 'OCCUPIED' : 'FREE').catch(() => {}); }, 3000).unref();
  const app = new App('sensor-simulator');
  app.post('/fail', (req, res) => { fleet.kill(req.body.spotId); json(res, 200, { ok: true }); });
  app.post('/recover', (req, res) => { fleet.revive(req.body.spotId); json(res, 200, { ok: true }); });
  app.post('/malfunction', async (req, res) => { await fleet.malfunction(req.body.spotId); json(res, 200, { ok: true }); });
  app.listen(B + 7, () => console.log(JSON.stringify({ svc: 'sensor-simulator', msg: 'running', sensors: fleet.sensors.size, control: B + 7 })));
})();
