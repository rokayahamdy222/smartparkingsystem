'use strict';
const db = require('../../common/db'); const { dataDir } = require('../../common/config');
const store = db.open(dataDir, 'payment.db');
store.exec(`CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY AUTOINCREMENT, idem_key TEXT UNIQUE NOT NULL, reservation_id TEXT,
  amount REAL, status TEXT, provider_ref TEXT, created_at INTEGER);`);
module.exports = {
  byKey: (k) => store.prepare('SELECT * FROM payments WHERE idem_key = ?').get(k),
  insert: (p) => store.prepare('INSERT INTO payments(idem_key, reservation_id, amount, status, provider_ref, created_at) VALUES(?,?,?,?,?,?)').run(p.idemKey, p.reservationId, p.amount, p.status, p.providerRef, Date.now()),
  count: () => store.prepare('SELECT COUNT(*) AS n FROM payments').get().n,
};
