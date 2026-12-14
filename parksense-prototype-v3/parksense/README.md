# ParkSense - Architectural Prototype (Milestone 3)

Smart parking platform: drivers search lots with live availability, reserve and pay; operators and administrators
monitor lots; IoT sensors report occupancy. Course: CSE4203 Principles of Software Architecture. Team: MFRMYR.

## Run it (one command)

Requirements: **Node.js 22.13 or newer**. No `npm install` is needed (the prototype has no dependencies).

```
npm start            # or: node start.js          (add --no-sim to start without the sensor simulator)
```

Then open:

| What | URL |
|---|---|
| Driver app | http://127.0.0.1:3080/app |
| Admin dashboard | http://127.0.0.1:3080/admin |
| Home page with links | http://127.0.0.1:3080/ |
| API gateway (all REST calls) | http://127.0.0.1:3080 |

`start.js` starts every service as its own process, creates three demo lots, and starts the sensor simulator.
Change the base port with `PORT_BASE=4000 npm start`. Data is kept in `./data` (delete it for a clean start).
`docker compose up` is provided but was **not tested** (see "Known limitations").

## Demo accounts

| Role | Email | Password | 2FA |
|---|---|---|---|
| Driver | driver@parksense.test | Driver#123 | none |
| Driver 2 | driver2@parksense.test | Driver#123 | none |
| Operator | operator@parksense.test | Operator#123 | TOTP secret `GEZDGNBVGY3TQOJQ` |
| Administrator | admin@parksense.test | Admin#123 | TOTP secret `JBSWY3DPEHPK3PXP` |

Operators and administrators log in with a 6-digit TOTP code that **changes every 30 seconds**. Run `npm run totp` in a second
terminal to print fresh codes (or add the secret to any authenticator app), then type the code quickly in the admin page. Payment tokens for the sandbox: `tok_ok` (approved),
`tok_declined` (declined). These are demo values only.

## Architecture in one page

Style: service-based with event-driven messaging (ADR-001). Every box below is a separate OS process.

```
 Driver App / Admin Dashboard (static HTML, served by the gateway)
            |  HTTP, SSE
      API Gateway :3080  --- JWT check, roles, rate limit, audit, load balancing + failover
        |         |            \
   Auth :3001  Reservation :3002 + :3012 (2 replicas)   Availability :3003 (read model + SSE push)
                    |  \                                       ^
                    |   Payment :3005 --> mock payment gateway :3099 (external stand-in)
                    v
               Message Broker :3000  <--- sensor messages (MQTT stand-in) <--- Sensor simulator
            events: reservation.*, spot.status.changed, sensor.fault.detected, payment.*
               |            |               |
        Ingestion :3004   Notification :3006   (also Reservation and Availability consume events)
```

| M2 element | Code |
|---|---|
| API Gateway | `services/gateway` |
| Auth Service | `services/auth` (controller `index.js`, `authService.js`, `repository.js`) |
| Reservation Service | `services/reservation` (components in the M2 component view, see mapping table in the report) |
| Availability Service | `services/availability` |
| Sensor Ingestion Service | `services/ingestion` |
| Payment Service + adapters | `services/payment`, `services/payment/adapters` |
| Notification Service | `services/notification` |
| Message broker | `services/broker` |
| Shared kernel | `common/` |

## Tests, architecture check and evidence

```
npm test                 # 18 tests: unit + integration (real processes) + sensor-failure integration
npm run check:arch       # dependency rules from the M2 views, fails on a violation
npm run evidence:all     # all quality-attribute experiments (about 6 minutes), results in evidence/results/*.json
npm run evidence:qas2    # or one at a time: qas1 ... qas7
```

Results of the last run are committed in `evidence/results`. Numbers depend on the machine: re-run the experiments
on your own laptop or on the free-tier host and compare.

## Design changes compared with Milestone 2 (see ADR-008 to ADR-010 in the report)

The prototype keeps the architecture (services, boundaries, events, tactics) but replaces infrastructure that needs
installation with stand-ins behind the same interfaces so that it runs with one command and no dependencies:

| M2 design | Prototype | Where |
|---|---|---|
| PostgreSQL exclusion constraint | SQLite triggers that abort overlapping inserts (rule lives in the database) | `services/reservation/repository.js` |
| RabbitMQ (AMQP + MQTT plugin) | `services/broker`: topic bindings, durable queues, acks, retry 1/5/25 s, dead letters; HTTP instead of AMQP/MQTT | `services/broker` |
| Redis read model and heartbeats | In-memory maps inside the Availability and Ingestion services | `services/availability`, `services/ingestion` |
| TypeScript + NestJS | Plain JavaScript on Node, same layering | all services |
| WebSocket or SSE | SSE only | `services/availability` |
| TLS at the gateway | HTTP on localhost | `services/gateway` |

## Known limitations

- Everything runs on one machine, so measurements are pessimistic for CPU and optimistic for network.
- `docker-compose.yml` and `Dockerfile` were written but not run (Docker was not available when they were written).
- No refresh tokens (access token lives 15 minutes). No email/SMS provider (notifications go to `data/notifications.log`).
- Reservation replicas share one SQLite file; with PostgreSQL each replica would connect to the same server instead.
- The UI is minimal and was checked only for JavaScript syntax and through the same API calls the tests make.

## Repository layout

```
common/        shared kernel (http, jwt, totp, db, resilience, broker client, config)
services/      one folder per service
clients/       driver-app.html, admin.html
tests/         unit + integration tests          tools/   launcher, seed, architecture check
evidence/      experiment scripts and results     start.js  single command to run everything
```

## Contributing (commit history must show everyone)

Each member commits their own part with their own name (`git config user.name`). Suggested ownership is in the
report's contribution table. Use branches and pull requests, one per feature.

## Prototype v2 Updates (FR-06, FR-08, FR-11)
- **Role-based Admin Dashboard (`clients/admin.html`):** Displays the **Admin: Lot & Pricing Management (FR-11)** panel (`POST /admin/lots`, `PUT /admin/lots/:id/pricing`) when logged in as `admin`, while `operator` focuses on live spot status, alerts, and manual overrides.
- **Simulated Gate Validation (`FR-06`):** `POST /gate/validate` (protected for `operator` / `admin`) verifies active `CONFIRMED` reservations within their time window and returns `ALLOW` or `DENY`.
- **Booking Reminders (`FR-08`):** `bookingService.sendReminders()` emits `reservation.reminder.due` events consumed by the Notification Service (`BOOKING_REMINDER` template).
