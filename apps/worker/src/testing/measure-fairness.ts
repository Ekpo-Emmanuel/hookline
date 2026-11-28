/**
 * Measures how one noisy workspace delays another, on a throwaway database and queue
 * prefix. Run it by hand; it is not a test and has no pass mark.
 *
 *   pnpm exec tsc -b
 *   node --env-file=.env apps/worker/dist/testing/measure-fairness.js [runs] [ahead,...] [alone]
 *
 * With `alone`, there is no quiet workspace: it shows what one busy workspace gets with
 * no competitor.
 *
 * One worker with its default 20 places. The noisy workspace has 200,000 due
 * deliveries over 20 destinations, whose receiver answers after 500 ms. `ahead` of
 * their jobs are queued, as the commit of an ingest queues them, and then the quiet
 * workspace's 5. The worker starts after that. HTTP ingest and its rate limit are not
 * part of this: the jobs go straight into the queue.
 */
import { workspaces } from '@hookline/db';
import { sql } from 'drizzle-orm';
import { startDeliveryRuntime } from '../delivery/delivery-runtime.js';
import { createDelivery, readDelivery } from './fixtures.js';
import { createWorkerEnvironment, pause } from './worker-env.js';

type Env = Awaited<ReturnType<typeof createWorkerEnvironment>>;

const NOISY_DESTINATIONS = 20;
const NOISY_PER_DESTINATION = 10_000;
const QUIET = 5;
const RECEIVER_DELAY_MS = 500;
/** Rates and lock waiters are measured over this long, the same for every run. */
const WINDOW_MS = 30_000;
const CUTOFF_MS = 400_000;
const SAMPLE_MS = 100;

/** A workspace with due deliveries spread over its destinations. */
async function seed(env: Env, destinations: number, each: number, path: string, ageDays: number) {
  const [workspace] = await env.db.insert(workspaces).values({ name: 'measured' }).returning();
  const ids: string[] = [];
  for (let i = 0; i < destinations; i++) {
    const first = await createDelivery(env.db, {
      workspaceId: workspace?.id ?? '',
      url: `http://${env.receiver.target}${path}`,
      encryptionKey: env.encryptionKey,
    });
    ids.push((await readDelivery(env.db, first)).destinationId);
  }
  // Statistics first: foreign key checks planned on empty tables are far slower.
  await env.db.execute(sql`ANALYZE`);
  await env.db.execute(sql`
    WITH base AS (SELECT d.workspace_id, d.destination_id, e.source_id
      FROM deliveries d JOIN events e ON e.id = d.event_id WHERE d.destination_id IN ${ids}),
    copies AS (INSERT INTO events
        (workspace_id, source_id, provider_event_id, event_type, raw_body, headers)
      SELECT b.workspace_id, b.source_id, gen_random_uuid()::text, 'x', '\\x7b7d', '{}'
      FROM base b, generate_series(1, ${each - 1}::int) RETURNING id, source_id)
    INSERT INTO deliveries (workspace_id, event_id, destination_id, next_attempt_at)
    SELECT b.workspace_id, copies.id, b.destination_id,
      now() - make_interval(days => ${ageDays}::int) - random() * interval '1 hour'
    FROM copies JOIN base b USING (source_id)`);
  return { workspaceId: workspace?.id ?? '', destinationIds: ids };
}

const oldestDue = async (env: Env, destinationIds: string[], limit: number) =>
  (
    await env.db.execute<{ id: string }>(sql`SELECT id FROM deliveries
      WHERE destination_id IN ${destinationIds} AND status = 'pending'
        AND next_attempt_at <= now()
      ORDER BY next_attempt_at LIMIT ${limit}::int`)
  ).rows.map((row) => row.id);

async function measure(ahead: number, alone: boolean) {
  const env = await createWorkerEnvironment();
  let open = 0;
  let mostOpen = 0;
  env.receiver.respondWith((response, request) => {
    if (request.path === '/quiet') {
      response.writeHead(200).end('ok');
      return;
    }
    mostOpen = Math.max(mostOpen, ++open);
    setTimeout(() => {
      open--;
      response.writeHead(200).end('ok');
    }, RECEIVER_DELAY_MS);
  });
  const config = env.config({ SWEEP_INTERVAL_MS: '5000', SHUTDOWN_GRACE_MS: '2000' });
  const queue = await env.createQueue(config.queuePrefix);
  try {
    const noisy = await seed(env, NOISY_DESTINATIONS, NOISY_PER_DESTINATION, '/noisy', 1);
    const other = alone ? undefined : await seed(env, 1, QUIET, '/quiet', 0);
    await env.db.execute(sql`VACUUM ANALYZE`);
    const enqueue = async (ids: string[]) => {
      for (const deliveryId of ids) {
        if (!(await queue.enqueue({ deliveryId, attemptCount: 0 }))) {
          throw new Error('A job was not queued, so the run would not be what it says');
        }
      }
    };
    await enqueue(await oldestDue(env, noisy.destinationIds, ahead));
    if (other) await enqueue(await oldestDue(env, other.destinationIds, QUIET));

    const waiters: number[] = [];
    const started = Date.now();
    const runtime = startDeliveryRuntime(config);
    let quietMs: number | undefined;
    let counts: { noisy: number; claims: number } | undefined;
    const waiting = () => other && quietMs === undefined && Date.now() - started < CUTOFF_MS;
    while (counts === undefined || waiting()) {
      const elapsed = Date.now() - started;
      if (elapsed < WINDOW_MS) {
        const { rows } = await env.db.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event = 'advisory'`);
        waiters.push(rows[0]?.n ?? 0);
      } else if (counts === undefined) {
        const { rows } = await env.db.execute<{ noisy: number; claims: number }>(sql`
          SELECT count(*) FILTER (WHERE d.workspace_id = ${noisy.workspaceId}
                   AND a.outcome = 'success')::int AS noisy,
                 count(*)::int AS claims
          FROM delivery_attempts a JOIN deliveries d ON d.id = a.delivery_id`);
        counts = rows[0] ?? { noisy: 0, claims: 0 };
      }
      if (other && quietMs === undefined) {
        const { rows } = await env.db.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM deliveries
          WHERE workspace_id = ${other.workspaceId} AND status = 'delivered'`);
        if (rows[0]?.n === QUIET) quietMs = Date.now() - started;
      }
      await pause(SAMPLE_MS);
    }
    await runtime.stop();
    const seconds = WINDOW_MS / 1000;
    return {
      // Not a number without a quiet workspace; infinite if it never got through.
      quietSeconds: alone ? NaN : quietMs === undefined ? Infinity : quietMs / 1000,
      waitersMean: waiters.reduce((sum, n) => sum + n, 0) / Math.max(1, waiters.length),
      waitersMax: Math.max(0, ...waiters),
      noisyPerSecond: counts.noisy / seconds,
      claimsPerSecond: counts.claims / seconds,
      noisyOpenMax: mostOpen,
    };
  } finally {
    await queue.close();
    await env.deleteQueueKeys(config.queuePrefix);
    await env.close();
  }
}

const runs = Number(process.argv[2] ?? 5);
const aheads = (process.argv[3] ?? '0,1000,10000').split(',').map(Number);
const alone = process.argv[4] === 'alone';

const show = (value: number) =>
  value === Infinity ? `over ${String(CUTOFF_MS / 1000)}` : value.toFixed(1);

/** The median of the runs, with the least and the most. */
function spread(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return `${show(median)} (${show(sorted[0] ?? 0)} to ${show(sorted.at(-1) ?? 0)})`;
}

for (const ahead of aheads) {
  const results: Awaited<ReturnType<typeof measure>>[] = [];
  for (let run = 1; run <= runs; run++) {
    const result = await measure(ahead, alone);
    results.push(result);
    process.stdout.write(`run ahead=${String(ahead)} #${String(run)} ${JSON.stringify(result)}\n`);
  }
  const column = (key: keyof (typeof results)[number]) => spread(results.map((r) => r[key]));
  process.stdout.write(
    [
      `SUMMARY ahead=${String(ahead)} runs=${String(runs)}`,
      ...(alone
        ? ['  alone: no quiet workspace']
        : [`  quiet delivered after, s: ${column('quietSeconds')}`]),
      `  lock waiters, mean: ${column('waitersMean')}; max: ${column('waitersMax')}`,
      `  noisy delivered per s: ${column('noisyPerSecond')}`,
      `  claims per s: ${column('claimsPerSecond')}`,
      `  noisy requests open at once, max: ${column('noisyOpenMax')}`,
      '',
    ].join('\n'),
  );
}
process.exit(0);
