'use strict';
// Business layer of the Payment Service: idempotent charges through the payment port with
// timeout, retry with backoff and a circuit breaker (ADR-006).
const repo = require('./repository'); const getAdapter = require('./adapters'); const broker = require('../../common/brokerClient');
const { CircuitBreaker, retry } = require('../../common/resilience'); const { HttpError } = require('../../common/http'); const { t } = require('../../common/config');
const adapter = getAdapter(process.env.PAYMENT_ADAPTER);
const breaker = new CircuitBreaker({ threshold: t.breakerThreshold, resetMs: t.breakerResetMs });

async function charge({ idemKey, reservationId, amount, token }) {
  if (!idemKey) throw new HttpError(400, 'VALIDATION_ERROR', 'Idempotency-Key header is required');
  if (!(amount > 0) || !token) throw new HttpError(400, 'VALIDATION_ERROR', 'amount and token are required');
  const existing = repo.byKey(idemKey);
  if (existing) return { paymentId: existing.id, status: existing.status, replay: true };
  let result;
  try {
    result = await breaker.exec(() => retry(() => adapter.charge({ token, amount, reference: reservationId }),
      { retries: t.payRetries, backoffMs: t.payBackoffMs, shouldRetry: (e) => e.code === 'PROVIDER_UNAVAILABLE' }));
  } catch (e) {
    throw new HttpError(503, 'PAYMENT_TEMPORARILY_UNAVAILABLE', e.code === 'BREAKER_OPEN' ? 'Payment provider circuit is open' : 'Payment provider is not answering');
  }
  try { repo.insert({ idemKey, reservationId, amount, status: result.status, providerRef: result.providerRef }); }
  catch { const e = repo.byKey(idemKey); return { paymentId: e.id, status: e.status, replay: true }; }
  const p = repo.byKey(idemKey);
  broker.publish(result.status === 'CAPTURED' ? 'payment.captured' : 'payment.failed', { paymentId: p.id, reservationId, amount, reason: result.status === 'CAPTURED' ? undefined : 'DECLINED' }).catch(() => {});
  return { paymentId: p.id, status: result.status };
}
module.exports = { charge, breakerState: () => breaker.state, adapterName: adapter.name };
