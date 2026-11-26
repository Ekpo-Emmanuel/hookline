import Link from 'next/link';

export default function NotFound() {
  return (
    <>
      <h1 className="text-base font-semibold">Not found</h1>
      <p className="mt-1 text-sm">There is nothing with this ID.</p>
      <Link prefetch={false} href="/" className="text-sm text-primary underline dark:text-chart-1">
        Go to the overview
      </Link>
    </>
  );
}
