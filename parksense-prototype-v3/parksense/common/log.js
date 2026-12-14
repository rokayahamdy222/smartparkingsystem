'use strict';
const quiet = process.env.LOG === 'quiet';
module.exports = (svc) => (msg, extra) => { if (!quiet) console.log(JSON.stringify({ t: new Date().toISOString(), svc, msg, ...extra })); };
