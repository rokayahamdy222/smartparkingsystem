'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const jwt = require('../common/jwt'); const totp = require('../common/totp'); const { CircuitBreaker, retry } = require('../common/resilience');
const pricing = require('../services/reservation/pricingPolicy'); const allocation = require('../services/reservation/allocationPolicy'); const arch = require('../tools/check-architecture');

test('JWT: valid token verifies, tampered or expired token is rejected', () => {
  const t = jwt.sign({ sub: 'u1', role: 'driver' }, 's3cret', 60);
  assert.equal(jwt.verify(t, 's3cret').sub, 'u1');
  assert.equal(jwt.verify(t, 'other'), null);
  const [h, p, s] = t.split('.'); const forged = Buffer.from(JSON.stringify({ sub: 'u1', role: 'admin', exp: 9999999999 })).toString('base64url');
  assert.equal(jwt.verify(`${h}.${forged}.${s}`, 's3cret'), null);
  assert.equal(jwt.verify(jwt.sign({ sub: 'u1' }, 's3cret', -10), 's3cret'), null);
});
test('TOTP matches the RFC 6238 test vector and rejects wrong codes', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';              // ASCII "12345678901234567890"
  assert.equal(totp.generate(secret, 59000), '287082');          // RFC 6238, T=59 s (last 6 digits of 94287082)
  assert.equal(totp.verify(secret, '287082', 59000), true);
  assert.equal(totp.verify(secret, '000000', 59000), false);
});
test('Circuit breaker opens after 5 failures, fails fast, and closes again after a success (half-open)', async () => {
  const b = new CircuitBreaker({ threshold: 5, resetMs: 50 }); const bad = async () => { throw new Error('x'); };
  for (let i = 0; i < 5; i++) await assert.rejects(b.exec(bad));
  assert.equal(b.state, 'OPEN');
  await assert.rejects(b.exec(async () => 'never called'), { code: 'BREAKER_OPEN' });
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(await b.exec(async () => 'ok'), 'ok'); assert.equal(b.state, 'CLOSED');
});
test('Retry retries only retryable errors and gives up after the limit', async () => {
  let n = 0; await assert.rejects(retry(async () => { n++; throw Object.assign(new Error('x'), { code: 'PROVIDER_UNAVAILABLE' }); }, { retries: 3, backoffMs: 1, shouldRetry: (e) => e.code === 'PROVIDER_UNAVAILABLE' }));
  assert.equal(n, 4);
  let m = 0; await assert.rejects(retry(async () => { m++; throw new Error('fatal'); }, { retries: 3, backoffMs: 1, shouldRetry: () => false })); assert.equal(m, 1);
});
test('Pricing policy: hourly rate, rounded up to 15 minutes', () => {
  const h = 3600e3; assert.equal(pricing.compute(20, 0, h), 20); assert.equal(pricing.compute(20, 0, 1.5 * h), 30); assert.equal(pricing.compute(20, 0, 16 * 60e3), 10);
});
test('Allocation policy: UNKNOWN and OUT_OF_SERVICE spots cannot be booked', () => {
  assert.throws(() => allocation.assertBookable({ status: 'UNKNOWN' }), { code: 'SPOT_UNKNOWN_STATE' });
  assert.throws(() => allocation.assertBookable({ status: 'OUT_OF_SERVICE' }), { code: 'SPOT_UNAVAILABLE' });
  assert.throws(() => allocation.assertBookable(undefined), { code: 'NOT_FOUND' });
  assert.doesNotThrow(() => allocation.assertBookable({ status: 'FREE' }));
});
test('Architecture conformance: real code has no violations', () => { assert.equal(arch.check(arch.load()).violations.length, 0); });
test('Architecture conformance: the checker detects violations (negative tests)', () => {
  const bad = { ...arch.load(),
    'services/reservation/index.js': "const r = require('./repository');",
    'services/gateway/leak.js': "require('../reservation/repository');",
    'services/payment/paymentService.js': "require('./adapters/mockGatewayAdapter');",
    'services/reservation/pricingPolicy.js': "require('./repository');",
    'services/auth/authService.js': "require('node:sqlite');" };
  const rules = new Set(arch.check(bad).violations.map((v) => v.rule));
  for (const id of ['R1', 'R3', 'R4', 'R5', 'R7']) assert.ok(rules.has(id), 'expected ' + id);
});
