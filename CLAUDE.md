# Hookline

Webhook infrastructure platform. It receives webhooks from services such as Stripe and
GitHub, stores them durably, and delivers them to a user's endpoints with retries,
replay and a dead-letter queue. It is a solo portfolio project that demonstrates
event-driven design, idempotency and fault tolerance. **Correctness matters more than
feature count.**

**Hookline is not hosted anywhere.** It is meant to be a public GitHub repository that
people clone and run on their own machine. (The repository stays private until the
owner makes it public.)

## Stack and layout

TypeScript, NestJS, Next.js, PostgreSQL with Drizzle ORM, Redis with BullMQ, Docker
Compose, run locally. pnpm workspaces monorepo.

| Path              | Purpose                              |
| ----------------- | ------------------------------------ |
| `apps/api`        | NestJS: ingestion and management API |
| `apps/worker`     | NestJS: BullMQ delivery workers      |
| `apps/web`        | Next.js dashboard                    |
| `packages/queue`  | The BullMQ delivery queue            |
| `packages/limits` | Rate limits in Redis                 |
| `packages/db`     | Drizzle schema, client, migrations   |
| `packages/shared` | Types and signature helpers          |
| `packages/sdk`    | SDK (not planned yet)                |

`packages/shared` must not depend on database code, because the web app and SDK will
use it.

## Vocabulary

Use these words everywhere (code, tables, APIs, docs): **source**, **destination**,
**route**, **event**, **delivery**, **attempt**. A **workspace** owns sources and
destinations.

## Architecture rules

1. **Postgres is the source of truth. Redis only moves work.** If Redis is wiped, a
   sweeper must rebuild the queue from the Postgres rows that are due.
2. **Ingest:** `POST /i/:token`, then verify the signature against the **raw** request
   body. In **one** transaction, insert the event (unique on source and provider event
   ID, so duplicates are dropped) and create one delivery per matching route. Then
   enqueue, and reply 2xx fast.
3. **Worker:** load the delivery, send a signed POST to the destination with a timeout,
   and record a delivery attempt. On success, mark the delivery `delivered`. On failure,
   set `next_attempt_at` using exponential backoff plus jitter. After N attempts, mark
   it `dead`. The dead-letter queue is the deliveries with status `dead`. Replay resets
   them to `pending`.
4. **SSRF:** destinations are user-supplied URLs. Block private IP ranges and metadata
   endpoints before delivering anything.
5. **Encrypt stored signing secrets.**

## Decisions

- **Tables:** `workspaces`, `api_keys`, `sources`, `destinations`, `routes`, `events`,
  `deliveries`, `delivery_attempts`. Add each in the phase that needs it.
- **Workspace scope:** `sources`, `destinations`, `routes`, `events` and
  `deliveries` all have `workspace_id`. Composite foreign keys keep them consistent: a
  route links a source and destination of its workspace, an event belongs to its
  source's, and a delivery to that of both its event and its destination. (Phase 5a
  reversed the earlier choice to let events and deliveries inherit it through
  `source_id`.) One default workspace is seeded by a migration
  (`DEFAULT_WORKSPACE_ID`). There is **no row-level security**: the filter in each query
  is what isolates reads, and `tenant-isolation.test.ts` is its guard.
- **Cost of the workspace columns** (5a, synthetic local data): ingesting one event
  with 3 deliveries and a 2 KB body wrote 3,744 bytes of WAL against 3,465 before
  (+8%; throwaway Postgres, disk syncing and full-page writes off). Throughput: median
  6% slower in paired rounds, but faster in 11 of 30, so no firm figure. Rewritten
  tables with their indexes: events 146 to 205 MB, deliveries 171 to 192 MB for 600,000
  rows each. The migration took 106 s on that data.
- **Another workspace's ID answers 404**, never 403 or 409. A list filtered by one is
  empty. Check ownership before a write whose constraints could answer first: Postgres
  checks a unique constraint before foreign keys, which once let `POST /routes` tell
  that another workspace's route existed.
- **Every management route must have an entry in `tenant-isolation.test.ts`**, which
  fails for a route that Express has and the table does not.
- **Attempts:** `delivery_attempts` has one row per claim, with a null outcome while it
  runs. Nothing deletes rows in Phase 2.
- **Retries:** 12 attempts. Delay after failure n is min(6 h, 10 s x 4^(n-1)) with
  equal jitter (half fixed, half random): 16.9 to 33.8 hours in total. `Retry-After`
  on 429 or 503 (seconds or HTTP date) can only lengthen a delay, capped at 6 h.
- **Success is 2xx only.** Every other result is retried, including all 4xx.
  Redirects are never followed.
- **Outbound requests:** the stored raw bytes, unchanged. `X-Hookline-Signature` is
  `v1=` HMAC-SHA256 over `<timestamp>.<deliveryId>.<body>`. Forwarded, unsigned:
  `Content-Type` and the `X-GitHub-*` event, delivery and hook ID headers. Provider
  signatures are not forwarded. Receiver rules: `docs/receiving-webhooks.md`.
- **SSRF at delivery (`safePost`)** is the only way to send to a destination. Each
  attempt rechecks the URL, resolves with the system resolver (`dns.lookup`), rejects
  the destination if **any** address is blocked, and connects only to the checked
  addresses. IP literals are checked separately, because Node skips `lookup` for them.
  `node:http` with `agent: false`: no redirects, no environment proxy, no pooled
  connections. Any public port is allowed. A timed-out `dns.lookup` still occupies a
  libuv thread until it ends.
- **Limits per attempt:** one 15 s deadline from DNS to response body; at most 16 KiB
  of the response is read and 2 KiB stored. The status decides the result.
- **Delivery states:** `pending`, `delivered`, `dead`. A failed attempt leaves the
  delivery `pending` with a later `next_attempt_at`.
- **Claiming** is one `UPDATE ... RETURNING` that also inserts the attempt row, in one
  transaction. `attempt_count` counts attempts **started**: it goes up at the claim and
  **never down**. The claim sets `locked_until` and `next_attempt_at` to now plus the
  lease (60 s; at least twice the timeout; never renewed). So the claim of a crashed
  worker expires, and the next claim marks its attempt `abandoned`.
- **Fencing:** a failure applies only while `attempt_count` is the worker's own **and
  its attempt row is still unfinished**. The count alone is not enough: replay keeps
  it. A
  success applies even after the lease is lost, because the destination accepted it.
  If the 12th attempt never reports back, the next claim marks the delivery `dead`.
  Transactions lock the delivery row before attempt rows.
- **Dead-letter queue:** deliveries with status `dead`, with `dead_at` and
  `dead_reason` (`attempts_exhausted` or `expired`). The database
  requires both exactly when the status is `dead`.
- **Retry budget:** attempts in the current cycle are
  `attempt_count - attempt_budget_base`. The budget and backoff use it;
  `attempt_count` is never reset.
- **Replay** (`dead` only) sets the budget base to the current count, bumps
  `replay_count`, and enqueues `<deliveryId>_<attemptCount>` after the commit. It keeps
  the delivery ID, so receivers skip IDs they have recorded. It uses the destination's
  current URL and secret, with or without a route.
  - One: `POST /deliveries/:id/replay`; 409 unless dead. The optional
    `expectedAttemptCount` refuses a late retry of an old request.
  - Bulk: `POST /deliveries/replay`; at least one filter condition; limit 100 by
    default, 1000 at most; `FOR UPDATE SKIP LOCKED`, oldest death first; only rows dead
    before `deadBefore` (never later than now), which the client sends back while
    paging; `dryRun` counts.
- **Event-level replay** is deferred. It is not part of Phase 6.
- **Circuit breaker** (`destination_circuits`, one row per destination, created by a
  trigger): `closed`, `open`, `half_open`, plus `paused_at`, which overrides all three.
  - Opens after 5 **counted** failures in a row; a success resets, and a gap over 10
    minutes restarts the count. Counted: DNS, connection, TLS, timeout, blocked address,
    3xx, 5xx and other 4xx. **Neutral:** 400, 413, 415, 422 (a neutral probe closes).
    **No evidence:** internal, aborted, abandoned (an unsuccessful probe like this
    reopens without a longer cooldown).
  - Cooldown 30 s, doubling per failed probe to 10 min; a longer `Retry-After` extends
    it, up to 6 h. Any success closes the circuit. Other failures leave an open or
    half-open circuit alone, and stale ones never touch it.
  - While waiting there is no claim, attempt or delivery write; due rows stay due.
- **Probes:** one real delivery, elected at the claim and marked `is_probe`; it can be
  replaced once its lease-long window expires. A probe that does not close the circuit
  **does not use the retry budget** (`attempt_budget_base + 1`, also when abandoned),
  and is delayed by its backoff so that another can go next.
- **72 h expiry** (`expireOverdue`, a sweeper pass before the offers): a `pending`
  delivery more than 72 h after the latest of creation, replay and resume
  (`destination_circuits.resumed_at`) becomes `dead` / `expired`, whether or not it was
  ever attempted. At most 500 per pass, oldest first,
  `SKIP LOCKED`. Skips paused destinations and live leases. Closes unfinished attempts
  in the same transaction (required by the fence). A pause racing a pass may be seen one
  pass late. **No attempt result expires a delivery.**
- **Per-destination limit:** 5 unexpired leases (half-open allows only the probe),
  counted while holding the circuit row lock.
- **Claim order:** lock the delivery row, then the circuit row (`FOR NO KEY UPDATE`).
  Finishing uses the same order.
- **Pause and resume:** `POST /destinations/:id/pause` and `/resume`, safe to repeat.
  Attempts already out finish. Resume also closes the circuit. Only a resume that lifts
  a pause sets `resumed_at`, so repeating it cannot postpone expiry. The restart is read
  from the circuit row, so resume writes one row and `replayed_at` keeps its meaning.
  There is no cap on how often pause and resume can restart the window.
- **Sweeper:** each destination is offered its free slots (one when a probe is due, none
  while paused), oldest due first, at most 1000 per sweep. Since 5e a workspace is also
  offered no more than its free slots, and workspaces take turns (below).
- **Follow-up:** after an attempt ends, the worker enqueues what that destination has
  room for, so that a backlog does not wait for sweeps.
- **Read APIs:** `GET /events`, `/events/:id`, `/deliveries`, `/deliveries/:id`,
  `/deliveries/stats` (creation window, default 24 h, at most 7 days; not a backlog
  total). Event detail exposes headers and the raw body; lists do not.
  - **Keyset pagination** on (time, id), newest first, 50 by default, 100 at most, no
    totals. Cursors keep Postgres microseconds. Unknown query parameters are refused.
  - **Scope:** the management guard supplies `workspaceId`; every management read and write
    filters on the row's own `workspace_id`.
- **Indexes are added only for a measured need** (a read over 50 ms on 600,000 rows).
  Ask before copying source or event columns onto `deliveries`. Lists are indexed by
  `workspace_id` first. Re-tested in 5a with workspaces of 495,000, 100,000 and 5,000
  deliveries: removing any of the four workspace-led indexes makes reads take 100 ms to
  1.1 s. `deliveries_pending_created_at_id` (not led by workspace) stays for the expiry
  pass (362 ms without it) and the large workspace's pending list (83 ms).
  `deliveries_destination_id_created_at_id` stays for a large workspace's pending list
  of one destination (68 to 78 ms without it, 6 to 8 ms with it), although a small
  workspace's destination list is then slower (about 43 ms against 1 ms). A second,
  workspace-led pending index was not added: the differences that it first seemed to
  make also appeared when statistics were only resampled, so no benefit was shown. The
  figures for removing the other indexes come from one sample each, except the
  destination index.
- A pending delivery always has `next_attempt_at`. New deliveries use `now()`, so the
  sweeper recovers them if enqueueing fails after commit.
- **The guarantee is at-least-once.** A worker can crash after the destination accepts
  a request and before Postgres records it. Every outbound request carries the delivery
  ID, which stays the same across attempts, so the receiver can dedupe.
- **One delivery per event and destination** (unique constraint). `routes` must be
  unique on source and destination. Replay reuses the delivery row.
- **A source's signing secret is optional at creation**, because Stripe issues its
  secret only after the ingest URL is registered. It is set with
  `PUT /sources/:id/signing-secret`. Until then, ingest returns 401. Destination secrets
  are generated by Hookline and are never null.
- **Secret encryption:** AES-256-GCM, format `v1.<iv>.<ciphertext>.<tag>` (base64url),
  12-byte IV, 16-byte tag. The table, column and row ID are authenticated data, so the
  row ID is taken from Postgres (`uuidv7()`) before the insert. The key is
  `SECRET_ENCRYPTION_KEY` (32 bytes, base64). Key rotation would be a new version.
- **Node-only code in `packages/shared`** is exported from subpaths
  (`@hookline/shared/secrets`, `/signatures`, `/destinations`), never from the root.
- **Signature verifiers** are pure functions over the raw bytes, with constant-time
  comparison. Stripe: 300-second tolerance in **both** directions (the server clock must
  be accurate), any matching `v1` value is accepted. GitHub: `X-Hub-Signature-256` only.
  Tests also check against the official `stripe` library (test-only dependency) and
  GitHub's documented test vector.
- **Body parsing:** NestJS's global parser is off. `/i` gets the raw bytes for any
  content type, limited to `INGEST_MAX_BODY_BYTES` (default 5 MiB, 413 above it);
  compressed bodies get 415. Management paths get a JSON parser. Register a parser for
  each new path. `/i` has the ingest gate ahead of its parser (5e).
- **Management credentials** (`management.guard.ts`): `Authorization: Bearer` with
  either a workspace's API key or a dashboard token (below). Anything that starts with
  `hlk_` is checked as a key, everything else as a token.
- **Logging:** never log ingest URLs (they contain the token) or raw database errors
  (Drizzle's message includes query parameters).
- **Management API:** `POST`/`GET` on `/sources`, `/destinations`, `/routes`, plus
  `PUT /sources/:id/signing-secret` and `DELETE /routes/:id`. The workspace comes from the
  credential, and requests cannot name one. Responses never include stored secrets,
  ciphertext or token hashes. A destination's generated secret is returned once.
- **Ingest tokens** are 32 random bytes, stored as SHA-256. Ingest URLs are built from
  `PUBLIC_BASE_URL`, never from the `Host` header. No token recovery or rotation yet.
- **Destination URL rules** (`@hookline/shared/destinations`, used at creation and at
  delivery): `https` only unless `NODE_ENV` is exactly `development`; private and
  reserved IP literals, local hostnames and embedded credentials are rejected. **The
  URL check alone is not SSRF protection:** it resolves no DNS.
- **Delivery-loop protection:** a destination whose hostname equals that of
  `PUBLIC_BASE_URL` is rejected, whatever the port. Other names or addresses of
  Hookline's host are not detected.
- **Local test receivers:** `DELIVERY_ALLOWED_PRIVATE_TARGETS` lists exact loopback
  `ip:port` pairs. The API and worker refuse to start if it is set unless `NODE_ENV` is
  `development` or `test`. A listed target must be written in the URL as that IP
  literal, may use http, and may share Hookline's hostname only on a different port.
  Addresses that come from DNS never get this exception.
- **Ingest responses:** unknown token 404; no secret or bad signature 401; signed but
  no event ID or type 400; new and duplicate events both 200 (`duplicate: true`);
  database failure 5xx. An event with no routes is still stored. A redelivery never
  adds deliveries for routes created later. The insert relies on `read committed`.
- **Provider event ID and type:** Stripe uses `id` and `type` in the body; GitHub uses
  the `X-GitHub-Delivery` and `X-GitHub-Event` headers.
- **Stored event headers:** all except `authorization`, `proxy-authorization`, `cookie`.
- **Raw body** is stored as `bytea`, byte for byte. Never re-serialize it.
- **Ingest tokens** are stored only as hashes. The full URL is shown once, at creation.
- **Queue** (`packages/queue`, separate from `shared` so that the web app and SDK do not
  get BullMQ): the `jobId` is `<deliveryId>_<attemptCount>`. BullMQ rejects `:` in
  custom IDs. It ignores an add while a job with that ID exists in any state, so
  duplicate enqueues collapse, jobs use `removeOnComplete` and `removeOnFail`, and a
  running job can add only the **next** ID. BullMQ retries are off. Postgres decides
  what is due.
- **Enqueueing never blocks:** `queue.add` stays pending while Redis is unreachable, so
  it is skipped unless the connection is ready, and abandoned after 250 ms.
- **Scheduling:** after a failure commits, the worker adds the next ID with the
  remaining delay plus 500 ms. The **sweeper** (in every worker, every 5 s) covers
  lost adds, a wiped Redis, crashed workers, probes and recovery.
- **Ingest** enqueues after its commit, in parallel, and answers 200 even if that fails.
- **Worker:** 20 concurrent jobs and up to 20 database connections.

## Phase 5 decisions (multi-tenancy and auth)

Approved design. Built in this order, each merged before the next starts: **5a**
workspace columns, scoping and isolation tests; **5b** Better Auth and the
dashboard-to-API token; **5c** API keys; **5e** rate limits, quotas, fair sweeping and
the token lookup before the body. **5d, the audit log, is optional and left for later.**

- **Sign-in (5b, built):** Better Auth 1.7.28 with GitHub only, in Next.js. Its
  defaults are not safe enough; in a trial they linked a second GitHub account to a user
  by email, accepted an unverified email, and an allow-list hook on `account.create`
  still left a signed-in user. So (`lib/auth-server.ts`, tested with the real library
  and tables against a fake GitHub in `auth-flow.test.ts`):
  - A gate wraps GitHub's `getUserInfo`: numeric ID in `ALLOWED_GITHUB_IDS` and a
    verified email. A refused sign-in writes no user, account or session.
  - `disableImplicitLinking`. A second GitHub account with the same email is refused.
  - Only `GET /api/auth/callback/github` is served over HTTP; sign-in and sign-out are
    Server Actions. A test fails if another route file appears.
  - Every session check also checks the allow list, because Better Auth does not after
    sign-in. Sessions are in the database: 24 hours, no cookie cache, no renewal (the
    default one-day update age would not renew them either; `disableSessionRefresh` is a
    second guard, which no test can tell apart). Sign-out deletes the row.
  - GitHub tokens are not stored: hooks null them and `updateAccountOnSignIn` is off.
    `encryptOAuthTokens` stays on in case a new version stores one.
  - The cookie is `HttpOnly`, `SameSite=Lax` (the return from GitHub is cross-site),
    and `Secure` with the `__Secure-` prefix except under `next dev`. It is no longer
    `__Host-`.
  - Telemetry is off. Only log messages are printed, never their details.
- **Auth database:** tables `users`, `sessions`, `accounts`, `verifications` in the
  `auth` schema, written by hand (`packages/db/src/schema/auth.ts`); an upgrade of
  Better Auth needs a comparison with its schema. Migration 0010 makes the group role
  `hookline_auth` (no login) with rights on those four tables only.
  `pnpm db:auth-login` makes the login named in `AUTH_DATABASE_URL` a member. The
  dashboard refuses to start if its login can read or change any table in `public` or
  `drizzle`. The dashboard imports `@hookline/db/auth` and no other database code.
- **Workspaces (5b, built):** `workspace_members` with the one role `owner`; one
  workspace per user and one owner per workspace (database constraints). The API makes it
  in `POST /dashboard/workspace`, which takes no input: it reads the user's GitHub ID
  from `auth.accounts` itself, under a per-user advisory lock. The default workspace
  goes only to `DEFAULT_WORKSPACE_OWNER_GITHUB_ID`, never to whoever signs in first;
  unset, nobody gets it. **Set it before that user's first sign-in:** afterwards they
  keep the workspace that they were given. No organization plugin.
- **Dashboard to API (5b, built):** an Ed25519 token (`@hookline/shared/dashboard-token`,
  `jose`), at most 60 seconds, 5 seconds of clock tolerance, signed anew for each
  request. Two audiences: `hookline-api` names a user and workspace;
  `hookline-api:onboarding` names a user only and works only on
  `POST /dashboard/workspace`. The API holds only the public key
  (`DASHBOARD_TOKEN_PUBLIC_KEY`; unset, no token is accepted) and checks membership in
  the database on every request. It does not know the allow list or the session. A token
  is not single-use. `pnpm auth:keys` prints new keys.
- **API keys (5c, built):** our own table `api_keys`. A key is `hlk_` and 32 random
  bytes; only its SHA-256 is stored, plus the first 12 characters for display. It is
  returned once, by the creation. It acts in one workspace and has a name and a creator
  (null for the local command; set to null if the user is deleted, and the key keeps
  working). No expiry and no scopes. Revoking keeps the row, applies from the next
  request, and repeating it keeps the first time. Every request looks the key up.
  `last_used_at` is written at most once a minute, so it can be that far behind.
  - Routes: `POST`/`GET /api-keys` and `POST /api-keys/:id/revoke`.
  - **A key cannot create or revoke keys:** `SignedInUserGuard` answers 403 before any
    lookup, whether or not the ID exists. A key can list its workspace's keys.
  - `pnpm api-key:create --name <name> [--workspace <id>]` makes a key for scripts with
    direct database access (`DATABASE_URL`). Without `--workspace`, the default one.
  - `ADMIN_API_KEY` is gone. A line left in `.env` is ignored.
  - `tenant-isolation.test.ts` attacks every route with a key and with a member's
    token, and calls every route with each kind of credential, including refused ones.
- **Rate limits (5e, built):** token buckets (`packages/limits`), counted by one Lua
  script in Redis with Redis's clock. If Redis is not ready, errors or takes over
  200 ms, the process counts in memory (at most 10,000 buckets, least recently used
  dropped), so nothing fails because of Redis and limits are weaker. The numbers are
  **starting points, not tuned**:
  - Unknown ingest tokens 30 a minute per address; ingest 50 a second, burst 200, per
    workspace (`INGEST_RATE_PER_SECOND`, `INGEST_BURST`); refused API keys 30 a minute
    per address; API requests 600 a minute per workspace.
  - **Keys and users have separate request budgets**, so that a key that floods cannot
    keep the owner from revoking it. `POST /dashboard/workspace` is not limited.
  - **Address limits only ever refuse what has already failed** (5f): a request with a
    token that no source has, or a key that is not accepted, gets 429 instead of 404 or
    401 once its address is over the limit. A real token or key is never held back,
    because many customers of one provider share addresses. So **these limits save no
    database lookups** and are not flood protection: only a lookup shows that a value is
    unknown.
  - **Unknown ingest tokens are remembered** (`ingest/unknown-tokens.ts`): hashes only,
    in each API process, 60 s (use does not extend it), at most 10,000, least recently
    used first out. A failed lookup is not remembered. A token that is not 43 base64url
    characters is refused without a lookup. Both help only with repeats and junk: each
    new well-formed token costs a lookup. Keys are not remembered.
  - An address is `request.ip`; IPv6 counts per /64. `TRUSTED_PROXY_HOPS` (default 0)
    is the only way `X-Forwarded-For` is believed.
  - Sign-in start and GitHub's callback, in the dashboard (`lib/sign-in-limit.ts`): 60 a
    minute each, shared by everyone, or with a trusted proxy 10 a minute per address.
    The dashboard now gets `REDIS_URL`.
  - 429 has `Retry-After`. The dashboard reports it as "nothing was changed".
- **Ingest order (5e, built):** `ingest/ingest-gate.ts` runs before the body parser:
  declared `Content-Length` over the limit (413), the token (unknown: 404, or 429 over
  the address's limit), the workspace's limit (429), then the body, then the
  signature. A refusal answers without reading the body and closes the connection. A
  request without `Content-Length` is cut off by the parser. Tests send headers with no
  body to pin this down. The gate runs outside Nest, so it handles its own errors and
  never logs a database message.
- **Quotas (5e, built):** 20 sources, 20 destinations and 10 unrevoked API keys per
  workspace (`QUOTAS`), also for `pnpm api-key:create`. A creation locks the workspace
  row (`FOR NO KEY UPDATE`) before counting. Over quota is 409. Rows from before are
  left as they are.
- **Fairness (5e, built):** a workspace has at most 10 attempts in progress over all
  workers (`WORKSPACE_LIMIT`), probes included. The sweeper and the follow-up offer a
  workspace no more than its free slots, and order offers so that every workspace's
  first comes before any workspace's second.
  - **The count is exact, under a per-workspace advisory lock.** The claim counts without
    the lock first, so a full workspace's jobs are dropped without waiting, then locks
    and counts again. This **reverses the approved unlocked count:** with jobs of mixed
    destinations queued first, one workspace then held the quiet one up in 6 of 6 test
    runs, and in a load run reached 20 attempts, a whole worker. Lock order: delivery,
    workspace, circuit.
  - **A claim waits for that lock as long as it takes.**
  - **What the test proves** (`fairness.test.ts`): with its jobs queued first, a noisy
    workspace whose receiver never answers holds exactly 10 of a worker's 20 places and
    another workspace's deliveries get through. **It does not bound how long they
    wait:** see the starvation limit under Known limits.
  - **How 5f measured** (`apps/worker/src/testing/measure-fairness.ts`, run by hand):
    one worker, a noisy workspace with 200,000 due over 20 destinations and a 500 ms
    receiver, jobs put straight into the queue, Docker Desktop on Windows. Medians of 5
    runs, with the range where given. Throughput is over each run's first 30 s. "Now" is
    the shipped behavior. Nothing was measured on Linux, on other hardware, with several
    workers or through HTTP ingest.
  - **Tried and not shipped: not waiting for the lock**
    (`pg_try_advisory_xact_lock`; a claim that did not get it was skipped). **Much
    fairer, but 55 to 70% lower noisy throughput.** All runs of "now" were made first,
    then all of these.

    | Noisy jobs ahead | Wait | Quiet's 5 delivered, s | Noisy delivered/s | Claims/s | Lock waiters, mean |
    | --- | --- | --- | --- | --- | --- |
    | 0 | now | 1.2 (0.9-1.8) | 11.7 | 12.1 | 7.6 |
    | | none | 1.8 (1.1-2.9) | 5.3 | 5.7 | 0 |
    | 1,000 | now | 45.6 (33.2-56.4) | 14.2 | 14.5 | 9.6 |
    | | none | 12.1 (10.0-14.8) | 5.4 | 5.7 | 0 |
    | 10,000 | now | over 400 in all 5 | 14.0 | 14.3 | 9.6 |
    | | none | 101.6 (91.2-108.4) | 4.3 | 4.4 | 0 |

  - **Tried and not shipped: waiting at most 250 ms** (`lock_timeout` on that lock; a
    claim that gave up was skipped). **A modest gain in delay, for 8 to 21% lower
    throughput, by a mechanism that is not explained:** it barely lowered the lock
    waiters. The runs alternated with those of "now", except "now" with 10,000, which
    are the runs above. "Alone" has no quiet workspace: a lone busy workspace lost
    throughput too. 100 ms was measured beside it.

    | Case | Wait | Quiet's 5 delivered, s | Noisy delivered/s | Claims/s | Lock waiters, mean |
    | --- | --- | --- | --- | --- | --- |
    | 0 ahead | now | 1.3 (1.2-1.6) | 13.7 | 14.1 | 3.8 |
    | | 250 ms | 1.3 (1.2-2.0) | 12.6 | 13.0 | 2.9 |
    | | 100 ms | 1.4 (0.9-2.4) | 11.1 | 11.5 | 1.4 |
    | 1,000 ahead | now | 42.8 (33.9-146.3) | 13.5 | 13.8 | 9.6 |
    | | 250 ms | 30.1 (26.7-34.9) | 12.1 | 12.5 | 8.9 |
    | | 100 ms | 20.2 (17.8-22.1) | 7.2 | 7.6 | 4.4 |
    | 10,000 ahead | now | over 400 in all 5 | 14.0 | 14.3 | 9.6 |
    | | 250 ms | 268.2 (266.4-268.7) | 11.0 | 11.3 | 9.0 |
    | | 100 ms (4 runs) | 153.3 (147.8-156.0) | 6.1 | 6.4 | 6.6 |
    | Alone, 0 ahead | now | | 13.5 | 13.8 | 7.5 |
    | | 250 ms | | 11.8 | 12.1 | 4.3 |
    | | 100 ms | | 11.0 | 11.3 | 1.5 |
    | Alone, 1,000 ahead | now | | 13.7 | 14.0 | 9.7 |
    | | 250 ms | | 12.3 | 12.6 | 8.9 |
    | | 100 ms (4 runs) | | 9.6 | 9.8 | 4.3 |

    The two missing 100 ms runs stopped during setup, when the script could not queue a
    job.
  - **Earlier (5e), one run each, with no lock:** 25.6 s behind 1,000 and 248 s behind
    10,000, with up to 20 noisy attempts at once.
  - **Sweep query, measured** with 200,000 due, median of 7, old then new: one workspace
    with 20 destinations 7.7 and 9.4 ms; one with 300 destinations (over the quota) 51
    and 48 ms, quiet offered 0 then 5 of 5; 200 workspaces with 10 destinations each **77
    and 254 ms**, quiet offered 0 then 4 of 5. The last is well over the 50 ms rule.
  - **The sweep runs with JIT off, in its own transaction only** (5f, `sweepOffers`).
    In one plan, compiling took 102 of 238 ms. With 200 workspaces of 10 destinations
    and 100 due each, the finished sweep took a median 163 ms against 288 ms with JIT on
    (10 alternating samples each; timings on this machine vary widely). **Still over
    50 ms, and accepted:** see Known limits. Splitting the sweep into batches of 50
    workspaces measured 41 ms for the slowest query, and was not built.
  - **The lease counts read the clock once, as `(SELECT clock_timestamp())`.** A bare
    call cannot search an index. Before 5e each claim read the destination's whole
    backlog (about 5 ms against 0.2 ms at 10,000 rows).
- **No row-level security** in Phase 5. The local role is a superuser, which it would
  not restrict.

## Dashboard decisions (Phase 4)

- **Delivery in three PRs**, each merged before the next starts: **4a** setup, tooling,
  supply-chain setting, login and layout; **4b** read pages; **4c** actions and
  Playwright tests, which run **axe-core** on the main pages and fail on CSP
  violations.
- **Design system:** shadcn preset `b1ZzraCbA` (`base-mira`: Base UI, neutral with
  blue, Tabler icons, Geist from the `geist` package). **Light by default**, with a
  toggle to dark; the system setting is not followed. Add components only when needed:
  `pnpm dlx shadcn@4.23.0 add <name> --cwd apps/web`, and review the diff, because the
  lockfile does not pin component source. On Windows this needs
  `pnpm --config.node-linker=hoisted dlx`.
- **Never run `shadcn init --template`.** It creates a nested workspace with its own
  lockfile and its own pre-approved install scripts. The `shadcn` package was ejected:
  its CSS is in `app/globals.css` and it is not a dependency.
- **Only the Next.js server calls the API** (Server Components and Server Actions).
  The token key never reaches the browser, and the API needs no CORS. No API changes,
  copied columns or new indexes are planned for the dashboard.
- **API types:** response schemas in `@hookline/shared/api`, which the dashboard
  validates against. `api-contract.test.ts` checks real responses against them,
  including that no field is dropped, and compares their value lists with the database
  enums. The dashboard imports no database code.
- **Reads** go through `lib/api.ts` only. Its one `read` function requires a session,
  and an ID from the address bar must be a UUID before it becomes part of an API path.
  The client never follows redirects, times out after 10 s and logs only the path and
  the kind of problem. `HOOKLINE_API_URL` must be https, or http on loopback.
- **States:** one `loading.tsx`, error and empty states in each page. Because pages
  stream, a "Not found" page has status 200.
- **Links never prefetch** (`prefetch={false}`, enforced by a test). Each refresh
  would otherwise fetch every visible link again: about 48 extra requests in 11 s on
  the delivery list.
- **Times are UTC**, in tables and in the date filters.
- **Login:** GitHub, since 5b (see Phase 5 decisions). `lib/api-access.ts` turns the
  session into a token for the API. The CSP's `form-action` also allows
  `https://github.com`, where the sign-in form's answer redirects. The login page shows
  its own error text, never the one in the address.
- **Every page and every Server Action calls `requireSession`.** A layout or the proxy
  protects neither. The proxy only redirects GET and HEAD that have no session cookie,
  without judging the cookie, as a convenience. A test
  reads each page's source for the call; actions need their own tests.
- **Security headers** come from `proxy.ts`: a nonce-based CSP (set on the request too,
  where Next.js reads the nonce), no framing, `nosniff`, `no-store`, and
  `Referrer-Policy: same-origin`. Not `no-referrer`, which by the Fetch standard also
  makes a form posted without JavaScript send `Origin: null`, and Server Actions check
  `Origin`. `style-src-attr 'unsafe-inline'` is needed by the UI components.
- **Nothing may create a script or style element in the browser with a nonce.** After a
  client navigation, React holds the new request's nonce while the document's policy
  keeps the first one. This is why `next-themes` has no `disableTransitionOnChange`.
- **Next.js 16.4.6 ships no CSP guide** in its bundled docs. The nonce handling was
  checked in its source and against the online guide.
- **Pages (4b, 4c):** overview (counts of deliveries *created* in 24 h, not a backlog),
  events, deliveries (the dead-letter queue is a filter), destinations, sources,
  routes. No charts, edits, deletes of sources or destinations, secret rotation or
  event replay. Filters and cursors live in the URL, with no totals. The newest page
  refreshes every 5 s while it shows pending deliveries, the overview every 30 s, and
  neither while hidden. A pending delivery's detail page also refreshes. **Event pages
  do not:** each refresh would fetch a body of up to 5 MiB. Coming back to a hidden tab
  refreshes once at once.
- **Untrusted data** (payloads, headers, response snippets) is shown as text only, with
  no automatic links. Signature headers (names containing `signature`) are hidden until
  clicked, though the page already holds them. Control, invisible and text-reordering
  characters are shown as codes. At most 256 KiB of a body is shown, cut on the server.
  Formatted JSON only adds whitespace (no parse and re-serialize, so numbers and
  repeated keys survive), and is skipped beyond 64 levels or 1 MiB of output.
- **One-time secrets** (ingest URL, destination secret) appear only in the action's
  result and the form's state: never in URLs, cookies, browser storage or logs. The
  create button is off while one is on screen. Leaving or reloading the page loses it,
  and nothing warns before that. Forms say `method="post"`, so that a submit before
  React loads cannot put a secret in the address.
- **Actions** are all in `lib/actions.ts`. Each requires a session first, checks its
  arguments, and returns only what the page shows. Single replay sends
  `expectedAttemptCount` and asks no confirmation. Bulk replay takes **every** filter
  of the dead-letter queue (at least one, besides the status), previews with a dry run,
  asks, and sends the previewed `deadBefore` with a limit of 1,000. Pause, resume and
  route deletion ask first. Creating a route and setting a source's signing secret are
  included. A lost or unreadable answer is reported as "may or may not have happened".
- **`logging.serverFunctions: false`** in `next.config.ts`: `next dev` otherwise prints
  every action's arguments, which include signing secrets. A test checks the setting.
  (The login action takes `FormData`, which that logger prints as `{}`.)
- **Nothing in the browser may load zod:** it tries `eval` when it loads, which the
  policy blocks and reports. Client components take constants from
  `@hookline/shared/values` and only types from modules that use zod.
- **Browser tests** (`e2e/`, `pnpm test:e2e`, in CI): Playwright with the headless
  Chromium shell, against the built dashboard and a real API and worker on a throwaway
  database (`apps/api/src/testing/e2e-stack.ts`). **Every test fails on a CSP violation
  or a page error.** axe-core checks WCAG 2.0 and 2.1 A and AA on the main pages in
  both themes, on the dialogs and on the one-time values. This replaces the missing
  accessibility lint only in part: automated rules do not find every problem.
- **Two preset colors were changed** to reach 4.5:1: the light `--destructive` token is
  darker, and the primary button darkens on hover instead of fading.
- **Local:** port 3001 on `127.0.0.1`. `apps/web/scripts/next.mjs` gives the dashboard
  only its own variables from `.env`.
- **Tooling:** the web app extends the shared TypeScript base with bundler resolution,
  so its imports use `@/` or extensionless paths. ESLint adds the Next.js and React
  hooks plugins, not `eslint-config-next` (no ESLint 10 support in some of what it
  brings), so there is **no accessibility lint**.
- **`minimumReleaseAge: 1440`** is set explicitly, which makes pnpm refuse newer
  versions instead of adding an exclusion.

## Phase 6 decisions (local run)

**Hosting is cancelled.** Do not build hosting, any cloud provider or Cloudflare setup,
infrastructure as code, backups to object storage, or a public demo mode (demo
sessions, sandbox workspaces, a demo worker or a demo receiver hostname). An earlier
hosted design was proposed and never built.

The goal: someone who clones the repository sees Hookline work within a few minutes,
and the README shows why it can be relied on. Three parts, in small PRs:

- **6a, one-command local run:** `docker compose up` starts Postgres, Redis, the API,
  the worker and the dashboard; local secrets come from a script; seed data; a local
  sink that can be made to fail; sign-in that works locally; checked from a clean clone.
- **6b, proof:** a local chaos test against the production images, numbers measured on
  a stated machine, an architecture diagram, how reliability works, and known limits.
- **6c, public-ready:** a secret scan of the whole history, a review for anything
  private, a LICENSE (ask which), and a contributing or security note. The owner makes
  the repository public, after reading the reports.

Built so far:

- **Images** (`Dockerfile`, targets `api`, `worker`, `web`, `tools`): Debian-based
  Node 24, production dependencies only, run as `node`, with no package manager. The
  dashboard uses Next.js's standalone output, only when `NEXT_STANDALONE=1`.
  `NODE_ENV=production` is set and **stays set**: local running must not weaken
  production defaults, and no image uses `development`.
- **`Images` workflow:** builds them for **linux/amd64 only** on every pull request and
  runs `scripts/smoke-images.mjs` against throwaway Postgres and Redis. It publishes
  nothing. arm64 is not built or tested: the lockfile has Linux arm64 variants of the
  native packages, which does not show that they run.
- **Cookies are host-only:** tests check that no cookie of sign-in or sign-out has a
  `Domain`, and that sampled API requests set none.
- **Local-only allowances** (`@hookline/shared/local-only`): the images refuse `http://`
  destinations, private targets and an `http://` API address, which a Compose setup
  needs. Two narrow settings, off by default and set by no image. Both take at most 5
  exact `name:port` entries with one-word names (no dots, IP literals, wildcards or
  `localhost`), **refuse to start unless the service's public address is on
  `localhost`, `127.0.0.1` or `[::1]`**, and log a loud warning at startup.
  - `LOCAL_ONLY_DELIVERY_HOSTS` (API, worker; guard `PUBLIC_BASE_URL`): `http` or
    `https` delivery to that name and port. Hookline's own service names and
    `metadata` are reserved. At delivery **every** resolved address must be private
    (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7` except `fd00:ec2::/32`) **and on
    a subnet that the worker is directly attached to**, so a name answered from
    elsewhere is refused. Pinning and the redirect rule are unchanged, and private IP
    literals stay blocked.
  - `LOCAL_ONLY_HTTP_API_HOSTS` (dashboard; guard `BETTER_AUTH_URL`): an `http://`
    `HOOKLINE_API_URL` with that name and port. **The name is not resolved or checked:**
    wherever it leads, the 60-second token goes there unencrypted.
  - The guard cannot stop someone who also gives a deployment a local public address.
  - `DELIVERY_ALLOWED_PRIVATE_TARGETS` is unchanged, for `pnpm dev`.
- **Local-only dev login** (`LOCAL_ONLY_DEV_LOGIN=enabled`, off by default, set by no
  image; any other non-empty value stops startup): sign-in without a password.
  - Guard: `BETTER_AUTH_URL` must be local, or the dashboard does not start. It warns
    loudly. While on, the GitHub settings may all be empty (no GitHub button); a partial
    set stops startup. GitHub sign-in is otherwise unchanged.
  - One fixed user (`LOCAL_DEV_USER`) whose one account is `local-dev`, owner of a
    separate "Local demo" workspace. Only `pnpm db:seed-dev-user` creates them (it needs
    the setting and a local `PUBLIC_BASE_URL`). The sign-in takes no input and creates
    no user or account; a missing user fails. The API is unchanged.
  - A Better Auth plugin, added only while on, called by a Server Action. No new route
    file. The existing sign-in rate limit applies.
  - **Request checks** (`lib/local-dev-request.ts`), in the action and in the plugin,
    refusing everything while off: `Host` local (`localhost`, `127.0.0.1`, `[::1]`, any
    port); every host in `X-Forwarded-Host`, `X-Original-Host`, `X-Host`,
    `X-Forwarded-Server` and `Forwarded` local; `Origin` equal to
    `BETTER_AUTH_URL`'s. The action's check and the plugin's are the same function, so a
    test cannot tell whether the action alone skipped it.
  - **Allow-list exception**, on every session check, only if the setting is on, the user
    is the fixed ID **and** it has exactly its own account. Turning the setting off ends
    those sessions.
  - **Two `Host` headers:** Node's server keeps the first and drops the rest, so the
    check judges the first alone. A public one first is refused; a local one first is
    accepted whatever follows (`e2e/local-dev-login.spec.ts` records both). A proxy
    that read the other one would disagree, which the loopback-only port rules out.
  - **The action and the plugin each run the check**, and tests keep either copy from
    being the only one that works (`signInLocalDevWith` against a fake plugin).
  - **The header checks are not network protection:** callers choose their headers.
    Publish the dashboard on `127.0.0.1` only. `scripts/compose.test.ts` fails for any
    published Compose port that is not bound to `127.0.0.1` or `[::1]`.
- **Compose** (6a): `compose.yaml` is the **strict base**: Postgres 18, Redis 8
  (`noeviction`, `appendonly yes`), the one-off `migrate` and `auth-login` jobs, and the
  API, worker and dashboard from the production images, with no `LOCAL_ONLY_` setting
  and no `NODE_ENV`. Alone it will not run the dashboard (it refuses `http://api:3000`)
  or deliver to a Compose name: that is the point. `compose.override.yaml`, which
  `docker compose up` loads by itself, adds the **sink**, the `seed-dev-user` job, and
  `LOCAL_ONLY_DELIVERY_HOSTS=sink:4000` (API, worker), `LOCAL_ONLY_HTTP_API_HOSTS=api:3000`
  and `LOCAL_ONLY_DEV_LOGIN=enabled` (dashboard). `docker compose up -d --wait postgres
  redis` starts only the shared services, for `pnpm dev:*`.
  - **Ports**, all on `127.0.0.1`: 3000 API, 3001 dashboard, 4001 sink control,
    `POSTGRES_PORT` (5432), `REDIS_PORT` (6379). The sink's delivery port 4000 is not
    published. The three app ports are fixed, because the dashboard checks `Origin`.
  - **Secrets:** `node scripts/local-secrets.mjs` writes one file per service in
    `.local/` (git- and Docker-ignored; `required: false` in Compose, so the shared
    services start without them). Each service gets only its own variables. It prints no
    value, changes nothing that exists, and `--force` replaces all (stored signing secrets
    then cannot be read). Postgres keeps the local login from `.env` or the default
    `hookline`, as in development: it is reachable from this machine only.
  - **Sink** (`scripts/sink.mjs`, image target `sink`): takes deliveries on 4000, answers
    200 or 500 by a switch, keeps the last 100. The control port (4001) answers only a
    loopback `Host` plus the header `x-hookline-sink: control`, and sends no CORS header.
    `pnpm sink fail | succeed | reset | state`.
  - **Demo data** (`seed-demo` job; `pnpm db:seed-demo`, `packages/db/src/seed-demo.ts`):
    two sources (GitHub, Stripe), two destinations (`/hook` and `/fail` on the sink), three
    routes and seven signed events in the "Local demo" workspace. It goes through the real
    API with a key made for the run and **revoked at the end, also on failure**; the key
    is sent only to `localhost`, `127.0.0.1`, `[::1]` or `api` (`SEED_API_URL`). It
    prints no key, signing secret or ingest URL. Safe to repeat (skips if the demo sources
    exist). The sink answers 500 on `/fail` whatever its switch says, so retries and the
    breaker show without touching anything; the dead-letter queue needs 12 failed
    attempts, about 17 to 34 hours, so it is empty at first.
  - **Tried by hand** (images built here, stack up, Windows with Docker Desktop):
    delivery to the sink 200; destinations at `postgres:5432`, `redis:6379` and
    `api:3000` refused at creation (400, reserved names); with the sink failing, a
    delivery stayed `pending` and was `delivered` after the switch; sign-in as the local
    developer in a browser worked. Not yet from a clean clone, and no CI job runs it.
  - The old `docker-compose.yml` is gone (replaced by these). Recreating a development
    Redis from the old file adds the append-only file; an old RDB is not read by it, and
    the sweeper rebuilds the queue from Postgres.

## Known limits

- **Local use only.** Nothing has been run or tested as a public service.
- **One `.env` locally:** the API's process loads the whole file, so it also holds the
  token's private key, the GitHub client secret and the auth database URL, though it uses
  none of them. Anyone who deploys must give each service only its own variables.
- **The dashboard can act as any member:** whoever holds the private key can sign a token
  for any user. Whoever can read `auth.sessions` can use those sessions: the tokens are
  stored as they are (the cookie also needs `BETTER_AUTH_SECRET` for its signature).
- **Automated sign-in tests use a fake GitHub.** One sign-in with real GitHub worked
  after 5b (default workspace, no stored GitHub tokens, 24 hour session). Sign-out and
  refusals have not been tried with real GitHub.
- **API keys never expire** and can do everything in their workspace except create and
  revoke keys. A leaked one works until someone revokes it. A request already accepted
  finishes. There is no limit on the number of keys.
- **No way to invite, remove or move a user.** Removing an ID from `ALLOWED_GITHUB_IDS`
  (and restarting the dashboard) ends its access; its rows stay.
- **The dashboard reads whole lists** of sources and destinations for names and filter
  choices; the API does not paginate them.
- **An event page transfers the whole body** from the API to the dashboard's server,
  which then cuts it. The API has no way to ask for part of it.
- **An event's page links at most 100 deliveries**, and deliveries cannot be filtered by
  event.
- **One limit for all destinations:** 5 in progress, not configurable per destination.
  Claims for one destination are serialized on its circuit row; the cost at scale is
  not measured.
- **The breaker needs consecutive failures.** A destination that fails often but not 5
  times in a row never opens, and a quiet one may not within the 10 minute gap.
- **Expiry can drop unsent deliveries:** after a worker outage longer than 72 h, overdue
  deliveries expire before they are sent. Replay recovers them. A pause does not do
  this: resume restarts the window.
- **Expiry scans past old paused backlogs:** with 200,000 overdue deliveries on a paused
  destination, one pass took about 320 to 350 ms (2.9 ms when nothing is old). Old
  deliveries of a resumed destination are scanned past in the same way until they are
  sent or their new window ends; that case was not measured. No index was added: see the
  pre-deploy checklist.
- **Reads still over 50 ms** (5a, planner statistics resampled five times): unfiltered
  7 day stats (about 150 to 190 ms for the large workspace, 52 to 60 ms for the medium
  one); a source filter with `status=dead` in the medium workspace (67 to 88 ms,
  because `deliveries` has no source column); a bulk replay preview by event type in
  the large one (54 to 84 ms). The sweeper's query varies around 50 ms (38 to 66 ms).
  No index was added for these.
- **Sweep cap:** with more than 1,000 workspaces that have work, one sweep cannot offer
  each of them something. Those with the oldest due delivery go first.
- **No real `SIGTERM` on Windows.** The signal test runs on Linux only.
- **One missing workspace filter would leak rows.** The database refuses rows that
  cross workspaces, but without row-level security it does not restrict reads.
- **A large backlog of one workspace starves the others.** The job queue is first in,
  first out, and fair offers and the cap of 10 do not reorder jobs already in Redis.
  With 10,000 of a busy workspace's jobs queued, another workspace's 5 deliveries **did
  not get through within 400 s** in any of 5 runs; behind 1,000 they took about 43 to
  46 s. The cap keeps half of one worker's places free of a single noisy workspace, but
  that does not help a job that waits behind the queue. Ingest limits only bound how
  fast such a queue grows. Measured on one local machine (see Fairness).
- **One workspace's claim rate is limited by its lock:** about 12 to 15 claims a second
  here, **below its ingest limit of 50**, so under sustained full ingest its backlog
  would grow. Several workers were not measured.
- **Future work: a fair queue.** Bound how many jobs each workspace may have queued or
  running (for example with a marker per job in Redis, checked by ingest and the
  sweeper), and leave the rest in Postgres for the sweeper and a per-workspace
  follow-up. Delayed retries would have to go through the same check. It was designed
  in outline in 5f. **It has not been built or measured**, and two or more busy
  workspaces could still fill a worker.
- **The sweep is over the 50 ms rule with many busy workspaces:** about 163 ms with 200
  workspaces that each have 10 backlogged destinations. It runs every 5 s in each
  worker and holds one connection while it does. The cost grows with the number of
  destinations that have work. Not measured above 2,000 destinations, or on Linux.
- **The API does not protect itself from a flood of made-up tokens or keys.** Each new
  one costs a database lookup, whatever the limit answers. What such a lookup costs
  under load has not been measured.
- **A shared sign-in limit lets a stranger block sign-in** while no proxy is trusted.
- **Quotas cannot be freed:** sources and destinations cannot be deleted, so a workspace
  at 20 stays there.
- **The workspace migration rewrites every event and delivery** in one transaction. Stop
  the API and the worker first.
- **GitHub replay protection is limited.** GitHub signs the body only: there is no
  signed timestamp, and the `X-GitHub-Delivery` header used for dedupe is unsigned. A
  captured request with a changed header is accepted as a new event. There is
  deliberately **no body-hash dedupe**, which could drop real events that have
  identical bodies.

## Phases

| Phase | Scope                                                       |
| ----- | ----------------------------------------------------------- |
| 0     | Setup (done)                                                |
| 1     | Ingest: Stripe and GitHub signatures, dedupe (done)         |
| 2     | Deliver: worker, backoff, sweeper (done)                    |
| 3     | Recover: 3a replay, reads; 3b breaker (done)                |
| 4     | Dashboard: 4a login; 4b reads; 4c actions (done)            |
| 5     | Multi-tenancy: 5a, 5b, 5c, 5e (done); 5d optional, later    |
| 6     | 6a local run (**current**); 6b proof; 6c public-ready       |

**Do not build ahead of the current phase.** SSRF blocking (rule 4) must be in place
before the Phase 2 worker sends its first request. Secret encryption (rule 5) must be
in place before anything writes a secret.

## Pre-deploy checklist: only if someone deploys this

**This is not work to do.** Hookline is not hosted. The list records what would have to
be done before anyone made it reachable from the public internet.

- [x] **Do not deploy before Phase 5e:** built. The other items here still apply.
- [x] **Ingest rate limiting:** per workspace, and per address for unknown tokens.
- [x] **Sign-in rate limiting:** shared by everyone unless a proxy is trusted.
- [ ] **Fairness through the queue:** a known limit since 5f. Before real
  outside users, run `measure-fairness.ts` on the deployment's hardware and decide
  whether the delay and the claim rate are acceptable.
- [ ] **Flood protection in front of the API.** A proxy, load balancer or firewall must
  limit request rates before they reach Hookline. The API's own address limits save no
  database work. It must not block a provider's shared addresses for one bad URL.
- [ ] **Address-based limits need a real client address.** Set `TRUSTED_PROXY_HOPS` to
  match the deployment and check that no client can bypass the proxies.
- [ ] **Tune the limits** against real traffic, and check which providers retry a 429.
- [ ] **Dashboard deployment.** It is set up for loopback only. A deployment needs HTTPS
  (the session cookie is `Secure`), HSTS, a second GitHub OAuth App for its address, and
  separate variables for each service.
- [ ] **Expiry scan cost with an old backlog.** Each sweep of each worker scans past
  overdue deliveries that it must not expire (paused or recently resumed destinations):
  about 320 to 350 ms for 200,000 on a paused one. A partial index on pending
  `(destination_id, created_at)` might help. It is not measured and would add to the
  cost of every ingest. Measure it, then add it or accept the cost explicitly.
- [x] **Reject by `Content-Length` and look up the token before buffering the body:**
  done in 5e. A caller with a real ingest URL can still make the API hold a body up to
  the limit, within the workspace's rate.
- [ ] **Slow request bodies** have no deadline of their own beyond Node's defaults.
- [x] **SSRF protection at delivery time:** done in Phase 2 (`safePost`): DNS is
  resolved and every address checked on each attempt, and the connection is pinned to
  what was checked. Not covered: other names or addresses of Hookline's own host, and
  restricting destination ports.
- [ ] **Unresolved `esbuild` audit advisory** (moderate,
  [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99)), reached
  through the `drizzle-kit` development dependency
  (`@esbuild-kit/esm-loader`). It concerns esbuild's development server, which the
  project's scripts do not start. Upgrade, override or accept it explicitly.

- [ ] **Retention for `delivery_attempts`.** The table grows without limit, and
  response snippets may contain sensitive data.
- [ ] **Index builds block writes.** The migrations create indexes without
  `CONCURRENTLY`, so building them on a large live table would block writes to it until
  each build finishes. How long has not been measured.

## Commands

pnpm is pinned in `package.json`. Run `corepack enable` once to put it on `PATH`.

```sh
cp .env.example .env
docker compose up -d --wait postgres redis   # the shared services, for pnpm dev:*
pnpm install
pnpm db:migrate
pnpm auth:keys      # prints secrets for .env; run it in your own terminal
pnpm db:auth-login  # makes the login in AUTH_DATABASE_URL
pnpm db:seed-dev-user  # only with LOCAL_ONLY_DEV_LOGIN=enabled
pnpm db:seed-demo  # fills the demo workspace; needs a running API and sink
node scripts/local-secrets.mjs  # once, then: docker compose up --build --wait
pnpm sink fail  # or succeed | reset | state: the local sink
pnpm api-key:create --name my-script  # a key for scripts; shown once
pnpm test            # builds first; needs Postgres and Redis; throwaway databases and keys
pnpm dev:api         # needs the API variables in .env, see .env.example
pnpm dev:worker      # also needs REDIS_URL
pnpm dev:web         # http://127.0.0.1:3001; needs the dashboard variables
pnpm build:web
pnpm test:e2e        # after typecheck and build:web; needs Postgres and Redis
pnpm typecheck       # builds all but apps/web, which it only type checks
pnpm lint
pnpm format:check
pnpm db:generate     # after a schema change
# after building the four images as hookline-<target>:<tag>:
node scripts/smoke-images.mjs <tag>
```

## Conventions

- Strict TypeScript, ESM everywhere (`NodeNext`; relative imports end in `.js`).
- TypeScript stays on 6.0 until `typescript-eslint` supports 7.
- Tests use Vitest. Database and queue tests run against real Postgres and Redis, not
  mocks.
- Never edit an applied migration. Add a new one.
- Small, reviewable commits.
