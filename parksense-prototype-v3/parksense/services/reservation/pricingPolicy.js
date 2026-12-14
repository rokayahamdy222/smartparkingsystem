'use strict';
// Pricing Policy: price = hourly rate x duration, rounded up to the next 15 minutes (pure function).
function compute(ratePerHour, startTs, endTs) {
  const quarters = Math.ceil((endTs - startTs) / (15 * 60 * 1000));
  return Math.round((ratePerHour * quarters * 0.25) * 100) / 100;
}
module.exports = { compute };
