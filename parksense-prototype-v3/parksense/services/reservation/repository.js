'use strict';
// Persistence layer of the Reservation Service (schema "reservation").
// The no-overlap rule is enforced by the database itself with triggers (ADR-003 / ADR-008: SQLite stand-in for
// the PostgreSQL exclusion constraint). The application cannot bypass it, whatever the number of replicas.
const crypto = require('node:crypto');
const db = require('../../common/db'); const { dataDir } = require('../../common/config');
const store = db.open(dataDir, 'reservation.db');
const ACTIVE = "('PENDING_PAYMENT','CONFIRMED')";
store.exec(`
CREATE TABLE IF NOT EXISTS lots(id TEXT PRIMARY KEY, name TEXT, lat REAL, lng REAL, status TEXT DEFAULT 'OPEN');
CREATE TABLE IF NOT EXISTS pricing_rules(id INTEGER PRIMARY KEY AUTOINCREMENT, lot_id TEXT, rate_per_hour REAL, valid_from INTEGER);
CREATE TABLE IF NOT EXISTS spots(id TEXT PRIMARY KEY, lot_id TEXT, label TEXT, status TEXT DEFAULT 'FREE');
CREATE TABLE IF NOT EXISTS reservations(id TEXT PRIMARY KEY, user_id TEXT, spot_id TEXT, start_ts INTEGER, end_ts INTEGER, status TEXT,
  price REAL, hold_expires_at INTEGER, idem_key TEXT, created_at INTEGER, UNIQUE(user_id, idem_key));
CREATE INDEX IF NOT EXISTS ix_res_spot ON reservations(spot_id, status);
CREATE TABLE IF NOT EXISTS outbox_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, type TEXT, payload TEXT, created_at INTEGER, claimed_by TEXT, claimed_at INTEGER, published_at INTEGER);
CREATE TABLE IF NOT EXISTS processed_events(event_id TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS no_overlap_ins BEFORE INSERT ON reservations WHEN NEW.status IN ${ACTIVE}
BEGIN SELECT RAISE(ABORT,'SPOT_OVERLAP') WHERE EXISTS (SELECT 1 FROM reservations r WHERE r.spot_id = NEW.spot_id AND r.status IN ${ACTIVE} AND NEW.start_ts < r.end_ts AND NEW.end_ts > r.start_ts); END;
CREATE TRIGGER IF NOT EXISTS no_overlap_upd BEFORE UPDATE OF start_ts, end_ts, status ON reservations WHEN NEW.status IN ${ACTIVE}
BEGIN SELECT RAISE(ABORT,'SPOT_OVERLAP') WHERE EXISTS (SELECT 1 FROM reservations r WHERE r.spot_id = NEW.spot_id AND r.id <> NEW.id AND r.status IN ${ACTIVE} AND NEW.start_ts < r.end_ts AND NEW.end_ts > r.start_ts); END;
`);
const q = (sql) => store.prepare(sql);
const insOutbox = q('INSERT INTO outbox_events(event_id, type, payload, created_at) VALUES(?,?,?,?)');
const addEvents = (events = []) => { for (const e of events) insOutbox.run(crypto.randomUUID(), e.type, JSON.stringify(e.payload), Date.now()); };
const isOverlap = (e) => /SPOT_OVERLAP/.test(String(e && e.message));

const listAll = () => db.prepare('SELECT * FROM reservations').all();
module.exports = {
  listAll,
  isOverlap,
  getSpot: (id) => q('SELECT s.*, l.name AS lot_name FROM spots s JOIN lots l ON l.id = s.lot_id WHERE s.id = ?').get(id),
  getLot: (id) => q('SELECT * FROM lots WHERE id = ?').get(id),
  latestRate: (lotId) => { const r = q('SELECT rate_per_hour FROM pricing_rules WHERE lot_id = ? ORDER BY id DESC LIMIT 1').get(lotId); return r ? r.rate_per_hour : null; },
  listLots: () => q('SELECT l.*, (SELECT rate_per_hour FROM pricing_rules p WHERE p.lot_id = l.id ORDER BY id DESC LIMIT 1) AS rate_per_hour FROM lots l').all(),
  listSpots: (lotId) => q('SELECT * FROM spots WHERE lot_id = ? ORDER BY id').all(lotId),
  insertLot: ({ lot, spots, rate }, events) => db.tx(store, () => {
    q('INSERT INTO lots(id, name, lat, lng) VALUES(?,?,?,?)').run(lot.id, lot.name, lot.lat, lot.lng);
    q('INSERT INTO pricing_rules(lot_id, rate_per_hour, valid_from) VALUES(?,?,?)').run(lot.id, rate, Date.now());
    for (const s of spots) q('INSERT INTO spots(id, lot_id, label) VALUES(?,?,?)').run(s.id, lot.id, s.label);
    addEvents(events);
  }),
  setRate: (lotId, rate, events) => db.tx(store, () => { q('INSERT INTO pricing_rules(lot_id, rate_per_hour, valid_from) VALUES(?,?,?)').run(lotId, rate, Date.now()); addEvents(events); }),
  setSpotStatus: (spotId, status, events) => db.tx(store, () => { q('UPDATE spots SET status = ? WHERE id = ?').run(status, spotId); addEvents(events); }),
  // Consumer side: returns true if the event had not been processed yet
  applySensorStatus: (eventId, spotId, status) => db.tx(store, () => {
    if (q('INSERT OR IGNORE INTO processed_events(event_id) VALUES(?)').run(eventId).changes === 0) return false;
    q("UPDATE spots SET status = ? WHERE id = ? AND status <> 'OUT_OF_SERVICE'").run(status, spotId); return true;
  }),
  insertReservation: (r, events) => db.tx(store, () => {
    q('INSERT INTO reservations(id, user_id, spot_id, start_ts, end_ts, status, price, hold_expires_at, idem_key, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(r.id, r.userId, r.spotId, r.startTs, r.endTs, r.status, r.price, r.holdExpiresAt, r.idemKey, Date.now());
    addEvents(events);
  }),
  getReservation: (id) => q('SELECT * FROM reservations WHERE id = ?').get(id),
  byKey: (userId, key) => q('SELECT * FROM reservations WHERE user_id = ? AND idem_key = ?').get(userId, key),
  listByUser: (userId) => q('SELECT * FROM reservations WHERE user_id = ? ORDER BY created_at DESC').all(userId),
  // Conditional status change (compare-and-set); returns true when the row was in one of the allowed states
  transition: (id, from, to, events) => db.tx(store, () => {
    const marks = from.map(() => '?').join(',');
    const ok = q(`UPDATE reservations SET status = ? WHERE id = ? AND status IN (${marks})`).run(to, id, ...from).changes > 0;
    if (ok) addEvents(events); return ok;
  }),
  extend: (id, newEnd, events) => db.tx(store, () => { q("UPDATE reservations SET end_ts = ? WHERE id = ? AND status = 'CONFIRMED'").run(newEnd, id); addEvents(events); }),
  expireHolds: (now, mkEvent) => db.tx(store, () => {
    const rows = q("SELECT r.*, s.lot_id FROM reservations r JOIN spots s ON s.id = r.spot_id WHERE r.status = 'PENDING_PAYMENT' AND r.hold_expires_at < ?").all(now);
    for (const r of rows) { q("UPDATE reservations SET status = 'EXPIRED' WHERE id = ?").run(r.id); addEvents([mkEvent(r)]); }
    return rows.length;
  }),
  alternatives: (lotId, startTs, endTs, excludeSpot) => {
    const free = `s.status IN ('FREE','OCCUPIED') AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.spot_id = s.id AND r.status IN ${ACTIVE} AND ? < r.end_ts AND ? > r.start_ts)`;
    return {
      sameLot: q(`SELECT s.id AS spotId, s.label FROM spots s WHERE s.lot_id = ? AND s.id <> ? AND ${free} LIMIT 3`).all(lotId, excludeSpot, startTs, endTs),
      otherLots: q(`SELECT l.id AS lotId, l.name FROM lots l WHERE l.id <> ? AND EXISTS (SELECT 1 FROM spots s WHERE s.lot_id = l.id AND ${free}) LIMIT 3`).all(lotId, startTs, endTs),
    };
  },
  claimOutbox: (replica, limit) => db.tx(store, () => {
    const rows = q('SELECT * FROM outbox_events WHERE published_at IS NULL AND (claimed_at IS NULL OR claimed_at < ?) ORDER BY seq LIMIT ?').all(Date.now() - 5000, limit);
    for (const r of rows) q('UPDATE outbox_events SET claimed_by = ?, claimed_at = ? WHERE seq = ?').run(replica, Date.now(), r.seq);
    return rows;
  }),
  markPublished: (seqs) => db.tx(store, () => { for (const s of seqs) q('UPDATE outbox_events SET published_at = ? WHERE seq = ?').run(Date.now(), s); }),
  snapshot: () => ({
    lots: q('SELECT l.id, l.name, l.lat, l.lng, (SELECT rate_per_hour FROM pricing_rules p WHERE p.lot_id = l.id ORDER BY id DESC LIMIT 1) AS ratePerHour FROM lots l').all(),
    spots: q('SELECT id, lot_id AS lotId, label, status FROM spots').all(),
    reservedSpotIds: q(`SELECT DISTINCT spot_id FROM reservations WHERE status IN ${ACTIVE}`).all().map((r) => r.spot_id),
  }),
  dashboard: (lotId) => ({
    spots: q('SELECT id, label, status FROM spots WHERE lot_id = ? ORDER BY id').all(lotId),
    reserved: q(`SELECT COUNT(*) AS n FROM reservations r JOIN spots s ON s.id = r.spot_id WHERE s.lot_id = ? AND r.status = 'CONFIRMED'`).get(lotId).n,
    pending: q(`SELECT COUNT(*) AS n FROM reservations r JOIN spots s ON s.id = r.spot_id WHERE s.lot_id = ? AND r.status = 'PENDING_PAYMENT'`).get(lotId).n,
  }),
  confirmedCount: () => q("SELECT COUNT(*) AS n FROM reservations WHERE status = 'CONFIRMED'").get().n,
  overlapCheck: () => q(`SELECT COUNT(*) AS n FROM reservations a JOIN reservations b ON a.spot_id = b.spot_id AND a.id < b.id
     AND a.status IN ${ACTIVE} AND b.status IN ${ACTIVE} AND a.start_ts < b.end_ts AND a.end_ts > b.start_ts`).get().n,
};
