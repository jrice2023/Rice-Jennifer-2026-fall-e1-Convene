// Classroom demo for "Add with AI": observed model responses from the Framer CMS
// collection "AI Response Fixtures", served to admins only (?demo=1 on
// /submit-event). Fixtures are replayed in the browser and can't be submitted.

import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, query } from "./_generated/server";
import { v } from "convex/values";

export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    const user = userId ? await ctx.db.get(userId) : null;
    if (!user?.isAdmin) throw new Error("Demo mode is only available to Convene admins.");
    const rows = await ctx.db.query("aiFixtures").collect();
    rows.sort((a, b) => a.fixtureId.localeCompare(b.fixtureId));
    return rows.map((r) => ({
      id: r.fixtureId,
      title: r.title,
      classification: r.classification,
      imageUrl: r.imageUrl,
      fileType: r.fileType,
      rawResponse: r.rawResponse,
      outcome: r.outcome,
      error: r.error,
      stages: r.stages,
      model: r.model,
      runId: r.runId,
      sourceNote: r.sourceNote,
    }));
  },
});

/** Replace the mirror with the collection's current items (run by fixtureSync). */
export const replaceAll = internalMutation({
  args: { rows: v.array(v.any()) },
  handler: async (ctx, { rows }) => {
    for (const old of await ctx.db.query("aiFixtures").collect()) await ctx.db.delete(old._id);
    for (const r of rows) await ctx.db.insert("aiFixtures", r);
    return { count: rows.length };
  },
});
