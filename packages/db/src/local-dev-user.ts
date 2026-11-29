/**
 * Creates the one user of the local development sign-in, with its own workspace. Safe
 * to repeat. It never changes a row that is there, and stops if one is not as expected.
 */
import { LOCAL_DEV_USER, LOCAL_DEV_WORKSPACE } from '@hookline/shared/local-only';
import { eq } from 'drizzle-orm';
import type { Database } from './client.js';
import { accounts, users } from './schema/auth.js';
import { workspaceMembers } from './schema/workspace-members.js';
import { workspaces } from './schema/workspaces.js';

export async function seedLocalDevUser(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    const { id, name, email, providerId, accountId } = LOCAL_DEV_USER;
    await tx.insert(users).values({ id, name, email, emailVerified: true }).onConflictDoNothing();
    const [user] = await tx.select({ email: users.email }).from(users).where(eq(users.id, id));
    if (user?.email !== email) {
      throw new Error('Another user holds the ID or email of the local development user');
    }
    await tx.insert(accounts).values({ userId: id, providerId, accountId }).onConflictDoNothing();
    const held = await tx
      .select({ providerId: accounts.providerId, accountId: accounts.accountId })
      .from(accounts)
      .where(eq(accounts.userId, id));
    if (held.length !== 1 || held[0]?.providerId !== providerId) {
      throw new Error('The local development user does not have exactly its own account');
    }
    await tx.insert(workspaces).values(LOCAL_DEV_WORKSPACE).onConflictDoNothing();
    await tx
      .insert(workspaceMembers)
      .values({ workspaceId: LOCAL_DEV_WORKSPACE.id, userId: id, role: 'owner' })
      .onConflictDoNothing();
    const [membership] = await tx
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, id));
    if (membership?.workspaceId !== LOCAL_DEV_WORKSPACE.id) {
      throw new Error('The local development workspace belongs to someone else');
    }
  });
}
