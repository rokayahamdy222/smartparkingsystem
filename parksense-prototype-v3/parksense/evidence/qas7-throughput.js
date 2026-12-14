'use strict';
// QAS-7: sensor update rate grows to 2,000 events/s. Target: 95% of updates reach the app within 2 s, 0 events lost.
// The sensor events go broker -> ingestion -> broker -> availability -> SSE push to clients.
process.env.PORT_BASE = '6700';
const { pct, save, boot, makeDrivers, createLot, api, sse } = require('./lib'); const { publishMqtt } = require('../common/brokerClient');
(async () => {
  const { S, G, admin } = await boot(6700);
  const [driver] = await makeDrivers(G, 1); const LOTS = 10, PER = 100; const spots = [];
  for (let l = 0; l < LOTS; l++) { await createLot(G, admin, 'EV7L' + l, PER, 30 + l * 0.001, 31); for (let s = 1; s <= PER; s++) spots.push({ lotId: 'EV7L' + l, spotId: `EV7L${l}-S${String(s).padStart(3, '0')}` }); }
  await api.sleep(3000);
  const state = new Map(spots.map((s) => [s.spotId, 'FREE'])); let lat = []; let received = 0; let phaseOn = false;
  const streams = Array.from({ length: LOTS }, (_, l) => sse(G, 'EV7L' + l, driver, (e, now) => { if (phaseOn && e.occurredAt && e.status !== 'UNKNOWN') { received++; lat.push(now - Date.parse(e.occurredAt)); } }));
  await publishMqtt(spots.map((s) => ({ topic: `sensor/${s.lotId}/${s.spotId}/status`, payload: { sensorId: 'SN-' + s.spotId, state: 'FREE', ts: Date.now() } }))); await api.sleep(3000);
  const results = [];
  for (const rate of [500, 1000, 2000]) {
    lat = []; received = 0; phaseOn = true; let sent = 0; const DUR = 15000; const tick = 100; const perTick = rate / (1000 / tick); let maxDepth = 0;
    const depthTimer = setInterval(async () => { try { const qs = await (await fetch(`http://127.0.0.1:${S.ports.broker}/queues`)).json(); maxDepth = Math.max(maxDepth, ...qs.map((q) => q.depth)); } catch { /* ignore */ } }, 500);
    const t0 = Date.now(); let n = 0;
    while (Date.now() - t0 < DUR) {
      const due = Math.floor(((Date.now() - t0) / tick)) * perTick; const batch = [];
      while (n < due) { const s = spots[Math.floor(Math.random() * spots.length)]; const next = state.get(s.spotId) === 'FREE' ? 'OCCUPIED' : 'FREE'; state.set(s.spotId, next); batch.push({ topic: `sensor/${s.lotId}/${s.spotId}/status`, payload: { sensorId: 'SN-' + s.spotId, state: next, ts: Date.now() } }); n++; }
      if (batch.length) { await publishMqtt(batch); sent += batch.length; }
      await api.sleep(Math.max(1, tick - ((Date.now() - t0) % tick)));
    }
    const sendSecs = (Date.now() - t0) / 1000; await api.sleep(10000); phaseOn = false; clearInterval(depthTimer);
    results.push({ targetEventsPerSec: rate, sent, achievedSendRate: Math.round(sent / sendSecs), received, lost: sent - received, lossPercent: Math.round(((sent - received) / sent) * 10000) / 100,
      latencyMs: { p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: lat.length ? Math.max(...lat) : null }, maxBrokerQueueDepth: maxDepth, within2sPercent: Math.round((lat.filter((x) => x <= 2000).length / Math.max(1, sent)) * 10000) / 100 });
    await api.sleep(3000);
  }
  save('qas7', { scenario: 'QAS-7 City-wide growth', target: '2,000 events/s; 95% of sensor updates reach the app within 2 s; 0 events lost', sensors: spots.length, results,
    met: Object.fromEntries(results.map((r) => ['at' + r.targetEventsPerSec, r.within2sPercent >= 95 && r.lost === 0])) });
  streams.forEach((s) => s.close()); await S.stop(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
