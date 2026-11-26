'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Shows a value that exists nowhere else. It lives in this component's state only:
 * not in the address, a cookie, browser storage or a log. Leaving the page loses it.
 */
export function SecretOnce({
  title,
  label,
  value,
  onDone,
}: Readonly<{ title: string; label: string; value: string; onDone: () => void }>) {
  const id = useId();
  const [copied, setCopied] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);

  // The form that made it is disabled now, so focus moves here.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section aria-labelledby={`${id}-title`} className="rounded-md border border-primary p-4">
      <h2 id={`${id}-title`} ref={heading} tabIndex={-1} className="text-sm font-semibold">
        {title}
      </h2>
      <p className="mt-1 text-sm">
        Copy it now. <strong>It is shown only once</strong>: Hookline cannot show it again, and
        leaving or reloading this page removes it.
      </p>
      <label htmlFor={id} className="mt-3 block text-xs font-medium">
        {label}
      </label>
      <div className="mt-1 flex flex-wrap gap-2">
        <Input
          id={id}
          readOnly
          value={value}
          className="min-w-0 flex-1 font-mono"
          onFocus={(event) => {
            event.target.select();
          }}
        />
        <Button
          variant="outline"
          onClick={() => {
            navigator.clipboard.writeText(value).then(
              () => {
                setCopied('Copied.');
              },
              () => {
                setCopied('Could not copy. Select the value and copy it by hand.');
              },
            );
          }}
        >
          Copy
        </Button>
        <Button onClick={onDone}>I have saved it</Button>
      </div>
      <p role="status" className="mt-1 text-xs">
        {copied}
      </p>
    </section>
  );
}
