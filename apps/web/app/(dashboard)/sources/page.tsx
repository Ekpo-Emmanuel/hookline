import { EmptyState, ErrorState, PageHeader, TextLink, Time } from '@/components/data';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getSources } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { visible } from '@/lib/untrusted';

export default async function SourcesPage() {
  await requireSession();
  const sources = await getSources();

  return (
    <>
      <PageHeader title="Sources" />
      {!sources.ok && <ErrorState problem={sources.problem} retry="/sources" />}
      {sources.ok && sources.data.length === 0 && (
        <EmptyState title="No sources yet">Create one with the management API.</EmptyState>
      )}
      {sources.ok && sources.data.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Provider</TableHead>
              <TableHead>Signing secret</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sources.data.map((source) => (
              <TableRow key={source.id}>
                <TableCell>
                  <TextLink href={`/events?sourceId=${source.id}`}>{visible(source.name)}</TextLink>
                </TableCell>
                <TableCell>{source.provider}</TableCell>
                <TableCell>
                  {source.hasSigningSecret ? 'Set' : 'Not set: webhooks are refused'}
                </TableCell>
                <TableCell>
                  <Time value={source.createdAt} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
