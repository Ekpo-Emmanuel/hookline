# Hookline

Webhook infrastructure: receive webhooks, store them durably, and deliver them reliably.
Work in progress. Setup commands and design decisions are in [CLAUDE.md](CLAUDE.md).

Delivery is **at-least-once** and unordered. If you receive webhooks from Hookline, read
[docs/receiving-webhooks.md](docs/receiving-webhooks.md).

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
