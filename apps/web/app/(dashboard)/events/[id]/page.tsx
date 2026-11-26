import { notFound } from 'next/navigation';
import {
  EmptyState,
  ErrorState,
  Facts,
  PageHeader,
  StatusBadge,
  TextBlock,
  TextLink,
  Time,
} from '@/components/data';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { type EventView, getDestinations, getEvent, getSources } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { nameLookup } from '@/lib/format';
import type { SearchParams } from '@/lib/query';
import { BODY_LIMIT_BYTES, isSignatureHeader, visible } from '@/lib/untrusted';

export default async function EventPage({
  params,
  searchParams,
}: Readonly<{ params: Promise<{ id: string }>; searchParams: Promise<SearchParams> }>) {
  await requireSession();
  const { id } = await params;
  const asStored = (await searchParams)['body'] === 'stored';
  const [event, sources, destinations] = await Promise.all([
    getEvent(id),
    getSources(),
    getDestinations(),
  ]);
  if (!event.ok) {
    if (event.problem === 'not-found') notFound();
    return <ErrorState problem={event.problem} retry={`/events/${encodeURIComponent(id)}`} />;
  }
  const data = event.data;
  const sourceName = nameLookup(sources.ok ? sources.data : []);
  const destinationName = nameLookup(destinations.ok ? destinations.data : []);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <PageHeader title={`Event ${visible(data.eventType)}`} />
        <Facts
          rows={[
            ['ID', data.id],
            ['Provider event ID', visible(data.providerEventId)],
            ['Source', sourceName(data.sourceId)],
            ['Received', <Time key="received" value={data.receivedAt} />],
          ]}
        />
      </div>

      <section aria-labelledby="deliveries">
        <h2 id="deliveries" className="mb-2 text-sm font-medium">
          Deliveries
        </h2>
        {data.deliveries.length === 0 ? (
          <EmptyState title="No deliveries">
            No route matched when this event was received.
          </EmptyState>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Destination</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Attempts</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.deliveries.map((delivery) => (
                <TableRow key={delivery.id}>
                  <TableCell>
                    <TextLink href={`/deliveries/${delivery.id}`}>
                      {destinationName(delivery.destinationId)}
                    </TextLink>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={delivery.status} />
                  </TableCell>
                  <TableCell className="tabular-nums">{delivery.attemptCount}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {data.moreDeliveries && (
          <p className="mt-2 text-xs text-muted-foreground">
            Only the first {data.deliveries.length} deliveries are shown.
          </p>
        )}
      </section>

      <Headers headers={data.headers} />
      <Body body={data.body} eventId={data.id} asStored={asStored} />
    </div>
  );
}

function Headers({ headers }: Readonly<{ headers: EventView['headers'] }>) {
  return (
    <section aria-labelledby="headers">
      <h2 id="headers" className="mb-2 text-sm font-medium">
        Headers
      </h2>
      <Facts
        rows={Object.entries(headers).map(([name, value]) => {
          const text = visible(Array.isArray(value) ? value.join('\n') : value);
          return [
            visible(name),
            // Hidden against a passing look only: the value is already in the page.
            isSignatureHeader(name) ? (
              <details key={name}>
                <summary className="cursor-pointer text-primary dark:text-chart-1">
                  Show signature
                </summary>
                <span className="font-mono text-xs whitespace-pre-wrap">{text}</span>
              </details>
            ) : (
              <span key={name} className="font-mono text-xs whitespace-pre-wrap">
                {text}
              </span>
            ),
          ];
        })}
      />
    </section>
  );
}

function Body({
  body,
  eventId,
  asStored,
}: Readonly<{ body: EventView['body']; eventId: string; asStored: boolean }>) {
  const formatted = asStored ? undefined : body.formatted;
  return (
    <section aria-labelledby="body">
      <h2 id="body" className="text-sm font-medium">
        Body
      </h2>
      <div className="mb-2 flex flex-col gap-1 text-xs text-muted-foreground">
        <p>{body.totalBytes} bytes.</p>
        {body.truncated && (
          <p className="font-medium text-foreground">
            Truncated: only the first {BODY_LIMIT_BYTES / 1024} KiB are shown.
          </p>
        )}
        {!body.utf8 && <p>Not valid UTF-8. Bytes that cannot be read are shown as �.</p>}
        {formatted !== undefined && (
          <p>
            Formatted JSON: line breaks and spacing differ from the stored bytes.{' '}
            <TextLink href={`/events/${eventId}?body=stored`}>Show as stored</TextLink>
          </p>
        )}
        {asStored && body.formatted !== undefined && (
          <p>
            Shown as stored. <TextLink href={`/events/${eventId}`}>Show formatted JSON</TextLink>
          </p>
        )}
        <p>Invisible and text-reordering characters are shown as their code, like ⟨U+202E⟩.</p>
      </div>
      {body.totalBytes === 0 ? (
        <EmptyState title="Empty body" />
      ) : (
        <TextBlock label="Event body" text={formatted ?? body.text} />
      )}
    </section>
  );
}
