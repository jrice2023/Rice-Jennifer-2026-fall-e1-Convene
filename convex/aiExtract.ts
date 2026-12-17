"use node";

// Reads an uploaded flyer with Claude (vision) and turns it into the existing
// submission form's fields. Runs only on the Convex server: the API key
// (ANTHROPIC_API_KEY) never reaches the browser.
//
// Stages written to aiExtractions as they actually happen:
//   reading     – the file is checked and sent to the model (the model is reading it)
//   identifying – the model has started writing event details (streamed in)
//   preparing   – organizer matching and duplicate check against the Framer CMS
//   done/failed

import Anthropic from "@anthropic-ai/sdk";
import { connect } from "framer-api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { MODEL, PROMPT_VERSION, RESPONSE_SCHEMA, SYSTEM_PROMPT, userPrompt } from "./aiPrompt";
import { DEFAULT_PROJECT_URL, EVENTS, F } from "./framerPublish";

const ORGANIZERS = "cPF_1dak9";
const ORG_NAME = "LaGyvQKxX";
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // the API's per-image limit

type Detected = { mediaType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf" } | { error: string };

/** Check the file by its contents, not its name or declared type. */
function detect(bytes: Buffer): Detected {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mediaType: "image/jpeg" };
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mediaType: "image/png" };
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return { mediaType: "image/webp" };
  if (bytes.length >= 5 && bytes.toString("ascii", 0, 5) === "%PDF-") return { mediaType: "application/pdf" };
  return { error: "This file isn't a JPG, PNG, WebP or PDF." };
}

function todayInBoston(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(the|inc|llc|of|at|and)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
function similarity(a: string, b: string): number {
  const A = new Set(normalize(a).split(" ").filter(Boolean));
  const B = new Set(normalize(b).split(" ").filter(Boolean));
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / Math.min(A.size, B.size);
}

export type RunRecord = {
  promptVersion: string;
  model: string | null;
  runId: string | null;
  stopReason: string | null;
  stopDetails: unknown;
  rawText: string;
  parsed: any | null;
  parseError: string | null;
  usage: unknown;
  timings: { sentAt: number; firstTextMs: number | null; modelDoneMs: number; checksDoneMs: number | null };
  checks: { organizer: unknown; duplicates: unknown } | null;
  error: string | null;
};

/**
 * One model run on a stored file. `onProgress` gets the stage and the streamed
 * text so far. Used by the live feature and by the fixture runs.
 */
export async function readFlyer(
  ctx: ActionCtx,
  fileId: Id<"_storage">,
  onProgress: (stage: "identifying" | "preparing", text: string) => Promise<void>,
): Promise<RunRecord> {
  const record: RunRecord = {
    promptVersion: PROMPT_VERSION,
    model: null,
    runId: null,
    stopReason: null,
    stopDetails: null,
    rawText: "",
    parsed: null,
    parseError: null,
    usage: null,
    timings: { sentAt: Date.now(), firstTextMs: null, modelDoneMs: 0, checksDoneMs: null },
    checks: null,
    error: null,
  };

  const blob = await ctx.storage.get(fileId);
  if (!blob) return { ...record, error: "The upload couldn't be found. Please upload it again." };
  const bytes = Buffer.from(await blob.arrayBuffer());
  if (bytes.length > MAX_BYTES) return { ...record, error: "The file must be 10 MB or smaller." };
  const kind = detect(bytes);
  if ("error" in kind) return { ...record, error: kind.error };
  if (kind.mediaType !== "application/pdf" && bytes.length > MAX_IMAGE_BYTES) {
    return { ...record, error: "This image is too large to read. Please upload a smaller photo or screenshot (under 5 MB)." };
  }

  const data = bytes.toString("base64");
  const source =
    kind.mediaType === "application/pdf"
      ? ({ type: "document", source: { type: "base64", media_type: "application/pdf", data } } as const)
      : ({ type: "image", source: { type: "base64", media_type: kind.mediaType, data } } as const);

  const client = new Anthropic(); // reads ANTHROPIC_API_KEY
  const started = Date.now();
  record.timings.sentAt = started;
  try {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: RESPONSE_SCHEMA } },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: [source, { type: "text", text: userPrompt(todayInBoston()) }] }],
    });

    let lastFlush = 0;
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        if (record.timings.firstTextMs === null) record.timings.firstTextMs = Date.now() - started;
        record.rawText += event.delta.text;
        if (Date.now() - lastFlush > 350) {
          lastFlush = Date.now();
          await onProgress("identifying", record.rawText);
        }
      }
    }
    const final = await stream.finalMessage();
    record.timings.modelDoneMs = Date.now() - started;
    record.model = final.model;
    record.runId = final.id;
    record.stopReason = final.stop_reason ?? null;
    record.stopDetails = (final as any).stop_details ?? null;
    record.usage = final.usage;
    // Keep the raw output exactly as returned (all text blocks, in order)
    record.rawText = final.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  } catch (error) {
    record.timings.modelDoneMs = Date.now() - started;
    if (error instanceof Anthropic.RateLimitError) record.error = "Convene's flyer reader is busy right now. Please try again in a minute.";
    else if (error instanceof Anthropic.BadRequestError) record.error = `The flyer couldn't be read: ${error.message}`;
    else if (error instanceof Anthropic.AuthenticationError) record.error = "The flyer reader isn't set up correctly (API key).";
    else if (error instanceof Anthropic.APIError) record.error = `The flyer reader had a problem (${error.status}). Please try again.`;
    else record.error = error instanceof Error ? error.message : String(error);
    return record;
  }

  if (record.stopReason === "refusal") return record;
  try {
    record.parsed = JSON.parse(record.rawText);
  } catch (e) {
    record.parseError = e instanceof Error ? e.message : String(e);
    return record;
  }

  // Organizer matching and duplicate check against the live CMS
  await onProgress("preparing", record.rawText);
  try {
    record.checks = await checkAgainstCms(record.parsed);
  } catch (e) {
    record.checks = { organizer: { error: String(e) }, duplicates: [] };
  }
  record.timings.checksDoneMs = Date.now() - started;
  return record;
}

/** Value of a named field in one extracted event ("" when absent). */
export function fieldValue(event: any, name: string): string {
  const f = (event?.fields ?? []).find((x: any) => x?.name === name);
  return typeof f?.value === "string" ? f.value.trim() : "";
}

export async function checkAgainstCms(parsed: any) {
  const apiKey = process.env.FRAMER_API_KEY;
  if (!apiKey) return { organizer: { error: "FRAMER_API_KEY is not set" }, duplicates: [] };
  const framer = await connect(process.env.FRAMER_PROJECT_URL ?? DEFAULT_PROJECT_URL, apiKey);
  try {
    const orgs = await framer.getCollection(ORGANIZERS);
    const events = await framer.getCollection(EVENTS);
    const orgNames = orgs ? (await orgs.getItems()).map((i) => String(i.fieldData[ORG_NAME]?.value ?? "")).filter(Boolean) : [];
    const eventItems = events ? (await events.getItems()).filter((i) => !i.draft) : [];

    const perEvent = (parsed.events ?? []).map((e: any) => {
      const name = fieldValue(e, "organizer_name");
      let organizer: { kind: "exact" | "possible" | "none"; name?: string; candidates?: string[] } = { kind: "none" };
      if (name) {
        const exact = orgNames.find((o) => normalize(o) === normalize(name));
        if (exact) organizer = { kind: "exact", name: exact };
        else {
          const candidates = orgNames
            .map((o) => ({ o, s: similarity(o, name) }))
            .filter((x) => x.s >= 0.5)
            .sort((a, b) => b.s - a.s)
            .slice(0, 3)
            .map((x) => x.o);
          if (candidates.length) organizer = { kind: "possible", candidates };
        }
      }

      const title = fieldValue(e, "title");
      const date = fieldValue(e, "start_date");
      const duplicates = title
        ? eventItems
            .map((i) => {
              const t = String(i.fieldData[F.title]?.value ?? "");
              const start = String(i.fieldData[F.start]?.value ?? "");
              const sameDay = !!date && !date.startsWith("?") && start.slice(0, 10) === date;
              const sameMonthDay = !!date && start.slice(5, 10) === date.slice(5, 10);
              const s = similarity(t, title);
              return { title: t, slug: i.slug, start, score: s, sameDay, sameMonthDay };
            })
            .filter((x) => (x.sameDay && x.score >= 0.4) || (x.sameMonthDay && x.score >= 0.6) || x.score >= 0.9)
            .sort((a, b) => Number(b.sameDay) - Number(a.sameDay) || b.score - a.score)
            .slice(0, 3)
            .map(({ title, slug, start, sameDay }) => ({ title, slug, start, sameDay }))
        : [];
      return { organizer, duplicates };
    });
    return { organizer: perEvent.map((p: any) => p.organizer), duplicates: perEvent.map((p: any) => p.duplicates) };
  } finally {
    await framer.disconnect();
  }
}

/** Live feature: run a reading started by aiFlyer:start. */
export const run = internalAction({
  args: { id: v.id("aiExtractions") },
  handler: async (ctx, { id }) => {
    const row = await ctx.runQuery(internal.aiFlyer.getForRun, { id });
    if (!row || row.stage !== "reading") return;
    const rec = await readFlyer(ctx, row.fileId, async (stage, text) => {
      await ctx.runMutation(internal.aiFlyer.update, { id, stage, partialText: text });
    });
    await ctx.runMutation(internal.aiFlyer.update, {
      id,
      stage: rec.error ? "failed" : "done",
      rawText: rec.rawText,
      partialText: "",
      model: rec.model ?? undefined,
      runId: rec.runId ?? undefined,
      stopReason: rec.stopReason ?? undefined,
      error: rec.error ?? undefined,
      timings: rec.timings,
      result: rec.error
        ? undefined
        : {
            kind: rec.stopReason === "refusal" ? "refusal" : rec.parseError ? "invalid" : "parsed",
            parsed: rec.parsed,
            parseError: rec.parseError,
            checks: rec.checks,
            model: rec.model,
            runId: rec.runId,
          },
    });
  },
});

/** Fixture collection: run the same reading on a stored file and return everything. */
export const runForFixture = internalAction({
  args: { fileId: v.id("_storage") },
  handler: async (ctx, { fileId }): Promise<RunRecord> => {
    const stages: { stage: string; atMs: number }[] = [];
    const t0 = Date.now();
    const rec = await readFlyer(ctx, fileId, async (stage) => {
      if (!stages.length || stages[stages.length - 1].stage !== stage) stages.push({ stage, atMs: Date.now() - t0 });
    });
    return { ...rec, timings: { ...rec.timings, stages } as any };
  },
});

/** Fixture collection: re-run only the organizer/duplicate check on a saved response. */
export const checksFor = internalAction({
  args: { parsed: v.any() },
  handler: async (_ctx, { parsed }) => await checkAgainstCms(parsed),
});

/** One tiny call to check the API key works. */
export const ping = internalAction({
  args: {},
  handler: async () => {
    const client = new Anthropic();
    const r = await client.messages.create({ model: MODEL, max_tokens: 64, output_config: { effort: "low" }, messages: [{ role: "user", content: "Reply with just: ok" }] });
    return { model: r.model, id: r.id, text: r.content.map((b) => (b.type === "text" ? b.text : "")).join("") };
  },
});

/** Fixture collection: the exact prompt text and response format used for a run date. */
export const promptText = internalAction({
  args: { today: v.string() },
  handler: async (_ctx, { today }) => ({ version: PROMPT_VERSION, model: MODEL, system: SYSTEM_PROMPT, user: userPrompt(today), schema: RESPONSE_SCHEMA }),
});
