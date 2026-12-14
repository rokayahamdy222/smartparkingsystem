'use strict';
// QAS-1 / T-6: 500 concurrent users searching; target 95% of searches under 1 s and 99% under 3 s.
process.env.PORT_BASE = '6100';
const { pct, save, boot, makeDrivers, createLot, api } = require('./lib');
(async () => {
  const { S, G, admin } = await boot(6100);
  const drivers = await makeDrivers(G, 25, 'q1');
  for (let i = 0; i < 10; i++) await createLot(G, admin, 'EV1L' + i, 30, 30.04 + i * 0.002, 31.23 + i * 0.002);
  await api.sleep(2000);
  const lat = []; let errors = 0, total = 0; const VUS = 500, RAMP = 3000, DURATION = 20000; const t0 = Date.now(); let measuring = false;
  const vu = async (i) => {
    await api.sleep((i / VUS) * RAMP); const token = drivers[i % drivers.length];
    while (Date.now() - t0 < RAMP + DURATION) {
      const s = Date.now(); let ok = true;
      try { const r = await api.call(G, 'GET', '/lots?lat=30.045&lng=31.235&radiusKm=3', { token }); ok = r.status === 200 && r.body.length > 0; } catch { ok = false; }
      if (Date.now() - t0 > RAMP) { total++; if (!ok) errors++; else lat.push(Date.now() - s); }
      await api.sleep(800 + Math.random() * 400);                                  // think time about 1 s
    }
  };
  await Promise.all(Array.from({ length: VUS }, (_, i) => vu(i)));
  const secs = DURATION / 1000;
  save('qas1', { scenario: 'QAS-1 Live search (also T-6: 500 concurrent users)', target: '95% of searches under 1 s and 99% under 3 s with 500 concurrent users',
    virtualUsers: VUS, thinkTimeMs: '800-1200', measuredSeconds: secs, requests: total, errors, throughputPerSec: Math.round(total / secs),
    latencyMs: { p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: Math.max(...lat) }, met: { p95Under1s: pct(lat, 95) < 1000, p99Under3s: pct(lat, 99) < 3000, noErrors: errors === 0 } });
  await S.stop(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
