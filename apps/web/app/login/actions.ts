'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { signInAllowance, startSignIn } from '@/lib/auth';

/** Needs no session: it starts one. It takes no input. */
export async function signInWithGitHub(): Promise<void> {
  const forwardedFor = (await headers()).get('x-forwarded-for');
  if (!(await signInAllowance('sign-in', forwardedFor)).allowed) {
    redirect('/login?error=busy');
  }
  redirect(await startSignIn());
}
