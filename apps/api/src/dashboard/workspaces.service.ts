import {
  accounts,
  type Database,
  DEFAULT_WORKSPACE_ID,
  workspaceMembers,
  workspaces,
} from '@hookline/db';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../database.module.js';

@Injectable()
export class WorkspacesService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  /**
   * One workspace per user. The default workspace, with whatever was in it before there
   * were users, goes only to the configured GitHub account, never to whoever signs in
   * first. The GitHub ID is read here, from the database, not taken from the caller.
   */
  async ensure(userId: string): Promise<string> {
    return this.db.transaction(async (tx) => {
      // One at a time per user, so that two first requests make one workspace.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);

      const [member] = await tx
        .select({ workspaceId: workspaceMembers.workspaceId })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, userId));
      if (member) return member.workspaceId;

      // No GitHub account means no such user, or one that did not sign in with GitHub.
      const [account] = await tx
        .select({ githubId: accounts.accountId })
        .from(accounts)
        .where(and(eq(accounts.userId, userId), eq(accounts.providerId, 'github')));
      if (!account) throw new UnauthorizedException();

      if (account.githubId === this.config.defaultWorkspaceOwnerGithubId) {
        // Does nothing if the default workspace already has an owner.
        const claimed = await tx
          .insert(workspaceMembers)
          .values({ workspaceId: DEFAULT_WORKSPACE_ID, userId, role: 'owner' })
          .onConflictDoNothing()
          .returning({ workspaceId: workspaceMembers.workspaceId });
        if (claimed.length > 0) return DEFAULT_WORKSPACE_ID;
      }

      const [workspace] = await tx
        .insert(workspaces)
        .values({ name: 'Personal' })
        .returning({ id: workspaces.id });
      if (!workspace) throw new Error('The workspace was not created');
      await tx
        .insert(workspaceMembers)
        .values({ workspaceId: workspace.id, userId, role: 'owner' });
      return workspace.id;
    });
  }
}
