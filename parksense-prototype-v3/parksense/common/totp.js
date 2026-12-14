'use strict';
// RFC 6238 TOTP (SHA-1, 6 digits, 30 s step) for administrator 2FA (constraint T-3)
const crypto = require('node:crypto');
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(s) {
  let bits = ''; for (const ch of s.replace(/=+$/, '').toUpperCase()) { const v = ALPHA.indexOf(ch); if (v < 0) throw new Error('bad base32'); bits += v.toString(2).padStart(5, '0'); }
  const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
function code(secret, counter) {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}
const step = (t = Date.now()) => Math.floor(t / 1000 / 30);
const generate = (secret, t) => code(secret, step(t));
const verify = (secret, given, t = Date.now()) => [-1, 0, 1].some((w) => code(secret, step(t) + w) === String(given));
module.exports = { generate, verify };
