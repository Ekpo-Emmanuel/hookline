/**
 * The small pieces that the read pages share. Links here do not prefetch: each automatic
 * refresh would make Next.js fetch every visible link again.
 */
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import type { Problem } from '@/lib/api-client';
import { formatTime, type Health } from '@/lib/format';

export function PageHeader({
  title,
  children,
}: Readonly<{ title: string; children?: React.ReactNode }>) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-base font-semibold">{title}</h1>
      {children}
    </div>
  );
}

const PROBLEM_TEXT: Record<Problem, string> = {
  unreachable:
    'The API did not answer. Check that it is running and that HOOKLINE_API_URL is right.',
  unauthorized: 'The API refused the dashboard. Check that its token keys match the API’s.',
  'not-found': 'The API does not know this.',
  'bad-request': 'The API refused these filters or this page link.',
  'rate-limited': 'There have been too many requests. Wait a minute and try again.',
  unexpected: 'The API gave an answer that the dashboard cannot read. See the server log.',
};

/** `retry` is a plain link, so that it asks the server again. */
export function ErrorState({ problem, retry }: Readonly<{ problem: Problem; retry: string }>) {
  return (
    <div role="alert" className="rounded-md border border-destructive/50 p-4">
      <h2 className="text-sm font-medium text-destructive">Could not load this</h2>
      <p className="mt-1 text-sm">{PROBLEM_TEXT[problem]}</p>
      <a href={retry} className={buttonVariants({ variant: 'outline', className: 'mt-3' })}>
        {problem === 'bad-request' ? 'Start again' : 'Try again'}
      </a>
    </div>
  );
}

export function EmptyState({
  title,
  children,
}: Readonly<{ title: string; children?: React.ReactNode }>) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {children !== undefined && <EmptyDescription>{children}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  );
}

export const Time = ({ value }: Readonly<{ value: string | null }>) =>
  value === null ? (
    <span className="text-muted-foreground">—</span>
  ) : (
    <time dateTime={value}>{formatTime(value)}</time>
  );

const STATUS_VARIANT = {
  pending: 'secondary',
  delivered: 'outline',
  dead: 'destructive',
} as const;

/** The word carries the meaning. The color only repeats it. */
export const StatusBadge = ({ status }: Readonly<{ status: keyof typeof STATUS_VARIANT }>) => (
  <Badge variant={STATUS_VARIANT[status]}>{status}</Badge>
);

const HEALTH_VARIANT = { ok: 'outline', warning: 'secondary', stopped: 'destructive' } as const;

export const HealthBadge = ({ health }: Readonly<{ health: Health }>) => (
  <Badge variant={HEALTH_VARIANT[health.tone]}>{health.label}</Badge>
);

/** The preset's dark primary color is too dim to read as text. */
export const LINK_CLASS = 'text-primary underline underline-offset-2 dark:text-chart-1';

export const TextLink = ({
  href,
  children,
}: Readonly<{ href: string; children: React.ReactNode }>) => (
  <Link prefetch={false} href={href} className={LINK_CLASS}>
    {children}
  </Link>
);

export function Pager({ newest, older }: Readonly<{ newest?: string; older?: string }>) {
  if (newest === undefined && older === undefined) return null;
  return (
    <nav aria-label="Pages" className="mt-3 flex gap-2">
      {newest !== undefined && (
        <Link prefetch={false} href={newest} className={buttonVariants({ variant: 'outline' })}>
          Newest
        </Link>
      )}
      {older !== undefined && (
        <Link prefetch={false} href={older} className={buttonVariants({ variant: 'outline' })}>
          Older
        </Link>
      )}
    </nav>
  );
}

export function Facts({ rows }: Readonly<{ rows: [string, React.ReactNode][] }>) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="min-w-0 break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Untrusted text in a box that scrolls. It can be reached with the keyboard. */
export const TextBlock = ({ label, text }: Readonly<{ label: string; text: string }>) => (
  <pre
    dir="ltr"
    tabIndex={0}
    aria-label={label}
    className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs break-all whitespace-pre-wrap"
  >
    {text}
  </pre>
);
