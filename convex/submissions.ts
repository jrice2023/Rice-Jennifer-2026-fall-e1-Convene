import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { v } from "convex/values";

// The Events CMS "Town" options — submissions must use one of these so the
// town filter and "You might also like" keep working.
export const TOWNS = [
  "Barnstable Village", "Centerville", "Cotuit", "Hyannis", "Marstons Mills", "Osterville", "West Barnstable",
  "Bourne", "Brewster", "Chatham", "Dennis", "Eastham", "Falmouth", "Harwich", "Mashpee", "Orleans",
  "Provincetown", "Sandwich", "Truro", "Wellfleet", "Yarmouth",
];

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function clean(value: string, label: string, max: number, required = true): string {
  const trimmed = value.trim();
  if (required && !trimmed) throw new Error(`${label} is required.`);
  if (trimmed.length > max) throw new Error(`${label} must be ${max} characters or fewer.`);
  return trimmed;
}

async function requireAdmin(ctx: QueryCtx): Promise<Id<"users">> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Sign in to continue.");
  const user = await ctx.db.get(userId);
  if (!user?.isAdmin) throw new Error("Only Convene admins can review submissions.");
  return userId;
}

/** A submission as shown on the site, with a viewable image URL. */
async function present(ctx: QueryCtx, s: Doc<"eventSubmissions">) {
  return {
    id: s._id,
    title: s.title,
    startAt: s.startAt,
    endAt: s.endAt ?? null,
    allDay: s.allDay,
    venue: s.venue ?? null,
    address: s.address,
    town: s.town,
    description: s.description,
    organizerName: s.organizerName,
    website: s.website ?? null,
    imageUrl: s.imageId ? await ctx.storage.getUrl(s.imageId) : null,
    status: s.status,
    submittedAt: s.submittedAt,
    submitterName: s.submitterName,
    submitterEmail: s.submitterEmail,
    reviewedAt: s.reviewedAt ?? null,
    reviewNote: s.reviewNote ?? null,
    publishedSlug: s.publishedSlug ?? null,
    method: s.method ?? "manual",
    extraDates: s.extraDates ?? [],
    costType: s.costType ?? null,
    costAmount: s.costAmount ?? null,
  };
}

const eventFields = {
  title: v.string(),
  startAt: v.number(),
  endAt: v.optional(v.number()),
  allDay: v.boolean(),
  venue: v.optional(v.string()),
  address: v.string(),
  town: v.string(),
  description: v.string(),
  website: v.optional(v.string()),
  imageId: v.optional(v.id("_storage")),
  // Multi-day events: the dates after the first
  extraDates: v.optional(v.array(v.object({ startAt: v.number(), endAt: v.optional(v.number()) }))),
  // Cost (optional)
  costType: v.optional(v.union(v.literal("free"), v.literal("donation"), v.literal("paid"))),
  costAmount: v.optional(v.number()),
};

type EventInput = {
  title: string;
  startAt: number;
  endAt?: number;
  allDay: boolean;
  venue?: string;
  address: string;
  town: string;
  description: string;
  website?: string;
  imageId?: Id<"_storage">;
  extraDates?: { startAt: number; endAt?: number }[];
  costType?: "free" | "donation" | "paid";
  costAmount?: number;
};

/** Check and tidy the event details from the form (used for new submissions and edits). */
async function validateEvent(ctx: MutationCtx, args: EventInput): Promise<EventInput> {
  const title = clean(args.title, "Event name", 120);
  const address = clean(args.address, "Street address", 200);
  const description = clean(args.description, "Description", 2000);
  const venue = args.venue ? clean(args.venue, "Venue", 120, false) || undefined : undefined;
  if (!TOWNS.includes(args.town)) throw new Error("Choose a town from the list.");

  let website: string | undefined;
  if (args.website?.trim()) {
    website = clean(args.website, "Website", 300);
    if (!/^https?:\/\/\S+\.\S+/.test(website)) throw new Error("Website must start with http:// or https://");
  }

  if (!Number.isFinite(args.startAt)) throw new Error("Start date is required.");
  if (args.startAt < Date.now() - 2 * 24 * 60 * 60 * 1000) throw new Error("The start date has already passed.");
  if (args.endAt !== undefined && args.endAt < args.startAt) throw new Error("The end must be after the start.");

  if (args.imageId) {
    const file = await ctx.db.system.get(args.imageId);
    if (!file) throw new Error("The image upload didn't finish. Please try again.");
    if (!file.contentType?.startsWith("image/")) throw new Error("The image must be a JPG, PNG or WebP file.");
    if (file.size > MAX_IMAGE_BYTES) throw new Error("The image must be 5 MB or smaller.");
  }

  // Extra dates: valid, not in the past, no repeats of the first date, earliest first
  let extraDates: { startAt: number; endAt?: number }[] | undefined;
  if (args.extraDates?.length) {
    if (args.extraDates.length > 30) throw new Error("An event can have up to 31 dates.");
    const seen = new Set([args.startAt]);
    extraDates = [];
    for (const d of args.extraDates) {
      if (!Number.isFinite(d.startAt)) throw new Error("Every added date needs a date.");
      if (d.startAt < Date.now() - 2 * 24 * 60 * 60 * 1000) throw new Error("One of the added dates has already passed.");
      if (d.endAt !== undefined && d.endAt < d.startAt) throw new Error("Each added date must end after it starts.");
      if (seen.has(d.startAt)) continue;
      seen.add(d.startAt);
      extraDates.push({ startAt: d.startAt, ...(d.endAt !== undefined ? { endAt: d.endAt } : {}) });
    }
    extraDates.sort((a, b) => a.startAt - b.startAt);
    if (extraDates.length && extraDates[0].startAt < args.startAt) throw new Error("Put the earliest date first.");
    if (!extraDates.length) extraDates = undefined;
  }

  // Cost: a paid event needs an amount; a donation can suggest one; free has none
  let costAmount: number | undefined;
  if (args.costType === "paid" || args.costType === "donation") {
    if (args.costAmount !== undefined) {
      if (!Number.isFinite(args.costAmount) || args.costAmount <= 0 || args.costAmount > 10000) throw new Error("Enter a cost between $0.01 and $10,000.");
      costAmount = Math.round(args.costAmount * 100) / 100;
    } else if (args.costType === "paid") throw new Error("Enter the price, or choose Free or Donation-based.");
  }

  return { title, startAt: args.startAt, endAt: args.endAt, allDay: args.allDay, venue, address, town: args.town, description, website, imageId: args.imageId, extraDates, costType: args.costType, costAmount };
}

/** Upload URL for the optional event image (signed-in users only). */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    if ((await getAuthUserId(ctx)) === null) throw new Error("Sign in to submit an event.");
    return await ctx.storage.generateUploadUrl();
  },
});

/** Submit an event for review. */
export const submit = mutation({
  args: {
    ...eventFields,
    organizerName: v.string(),
    // "Add with AI": the flyer reading this form was filled from, and the
    // review notes for admins (which fields the AI was unsure about, etc.)
    extractionId: v.optional(v.id("aiExtractions")),
    aiReview: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Sign in to submit an event.");
    const user = await ctx.db.get(userId);
    if (!user?.email) throw new Error("Your account needs an email address to submit events.");

    const { organizerName: rawOrganizer, extractionId, aiReview, ...event } = args;
    // Classroom demo responses (fixtures) can never become real submissions
    if (aiReview && typeof aiReview === "object" && (aiReview as { demo?: unknown }).demo) {
      throw new Error("Demo responses can't be submitted. Switch off demo mode to submit a real event.");
    }
    const details = await validateEvent(ctx, event);
    const organizerName = clean(rawOrganizer, "Organizer", 120);

    let extraction = null;
    if (extractionId) {
      extraction = await ctx.db.get(extractionId);
      if (!extraction || extraction.userId !== userId) throw new Error("That flyer reading couldn't be found. Please try again.");
      if (extraction.submissionId) throw new Error("This flyer has already been submitted.");
    }
    const review = extraction ? JSON.parse(JSON.stringify(aiReview ?? {}).slice(0, 20000)) : undefined;

    const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.name || user.email;
    const id = await ctx.db.insert("eventSubmissions", {
      submittedBy: userId,
      submitterName: name,
      submitterEmail: user.email,
      ...details,
      organizerName,
      status: "pending",
      submittedAt: Date.now(),
      method: extraction ? "ai" : "manual",
      ...(extraction ? { flyerId: extraction.fileId, extractionId: extraction._id, aiReview: review } : {}),
    });
    if (extraction) await ctx.db.patch(extraction._id, { submissionId: id });
    return id;
  },
});

/** The signed-in user's own submissions, newest first. */
export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const rows = await ctx.db
      .query("eventSubmissions")
      .withIndex("by_submitter", (q) => q.eq("submittedBy", userId))
      .order("desc")
      .take(50);
    return await Promise.all(
      rows.map(async (row) => {
        const latest = await ctx.db
          .query("eventEditRequests")
          .withIndex("by_submission", (q) => q.eq("submissionId", row._id))
          .order("desc")
          .first();
        return {
          ...(await present(ctx, row)),
          request: latest
            ? { kind: latest.kind, status: latest.status, reviewNote: latest.reviewNote ?? null, requestedAt: latest.requestedAt }
            : null,
        };
      }),
    );
  },
});

/**
 * Event detail page: the signed-in visitor's own published submission for this
 * event (so they can edit or cancel it there), or null.
 */
export const mineForSlug = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const rows = await ctx.db
      .query("eventSubmissions")
      .withIndex("by_submitter", (q) => q.eq("submittedBy", userId))
      .collect();
    const row = rows.find((r) => r.status === "published" && r.publishedSlug === slug);
    if (!row) return null;
    const latest = await ctx.db
      .query("eventEditRequests")
      .withIndex("by_submission", (q) => q.eq("submissionId", row._id))
      .order("desc")
      .first();
    return {
      id: row._id,
      title: row.title,
      request: latest ? { kind: latest.kind, status: latest.status, reviewNote: latest.reviewNote ?? null } : null,
    };
  },
});

/** Admin page: every submission, newest first. */
export const listForReview = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await ctx.db.query("eventSubmissions").order("desc").take(200);
    // Admins also see the private original flyer and the AI review notes
    return await Promise.all(
      rows.map(async (row) => ({
        ...(await present(ctx, row)),
        flyerUrl: row.flyerId ? await ctx.storage.getUrl(row.flyerId) : null,
        aiReview: row.aiReview ?? null,
      })),
    );
  },
});

/** Approve a submission: it is added to the Events CMS and the site is republished. */
export const approve = mutation({
  args: { id: v.id("eventSubmissions") },
  handler: async (ctx, { id }) => {
    const adminId = await requireAdmin(ctx);
    const submission = await ctx.db.get(id);
    if (!submission) throw new Error("Submission not found.");
    if (submission.status !== "pending" && submission.status !== "failed") {
      throw new Error("Only pending submissions (or ones that failed to publish) can be approved.");
    }
    await ctx.db.patch(id, { status: "publishing", reviewedBy: adminId, reviewedAt: Date.now(), reviewNote: undefined });
    await ctx.scheduler.runAfter(0, internal.framerPublish.publishSubmission, { id });
  },
});

/** Decline a submission, optionally with a reason the submitter can see. */
export const decline = mutation({
  args: { id: v.id("eventSubmissions"), reason: v.optional(v.string()) },
  handler: async (ctx, { id, reason }) => {
    const adminId = await requireAdmin(ctx);
    const submission = await ctx.db.get(id);
    if (!submission) throw new Error("Submission not found.");
    if (submission.status !== "pending") throw new Error("Only pending submissions can be declined.");
    const note = reason ? clean(reason, "Reason", 500, false) || undefined : undefined;
    await ctx.db.patch(id, { status: "declined", reviewedBy: adminId, reviewedAt: Date.now(), reviewNote: note });
  },
});

// ---------- Used by the publishing action ----------

export const getForPublishing = internalQuery({
  args: { id: v.id("eventSubmissions") },
  handler: async (ctx, { id }) => {
    const submission = await ctx.db.get(id);
    if (!submission) return null;
    return { ...submission, imageUrl: submission.imageId ? await ctx.storage.getUrl(submission.imageId) : null };
  },
});

export const markPublished = internalMutation({
  args: { id: v.id("eventSubmissions"), slug: v.string() },
  handler: async (ctx, { id, slug }) => {
    await ctx.db.patch(id, { status: "published", publishedSlug: slug, reviewNote: undefined });
  },
});

export const markFailed = internalMutation({
  args: { id: v.id("eventSubmissions"), error: v.string() },
  handler: async (ctx, { id, error }) => {
    await ctx.db.patch(id, { status: "failed", reviewNote: error.slice(0, 500) });
  },
});

/** Number of submissions waiting for review — for admins only (null for everyone else). */
export const pendingCount = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const user = await ctx.db.get(userId);
    if (!user?.isAdmin) return null;
    const pending = await ctx.db
      .query("eventSubmissions")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .take(100);
    const requests = await ctx.db
      .query("eventEditRequests")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .take(100);
    return pending.length + requests.length;
  },
});

// ---------- Organizers editing or cancelling their published events ----------

const EDITABLE = ["title", "startAt", "endAt", "allDay", "venue", "address", "town", "description", "website", "imageId", "extraDates", "costType", "costAmount"] as const;

async function ownPublishedSubmission(ctx: MutationCtx, id: Id<"eventSubmissions">) {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Sign in to manage your events.");
  const submission = await ctx.db.get(id);
  if (!submission || submission.submittedBy !== userId) throw new Error("You can only change events you submitted.");
  if (submission.status !== "published") throw new Error("Only published events can be changed or cancelled.");
  const open = await ctx.db
    .query("eventEditRequests")
    .withIndex("by_submission", (q) => q.eq("submissionId", id))
    .order("desc")
    .first();
  if (open && (open.status === "pending" || open.status === "publishing" || open.status === "failed")) {
    throw new Error("This event already has a change waiting for review.");
  }
  return { userId, submission };
}

/** Ask for changes to a published event you submitted (reviewed by an admin). */
export const requestEdit = mutation({
  args: { id: v.id("eventSubmissions"), ...eventFields },
  handler: async (ctx, { id, ...input }) => {
    const { userId, submission } = await ownPublishedSubmission(ctx, id);
    const proposed = await validateEvent(ctx, input);
    // Keep the current image unless a new one was uploaded
    if (!proposed.imageId) proposed.imageId = submission.imageId;
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const changedFields = EDITABLE.filter((field) => !same(proposed[field], submission[field]));
    if (changedFields.length === 0) throw new Error("Nothing has changed yet.");
    await ctx.db.insert("eventEditRequests", {
      submissionId: id,
      requestedBy: userId,
      kind: "edit",
      proposed,
      changedFields,
      status: "pending",
      requestedAt: Date.now(),
    });
  },
});

/** Ask to cancel a published event you submitted (reviewed by an admin). */
export const requestCancel = mutation({
  args: { id: v.id("eventSubmissions"), reason: v.optional(v.string()) },
  handler: async (ctx, { id, reason }) => {
    const { userId } = await ownPublishedSubmission(ctx, id);
    await ctx.db.insert("eventEditRequests", {
      submissionId: id,
      requestedBy: userId,
      kind: "cancel",
      changedFields: [],
      reason: reason ? clean(reason, "Reason", 500, false) || undefined : undefined,
      status: "pending",
      requestedAt: Date.now(),
    });
  },
});

/** Admin page: edit and cancellation requests, newest first, with current vs proposed details. */
export const listRequestsForReview = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await ctx.db.query("eventEditRequests").order("desc").take(200);
    const out = [];
    for (const r of rows) {
      const submission = await ctx.db.get(r.submissionId);
      if (!submission) continue;
      out.push({
        id: r._id,
        kind: r.kind,
        status: r.status,
        requestedAt: r.requestedAt,
        reviewedAt: r.reviewedAt ?? null,
        reviewNote: r.reviewNote ?? null,
        reason: r.reason ?? null,
        changedFields: r.changedFields,
        current: await present(ctx, submission),
        proposed: r.proposed
          ? { ...r.proposed, imageId: undefined, imageUrl: r.proposed.imageId ? await ctx.storage.getUrl(r.proposed.imageId) : null }
          : null,
      });
    }
    return out;
  },
});

/** Approve an edit or cancellation: updates (or removes) the CMS event and republishes. */
export const approveRequest = mutation({
  args: { id: v.id("eventEditRequests") },
  handler: async (ctx, { id }) => {
    const adminId = await requireAdmin(ctx);
    const request = await ctx.db.get(id);
    if (!request) throw new Error("Request not found.");
    if (request.status !== "pending" && request.status !== "failed") throw new Error("This request was already handled.");
    await ctx.db.patch(id, { status: "publishing", reviewedBy: adminId, reviewedAt: Date.now(), reviewNote: undefined });
    await ctx.scheduler.runAfter(0, internal.framerPublish.applyEditRequest, { id });
  },
});

/** Decline an edit or cancellation, optionally with a reason the organizer can see. */
export const declineRequest = mutation({
  args: { id: v.id("eventEditRequests"), reason: v.optional(v.string()) },
  handler: async (ctx, { id, reason }) => {
    const adminId = await requireAdmin(ctx);
    const request = await ctx.db.get(id);
    if (!request) throw new Error("Request not found.");
    if (request.status !== "pending" && request.status !== "failed") throw new Error("This request was already handled.");
    const note = reason ? clean(reason, "Reason", 500, false) || undefined : undefined;
    await ctx.db.patch(id, { status: "declined", reviewedBy: adminId, reviewedAt: Date.now(), reviewNote: note });
  },
});

export const getRequestForApplying = internalQuery({
  args: { id: v.id("eventEditRequests") },
  handler: async (ctx, { id }) => {
    const request = await ctx.db.get(id);
    if (!request) return null;
    const submission = await ctx.db.get(request.submissionId);
    if (!submission) return null;
    const imageUrl = request.proposed?.imageId ? await ctx.storage.getUrl(request.proposed.imageId) : null;
    return { request, submission, imageUrl };
  },
});

export const markRequestApplied = internalMutation({
  args: { id: v.id("eventEditRequests") },
  handler: async (ctx, { id }) => {
    const request = await ctx.db.get(id);
    if (!request) return;
    await ctx.db.patch(id, { status: "applied", reviewNote: undefined });
    if (request.kind === "cancel") {
      await ctx.db.patch(request.submissionId, { status: "cancelled" });
    } else if (request.proposed) {
      // The submission now mirrors what's live, so the next edit starts from it
      await ctx.db.patch(request.submissionId, { ...request.proposed });
    }
  },
});

export const markRequestFailed = internalMutation({
  args: { id: v.id("eventEditRequests"), error: v.string() },
  handler: async (ctx, { id, error }) => {
    await ctx.db.patch(id, { status: "failed", reviewNote: error.slice(0, 500) });
  },
});
