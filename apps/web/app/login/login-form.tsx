'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { login, type LoginState } from './actions';

const INITIAL: LoginState = {};

export function LoginForm() {
  const [state, action, pending] = useActionState(login, INITIAL);
  const failed = state.error !== undefined;

  return (
    <form action={action}>
      <FieldGroup>
        <Field data-invalid={failed}>
          <FieldLabel htmlFor="password">Password</FieldLabel>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            aria-invalid={failed}
            aria-describedby={failed ? 'password-error' : undefined}
          />
          {failed && <FieldError id="password-error">{state.error}</FieldError>}
        </Field>
        <Button type="submit" size="lg" disabled={pending}>
          Sign in
        </Button>
      </FieldGroup>
    </form>
  );
}
