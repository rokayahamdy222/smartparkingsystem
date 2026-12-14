'use strict';
// Single command to run the whole system:   node start.js   (or: npm start)
const { spawn } = require('node:child_process'); const path = require('node:path');
const { start } = require('./tools/stack'); const { seed } = require('./tools/seed'); const totp = require('./common/totp');
(async () => {
  const portBase = Number(process.env.PORT_BASE || 3000);
  const stack = await start({ portBase, quiet: false, dataDir: process.env.DATA_DIR });
  await seed(stack.gateway);
  const sim = process.argv.includes('--no-sim') ? null : spawn(process.execPath, [path.join(__dirname, 'services/sensor-simulator/index.js')], { env: stack.env, stdio: 'inherit' });
  console.log(`
ParkSense is running.
  Driver app       ${stack.gateway}/app
  Admin dashboard  ${stack.gateway}/admin
  API gateway      ${stack.gateway}
Demo accounts (see README):
  driver    driver@parksense.test    Driver#123
  operator  operator@parksense.test  Operator#123   TOTP secret GEZDGNBVGY3TQOJQ
  admin     admin@parksense.test     Admin#123      TOTP secret JBSWY3DPEHPK3PXP   \n  The 2FA code changes every 30 seconds: open a second terminal and run  npm run totp  for a fresh code.
Press Ctrl+C to stop.`);
  const stop = async () => { if (sim) sim.kill('SIGTERM'); await stack.stop(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
})().catch((e) => { console.error(e); process.exit(1); });
