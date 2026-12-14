'use strict';
// Creates the demo lots through the public API (admin login with TOTP). Safe to run more than once.
const totp = require('../common/totp');
const DEMO = [
  { id: 'CAIRO-DT', name: 'Downtown Garage', lat: 30.0444, lng: 31.2357, ratePerHour: 20, spotCount: 20 },
  { id: 'NASR-CITY', name: 'Nasr City Lot', lat: 30.0561, lng: 31.3300, ratePerHour: 15, spotCount: 15 },
  { id: 'MAADI', name: 'Maadi Parking', lat: 29.9602, lng: 31.2569, ratePerHour: 12, spotCount: 12 },
];
async function post(base, p, body, token) { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; }
async function loginAdmin(base) {
  const r = await post(base, '/auth/admin/login', { email: 'admin@parksense.test', password: 'Admin#123', totp: totp.generate('JBSWY3DPEHPK3PXP') });
  if (r.status !== 200) throw new Error('admin login failed ' + JSON.stringify(r)); return r.body.token;
}
async function seed(base, lots = DEMO) {
  const token = await loginAdmin(base);
  const existing = await (await fetch(base + '/admin/lots', { headers: { Authorization: 'Bearer ' + token } })).json();
  for (const l of lots) if (!existing.some((e) => e.id === l.id)) await post(base, '/admin/lots', l, token);
  return token;
}
module.exports = { seed, loginAdmin, post, DEMO };
if (require.main === module) { const { ports } = require('../common/config'); seed(`http://127.0.0.1:${ports.gateway}`).then(() => console.log('seeded')).catch((e) => { console.error(e); process.exit(1); }); }
