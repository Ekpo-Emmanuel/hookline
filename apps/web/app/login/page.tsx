import { redirect } from 'next/navigation';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { currentUser } from '@/lib/auth';
import { signInWithGitHub } from './actions';

export default async function LoginPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  if (await currentUser()) redirect('/');
  // The address only picks between two texts written here. None of it is shown.
  const { error } = await searchParams;

  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-xs">
        <h1 className="mb-4 text-base font-semibold">Sign in to Hookline</h1>
        {error !== undefined && (
          <p role="alert" className="mb-3 text-sm text-destructive">
            {error === 'busy'
              ? 'There have been too many sign-in attempts. Wait a minute and try again.'
              : 'Sign-in did not succeed. This GitHub account may not be allowed, or its email may not be verified.'}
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
