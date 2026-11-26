import { EmptyState, ErrorState, PageHeader, TextLink, Time } from '@/components/data';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getDestinations, getRoutes, getSources } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { nameLookup } from '@/lib/format';

export default async function RoutesPage() {
  await requireSession();
  const [routes, sources, destinations] = await Promise.all([
    getRoutes(),
    getSources(),
    getDestinations(),
  ]);
  const sourceName = nameLookup(sources.ok ? sources.data : []);
  const destinationName = nameLookup(destinations.ok ? destinations.data : []);

  return (
    <>
      <PageHeader title="Routes" />
      {!routes.ok && <ErrorState problem={routes.problem} retry="/routes" />}
      {routes.ok && routes.data.length === 0 && (
        <EmptyState title="No routes yet">
          Without a route, a received event creates no delivery.
        </EmptyState>
      )}
      {routes.ok && routes.data.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Source</TableHead>
              <TableHead>Destination</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {routes.data.map((route) => (
              <TableRow key={route.id}>
                <TableCell>
                  <TextLink href={`/events?sourceId=${route.sourceId}`}>
                    {sourceName(route.sourceId)}
                  </TextLink>
                </TableCell>
                <TableCell>
                  <TextLink href={`/deliveries?destinationId=${route.destinationId}`}>
                    {destinationName(route.destinationId)}
                  </TextLink>
                </TableCell>
                <TableCell>
                  <Time value={route.createdAt} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
