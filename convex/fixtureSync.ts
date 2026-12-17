"use node";

// Mirror the Framer CMS "AI Response Fixtures" collection into Convex so the
// demo picker can read it. Run: npx convex run fixtureSync:sync
// (Pass rows directly with fixtureSync:fromRows when the collection lives on an
// unmerged Framer branch, which the server API can't read.)

import { connect } from "framer-api";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { DEFAULT_PROJECT_URL } from "./framerPublish";

/** Turn one CMS item (field name → value) into a demo fixture. */
export function toFixture(get: (name: string) => any) {
  const raw = String(get("Raw Response") ?? "");
  const stop = String(get("Stop Reason") ?? "");
  const error = String(get("Error Message") ?? "");
  let parsed: any = null;
  let parseError: string | null = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      parseError = String(e);
    }
  }
  let checks: any = null;
  try {
    checks = JSON.parse(String(get("Post Processing") || "null"))?.checks ?? null;
  } catch {}
  const fileUrl = String(get("Source File") ?? "");
  return {
    fixtureId: String(get("Fixture ID") ?? ""),
    title: String(get("Title") ?? "").replace(/^F\w+ · /, ""),
    classification: String(get("Classification") ?? ""),
    imageUrl: String(get("Source Image") ?? ""),
    fileType: fileUrl.toLowerCase().includes(".pdf") || String(get("Input Type")) === "PDF" ? "application/pdf" : "image/jpeg",
    rawResponse: raw,
    outcome: error && !raw ? null : { kind: stop === "refusal" ? "refusal" : parseError ? "invalid" : "parsed", parsed, parseError, checks, model: get("Model") ?? null, runId: get("Run ID") ?? null },
    error,
    stages: { identifyingAt: Number(get("First Text Ms") || 0), modelDoneAt: Number(get("Response Delay Ms") || 0), checksDoneAt: Number(get("Checks Done Ms") || 0) },
    model: String(get("Model") ?? ""),
    runId: String(get("Run ID") ?? ""),
    sourceNote: String(get("Input Type") ?? ""),
  };
}

export const sync = internalAction({
  args: {},
  handler: async (ctx): Promise<unknown> => {
    const apiKey = process.env.FRAMER_API_KEY;
    if (!apiKey) throw new Error("FRAMER_API_KEY is not set");
    const framer = await connect(process.env.FRAMER_PROJECT_URL ?? DEFAULT_PROJECT_URL, apiKey);
    try {
      const collection = (await framer.getCollections()).find((c) => c.name === "AI Response Fixtures");
      if (!collection) throw new Error("The AI Response Fixtures collection isn't on the published project yet.");
      const fields = await collection.getFields();
      const byName = Object.fromEntries(fields.map((f) => [f.name, f]));
      const rows = (await collection.getItems()).map((item) =>
        toFixture((name) => {
          const f: any = byName[name];
          const cell: any = f ? item.fieldData[f.id] : undefined;
          if (!cell) return undefined;
          if (f.type === "enum") return f.cases?.find((c: any) => c.id === cell.value)?.name ?? cell.value;
          if (f.type === "image" || f.type === "file") return cell.value?.url ?? cell.value;
          return cell.value;
        }),
      );
      return await ctx.runMutation(internal.aiFixtures.replaceAll, { rows });
    } finally {
      await framer.disconnect();
    }
  },
});

export const fromRows = internalAction({
  args: { items: v.array(v.any()) },
  handler: async (ctx, { items }): Promise<unknown> => {
    const rows = items.map((it: Record<string, unknown>) => toFixture((name) => it[name]));
    return await ctx.runMutation(internal.aiFixtures.replaceAll, { rows });
  },
});
