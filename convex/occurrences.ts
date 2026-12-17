// Multi-day events: every date and time of an event series.
//
// The Framer CMS keeps ONE item per event (so lists show one card), with Start =
// the first date, End = that date's end, "Last Date" = when the final date ends
// and "Multiple Dates" = true. The individual dates live here, so the event page
// can list them, people can save one date, and admins can edit or cancel a
// single date or the whole series. Changes are pushed to the CMS by
// framerPublish:syncSeries and announced to people who saved the event.

import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";

const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/;
const MAX_DATES = 31;

export const dateValidator = v.object({ startAt: v.number(), endAt: v.optional(v.number()) });

async function requireAdmin(ctx: MutationCtx): Promise<Id<"users">> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Sign in to continue.");
  const user = await ctx.db.get(userId);
  if (!user?.isAdmin) throw new Error("Only Convene admins can change event dates.");
  return userId;
}

const fmt = (ms: number, allDay = false) =>
  new Date(ms).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", ...(allDay ? {} : { hour: "numeric", minute: "2-digit" }), timeZone: "UTC" });

/** All dates of one event (scheduled and cancelled), earliest first. Empty for single-date events. */
export const forSlug = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    if (!SLUG.test(slug)) return [];
    const rows = await ctx.db.query("eventOccurrences").withIndex("by_slug", (q) => q.eq("slug", slug)).collect();
    return rows.map((r) => ({ id: r._id, startAt: r.startAt, endAt: r.endAt ?? null, status: r.status }));
  },
});

/** For list filtering: scheduled dates of the given events that have several (max 60 slugs). */
export const forSlugs = query({
  args: { slugs: v.array(v.string()) },
  handler: async (ctx, { slugs }) => {
    const out: Record<string, { startAt: number; endAt: number | null }[]> = {};
    for (const slug of slugs.slice(0, 60)) {
      if (!SLUG.test(slug)) continue;
      const rows = await ctx.db.query("eventOccurrences").withIndex("by_slug", (q) => q.eq("slug", slug)).collect();
      const live = rows.filter((r) => r.status === "scheduled")
      if (rows.length > 1) out[slug] = live.map((r) => ({ startAt: r.startAt, endAt: r.endAt ?? null }));
    }
    return out;
  },
});

/** Replace an event's dates (after a submission or edit is published). Keeps cancelled dates out. */
export const replaceForSlug = internalMutation({
  args: { slug: v.string(), dates: v.array(dateValidator), submissionId: v.optional(v.id("eventSubmissions")) },
  handler: async (ctx, { slug, dates, submissionId }) => {
    const old = await ctx.db.query("eventOccurrences").withIndex("by_slug", (q) => q.eq("slug", slug)).collect();
    for (const r of old) await ctx.db.delete(r._id);
    if (dates.length < 2) return { count: 0 }; // single-date events need no rows
    for (const d of [...dates].sort((a, b) => a.startAt - b.startAt)) {
      await ctx.db.insert("eventOccurrences", { slug, startAt: d.startAt, endAt: d.endAt, status: "scheduled", submissionId, updatedAt: Date.now() });
    }
    return { count: dates.length };
  },
});

export const scheduledForSlug = internalQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const rows = await ctx.db.query("eventOccurrences").withIndex("by_slug", (q) => q.eq("slug", slug)).collect();
    return rows.filter((r) => r.status === "scheduled").sort((a, b) => a.startAt - b.startAt).map((r) => ({ startAt: r.startAt, endAt: r.endAt }));
  },
});

/** Tell people who saved this event what changed (shown by the notification bell). */
async function announce(ctx: MutationCtx, slug: string, title: string, changes: { field: string; from?: string; to?: string }[], removed = false) {
  const rows = await ctx.db.query("eventOccurrences").withIndex("by_slug", (q) => q.eq("slug", slug)).collect();
  const first = rows.filter((r) => r.status === "scheduled").sort((a, b) => a.startAt - b.startAt)[0];
  await ctx.db.insert("eventChanges", {
    slug,
    title,
    kind: removed ? "removed" : "updated",
    changes,
    eventStart: first ? new Date(first.startAt).toISOString() : undefined,
    detectedAt: Date.now(),
  });
}

/** Keep the organizer's submission in step, so their next edit starts from what's live. */
async function syncSubmission(ctx: MutationCtx, slug: string) {
  const rows = (await ctx.db.query("eventOccurrences").withIndex("by_slug", (q) => q.eq("slug", slug)).collect())
    .filter((r) => r.status === "scheduled")
    .sort((a, b) => a.startAt - b.startAt);
  const submission = rows[0]?.submissionId ? await ctx.db.get(rows[0].submissionId) : null;
  if (!submission || rows.length === 0) return;
  await ctx.db.patch(submission._id, {
    startAt: rows[0].startAt,
    endAt: rows[0].endAt,
    extraDates: rows.slice(1).map((r) => ({ startAt: r.startAt, endAt: r.endAt })),
  });
}

/** Admin: change one date's start/end. */
export const adminUpdate = mutation({
  args: { id: v.id("eventOccurrences"), startAt: v.number(), endAt: v.optional(v.number()), title: v.string() },
  handler: async (ctx, { id, startAt, endAt, title }) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.status !== "scheduled") throw new Error("That date can't be changed.");
    if (!Number.isFinite(startAt)) throw new Error("Choose a date.");
    if (endAt !== undefined && endAt < startAt) throw new Error("The end must be after the start.");
    await ctx.db.patch(id, { startAt, endAt, updatedAt: Date.now() });
    await announce(ctx, row.slug, title, [{ field: "occurrence", from: fmt(row.startAt), to: fmt(startAt) }]);
    await syncSubmission(ctx, row.slug);
    await ctx.scheduler.runAfter(0, internal.framerPublish.syncSeries, { slug: row.slug });
  },
});

/** Admin: cancel one date. Cancelling the last remaining date removes the event. */
export const adminCancel = mutation({
  args: { id: v.id("eventOccurrences"), title: v.string() },
  handler: async (ctx, { id, title }) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.status !== "scheduled") throw new Error("That date is already cancelled.");
    await ctx.db.patch(id, { status: "cancelled", updatedAt: Date.now() });
    await announce(ctx, row.slug, title, [{ field: "occurrence", from: fmt(row.startAt), to: "Cancelled" }]);
    await syncSubmission(ctx, row.slug);
    await ctx.scheduler.runAfter(0, internal.framerPublish.syncSeries, { slug: row.slug });
  },
});

/** Admin: add a date. For an event that had one date, its current date (from the CMS) is kept as the first. */
export const adminAdd = mutation({
  args: { slug: v.string(), title: v.string(), startAt: v.number(), endAt: v.optional(v.number()), current: v.optional(dateValidator) },
  handler: async (ctx, { slug, title, startAt, endAt, current }) => {
    await requireAdmin(ctx);
    if (!SLUG.test(slug)) throw new Error("Invalid event.");
    if (endAt !== undefined && endAt < startAt) throw new Error("The end must be after the start.");
    const rows = await ctx.db.query("eventOccurrences").withIndex("by_slug", (q) => q.eq("slug", slug)).collect();
    if (rows.filter((r) => r.status === "scheduled").length >= MAX_DATES) throw new Error(`An event can have up to ${MAX_DATES} dates.`);
    if (rows.length === 0) {
      if (!current) throw new Error("The event's current date is missing.");
      const submission = await ctx.db.query("eventSubmissions").filter((q) => q.eq(q.field("publishedSlug"), slug)).first();
      await ctx.db.insert("eventOccurrences", { slug, startAt: current.startAt, endAt: current.endAt, status: "scheduled", submissionId: submission?._id, updatedAt: Date.now() });
    }
    const submissionId = rows[0]?.submissionId;
    await ctx.db.insert("eventOccurrences", { slug, startAt, endAt, status: "scheduled", submissionId, updatedAt: Date.now() });
    await announce(ctx, slug, title, [{ field: "occurrence", from: "", to: `Added ${fmt(startAt)}` }]);
    await syncSubmission(ctx, slug);
    await ctx.scheduler.runAfter(0, internal.framerPublish.syncSeries, { slug });
  },
});

/** Admin: cancel the whole series (removes the event from the site). */
export const adminCancelSeries = mutation({
  args: { slug: v.string(), title: v.string() },
  handler: async (ctx, { slug, title }) => {
    await requireAdmin(ctx);
    const rows = await ctx.db.query("eventOccurrences").withIndex("by_slug", (q) => q.eq("slug", slug)).collect();
    for (const r of rows) if (r.status === "scheduled") await ctx.db.patch(r._id, { status: "cancelled", updatedAt: Date.now() });
    const submission = await ctx.db.query("eventSubmissions").filter((q) => q.eq(q.field("publishedSlug"), slug)).first();
    if (submission && submission.status === "published") await ctx.db.patch(submission._id, { status: "cancelled" });
    await ctx.scheduler.runAfter(0, internal.framerPublish.syncSeries, { slug, removeAll: true });
  },
});
