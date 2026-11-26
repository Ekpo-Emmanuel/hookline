import { describe, expect, it } from 'vitest';
import {
  hasFilters,
  isId,
  pageHref,
  parseAttemptsBefore,
  parseDeliveryQuery,
  parseEventQuery,
} from './query';

const ID = '0199b0a0-1111-7222-8333-944455556666';

describe('IDs from the address bar', () => {
  it('are UUIDs', () => {
    expect(isId(ID)).toBe(true);
    expect(isId(ID.toUpperCase())).toBe(true);
  });

  it.each([
    'stats',
    '..',
    '../sources',
    '..%2Fsources',
    `${ID}/replay`,
    `${ID}?status=dead`,
    `${ID}\n`,
    ` ${ID}`,
    '',
  ])('are nothing else: %j', (value) => {
    expect(isId(value)).toBe(false);
  });
});

describe('list filters', () => {
  it('send only the names they know to the API', () => {
    const query = parseDeliveryQuery({
      status: 'pending',
      limit: '100',
      sort: 'created',
      workspaceId: ID,
    });

    expect(query.api.toString()).toBe('status=pending');
    expect(query.invalid).toEqual([]);
  });

  it('leave out the empty fields that a form sends', () => {
    const query = parseDeliveryQuery({ status: '', sourceId: '', eventType: 'a b&c=d' });

    expect(query.values).toEqual({ eventType: 'a b&c=d' });
    expect(query.api.get('eventType')).toBe('a b&c=d');
    expect([...query.api.keys()]).toEqual(['eventType']);
  });

  it.each([
    ['status', 'gone'],
    ['sourceId', 'abc'],
    ['destinationId', '../x'],
    ['eventType', 'a'.repeat(256)],
    ['from', 'yesterday'],
    ['to', '2026-02-30T10:00'],
    ['from', '2026-01-01T10:00:00Z'],
    ['cursor', 'a b'],
    ['status', ['dead', 'pending']],
  ])('report an unusable %s instead of dropping it: %j', (name, value) => {
    const query = parseDeliveryQuery({ [name]: value });

    expect(query.invalid).toEqual([name]);
    expect(query.api.has(name)).toBe(false);
  });

  it('read times as UTC', () => {
    const query = parseEventQuery({ from: '2026-01-31T23:30', to: '2026-02-01T00:00:05' });

    expect(query.api.get('from')).toBe('2026-01-31T23:30:00.000Z');
    expect(query.api.get('to')).toBe('2026-02-01T00:00:05.000Z');
    expect(query.values['from']).toBe('2026-01-31T23:30');
  });

  it('do not take delivery filters for events', () => {
    expect(parseEventQuery({ status: 'dead', destinationId: ID }).api.toString()).toBe('');
  });

  it('order the dead-letter queue by the time of death', () => {
    expect(parseDeliveryQuery({ status: 'dead' }).api.get('sort')).toBe('died');
    expect(parseDeliveryQuery({ status: 'delivered' }).api.has('sort')).toBe(false);
  });
});

describe('page links', () => {
  const query = parseDeliveryQuery({ status: 'dead', cursor: 'abc' });

  it('keep the filters with an older cursor', () => {
    expect(pageHref('/deliveries', query, 'next')).toBe('/deliveries?status=dead&cursor=next');
  });

  it('drop the cursor for the newest page', () => {
    expect(pageHref('/deliveries', query)).toBe('/deliveries?status=dead');
    expect(pageHref('/events', parseEventQuery({}))).toBe('/events');
  });

  it('do not count a cursor as a filter', () => {
    expect(hasFilters(parseEventQuery({ cursor: 'abc' }))).toBe(false);
    expect(hasFilters(query)).toBe(true);
  });

  it('take a plain positive number for older attempts', () => {
    expect(parseAttemptsBefore({ attemptsBefore: '12' })).toBe(12);
    for (const value of ['0', '-1', '1.5', '1e3', 'x', '', undefined]) {
      expect(parseAttemptsBefore({ attemptsBefore: value })).toBeUndefined();
    }
  });
});
