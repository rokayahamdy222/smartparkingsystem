'use strict';
// Lot and Spot Config: admin operations. New lots are data, not code (T-9, B-3).
const repo = require('./repository'); const { HttpError } = require('../../common/http');
function createLot(b) {
  if (!b.id || !b.name || typeof b.lat !== 'number' || typeof b.lng !== 'number' || !(b.ratePerHour > 0)) throw new HttpError(400, 'VALIDATION_ERROR', 'id, name, lat, lng and ratePerHour are required');
  const n = Number(b.spotCount || 0); if (!(n > 0 && n <= 5000)) throw new HttpError(400, 'VALIDATION_ERROR', 'spotCount must be between 1 and 5000');
  if (repo.getLot(b.id)) throw new HttpError(409, 'LOT_EXISTS', 'A lot with this id exists');
  const spots = Array.from({ length: n }, (_, i) => ({ id: `${b.id}-S${String(i + 1).padStart(3, '0')}`, label: `S${i + 1}` }));
  const lot = { id: b.id, name: b.name, lat: b.lat, lng: b.lng };
  repo.insertLot({ lot, spots, rate: b.ratePerHour }, [{ type: 'lot.upserted', payload: { lot: { ...lot, ratePerHour: b.ratePerHour }, spots } }]);
  return { id: b.id, spots: spots.length };
}
function setPricing(lotId, rate) {
  if (!repo.getLot(lotId)) throw new HttpError(404, 'NOT_FOUND', 'Unknown lot');
  if (!(rate > 0)) throw new HttpError(400, 'VALIDATION_ERROR', 'ratePerHour must be positive');
  const lot = repo.getLot(lotId);
  repo.setRate(lotId, rate, [{ type: 'lot.upserted', payload: { lot: { id: lot.id, name: lot.name, lat: lot.lat, lng: lot.lng, ratePerHour: rate }, spots: [] } }]);
}
function override(spotId, status, user) {
  const spot = repo.getSpot(spotId);
  if (!spot) throw new HttpError(404, 'NOT_FOUND', 'Unknown spot');
  if (!['OUT_OF_SERVICE', 'FREE'].includes(status)) throw new HttpError(400, 'VALIDATION_ERROR', 'status must be OUT_OF_SERVICE or FREE');
  repo.setSpotStatus(spotId, status, [{ type: 'spot.status.changed', payload: { lotId: spot.lot_id, spotId, status, reason: 'MANUAL_OVERRIDE', by: user.id } }]);
}
function dashboard(lotId) {
  if (!repo.getLot(lotId)) throw new HttpError(404, 'NOT_FOUND', 'Unknown lot');
  const d = repo.dashboard(lotId); const count = (s) => d.spots.filter((x) => x.status === s).length;
  return { lotId, total: d.spots.length, free: count('FREE'), occupied: count('OCCUPIED'), unknown: count('UNKNOWN'), outOfService: count('OUT_OF_SERVICE'),
    confirmedReservations: d.reserved, pendingPayments: d.pending, alerts: d.spots.filter((s) => s.status === 'UNKNOWN').map((s) => ({ spotId: s.id, alert: 'SENSOR_FAULT' })), spots: d.spots };
}
module.exports = { createLot, setPricing, override, dashboard, listLots: () => repo.listLots(), snapshot: () => repo.snapshot() };
