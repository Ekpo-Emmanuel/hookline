'use server';

import { redirect } from 'next/navigation';
import { signIn } from '@/lib/auth';

export interface LoginState {
  error?: string;
}

export async function login(_previous: LoginState, form: FormData): Promise<LoginState> {
  const password = form.get('password');
  if (typeof password !== 'string' || !(await signIn(password))) {
    return { error: 'Wrong password' };
  }
  // Always the same place, so that no parameter can redirect to another site.
  redirect('/');
}
