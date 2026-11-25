# Receiving webhooks from Hookline

Hookline sends each delivery as a `POST` whose body is **the provider's original request
body, byte for byte**.

## Headers

| Header | Signed | Meaning |
| --- | --- | --- |
| `X-Hookline-Delivery-Id` | yes | The same for every attempt of one delivery. Dedupe on it. |
| `X-Hookline-Timestamp` | yes | Unix seconds when this attempt was sent. |
| `X-Hookline-Signature` | | `v1=<hex HMAC-SHA256>`. |
| `X-Hookline-Event-Type` | no | The provider's event type. Percent-encoded if not printable ASCII. |
| `Content-Type` | no | As the provider sent it. |
| `X-GitHub-Event`, `X-GitHub-Delivery`, `X-GitHub-Hook-ID` | no | As GitHub sent them. |

Anyone able to alter a request can alter an unsigned header, so do not base security
decisions on one. Provider signature headers, such as `Stripe-Signature`, are **not**
forwarded. Verify Hookline's signature instead.

## Verify every request

1. Read the **raw** body bytes, before any JSON parsing.
2. Compute HMAC-SHA256 over `<timestamp>.<delivery id>.<raw body>`, using your
   destination's whole `hlsec_...` secret as the key.
3. Compare it with the value after `v1=`, in constant time. The header may hold several
   comma-separated values; accept any match.
4. Reject a timestamp more than 300 seconds from your clock.

In this repository, `verifyHooklineSignature` from `@hookline/shared/signatures` does
steps 2 to 4. In Node without it:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function isFromHookline(headers, rawBody, secret) {
  const id = headers['x-hookline-delivery-id'];
  const timestamp = headers['x-hookline-timestamp'];
  const signature = headers['x-hookline-signature'];
  if (!id || !timestamp || !signature) return false;
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300)) return false;

  const expected = Buffer.from(
    'v1=' + createHmac('sha256', secret).update(`${timestamp}.${id}.`).update(rawBody).digest('hex'),
  );
  return signature.split(',').some((value) => {
    const candidate = Buffer.from(value.trim());
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
}
```

## Delivery is at-least-once

**You will sometimes receive the same delivery more than once.** For example, Hookline
may stop after you accept a request and before it records your answer. After verifying
a request, record its delivery ID in the same transaction as your own changes, and skip
an ID you have already processed. Keep IDs for at least a few days, because retries can
span about 34 hours of scheduled delay plus queue time.

**A replay reuses the delivery ID.** When an operator replays a failed delivery, it
arrives with the same `X-Hookline-Delivery-Id`, possibly days later. Skip it if you have
already processed that ID. Record an ID only once your processing has succeeded, so
that a replay can still repair work that failed, and keep IDs for as long as you want
replays to be safe.

**There is no ordering guarantee.** A retried delivery can arrive after newer ones.

## Responding

- Answer with a **2xx** status quickly, and do slow work afterwards. Hookline waits 15
  seconds for the whole exchange.
- Any other status is a failure and is retried, including every 4xx. Redirects are not
  followed.
- On `429` or `503`, a `Retry-After` header can delay the next attempt by up to 6 hours.
- After 12 failed attempts, the delivery is marked dead. An operator can replay it.
- If your endpoint keeps failing, Hookline pauses sending and then probes it with one
  delivery at a time. Probes do not count toward the 12 attempts.
- A delivery still undelivered after 72 hours is marked dead. An operator can replay it.
  The 72 hours restart when the delivery is replayed, and when an operator resumes a
  paused destination, so an event can reach you long after it happened.
- Hookline sends you at most 5 deliveries at a time per destination.
- Hookline stores the first 2 KiB of your response body. Do not put secrets in it.
