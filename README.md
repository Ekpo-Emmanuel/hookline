# Hookline

Webhook infrastructure: receive webhooks, store them durably, and deliver them reliably.
Work in progress. Setup commands and design decisions are in [CLAUDE.md](CLAUDE.md).

Delivery is **at-least-once** and unordered. If you receive webhooks from Hookline, read
[docs/receiving-webhooks.md](docs/receiving-webhooks.md).

## Upgrading an existing database

Stop the API and the worker, run `pnpm db:migrate`, then start them again. The migration
that puts `workspace_id` on events and deliveries rewrites every row of both tables in
one transaction, and code from before it cannot store events afterwards. It stops,
changing nothing, if a delivery pairs an event and a destination of different
workspaces, which only a manual write could have made.

## Dashboard

The Next.js dashboard in `apps/web` shows an overview, events and deliveries with their
details, the dead-letter queue, destinations, sources and routes. From it you can replay
one dead delivery or a filtered batch (after a preview), pause and resume destinations,
create sources and destinations, set a source's signing secret, and create or delete
routes. An **ingest URL and a destination's signing secret are shown only once**: copy
them before you leave the page.

Browser tests: `pnpm typecheck && pnpm build:web && pnpm test:e2e`. Install their
browser once with `pnpm exec playwright install --only-shell chromium`.

Each person signs in with GitHub and sees their own workspace. Only the accounts listed
in `ALLOWED_GITHUB_IDS` get in. Times are shown in UTC. The dashboard is not ready to be
deployed.

### Setting up sign-in

1. Run `pnpm db:migrate`.
2. Run `pnpm auth:keys` in your own terminal and copy the four lines into `.env`.
3. Run `pnpm db:auth-login`. It makes the limited database login in
   `AUTH_DATABASE_URL`.
4. On GitHub, open **Settings > Developer settings > OAuth Apps > New OAuth App** (an
   OAuth App, not a GitHub App). Homepage URL: `http://127.0.0.1:3001`. Authorization
   callback URL: `http://127.0.0.1:3001/api/auth/callback/github`. Leave device flow
   off. Then generate a client secret.
5. In `.env`, set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` from that app,
   `BETTER_AUTH_URL=http://127.0.0.1:3001`, `ALLOWED_GITHUB_IDS` (numeric IDs, from
   `gh api user --jq .id`) and, **before your first sign-in**,
   `DEFAULT_WORKSPACE_OWNER_GITHUB_ID`, which gets the data made before there were
   users.
6. Start `pnpm dev:api` and `pnpm dev:web`, and open http://127.0.0.1:3001, using that
   address and not `localhost`.

`DASHBOARD_PASSWORD` and `DASHBOARD_SESSION_SECRET` are no longer used: delete them.

### Signing in without GitHub, on your own machine

For trying Hookline locally, you can skip steps 4 and 5:

1. In `.env`, set `LOCAL_ONLY_DEV_LOGIN=enabled` and
   `BETTER_AUTH_URL=http://127.0.0.1:3001`. Leave the three GitHub settings empty, or
   set all three to keep GitHub sign-in too.
2. Run `pnpm db:seed-dev-user`. It creates one user, "Local developer", with its own
   empty workspace, "Local demo".
3. Start `pnpm dev:api` and `pnpm dev:web`, open http://127.0.0.1:3001 and choose
   **Sign in as local developer**.

> **Warning: this sign-in has no password.** Anyone who can reach the dashboard can use
> it. The dashboard checks that a request's `Host`, forwarding headers and `Origin` are
> local, but whoever sends a request chooses its headers, so these checks do not keep out
> someone who can connect to the dashboard. What protects you is that its port is
> reachable from your own machine only: keep it on `127.0.0.1`, and put no proxy or
> tunnel in front of it. `pnpm dev:web` listens on `127.0.0.1`.

Setting `LOCAL_ONLY_DEV_LOGIN` back to empty and restarting the dashboard ends the local
developer's sessions at once.

## API keys

Scripts call the management API with `Authorization: Bearer <key>`. A key belongs to one
workspace, does not expire, and can do everything there except create or revoke keys.

- In the dashboard, open **API keys** to create or revoke one. Each key is shown once.
- Locally, with access to the database, this prints a new key for the default workspace:

  ```powershell
  pnpm api-key:create --name my-script
  ```

  Add `--workspace <workspace id>` for another workspace. The command reads
  `DATABASE_URL` from `.env`. The key it prints is a secret: do not paste it into logs
  or chat.

`ADMIN_API_KEY` is no longer used: delete it from `.env`.

## Limits

A request over a limit gets 429 with `Retry-After`. The numbers are starting points
that have not been tuned against real traffic.

| What                                  | Limit                    |
| ------------------------------------- | ------------------------ |
| Ingest, per workspace                 | 50 a second, burst 200   |
| Unknown ingest tokens, per IP address | 30 a minute              |
| Refused API keys, per IP address      | 30 a minute              |
| API key requests, per workspace       | 600 a minute             |
| Signed-in user requests, per workspace | 600 a minute            |
| Sign-in starts, and GitHub returns    | 60 a minute for each     |
| Sources, destinations, active keys    | 20, 20 and 10            |
| Deliveries in progress, per workspace | 10                       |

The two per-address limits only ever refuse an unknown token or a refused key. A real
one is never held back. They are not flood protection: that belongs in front of the API.

A provider may not send a refused webhook again, so raise `INGEST_RATE_PER_SECOND` and
`INGEST_BURST` if real traffic reaches them. A full quota answers 409.

Behind a reverse proxy, set `TRUSTED_PROXY_HOPS` to the number of proxies. Without it,
the API counts the proxy's address for every client. Set it only when clients cannot
reach the service except through those proxies, because it makes `X-Forwarded-For`
trusted. With it set, the sign-in limit becomes 10 a minute per address.

### Known limit: a large backlog of one workspace starves the others

A workspace has at most 10 deliveries in progress, but the job queue is first in, first
out. **When one workspace has a large backlog queued, other workspaces' deliveries wait
behind it, for many minutes if it is large enough.** Measured on one development machine
(Docker Desktop on Windows), with one worker, a busy workspace whose receiver takes
500 ms, and 5 runs for each row:

| Jobs of the busy workspace queued ahead | Another workspace's 5 deliveries (median)  |
| --------------------------------------- | ------------------------------------------ |
| 0                                       | about 1.3 s                                |
| 1,000                                   | about 43 to 46 s (two sets of 5 runs)      |
| 10,000                                  | **not delivered within 400 s**, in all 5   |

In the same runs one workspace delivered about 12 to 14 a second, which is below its
ingest limit of 50 a second.

#### Tried and not shipped

Two changes to how a worker waits for a workspace's turn were measured against the
behavior above. Neither is in the code.

| Change                         | Effect on the other workspace's delay                     | Cost to the busy workspace's throughput |
| ------------------------------ | --------------------------------------------------------- | --------------------------------------- |
| Do not wait for the lock       | Much fairer: about 12 s behind 1,000, 102 s behind 10,000 | **55 to 70% lower**                     |
| Wait at most 250 ms for it     | Modest gain: about 30 s behind 1,000, 268 s behind 10,000 | 8 to 21% lower                          |

Why the 250 ms wait helped at all is not explained. `CLAUDE.md` has the full figures.

**Future work:** a fair queue, which bounds how many jobs each workspace can have in the
queue. It has not been built or measured.

These numbers say nothing about other hardware. To measure yours, run
`pnpm exec tsc -b` and then
`node --env-file=.env apps/worker/dist/testing/measure-fairness.js`.

## Failed deliveries and replay

A delivery that fails all 12 attempts of its retry budget is marked **dead**. The
dead-letter queue is `GET /deliveries?status=dead`. Replay one with
`POST /deliveries/:id/replay`, or up to 1,000 at a time with
`POST /deliveries/replay`. A replay grants 12 new attempts and keeps the history.

### Replay keeps the delivery ID

**A replayed delivery has the same `X-Hookline-Delivery-Id` as before. Receivers should
skip an ID they have already recorded.** Replay means "make sure this arrived", not
"process this again". A receiver that processed the delivery, but whose answer never
reached Hookline, will correctly ignore the replay. A receiver should record an ID only
when its own processing succeeds, ideally in the same transaction, or a replay of work
that failed would be skipped.

### Circuit breaker and pause

Each destination has a circuit breaker. After 5 failures in a row it **opens**, and the
destination's deliveries wait without using attempts. After a wait of 30 seconds,
doubling to at most 10 minutes, one waiting delivery is sent as a **probe**. A success
closes the circuit. An answer of 400, 413, 415 or 422 also closes it, because the
destination is reachable and the problem may be that one payload.

`POST /destinations/:id/pause` stops new attempts; `/resume` lifts the pause, closes
the circuit and restarts the 72-hour expiry window. At most 5 deliveries per destination
are in progress at once.

### 72-hour expiry

**This is built and active.** A delivery that is still pending more than **72 hours**
after the latest of these is marked **dead** with the reason `expired`: its creation, its
last replay, or the last time its destination was resumed from a pause.
It does not matter why it is pending: waiting behind an open circuit, waiting for a
retry, or never attempted. A failed probe does not use up the 12-attempt retry budget,
so this age limit is what stops deliveries to a broken destination from waiting forever.

- The worker's sweeper applies it, every 5 seconds, to at most 500 deliveries per sweep
  and worker, oldest first. A large backlog takes several sweeps.
- An attempt that is in progress is allowed to finish. If it fails, a later sweep
  expires the delivery.
- **Paused destinations are skipped, and resuming restarts the clock.** Every pending
  delivery of the destination gets a new 72 hours from the resume, however long the pause
  was, so a long pause does not expire deliveries before they can be sent. Whatever is
  still pending 72 hours later expires. Only a resume that lifts a pause does this:
  calling `/resume` on a destination that is not paused still closes the circuit, but
  leaves the clock alone. Each new pause and resume restarts it again.
- **An outage of Hookline itself does not restart the clock.** If no worker runs for a
  long time, deliveries that passed 72 hours meanwhile expire when a worker starts, even
  if they were never attempted. Replay them from the dead-letter queue to send them.
- An expired delivery can be replayed like any other dead one, and the replay starts a
  new 72 hours. A large expired backlog can be replayed in bulk, 1,000 at a time.

## Security limits: replay protection

**Stripe** signs a timestamp together with the body. Hookline rejects a request whose
timestamp is more than 300 seconds from the server clock, in either direction. Within
that window, a repeated request carries the same event ID and is dropped as a duplicate.

**GitHub replay protection is limited.** GitHub's signature covers only the request
body:

- No timestamp is signed, so a captured request stays valid until the signing secret
  changes.
- The `X-GitHub-Delivery` header, which Hookline uses to detect duplicates, is not
  signed. Someone who captures a valid request can change that header, and Hookline
  accepts the request as a new event.

Hookline does not also deduplicate on a hash of the body, because separate real events
can have identical bodies, and dropping one would lose data. To limit the risk, keep
ingest traffic on HTTPS, treat captured requests and ingest URLs as sensitive, and
change the signing secret if you suspect a leak.
