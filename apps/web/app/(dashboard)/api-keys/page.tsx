import { CreateApiKey } from '@/components/actions/create-forms';
import { RevokeApiKey } from '@/components/actions/row-actions';
import { EmptyState, ErrorState, PageHeader, Time } from '@/components/data';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getApiKeys } from '@/lib/api';
import { requireSession } from '@/lib/auth';
import { visible } from '@/lib/untrusted';

export default async function ApiKeysPage() {
  await requireSession();
  const keys = await getApiKeys();

  return (
    <>
      <PageHeader title="API keys" />
      {/* Always in the same place: it may be holding a key that is shown once. */}
      <div className="mb-4">
        <CreateApiKey />
      </div>
      {!keys.ok && <ErrorState problem={keys.problem} retry="/api-keys" />}
      {keys.ok && keys.data.length === 0 && (
        <EmptyState title="No API keys yet">Create one above.</EmptyState>
      )}
      {keys.ok && keys.data.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Key starts with</TableHead>
              <TableHead>Created by</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>Last used</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {keys.data.map((key) => (
              <TableRow key={key.id}>
                <TableCell>{visible(key.name)}</TableCell>
                <TableCell className="font-mono">{key.displayPrefix}</TableCell>
                <TableCell>
                  {key.createdByName === null ? 'Local command' : visible(key.createdByName)}
                </TableCell>
                <TableCell>
                  <Time value={key.createdAt} />
                </TableCell>
                <TableCell>
                  {key.lastUsedAt === null ? 'Never' : <Time value={key.lastUsedAt} />}
                </TableCell>
                <TableCell>
                  {key.revokedAt === null ? (
                    <RevokeApiKey id={key.id} name={visible(key.name)} prefix={key.displayPrefix} />
                  ) : (
                    <>
                      Revoked <Time value={key.revokedAt} />
                    </>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
