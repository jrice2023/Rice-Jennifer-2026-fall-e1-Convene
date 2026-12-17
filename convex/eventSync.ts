"use node";

import { connect } from "framer-api";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { DEFAULT_PROJECT_URL, EVENTS, F } from "./framerPublish";

/**
 * Compares the Events CMS with the last snapshot and records what changed
 * (date, time, all day, town, address, title, Tentative/Confirmed, removed).
 * Runs every 15 minutes (crons.ts) but only does work after a new publish, so
 * notifications match what's live. Run by hand with:
 *   npx convex run eventSync:sync '{"force":true}'
 */
export const sync = internalAction({
  args: { force: v.optional(v.boolean()) },
  handler: async (ctx, { force }): Promise<Record<string, unknown>> => {
    const apiKey = process.env.FRAMER_API_KEY;
    if (!apiKey) return { skipped: "FRAMER_API_KEY is not set" };

    const framer = await connect(process.env.FRAMER_PROJECT_URL ?? DEFAULT_PROJECT_URL, apiKey);
    try {
      let deploymentId = "";
      for await (const deployment of framer.listDeployments(5)) {
        if (deployment.status !== "failed") {
          deploymentId = deployment.id;
          break;
        }
      }
      const last: string | null = await ctx.runQuery(internal.notifications.getSyncValue, { key: "lastDeploymentId" });
      if (!force && deploymentId && last === deploymentId) return { skipped: "No new publish" };

      const events = await framer.getCollection(EVENTS);
      if (!events) throw new Error("Couldn't find the Events collection in Framer.");
      const text = (entry: unknown): string | undefined => {
        const e = entry as { type?: string; value?: unknown } | undefined;
        if (!e || e.value === undefined || e.value === null) return undefined;
        const value = String(e.value).trim();
        return value === "" ? undefined : value;
      };
      // Status is an option field: store its name, and leave Scheduled empty so
      // events from before the field existed don't all count as changed
      const fields = (await events.getFields()) as { id: string; cases?: { id: string; name: string }[] }[];
      const statusCases = fields.find((f) => f.id === F.status)?.cases ?? [];
      const statusName = (entry: unknown): string | undefined => {
        const name = statusCases.find((c) => c.id === text(entry))?.name;
        return name && name !== "Scheduled" ? name : undefined;
      };
      const items = (await events.getItems())
        .filter((item) => !item.draft) // drafts aren't on the live site
        .map((item) => ({
          itemId: item.id,
          slug: item.slug,
          title: text(item.fieldData[F.title]) ?? item.slug,
          start: text(item.fieldData[F.start]),
          end: text(item.fieldData[F.end]),
          allDay: item.fieldData[F.allDay]?.value === true,
          town: text(item.fieldData[F.town]),
          address: text(item.fieldData[F.address]),
          confirmation: text(item.fieldData[F.confirmation]),
          status: statusName(item.fieldData[F.status]),
        }));

      return await ctx.runMutation(internal.notifications.applySnapshot, { items, deploymentId });
    } finally {
      await framer.disconnect();
    }
  },
});
