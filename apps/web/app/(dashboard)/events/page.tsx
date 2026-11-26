import { EmptyState, ErrorState, PageHeader, Pager, TextLink, Time } from '@/components/data';
import { FilterForm } from '@/components/filter-form';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getEvents, getSources } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { nameLookup } from '@/lib/format';
import { hasFilters, pageHref, parseEventQuery, type SearchParams } from '@/lib/query';
import { visible } from '@/lib/untrusted';

export default async function EventsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParams> }>) {
  await requireSession();
  const query = parseEventQuery(await searchParams);
  const [events, sources] = await Promise.all([
    query.invalid.length === 0 ? getEvents(query.api) : undefined,
    getSources(),
  ]);
  const sourceRows = sources.ok ? sources.data : [];
  const sourceName = nameLookup(sourceRows);

  return (
    <>
      <PageHeader title="Events" />
      <FilterForm
        path="/events"
        values={query.values}
        fields={[
          {
            kind: 'select',
            name: 'sourceId',
            label: 'Source',
            choices: sourceRows.map((source) => ({
              value: source.id,
              label: visible(source.name),
            })),
          },
          { kind: 'text', name: 'eventType', label: 'Event type' },
          { kind: 'time', name: 'from', label: 'Received from (UTC)' },
          { kind: 'time', name: 'to', label: 'Received before (UTC)' },
        ]}
      />

      {events === undefined && (
        <p role="alert" className="text-sm text-destructive">
          These filters in the address are not valid: {query.invalid.join(', ')}.{' '}
          <TextLink href="/events">Start again</TextLink>
        </p>
      )}
      {events !== undefined && !events.ok && (
        <ErrorState
          problem={events.problem}
          retry={events.problem === 'bad-request' ? '/events' : pageHref('/events', query)}
        />
      )}
      {events?.ok === true && events.data.items.length === 0 && (
        <EmptyState title={hasFilters(query) ? 'No events match' : 'No events yet'}>
          {hasFilters(query) ? 'Change or clear the filters.' : 'Received webhooks appear here.'}
        </EmptyState>
      )}
      {events?.ok === true && events.data.items.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Received</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Provider event ID</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.data.items.map((event) => (
              <TableRow key={event.id}>
                <TableCell>
                  <TextLink href={`/events/${event.id}`}>
                    <Time value={event.receivedAt} />
                  </TextLink>
                </TableCell>
                <TableCell>{visible(event.eventType)}</TableCell>
                <TableCell>{sourceName(event.sourceId)}</TableCell>
                <TableCell>{visible(event.providerEventId)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {events?.ok === true && (
        <Pager
          {...(query.values['cursor'] === undefined ? {} : { newest: pageHref('/events', query) })}
          {...(events.data.nextCursor === null
            ? {}
            : { older: pageHref('/events', query, events.data.nextCursor) })}
        />
      )}
    </>
  );
}
