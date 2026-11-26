'use server';

import { redirect } from 'next/navigation';
import { startSignIn } from '@/lib/auth';

/** Needs no session: it starts one. It takes no input. */
export async function signInWithGitHub(): Promise<void> {
  redirect(await startSignIn());
}
