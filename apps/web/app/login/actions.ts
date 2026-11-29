'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { signInAllowance, signInMethods, startLocalDevSession, startSignIn } from '@/lib/auth';

/** Counts one sign-in against the limit, and leaves if there is no room. */
async function requireSignInRoom(): Promise<void> {
  const forwardedFor = (await headers()).get('x-forwarded-for');
  if (!(await signInAllowance('sign-in', forwardedFor)).allowed) {
    redirect('/login?error=busy');
  }
}

/** Needs no session: it starts one. It takes no input. */
export async function signInWithGitHub(): Promise<void> {
  if (!signInMethods().github) redirect('/login');
  await requireSignInRoom();
  redirect(await startSignIn());
}

/**
 * The local development sign-in. Needs no session and takes no input. It checks the
 * setting and the request's headers itself, whatever the page showed.
 */
export async function signInAsLocalDeveloper(): Promise<void> {
  await requireSignInRoom();
  redirect((await startLocalDevSession()) ? '/' : '/login?error=local');
}
