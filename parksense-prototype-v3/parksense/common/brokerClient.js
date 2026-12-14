'use strict';
// Client for the message broker: publish events and subscribe a queue (ADR-002).
const { randomUUID } = require('node:crypto');
const { request, json } = require('./http');
const { ports } = require('./config');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BROKER = () => `http://127.0.0.1:${ports.broker}`;

const envelope = (e) => ({ eventId: e.eventId || randomUUID(), type: e.type, version: 1, occurredAt: e.occurredAt || new Date().toISOString(), payload: e.payload });
async function publishBatch(events) {
  const envs = events.map(envelope);
  const r = await request(BROKER() + '/publish', { method: 'POST', body: { events: envs }, timeoutMs: 10000 });
  if (r.status !== 200) throw new Error('broker publish failed ' + r.status);
  return envs;
}
const publish = (type, payload, extra = {}) => publishBatch([{ type, payload, ...extra }]);
// Sensor messages arrive here, standing in for MQTT over TLS (ADR-002)
async function publishMqtt(messages) {
  const r = await request(BROKER() + '/mqtt/publish', { method: 'POST', body: { messages }, timeoutMs: 10000 });
  if (r.status !== 200) throw new Error('mqtt publish failed ' + r.status);
}
// Register the queue with the broker and expose the delivery endpoint. handler(envelope) must throw to reject (broker retries).
async function subscribe(app, { queue, bindings, port, handler, batchHandler }) {
  app.post('/events', async (req, res) => {
    const msgs = req.body.messages; let ack = [];
    if (batchHandler) { try { await batchHandler(msgs); ack = msgs.map((m) => m.eventId); } catch (e) { ack = []; } }   // all or nothing: the broker retries the batch
    else for (const env of msgs) { try { await handler(env); ack.push(env.eventId); } catch (e) { /* not acked: broker retries, then dead-letters */ } }
    json(res, 200, { ack });
  });
  for (;;) {
    try { const r = await request(BROKER() + '/queues', { method: 'POST', body: { name: queue, bindings, url: `http://127.0.0.1:${port}/events` } }); if (r.status === 200) return; } catch { /* broker not up yet */ }
    await sleep(300);
  }
}
module.exports = { publish, publishBatch, publishMqtt, subscribe };
