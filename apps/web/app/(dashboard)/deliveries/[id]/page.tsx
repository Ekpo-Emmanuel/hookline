import type { Attempt } from '@hookline/shared/api';
import { ReplayOne } from '@/components/actions/replay';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/auto-refresh';
import {
  EmptyState,
  ErrorState,
  Facts,
  PageHeader,
  Pager,
  StatusBadge,
  TextBlock,
  TextLink,
  Time,
} from '@/components/data';
import { Badge } from '@/components/ui/badge';
import { getDelivery, getSources } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { nameLookup } from '@/lib/format';
import { parseAttemptsBefore, type SearchParams } from '@/lib/query';
import { showsPending } from '@/lib/refresh-rules';
import { visible } from '@/lib/untrusted';

export default async function DeliveryPage({
  params,
  searchParams,
}: Readonly<{ params: Promise<{ id: string }>; searchParams: Promise<SearchParams> }>) {
  await requireSession();
  const { id } = await params;
  const before = parseAttemptsBefore(await searchParams);
  const query = new URLSearchParams(before === undefined ? {} : { attemptsBefore: String(before) });
  const [delivery, sources] = await Promise.all([getDelivery(id, query), getSources()]);
  if (!delivery.ok) {
    if (delivery.problem === 'not-found') notFound();
    return (
      <ErrorState problem={delivery.problem} retry={`/deliveries/${encodeURIComponent(id)}`} />
    );
  }
  const data = delivery.data;
  const sourceName = nameLookup(sources.ok ? sources.data : []);
  const path = `/deliveries/${data.id}`;
  const { items, nextBefore } = data.attempts;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <PageHeader title="Delivery">
          {before === undefined && showsPending([data]) && <AutoRefresh seconds={5} />}
        </PageHeader>
        <Facts
          rows={[
            ['ID', data.id],
            ['Status', <StatusBadge key="status" status={data.status} />],
            [
              'Event',
              <TextLink key="event" href={`/events/${data.eventId}`}>
                {visible(data.eventType)}
              </TextLink>,
            ],
            ['Source', sourceName(data.sourceId)],
            ['Destination', visible(data.destinationName)],
            // Text, not a link: it is wherever a user told Hookline to send.
            ['URL', visible(data.destinationUrl)],
            ['Attempts started', data.attemptCount],
            ['Attempts before the current retry budget', data.attemptBudgetBase],
            ['Replays', data.replayCount],
            ['Created', <Time key="created" value={data.createdAt} />],
            ['Replayed', <Time key="replayed" value={data.replayedAt} />],
            [
              'Next attempt',
              <Time key="next" value={data.status === 'pending' ? data.nextAttemptAt : null} />,
            ],
            ['Delivered', <Time key="delivered" value={data.deliveredAt} />],
            ['Died', <Time key="died" value={data.deadAt} />],
            ['Reason', data.deadReason?.replace('_', ' ') ?? '—'],
          ]}
        />
        <div className="mt-3">
          {/* Keyed by delivery, so that a message never moves to another one. */}
          <ReplayOne
            key={data.id}
            id={data.id}
            attemptCount={data.attemptCount}
            dead={data.status === 'dead'}
          />
        </div>
      </div>

      <section aria-labelledby="attempts">
        <h2 id="attempts" className="mb-2 text-sm font-medium">
          Attempts, newest first
        </h2>
        {items.length === 0 ? (
          <EmptyState title="No attempts to show">
            {before === undefined ? 'None has started yet.' : 'There are no older attempts.'}
          </EmptyState>
        ) : (
          <ol className="flex flex-col gap-3">
            {items.map((attempt) => (
              <li key={attempt.id} className="rounded-md border p-3">
                <AttemptDetail attempt={attempt} />
              </li>
            ))}
          </ol>
        )}
        <Pager
          {...(before === undefined ? {} : { newest: path })}
          {...(nextBefore === null
            ? {}
            : { older: `${path}?attemptsBefore=${String(nextBefore)}` })}
        />
      </section>
    </div>
  );
}

function AttemptDetail({ attempt }: Readonly<{ attempt: Attempt }>) {
  const optional: [string, string | number | null][] = [
    ['Response status', attempt.responseStatus],
    ['Duration', attempt.durationMs === null ? null : `${String(attempt.durationMs)} ms`],
    ['Address', attempt.resolvedAddress],
    ['Error', attempt.error === null ? null : visible(attempt.error)],
  ];
  return (
    <>
      <h3 className="mb-1 flex flex-wrap items-center gap-2 text-sm font-medium">
        Attempt {attempt.attemptNumber}
        <Badge variant={attempt.outcome === 'success' ? 'outline' : 'secondary'}>
          {attempt.outcome?.replaceAll('_', ' ') ?? 'in progress'}
        </Badge>
        {attempt.isProbe && <Badge variant="outline">probe</Badge>}
      </h3>
      <Facts
        rows={[
          ['Started', <Time key="started" value={attempt.startedAt} />],
          ['Finished', <Time key="finished" value={attempt.finishedAt} />],
          ...optional.filter((row): row is [string, string | number] => row[1] !== null),
        ]}
      />
      {attempt.responseSnippet !== null && attempt.responseSnippet !== '' && (
        <div className="mt-2">
          <p className="mb-1 text-xs text-muted-foreground">Start of the response body</p>
          <TextBlock
            label={`Response of attempt ${String(attempt.attemptNumber)}`}
            text={visible(attempt.responseSnippet)}
          />
        </div>
      )}
    </>
  );
}
