'use strict';
// Runs every evidence experiment one after another (about 6 minutes). Results go to evidence/results/*.json
const { spawnSync } = require('node:child_process');
for (const f of ['qas1-search-load', 'qas2-double-booking', 'qas3-failover', 'qas4-sensor-failure', 'qas5-security', 'qas6-modifiability', 'qas7-throughput']) {
  console.log('\n=== ' + f + ' ==='); const r = spawnSync(process.execPath, [require('node:path').join(__dirname, f + '.js')], { stdio: 'inherit', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
  if (r.status !== 0) console.log(f + ' exited with ' + r.status);
}
