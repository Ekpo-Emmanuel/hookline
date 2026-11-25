import { requireSession } from '@/lib/auth';

export default async function OverviewPage() {
  await requireSession();

  return (
    <>
      <h1 className="text-base font-semibold">Overview</h1>
      <p className="mt-1 text-sm text-muted-foreground">No data is shown here yet.</p>
    </>
  );
}
