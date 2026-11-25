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

### 72-hour expiry (planned, not built yet)

This policy arrives with the circuit breaker. **No delivery expires today.**

While a destination's circuit breaker is open, its deliveries wait without using
attempts. One of them at a time is sent as a probe, and a failed probe does not use up
its retry budget. So that deliveries cannot wait forever, if a probe fails more than
**72 hours** after its delivery was created or last replayed, that delivery is marked
dead with the reason `expired`. A paused destination's deliveries do not expire while
it is paused, but an old one can expire at its first failed probe afterwards. An expired
delivery can be replayed like any other dead one.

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
