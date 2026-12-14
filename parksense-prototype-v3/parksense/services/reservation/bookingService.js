'use strict';
// Booking Service: use cases create, pay, cancel, extend, expire. Coordinates allocation, pricing, payment and events.
const crypto = require('node:crypto');
const repo = require('./repository'); const allocation = require('./allocationPolicy'); const pricing = require('./pricingPolicy'); const payments = require('./paymentClient');
const audit = require('./auditClient'); const { HttpError } = require('../../common/http'); const { t } = require('../../common/config');

const evt = (type, r, lotId) => ({ type, payload: { reservationId: r.id, userId: r.user_id || r.userId, spotId: r.spot_id || r.spotId, lotId, startTime: new Date(r.start_ts || r.startTs).toISOString(), endTime: new Date(r.end_ts || r.endTs).toISOString() } });
const view = (r) => ({ reservationId: r.id, spotId: r.spot_id, status: r.status, price: r.price, startTime: new Date(r.start_ts).toISOString(), endTime: new Date(r.end_ts).toISOString(), holdExpiresAt: r.status === 'PENDING_PAYMENT' ? new Date(r.hold_expires_at).toISOString() : undefined });

function parseWindow(body) {
  const startTs = Date.parse(body.startTime), endTs = Date.parse(body.endTime);
  if (!body.spotId || !body.paymentToken || Number.isNaN(startTs) || Number.isNaN(endTs)) throw new HttpError(400, 'VALIDATION_ERROR', 'spotId, startTime, endTime and paymentToken are required');
  if (endTs <= startTs || endTs - startTs > 24 * 3600 * 1000 || endTs < Date.now()) throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid time window (max 24 h, must end in the future)');
  return { startTs, endTs };
}
function owned(user, id) {
  const r = repo.getReservation(id);
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'Unknown reservation');
  if (r.user_id !== user.id) { audit.report(user.id, 'REJECTED_403', '/reservations/' + id, 'resource owned by another user'); throw new HttpError(403, 'FORBIDDEN', 'This reservation belongs to another user'); }   // resource-level authorization (ADR-005)
  return r;
}

// Run the payment step for a reservation that is held in PENDING_PAYMENT
async function settle(r, spot, token) {
  const p = await payments.charge({ reservationId: r.id, amount: r.price, token });
  if (p.outcome === 'CAPTURED') {
    repo.transition(r.id, ['PENDING_PAYMENT'], 'CONFIRMED', [evt('reservation.confirmed', r, spot.lot_id)]);
    return { status: 201, body: view(repo.getReservation(r.id)) };
  }
  if (p.outcome === 'DECLINED') {
    repo.transition(r.id, ['PENDING_PAYMENT'], 'CANCELLED', [evt('reservation.cancelled', r, spot.lot_id)]);   // release the hold
    throw new HttpError(402, 'PAYMENT_DECLINED', 'The card was declined. The spot has been released.');
  }
  // Payment provider down: the spot stays held, the driver can retry until the hold expires (T-7)
  throw new HttpError(503, 'PAYMENT_TEMPORARILY_UNAVAILABLE', 'Payment is temporarily unavailable. The spot is held, retry shortly.', { reservationId: r.id, holdExpiresAt: new Date(r.hold_expires_at).toISOString() });
}

async function create(user, body, idemKey) {
  if (!idemKey) throw new HttpError(400, 'VALIDATION_ERROR', 'Idempotency-Key header is required');
  const prior = repo.byKey(user.id, idemKey);
  if (prior) return { status: 200, body: { ...view(prior), replayed: true } };
  const { startTs, endTs } = parseWindow(body);
  const spot = repo.getSpot(body.spotId); allocation.assertBookable(spot);
  const price = pricing.compute(repo.latestRate(spot.lot_id), startTs, endTs);
  const r = { id: crypto.randomUUID(), userId: user.id, spotId: spot.id, startTs, endTs, status: 'PENDING_PAYMENT', price, holdExpiresAt: allocation.holdExpiry(Date.now(), t.holdMs), idemKey };
  try { repo.insertReservation(r, [evt('reservation.created', r, spot.lot_id)]); }
  catch (e) {
    if (repo.isOverlap(e)) throw new HttpError(409, 'SPOT_UNAVAILABLE', 'This spot was just taken.', { alternatives: repo.alternatives(spot.lot_id, startTs, endTs, spot.id) });
    throw e;
  }
  return settle(repo.getReservation(r.id), spot, body.paymentToken);
}
async function retryPayment(user, id, token) {
  const r = owned(user, id);
  if (r.status !== 'PENDING_PAYMENT' || r.hold_expires_at < Date.now()) throw new HttpError(409, 'NOT_PAYABLE', 'The hold has expired or the reservation is not waiting for payment');
  if (!token) throw new HttpError(400, 'VALIDATION_ERROR', 'paymentToken is required');
  return settle(r, repo.getSpot(r.spot_id), token);
}
function cancel(user, id) {
  const r = owned(user, id); const spot = repo.getSpot(r.spot_id);
  if (!repo.transition(id, ['PENDING_PAYMENT', 'CONFIRMED'], 'CANCELLED', [evt('reservation.cancelled', r, spot.lot_id)])) throw new HttpError(409, 'NOT_CANCELLABLE', 'Reservation is not active');
}
function extend(user, id, endTime) {
  const r = owned(user, id); const endTs = Date.parse(endTime);
  if (Number.isNaN(endTs) || endTs <= r.end_ts || endTs - r.start_ts > 24 * 3600 * 1000) throw new HttpError(400, 'VALIDATION_ERROR', 'endTime must be later than the current end (max 24 h)');
  if (r.status !== 'CONFIRMED') throw new HttpError(409, 'NOT_EXTENDABLE', 'Only confirmed reservations can be extended');
  const spot = repo.getSpot(r.spot_id);
  try { repo.extend(id, endTs, []); } catch (e) { if (repo.isOverlap(e)) throw new HttpError(409, 'SPOT_UNAVAILABLE', 'The spot is booked right after your reservation', { alternatives: repo.alternatives(spot.lot_id, r.end_ts, endTs, spot.id) }); throw e; }
  return view(repo.getReservation(id));
}
const get = (user, id) => view(owned(user, id));
const list = (user) => repo.listByUser(user.id).map(view);
const expireHolds = () => repo.expireHolds(Date.now(), (r) => evt('reservation.expired', r, r.lot_id));

function sendReminders() {
  const now = Date.now();
  const list = repo.listAll ? repo.listAll() : [];
  const events = [];
  for (const r of list) {
    if (r.status === 'CONFIRMED' && r.end_ts - now > 0 && r.end_ts - now <= 15 * 60 * 1000) {
      events.push({ type: 'reservation.reminder.due', payload: { reservationId: r.id, userId: r.user_id, spotId: r.spot_id, endTime: new Date(r.end_ts).toISOString() } });
    }
  }
  return events;
}

module.exports = { create, retryPayment, cancel, extend, get, list, expireHolds, sendReminders };
