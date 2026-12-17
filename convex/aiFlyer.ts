// "Add with AI" on /submit-event: start a flyer reading, poll its progress, and
// tidy up old flyers. The model call itself is in aiExtract.ts (Node runtime).
//
// AI only fills in the form. Submitting still goes through submissions:submit
// and the existing admin approval; nothing here publishes or approves anything.

import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";

export const MAX_FLYER_BYTES = 10 * 1024 * 1024;
export const FLYER_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const RUNS_PER_HOUR = 15;
const KEEP_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

/** Start reading an uploaded flyer. Returns the id to poll with `get`. */
export const start = mutation({
  args: { fileId: v.id("_storage") },
  handler: async (ctx, { fileId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Sign in to use Add with AI.");

    const file = await ctx.db.system.get(fileId);
    if (!file) throw new Error("The upload didn't finish. Please try again.");
    if (!file.contentType || !FLYER_TYPES.includes(file.contentType)) {
      await ctx.storage.delete(fileId);
      throw new Error("Upload a JPG, PNG, WebP or PDF file.");
    }
    if (file.size > MAX_FLYER_BYTES) {
      await ctx.storage.delete(fileId);
      throw new Error("The file must be 10 MB or smaller.");
    }

    const recent = await ctx.db
      .query("aiExtractions")
      .withIndex("by_user", (q) => q.eq("userId", userId).gt("createdAt", Date.now() - 60 * 60 * 1000))
      .collect();
    if (recent.length >= RUNS_PER_HOUR) {
      throw new Error("You've reached the limit for reading flyers this hour. Please try again later, or add the event manually.");
    }

    const id = await ctx.db.insert("aiExtractions", {
      userId,
      fileId,
      fileType: file.contentType,
      stage: "reading",
      createdAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.aiExtract.run, { id });
    return id;
  },
});

/** Progress and result of a flyer reading (only for the person who started it). */
export const get = query({
  args: { id: v.id("aiExtractions") },
  handler: async (ctx, { id }) => {
    const userId = await getAuthUserId(ctx);
    const row = await ctx.db.get(id);
    if (!row || userId === null || row.userId !== userId) return null;
    return {
      id: row._id,
      stage: row.stage,
      partialText: row.stage === "done" ? null : row.partialText ?? null,
      result: row.result ?? null,
      error: row.error ?? null,
      fileType: row.fileType,
      fileUrl: await ctx.storage.getUrl(row.fileId),
      timings: row.timings ?? null,
    };
  },
});

/** "Remove flyer": delete the upload unless it's already part of a submission. */
export const discard = mutation({
  args: { id: v.id("aiExtractions") },
  handler: async (ctx, { id }) => {
    const userId = await getAuthUserId(ctx);
    const row = await ctx.db.get(id);
    if (!row || userId === null || row.userId !== userId || row.submissionId) return;
    await ctx.storage.delete(row.fileId).catch(() => {});
    await ctx.db.delete(id);
  },
});

// ---------- Used by aiExtract.ts ----------

export const getForRun = internalQuery({
  args: { id: v.id("aiExtractions") },
  handler: async (ctx, { id }) => await ctx.db.get(id),
});

export const update = internalMutation({
  args: {
    id: v.id("aiExtractions"),
    stage: v.optional(v.union(v.literal("reading"), v.literal("identifying"), v.literal("preparing"), v.literal("done"), v.literal("failed"))),
    partialText: v.optional(v.string()),
    rawText: v.optional(v.string()),
    result: v.optional(v.any()),
    model: v.optional(v.string()),
    runId: v.optional(v.string()),
    stopReason: v.optional(v.string()),
    error: v.optional(v.string()),
    timings: v.optional(v.any()),
  },
  handler: async (ctx, { id, ...patch }) => {
    const row = await ctx.db.get(id);
    if (row) await ctx.db.patch(id, patch);
  },
});

// ---------- Retention ----------

/**
 * Daily: delete flyer readings (and their files) older than 30 days that never
 * became a submission, and drop the private flyer from submissions that were
 * decided more than 30 days ago.
 */
export const cleanup = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - KEEP_DAYS * DAY;
    const old = await ctx.db.query("aiExtractions").withIndex("by_created", (q) => q.lt("createdAt", cutoff)).take(200);
    let removed = 0;
    for (const row of old) {
      if (row.submissionId) {
        const s = await ctx.db.get(row.submissionId);
        const decided = s && s.status !== "pending" && s.status !== "publishing" && (s.reviewedAt ?? 0) < cutoff;
        if (s && !decided) continue;
        if (s?.flyerId) await ctx.db.patch(s._id, { flyerId: undefined });
      }
      await ctx.storage.delete(row.fileId).catch(() => {});
      await ctx.db.delete(row._id);
      removed++;
    }
    return { removed };
  },
});

/** "Try again": read the same uploaded flyer again (keeps the file, starts a new run). */
export const retry = mutation({
  args: { id: v.id("aiExtractions") },
  handler: async (ctx, { id }) => {
    const userId = await getAuthUserId(ctx);
    const row = await ctx.db.get(id);
    if (!row || userId === null || row.userId !== userId) throw new Error("That flyer couldn't be found. Please upload it again.");
    if (row.submissionId) throw new Error("This flyer has already been submitted.");
    const recent = await ctx.db
      .query("aiExtractions")
      .withIndex("by_user", (q) => q.eq("userId", userId).gt("createdAt", Date.now() - 60 * 60 * 1000))
      .collect();
    if (recent.length >= RUNS_PER_HOUR) {
      throw new Error("You've reached the limit for reading flyers this hour. Please try again later, or add the event manually.");
    }
    const newId = await ctx.db.insert("aiExtractions", { userId, fileId: row.fileId, fileType: row.fileType, stage: "reading", createdAt: Date.now() });
    await ctx.db.delete(id); // keeps the file: the new run uses it
    await ctx.scheduler.runAfter(0, internal.aiExtract.run, { id: newId });
    return newId;
  },
});
