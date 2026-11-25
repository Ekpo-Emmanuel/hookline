import { redirect } from 'next/navigation';
import { ThemeToggle } from '@/components/theme-toggle';
import { hasSession } from '@/lib/auth';
import { LoginForm } from './login-form';

export default async function LoginPage() {
  if (await hasSession()) redirect('/');

  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-xs">
        <h1 className="mb-4 text-base font-semibold">Sign in to Hookline</h1>
        <LoginForm />
      </div>
    </main>
  );
}
