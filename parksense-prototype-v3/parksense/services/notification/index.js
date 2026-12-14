'use strict';
// Notification Service: consumes events and sends SMS / email through an adapter (stand-in: log file).
// Failures are not acknowledged, so the broker retries with backoff and finally dead-letters (ADR-002).
const fs = require('node:fs'); const path = require('node:path');
const { App, json } = require('../../common/http'); const { ports, dataDir } = require('../../common/config'); const broker = require('../../common/brokerClient');
const log = require('../../common/log')('notification');
fs.mkdirSync(dataDir, { recursive: true });
const LOG = path.join(dataDir, 'notifications.log');
let failing = false; const sent = []; const seen = new Set();

const TEMPLATES = {
  'reservation.confirmed': (p) => ({ to: p.userId, template: 'BOOKING_CONFIRMED', text: `Reservation ${p.reservationId} confirmed` }),
  'reservation.cancelled': (p) => ({ to: p.userId, template: 'BOOKING_CANCELLED', text: `Reservation ${p.reservationId} cancelled` }),
  'reservation.expired': (p) => ({ to: p.userId, template: 'HOLD_EXPIRED', text: `Reservation ${p.reservationId} expired` }),
  'reservation.reminder.due': (p) => ({ to: p.userId, template: 'BOOKING_REMINDER', text: `Reservation ${p.reservationId} ends soon` }),
  'payment.failed': (p) => ({ to: p.reservationId, template: 'PAYMENT_FAILED', text: 'Payment failed' }),
  'sensor.fault.detected': (p) => ({ to: 'administrators', template: 'SENSOR_FAULT_ALERT', text: `Sensor ${p.sensorId} (spot ${p.spotId}) stopped reporting` }),
};
// Adapter: the only code that talks to the SMS / email provider
function sendSms(n) { if (failing) throw new Error('provider down'); fs.appendFileSync(LOG, JSON.stringify(n) + '\n'); }

const app = new App('notification');
app.get('/health', (req, res) => json(res, 200, { ok: true }));
app.get('/internal/notifications', (req, res) => json(res, 200, sent.filter((n) => !req.query.template || n.template === req.query.template)));
app.post('/internal/fault', (req, res) => { failing = !!req.body.fail; json(res, 200, { failing }); });
broker.subscribe(app, { queue: 'notification', port: ports.notification,
  bindings: ['reservation.confirmed', 'reservation.cancelled', 'reservation.expired', 'payment.failed', 'sensor.fault.detected'],
  handler: async (env) => {
    if (seen.has(env.eventId)) return;                        // idempotent consumer
    const tpl = TEMPLATES[env.type]; if (!tpl) return;
    const n = { ...tpl(env.payload), eventType: env.type, eventId: env.eventId, eventOccurredAt: env.occurredAt, sentAt: new Date().toISOString() };
    sendSms(n); sent.push(n); seen.add(env.eventId);
  } });
app.listen(ports.notification, () => log('listening', { port: ports.notification }));
