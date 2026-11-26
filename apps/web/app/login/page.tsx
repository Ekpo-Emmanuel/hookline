import { redirect } from 'next/navigation';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { currentUser } from '@/lib/auth';
import { signInWithGitHub } from './actions';

export default async function LoginPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  if (await currentUser()) redirect('/');
  // Only whether there was an error: its text comes from the address bar.
  const failed = (await searchParams).error !== undefined;

  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-xs">
        <h1 className="mb-4 text-base font-semibold">Sign in to Hookline</h1>
        {failed && (
          <p role="alert" className="mb-3 text-sm text-destructive">
            Sign-in did not succeed. This GitHub account may not be allowed, or its email may not be
            verified.
          </p>
        )}
        <form action={signInWithGitHub}>
          <Button type="submit" size="lg" className="w-full">
            Sign in with GitHub
          </Button>
        </form>
      </div>
    </main>
  );
}
