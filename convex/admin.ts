import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";

/**
 * Admin-only (not callable from the website): delete a user and everything
 * tied to them — password login, sessions, refresh tokens, verification
 * codes and saved events. Run with:
 *   npx convex run admin:deleteUserByEmail '{"email":"someone@example.com"}'
 */
export const deleteUserByEmail = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const accounts = await ctx.db
      .query("authAccounts")
      .withIndex("providerAndAccountId", (q) => q.eq("provider", "password").eq("providerAccountId", email))
      .collect();
    if (accounts.length === 0) return { deleted: false, reason: "No account with that email" };

    const counts = { users: 0, accounts: 0, sessions: 0, refreshTokens: 0, verificationCodes: 0, savedEvents: 0 };
    for (const account of accounts) {
      const userId = account.userId;
      for (const code of await ctx.db.query("authVerificationCodes").withIndex("accountId", (q) => q.eq("accountId", account._id)).collect()) {
        await ctx.db.delete(code._id); counts.verificationCodes++;
      }
      for (const session of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId)).collect()) {
        for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", session._id)).collect()) {
          await ctx.db.delete(t._id); counts.refreshTokens++;
        }
        await ctx.db.delete(session._id); counts.sessions++;
      }
      for (const row of await ctx.db.query("savedEvents").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) {
        await ctx.db.delete(row._id); counts.savedEvents++;
      }
      await ctx.db.delete(account._id); counts.accounts++;
      if (await ctx.db.get(userId)) { await ctx.db.delete(userId); counts.users++; }
    }
    return { deleted: true, counts };
  },
});

/**
 * Admin-only: re-key saved events after event slugs change in the Framer CMS.
 * `mapping` is [oldSlug, newSlug] pairs. With keepOld=true the new rows are
 * added alongside the old ones (so a site still using old slugs keeps
 * working); run again with keepOld=false to remove the old rows.
 */
export const renameSavedEventSlugs = internalMutation({
  args: { mapping: v.array(v.array(v.string())), keepOld: v.boolean() },
  handler: async (ctx, { mapping, keepOld }) => {
    let added = 0;
    let removed = 0;
    for (const [oldSlug, newSlug] of mapping) {
      const rows = (await ctx.db.query("savedEvents").collect()).filter((r) => r.eventSlug === oldSlug);
      for (const row of rows) {
        const exists = await ctx.db
          .query("savedEvents")
          .withIndex("by_user_and_slug", (q) => q.eq("userId", row.userId).eq("eventSlug", newSlug))
          .unique();
        if (!exists) {
          await ctx.db.insert("savedEvents", { userId: row.userId, eventSlug: newSlug, savedAt: row.savedAt });
          added++;
        }
        if (!keepOld) {
          await ctx.db.delete(row._id);
          removed++;
        }
      }
    }
    return { added, removed };
  },
});

/**
 * Admin-only (not callable from the website): let an account review event
 * submissions, or take that away. Run with:
 *   npx convex run admin:setAdmin '{"email":"someone@example.com","isAdmin":true}'
 */
export const setAdmin = internalMutation({
  args: { email: v.string(), isAdmin: v.boolean() },
  handler: async (ctx, { email, isAdmin }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .unique();
    if (!user) return { updated: false, reason: "No account with that email" };
    await ctx.db.patch(user._id, { isAdmin });
    return { updated: true };
  },
});

/**
 * Admin-only (not callable from the website): delete every event submission
 * (with its uploaded image and any edit/cancel requests) made by an account — e.g. after testing. Run with:
 *   npx convex run admin:deleteSubmissionsByEmail '{"email":"someone@example.com"}'
 */
export const deleteSubmissionsByEmail = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .unique();
    if (!user) return { deleted: 0 };
    const rows = await ctx.db
      .query("eventSubmissions")
      .withIndex("by_submitter", (q) => q.eq("submittedBy", user._id))
      .collect();
    let requests = 0;
    for (const row of rows) {
      for (const r of await ctx.db.query("eventEditRequests").withIndex("by_submission", (q) => q.eq("submissionId", row._id)).collect()) {
        if (r.proposed?.imageId && r.proposed.imageId !== row.imageId) await ctx.storage.delete(r.proposed.imageId);
        await ctx.db.delete(r._id);
        requests++;
      }
      if (row.imageId) await ctx.storage.delete(row.imageId);
      await ctx.db.delete(row._id);
    }
    return { deleted: rows.length, requests };
  },
});

/**
 * Admin-only (not callable from the website): add or remove example change
 * records, for testing notifications without editing real events.
 */
export const addTestChanges = internalMutation({
  args: {
    rows: v.array(
      v.object({
        slug: v.string(),
        title: v.string(),
        kind: v.union(v.literal("updated"), v.literal("removed")),
        changes: v.array(v.object({ field: v.string(), from: v.optional(v.string()), to: v.optional(v.string()) })),
      }),
    ),
  },
  handler: async (ctx, { rows }) => {
    const ids = [];
    for (const row of rows) ids.push(await ctx.db.insert("eventChanges", { ...row, detectedAt: Date.now() }));
    return ids;
  },
});

export const deleteChanges = internalMutation({
  args: { ids: v.array(v.id("eventChanges")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) await ctx.db.delete(id);
    return { deleted: ids.length };
  },
});

/** Admin-only: remove edit/cancel requests whose submission no longer exists. */
export const deleteOrphanRequests = internalMutation({
  args: {},
  handler: async (ctx) => {
    let deleted = 0;
    for (const r of await ctx.db.query("eventEditRequests").collect()) {
      if (!(await ctx.db.get(r.submissionId))) {
        if (r.proposed?.imageId) await ctx.storage.delete(r.proposed.imageId);
        await ctx.db.delete(r._id);
        deleted++;
      }
    }
    return { deleted };
  },
});

/** Fixture collection: an upload URL for a test flyer (run from the terminal only). */
export const fixtureUploadUrl = internalMutation({
  args: {},
  handler: async (ctx) => await ctx.storage.generateUploadUrl(),
});

/** Fixture collection: delete test flyer files after the runs. */
export const deleteFiles = internalMutation({
  args: { ids: v.array(v.id("_storage")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) await ctx.storage.delete(id).catch(() => {});
    return { deleted: ids.length };
  },
});

/** Fixture collection: a URL for a stored test file. */
export const fileUrl = internalQuery({
  args: { id: v.id("_storage") },
  handler: async (ctx, { id }) => await ctx.storage.getUrl(id),
});
