'use strict';
// SQLite access (node:sqlite). Stand-in for PostgreSQL in the prototype, see ADR-008.
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs'); const path = require('node:path');
function open(dataDir, name) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, name));
  db.exec('PRAGMA busy_timeout=10000;'); db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  return db;
}
// One short write transaction. BEGIN IMMEDIATE takes the write lock up front, so concurrent writers
// (including other replicas using the same file) are serialized by the database.
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
}
module.exports = { open, tx };
