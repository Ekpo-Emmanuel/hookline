import type { WriteProblem } from './api-client';
import { visible } from './untrusted';

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

const TEXT: Record<WriteProblem, string> = {
  invalid: 'The API refused this',
  conflict: 'This could not be done because the state has changed',
  'not-found': 'This no longer exists',
  unauthorized: 'The API refused the dashboard. Check that its token keys match the API’s',
  'rate-limited': 'There have been too many requests. Nothing was changed. Try again shortly',
  'unknown-outcome':
    'There was no usable answer, so this may or may not have happened. ' +
    'Check the current state before you try again',
};

export function failure({ problem, messages }: { problem: WriteProblem; messages: string[] }): {
  ok: false;
  error: string;
} {
  // The API's own words help with refused input and conflicts.
  const detail =
    (problem === 'invalid' || problem === 'conflict') && messages.length > 0
      ? `: ${visible(messages.join('; '))}`
      : '';
  return { ok: false, error: `${TEXT[problem]}${detail}.` };
}

export const invalidInput = (): { ok: false; error: string } => ({
  ok: false,
  error: 'These values are not valid.',
});
