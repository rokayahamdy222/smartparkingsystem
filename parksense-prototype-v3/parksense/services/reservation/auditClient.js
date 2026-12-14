'use strict';
// Reports rejected access attempts to the Auth Service audit log (fire and forget).
const { request } = require('../../common/http'); const { ports } = require('../../common/config');
module.exports = { report: (actor, action, resource, detail) => request(`http://127.0.0.1:${ports.auth}/internal/audit`, { method: 'POST', body: { actor, action, resource, detail }, timeoutMs: 2000 }).catch(() => {}) };
