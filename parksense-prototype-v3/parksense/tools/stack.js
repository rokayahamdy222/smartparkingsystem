'use strict';
// Starts / stops the whole ParkSense stack as separate OS processes (used by start.js, tests and evidence scripts).
const { spawn } = require('node:child_process'); const path = require('node:path'); const fs = require('node:fs'); const os = require('node:os');
const root = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SERVICES = [
  ['mockgw', 'services/mock-payment-gateway/index.js', 'mockgw', null], ['broker', 'services/broker/index.js', 'broker', '/health'],
  ['auth', 'services/auth/index.js', 'auth', '/health'], ['reservation', 'services/reservation/index.js', 'reservation', '/health'],
  ['reservation2', 'services/reservation/index.js', 'reservation2', '/health', { PORT: 'reservation2' }], ['payment', 'services/payment/index.js', 'payment', '/health'],
  ['notification', 'services/notification/index.js', 'notification', '/health'], ['ingestion', 'services/ingestion/index.js', 'ingestion', '/health'],
  ['availability', 'services/availability/index.js', 'availability', '/health'], ['gateway', 'services/gateway/index.js', 'gateway', '/health'],
];
async function waitUp(url, ms = 30000) { const end = Date.now() + ms; while (Date.now() < end) { try { const r = await fetch(url); if (r.status === 200) return; } catch { /* retry */ } await sleep(150); } throw new Error('not ready: ' + url); }

async function start({ portBase = 3000, dataDir, env = {}, quiet = true, clean = false } = {}) {
  dataDir = dataDir || path.join(root, 'data');
  if (clean) fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const baseEnv = { ...process.env, NODE_NO_WARNINGS: '1', PORT_BASE: String(portBase), DATA_DIR: dataDir, LOG: quiet ? 'quiet' : '', ...env };
  const ports = { broker: portBase, auth: portBase + 1, reservation: portBase + 2, reservation2: portBase + 12, availability: portBase + 3, ingestion: portBase + 4, payment: portBase + 5, notification: portBase + 6, gateway: portBase + 80, mockgw: portBase + 99 };
  const procs = {};
  const launch = (name) => {
    const def = SERVICES.find((s) => s[0] === name); const extra = {};
    if (def[4]) for (const [k, v] of Object.entries(def[4])) extra[k] = String(ports[v]);
    const p = spawn(process.execPath, [path.join(root, def[1])], { env: { ...baseEnv, ...extra }, stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit', cwd: root });
    procs[name] = p; return p;
  };
  for (const s of SERVICES) launch(s[0]);
  for (const s of SERVICES) if (s[3]) await waitUp(`http://127.0.0.1:${ports[s[2]]}${s[3]}`);
  const api = {
    ports, dataDir, procs, gateway: `http://127.0.0.1:${ports.gateway}`, env: baseEnv,
    kill: (name, sig = 'SIGKILL') => new Promise((r) => { const p = procs[name]; if (!p || p.exitCode !== null || p.signalCode !== null) return r(); p.once('exit', r); p.kill(sig); }),
    restart: async (name) => { await api.kill(name); launch(name); const def = SERVICES.find((s) => s[0] === name); if (def[3]) await waitUp(`http://127.0.0.1:${ports[def[2]]}${def[3]}`); },
    stop: async () => { await Promise.all(Object.keys(procs).map((n) => api.kill(n, 'SIGTERM'))); await sleep(200); },
  };
  return api;
}
module.exports = { start, waitUp, sleep };
