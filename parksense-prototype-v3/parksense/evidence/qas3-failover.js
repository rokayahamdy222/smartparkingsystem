'use strict';
// QAS-3: one Reservation Service replica is killed (SIGKILL) under load. Target: recovery within 30 s, 0 confirmed reservations lost.
process.env.PORT_BASE = '6300';
const { DatabaseSync } = require('node:sqlite'); const { pct, save, boot, makeDrivers, createLot, api } = require('./lib');
(async () => {
  const { S, G, admin } = await boot(6300);
  const drivers = await makeDrivers(G, 20, 'q3'); await createLot(G, admin, 'EV3', 100); await api.sleep(1500);
  const VUS = 100, T_KILL = 8000, T_RESTART = 20000, T_END = 30000; const t0 = Date.now(); const log = []; const confirmed = new Set(); let seq = 0;
  const vu = async (i) => {
    const token = drivers[i % drivers.length];
    while (Date.now() - t0 < T_END) {
      const s = Date.now(); const n = seq++; let status = 0;
      try {
        const spot = `EV3-S${String(1 + Math.floor(Math.random() * 100)).padStart(3, '0')}`; const slot = 1 + Math.floor(Math.random() * 400);
        const r = await api.call(G, 'POST', '/reservations', { token, key: `q3-${n}`, body: { spotId: spot, ...api.window(slot, 1), paymentToken: 'tok_ok' } });
        status = r.status; if (r.status === 201) confirmed.add(r.body.reservationId);
      } catch { status = 0; }
      log.push({ at: s - t0, ms: Date.now() - s, status }); await api.sleep(150 + Math.random() * 100);
    }
  };
  const killer = (async () => { await api.sleep(T_KILL); globalThis.killedAt = Date.now() - t0; console.error('killing', globalThis.killedAt); await S.kill('reservation'); console.error('killed'); await api.sleep(T_RESTART - T_KILL); globalThis.restartAt = Date.now() - t0; console.error('restarting'); await S.restart('reservation'); console.error('restarted'); })();
  console.error('load started'); await Promise.all([...Array.from({ length: VUS }, (_, i) => vu(i)), killer]); console.error('load done');
  const failed = (r) => r.status === 0 || r.status >= 500; const killedAt = globalThis.killedAt;
  const afterKill = log.filter((r) => r.at >= killedAt); const errs = afterKill.filter(failed);
  const recoveryMs = errs.length ? Math.max(...errs.map((r) => r.at + r.ms)) - killedAt : 0;
  const health = await (await fetch(G + '/health')).json();
  const db = new DatabaseSync(`${S.dataDir}/reservation.db`, { readOnly: true });
  const rows = db.prepare("SELECT id FROM reservations WHERE status='CONFIRMED'").all().map((r) => r.id); db.close();
  const lost = [...confirmed].filter((id) => !rows.includes(id)).length;
  const bucket = (from, to) => { const x = log.filter((r) => r.at >= from && r.at < to); return { requests: x.length, errors: x.filter(failed).length, p95Ms: pct(x.map((r) => r.ms), 95) }; };
  save('qas3', { scenario: 'QAS-3 Service failure', target: 'recovery within 30 s; 0 confirmed reservations lost; booking availability stays high',
    virtualUsers: VUS, killedReplicaAtMs: killedAt, restartedAtMs: globalThis.restartAt, phases: { before: bucket(0, killedAt), afterKillWhileOneReplica: bucket(killedAt, globalThis.restartAt), afterRestart: bucket(globalThis.restartAt, T_END) },
    totalRequests: log.length, requestsFailedAfterKill: errs.length, recoveryMs, availabilityAfterKillPercent: Math.round((1 - errs.length / Math.max(1, afterKill.length)) * 10000) / 100,
    confirmedByClients: confirmed.size, confirmedInDatabase: rows.length, confirmedLost: lost, gatewayUpstreams: health.upstreams.reservation,
    met: { recoveryWithin30s: recoveryMs <= 30000, zeroLost: lost === 0 } });
  await S.stop(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
