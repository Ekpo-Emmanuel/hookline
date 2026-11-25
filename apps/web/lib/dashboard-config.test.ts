import { describe, expect, it } from 'vitest';
import { loadDashboardConfig } from './dashboard-config';

const valid = {
  DASHBOARD_PASSWORD: 'p'.repeat(16),
  DASHBOARD_SESSION_SECRET: 's'.repeat(32),
};

describe('the dashboard configuration', () => {
  it('accepts the shortest allowed values', () => {
    expect(loadDashboardConfig(valid)).toEqual({
      password: valid.DASHBOARD_PASSWORD,
      sessionSecret: valid.DASHBOARD_SESSION_SECRET,
    });
  });

  it.each([
    ['no password', { DASHBOARD_PASSWORD: undefined }, 'DASHBOARD_PASSWORD'],
    ['a short password', { DASHBOARD_PASSWORD: 'p'.repeat(15) }, 'DASHBOARD_PASSWORD'],
    ['no secret', { DASHBOARD_SESSION_SECRET: undefined }, 'DASHBOARD_SESSION_SECRET'],
    ['a short secret', { DASHBOARD_SESSION_SECRET: 's'.repeat(31) }, 'DASHBOARD_SESSION_SECRET'],
    [
      'one value for both',
      { DASHBOARD_PASSWORD: 'x'.repeat(40), DASHBOARD_SESSION_SECRET: 'x'.repeat(40) },
      'must differ',
    ],
  ])('refuses %s', (_name, change, message) => {
    expect(() => loadDashboardConfig({ ...valid, ...change })).toThrow(message);
  });

  it('never puts a value in its message', () => {
    let message = '';
    try {
      loadDashboardConfig({ DASHBOARD_PASSWORD: 'short-value', DASHBOARD_SESSION_SECRET: 'tiny' });
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain('DASHBOARD_PASSWORD');
    expect(message).not.toMatch(/short-value|tiny/);
  });
});
