/**
 * Keyset pagination, newest first. A cursor is the sort time and ID of the last row of
 * a page. It is a position, not a permission: every query still filters by workspace.
 */
import { BadRequestException } from '@nestjs/common';
import { type AnyColumn, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

export const limitField = z.coerce
  .number()
  .int()
  .min(1)
  .max(MAX_PAGE_SIZE)
  .default(DEFAULT_PAGE_SIZE);

/** An ISO 8601 time with a time zone, for filters. */
export const timeField = z.iso.datetime({ offset: true });

/**
 * A timestamp as Postgres holds it. A JavaScript Date drops the microseconds, so a
 * cursor built from one would skip or repeat rows within the same millisecond.
 */
export const exactTime = (column: AnyColumn | SQL) =>
  sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

const isRealTime = (value: string) => {
  const millisecondForm = `${value.slice(0, 23)}Z`;
  const parsed = new Date(millisecondForm);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === millisecondForm;
};

export const exactTimeField = z.string().regex(EXACT_TIME).refine(isRealTime, 'not a real time');

const cursorContent = z.strictObject({
  /** The order the cursor belongs to. */
  o: z.string(),
  t: exactTimeField,
  id: z.uuid(),
});

export interface Position {
  time: string;
  id: string;
}

export const encodeCursor = (order: string, { time, id }: Position) =>
  Buffer.from(JSON.stringify({ o: order, t: time, id })).toString('base64url');

export function decodeCursor(order: string, cursor: string | undefined): Position | undefined {
  if (cursor === undefined) return undefined;
  let content: unknown;
  try {
    content = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    content = undefined;
  }
  const parsed = cursorContent.safeParse(content);
  if (!parsed.success || parsed.data.o !== order) {
    throw new BadRequestException(['cursor: not valid for this list']);
  }
  return { time: parsed.data.t, id: parsed.data.id };
}

/** Rows that come after the position, in (time DESC, id DESC) order. */
export const after = (time: AnyColumn, id: AnyColumn, position: Position): SQL =>
  sql`(${time}, ${id}) < (${position.time}::timestamptz, ${position.id}::uuid)`;

/** Takes `limit + 1` rows and returns the page and the cursor for the next one. */
export function toPage<T extends { id: string; cursorTime: string }>(
  order: string,
  rows: T[],
  limit: number,
) {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(({ cursorTime: _cursorTime, ...item }) => item),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor(order, { time: last.cursorTime, id: last.id })
        : null,
  };
}
