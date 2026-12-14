'use strict';
// Event Consumer: keeps the local copy of the spot status up to date from sensor events. Ignores duplicates by eventId.
const repo = require('./repository'); const broker = require('../../common/brokerClient');
const start = (app, port) => broker.subscribe(app, { queue: 'reservation', bindings: ['spot.status.changed'], port, handler: async (env) => {
  const p = env.payload; if (p.reason === 'MANUAL_OVERRIDE') return;      // already applied by the service that made the change
  repo.applySensorStatus(env.eventId, p.spotId, p.status);
} });
module.exports = { start };
