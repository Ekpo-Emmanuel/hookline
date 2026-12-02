import { redirect } from 'next/navigation';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { currentUser, signInMethods } from '@/lib/auth';
import { signInAsLocalDeveloper, signInWithGitHub } from './actions';

/** The address only picks one of these texts, written here. None of it is shown. */
function errorText(error: string): string {
  if (error === 'busy') {
    return 'There have been too many sign-in attempts. Wait a minute and try again.';
  }
  if (error === 'local') {
    return 'Local development sign-in did not succeed. The dashboard’s log says why.';
  }
  return 'Sign-in did not succeed. This GitHub account may not be allowed, or its email may not be verified.';
}

export default async function LoginPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  if (await currentUser()) redirect('/');
  const { error } = await searchParams;
  const methods = signInMethods();

  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-xs">
        <h1 className="mb-4 text-base font-semibold">Sign in to Hookline</h1>
        {error !== undefined && (
          <p role="alert" className="mb-3 text-sm text-destructive">
            {errorText(error)}
          </p>
        )}
        {methods.github && (
          <form action={signInWithGitHub}>
            <Button type="submit" size="lg" className="w-full">
              Sign in with GitHub
            </Button>
          </form>
        )}
        {methods.localDev && (
          <section
            aria-labelledby="local-sign-in"
            className="mt-4 rounded-md border-2 border-dashed border-destructive p-3 first-of-type:mt-0"
          >
            <h2 id="local-sign-in" className="text-sm font-semibold">
              Local development sign-in
            </h2>
            <p className="my-2 text-sm">
              No password. Anyone who can reach this dashboard can sign in. It is for running
              Hookline on your own machine only.
            </p>
            <form action={signInAsLocalDeveloper}>
              <Button type="submit" size="lg" variant="outline" className="w-full">
                Sign in as local developer
              </Button>
            </form>
          </section>
        )}
      </div>
    </main>
  );
}
