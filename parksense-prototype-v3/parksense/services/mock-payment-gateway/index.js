'use strict';
// EXTERNAL system stand-in: payment gateway sandbox (constraint T-3/T-7). Not part of ParkSense.
const { App, json } = require('../../common/http'); const { ports, num } = require('../../common/config');
let mode = 'ok'; let delayMs = 0; let charges = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const app = new App('mock-gateway');
app.get('/health', (req, res) => json(res, 200, { ok: true }));
app.post('/_mode', (req, res) => { mode = req.body.mode || 'ok'; delayMs = req.body.delayMs || 0; json(res, 200, { mode, delayMs }); });
app.get('/_stats', (req, res) => json(res, 200, { charges, mode }));
async function guard(res) { if (delayMs) await wait(delayMs); if (mode === 'down') { json(res, 503, { error: 'gateway down' }); return false; } if (mode === 'slow') await wait(num('MOCK_SLOW_MS', 8000)); return true; }
// API shape A (used by mockGatewayAdapter)
app.post('/charge', async (req, res) => {
  if (!(await guard(res))) return; charges++;
  if (req.body.token === 'tok_declined') return json(res, 200, { status: 'declined', reason: 'card_declined' });
  json(res, 200, { status: 'captured', id: 'ch_' + Math.random().toString(36).slice(2, 10) });
});
// API shape B (a different provider, used by altGatewayAdapter in the modifiability exercise, QAS-6)
app.post('/v2/payments', async (req, res) => {
  if (!(await guard(res))) return; charges++;
  json(res, 200, { payment_id: 'pay_' + Math.random().toString(36).slice(2, 10), state: req.body.card_token === 'tok_declined' ? 'refused' : 'approved' });
});
app.listen(ports.mockgw);
