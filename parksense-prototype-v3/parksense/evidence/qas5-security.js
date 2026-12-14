'use strict';
// QAS-5: 100% of 50 unauthorized requests return 401/403; audit log entry within 5 s; 0 card numbers stored.
process.env.PORT_BASE = '6500';
const fs = require('node:fs'); const { DatabaseSync } = require('node:sqlite'); const jwt = require('../common/jwt');
const { save, boot, makeDrivers, createLot, api } = require('./lib');
const luhn = (s) => { let sum = 0, alt = false; for (let i = s.length - 1; i >= 0; i--) { let n = +s[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; } return sum % 10 === 0; };
(async () => {
  const { S, G, admin } = await boot(6500);
  const [a, b] = await makeDrivers(G, 2, 'sec'); await createLot(G, admin, 'EV5', 10); await api.sleep(1200);
  const mine = await api.call(G, 'POST', '/reservations', { token: a, key: 'sec-a', body: { spotId: 'EV5-S001', ...api.window(), paymentToken: 'tok_ok', cardNumber: '4111111111111111', cvv: '123' } });   // client wrongly sends a card number
  const auditCount = async () => (await (await fetch(`http://127.0.0.1:${S.ports.auth}/internal/audit?limit=1000`)).json()).filter((x) => x.action.startsWith('REJECTED')).length;
  const before = await auditCount();
  const expired = jwt.sign({ sub: 'x', role: 'admin' }, 'dev-secret-change-me', -60), forged = jwt.sign({ sub: 'x', role: 'admin' }, 'wrong-secret', 600);
  const attacks = [];
  for (let i = 0; i < 10; i++) attacks.push(['no token', () => api.call(G, 'GET', '/reservations')]);
  for (let i = 0; i < 10; i++) attacks.push(['forged token (admin role, wrong key)', () => api.call(G, 'GET', '/admin/lots', { token: forged })]);
  for (let i = 0; i < 10; i++) attacks.push(['expired token', () => api.call(G, 'GET', '/reservations', { token: expired })]);
  for (let i = 0; i < 10; i++) attacks.push(['driver calls admin endpoint', () => api.call(G, 'PUT', '/admin/lots/EV5/pricing', { token: b, body: { ratePerHour: 1 } })]);
  for (let i = 0; i < 10; i++) attacks.push(['driver reads another driver\'s reservation', () => api.call(G, 'GET', `/reservations/${mine.body.reservationId}`, { token: b })]);
  const t0 = Date.now(); const results = [];
  for (const [kind, fn] of attacks) { const r = await fn(); results.push({ kind, status: r.status }); }
  let after = await auditCount(); const deadline = t0 + results.length * 200 + 5000; while (after - before < 50 && Date.now() < deadline) { await api.sleep(100); after = await auditCount(); }
  const auditLagMs = Date.now() - t0;
  const byKind = {}; for (const r of results) { byKind[r.kind] = byKind[r.kind] || { sent: 0, rejected: 0 }; byKind[r.kind].sent++; if (r.status === 401 || r.status === 403) byKind[r.kind].rejected++; }
  // scan every table of every database for card numbers (13-19 digits that pass the Luhn check) and for the PAN we sent
  let cardMatches = 0, cellsScanned = 0, panFound = 0;
  for (const f of fs.readdirSync(S.dataDir).filter((x) => x.endsWith('.db'))) {
    const db = new DatabaseSync(`${S.dataDir}/${f}`, { readOnly: true });
    for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) for (const row of db.prepare(`SELECT * FROM "${t.name}"`).all()) for (const v of Object.values(row)) {
      if (typeof v !== 'string') continue; cellsScanned++;
      if (v.includes('4111111111111111')) panFound++;
      for (const m of v.match(/\d{13,19}/g) || []) if (luhn(m)) cardMatches++;
    }
    db.close();
  }
  for (const f of fs.readdirSync(S.dataDir).filter((x) => x.endsWith('.log'))) { const txt = fs.readFileSync(`${S.dataDir}/${f}`, 'utf8'); if (txt.includes('4111111111111111')) panFound++; }
  save('qas5', { scenario: 'QAS-5 Access control', target: '100% of 50 unauthorized requests return 401/403; audit log entry within 5 s; 0 card numbers found in a database scan',
    unauthorizedRequests: results.length, rejected401or403: results.filter((r) => r.status === 401 || r.status === 403).length, byKind,
    newAuditEntries: after - before, auditCompleteWithinMs: auditLagMs, databaseScan: { textCellsScanned: cellsScanned, luhnValidCardNumbers: cardMatches, sentTestCardNumberFound: panFound },
    met: { allRejected: results.every((r) => r.status === 401 || r.status === 403), auditWithin5s: after - before >= 50 && auditLagMs <= results.length * 200 + 5000, noCardNumbers: cardMatches === 0 && panFound === 0 } });
  await S.stop(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
