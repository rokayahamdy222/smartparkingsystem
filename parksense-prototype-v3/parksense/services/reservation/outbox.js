'use strict';
// Event Publisher (Outbox): events are written to the outbox table in the same transaction as the booking;
// this relay publishes them to the broker, so no event is lost if the broker is down at booking time (QAS-3).
const crypto = require('node:crypto'); const repo = require('./repository'); const broker = require('../../common/brokerClient');
const replica = crypto.randomUUID();
let busy = false;
async function relay() {
  if (busy) return; busy = true;
  try {
    const rows = repo.claimOutbox(replica, 200); if (!rows.length) return;
    await broker.publishBatch(rows.map((r) => ({ eventId: r.event_id, type: r.type, payload: JSON.parse(r.payload), occurredAt: new Date(r.created_at).toISOString() })));
    repo.markPublished(rows.map((r) => r.seq));
  } catch (e) { /* broker down: rows stay unpublished and are claimed again after 5 s */ } finally { busy = false; }
}
const start = (ms = 100) => setInterval(relay, ms).unref();
module.exports = { start, relay };
