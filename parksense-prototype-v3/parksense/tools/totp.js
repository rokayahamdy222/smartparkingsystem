'use strict';
// Prints the current 2FA codes for the demo accounts (codes change every 30 seconds).
const totp = require('../common/totp');
const secs = 30 - (Math.floor(Date.now() / 1000) % 30);
console.log('Current codes (valid for about ' + secs + ' seconds, type them quickly):');
console.log('  admin@parksense.test     ' + totp.generate('JBSWY3DPEHPK3PXP'));
console.log('  operator@parksense.test  ' + totp.generate('GEZDGNBVGY3TQOJQ'));
