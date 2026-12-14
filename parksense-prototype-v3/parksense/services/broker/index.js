'use strict';
// Message broker (stand-in for RabbitMQ + MQTT plugin, ADR-002 / ADR-008).
// Keeps the semantics the architecture relies on: topic bindings, durable queues, consumer acknowledgements,
// retry with backoff (1 s, 5 s, 25 s) and a dead-letter store.
const { App, json, request, fail } = require('../../common/http');
const { ports, dataDir, t } = require('../../common/config');
const db = require('../../common/db'); const log = require('../../common/log')('broker');

const store = db.open(dataDir, 'broker.db');
store.exec(`CREATE TABLE IF NOT EXISTS queues(name TEXT PRIMARY KEY, bindings TEXT, urls TEXT);
 CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT, queue TEXT, body TEXT);
 CREATE TABLE IF NOT EXISTS dead_letters(seq INTEGER, queue TEXT, body TEXT, reason TEXT, ts INTEGER);`);
const insMsg = store.prepare('INSERT INTO messages(queue, body) VALUES(?, ?)');
const delMsg = store.prepare('DELETE FROM messages WHERE seq = ?');
const insDead = store.prepare('INSERT INTO dead_letters(seq, queue, body, reason, ts) VALUES(?,?,?,?,?)');

const patternToRegex = (p) => new RegExp('^' + p.replace(/\./g, '\\.').replace(/\*/g, '[^.]+').replace(/#/g, '.*') + '$');
const queues = new Map();
function addQueue(name, bindings, urls) {
  let q = queues.get(name);
  if (!q) { q = { name, bindings: [], regexes: [], urls: [], rr: 0, pending: [], inflight: false, delivered: 0, dead: 0, received: 0 }; queues.set(name, q); }
  for (const b of bindings) if (!q.bindings.includes(b)) { q.bindings.push(b); q.regexes.push(patternToRegex(b)); }
  for (const u of urls) if (!q.urls.includes(u)) q.urls.push(u);
  return q;
}
for (const r of store.prepare('SELECT * FROM queues').all()) addQueue(r.name, JSON.parse(r.bindings), JSON.parse(r.urls));
for (const r of store.prepare('SELECT * FROM messages ORDER BY seq').all()) { const q = queues.get(r.queue); if (q) q.pending.push({ seq: r.seq, env: JSON.parse(r.body), attempts: 0, nextAt: 0 }); }
let dropped = 0;

function accept(envs) {
  db.tx(store, () => {
    for (const env of envs) {
      let matched = false;
      for (const q of queues.values()) if (q.regexes.some((re) => re.test(env.type))) {
        const info = insMsg.run(q.name, JSON.stringify(env));
        q.pending.push({ seq: Number(info.lastInsertRowid), env, attempts: 0, nextAt: 0 }); q.received++; matched = true;
      }
      if (!matched) dropped++;
    }
  });
}

async function deliver(q) {
  if (q.inflight || !q.urls.length) return;
  const now = Date.now(); const batch = [];
  for (let i = 0; i < q.pending.length && batch.length < t.brokerBatch; i++) if (q.pending[i].nextAt <= now) batch.push(q.pending[i]);
  if (!batch.length) return;
  q.inflight = true;
  let acked = new Set(); let reason = 'not acknowledged';
  try {
    for (let k = 0; k < q.urls.length; k++) {           // competing consumers: try the next instance if one is unreachable
      const url = q.urls[(q.rr + k) % q.urls.length];
      try {
        const r = await request(url, { method: 'POST', body: { messages: batch.map((m) => m.env) }, timeoutMs: 15000 });
        if (r.status === 200) { acked = new Set(r.body.ack); q.rr = (q.rr + k + 1) % q.urls.length; break; }
        reason = 'consumer returned ' + r.status; break;
      } catch (e) { reason = 'consumer unreachable: ' + e.code; }
    }
    const done = []; const dead = [];
    for (const m of batch) {
      if (acked.has(m.env.eventId)) done.push(m);
      else { m.attempts++; if (m.attempts >= t.brokerBackoffMs.length + 1) dead.push(m); else m.nextAt = Date.now() + t.brokerBackoffMs[m.attempts - 1]; }
    }
    if (done.length || dead.length) {
      db.tx(store, () => { for (const m of done) delMsg.run(m.seq); for (const m of dead) { delMsg.run(m.seq); insDead.run(m.seq, q.name, JSON.stringify(m.env), reason, Date.now()); } });
      const gone = new Set([...done, ...dead]); q.pending = q.pending.filter((m) => !gone.has(m));
      q.delivered += done.length; q.dead += dead.length;
      if (dead.length) log('dead-lettered', { queue: q.name, count: dead.length, reason });
    }
  } finally { q.inflight = false; }
}

const app = new App('broker');
app.get('/health', (req, res) => json(res, 200, { ok: true }));
app.post('/queues', (req, res) => {
  const { name, bindings, url } = req.body;
  if (!name || !Array.isArray(bindings) || !url) return fail(res, 400, 'VALIDATION_ERROR', 'name, bindings and url are required');
  const q = addQueue(name, bindings, [url]);
  store.prepare('INSERT INTO queues(name, bindings, urls) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET bindings=excluded.bindings, urls=excluded.urls').run(name, JSON.stringify(q.bindings), JSON.stringify(q.urls));
  json(res, 200, { ok: true });
});
app.post('/publish', (req, res) => { accept(req.body.events || []); json(res, 200, { accepted: (req.body.events || []).length }); });
app.post('/mqtt/publish', (req, res) => {                // stand-in for MQTT topics: sensor/<lot>/<spot>/status|heartbeat
  const { randomUUID } = require('node:crypto');
  const envs = (req.body.messages || []).map((m) => ({ eventId: randomUUID(), type: 'mqtt.' + String(m.topic).replace(/\//g, '.'), version: 1, occurredAt: m.occurredAt || new Date().toISOString(), payload: m.payload }));
  accept(envs); json(res, 200, { accepted: envs.length });
});
app.get('/queues', (req, res) => json(res, 200, [...queues.values()].map((q) => ({ name: q.name, bindings: q.bindings, urls: q.urls, depth: q.pending.length, received: q.received, delivered: q.delivered, deadLetters: q.dead }))));
app.get('/dead-letters', (req, res) => json(res, 200, store.prepare('SELECT seq, queue, body, reason, ts FROM dead_letters ORDER BY seq DESC LIMIT 100').all()));
app.get('/stats', (req, res) => json(res, 200, { dropped }));

app.listen(ports.broker, () => log('listening', { port: ports.broker }));
setInterval(() => { for (const q of queues.values()) deliver(q).catch((e) => log('deliver error', { e: String(e) })); }, 10);
