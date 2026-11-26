'use client';

import { Button } from '@/components/ui/button';

/** For what the pages did not expect. Failed reads are shown by the pages themselves. */
export default function PageError({ reset }: Readonly<{ error: Error; reset: () => void }>) {
  return (
    <div role="alert" className="rounded-md border border-destructive/50 p-4">
      <h1 className="text-sm font-medium text-destructive">This page failed</h1>
      <p className="mt-1 text-sm">See the dashboard’s server log.</p>
      <Button variant="outline" className="mt-3" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
