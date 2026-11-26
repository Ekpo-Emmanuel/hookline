/**
 * The tables of Better Auth, in their own Postgres schema. The dashboard connects with
 * a role that can reach this schema and nothing else, and imports only this module.
 *
 * Written by hand from what `auth generate` produces for Better Auth 1.7.28, with
 * UUIDv7 keys made by Postgres and timestamps with a time zone. The property names are
 * the fields that Better Auth asks for.
 */
import { boolean, index, pgSchema, text, unique } from 'drizzle-orm/pg-core';
import { uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestamptz } from './columns.js';

export const authSchema = pgSchema('auth');

const updatedAt = () =>
  timestamptz()
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const users = authSchema.table(
  'users',
  {
    id: primaryId(),
    name: text().notNull(),
    email: text().notNull(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [unique('users_email_unique').on(table.email)],
);

export const sessions = authSchema.table(
  'sessions',
  {
    id: primaryId(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Stored as it is: whoever can read this table can use these sessions. */
    token: text().notNull(),
    expiresAt: timestamptz().notNull(),
    ipAddress: text(),
    userAgent: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('sessions_token_unique').on(table.token),
    index('sessions_user_id_index').on(table.userId),
  ],
);

export const accounts = authSchema.table(
  'accounts',
  {
    id: primaryId(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    providerId: text().notNull(),
    /** For GitHub, the numeric user ID, which survives a change of username. */
    accountId: text().notNull(),
    // Better Auth has these fields. The token columns are always null here, and there
    // are no passwords.
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamptz(),
    refreshTokenExpiresAt: timestamptz(),
    scope: text(),
    password: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('accounts_provider_id_account_id_unique').on(table.providerId, table.accountId),
    index('accounts_user_id_index').on(table.userId),
  ],
);

export const verifications = authSchema.table(
  'verifications',
  {
    id: primaryId(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamptz().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('verifications_identifier_index').on(table.identifier)],
);
