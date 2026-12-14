'use strict';
// Central configuration. Every timing can be overridden by an environment variable so tests can run fast
// while the evidence experiments use the real design values from the Milestone 2 document.
const path = require('node:path');
const B = parseInt(process.env.PORT_BASE || '3000', 10);
const num = (name, def) => (process.env[name] !== undefined ? Number(process.env[name]) : def);
module.exports = {
  B,
  ports: { broker: B, auth: B + 1, reservation: B + 2, reservation2: B + 12, availability: B + 3, ingestion: B + 4,
           payment: B + 5, notification: B + 6, gateway: B + 80, mockgw: B + 99 },
  dataDir: process.env.DATA_DIR || path.join(process.cwd(), 'data'),
  secret: process.env.JWT_SECRET || 'dev-secret-change-me',
  num,
  t: {
    holdMs: num('HOLD_MS', 10 * 60 * 1000),            // PENDING_PAYMENT hold (ADR-003)
    expiryScanMs: num('EXPIRY_SCAN_MS', 5000),
    faultAfterMs: num('FAULT_AFTER_MS', 20000),         // ADR-007: silent for more than 20 s
    scanMs: num('SCAN_MS', 5000),                       // ADR-007: scan every 5 s
    heartbeatMs: num('HEARTBEAT_MS', 10000),            // sensors send every 10 s
    payTimeoutMs: num('PAY_TIMEOUT_MS', 5000),          // ADR-006: 5 s timeout
    payRetries: num('PAY_RETRIES', 3),                  // ADR-006: 3 retries
    payBackoffMs: num('PAY_BACKOFF_MS', 200),
    breakerThreshold: num('BREAKER_THRESHOLD', 5),      // opens after 5 consecutive failures
    breakerResetMs: num('BREAKER_RESET_MS', 30000),     // tries again after 30 s
    brokerBackoffMs: (process.env.BROKER_BACKOFF_MS || '1000,5000,25000').split(',').map(Number), // 1 s, 5 s, 25 s
    brokerBatch: num('BROKER_BATCH', 200),
    rateRps: num('RATE_LIMIT_RPS', 100),
    rateBurst: num('RATE_LIMIT_BURST', 300),
    jwtTtlSec: num('JWT_TTL_SEC', 15 * 60),             // ADR-005: 15-minute tokens
  },
};
