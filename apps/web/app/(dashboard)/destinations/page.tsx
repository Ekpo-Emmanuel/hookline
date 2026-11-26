import { CreateDestination } from '@/components/actions/create-forms';
import { PauseResume } from '@/components/actions/row-actions';
import { EmptyState, ErrorState, HealthBadge, PageHeader, TextLink, Time } from '@/components/data';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getDestinations } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { destinationHealth } from '@/lib/format';
import { visible } from '@/lib/untrusted';

export default async function DestinationsPage() {
  await requireSession();
  const destinations = await getDestinations();

  return (
    <>
      <PageHeader title="Destinations" />
      {/* Always in the same place: it may be holding a secret that is shown once. */}
      <div className="mb-4">
        <CreateDestination />
      </div>
      {!destinations.ok && <ErrorState problem={destinations.problem} retry="/destinations" />}
      {destinations.ok && destinations.data.length === 0 && (
        <EmptyState title="No destinations yet">Create one above.</EmptyState>
      )}
      {destinations.ok && destinations.data.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              {/* Near the start, so that they are in view without scrolling the table. */}
              <TableHead>Actions</TableHead>
              <TableHead>URL</TableHead>
              <TableHead>Health</TableHead>
              <TableHead>Failures in a row</TableHead>
              <TableHead>Paused since</TableHead>
              <TableHead>Next probe</TableHead>
              <TableHead>Created</TableHead>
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
                  <PauseResume
                    id={destination.id}
                    name={visible(destination.name)}
                    paused={destination.circuit.pausedAt !== null}
                  />
                </TableCell>
                <TableCell>{visible(destination.url)}</TableCell>
                <TableCell>
                  <HealthBadge health={destinationHealth(destination)} />
                </TableCell>
                <TableCell className="tabular-nums">
                  {destination.circuit.consecutiveFailures}
                </TableCell>
                <TableCell>
                  <Time value={destination.circuit.pausedAt} />
                </TableCell>
                <TableCell>
                  <Time value={destination.circuit.nextProbeAt} />
                </TableCell>
                <TableCell>
                  <Time value={destination.createdAt} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
