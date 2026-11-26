'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useTransition } from 'react';
import { startAutoRefresh } from '@/lib/auto-refresh';

/** Renders the current page again every `seconds`, while the tab is visible. */
export function AutoRefresh({ seconds }: Readonly<{ seconds: number }>) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  useEffect(() => {
    busy.current = pending;
  }, [pending]);

  useEffect(
    () =>
      startAutoRefresh(
        document,
        () => {
          // A slow API must not make requests pile up.
          if (busy.current) return;
          startTransition(() => {
            router.refresh();
          });
        },
        seconds * 1000,
      ),
    [router, seconds],
  );

  return (
    <p className="text-xs text-muted-foreground">
      Refreshes every {seconds} s while this tab is visible.
    </p>
  );
}
