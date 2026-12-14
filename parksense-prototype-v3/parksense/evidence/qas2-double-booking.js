'use strict';
// QAS-2: 0 double bookings in 1,000 simultaneous attempts on 100 spots; 95% of responses within 3 s.
process.env.PORT_BASE = '6200';
const { DatabaseSync } = require('node:sqlite'); const { pct, save, boot, makeDrivers, createLot, api } = require('./lib');
(async () => {
  const { S, G, admin } = await boot(6200);
  const drivers = await makeDrivers(G, 20);
  const runs = [];
  for (let run = 1; run <= 3; run++) {
    const lot = 'EV2R' + run; await createLot(G, admin, lot, 100); await api.sleep(1500);
    const w = api.window(2, 1); const attempts = [];
    for (let spot = 1; spot <= 100; spot++) for (let k = 0; k < 10; k++) attempts.push({ spot: `${lot}-S${String(spot).padStart(3, '0')}`, driver: drivers[(spot * 10 + k) % drivers.length], id: spot * 10 + k });
    const t0 = Date.now();
    const res = await Promise.all(attempts.map(async (a) => { const s = Date.now(); const r = await api.call(G, 'POST', '/reservations', { token: a.driver, key: `r${run}-${a.id}`, body: { spotId: a.spot, ...w, paymentToken: 'tok_ok' } }); return { status: r.status, ms: Date.now() - s, spot: a.spot }; }));
    const wall = Date.now() - t0;
    const ok = res.filter((r) => r.status === 201), conflict = res.filter((r) => r.status === 409), other = res.filter((r) => r.status !== 201 && r.status !== 409);
    const perSpot = {}; for (const r of ok) perSpot[r.spot] = (perSpot[r.spot] || 0) + 1;
    const db = new DatabaseSync(`${S.dataDir}/reservation.db`, { readOnly: true });
    const overlaps = db.prepare("SELECT COUNT(*) n FROM reservations a JOIN reservations b ON a.spot_id=b.spot_id AND a.id<b.id AND a.status IN ('PENDING_PAYMENT','CONFIRMED') AND b.status IN ('PENDING_PAYMENT','CONFIRMED') AND a.start_ts<b.end_ts AND a.end_ts>b.start_ts").get().n;
    const confirmed = db.prepare("SELECT COUNT(*) n FROM reservations WHERE status='CONFIRMED' AND spot_id LIKE ?").get(lot + '-%').n; db.close();
    const lat = res.map((r) => r.ms);
    runs.push({ run, attempts: res.length, confirmed201: ok.length, conflicts409: conflict.length, otherResponses: other.length, spotsWithMoreThanOneBooking: Object.values(perSpot).filter((n) => n > 1).length,
      databaseOverlappingPairs: overlaps, databaseConfirmedRows: confirmed, wallClockMs: wall, latencyMs: { p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: Math.max(...lat) } });
  }
  save('qas2', { scenario: 'QAS-2 No double booking', target: '0 double bookings in 1,000 simultaneous attempts on 100 spots; 95% of responses within 3 s', runs,
    met: { noDoubleBooking: runs.every((r) => r.databaseOverlappingPairs === 0 && r.spotsWithMoreThanOneBooking === 0 && r.confirmed201 === 100), p95Within3s: runs.every((r) => r.latencyMs.p95 <= 3000) } });
  await S.stop(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
