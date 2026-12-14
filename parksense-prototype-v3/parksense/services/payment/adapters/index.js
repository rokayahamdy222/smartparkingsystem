'use strict';
// Adapter registry: the ONLY place that knows the concrete adapters (checked by tools/check-architecture.js).
const adapters = {
  mock: require('./mockGatewayAdapter'),
};
module.exports = (name) => { const a = adapters[name || 'mock']; if (!a) throw new Error('Unknown PAYMENT_ADAPTER ' + name); return a; };
