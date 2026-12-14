'use strict';
// Availability Service: read model of free spots per lot (stand-in for Redis, ADR-004 / ADR-008).
// Answers searches from memory and pushes changes to clients over Server-Sent Events.
const { App, json, fail, request } = require('../../common/http'); const { ports } = require('../../common/config'); const broker = require('../../common/brokerClient');
const log = require('../../common/log')('availability');
const lots = new Map(), spots = new Map(), lotSpots = new Map(), lotFree = new Map(), clients = new Map(); const seen = new Set();
let ready = false; let eventsApplied = 0;
const isFree = (s) => s.status === 'FREE' && !s.reserved;

function upsertLot(l, spotList) {
  lots.set(l.id, { id: l.id, name: l.name, lat: l.lat, lng: l.lng, ratePerHour: l.ratePerHour });
  if (!lotSpots.has(l.id)) { lotSpots.set(l.id, new Set()); lotFree.set(l.id, 0); }
  for (const s of spotList || []) if (!spots.has(s.id)) { spots.set(s.id, { id: s.id, lotId: l.id, label: s.label, status: s.status || 'FREE', reserved: false }); lotSpots.get(l.id).add(s.id); if (isFree(spots.get(s.id))) lotFree.set(l.id, lotFree.get(l.id) + 1); }
}
function change(spotId, mutate, env) {
  const s = spots.get(spotId); if (!s) return;
  const before = isFree(s); mutate(s); const after = isFree(s);
  if (before !== after) lotFree.set(s.lotId, lotFree.get(s.lotId) + (after ? 1 : -1));
  push(s, env);
}
function push(s, env) {
  const set = clients.get(s.lotId); if (!set || !set.size) return;
  const msg = `data: ${JSON.stringify({ lotId: s.lotId, spotId: s.id, status: s.status, reserved: s.reserved, free: isFree(s), lotFree: lotFree.get(s.lotId), occurredAt: env && env.occurredAt, emittedAt: new Date().toISOString() })}\n\n`;
  for (const res of set) res.write(msg);
}
function apply(env) {
  if (seen.has(env.eventId)) return; seen.add(env.eventId); if (seen.size > 300000) seen.clear();
  const p = env.payload; eventsApplied++;
  switch (env.type) {
    case 'lot.upserted': upsertLot(p.lot, p.spots); break;
    case 'spot.status.changed': change(p.spotId, (s) => { s.status = p.status; }, env); break;
    case 'reservation.created': case 'reservation.confirmed': change(p.spotId, (s) => { s.reserved = true; }, env); break;
    case 'reservation.cancelled': case 'reservation.expired': change(p.spotId, (s) => { s.reserved = false; }, env); break;
    default:
  }
}
// Rebuild job: recreate the read model from the Reservation Service (used at start-up and after a loss of the read model)
async function rebuild() {
  for (;;) {
    try {
      const r = await request(`http://127.0.0.1:${ports.reservation}/internal/snapshot`);
      if (r.status === 200) {
        lots.clear(); spots.clear(); lotSpots.clear(); lotFree.clear();
        for (const l of r.body.lots) upsertLot(l, r.body.spots.filter((s) => s.lotId === l.id));
        for (const id of r.body.reservedSpotIds) { const s = spots.get(id); if (s) { s.reserved = true; lotFree.set(s.lotId, Math.max(0, lotFree.get(s.lotId) - (s.status === 'FREE' ? 1 : 0))); } }
        return;
      }
    } catch { /* reservation service not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
}
const hav = (a, b, c, d) => { const R = 6371, r = (x) => (x * Math.PI) / 180; const dl = r(c - a), dg = r(d - b); const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };

const app = new App('availability');
app.get('/health', (req, res) => json(res, ready ? 200 : 503, { ready }));
app.get('/lots', (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng), radius = Number(req.query.radiusKm || 2);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !(radius > 0)) return fail(res, 400, 'VALIDATION_ERROR', 'lat, lng and radiusKm are required');
  const out = [...lots.values()].map((l) => ({ ...l, distanceKm: Math.round(hav(lat, lng, l.lat, l.lng) * 100) / 100, free: lotFree.get(l.id), total: lotSpots.get(l.id).size }))
    .filter((l) => l.distanceKm <= radius).sort((a, b) => a.distanceKm - b.distanceKm);
  json(res, 200, out);
});
app.get('/lots/:id/spots', (req, res) => {
  if (!lots.has(req.params.id)) return fail(res, 404, 'NOT_FOUND', 'Unknown lot');
  json(res, 200, [...lotSpots.get(req.params.id)].map((id) => { const s = spots.get(id); return { id: s.id, label: s.label, status: s.status, reserved: s.reserved, free: isFree(s) }; }));
});
app.get('/lots/:id/events', (req, res) => {          // live push to clients (constraint T-5)
  if (!lots.has(req.params.id)) return fail(res, 404, 'NOT_FOUND', 'Unknown lot');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(`event: snapshot\ndata: ${JSON.stringify({ lotId: req.params.id, lotFree: lotFree.get(req.params.id) })}\n\n`);
  if (!clients.has(req.params.id)) clients.set(req.params.id, new Set()); clients.get(req.params.id).add(res);
  const hb = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  req.on('close', () => { clearInterval(hb); clients.get(req.params.id).delete(res); });
});
app.post('/internal/rebuild', async (req, res) => { await rebuild(); json(res, 200, { lots: lots.size, spots: spots.size }); });
app.get('/internal/stats', (req, res) => json(res, 200, { eventsApplied, lots: lots.size, spots: spots.size, sseClients: [...clients.values()].reduce((n, s) => n + s.size, 0) }));
app.listen(ports.availability, async () => {
  await broker.subscribe(app, { queue: 'availability', port: ports.availability, bindings: ['lot.upserted', 'spot.status.changed', 'reservation.*'],
    batchHandler: async (envs) => { for (const e of envs) apply(e); } });
  await rebuild(); ready = true; log('ready', { lots: lots.size, spots: spots.size });
});
