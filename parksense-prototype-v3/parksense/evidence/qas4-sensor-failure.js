'use strict';
// QAS-4 with the real design timings: heartbeat 10 s, failed after 20 s of silence, scan every 5 s.
// Target: spot flagged within 30 s; administrator alerted within 60 s; 0 bookings on flagged spot; other spots still update within 2 s.
process.env.PORT_BASE = '6400';
const { pct, save, boot, makeDrivers, createLot, api, sse } = require('./lib'); const { SensorFleet } = require('../services/sensor-simulator/fleet');
(async () => {
  const { S, G, admin } = await boot(6400);
  const [driver] = await makeDrivers(G, 1); await createLot(G, admin, 'EV4', 30); await api.sleep(1500);
  const spots = Array.from({ length: 30 }, (_, i) => ({ lotId: 'EV4', spotId: `EV4-S${String(i + 1).padStart(3, '0')}` }));
  const fleet = new SensorFleet({ spots, heartbeatMs: 10000, tickMs: 250 }); await fleet.announce(); fleet.start();
  const unknownAt = {}; const healthyLat = [];
  const stream = sse(G, 'EV4', driver, (e, now) => { if (e.status === 'UNKNOWN' && !unknownAt[e.spotId]) unknownAt[e.spotId] = now; if (e.status !== 'UNKNOWN' && e.spotId.endsWith('S030') || e.spotId.endsWith('S029')) healthyLat.push(now - Date.parse(e.occurredAt)); });
  await api.sleep(12000);                                                        // let heartbeats start (random phase for every sensor)
  const killed = {}; const victims = ['EV4-S001', 'EV4-S002', 'EV4-S003', 'EV4-S004', 'EV4-S005', 'EV4-S006'];
  const flip = setInterval(() => { const id = Math.random() < 0.5 ? 'EV4-S029' : 'EV4-S030'; const s = fleet.sensors.get(id); fleet.setState(id, s.state === 'FREE' ? 'OCCUPIED' : 'FREE').catch(() => {}); }, 1500);   // healthy spots keep changing
  for (const v of victims) { killed[v] = fleet.kill(v); await api.sleep(1700); }   // staggered failures, different phase against the 5 s scan
  await api.sleep(32000); clearInterval(flip);
  const notes = await (await fetch(`http://127.0.0.1:${S.ports.notification}/internal/notifications?template=SENSOR_FAULT_ALERT`)).json();
  const trials = [];
  for (const v of victims) {
    const bookingTry = await api.call(G, 'POST', '/reservations', { token: driver, key: 'q4-' + v, body: { spotId: v, ...api.window(), paymentToken: 'tok_ok' } });
    const note = notes.find((n) => n.text.includes(v));
    trials.push({ spot: v, flaggedUnknownAfterMs: unknownAt[v] ? unknownAt[v] - killed[v] : null, adminAlertAfterMs: note ? Date.parse(note.sentAt) - killed[v] : null, bookingStatus: bookingTry.status, bookingCode: bookingTry.body.error && bookingTry.body.error.code });
  }
  const dash = await api.call(G, 'GET', '/admin/lots/EV4/dashboard', { token: admin });
  const flagged = trials.map((t) => t.flaggedUnknownAfterMs).filter((x) => x !== null), alerts = trials.map((t) => t.adminAlertAfterMs).filter((x) => x !== null);
  save('qas4', { scenario: 'QAS-4 Sensor failure', target: 'flagged within 30 s; admin alerted within 60 s; 0 bookings on a flagged spot; other spots still update within 2 s',
    timing: { heartbeatMs: 10000, faultAfterMs: 20000, scanMs: 5000 }, trials, healthySpotUpdateLatencyMs: { samples: healthyLat.length, p50: pct(healthyLat, 50), p95: pct(healthyLat, 95), max: Math.max(...healthyLat) },
    dashboardAlerts: dash.body.alerts.length, flaggedMs: { min: Math.min(...flagged), max: Math.max(...flagged) }, alertMs: { min: Math.min(...alerts), max: Math.max(...alerts) },
    met: { allFlaggedWithin30s: flagged.length === victims.length && Math.max(...flagged) <= 30000, allAlertedWithin60s: alerts.length === victims.length && Math.max(...alerts) <= 60000,
      zeroBookingsOnFlaggedSpots: trials.every((t) => t.bookingStatus === 422), healthySpotsWithin2s: pct(healthyLat, 95) <= 2000 } });
  stream.close(); fleet.stop(); await S.stop(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
