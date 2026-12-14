'use strict';
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { start } = require('../tools/stack'); const { seed } = require('../tools/seed'); const api = require('../tests/helpers/api');
const pct = (arr, p) => { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)]; };
const machine = () => ({ node: process.version, cpus: os.cpus().length, cpuModel: os.cpus()[0].model, memoryMB: Math.round(os.totalmem() / 1048576), platform: os.platform() + ' ' + os.release(),
  note: 'All services, the load generator and the database run on this one machine, so results are pessimistic compared with separate hosts.' });
function save(name, obj) { fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'results', name + '.json'), JSON.stringify({ generatedAt: new Date().toISOString(), machine: machine(), ...obj }, null, 2)); console.log(JSON.stringify(obj, null, 2)); }
async function boot(base, env = {}) {
  const S = await start({ portBase: base, dataDir: `/tmp/ps-ev-${base}`, clean: true, env });
  const admin = await seed(S.gateway, []); return { S, G: S.gateway, admin };
}
async function makeDrivers(G, n, prefix = 'ev') {
  const out = [];
  for (let i = 0; i < n; i++) { const email = `${prefix}${i}@load.test`; await api.call(G, 'POST', '/auth/register', { body: { email, password: 'Passw0rd!', consent: true } }); out.push(await api.login(G, email, 'Passw0rd!')); }
  return out;
}
const createLot = (G, admin, id, spots, lat = 30.0444, lng = 31.2357) => api.call(G, 'POST', '/admin/lots', { token: admin, body: { id, name: id, lat, lng, ratePerHour: 10, spotCount: spots } });
module.exports = { pct, save, boot, makeDrivers, createLot, api, machine };
// Server-Sent Events client through the gateway
const http = require('node:http');
function sse(G, lotId, token, onEvent) {
  const u = new URL(`${G}/lots/${lotId}/events?token=${token}`);
  const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET' }, (res) => {
    let buf = ''; res.setEncoding('utf8');
    res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2); const line = block.split('\n').find((l) => l.startsWith('data: ')); if (line) { try { onEvent(JSON.parse(line.slice(6)), Date.now()); } catch { /* ignore */ } } } });
  });
  req.on('error', () => {}); req.end(); return { close: () => req.destroy() };
}
module.exports.sse = sse;
