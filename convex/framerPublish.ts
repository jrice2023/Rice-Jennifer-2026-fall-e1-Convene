"use node";

import { connect } from "framer-api";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";

// Convene's Framer project. FRAMER_API_KEY (Framer → Settings → API Keys) must be
// set on this Convex deployment: npx convex env set FRAMER_API_KEY <key>
export const DEFAULT_PROJECT_URL = "https://framer.com/projects/Jennifer-W--v2adRmaxgSDOuKaZbd5G";

/**
 * Framer refuses a publish while another one is still finishing ("Publishing is
 * currently unavailable"), e.g. when two approvals happen close together.
 * Wait and try again for up to ~4 minutes before giving up.
 */
async function publishWithRetry(framer: { publish: () => Promise<unknown> }) {
  const waits = [10, 15, 20, 30, 40, 60, 60]; // seconds
  for (let attempt = 0; ; attempt++) {
    try {
      return await framer.publish();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= waits.length || !/unavailable|in progress|already|try again|busy|rate limit/i.test(message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, waits[attempt] * 1000));
    }
  }
}

// Events CMS (collection + field ids)
export const EVENTS = "o3SihRmpq";
export const F = {
  start: "xgyxPZpfG",
  end: "Gqt7xWQq5",
  image: "XbsIAnQvO",
  title: "EEliThqaH",
  description: "UTH8WBb7e",
  organizer: "D2Hd6dcA7",
  address: "QMgBBQg4s",
  town: "XaKIvVv3O",
  featured: "GYt8OtpMB",
  confirmation: "SUGuOQKb7",
  allDay: "KZW2kdOkk",
  // Multi-day events (see occurrences.ts)
  lastDate: "GNa7JgVBl",
  multipleDates: "cVkRg0x6s",
  // Cost
  costType: "VsH6O9bKr",
  cost: "IPjjtPPuI",
  // Scheduled / Changed / Cancelled (shown as a Status Pill on rows, cards and the event page)
  status: "SN3Gl6ce6",
};

type FieldInfo = { id: string; name?: string; cases?: { id: string; name: string }[] };

/**
 * CMS value for the event's Status, or nothing while the published project
 * doesn't have that field (callers then fall back to the old behaviour).
 */
function statusFieldData(fields: FieldInfo[], status: "Scheduled" | "Changed" | "Cancelled") {
  const field = fields.find((f) => f.id === F.status);
  const match = field?.cases?.find((c) => c.name === status);
  return match ? { [F.status]: { type: "enum" as const, value: match.id } } : null;
}

// Organizer edits to these mark the event "Changed" (wording fixes don't)
const CHANGE_WORTHY = new Set(["startAt", "endAt", "allDay", "extraDates", "venue", "address", "town"]);

const money = (n: number) => "$" + (Number.isInteger(n) ? String(n) : n.toFixed(2));
/** "Free", "Donation-based", "Suggested donation: $5", "$10" — or "" when not given. */
export function costLabel(type?: string, amount?: number): string {
  if (type === "free") return "Free";
  if (type === "donation") return amount ? `Suggested donation: ${money(amount)}` : "Donation-based";
  if (type === "paid" && amount) return money(amount);
  return "";
}

/** CMS values for the cost (only once the fields exist in the published project). */
function costFieldData(fields: { id: string; name?: string; cases?: { id: string; name: string }[] }[], type?: string, amount?: number) {
  const out: Record<string, any> = {};
  const typeField = fields.find((f) => f.id === F.costType);
  const caseName = type === "free" ? "Free" : type === "donation" ? "Donation" : type === "paid" ? "Paid" : "Not listed";
  const match = typeField?.cases?.find((c) => c.name === caseName);
  if (match) out[F.costType] = { type: "enum", value: match.id };
  if (fields.some((f) => f.id === F.cost)) out[F.cost] = { type: "string", value: costLabel(type, amount) };
  return out;
}

type Dated = { startAt: number; endAt?: number };

/**
 * CMS values for an event's dates: Start/End = the first date, Last Date = when
 * the final date ends, Multiple Dates = more than one. The two newer fields are
 * written only once they exist in the published project.
 */
function seriesFieldData(fieldIds: Set<string>, dates: Dated[]) {
  const sorted = [...dates].sort((a, b) => a.startAt - b.startAt);
  const first = sorted[0];
  const last = Math.max(...sorted.map((d) => d.endAt ?? d.startAt));
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    [F.start]: { type: "date" as const, value: iso(first.startAt) },
    [F.end]: { type: "date" as const, value: first.endAt !== undefined ? iso(first.endAt) : null },
    ...(fieldIds.has(F.lastDate) ? { [F.lastDate]: { type: "date" as const, value: iso(last) } } : {}),
    ...(fieldIds.has(F.multipleDates) ? { [F.multipleDates]: { type: "boolean" as const, value: sorted.length > 1 } } : {}),
  };
}
// Organizers CMS
const ORGANIZERS = "cPF_1dak9";
const ORG = { name: "LaGyvQKxX", type: "QeVZoZ_rW", website: "oJBCC4zVu" };

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function uniqueSlug(base: string, taken: Set<string>): string {
  let slug = base || "event";
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

/**
 * Adds an approved submission to the Events CMS (creating its organizer if
 * needed) and publishes the site. Scheduled by submissions:approve.
 */
export const publishSubmission = internalAction({
  args: { id: v.id("eventSubmissions") },
  handler: async (ctx, { id }) => {
    const s = await ctx.runQuery(internal.submissions.getForPublishing, { id });
    if (!s || s.status !== "publishing") return;

    const apiKey = process.env.FRAMER_API_KEY;
    if (!apiKey) {
      await ctx.runMutation(internal.submissions.markFailed, {
        id,
        error: "The Framer API key isn't set up yet, so the event couldn't be added to the site.",
      });
      return;
    }

    const framer = await connect(process.env.FRAMER_PROJECT_URL ?? DEFAULT_PROJECT_URL, apiKey);
    try {
      const events = await framer.getCollection(EVENTS);
      const organizers = await framer.getCollection(ORGANIZERS);
      if (!events || !organizers) throw new Error("Couldn't find the Events or Organizers collection in Framer.");

      // Organizer: reuse one with the same name, otherwise create it
      const orgItems = await organizers.getItems();
      const wanted = s.organizerName.trim().toLowerCase();
      let organizer = orgItems.find((item) => {
        const name = item.fieldData[ORG.name];
        return name?.type === "string" && name.value.trim().toLowerCase() === wanted;
      });
      if (!organizer) {
        const slug = uniqueSlug(slugify(s.organizerName), new Set(orgItems.map((i) => i.slug)));
        await organizers.addItems([
          {
            slug,
            fieldData: {
              [ORG.name]: { type: "string", value: s.organizerName },
              [ORG.type]: { type: "string", value: "Organization" },
              ...(s.website ? { [ORG.website]: { type: "string", value: s.website } } : {}),
            },
          },
        ]);
        organizer = (await organizers.getItems()).find((i) => i.slug === slug);
      }

      // Dropdown (enum) fields take the option's id, not its name
      const fields = await events.getFields();
      const caseId = (fieldId: string, name: string): string => {
        const field = fields.find((f) => f.id === fieldId);
        const match = field && "cases" in field ? field.cases.find((c) => c.name === name) : undefined;
        if (!match) throw new Error(`"${name}" isn't an option for the ${field?.name ?? fieldId} field in Framer.`);
        return match.id;
      };

      // Don't add the same event twice if a previous attempt got this far
      const eventItems = await events.getItems();
      const startIso = new Date(s.startAt).toISOString();
      let existing = eventItems.find((item) => {
        const title = item.fieldData[F.title];
        const start = item.fieldData[F.start];
        return title?.type === "string" && title.value === s.title && start?.type === "date" && start.value === startIso;
      });

      if (!existing) {
        const year = new Date(s.startAt).getUTCFullYear();
        const slug = uniqueSlug(`${slugify(s.title)}-${year}`, new Set(eventItems.map((i) => i.slug)));
        const description = s.website ? `${s.description}\n\nMore info: ${s.website}` : s.description;
        await events.addItems([
          {
            slug,
            fieldData: {
              [F.title]: { type: "string", value: s.title },
              [F.start]: { type: "date", value: startIso },
              ...(s.endAt !== undefined ? { [F.end]: { type: "date", value: new Date(s.endAt).toISOString() } } : {}),
              [F.allDay]: { type: "boolean", value: s.allDay },
              ...seriesFieldData(new Set(fields.map((f) => f.id)), [{ startAt: s.startAt, endAt: s.endAt }, ...(s.extraDates ?? [])]),
              ...costFieldData(fields as any, s.costType, s.costAmount),
              [F.description]: { type: "string", value: description },
              [F.address]: { type: "string", value: s.venue ? `${s.venue}, ${s.address}` : s.address },
              [F.town]: { type: "enum", value: caseId(F.town, s.town) },
              [F.confirmation]: { type: "enum", value: caseId(F.confirmation, "Confirmed") },
              [F.featured]: { type: "boolean", value: false },
              ...(organizer ? { [F.organizer]: { type: "collectionReference", value: organizer.id } } : {}),
              ...(s.imageUrl ? { [F.image]: { type: "image", value: s.imageUrl, alt: s.title } } : {}),
            },
          },
        ]);
        existing = (await events.getItems()).find((i) => i.slug === slug);
      }
      if (!existing) throw new Error("The event was sent to Framer but couldn't be found afterwards.");

      await publishWithRetry(framer);
      await ctx.runMutation(internal.submissions.markPublished, { id, slug: existing.slug });
      await ctx.runMutation(internal.occurrences.replaceForSlug, {
        slug: existing.slug,
        submissionId: id,
        dates: [{ startAt: s.startAt, ...(s.endAt !== undefined ? { endAt: s.endAt } : {}) }, ...(s.extraDates ?? [])],
      });
      // Add the new event to the change-tracking snapshot
      await ctx.scheduler.runAfter(30_000, internal.eventSync.sync, {});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internal.submissions.markFailed, { id, error: `Couldn't publish to the site: ${message}` });
    } finally {
      await framer.disconnect();
    }
  },
});

/**
 * Read-only check that FRAMER_API_KEY can reach the Framer project. Run with:
 *   npx convex run framerPublish:checkConnection
 */
export const checkConnection = internalAction({
  args: {},
  handler: async () => {
    const apiKey = process.env.FRAMER_API_KEY;
    if (!apiKey) return { ok: false, error: "FRAMER_API_KEY is not set" };
    const framer = await connect(process.env.FRAMER_PROJECT_URL ?? DEFAULT_PROJECT_URL, apiKey);
    try {
      const events = await framer.getCollection(EVENTS);
      const organizers = await framer.getCollection(ORGANIZERS);
      return {
        ok: true,
        project: (await framer.getProjectInfo()).name,
        events: events ? (await events.getItems()).length : null,
        organizers: organizers ? (await organizers.getItems()).length : null,
      };
    } finally {
      await framer.disconnect();
    }
  },
});


/**
 * Applies an approved organizer edit or cancellation to the Events CMS and
 * republishes. Only fields the organizer changed are written, so fixes an
 * admin made directly in Framer aren't overwritten. Scheduled by
 * submissions:approveRequest.
 */
export const applyEditRequest = internalAction({
  args: { id: v.id("eventEditRequests") },
  handler: async (ctx, { id }) => {
    const data = await ctx.runQuery(internal.submissions.getRequestForApplying, { id });
    if (!data || data.request.status !== "publishing") return;
    const { request, submission, imageUrl } = data;

    const apiKey = process.env.FRAMER_API_KEY;
    if (!apiKey) {
      await ctx.runMutation(internal.submissions.markRequestFailed, { id, error: "The Framer API key isn't set up." });
      return;
    }
    const framer = await connect(process.env.FRAMER_PROJECT_URL ?? DEFAULT_PROJECT_URL, apiKey);
    try {
      const events = await framer.getCollection(EVENTS);
      if (!events) throw new Error("Couldn't find the Events collection in Framer.");
      const item = (await events.getItems()).find((i) => i.slug === submission.publishedSlug);
      if (!item) throw new Error("This event is no longer in the Framer CMS.");

      if (request.kind === "cancel") {
        // Keep the event and mark it Cancelled, so people who saved it still see it
        const cancelled = statusFieldData((await events.getFields()) as FieldInfo[], "Cancelled");
        if (cancelled) await events.addItems([{ id: item.id, fieldData: cancelled }]);
        else await events.removeItems([item.id]);
      } else if (request.proposed) {
        const p = request.proposed;
        const changed = new Set(request.changedFields);
        const fields = await events.getFields();
        const caseId = (fieldId: string, name: string): string => {
          const field = fields.find((f) => f.id === fieldId);
          const match = field && "cases" in field ? field.cases.find((c) => c.name === name) : undefined;
          if (!match) throw new Error(`"${name}" isn't an option for the ${field?.name ?? fieldId} field in Framer.`);
          return match.id;
        };
        const fieldData: Record<string, any> = {};
        if (changed.has("title")) fieldData[F.title] = { type: "string", value: p.title };
        if (changed.has("startAt")) fieldData[F.start] = { type: "date", value: new Date(p.startAt).toISOString() };
        if (changed.has("endAt")) fieldData[F.end] = { type: "date", value: p.endAt !== undefined ? new Date(p.endAt).toISOString() : null };
        if (changed.has("allDay")) fieldData[F.allDay] = { type: "boolean", value: p.allDay };
        if (changed.has("costType") || changed.has("costAmount")) Object.assign(fieldData, costFieldData(fields as any, p.costType, p.costAmount));
        if (changed.has("startAt") || changed.has("endAt") || changed.has("extraDates")) {
          Object.assign(fieldData, seriesFieldData(new Set(fields.map((f) => f.id)), [{ startAt: p.startAt, endAt: p.endAt }, ...(p.extraDates ?? [])]));
        }
        if (changed.has("venue") || changed.has("address")) {
          fieldData[F.address] = { type: "string", value: p.venue ? `${p.venue}, ${p.address}` : p.address };
        }
        if (changed.has("town")) fieldData[F.town] = { type: "enum", value: caseId(F.town, p.town) };
        if (changed.has("description") || changed.has("website")) {
          fieldData[F.description] = { type: "string", value: p.website ? `${p.description}\n\nMore info: ${p.website}` : p.description };
        }
        if (changed.has("imageId") && imageUrl) fieldData[F.image] = { type: "image", value: imageUrl, alt: p.title };
        // A new date, time or place marks the event "Changed"
        if ([...changed].some((f) => CHANGE_WORTHY.has(f))) Object.assign(fieldData, statusFieldData(fields as FieldInfo[], "Changed") ?? {});
        await events.addItems([{ id: item.id, fieldData }]);
      }

      await publishWithRetry(framer);
      await ctx.runMutation(internal.submissions.markRequestApplied, { id });
      if (request.kind === "edit" && request.proposed && submission.publishedSlug) {
        const p = request.proposed;
        await ctx.runMutation(internal.occurrences.replaceForSlug, {
          slug: submission.publishedSlug,
          submissionId: submission._id,
          dates: [{ startAt: p.startAt, ...(p.endAt !== undefined ? { endAt: p.endAt } : {}) }, ...(p.extraDates ?? [])],
        });
      }
      // Let people who saved the event know (after the publish shows up)
      await ctx.scheduler.runAfter(30_000, internal.eventSync.sync, {});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internal.submissions.markRequestFailed, { id, error: `Couldn't update the site: ${message}` });
    } finally {
      await framer.disconnect();
    }
  },
});

/**
 * After an admin changes a series' dates: update Start/End/Last Date/Multiple
 * Dates from the remaining dates, or remove the event when none are left.
 */
export const syncSeries = internalAction({
  args: { slug: v.string(), removeAll: v.optional(v.boolean()) },
  handler: async (ctx, { slug, removeAll }) => {
    const apiKey = process.env.FRAMER_API_KEY;
    if (!apiKey) throw new Error("FRAMER_API_KEY is not set");
    const dates: Dated[] = removeAll ? [] : await ctx.runQuery(internal.occurrences.scheduledForSlug, { slug });
    const framer = await connect(process.env.FRAMER_PROJECT_URL ?? DEFAULT_PROJECT_URL, apiKey);
    try {
      const events = await framer.getCollection(EVENTS);
      if (!events) throw new Error("Couldn't find the Events collection in Framer.");
      const item = (await events.getItems()).find((i) => i.slug === slug);
      if (!item) return { skipped: "not in the CMS" };
      const fields = await events.getFields();
      if (dates.length === 0) {
        // Whole series cancelled: keep it listed as Cancelled (older projects: remove it)
        const cancelled = statusFieldData(fields as FieldInfo[], "Cancelled");
        if (cancelled) await events.addItems([{ id: item.id, fieldData: cancelled }]);
        else await events.removeItems([item.id]);
      } else {
        await events.addItems([{ id: item.id, fieldData: seriesFieldData(new Set(fields.map((f) => f.id)), dates) }]);
      }
      await publishWithRetry(framer);
      await ctx.scheduler.runAfter(30_000, internal.eventSync.sync, {});
      return { dates: dates.length };
    } finally {
      await framer.disconnect();
    }
  },
});
