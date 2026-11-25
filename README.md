# Hookline

Webhook infrastructure: receive webhooks, store them durably, and deliver them reliably.
Work in progress. Setup commands and design decisions are in [CLAUDE.md](CLAUDE.md).

Delivery is **at-least-once** and unordered. If you receive webhooks from Hookline, read
[docs/receiving-webhooks.md](docs/receiving-webhooks.md).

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

`POST /destinations/:id/pause` stops new attempts; `/resume` lifts the pause and closes
the circuit. At most 5 deliveries per destination are in progress at once.

### 72-hour expiry

**This is built and active.** A delivery that is still pending more than **72 hours**
after it was created, or last replayed, is marked **dead** with the reason `expired`.
It does not matter why it is pending: waiting behind an open circuit, waiting for a
retry, or never attempted. A failed probe does not use up the 12-attempt retry budget,
so this age limit is what stops deliveries to a broken destination from waiting forever.

- The worker's sweeper applies it, every 5 seconds, to at most 500 deliveries per sweep
  and worker, oldest first. A large backlog takes several sweeps.
- An attempt that is in progress is allowed to finish. If it fails, a later sweep
  expires the delivery.
- **Paused destinations are skipped.** The clock keeps running during a pause.
  **So if you resume after a delivery has passed 72 hours, the next sweep expires it, and
  it will usually not be sent first.** Replay it from the dead-letter queue to send it.
- **The same applies after an outage of Hookline itself.** If no worker runs for a long
  time, deliveries that passed 72 hours meanwhile expire when a worker starts, even if
  they were never attempted.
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
