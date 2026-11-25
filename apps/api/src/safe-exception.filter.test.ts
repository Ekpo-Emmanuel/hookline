import { DrizzleQueryError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { describe as describeError } from './safe-exception.filter.js';

describe('error logging', () => {
  it.each([new Error('connection refused'), undefined])(
    'never includes query parameters (cause: %s)',
    (cause) => {
      const error = new DrizzleQueryError('insert into events', ['sensitive-body'], cause);

      expect(describeError(error)).not.toContain('sensitive-body');
    },
  );

  it('keeps the underlying cause', () => {
    const error = new DrizzleQueryError('select 1', [], new Error('connection refused'));

    expect(describeError(error)).toContain('connection refused');
  });
});
