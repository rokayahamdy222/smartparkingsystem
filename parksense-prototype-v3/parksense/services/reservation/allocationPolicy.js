'use strict';
// Spot Allocation Policy: pure business rules (no I/O). Rejects unreliable or unavailable spots.
const { HttpError } = require('../../common/http');
function assertBookable(spot) {
  if (!spot) throw new HttpError(404, 'NOT_FOUND', 'Unknown spot');
  if (spot.status === 'UNKNOWN') throw new HttpError(422, 'SPOT_UNKNOWN_STATE', 'The spot status is unknown (sensor problem), choose another spot');
  if (spot.status === 'OUT_OF_SERVICE') throw new HttpError(409, 'SPOT_UNAVAILABLE', 'This spot is out of service');
}
const holdExpiry = (now, holdMs) => now + holdMs;
module.exports = { assertBookable, holdExpiry };
