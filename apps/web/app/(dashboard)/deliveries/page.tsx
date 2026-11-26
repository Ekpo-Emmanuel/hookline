import { DELIVERY_STATUSES } from '@hookline/shared/api';
import { BulkReplay } from '@/components/actions/replay';
import { AutoRefresh } from '@/components/auto-refresh';
import {
  EmptyState,
  ErrorState,
  PageHeader,
  Pager,
  StatusBadge,
  TextLink,
  Time,
} from '@/components/data';
import { FilterForm } from '@/components/filter-form';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getDeliveries, getDestinations, getSources } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { nameLookup } from '@/lib/format';
import {
  bulkReplayFilter,
  hasFilters,
  pageHref,
  parseDeliveryQuery,
  type SearchParams,
} from '@/lib/query';
import { showsPending } from '@/lib/refresh-rules';
import { visible } from '@/lib/untrusted';

const choices = (rows: readonly { id: string; name: string }[]) =>
  rows.map((row) => ({ value: row.id, label: visible(row.name) }));

export default async function DeliveriesPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParams> }>) {
  await requireSession();
  const query = parseDeliveryQuery(await searchParams);
  const [deliveries, sources, destinations] = await Promise.all([
    query.invalid.length === 0 ? getDeliveries(query.api) : undefined,
    getSources(),
    getDestinations(),
  ]);
  const sourceRows = sources.ok ? sources.data : [];
  const destinationRows = destinations.ok ? destinations.data : [];
  const sourceName = nameLookup(sourceRows);
  const destinationName = nameLookup(destinationRows);
  const dead = query.values['status'] === 'dead';
  const newest = query.values['cursor'] === undefined;
  const replayFilter = bulkReplayFilter(query);

  return (
    <>
      <PageHeader title={dead ? 'Dead-letter queue' : 'Deliveries'}>
        {deliveries?.ok === true && newest && showsPending(deliveries.data.items) && (
          <AutoRefresh seconds={5} />
        )}
      </PageHeader>
      <p className="mb-3 text-sm">
        {dead ? (
          <TextLink href="/deliveries">Show all deliveries</TextLink>
        ) : (
          <TextLink href="/deliveries?status=dead">Open the dead-letter queue</TextLink>
        )}
      </p>
      <FilterForm
        path="/deliveries"
        values={query.values}
        fields={[
          {
            kind: 'select',
            name: 'status',
            label: 'Status',
            choices: DELIVERY_STATUSES.map((status) => ({ value: status, label: status })),
          },
          { kind: 'select', name: 'sourceId', label: 'Source', choices: choices(sourceRows) },
          {
            kind: 'select',
            name: 'destinationId',
            label: 'Destination',
            choices: choices(destinationRows),
          },
          { kind: 'text', name: 'eventType', label: 'Event type' },
          { kind: 'time', name: 'from', label: 'Created from (UTC)' },
          { kind: 'time', name: 'to', label: 'Created before (UTC)' },
        ]}
      />

      {dead && query.invalid.length === 0 && (
        <div className="mb-4">
          {replayFilter === undefined ? (
            <p className="text-xs text-muted-foreground">
              To replay in bulk, apply at least one filter besides the status.
            </p>
          ) : (
            // Keyed by the filter, so that a preview is only ever confirmed against it.
            <BulkReplay key={JSON.stringify(replayFilter)} filter={replayFilter} />
          )}
        </div>
      )}

      {deliveries === undefined && (
        <p role="alert" className="text-sm text-destructive">
          These filters in the address are not valid: {query.invalid.join(', ')}.{' '}
          <TextLink href="/deliveries">Start again</TextLink>
        </p>
      )}
      {deliveries !== undefined && !deliveries.ok && (
        <ErrorState
          problem={deliveries.problem}
          retry={
            deliveries.problem === 'bad-request' ? '/deliveries' : pageHref('/deliveries', query)
          }
        />
      )}
      {deliveries?.ok === true && deliveries.data.items.length === 0 && (
        <EmptyState title={hasFilters(query) ? 'No deliveries match' : 'No deliveries yet'}>
          {hasFilters(query)
            ? 'Change or clear the filters.'
            : 'An event creates one delivery for each route of its source.'}
        </EmptyState>
      )}
      {deliveries?.ok === true && deliveries.data.items.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{dead ? 'Died' : 'Created'}</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Event type</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Destination</TableHead>
              <TableHead>Attempts</TableHead>
              <TableHead>{dead ? 'Reason' : 'Next attempt'}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {deliveries.data.items.map((delivery) => (
              <TableRow key={delivery.id}>
                <TableCell>
                  <TextLink href={`/deliveries/${delivery.id}`}>
                    <Time value={dead ? delivery.deadAt : delivery.createdAt} />
                  </TextLink>
                </TableCell>
                <TableCell>
                  <StatusBadge status={delivery.status} />
                </TableCell>
                <TableCell>{visible(delivery.eventType)}</TableCell>
                <TableCell>{sourceName(delivery.sourceId)}</TableCell>
                <TableCell>{destinationName(delivery.destinationId)}</TableCell>
                <TableCell className="tabular-nums">{delivery.attemptCount}</TableCell>
                <TableCell>
                  {dead ? (
                    delivery.deadReason?.replace('_', ' ')
                  ) : (
                    <Time value={delivery.status === 'pending' ? delivery.nextAttemptAt : null} />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {deliveries?.ok === true && (
        <Pager
          {...(newest ? {} : { newest: pageHref('/deliveries', query) })}
          {...(deliveries.data.nextCursor === null
            ? {}
            : { older: pageHref('/deliveries', query, deliveries.data.nextCursor) })}
        />
      )}
    </>
  );
}
