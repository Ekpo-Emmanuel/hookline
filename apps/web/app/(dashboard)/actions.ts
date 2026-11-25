'use server';

import { redirect } from 'next/navigation';
import { signOut } from '@/lib/auth';

/** Needs no session check: it only clears the caller's own cookie. */
export async function logout(): Promise<void> {
  await signOut();
  redirect('/login');
}
