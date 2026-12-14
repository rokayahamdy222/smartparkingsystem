'use strict';
// QAS-6: replace the payment provider. The change is applied to a COPY of the repository, then we measure what changed
// and run the regression tests (unit + integration) with the new provider.
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto'); const { execFileSync, spawnSync } = require('node:child_process');
const { save } = require('./lib');
const root = path.join(__dirname, '..'); const copy = '/tmp/ps-modifiability';
const ADAPTER = `'use strict';
// Adapter for provider B (different API shape: /v2/payments, amounts in minor units, state approved/refused)
const { request } = require('../../../common/http'); const { ports, t } = require('../../../common/config');
async function charge({ token, amount, reference }) {
  let r;
  try { r = await request(\`http://127.0.0.1:\${ports.mockgw}/v2/payments\`, { method: 'POST', body: { card_token: token, amount_minor: Math.round(amount * 100), merchant_ref: reference }, timeoutMs: t.payTimeoutMs }); }
  catch (e) { const err = new Error('provider unreachable: ' + e.code); err.code = 'PROVIDER_UNAVAILABLE'; throw err; }
  if (r.status >= 500) { const err = new Error('provider error ' + r.status); err.code = 'PROVIDER_UNAVAILABLE'; throw err; }
  return r.body.state === 'approved' ? { status: 'CAPTURED', providerRef: r.body.payment_id } : { status: 'DECLINED', providerRef: null };
}
module.exports = { name: 'alt', charge };
`;
const walk = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => { const p = path.join(d, e.name); return /^(data|node_modules|results|\.git)$/.test(e.name) ? [] : e.isDirectory() ? walk(p, base) : [path.relative(base, p)]; });
const hashes = (d) => Object.fromEntries(walk(d).map((f) => [f, crypto.createHash('sha1').update(fs.readFileSync(path.join(d, f))).digest('hex')]));
fs.rmSync(copy, { recursive: true, force: true }); fs.cpSync(root, copy, { recursive: true, filter: (s) => !/(\/data|\/node_modules|\/evidence\/results)(\/|$)/.test(s) });
const before = hashes(copy);
// ---- the change ----
fs.writeFileSync(path.join(copy, 'services/payment/adapters/altGatewayAdapter.js'), ADAPTER);
const reg = path.join(copy, 'services/payment/adapters/index.js'); fs.writeFileSync(reg, fs.readFileSync(reg, 'utf8').replace("  mock: require('./mockGatewayAdapter'),", "  mock: require('./mockGatewayAdapter'),\n  alt: require('./altGatewayAdapter'),"));
// ---- measure ----
const after = hashes(copy); const added = Object.keys(after).filter((f) => !(f in before)), changed = Object.keys(after).filter((f) => f in before && before[f] !== after[f]);
const lines = (f) => fs.readFileSync(path.join(copy, f), 'utf8').split('\n').length - 1;
const arch = spawnSync(process.execPath, ['tools/check-architecture.js'], { cwd: copy, encoding: 'utf8' });
const env = { ...process.env, PAYMENT_ADAPTER: 'alt', NODE_NO_WARNINGS: '1', LOG: 'quiet' }; delete env.PORT_BASE; delete env.DATA_DIR;
const tests = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'tests/unit.test.js', 'tests/integration.test.js'], { cwd: copy, env, encoding: 'utf8', timeout: 200000 });
const num = (re) => Number((re.exec(tests.stdout) || [])[1]);
const outside = [...added, ...changed].filter((f) => !f.startsWith('services/payment/adapters/'));
save('qas6', { scenario: 'QAS-6 Replace payment provider', target: 'done in 5 person-days or less; only the payment adapter changes; all regression tests pass',
  change: { filesAdded: added, filesChanged: changed, linesInNewAdapter: lines('services/payment/adapters/altGatewayAdapter.js'), linesChangedInRegistry: 1, filesChangedOutsidePaymentAdapters: outside.length },
  architectureCheckAfterChange: /PASSED/.test(arch.stdout) ? 'PASSED' : 'FAILED', regressionWithNewProvider: { adapterEnv: 'PAYMENT_ADAPTER=alt', testsPassed: num(/# pass (\d+)/), testsFailed: num(/# fail (\d+)/) },
  effortNote: 'The script applies the change in seconds. A person also needs time to read the provider documentation and write contract tests; the team should time the manual exercise and report it (see README).',
  met: { onlyAdapterChanged: outside.length === 0, regressionPassed: num(/# fail (\d+)/) === 0 && num(/# pass (\d+)/) > 0 } });
process.exit(0);
