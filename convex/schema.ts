import { defineSchema, defineTable } from "convex/server";
import { authTables } from "@convex-dev/auth/server";
import { v } from "convex/values";

export default defineSchema({
  // sessions, accounts, codes... managed by Convex Auth
  ...authTables,

  // Convex Auth's users table plus Convene profile fields collected at sign-up.
  // Profile fields are optional so accounts created before sign-up asked for
  // them stay valid.
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    username: v.optional(v.string()),
    marketingOptIn: v.optional(v.boolean()), // "Send me updates about Cape Cod events."
    termsAcceptedAt: v.optional(v.number()), // when they agreed to the Terms and Privacy Policy
    isAdmin: v.optional(v.boolean()), // can review event submissions (set with admin:setAdmin)
    notificationsSeenAt: v.optional(v.number()), // last time they opened notifications (clears the bell bubble)
  })
    .index("email", ["email"])
    .index("phone", ["phone"])
    .index("by_username", ["username"]),

  // One row per event a user has saved. eventSlug matches the Framer CMS Slug.
  savedEvents: defineTable({
    userId: v.id("users"),
    eventSlug: v.string(),
    savedAt: v.number(),
    occurrenceStart: v.optional(v.number()), // multi-day events: the date they saved
  })
    .index("by_user", ["userId"])
    .index("by_user_and_slug", ["userId", "eventSlug"]),

  // Events submitted through /submit-event. An admin reviews them on the admin
  // page; approving one adds it to the Framer Events CMS and republishes the site.
  // Dates are stored like the CMS stores them: wall-clock time as UTC milliseconds.
  eventSubmissions: defineTable({
    submittedBy: v.id("users"),
    submitterName: v.string(),
    submitterEmail: v.string(),
    title: v.string(),
    startAt: v.number(),
    endAt: v.optional(v.number()),
    allDay: v.boolean(),
    venue: v.optional(v.string()),
    address: v.string(),
    town: v.string(), // one of the Events CMS "Town" options
    description: v.string(),
    organizerName: v.string(),
    website: v.optional(v.string()),
    imageId: v.optional(v.id("_storage")),
    status: v.union(
      v.literal("pending"), // Pending review
      v.literal("publishing"), // Approved, being added to the site
      v.literal("published"), // Approved and live
      v.literal("declined"), // Declined by an admin
      v.literal("failed"), // Approved, but adding it to the site failed (admin can retry)
      v.literal("cancelled"), // Was published, then removed after an approved cancellation
    ),
    submittedAt: v.number(),
    reviewedBy: v.optional(v.id("users")),
    reviewedAt: v.optional(v.number()),
    reviewNote: v.optional(v.string()), // reason for declining, or the publishing error
    publishedSlug: v.optional(v.string()),
    // "Add with AI": how the form was filled in, the original flyer (private,
    // admins only), and the AI review notes shown to admins.
    method: v.optional(v.union(v.literal("manual"), v.literal("ai"))),
    // Multi-day events: the dates after the first (start/end above are the first date)
    extraDates: v.optional(v.array(v.object({ startAt: v.number(), endAt: v.optional(v.number()) }))),
    // Cost (optional): free, donation-based (optional suggested amount) or paid (amount in dollars)
    costType: v.optional(v.union(v.literal("free"), v.literal("donation"), v.literal("paid"))),
    costAmount: v.optional(v.number()),
    flyerId: v.optional(v.id("_storage")),
    extractionId: v.optional(v.id("aiExtractions")),
    aiReview: v.optional(v.any()),
  })
    .index("by_status", ["status", "submittedAt"])
    .index("by_submitter", ["submittedBy", "submittedAt"]),

  // An organizer asking to change or cancel an event they submitted that is
  // already published. Admins approve these on the admin page; approving
  // updates (or removes) the CMS item and republishes.
  eventEditRequests: defineTable({
    submissionId: v.id("eventSubmissions"),
    requestedBy: v.id("users"),
    kind: v.union(v.literal("edit"), v.literal("cancel")),
    // For edits: the full proposed event, plus which fields actually changed
    proposed: v.optional(
      v.object({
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
        extraDates: v.optional(v.array(v.object({ startAt: v.number(), endAt: v.optional(v.number()) }))),
        costType: v.optional(v.union(v.literal("free"), v.literal("donation"), v.literal("paid"))),
        costAmount: v.optional(v.number()),
      }),
    ),
    changedFields: v.array(v.string()),
    reason: v.optional(v.string()), // why they want to cancel
    status: v.union(
      v.literal("pending"),
      v.literal("publishing"),
      v.literal("applied"),
      v.literal("declined"),
      v.literal("failed"),
    ),
    requestedAt: v.number(),
    reviewedBy: v.optional(v.id("users")),
    reviewedAt: v.optional(v.number()),
    reviewNote: v.optional(v.string()),
  })
    .index("by_status", ["status", "requestedAt"])
    .index("by_submission", ["submissionId", "requestedAt"]),

  // ---------- Event change notifications (see eventSync.ts) ----------

  // The last published version of each Events CMS item, for spotting changes.
  eventSnapshots: defineTable({
    itemId: v.string(), // Framer CMS item id (stays the same if the slug changes)
    slug: v.string(),
    title: v.string(),
    start: v.optional(v.string()), // ISO, UTC wall-clock like the CMS
    end: v.optional(v.string()),
    allDay: v.boolean(),
    town: v.optional(v.string()),
    address: v.optional(v.string()),
    confirmation: v.optional(v.string()),
    status: v.optional(v.string()), // "Changed" | "Cancelled"; empty = Scheduled
  }).index("by_item", ["itemId"]),

  // One row per detected change to an event. Notifications show the rows for
  // events a person has saved (matched on slug).
  eventChanges: defineTable({
    slug: v.string(),
    title: v.string(), // the event title after the change
    kind: v.union(v.literal("updated"), v.literal("removed")),
    changes: v.array(
      v.object({
        field: v.string(), // "title" | "start" | "end" | "allDay" | "town" | "address" | "confirmation"
        from: v.optional(v.string()),
        to: v.optional(v.string()),
      }),
    ),
    eventStart: v.optional(v.string()),
    detectedAt: v.number(),
  })
    .index("by_slug", ["slug", "detectedAt"])
    .index("by_detected", ["detectedAt"]),

  // Small key/value store for sync bookkeeping (e.g. the last publish we compared).
  syncState: defineTable({ key: v.string(), value: v.string() }).index("by_key", ["key"]),
  // "Add with AI" flyer readings. One row per Autofill run; the site polls it to
  // show real progress (reading → identifying → preparing → done). The flyer file
  // is private and deleted after 30 days unless it's attached to a submission.
  aiExtractions: defineTable({
    userId: v.id("users"),
    fileId: v.id("_storage"),
    fileType: v.string(),
    stage: v.union(v.literal("reading"), v.literal("identifying"), v.literal("preparing"), v.literal("done"), v.literal("failed")),
    partialText: v.optional(v.string()), // the model's JSON as it streams in
    rawText: v.optional(v.string()), // the complete raw model output, unmodified
    result: v.optional(v.any()), // parsed output plus organizer/duplicate checks
    model: v.optional(v.string()),
    runId: v.optional(v.string()), // Anthropic message id
    stopReason: v.optional(v.string()),
    error: v.optional(v.string()),
    timings: v.optional(v.any()),
    createdAt: v.number(),
    submissionId: v.optional(v.id("eventSubmissions")),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_created", ["createdAt"]),
  // Classroom demo: observed model responses mirrored from the Framer CMS
  // "AI Response Fixtures" collection (admins only; never submitted as events).
  aiFixtures: defineTable({
    fixtureId: v.string(),
    title: v.string(),
    classification: v.string(),
    imageUrl: v.string(),
    fileType: v.string(),
    rawResponse: v.string(),
    outcome: v.any(),
    error: v.string(),
    stages: v.any(),
    model: v.string(),
    runId: v.string(),
    sourceNote: v.string(),
  }).index("by_fixture", ["fixtureId"]),
  // Every date of a multi-day event (one CMS item per event; see occurrences.ts)
  eventOccurrences: defineTable({
    slug: v.string(),
    startAt: v.number(),
    endAt: v.optional(v.number()),
    status: v.union(v.literal("scheduled"), v.literal("cancelled")),
    submissionId: v.optional(v.id("eventSubmissions")),
    updatedAt: v.number(),
  }).index("by_slug", ["slug", "startAt"]),
});
