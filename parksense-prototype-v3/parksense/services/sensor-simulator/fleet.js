'use strict';
// Simulated parking sensors (building blocks for the simulator CLI, tests and evidence scripts). Real sensors are out of scope (B-1).
const { publishMqtt } = require('../../common/brokerClient');
class SensorFleet {
  constructor({ spots, heartbeatMs = 10000, tickMs = 250 }) {        // spots: [{lotId, spotId}]
    this.sensors = new Map(spots.map((s, i) => [s.spotId, { ...s, id: 'SN-' + s.spotId, state: 'FREE', alive: true, malfunction: false, next: Date.now() + ((i * 97) % heartbeatMs) }]));
    this.heartbeatMs = heartbeatMs; this.tickMs = tickMs; this.timer = null; this.sent = 0;
  }
  msg(s, kind, extra = {}) { return { topic: `sensor/${s.lotId}/${s.spotId}/${kind}`, payload: { sensorId: s.id, ts: Date.now(), ...extra }, occurredAt: new Date().toISOString() }; }
  async announce() { await this.send([...this.sensors.values()].map((s) => this.msg(s, 'status', { state: s.state }))); }
  async send(batch) { if (batch.length) { await publishMqtt(batch); this.sent += batch.length; } }
  start() {
    this.timer = setInterval(() => {
      const now = Date.now(); const batch = [];
      for (const s of this.sensors.values()) if (s.alive && s.next <= now) { batch.push(this.msg(s, 'heartbeat')); s.next = now + this.heartbeatMs; }
      this.send(batch).catch(() => {});
    }, this.tickMs);
    return this;
  }
  stop() { clearInterval(this.timer); }
  kill(spotId) { this.sensors.get(spotId).alive = false; return Date.now(); }       // stops sending: silent failure
  revive(spotId) { const s = this.sensors.get(spotId); s.alive = true; s.next = 0; }
  malfunction(spotId) { const s = this.sensors.get(spotId); s.malfunction = true; return this.send([this.msg(s, 'status', { state: 'MALFUNCTIONING' })]); }
  setState(spotId, state) { const s = this.sensors.get(spotId); s.state = state; s.malfunction = false; return this.send([this.msg(s, 'status', { state })]); }
}
module.exports = { SensorFleet };
