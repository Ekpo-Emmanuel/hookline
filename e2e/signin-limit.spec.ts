/**
 * Runs after the other files, by its name: it uses up the count that every sign-in of
 * this dashboard shares.
 */
import { expect, test } from './fixtures';

test('GitHub’s return is limited', async ({ request }) => {
  const answers = [];
  for (let i = 0; i < 90; i++) {
    const response = await request.get('/api/auth/callback/github?code=x&state=y', {
      maxRedirects: 0,
    });
    answers.push(response);
    if (response.status() === 429) break;
  }

  const last = answers.at(-1);
  expect(last?.status()).toBe(429);
  expect(Number(last?.headers()['retry-after'])).toBeGreaterThan(0);
  // The count starts at 60: what came before was let through to Better Auth.
  expect(answers.length).toBeGreaterThan(20);
});
