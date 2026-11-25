import Link from 'next/link';

// Next.js's own 404 page uses an inline style element, which the policy blocks.
export default function NotFound() {
  return (
    <main className="p-6">
      <h1 className="text-base font-semibold">Page not found</h1>
      <Link href="/" className="text-sm text-primary underline">
        Go to the overview
      </Link>
    </main>
  );
}
