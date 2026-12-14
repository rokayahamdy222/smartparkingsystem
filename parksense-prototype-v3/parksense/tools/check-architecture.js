'use strict';
// Architecture conformance check (Milestone 3, section 3). Reads every require() in the code and enforces the
// dependency rules taken from the Milestone 2 views. Fails (exit code 1) when a rule is broken.
const fs = require('node:fs'); const path = require('node:path');
const root = path.join(__dirname, '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []);
const reqs = (src) => [...src.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((m) => m[2]);
const svcOf = (rel) => { const m = /^services\/([^/]+)\//.exec(rel); return m && m[1]; };

const RULES = [
  ['R1', 'A service never requires the code of another service (they talk over HTTP or the broker)', (f, t, r) => svcOf(f) && /^services\//.test(r) && svcOf(r) !== svcOf(f) && !(svcOf(f) === 'sensor-simulator')],
  ['R2', 'common/ is a shared kernel: it must not depend on any service', (f, t, r) => /^common\//.test(f) && /^services\//.test(r)],
  ['R3', 'Only repository.js (persistence layer) may use the database (the broker stand-in is infrastructure and exempt)', (f, t) => !/(^|\/)repository\.js$/.test(f) && !/^services\/broker\//.test(f) && !/^common\/db\.js$/.test(f) && (t === 'node:sqlite' || /common\/db$/.test(t) || t === './db')],
  ['R4', 'Reservation: the controller (index.js) may only call the service layer, never the repository or the policies', (f, t, r) => f === 'services/reservation/index.js' && /\/(repository|allocationPolicy|pricingPolicy|paymentClient)$/.test(t)],
  ['R5', 'Reservation: domain policies are pure (no repository, no HTTP, no broker)', (f, t) => /services\/reservation\/(allocationPolicy|pricingPolicy)\.js$/.test(f) && /(repository|brokerClient|resilience)$/.test(t)],
  ['R6', 'Reservation: lower layers never call upward (no requiring the controller or the consumer)', (f, t) => /services\/reservation\/(bookingService|configService|repository|outbox)\.js$/.test(f) && /\.\/(index|eventConsumer)$/.test(t)],
  ['R7', 'Payment: concrete adapters are only known by adapters/index.js (the registry)', (f, t) => /services\/payment\//.test(f) && !/adapters\/index\.js$/.test(f) && /Adapter$/.test(t)],
  ['R8', 'Business layers must not import the HTTP server toolkit App class: controllers only', (f, t, r, src) => /(bookingService|configService|paymentService|authService)\.js$/.test(f) && /\bnew App\(/.test(src)],
];
function check(files) {                                   // files: { relativePath: sourceText }
  const violations = []; let edges = 0;
  for (const [f, src] of Object.entries(files)) for (const t of reqs(src)) {
    edges++;
    const resolved = t.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(f), t)) : t;
    for (const [id, text, bad] of RULES) if (bad(f, t, resolved, src)) violations.push({ rule: id, file: f, requires: t, why: text });
  }
  return { files: Object.keys(files).length, dependencies: edges, rules: RULES.length, violations };
}
function load() { const out = {}; for (const f of [...walk(path.join(root, 'services')), ...walk(path.join(root, 'common'))]) out[path.relative(root, f).split(path.sep).join('/')] = fs.readFileSync(f, 'utf8'); return out; }
module.exports = { check, load, RULES };
if (require.main === module) {
  const r = check(load());
  console.log(`Architecture check: ${r.files} files, ${r.dependencies} dependencies, ${r.rules} rules`);
  for (const v of r.violations) console.log(`  VIOLATION ${v.rule}: ${v.file} requires ${v.requires} - ${v.why}`);
  console.log(r.violations.length ? `FAILED (${r.violations.length} violations)` : 'PASSED (0 violations)');
  process.exit(r.violations.length ? 1 : 0);
}
