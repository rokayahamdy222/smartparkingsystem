'use strict';
// Auth Service - controller layer (REST).
const { App, json } = require('../../common/http'); const { ports } = require('../../common/config'); const svc = require('./authService');
const log = require('../../common/log')('auth');
svc.seed();
const app = new App('auth');
app.get('/health', (req, res) => json(res, 200, { ok: true }));
app.post('/auth/register', (req, res) => json(res, 201, svc.register(req.body)));
app.post('/auth/login', (req, res) => json(res, 200, svc.login(req.body)));
app.post('/auth/admin/login', (req, res) => json(res, 200, svc.adminLogin(req.body)));
app.post('/internal/audit', (req, res) => { svc.audit(req.body); json(res, 201, { ok: true }); });
app.get('/internal/audit', (req, res) => json(res, 200, svc.listAudit(Number(req.query.limit || 100))));
app.listen(ports.auth, () => log('listening', { port: ports.auth }));
