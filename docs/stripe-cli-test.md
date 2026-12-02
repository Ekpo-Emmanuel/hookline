# Testing ingest with the Stripe CLI

This sends a real Stripe test event to a local Hookline. Commands are for PowerShell.
Use a Stripe sandbox or test mode. Do not pass `--live`.

> **Status:** the Hookline API steps (2 and 4) and the database query (6) have been run,
> with a locally signed request standing in for Stripe. The `stripe` commands have **not**
> yet been run against a Stripe account. They were checked against the help of Stripe
> CLI 1.50.3 where it covers them.

You need the [Stripe CLI](https://docs.stripe.com/stripe-cli), signed in with
`stripe login`, and the setup from the Commands section of
[CLAUDE.md](../CLAUDE.md).

## 1. Start Hookline

`.env` needs every variable in `.env.example`, with `PUBLIC_BASE_URL` set to
`http://localhost:3000`. Fill in `SECRET_ENCRYPTION_KEY` with the output of this:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Then, from the repository root:

```powershell
docker compose up -d --wait postgres redis
pnpm install
pnpm db:migrate
pnpm api-key:create --name stripe-cli-test
pnpm dev:api
```

`api-key:create` prints an API key once. Keep it for step 2.

Leave it running. Run the next steps in a second terminal, also in the repository root.

## 2. Create a source

```powershell
$api = 'http://localhost:3000'
$apiKey = Read-Host 'API key from step 1'
```

```powershell
$auth = @{ Authorization = "Bearer $apiKey" }
$source = Invoke-RestMethod -Method Post -Uri "$api/sources" -Headers $auth -ContentType 'application/json' -Body (@{ name = 'stripe-cli'; provider = 'stripe' } | ConvertTo-Json)
$source
```

`ingestUrl` is shown only this once, and it contains a secret token. If you lose it,
create another source. `hasSigningSecret` is `False`: until you set the secret, ingest
answers 401.

To see a delivery as well as an event, add a destination and a route. The delivery stays
`pending` as long as you do not start the worker. If `pnpm dev:worker` is running, it
**sends the event to the destination URL**, so point it only at a receiver you control.
See [receiving-webhooks.md](receiving-webhooks.md).

```powershell
$destination = Invoke-RestMethod -Method Post -Uri "$api/destinations" -Headers $auth -ContentType 'application/json' -Body (@{ name = 'example'; url = 'https://example.com/hook' } | ConvertTo-Json)
Invoke-RestMethod -Method Post -Uri "$api/routes" -Headers $auth -ContentType 'application/json' -Body (@{ sourceId = $source.id; destinationId = $destination.id } | ConvertTo-Json)
```

## 3. Start forwarding

In a third terminal, run this with the `ingestUrl` from step 2:

```powershell
stripe listen --events payment_intent.succeeded --forward-to '<ingestUrl>'
```

It prints a webhook signing secret that starts with `whsec_`. Keep it running. Use this
secret, not the secret of an endpoint registered in the Dashboard.

The terminal can show the ingest URL, so remove the token before sharing its output.

## 4. Set the signing secret

Back in the second terminal. Paste the `whsec_` value at the prompt:

```powershell
$signingSecret = Read-Host 'Signing secret from stripe listen'
```

```powershell
Invoke-RestMethod -Method Put -Uri "$api/sources/$($source.id)/signing-secret" -Headers $auth -ContentType 'application/json' -Body (@{ signingSecret = $signingSecret } | ConvertTo-Json)
```

Success is a 204 with no output.

## 5. Trigger a test event

This creates test objects in your Stripe sandbox or test mode.

```powershell
stripe trigger payment_intent.succeeded
```

The `stripe listen` terminal should show `payment_intent.succeeded` forwarded with a
`200` response. The trigger also creates other events; `--events` keeps them from being
forwarded.

## 6. Check what was stored

There is no API for listing events yet, so query Postgres. This assumes the database
user and name from `.env.example`.

```powershell
docker compose exec -T postgres psql -U hookline -d hookline -c "select e.provider_event_id, e.event_type, count(d.id) as deliveries, min(d.status::text) as status from events e left join deliveries d on d.event_id = e.id where e.source_id = '$($source.id)' group by e.id, e.provider_event_id, e.event_type order by e.id"
```

Expect one row, with an `evt_` ID. If you added the route, it has 1 `pending` delivery.

To test dedupe, send the same event again, using that ID:

```powershell
stripe events resend <evt_id>
```

The response is still `200`, and the query shows no new event or delivery. The CLI shows
only the status; the response body (`"duplicate": true`) is not shown by default.

## Troubleshooting

The API log gives the reason for each 401, for example
`Rejected a request for source <id>: signature_mismatch`.

| Response | Likely cause |
| --- | --- |
| 401 `no_signing_secret` | Step 4 was skipped. |
| 401 `signature_mismatch` | The secret is not the one `stripe listen` printed. |
| 401 `timestamp_out_of_tolerance` | Your computer clock is more than 300 seconds off. |
| 404 | The URL passed to `--forward-to` is incomplete or from another database. |
| Connection refused | The API is not running on port 3000. |
