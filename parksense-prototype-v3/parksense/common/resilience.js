'use strict';
// Availability tactics (ADR-006): circuit breaker and retry with backoff. The timeout is applied by the HTTP client.
class BreakerOpenError extends Error { constructor() { super('circuit open'); this.code = 'BREAKER_OPEN'; } }
class CircuitBreaker {
  constructor({ threshold = 5, resetMs = 30000 } = {}) { this.threshold = threshold; this.resetMs = resetMs; this.failures = 0; this.openedAt = 0; this.state = 'CLOSED'; }
  async exec(fn) {
    if (this.state === 'OPEN') {
      if (Date.now() - this.openedAt >= this.resetMs) this.state = 'HALF_OPEN'; else throw new BreakerOpenError();
    }
    try { const r = await fn(); this.failures = 0; this.state = 'CLOSED'; return r; }
    catch (e) { this.failures++; if (this.state === 'HALF_OPEN' || this.failures >= this.threshold) { this.state = 'OPEN'; this.openedAt = Date.now(); } throw e; }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(fn, { retries = 3, backoffMs = 200, factor = 2, shouldRetry = () => true } = {}) {
  let attempt = 0;
  for (;;) {
    try { return await fn(attempt); }
    catch (e) { if (attempt >= retries || !shouldRetry(e)) throw e; await sleep(backoffMs * Math.pow(factor, attempt)); attempt++; }
  }
}
module.exports = { CircuitBreaker, BreakerOpenError, retry, sleep };
