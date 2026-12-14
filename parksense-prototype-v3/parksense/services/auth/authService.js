'use strict';
// Business layer of the Auth Service: registration, login, roles, TOTP 2FA for admins (T-3).
const crypto = require('node:crypto');
const repo = require('./repository'); const jwt = require('../../common/jwt'); const totp = require('../../common/totp');
const { HttpError } = require('../../common/http'); const { secret, t } = require('../../common/config');

const hash = (pw) => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); };
const check = (pw, stored) => { const [salt, h] = stored.split(':'); const x = crypto.scryptSync(pw, salt, 32); return crypto.timingSafeEqual(x, Buffer.from(h, 'hex')); };
const token = (u) => jwt.sign({ sub: u.id, role: u.role, email: u.email }, secret, t.jwtTtlSec);

function register({ email, password, phone, consent }) {
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'VALIDATION_ERROR', 'A valid email is required');
  if (!password || password.length < 8) throw new HttpError(400, 'VALIDATION_ERROR', 'Password must have at least 8 characters');
  if (consent !== true) throw new HttpError(400, 'CONSENT_REQUIRED', 'The privacy notice must be accepted before registration (T-8)');
  if (repo.findByEmail(email)) throw new HttpError(409, 'EMAIL_TAKEN', 'This email is already registered');
  const id = crypto.randomUUID();
  repo.insertUser({ id, email, phone, passwordHash: hash(password), role: 'driver', consentAt: Date.now() });
  return { id };
}
function login({ email, password }) {
  const u = email && repo.findByEmail(email);
  if (!u || !check(String(password), u.password_hash)) throw new HttpError(401, 'UNAUTHENTICATED', 'Wrong email or password');
  if (u.role !== 'driver') throw new HttpError(401, 'ADMIN_REQUIRES_2FA', 'Use the admin login with a TOTP code');
  return { token: token(u), role: u.role };
}
function adminLogin({ email, password, totp: code }) {
  const u = email && repo.findByEmail(email);
  if (!u || u.role === 'driver' || !check(String(password), u.password_hash)) throw new HttpError(401, 'UNAUTHENTICATED', 'Wrong email or password');
  if (!totp.verify(u.totp_secret, code)) throw new HttpError(401, 'UNAUTHENTICATED', 'Invalid or expired 2FA code. Codes change every 30 seconds: run npm run totp for a fresh one');
  return { token: token(u), role: u.role };
}
// Demo accounts (README). The TOTP secrets are demo values, never use them outside the prototype.
function seed() {
  const demo = [['admin@parksense.test', 'Admin#123', 'admin', 'JBSWY3DPEHPK3PXP'], ['operator@parksense.test', 'Operator#123', 'operator', 'GEZDGNBVGY3TQOJQ'],
    ['driver@parksense.test', 'Driver#123', 'driver'], ['driver2@parksense.test', 'Driver#123', 'driver']];
  for (const [email, pw, role, secretKey] of demo) if (!repo.findByEmail(email)) repo.insertUser({ id: crypto.randomUUID(), email, passwordHash: hash(pw), role, totpSecret: secretKey, consentAt: Date.now() });
}
module.exports = { register, login, adminLogin, seed, audit: repo.insertAudit, listAudit: repo.listAudit };
