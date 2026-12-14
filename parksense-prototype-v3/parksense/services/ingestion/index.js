'use strict';
// Sensor Ingestion Service: consumes sensor messages, tracks heartbeats (last_seen), detects failed sensors
// and publishes status and fault events (ADR-007). last_seen lives in memory here (Redis stand-in).
const { App, json } = require('../../common/http'); const { ports, t } = require('../../common/config'); const broker = require('../../common/brokerClient');
const log = require('../../common/log')('ingestion');
const sensors = new Map(); const stats = { received: 0, published: 0, faults: 0, recoveries: 0 };

function sensorOf(lotId, spotId, sensorId) {
  const key = lotId + '|' + spotId; let s = sensors.get(key);
  if (!s) { s = { key, sensorId: sensorId || 'SN-' + spotId, lotId, spotId, lastSeen: Date.now(), status: null, faulted: false, malfunction: false }; sensors.set(key, s); }
  return s;
}
const statusEvent = (s, status, reason, ts) => ({ type: 'spot.status.changed', occurredAt: new Date(ts || Date.now()).toISOString(), payload: { lotId: s.lotId, spotId: s.spotId, status, reason } });
const faultEvents = (s, state) => [
  { type: 'sensor.fault.detected', payload: { sensorId: s.sensorId, lotId: s.lotId, spotId: s.spotId, lastSeen: new Date(s.lastSeen).toISOString(), state } },
  statusEvent(s, 'UNKNOWN', state === 'MALFUNCTIONING' ? 'MALFUNCTION' : 'NO_HEARTBEAT')];

async function onBatch(envs) {
  const out = [];
  for (const env of envs) {
    stats.received++;
    const [, , lotId, spotId, kind] = env.type.split('.'); const p = env.payload || {};
    if (!lotId || !spotId || !['status', 'heartbeat'].includes(kind)) continue;          // validate
    const s = sensorOf(lotId, spotId, p.sensorId); s.lastSeen = Date.now();
    if (kind === 'status') {
      if (p.state === 'MALFUNCTIONING') { if (!s.faulted) { out.push(...faultEvents(s, 'MALFUNCTIONING')); s.faulted = true; s.malfunction = true; stats.faults++; } continue; }
      if (!['FREE', 'OCCUPIED'].includes(p.state)) continue;
      const wasFaulted = s.faulted; s.faulted = false; s.malfunction = false;
      if (s.status !== p.state || wasFaulted) { s.status = p.state; out.push(statusEvent(s, p.state, wasFaulted ? 'RECOVERED' : 'SENSOR', p.ts)); if (wasFaulted) stats.recoveries++; }
    } else if (s.faulted && !s.malfunction) {                                             // valid heartbeat: back to normal (ADR-007)
      s.faulted = false; stats.recoveries++; out.push(statusEvent(s, s.status || 'FREE', 'RECOVERED', p.ts));
    }
  }
  if (out.length) { await broker.publishBatch(out); stats.published += out.length; }
}
async function scan() {                                                                    // heartbeat monitor
  const now = Date.now(); const out = []; const flagged = [];
  for (const s of sensors.values()) if (!s.faulted && now - s.lastSeen > t.faultAfterMs) { out.push(...faultEvents(s, 'DISCONNECTED')); flagged.push(s); }
  if (!out.length) return;
  try { await broker.publishBatch(out); for (const s of flagged) { s.faulted = true; stats.faults++; } stats.published += out.length; log('sensors flagged', { count: flagged.length }); }
  catch { /* publish failed: the sensors are checked again at the next scan */ }
}
const app = new App('ingestion');
app.get('/health', (req, res) => json(res, 200, { ok: true }));
app.get('/internal/stats', (req, res) => json(res, 200, { ...stats, sensors: sensors.size, faulted: [...sensors.values()].filter((s) => s.faulted).length }));
app.listen(ports.ingestion, async () => { await broker.subscribe(app, { queue: 'ingestion', port: ports.ingestion, bindings: ['mqtt.sensor.#'], batchHandler: onBatch }); log('ready'); });
setInterval(() => scan().catch(() => {}), t.scanMs).unref();
