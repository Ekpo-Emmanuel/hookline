import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAutoRefresh, type Visibility } from './auto-refresh';
import { destinationHealth } from './format';
import { showsPending } from './refresh-rules';

function fakePage(initial: DocumentVisibilityState = 'visible') {
  const listeners = new Set<() => void>();
  const page = {
    visibilityState: initial,
    addEventListener: (_type: 'visibilitychange', listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: 'visibilitychange', listener: () => void) => {
      listeners.delete(listener);
    },
  } satisfies Visibility;
  return {
    page,
    listeners,
    change(state: DocumentVisibilityState) {
      page.visibilityState = state;
      for (const listener of listeners) listener();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('automatic refresh', () => {
  const refresh = vi.fn();
  beforeEach(() => {
    refresh.mockReset();
  });

  it('refreshes at the interval', () => {
    startAutoRefresh(fakePage().page, refresh, 5000);

    vi.advanceTimersByTime(4999);
    expect(refresh).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(10_001);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('stops while the tab is hidden, and refreshes once on return', () => {
    const tab = fakePage();
    startAutoRefresh(tab.page, refresh, 5000);

    tab.change('hidden');
    vi.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(0);

    tab.change('visible');
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does not start in a hidden tab', () => {
    startAutoRefresh(fakePage('hidden').page, refresh, 5000);

    vi.advanceTimersByTime(60_000);

    expect(refresh).not.toHaveBeenCalled();
  });

  it('runs one timer, however often the tab reports that it is visible', () => {
    const tab = fakePage();
    startAutoRefresh(tab.page, refresh, 5000);
    tab.change('visible');
    tab.change('visible');
    refresh.mockReset();

    vi.advanceTimersByTime(5000);

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing behind when stopped', () => {
    const tab = fakePage();
    const stop = startAutoRefresh(tab.page, refresh, 5000);

    stop();
    vi.advanceTimersByTime(60_000);

    expect(refresh).not.toHaveBeenCalled();
    expect(tab.listeners.size).toBe(0);
  });

  it('is wanted only while something is pending', () => {
    expect(showsPending([{ status: 'delivered' }, { status: 'pending' }])).toBe(true);
    expect(showsPending([{ status: 'delivered' }, { status: 'dead' }])).toBe(false);
    expect(showsPending([])).toBe(false);
  });
});

describe('destination health', () => {
  const circuit = {
    state: 'closed' as const,
    pausedAt: null,
    consecutiveFailures: 0,
    openedAt: null,
    nextProbeAt: null,
  };

  it.each([
    [{}, 'Healthy'],
    [{ consecutiveFailures: 2 }, 'Failing'],
    [{ state: 'open' as const }, 'Circuit open'],
    [{ state: 'half_open' as const }, 'Probing'],
    [{ state: 'open' as const, pausedAt: '2026-01-01T00:00:00.000Z' }, 'Paused'],
  ])('of %j is %s', (change, label) => {
    expect(destinationHealth({ circuit: { ...circuit, ...change } }).label).toBe(label);
  });
});
