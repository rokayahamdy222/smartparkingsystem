'use strict';
// Adapter for provider A. Implements the payment port: charge({token, amount, reference}) -> {status, providerRef}
const { request } = require('../../../common/http'); const { ports, t } = require('../../../common/config');
async function charge({ token, amount, reference }) {
  let r;
  try { r = await request(`http://127.0.0.1:${ports.mockgw}/charge`, { method: 'POST', body: { token, amount, reference }, timeoutMs: t.payTimeoutMs }); }
  catch (e) { const err = new Error('provider unreachable: ' + e.code); err.code = 'PROVIDER_UNAVAILABLE'; throw err; }
  if (r.status >= 500) { const err = new Error('provider error ' + r.status); err.code = 'PROVIDER_UNAVAILABLE'; throw err; }
  return r.body.status === 'captured' ? { status: 'CAPTURED', providerRef: r.body.id } : { status: 'DECLINED', providerRef: null };
}
module.exports = { name: 'mock', charge };
