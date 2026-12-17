import { getAuthUserId } from "@convex-dev/auth/server";
import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

// Slugs come from the Framer CMS, e.g. "halloween-fun-at-mashpee-commons"
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,199}$/;

/** Slugs of the events the signed-in user has saved (empty when signed out). */
export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const rows = await ctx.db
      .query("savedEvents")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    return rows.map((row) => row.eventSlug);
  },
});

/** Save or unsave one event for the signed-in user. */
export const setSaved = mutation({
  args: { eventSlug: v.string(), saved: v.boolean(), occurrenceStart: v.optional(v.number()) },
  handler: async (ctx, { eventSlug, saved, occurrenceStart }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Sign in to save events");
    if (!SLUG_PATTERN.test(eventSlug)) throw new Error("Invalid event");

    const existing = await ctx.db
      .query("savedEvents")
      .withIndex("by_user_and_slug", (q) =>
        q.eq("userId", userId).eq("eventSlug", eventSlug),
      )
      .unique();

    if (saved && existing === null) {
      await ctx.db.insert("savedEvents", { userId, eventSlug, savedAt: Date.now(), ...(occurrenceStart !== undefined ? { occurrenceStart } : {}) });
    } else if (saved && existing !== null && occurrenceStart !== undefined && existing.occurrenceStart !== occurrenceStart) {
      await ctx.db.patch(existing._id, { occurrenceStart });
    } else if (!saved && existing !== null) {
      await ctx.db.delete(existing._id);
    }
    return saved;
  },
});

/** Multi-day events: which date the signed-in user saved, by event slug. */
export const myDates = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return {};
    const rows = await ctx.db.query("savedEvents").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    return Object.fromEntries(rows.filter((r) => r.occurrenceStart !== undefined).map((r) => [r.eventSlug, r.occurrenceStart]));
  },
});
