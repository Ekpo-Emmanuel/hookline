'use client';

import { unstable_rethrow } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import type { ActionResult } from '@/lib/action-result';

const LOST =
  'The dashboard did not answer, so this may or may not have happened. ' +
  'Reload and check before you try again.';

/** Runs one Server Action at a time and keeps its error. */
export function useAction() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  // Set at once, so that two quick clicks cannot both get through.
  const busy = useRef(false);

  function run<T>(action: () => Promise<ActionResult<T>>, onSuccess?: (data: T) => void) {
    if (busy.current) return;
    busy.current = true;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.ok) onSuccess?.(result.data);
        else setError(result.error);
      } catch (thrown) {
        // An expired session redirects by throwing. That must reach Next.js.
        unstable_rethrow(thrown);
        setError(LOST);
      } finally {
        busy.current = false;
      }
    });
  }

  return {
    run,
    pending,
    error,
    clearError: () => {
      setError(undefined);
    },
  };
}
