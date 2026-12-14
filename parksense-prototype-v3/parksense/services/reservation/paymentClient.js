'use strict';
// Payment Client (port) with a REST adapter to the Payment Service, timeout and circuit breaker (ADR-006).
const { request } = require('../../common/http'); const { ports, t } = require('../../common/config'); const { CircuitBreaker } = require('../../common/resilience');
const breaker = new CircuitBreaker({ threshold: t.breakerThreshold, resetMs: t.breakerResetMs });
// returns {outcome: 'CAPTURED' | 'DECLINED' | 'UNAVAILABLE'}
async function charge({ reservationId, amount, token }) {
  try {
    const r = await breaker.exec(async () => {
      const x = await request(`http://127.0.0.1:${ports.payment}/payments`, { method: 'POST', headers: { 'Idempotency-Key': reservationId },
        body: { reservationId, amount, token }, timeoutMs: t.payTimeoutMs * (t.payRetries + 2) });
      if (x.status >= 500) { const e = new Error('payment service ' + x.status); e.code = 'UNAVAILABLE'; throw e; }
      return x;
    });
    if (r.status === 201 || r.status === 200) return { outcome: 'CAPTURED', paymentId: r.body.paymentId };
    if (r.status === 402) return { outcome: 'DECLINED' };
    return { outcome: 'DECLINED' };
  } catch (e) { return { outcome: 'UNAVAILABLE' }; }
}
module.exports = { charge, state: () => breaker.state };
