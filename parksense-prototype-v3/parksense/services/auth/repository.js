'use strict';
// Persistence layer of the Auth Service (schema "auth").
const db = require('../../common/db'); const { dataDir } = require('../../common/config');
const store = db.open(dataDir, 'auth.db');
store.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, phone TEXT, password_hash TEXT NOT NULL,
  role TEXT NOT NULL, totp_secret TEXT, consent_at INTEGER, created_at INTEGER);
 CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, actor TEXT, action TEXT, resource TEXT, detail TEXT);`);
module.exports = {
  insertUser: (u) => store.prepare('INSERT INTO users(id,email,phone,password_hash,role,totp_secret,consent_at,created_at) VALUES(?,?,?,?,?,?,?,?)').run(u.id, u.email, u.phone || null, u.passwordHash, u.role, u.totpSecret || null, u.consentAt, Date.now()),
  findByEmail: (email) => store.prepare('SELECT * FROM users WHERE email = ?').get(email),
  insertAudit: (a) => store.prepare('INSERT INTO audit_log(ts,actor,action,resource,detail) VALUES(?,?,?,?,?)').run(Date.now(), a.actor || null, a.action, a.resource || null, a.detail || null),
  listAudit: (limit) => store.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit),
};
