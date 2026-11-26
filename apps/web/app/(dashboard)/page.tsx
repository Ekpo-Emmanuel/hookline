import { AutoRefresh } from '@/components/auto-refresh';
import { EmptyState, ErrorState, HealthBadge, PageHeader, TextLink } from '@/components/data';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getDestinations, getStats } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { destinationHealth, formatTime } from '@/lib/format';
import { visible } from '@/lib/untrusted';

export default async function OverviewPage() {
  await requireSession();
  const [stats, destinations] = await Promise.all([getStats(), getDestinations()]);

  return (
    <>
      <PageHeader title="Overview">
        {/* Also while a read fails, so that the page recovers by itself. */}
        <AutoRefresh seconds={30} />
      </PageHeader>

      <section aria-labelledby="counts" className="mb-6">
        <h2 id="counts" className="text-sm font-medium">
          Deliveries created in the last 24 hours
        </h2>
        <p className="mb-2 text-xs text-muted-foreground">
          By their status now. This is not a backlog total: older deliveries are not counted.
          {stats.ok && ` Since ${formatTime(stats.data.from)}.`}
        </p>
        {stats.ok ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {(['pending', 'delivered', 'dead'] as const).map((status) => (
              <Card key={status}>
                <CardHeader>
                  <CardTitle className="capitalize">{status}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-semibold tabular-nums">{stats.data.counts[status]}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <ErrorState problem={stats.problem} retry="/" />
        )}
        <p className="mt-2 text-sm">
          <TextLink href="/deliveries?status=dead">Open the dead-letter queue</TextLink>
        </p>
      </section>

      <section aria-labelledby="health">
        <h2 id="health" className="mb-2 text-sm font-medium">
          Destination health
        </h2>
        {!destinations.ok && <ErrorState problem={destinations.problem} retry="/" />}
        {destinations.ok && destinations.data.length === 0 && (
          <EmptyState title="No destinations yet">Create one with the management API.</EmptyState>
        )}
        {destinations.ok && destinations.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Destination</TableHead>
                <TableHead>Health</TableHead>
                <TableHead>Failures in a row</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {destinations.data.map((destination) => (
                <TableRow key={destination.id}>
                  <TableCell>
                    <TextLink href={`/deliveries?destinationId=${destination.id}`}>
                      {visible(destination.name)}
                    </TextLink>
                  </TableCell>
                  <TableCell>
                    <HealthBadge health={destinationHealth(destination)} />
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {destination.circuit.consecutiveFailures}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </>
  );
}
