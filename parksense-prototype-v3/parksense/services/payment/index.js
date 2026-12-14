'use strict';
// Payment Service - controller layer.
const { App, json, fail } = require('../../common/http'); const { ports } = require('../../common/config'); const svc = require('./paymentService');
const log = require('../../common/log')('payment');
const app = new App('payment');
app.get('/health', (req, res) => json(res, 200, { ok: true, adapter: svc.adapterName, breaker: svc.breakerState() }));
app.post('/payments', async (req, res) => {
  const r = await svc.charge({ idemKey: req.headers['idempotency-key'], ...req.body });
  if (r.status === 'DECLINED') return fail(res, 402, 'PAYMENT_DECLINED', 'The card was declined');
  json(res, r.replay ? 200 : 201, r);
});
app.listen(ports.payment, () => log('listening', { port: ports.payment, adapter: svc.adapterName }));
