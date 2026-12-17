import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";

// Fields compared between publishes (images and descriptions are left out on purpose)
const TRACKED = ["title", "start", "end", "allDay", "town", "address", "confirmation", "status"] as const;
const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 90; // older change records are deleted

const snapshotItem = v.object({
  itemId: v.string(),
  slug: v.string(),
  title: v.string(),
  start: v.optional(v.string()),
  end: v.optional(v.string()),
  allDay: v.boolean(),
  town: v.optional(v.string()),
  address: v.optional(v.string()),
  confirmation: v.optional(v.string()),
  status: v.optional(v.string()),
});

// ---------- Used by eventSync.ts ----------

export const getSyncValue = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const row = await ctx.db.query("syncState").withIndex("by_key", (q) => q.eq("key", key)).unique();
    return row?.value ?? null;
  },
});

/** Compare the CMS with the stored snapshot, record changes, and store the new snapshot. */
export const applySnapshot = internalMutation({
  args: { items: v.array(snapshotItem), deploymentId: v.string() },
  handler: async (ctx, { items, deploymentId }) => {
    const now = Date.now();
    const existing = await ctx.db.query("eventSnapshots").collect();
    const firstRun = existing.length === 0;
    const byItem = new Map(existing.map((s) => [s.itemId, s]));
    let updated = 0;
    let removed = 0;

    for (const item of items) {
      const before = byItem.get(item.itemId);
      byItem.delete(item.itemId);
      if (!before) {
        await ctx.db.insert("eventSnapshots", item); // new event: no notification
        continue;
      }
      const changes = TRACKED.flatMap((field) => {
        const from = before[field] === undefined ? undefined : String(before[field]);
        const to = item[field] === undefined ? undefined : String(item[field]);
        return from === to ? [] : [{ field, from, to }];
      });
      if (changes.length > 0) {
        await ctx.db.insert("eventChanges", {
          slug: item.slug,
          title: item.title,
          kind: "updated",
          changes,
          eventStart: item.start,
          detectedAt: now,
        });
        updated++;
      }
      await ctx.db.replace(before._id, item);
    }

    // Anything left was deleted or unpublished
    for (const gone of byItem.values()) {
      if (!firstRun) {
        await ctx.db.insert("eventChanges", {
          slug: gone.slug,
          title: gone.title,
          kind: "removed",
          changes: [],
          eventStart: gone.start,
          detectedAt: now,
        });
        removed++;
      }
      await ctx.db.delete(gone._id);
    }

    // Tidy up old change records
    const old = await ctx.db
      .query("eventChanges")
      .withIndex("by_detected", (q) => q.lt("detectedAt", now - KEEP_DAYS * DAY))
      .take(200);
    for (const row of old) await ctx.db.delete(row._id);

    for (const [key, value] of [
      ["lastDeploymentId", deploymentId],
      ["lastSyncAt", String(now)],
    ]) {
      const row = await ctx.db.query("syncState").withIndex("by_key", (q) => q.eq("key", key)).unique();
      if (row) await ctx.db.patch(row._id, { value });
      else await ctx.db.insert("syncState", { key, value });
    }
    return { firstRun, events: items.length, updated, removed };
  },
});

// ---------- Used by the site ----------

/**
 * Changes to the events this person has saved, newest first. Only changes made
 * after they saved the event count, within the last `days` days.
 */
async function savedEventChanges(ctx: QueryCtx, userId: Id<"users">, days: number, limit: number) {
  const user = await ctx.db.get(userId);
  const seenAt = user?.notificationsSeenAt ?? 0;
  const since = Date.now() - days * DAY;
  const saved = await ctx.db.query("savedEvents").withIndex("by_user", (q) => q.eq("userId", userId)).collect();

  const rows = (
    await Promise.all(
      saved.map((s) =>
        ctx.db
          .query("eventChanges")
          .withIndex("by_slug", (q) => q.eq("slug", s.eventSlug).gt("detectedAt", Math.max(since, s.savedAt)))
          .collect(),
      ),
    )
  ).flat();
  rows.sort((a, b) => b.detectedAt - a.detectedAt);

  return {
    unread: rows.filter((r) => r.detectedAt > seenAt).length,
    total: rows.length,
    items: rows.slice(0, limit).map((r) => ({
      id: r._id,
      slug: r.slug,
      title: r.title,
      kind: r.kind,
      changes: r.changes,
      eventStart: r.eventStart ?? null,
      detectedAt: r.detectedAt,
      unread: r.detectedAt > seenAt,
    })),
  };
}

/** For the header bell: unread count plus the latest few notifications (null when signed out). */
export const summary = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    return await savedEventChanges(ctx, userId, 30, 5);
  },
});

/** For the /notifications page: the full recent history. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    return await savedEventChanges(ctx, userId, KEEP_DAYS, 100);
  },
});

/** Opening notifications marks everything up to now as seen (clears the bubble). */
export const markSeen = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return;
    await ctx.db.patch(userId, { notificationsSeenAt: Date.now() });
  },
});
