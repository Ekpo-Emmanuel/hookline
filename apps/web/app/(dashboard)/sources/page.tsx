import { CreateSource, SetSigningSecret } from '@/components/actions/create-forms';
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
      {/* Always in the same place: it may be holding an ingest URL that is shown once. */}
      <div className="mb-4 flex flex-col gap-4">
        <CreateSource />
        {sources.ok && sources.data.length > 0 && (
          <SetSigningSecret
            sources={sources.data.map((source) => ({
              value: source.id,
              label: visible(source.name),
            }))}
          />
        )}
      </div>
      {!sources.ok && <ErrorState problem={sources.problem} retry="/sources" />}
      {sources.ok && sources.data.length === 0 && (
        <EmptyState title="No sources yet">Create one above.</EmptyState>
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
