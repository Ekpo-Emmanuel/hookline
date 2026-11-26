# Hookline

Webhook infrastructure platform. It receives webhooks from services such as Stripe and
GitHub, stores them durably, and delivers them to a user's endpoints with retries,
replay and a dead-letter queue. It is a solo portfolio project that demonstrates
event-driven design, idempotency and fault tolerance. **Correctness matters more than
feature count.**

## Stack and layout

TypeScript, NestJS, Next.js (later), PostgreSQL with Drizzle ORM, Redis with BullMQ,
Docker Compose locally, AWS later. pnpm workspaces monorepo.

| Path              | Purpose                              |
| ----------------- | ------------------------------------ |
| `apps/api`        | NestJS: ingestion and management API |
| `apps/worker`     | NestJS: BullMQ delivery workers      |
| `apps/web`        | Next.js dashboard                    |
| `packages/queue`  | The BullMQ delivery queue            |
| `packages/db`     | Drizzle schema, client, migrations   |
| `packages/shared` | Types and signature helpers          |
| `packages/sdk`    | SDK (Phase 6)                        |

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
- **Workspace scope:** `sources` and `destinations` have `workspace_id`. `events` and
  `deliveries` inherit scope through `source_id`. One default workspace is seeded by a
  migration (`DEFAULT_WORKSPACE_ID`). API keys and per-tenant limits wait for Phase 5.
  `routes` carries `workspace_id` and enforces in the database that it links rows of
  one workspace.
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
- **Event-level replay** is deferred to Phase 6.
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
  while paused), oldest due first, at most 1000 per sweep.
- **Follow-up:** after an attempt ends, the worker enqueues what that destination has
  room for, so that a backlog does not wait for sweeps.
- **Read APIs:** `GET /events`, `/events/:id`, `/deliveries`, `/deliveries/:id`,
  `/deliveries/stats` (creation window, default 24 h, at most 7 days; not a backlog
  total). Event detail exposes headers and the raw body; lists do not.
  - **Keyset pagination** on (time, id), newest first, 50 by default, 100 at most, no
    totals. Cursors keep Postgres microseconds. Unknown query parameters are refused.
  - **Scope:** the admin guard supplies `workspaceId`; every management read and write
    takes it. Deliveries must match it through both the event's source and the
    destination.
- **Indexes are added only for a measured need** (a read over 50 ms on 600,000 rows).
  Ask before copying source or event columns onto `deliveries`.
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
  each new path. The size check runs before the token lookup.
- **Admin access** until Phase 5: `Authorization: Bearer <ADMIN_API_KEY>` (at least 32
  characters, constant-time compare).
- **Logging:** never log ingest URLs (they contain the token) or raw database errors
  (Drizzle's message includes query parameters).
- **Management API:** `POST`/`GET` on `/sources`, `/destinations`, `/routes`, plus
  `PUT /sources/:id/signing-secret` and `DELETE /routes/:id`. Everything uses the default
  workspace, and requests cannot name one. Responses never include stored secrets,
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
  `ADMIN_API_KEY` never reaches the browser, and the API needs no CORS. No API changes,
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
- **Login:** one shared `DASHBOARD_PASSWORD` (16 characters or more) and a cookie
  signed with `DASHBOARD_SESSION_SECRET`: `HttpOnly`, `SameSite=Strict`, 12 hours,
  `Secure` and `__Host-` except under `next dev`.
- **Every page and every Server Action calls `requireSession`.** A layout or the proxy
  protects neither. The proxy only redirects GET and HEAD as a convenience. A test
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

## Known limits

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
- **Delivery stats are slow without a destination filter:** a few hundred
  milliseconds on 600,000 rows, because they join every delivery in the window to its
  event and source.
- **Sweep cap:** many busy destinations still compete for the 1000 offers of a sweep.
- **No real `SIGTERM` on Windows.** The signal test runs on Linux only.
- **Cross-workspace deliveries:** `routes` cannot link rows of different workspaces,
  and ingest creates deliveries only from routes. Nothing in `deliveries` itself stops a
  manual insert that pairs an event and a destination from different workspaces.
  Closing this needs `workspace_id` on `events` and `deliveries`, which was rejected in
  favor of inheriting scope through `source_id`.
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
| 4     | Dashboard: 4a login; 4b reads; 4c (**current**)        |
| 5     | Multi-tenancy                                               |
| 6     | Routing filters, SDK, AWS, chaos test, README               |

**Do not build ahead of the current phase.** SSRF blocking (rule 4) must be in place
before the Phase 2 worker sends its first request. Secret encryption (rule 5) must be
in place before anything writes a secret.

## Before any public deploy

Every item must be done before Hookline is reachable from the public internet.

- [ ] **Ingest rate limiting.** `POST /i/:token` has none.
- [ ] **Dashboard login rate limiting.** Password guesses are not limited.
- [ ] **Dashboard deployment.** It is set up for loopback only. A deployment needs HTTPS
  (the session cookie is `Secure`), HSTS and a decision on sessions: there is one shared
  user, signing out does not revoke a copied cookie before its 12 hours end, and only
  changing `DASHBOARD_SESSION_SECRET` ends all sessions. Changing the password ends none.
- [ ] **Expiry scan cost with an old backlog.** Each sweep of each worker scans past
  overdue deliveries that it must not expire (paused or recently resumed destinations):
  about 320 to 350 ms for 200,000 on a paused one. A partial index on pending
  `(destination_id, created_at)` might help. It is not measured and would add to the
  cost of every ingest. Measure it, then add it or accept the cost explicitly.
- [ ] **Reject by `Content-Length` and look up the token before buffering the body.**
  Today the body is buffered, up to `INGEST_MAX_BODY_BYTES`, before the token lookup, so
  a caller without a valid token can make the API hold that much per request. The
  parser library (`raw-body` 3.0.2) already answers 413 before reading when the declared
  `Content-Length` exceeds the limit, but no test pins that down. A request without
  `Content-Length` is only cut off while it is being read. Doing the lookup first
  changes the current "size check runs before the token lookup" behavior.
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
docker compose up -d --wait
pnpm install
pnpm db:migrate
pnpm test            # builds first; needs Postgres and Redis; throwaway databases and keys
pnpm dev:api         # needs the API variables in .env, see .env.example
pnpm dev:worker      # also needs REDIS_URL
pnpm dev:web         # http://127.0.0.1:3001; needs the DASHBOARD_ variables
pnpm build:web
pnpm test:e2e        # after typecheck and build:web; needs Postgres and Redis
pnpm typecheck       # builds all but apps/web, which it only type checks
pnpm lint
pnpm format:check
pnpm db:generate     # after a schema change
```

## Conventions

- Strict TypeScript, ESM everywhere (`NodeNext`; relative imports end in `.js`).
- TypeScript stays on 6.0 until `typescript-eslint` supports 7.
- Tests use Vitest. Database and queue tests run against real Postgres and Redis, not
  mocks.
- Never edit an applied migration. Add a new one.
- Small, reviewable commits.
