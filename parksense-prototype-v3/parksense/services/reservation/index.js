'use strict';
// Reservation Service - controller layer (REST). Trusts the identity headers set by the API Gateway.
const { App, json, HttpError } = require('../../common/http'); const { ports, t } = require('../../common/config');
const booking = require('./bookingService'); const config = require('./configService'); const consumer = require('./eventConsumer'); const outbox = require('./outbox');
const log = require('../../common/log')('reservation');
const port = Number(process.env.PORT || ports.reservation);
const user = (req) => { const id = req.headers['x-user-id']; if (!id) throw new HttpError(401, 'UNAUTHENTICATED', 'Missing identity'); return { id, role: req.headers['x-user-role'] }; };
const staff = (req) => { const u = user(req); if (!['admin', 'operator'].includes(u.role)) throw new HttpError(403, 'FORBIDDEN', 'Operator or administrator role required'); return u; };
const admin = (req) => { const u = user(req); if (u.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Administrator role required'); return u; };

const app = new App('reservation');
app.get('/health', (req, res) => json(res, 200, { ok: true, port }));
app.post('/reservations', async (req, res) => { const r = await booking.create(user(req), req.body, req.headers['idempotency-key']); json(res, r.status, r.body); });
app.get('/reservations', (req, res) => json(res, 200, booking.list(user(req))));
app.get('/reservations/:id', (req, res) => json(res, 200, booking.get(user(req), req.params.id)));
app.patch('/reservations/:id', (req, res) => json(res, 200, booking.extend(user(req), req.params.id, req.body.endTime)));
app.delete('/reservations/:id', (req, res) => { booking.cancel(user(req), req.params.id); json(res, 204); });
app.post('/reservations/:id/payment', async (req, res) => { const r = await booking.retryPayment(user(req), req.params.id, req.body.paymentToken); json(res, r.status, r.body); });
app.get('/admin/lots', (req, res) => { admin(req); json(res, 200, config.listLots()); });
app.post('/admin/lots', (req, res) => { admin(req); json(res, 201, config.createLot(req.body)); });
app.put('/admin/lots/:id/pricing', (req, res) => { const u = admin(req); config.setPricing(req.params.id, req.body.ratePerHour); json(res, 200, { ok: true, by: u.id }); });
app.get('/admin/lots/:id/dashboard', (req, res) => { staff(req); json(res, 200, config.dashboard(req.params.id)); });
app.post('/admin/spots/:id/override', (req, res) => { const u = staff(req); config.override(req.params.id, req.body.status, u); json(res, 200, { ok: true }); });
app.post('/gate/validate', (req, res) => {
  staff(req);
  const { reservationId } = req.body || {};
  const list = booking.list({ id: req.headers['x-user-id'] });
  const r = reservationId ? list.find((x) => x.reservationId === reservationId) : list.find((x) => x.status === 'CONFIRMED');
  const allowed = Boolean(r && r.status === 'CONFIRMED' && Date.parse(r.endTime) > Date.now());
  json(res, 200, { allowed, decision: allowed ? 'ALLOW' : 'DENY', reservationId: r ? r.reservationId : reservationId || null });
});
app.get('/internal/snapshot', (req, res) => json(res, 200, config.snapshot()));
app.listen(port, () => log('listening', { port }));
consumer.start(app, port); outbox.start();
setInterval(() => { try { booking.expireHolds(); } catch (e) { log('expiry error', { e: String(e) }); } }, t.expiryScanMs).unref();
