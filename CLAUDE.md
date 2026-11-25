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
| `apps/web`        | Next.js dashboard (Phase 4)          |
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
- **Delivery states:** `pending`, `delivered`, `dead`. A failed attempt leaves the
  delivery `pending` with a later `next_attempt_at`. A worker claims a delivery by
  setting `locked_until`, so the claim of a crashed worker expires.
- A pending delivery always has `next_attempt_at`. New deliveries use `now()`, so the
  sweeper recovers them if enqueueing fails after commit.
- **The guarantee is at-least-once.** A worker can crash after the destination accepts
  a request and before Postgres records it. Every outbound request carries the delivery
  ID, which stays the same across attempts, so the receiver can dedupe.
- **One delivery per event and destination** (unique constraint). `routes` must be
  unique on source and destination. Replay reuses the delivery row.
- **Raw body** is stored as `bytea`, byte for byte. Never re-serialize it.
- **Ingest tokens** are stored only as hashes. The full URL is shown once, at creation.
- **Queue:** the BullMQ `jobId` is the delivery ID, so duplicate enqueues collapse.
  BullMQ ignores an add while a job with that ID exists in any state, including
  completed and failed. So jobs must use `removeOnComplete: true` and
  `removeOnFail: true`, or retries and replay are silently dropped. An add made while
  the job is still active is also ignored, so a worker cannot schedule the next attempt
  under the same ID from inside the running job. Postgres decides what is due, not
  BullMQ job state or BullMQ retries.

## Known limits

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
| 1     | Ingest: Stripe and GitHub signatures, dedupe (**current**)  |
| 2     | Deliver: worker, backoff, sweeper                           |
| 3     | Recover: dead-letter queue, replay, circuit breaker         |
| 4     | Dashboard                                                   |
| 5     | Multi-tenancy                                               |
| 6     | Routing filters, SDK, AWS, chaos test, README               |

**Do not build ahead of the current phase.** SSRF blocking (rule 4) must be in place
before the Phase 2 worker sends its first request. Secret encryption (rule 5) must be
in place before anything writes a secret.

## Commands

pnpm is pinned in `package.json`. Run `corepack enable` once to put it on `PATH`.

```sh
cp .env.example .env
docker compose up -d --wait
pnpm install
pnpm db:migrate
pnpm test            # needs Postgres; uses throwaway databases
pnpm typecheck       # also the build
pnpm lint
pnpm format:check
pnpm db:generate     # after a schema change
```

## Conventions

- Strict TypeScript, ESM everywhere (`NodeNext`; relative imports end in `.js`).
- TypeScript stays on 6.0 until `typescript-eslint` supports 7.
- Tests use Vitest. Database tests run against real Postgres, not mocks.
- Never edit an applied migration. Add a new one.
- Small, reviewable commits.
