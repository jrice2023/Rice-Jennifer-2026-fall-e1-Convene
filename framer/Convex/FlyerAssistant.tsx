/**
 * "Add with AI" on /submit-event.
 *
 *  - FlyerAssistant (code component): the "Add with AI / Add manually" choice,
 *    the flyer upload area, "Autofill event details", the multiple-events
 *    picker and recovery actions. Admins can add ?demo=1 to replay observed
 *    model responses (the AI Response Fixtures collection) without live calls.
 *  - withFlyerStatus (override): drives the "AI/Flyer Status" design component
 *    (one variant per response state) from the same state.
 *  - useFlyer / flyerActions: shared state read by SubmitEventForm
 *    (EventSubmissions.tsx), which fills in and reviews the actual form.
 *
 * The model call runs on the Convex server (convex/aiExtract.ts). AI only fills
 * in the form: submitting still goes to a Convene admin for approval.
 */
import { forwardRef, useEffect, useRef, useState, type ComponentType, type CSSProperties, type DragEvent } from "react"
import { RenderTarget } from "framer"
import { convexCall, useConveneSession } from "./ConveneAccount.tsx"

// ---------- Types (match convex/aiPrompt.ts) ----------

export type FieldStatus = "found" | "inferred" | "unclear" | "conflicting" | "missing"
export type AIField = { name: string; value: string; status: FieldStatus; source_text: string; note: string }
export type AIEvent = { fields: AIField[]; recurrence: string; event_status_note: string; details: { label: string; value: string; source_text: string }[] }
export type Parsed = { outcome: "event_found" | "multiple_events" | "no_event" | "unreadable"; user_message: string; events: AIEvent[]; issues: string[] }
export type OrganizerMatch = { kind: "exact"; name: string } | { kind: "possible"; candidates: string[] } | { kind: "none" } | { error: string }
export type Duplicate = { title: string; slug: string; start: string; sameDay: boolean }
export type Outcome = {
    kind: "parsed" | "refusal" | "invalid"
    parsed: Parsed | null
    parseError: string | null
    checks: { organizer: OrganizerMatch[]; duplicates: Duplicate[][] } | null
    model: string | null
    runId: string | null
}
export type Phase = "idle" | "selected" | "uploading" | "reading" | "identifying" | "preparing" | "done" | "failed"
export type Fixture = {
    id: string
    title: string
    classification: string
    imageUrl: string
    fileType: string
    rawResponse: string
    outcome: Outcome | null // null when the recorded run was an API error
    error: string
    stages: { identifyingAt: number; modelDoneAt: number; checksDoneAt: number }
    model: string
    runId: string
    sourceNote: string
}

export type FlyerState = {
    mode: "ai" | "manual"
    phase: Phase
    file: { name: string; type: string; size: number; previewUrl: string; previewIsImage: boolean } | null
    error: string
    extractionId: string | null
    partial: AIField[]
    outcome: Outcome | null
    eventIndex: number | null
    applyCount: number // bumped when the form should (re)apply the chosen event
    demo: Fixture | null
    elapsedMs: number
    uploadPct: number
    partialText: string // live: the streamed JSON so far
    partialLen: number // demo: how much of the recorded response has "arrived"
    dupDismissed: boolean
    attention: number | null // fields still marked "?" in the form after an autofill
    undone: boolean // the person pressed "Undo autofill"
}

const initial: FlyerState = {
    mode: "ai",
    phase: "idle",
    file: null,
    error: "",
    extractionId: null,
    partial: [],
    outcome: null,
    eventIndex: null,
    applyCount: 0,
    demo: null,
    elapsedMs: 0,
    uploadPct: 0,
    partialText: "",
    partialLen: 0,
    dupDismissed: false,
    attention: null,
    undone: false,
}

// ---------- Shared store ----------

let state: FlyerState = initial
const listeners = new Set<() => void>()
function setState(patch: Partial<FlyerState> | ((s: FlyerState) => Partial<FlyerState>)) {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }
    listeners.forEach((l) => l())
}
export function useFlyer(): FlyerState {
    const [, force] = useState(0)
    useEffect(() => {
        const l = () => force((n) => n + 1)
        listeners.add(l)
        return () => {
            listeners.delete(l)
        }
    }, [])
    return state
}

const MAX_BYTES = 10 * 1024 * 1024
const TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"]
const MAX_SIDE = 2000 // photos are resized before upload (the model reads up to ~1600px)

let pollTimer: number | null = null
let runToken = 0 // bumped when a flyer is removed or replaced, so a late result is ignored
let demoTimers: number[] = []
let localFile: File | null = null
let localUrl: string | null = null

function stopTimers() {
    if (pollTimer) window.clearInterval(pollTimer)
    pollTimer = null
    demoTimers.forEach((t) => window.clearTimeout(t))
    demoTimers = []
}

/** Render the first page of a PDF flyer to an image (pdf.js, loaded only when needed). */
const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs"
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs"
async function pdfFirstPage(file: File): Promise<string | null> {
    try {
        const url = PDFJS
        const pdfjs: any = await import(/* @vite-ignore */ url)
        pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER
        const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
        // Use the first page that has something on it (test PDFs can start blank)
        for (let n = 1; n <= Math.min(doc.numPages, 3); n++) {
            const page = await doc.getPage(n)
            const base = page.getViewport({ scale: 1 })
            const viewport = page.getViewport({ scale: Math.min(2, 1400 / base.width) })
            const canvas = document.createElement("canvas")
            canvas.width = Math.round(viewport.width)
            canvas.height = Math.round(viewport.height)
            const ctx = canvas.getContext("2d")!
            ctx.fillStyle = "#FFFFFF"
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            await page.render({ canvasContext: ctx, viewport }).promise
            const sample = ctx.getImageData(0, 0, canvas.width, canvas.height).data
            let ink = 0
            for (let i = 0; i < sample.length; i += 4 * 97) if (sample[i] < 240 || sample[i + 1] < 240 || sample[i + 2] < 240) ink++
            if (ink > 20 || n === Math.min(doc.numPages, 3)) return canvas.toDataURL("image/jpeg", 0.9)
        }
        return null
    } catch {
        return null
    }
}

/** Resize large photos in the browser so they stay under the model's per-image limit. */
export async function prepareImage(file: File): Promise<Blob> {
    if (file.type === "application/pdf") return file
    const bitmap = await createImageBitmap(file).catch(() => null)
    if (!bitmap) throw new Error("This image couldn't be opened. Try a JPG or PNG.")
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && file.size < 4.5 * 1024 * 1024) return file
    const canvas = document.createElement("canvas")
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't prepare the image."))), "image/jpeg", 0.88))
}

/** Pull complete field entries out of a partly streamed JSON response. */
export function partialFields(text: string): AIField[] {
    const out: AIField[] = []
    const re = /\{\s*"name"\s*:/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
        let depth = 0
        let inStr = false
        let esc = false
        for (let i = m.index; i < text.length; i++) {
            const c = text[i]
            if (inStr) {
                if (esc) esc = false
                else if (c === "\\") esc = true
                else if (c === '"') inStr = false
            } else if (c === '"') inStr = true
            else if (c === "{") depth++
            else if (c === "}") {
                depth--
                if (depth === 0) {
                    try {
                        const f = JSON.parse(text.slice(m.index, i + 1))
                        if (typeof f.name === "string" && "note" in f) out.push(f)
                    } catch {}
                    break
                }
            }
        }
    }
    return out
}

function readable(e: unknown, fallback: string) {
    const msg = e instanceof Error ? e.message : String(e ?? "")
    const m = msg.match(/Uncaught Error: ([^\n]+)/)
    return m ? m[1].trim() : msg && msg.length < 200 ? msg : fallback
}

export const flyerActions = {
    setMode(mode: "ai" | "manual") {
        setState({ mode })
    },
    pick(file: File | undefined) {
        if (!file) return
        if (!TYPES.includes(file.type)) return setState({ error: "That file type isn't supported. Upload a JPG, PNG or WebP image, or a PDF.", phase: state.file ? state.phase : "idle" })
        if (file.size > MAX_BYTES) return setState({ error: "That file is larger than 10 MB. Try a screenshot or a smaller photo.", phase: state.file ? state.phase : "idle" })
        stopTimers()
        runToken++
        if (localUrl) URL.revokeObjectURL(localUrl)
        localFile = file
        localUrl = URL.createObjectURL(file)
        const old = state.extractionId
        if (old && !state.demo) convexCall("mutation", "aiFlyer:discard", { id: old }).catch(() => {})
        const isPdf = file.type === "application/pdf"
        setState({ ...initial, mode: "ai", applyCount: state.applyCount, phase: "selected", file: { name: file.name, type: file.type, size: file.size, previewUrl: localUrl, previewIsImage: !isPdf } })
        // PDFs: show page 1 as a picture, so no browser PDF viewer (or its toolbar) appears
        if (isPdf) {
            const forFile = file
            pdfFirstPage(file)
                .then((url) => {
                    if (url && localFile === forFile && state.file) setState({ file: { ...state.file, previewUrl: url, previewIsImage: true } })
                })
                .catch(() => {})
        }
        flyerActions.autofill()
    },
    remove() {
        stopTimers()
        runToken++
        const old = state.extractionId
        if (old && !state.demo) convexCall("mutation", "aiFlyer:discard", { id: old }).catch(() => {})
        if (localUrl) URL.revokeObjectURL(localUrl)
        localFile = null
        localUrl = null
        setState({ ...initial, mode: state.mode, applyCount: state.applyCount })
    },
    async autofill() {
        if (state.demo) return flyerActions.replay(state.demo)
        if (!localFile) return
        stopTimers()
        const myRun = ++runToken
        const t0 = Date.now()
        setState({ phase: "uploading", error: "", outcome: null, partial: [], partialText: "", eventIndex: null, elapsedMs: 0, uploadPct: 0, dupDismissed: false, undone: false })
        try {
            let id = state.extractionId
            if (id) {
                id = await convexCall("mutation", "aiFlyer:retry", { id })
            } else {
                const blob = await prepareImage(localFile)
                const url = await convexCall("mutation", "submissions:generateUploadUrl")
                const storageId: string = await new Promise((resolve, reject) => {
                    const xhr = new XMLHttpRequest()
                    xhr.open("POST", url)
                    xhr.setRequestHeader("Content-Type", blob.type || localFile!.type)
                    xhr.upload.onprogress = (e) => {
                        if (e.lengthComputable && myRun === runToken) setState({ uploadPct: Math.round((e.loaded / e.total) * 100) })
                    }
                    xhr.onload = () => {
                        try {
                            if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText).storageId)
                            else reject(new Error("The upload didn't finish. Check your connection and try again."))
                        } catch {
                            reject(new Error("The upload didn't finish. Check your connection and try again."))
                        }
                    }
                    xhr.onerror = () => reject(new Error("The upload didn't finish. Check your connection and try again."))
                    xhr.send(blob)
                })
                id = await convexCall("mutation", "aiFlyer:start", { fileId: storageId })
            }
            if (myRun !== runToken) {
                // Removed or replaced while uploading: throw this reading away
                convexCall("mutation", "aiFlyer:discard", { id }).catch(() => {})
                return
            }
            setState({ extractionId: id, phase: "reading" })
            const poll = async () => {
                if (myRun !== runToken) return
                try {
                    const r = await convexCall("query", "aiFlyer:get", { id })
                    if (!r) return
                    const elapsedMs = Date.now() - t0
                    if (r.stage === "done" || r.stage === "failed") {
                        stopTimers()
                        flyerActions.finish(r.stage === "failed" ? null : r.result, r.error ?? "", elapsedMs)
                    } else {
                        setState({ phase: r.stage, partial: r.partialText ? partialFields(r.partialText) : state.partial, partialText: r.partialText ?? state.partialText, elapsedMs })
                    }
                } catch {}
            }
            pollTimer = window.setInterval(poll, 600)
        } catch (e) {
            if (myRun !== runToken) return
            setState({ phase: "failed", error: readable(e, "Something went wrong uploading your flyer. Please try again.") })
        }
    },
    finish(outcome: Outcome | null, error: string, elapsedMs: number) {
        if (!outcome) return setState({ phase: "failed", error: error || "We couldn't read this flyer. Please try again.", elapsedMs })
        const events = outcome.parsed?.events ?? []
        const single = outcome.kind === "parsed" && outcome.parsed?.outcome === "event_found" && events.length >= 1
        setState((s) => ({
            phase: "done",
            outcome,
            elapsedMs,
            partial: [],
            eventIndex: single ? 0 : null,
            applyCount: single ? s.applyCount + 1 : s.applyCount,
            undone: false,
        }))
    },
    /** The form reports how many fields still need a look. */
    /** "Undo autofill": the form no longer holds the AI's details. */
    setUndone(undone: boolean) {
        if (state.undone !== undone) setState({ undone })
    },
    setAttention(n: number | null) {
        if (state.attention !== n) setState({ attention: n })
    },
    dismissDuplicate() {
        setState({ dupDismissed: true })
    },
    chooseEvent(index: number) {
        setState((s) => ({ eventIndex: index, applyCount: s.applyCount + 1, undone: false }))
    },
    /** Classroom demo: replay an observed response with its recorded timing. */
    replay(fixture: Fixture) {
        stopTimers()
        if (localUrl) URL.revokeObjectURL(localUrl)
        localFile = null
        localUrl = null
        const { identifyingAt, modelDoneAt, checksDoneAt } = fixture.stages
        setState({
            ...initial,
            mode: "ai",
            applyCount: state.applyCount,
            demo: fixture,
            file: { name: fixture.title, type: "image/jpeg", size: 0, previewUrl: fixture.imageUrl, previewIsImage: true },
            phase: "uploading",
        })
        const at = (ms: number, fn: () => void) => demoTimers.push(window.setTimeout(fn, ms))
        const upload = 600 // the upload itself isn't part of the recorded run
        for (let i = 1; i <= 5; i++) at((upload * i) / 5, () => setState({ uploadPct: i * 20 }))
        at(upload, () => setState({ phase: "reading", elapsedMs: 0 }))
        const raw = fixture.rawResponse
        const streamMs = Math.max(400, modelDoneAt - identifyingAt)
        if (raw) {
            const steps = 24
            for (let i = 1; i <= steps; i++) {
                at(upload + identifyingAt + (streamMs * i) / steps, () =>
                    setState({ phase: "identifying", partial: partialFields(raw.slice(0, Math.round((raw.length * i) / steps))), partialLen: Math.round((raw.length * i) / steps), elapsedMs: identifyingAt + (streamMs * i) / steps }),
                )
            }
        }
        if (fixture.outcome?.kind === "parsed" && fixture.outcome.checks) at(upload + modelDoneAt, () => setState({ phase: "preparing" }))
        at(upload + Math.max(modelDoneAt, checksDoneAt || 0) + 50, () => flyerActions.finish(fixture.outcome, fixture.error ? "The flyer reader couldn't process this request." : "", Math.max(modelDoneAt, checksDoneAt || 0)))
    },
    exitDemo() {
        stopTimers()
        setState({ ...initial, mode: state.mode, applyCount: state.applyCount })
    },
    /** Raw file for "use the flyer as the event image" (live uploads only). */
    localFile() {
        return localFile
    },
}

// ---------- What to tell the person (drives the status component) ----------

export type StatusKey =
    | "Uploading"
    | "Reading"
    | "Identifying"
    | "Preparing"
    | "Success"
    | "Partial"
    | "Uncertain"
    | "Conflicting"
    | "Duplicate"
    | "Multiple"
    | "Unreadable"
    | "No Event"
    | "Refusal"
    | "Invalid"
    | "Error"

const REQUIRED = ["title", "description", "organizer_name", "start_date", "street_address", "town"]
export const FIELD_LABEL: Record<string, string> = {
    title: "Event name",
    description: "Description",
    organizer_name: "Organizer",
    website: "Website",
    start_date: "Start date",
    start_time: "Start time",
    end_date: "End date",
    end_time: "End time",
    all_day: "All-day",
    venue: "Venue",
    street_address: "Street address",
    town: "Town",
}

export function chosenEvent(s: FlyerState): AIEvent | null {
    const events = s.outcome?.parsed?.events ?? []
    return s.eventIndex !== null ? events[s.eventIndex] ?? null : null
}

const list = (names: string[]) => names.map((n) => FIELD_LABEL[n] ?? n).join(", ")

export function statusFor(s: FlyerState): { key: StatusKey; title: string; body: string } | null {
    const secs = Math.max(1, Math.round(s.elapsedMs / 1000))
    switch (s.phase) {
        case "idle":
        case "selected":
            return null
        case "uploading":
            return { key: "Uploading", title: "Uploading your flyer…", body: "Sending it securely to Convene." }
        case "reading":
            return { key: "Reading", title: "Reading your flyer…", body: "Looking over the text and layout. This usually takes 10–20 seconds." }
        case "identifying":
            return { key: "Identifying", title: "Identifying event details…", body: s.partial.length ? `Found ${s.partial.filter((f) => f.status !== "missing").length} details so far. They'll appear in the form below.` : "Picking out the name, date, time and place." }
        case "preparing":
            return { key: "Preparing", title: "Preparing your event form…", body: "Checking for a matching organizer and for events already on Convene." }
        case "failed":
            return { key: "Error", title: "We couldn't read this flyer", body: `${s.error} You can try again, upload a different file, or add the event manually.` }
    }
    const o = s.outcome
    if (!o) return null
    if (o.kind === "refusal") return { key: "Refusal", title: "This flyer couldn't be processed", body: "Our flyer reader declined to read this upload. Try a different flyer, or add the event manually." }
    if (o.kind === "invalid" || !o.parsed) return { key: "Invalid", title: "Something went wrong reading the details", body: "The flyer reader sent back something we couldn't use. Try again, or add the event manually." }
    const p = o.parsed
    if (p.outcome === "no_event") return { key: "No Event", title: "We couldn't find event details on this image", body: "Try a flyer or screenshot that shows the event name, date and place, or add it manually." }
    if (p.outcome === "unreadable" || (p.outcome !== "multiple_events" && !p.events.length))
        return { key: "Unreadable", title: "We're having trouble reading this image", body: p.user_message || "Try a clearer, closer photo in good light, or add the event manually." }
    if (s.eventIndex === null) return { key: "Multiple", title: `We found ${p.events.length} events on this flyer`, body: "Choose the one you'd like to submit. You can submit the others separately." }

    const e = chosenEvent(s)
    if (!e) return null
    // Observed (F19): a very blurry flyer came back as "event_found" with almost
    // every field unclear, so judge readability from the fields, not the label.
    const keyKnown = ["start_date", "town", "street_address", "venue"].some((n) => e.fields.find((f) => f.name === n && (f.status === "found" || f.status === "inferred") && f.value))
    if (!keyKnown && e.fields.filter((f) => f.status === "unclear").length >= 5)
        return { key: "Unreadable", title: "We could only read part of this flyer", body: p.user_message || "Try a clearer, closer photo, or fill in the rest yourself." }
    // A one-day event's end date often repeats the start; that isn't something to check
    const startValue = e.fields.find((f) => f.name === "start_date")?.value ?? ""
    const fields = e.fields.filter((f) => !(f.name === "end_date" && f.value && f.value === startValue))
    // "Undo autofill": nothing from the flyer is in the form any more
    if (s.undone) return null
    // Everything required is filled in and every marked field was reviewed
    if (s.attention === 0) return { key: "Success", title: "All required details are filled in", body: "" }
    const conflicting = fields.filter((f) => f.status === "conflicting").map((f) => f.name)
    if (conflicting.length) return { key: "Conflicting", title: "The flyer gives more than one answer", body: "" }
    const unclear = fields.filter((f) => f.status === "unclear").map((f) => f.name)
    // The form marks which fields need a look (yellow ?), so the banner stays short
    if (unclear.length) return { key: "Uncertain", title: "A few details need a closer look", body: "" }
    const missing = REQUIRED.filter((n) => {
        const f = e.fields.find((x) => x.name === n)
        return !f || f.status === "missing" || !f.value
    })
    if (missing.length) return { key: "Partial", title: "A few details need a closer look", body: "" }
    return { key: "Success", title: "We've filled in the details we found", body: `Done in ${secs} seconds. Please review every field against the flyer before submitting — the flyer reader can make mistakes.` }
}

/** Separate notice: the event may already be listed on Convene. */
export function duplicateFor(s: FlyerState): { key: StatusKey; title: string; body: string } | null {
    if (s.phase !== "done" || s.eventIndex === null || s.dupDismissed) return null
    const dupes = s.outcome?.checks?.duplicates?.[s.eventIndex] ?? []
    if (!dupes.length) return null
    const d = dupes[0]
    const when = new Date(d.start).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    return { key: "Duplicate", title: "This event may already be on Convene", body: `We found “${d.title}” (${when}). Check it before submitting so it isn't listed twice.` }
}

// ---------- Motion while the flyer is being read ----------

const MOTION_CSS = `
@keyframes cvAiPulse { 0% { box-shadow: 0 0 0 0 rgba(0, 127, 168, 0.45) } 70% { box-shadow: 0 0 0 10px rgba(0, 127, 168, 0) } 100% { box-shadow: 0 0 0 0 rgba(0, 127, 168, 0) } }
@keyframes cvAiFade { 0%, 100% { opacity: 1 } 50% { opacity: 0.35 } }
@keyframes cvAiShimmer { 0% { background-position: 150% 0 } 100% { background-position: -50% 0 } }
.cv-ai-busy [data-framer-name="Icon"] { animation: cvAiPulse 1.6s ease-out infinite; }
.cv-ai-busy [data-framer-name="Glyph"] { animation: cvAiFade 1.2s ease-in-out infinite; }
.cv-ai-busy [data-framer-name^="Step"] { background-image: linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.75) 50%, rgba(255,255,255,0) 100%); background-size: 200% 100%; animation: cvAiShimmer 1.4s linear infinite; }
.cv-ai-reading-tag { animation: cvAiFade 1.6s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) {
  .cv-ai-busy [data-framer-name="Icon"], .cv-ai-busy [data-framer-name="Glyph"], .cv-ai-busy [data-framer-name^="Step"], .cv-ai-reading-tag { animation: none; }
}`

/** Adds the motion styles to the page once. */
export function useAiMotionStyles() {
    useEffect(() => {
        if (typeof document === "undefined" || document.getElementById("convene-ai-motion")) return
        const el = document.createElement("style")
        el.id = "convene-ai-motion"
        el.textContent = MOTION_CSS
        document.head.appendChild(el)
    }, [])
}

export const isBusy = (s: FlyerState) => s.phase === "uploading" || s.phase === "reading" || s.phase === "identifying" || s.phase === "preparing"

// ---------- Status component override ----------

// "AI/Flyer Status" component: variant ids by name, and its Title/Body variables.
export const STATUS_VARIANTS: Record<string, string> = {
    Reading: "z0CjRb37n",
    Uploading: "Bc7oggbXs",
    Identifying: "X9JnqYxqG",
    Preparing: "QjpYty7CI",
    Success: "vOvVoMvsO",
    Partial: "QWJT8WBfz",
    Uncertain: "C4w2kq18q",
    Conflicting: "kcY1wRJ0B",
    Duplicate: "UdpIWu7uG",
    Multiple: "x3wV71AO0",
    Unreadable: "JYVdCZaag",
    "No Event": "R8ZxkPqmZ",
    Refusal: "yhBMboPSI",
    Invalid: "tZSMyBjcb",
    Error: "ym0B0r_x3",
}
export const STATUS_TITLE_ID = "JRGFxyS9C"
export const STATUS_BODY_ID = "fhmUb0pmS"

function CollapseSelf() {
    const marker = useRef<HTMLSpanElement | null>(null)
    useEffect(() => {
        const container = marker.current?.parentElement
        if (!container || container.children.length !== 1) return
        const previous = container.style.display
        container.style.display = "none"
        return () => {
            container.style.display = previous
        }
    }, [])
    return <span ref={marker} style={{ display: "none" }} />
}

function statusOverride(pick: (s: FlyerState) => { key: StatusKey; title: string; body: string } | null) {
    return (Component: ComponentType<any>): ComponentType<any> =>
    forwardRef((props: any, ref) => {
        const s = useFlyer()
        useAiMotionStyles()
        if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
        const status = s.mode === "ai" ? pick(s) : null
        if (!status) return <CollapseSelf />
        const variant = STATUS_VARIANTS[status.key] ?? props.variant
        return (
            <Component
                ref={ref}
                {...props}
                variant={variant}
                className={[props.className, ["Uploading", "Reading", "Identifying", "Preparing"].includes(status.key) ? "cv-ai-busy" : ""].filter(Boolean).join(" ")}
                title={status.title}
                body={status.body}
                {...(STATUS_TITLE_ID ? { [STATUS_TITLE_ID]: status.title } : {})}
                {...(STATUS_BODY_ID ? { [STATUS_BODY_ID]: status.body } : {})}
                role={status.key === "Error" || status.key === "Refusal" || status.key === "Invalid" ? "alert" : "status"}
                aria-live="polite"
            />
        )
    })
}

/** Shows the AI/Flyer Status component in the variant for the current response state. */
export function withFlyerStatus(Component: ComponentType<any>): ComponentType<any> {
    return statusOverride(statusFor)(Component)
}

/** A second AI/Flyer Status instance: the possible-duplicate notice. */
export function withDuplicateNotice(Component: ComponentType<any>): ComponentType<any> {
    return statusOverride(duplicateFor)(Component)
}

// ---------- Look (Convene tokens) ----------

const INK = "var(--token-766c7b20-3a7a-431a-bb58-dce3789d11e9, #12334B)"
const SLATE = "var(--token-331fe234-a4d3-43b9-b5b5-4d091d2f2a82, #4F6676)"
const BLUE = "var(--token-f3f67ece-e2d9-4ae0-aa5e-632989d72bbc, #007FA8)"
const BORDER = "var(--token-d374ee71-46a4-4f76-8a28-4dd1b609e0e9, rgba(18, 51, 75, 0.16))"
const SUBTLE = "var(--token-9eaa5718-d990-40f2-9028-d071cc915fbc, rgba(18, 51, 75, 0.1))"
const FOAM = "var(--token-f2b63bc9-cffd-4037-bf7f-4aac97e4920f, #EAF7F7)"
const SAND = "var(--token-6aaf44c4-3672-4637-bee8-868e7c1c3d18, #F8F5EF)"
const SANS = '"Plus Jakarta Sans", sans-serif'

const card: CSSProperties = { background: "#FFFFFF", border: `1px solid ${SUBTLE}`, borderRadius: 16, padding: 24 }
const pill = (active: boolean): CSSProperties => ({
    height: 40,
    padding: "0 18px",
    borderRadius: 999,
    border: `1px solid ${active ? BLUE : BORDER}`,
    background: active ? BLUE : "#FFFFFF",
    color: active ? "#FFFFFF" : INK,
    fontFamily: SANS,
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
})
const primary: CSSProperties = { height: 44, padding: "0 22px", borderRadius: 999, border: "none", background: BLUE, color: "#FFFFFF", fontFamily: SANS, fontSize: 15, fontWeight: 700, cursor: "pointer" }
const secondary: CSSProperties = { height: 38, padding: "0 16px", borderRadius: 999, border: `1px solid ${BORDER}`, background: "#FFFFFF", color: INK, fontFamily: SANS, fontSize: 14, fontWeight: 600, cursor: "pointer" }
const quiet: CSSProperties = { ...secondary, border: "none", background: "none", color: SLATE, padding: "0 8px" }

function SparkIcon({ size = 18 }: { size?: number }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 3l1.8 4.9L18.7 9.7 13.8 11.5 12 16.4 10.2 11.5 5.3 9.7 10.2 7.9 12 3z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
    )
}

function useIsAdminDemo() {
    const { user } = useConveneSession() as any
    const [on, setOn] = useState(false)
    useEffect(() => {
        setOn(!!user?.isAdmin && new URLSearchParams(window.location.search).get("demo") === "1")
    }, [user])
    return on
}

/** Admin-only (?demo=1): pick an observed model response to replay. */
function FixturePicker() {
    const [fixtures, setFixtures] = useState<Fixture[] | null>(null)
    const [error, setError] = useState("")
    const s = useFlyer()
    useEffect(() => {
        convexCall("query", "aiFixtures:list")
            .then((r: Fixture[]) => setFixtures(r))
            .catch((e: unknown) => setError(readable(e, "Couldn't load fixtures.")))
    }, [])
    return (
        <div style={{ border: `2px dashed ${BORDER}`, borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 8, background: SAND }}>
            <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: SLATE }}>Demo mode · admins only</div>
            <div style={{ fontSize: 14, color: INK }}>Replay a recorded model response from the AI Response Fixtures collection. No live AI call is made, and demo responses can't be submitted.</div>
            {error && <div style={{ fontSize: 14, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>{error}</div>}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <select
                    aria-label="Observed response"
                    value={s.demo?.id ?? ""}
                    onChange={(e) => {
                        const f = fixtures?.find((x) => x.id === e.target.value)
                        if (f) flyerActions.replay(f)
                    }}
                    style={{ height: 38, borderRadius: 10, border: `1px solid ${BORDER}`, padding: "0 10px", fontFamily: SANS, fontSize: 14, color: INK, maxWidth: "100%", flex: "1 1 260px" }}
                >
                    <option value="" disabled>
                        {fixtures ? `Choose one of ${fixtures.length} observed responses` : "Loading…"}
                    </option>
                    {fixtures?.map((f) => (
                        <option key={f.id} value={f.id}>
                            {f.id} · {f.title} — {f.classification}
                        </option>
                    ))}
                </select>
                {s.demo && (
                    <>
                        <button type="button" style={secondary} onClick={() => flyerActions.replay(s.demo!)}>
                            Replay
                        </button>
                        <button type="button" style={quiet} onClick={flyerActions.exitDemo}>
                            Exit demo
                        </button>
                    </>
                )}
            </div>
            {s.demo && (
                <div style={{ fontSize: 12, color: SLATE }}>
                    Observed run {s.demo.runId} · {s.demo.model}
                    {s.demo.sourceNote ? ` · ${s.demo.sourceNote}` : ""}
                </div>
            )}
        </div>
    )
}

// ---------- The upload panel ----------

/**
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 */
export function FlyerAssistant() {
    const s = useFlyer()
    const { ready, user } = useConveneSession()
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    const demoOn = useIsAdminDemo()
    useAiMotionStyles()
    const [drag, setDrag] = useState(false)
    const [isPhone, setIsPhone] = useState(false)
    const inputRef = useRef<HTMLInputElement | null>(null)
    useEffect(() => {
        openPicker = () => inputRef.current?.click()
        return () => {
            openPicker = null
        }
    }, [])
    const cameraRef = useRef<HTMLInputElement | null>(null)

    useEffect(() => {
        const check = () => setIsPhone(window.matchMedia("(max-width: 700px), (pointer: coarse)").matches)
        check()
        window.addEventListener("resize", check)
        return () => window.removeEventListener("resize", check)
    }, [])

    // Signed-out visitors see the existing sign-in prompt from the form below
    if (!isCanvas && (!ready || !user)) return <CollapseSelf />

    const busy = s.phase === "uploading" || s.phase === "reading" || s.phase === "identifying" || s.phase === "preparing"
    const events = s.outcome?.parsed?.events ?? []
    const isPdf = s.file?.type === "application/pdf"

    const onDrop = (e: DragEvent) => {
        e.preventDefault()
        setDrag(false)
        flyerActions.pick(e.dataTransfer.files?.[0])
    }

    return (
        <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 16, fontFamily: SANS, color: INK }}>
            {s.mode === "ai" && (
                <div style={{ ...card, display: "flex", flexDirection: "column", gap: 16 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: "-0.01em", display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ color: BLUE, display: "inline-flex" }}>
                                <SparkIcon size={20} />
                            </span>
                            Have an event flyer?
                        </div>
                        <div style={{ fontSize: 15, color: SLATE, lineHeight: 1.5 }}>Upload a photo or screenshot, and we'll fill out the event details for you.</div>
                        <div style={{ fontSize: 13, color: SLATE, lineHeight: 1.5, display: "flex", gap: 6, alignItems: "flex-start" }}>
                            <span aria-hidden="true">ⓘ</span>
                            <span>AI can make mistakes. You can review and edit all event details before submitting. A Convene admin will review your event before it’s published.</span>
                        </div>
                        <div style={{ fontSize: 13, color: SLATE }}>No flyer? Skip this and fill in the form below.</div>
                    </div>

                    {demoOn && <FixturePicker />}

                    {!s.file ? (
                        <div
                            onDragOver={(e) => {
                                e.preventDefault()
                                setDrag(true)
                            }}
                            onDragLeave={() => setDrag(false)}
                            onDrop={onDrop}
                            style={{
                                border: `2px dashed ${drag ? BLUE : BORDER}`,
                                background: drag ? FOAM : SAND,
                                borderRadius: 14,
                                padding: "28px 20px",
                                display: "flex",
                                flexDirection: "column",
                                alignItems: "center",
                                gap: 12,
                                textAlign: "center",
                            }}
                        >
                            <div style={{ color: BLUE }}>
                                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                    <rect x="3" y="4" width="18" height="16" rx="3" stroke="currentColor" strokeWidth="1.6" />
                                    <circle cx="9" cy="10" r="1.8" stroke="currentColor" strokeWidth="1.6" />
                                    <path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                                </svg>
                            </div>
                            <div style={{ fontSize: 15, fontWeight: 600 }}>{isPhone ? "Take a photo of a flyer, or choose one" : "Drag and drop your flyer here"}</div>
                            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
                                {isPhone && (
                                    <button type="button" style={primary} onClick={() => cameraRef.current?.click()}>
                                        Take a photo
                                    </button>
                                )}
                                <button type="button" style={isPhone ? secondary : primary} onClick={() => inputRef.current?.click()}>
                                    {isPhone ? "Choose from photos or files" : "Choose a file"}
                                </button>
                            </div>
                            <div style={{ fontSize: 13, color: SLATE }}>JPG, PNG, WebP or PDF · up to 10 MB · one event at a time. We'll start reading it right away.</div>
                        </div>
                    ) : (
                        <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                            <div
                                aria-label="Flyer preview"
                                style={{
                                    width: 120,
                                    height: 150,
                                    borderRadius: 12,
                                    border: `1px solid ${SUBTLE}`,
                                    background: !s.file.previewIsImage ? FOAM : `center / contain no-repeat url(${s.file.previewUrl}), ${SAND}`,
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    flexShrink: 0,
                                    fontSize: 13,
                                    fontWeight: 700,
                                    color: SLATE,
                                }}
                            >
                                {!s.file.previewIsImage ? "PDF" : ""}
                            </div>
                            <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: "1 1 220px", minWidth: 0 }}>
                                <div style={{ fontSize: 15, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.file.name}</div>
                                {s.file.size > 0 && <div style={{ fontSize: 13, color: SLATE }}>{(s.file.size / 1024 / 1024).toFixed(1)} MB</div>}
                                {s.demo && <div style={{ fontSize: 13, color: SLATE }}>Demo response · {s.demo.classification}</div>}
                                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                    {(s.phase === "done" || s.phase === "failed") && (
                                        <button type="button" style={secondary} onClick={flyerActions.autofill}>
                                            {s.demo ? "Replay" : "Try again"}
                                        </button>
                                    )}
                                    {!s.demo && (
                                        <button type="button" style={secondary} onClick={() => inputRef.current?.click()}>
                                            Replace flyer
                                        </button>
                                    )}
                                    <button type="button" style={quiet} onClick={s.demo ? flyerActions.exitDemo : flyerActions.remove}>
                                        {busy ? "Stop and remove" : "Remove"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {s.error && s.phase !== "failed" && (
                        <div role="alert" style={{ fontSize: 14, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>
                            {s.error}
                        </div>
                    )}

                    <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" style={{ display: "none" }} onChange={(e) => { flyerActions.pick(e.target.files?.[0]); e.target.value = "" }} />
                    <input ref={cameraRef} type="file" accept="image/*" capture="environment" style={{ display: "none" }} onChange={(e) => { flyerActions.pick(e.target.files?.[0]); e.target.value = "" }} />
                </div>
            )}
        </div>
    )
}

// ---------- Response states (below the status banner) ----------
//
// Step list while working, a live checklist of details as they stream in, a short
// summary once done, the choices (which event, which date) and recovery actions.
// Everything here comes from the live response or the replayed fixture.

/** The form registers these so the response cards can act on it. */
export type FormHandlers = { focus: (key?: string) => void; undo: () => void; clear: (key: string) => void; restoreField: (key: string) => void }
let formHandlers: FormHandlers | null = null
export function registerFormHandlers(h: FormHandlers) {
    formHandlers = h
    return () => {
        if (formHandlers === h) formHandlers = null
    }
}
let openPicker: (() => void) | null = null

const MOTION_EXTRA_CSS = `
@keyframes cvAiSpin { to { transform: rotate(360deg) } }
.cv-ai-spin { animation: cvAiSpin 0.9s linear infinite; }
@media (prefers-reduced-motion: reduce) { .cv-ai-spin { animation: none; } }`

function useExtraMotion() {
    useEffect(() => {
        if (typeof document === "undefined" || document.getElementById("convene-ai-motion-2")) return
        const el = document.createElement("style")
        el.id = "convene-ai-motion-2"
        el.textContent = MOTION_EXTRA_CSS
        document.head.appendChild(el)
    }, [])
}

function Mark({ state }: { state: "done" | "active" | "todo" | "missing" }) {
    if (state === "done")
        return (
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="10" cy="10" r="10" fill="#35B9B5" />
                <path d="M6 10.2l2.6 2.6L14 7.4" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
        )
    if (state === "active")
        return (
            <svg className="cv-ai-spin" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="10" cy="10" r="8" stroke="rgba(0,127,168,0.18)" strokeWidth="2.5" fill="none" />
                <path d="M10 2a8 8 0 0 1 8 8" stroke="#007FA8" strokeWidth="2.5" fill="none" strokeLinecap="round" />
            </svg>
        )
    if (state === "missing")
        return (
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="10" cy="10" r="9" stroke="rgba(18,51,75,0.25)" strokeWidth="1.5" fill="none" />
                <path d="M6.5 10h7" stroke="rgba(18,51,75,0.45)" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
        )
    return (
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="9" stroke="rgba(18,51,75,0.25)" strokeWidth="1.5" fill="none" />
        </svg>
    )
}

const prettyDate = (v: string) => {
    if (!v) return ""
    const m = v.match(/^(\?{4}|\d{4})-(\d{2})-(\d{2})$/)
    if (!m) return v
    const [, y, mo, d] = m
    if (y === "????") return `${new Date(Date.UTC(2000, Number(mo) - 1, Number(d))).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })} (year not shown)`
    return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d))).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
}
const prettyTime = (v: string) => {
    const m = v.match(/^(\d{2}):(\d{2})$/)
    if (!m) return v
    const h = Number(m[1])
    return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`
}

/** One row of the summary: label, value, and a plain-language flag when needed. */
type Line = { label: string; value: string; flag: "" | "missing" | "check" }
function summaryLines(e: AIEvent): Line[] {
    const f = (n: string) => e.fields.find((x) => x.name === n)
    const flagOf = (...xs: (AIField | undefined)[]): Line["flag"] => {
        if (xs.every((x) => !x || x.status === "missing" || !x.value)) return "missing"
        if (xs.some((x) => x && (x.status === "unclear" || x.status === "conflicting"))) return "check"
        return ""
    }
    const date = f("start_date")
    const st = f("start_time")
    const et = f("end_time")
    const allDay = f("all_day")?.value === "yes"
    const time = allDay ? "All day" : [st?.value && prettyTime(st.value), et?.value && prettyTime(et.value)].filter(Boolean).join(" – ")
    const where = [f("venue")?.value, f("town")?.value].filter(Boolean).join(", ")
    const price = e.details.find((d) => /price|cost|admission/i.test(d.label))
    const dateFlag = date?.value?.startsWith("????") ? "check" : flagOf(date)
    return [
        { label: "Event title", value: f("title")?.value || "", flag: flagOf(f("title")) },
        { label: "Date", value: prettyDate(date?.value || ""), flag: dateFlag },
        { label: "Time", value: time, flag: allDay ? "" : flagOf(st) },
        { label: "Location", value: where || f("street_address")?.value || "", flag: flagOf(f("venue"), f("town"), f("street_address")) },
        { label: "Cost", value: price?.value || "", flag: price ? "" : "missing" },
    ]
}

/** Checklist while the model writes: which details have arrived so far. */
function streamingLines(partial: AIField[], text: string): { label: string; value: string; state: "done" | "active" | "todo" | "missing" }[] {
    const got = (n: string) => partial.find((x) => x.name === n)
    const order: [string, string[]][] = [
        ["Event title", ["title"]],
        ["Date", ["start_date"]],
        ["Time", ["start_time", "end_time"]],
        ["Location", ["venue", "street_address", "town"]],
    ]
    const rows = order.map(([label, names]) => {
        const last = got(names[names.length - 1])
        const vals = names.map((n) => got(n)).filter(Boolean) as AIField[]
        const value =
            label === "Date" ? prettyDate(vals[0]?.value || "") : label === "Time" ? vals.map((v) => prettyTime(v.value)).filter(Boolean).join(" – ") : vals.map((v) => v.value).filter(Boolean).join(", ")
        return { label, value, state: (last ? (value ? "done" : "missing") : "todo") as "done" | "missing" | "todo" }
    })
    const costDone = /"details"\s*:\s*\[/.test(text) && /\]\s*,\s*"(event_status_note|recurrence|fields)"|\]\s*\}/.test(text.slice(text.search(/"details"\s*:/)))
    const priceMatch = text.match(/"label"\s*:\s*"(Price|Cost|Admission)[^"]*"\s*,\s*"(?:source_text"\s*:\s*"[^"]*"\s*,\s*")?value"\s*:\s*"([^"]+)"/i)
    rows.push({ label: "Cost", value: priceMatch?.[2] || "", state: priceMatch ? "done" : costDone ? "missing" : "todo" })
    const firstTodo = rows.findIndex((r) => r.state === "todo")
    if (firstTodo >= 0) rows[firstTodo] = { ...rows[firstTodo], state: "active" }
    return rows
}

const rowBox: CSSProperties = { display: "flex", alignItems: "center", gap: 12, padding: "10px 12px", borderRadius: 10 }
const btn = (primaryStyle: boolean): CSSProperties => (primaryStyle ? { ...primary, height: 40, fontSize: 14 } : { ...secondary, height: 40 })

function Thumb({ s }: { s: FlyerState }) {
    if (!s.file) return null
    const isPdf = !s.file.previewIsImage
    return (
        <div
            aria-hidden="true"
            style={{
                width: 84,
                height: 104,
                borderRadius: 10,
                border: `1px solid ${SUBTLE}`,
                background: isPdf ? FOAM : `center / cover no-repeat url(${s.file.previewUrl}), ${SAND}`,
                flexShrink: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 12,
                fontWeight: 700,
                color: SLATE,
            }}
        >
            {isPdf ? "PDF" : ""}
        </div>
    )
}

/**
 * The response details under the status banner: steps, streaming checklist,
 * summary, choices and recovery actions.
 *
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 */
export function FlyerResponse() {
    const s = useFlyer()
    useAiMotionStyles()
    useExtraMotion()
    const [pick, setPick] = useState<number | null>(null)
    const [dateChoice, setDateChoice] = useState<"flyer" | "other" | null>(null)
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    useEffect(() => {
        setPick(null)
        setDateChoice(null)
    }, [s.outcome])
    if (isCanvas) return <div style={{ ...card, fontFamily: SANS, color: SLATE, fontSize: 14 }}>Flyer response details appear here (steps, summary, choices).</div>
    if (s.mode !== "ai" || !s.file || s.phase === "idle" || s.phase === "selected") return <CollapseSelf />

    const busy = isBusy(s)
    const status = statusFor(s)
    const focus = (key?: string) => formHandlers?.focus(key)
    const manual = () => {
        formHandlers?.undo()
        focus("title")
    }
    const wrap: CSSProperties = { ...card, padding: 20, display: "flex", flexDirection: "column", gap: 14, fontFamily: SANS, color: INK }

    // 2–4: uploading, reading, identifying, preparing
    if (busy) {
        const order = ["uploading", "reading", "identifying", "preparing"]
        const at = order.indexOf(s.phase)
        const steps = [
            { text: s.phase === "uploading" ? "Uploading your flyer…" : "Upload complete", i: 0 },
            { text: at > 1 ? "Flyer read" : "Reading your flyer…", i: 1 },
            { text: at > 2 ? "Event details identified" : "Identifying event details…", i: 2 },
            { text: "Preparing your event form…", i: 3 },
        ]
        const raw = s.demo ? s.demo.rawResponse : ""
        return (
            <div style={wrap} aria-live="polite">
                {s.phase === "uploading" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <div style={{ fontSize: 13, color: SLATE }}>Uploading…{s.uploadPct ? ` ${s.uploadPct}%` : ""}</div>
                        <div style={{ height: 6, borderRadius: 999, background: "rgba(18,51,75,0.08)", overflow: "hidden" }}>
                            <div style={{ width: `${Math.max(8, s.uploadPct)}%`, height: "100%", background: BLUE, transition: "width 0.2s" }} />
                        </div>
                    </div>
                )}
                <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                    {steps.map((st) => {
                        const state = st.i < at || (st.i === 0 && at > 0) ? "done" : st.i === at ? "active" : "todo"
                        return (
                            <li key={st.i} style={{ ...rowBox, background: state === "active" ? FOAM : "transparent", fontWeight: state === "active" ? 700 : 400, color: state === "todo" ? SLATE : INK, fontSize: 15 }}>
                                <Mark state={state as any} />
                                {st.text}
                            </li>
                        )
                    })}
                </ol>
                {(s.phase === "identifying" || s.phase === "preparing") && (
                    <div style={{ borderTop: `1px solid ${SUBTLE}`, paddingTop: 12, display: "flex", flexDirection: "column", gap: 2 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: SLATE, marginBottom: 4 }}>Finding event details</div>
                        {streamingLines(s.partial, s.demo ? raw.slice(0, Math.max(0, s.partialLen)) : s.partialText).map((r) => (
                            <div key={r.label} style={{ ...rowBox, padding: "8px 12px", background: r.state === "active" ? FOAM : "transparent" }}>
                                <Mark state={r.state} />
                                <div style={{ display: "flex", flexDirection: "column" }}>
                                    <span style={{ fontSize: 12, color: SLATE }}>{r.label}</span>
                                    <span style={{ fontSize: 15, fontWeight: r.state === "done" ? 600 : 400, color: r.state === "done" ? INK : SLATE }}>
                                        {r.state === "done" ? r.value : r.state === "active" ? "Extracting…" : r.state === "missing" ? "Not on the flyer" : ""}
                                    </span>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        )
    }

    const p = s.outcome?.parsed
    const events = p?.events ?? []
    const failedKinds = ["Error", "Refusal", "Invalid", "No Event", "Unreadable"]

    // 11–14: unreadable, no event, refusal, invalid, error
    if (status && failedKinds.includes(status.key)) {
        const primaryLabel = status.key === "Unreadable" ? "Try a clearer image" : status.key === "Error" || status.key === "Invalid" ? "Choose a different file" : "Upload a different flyer"
        const detail =
            status.key === "Unreadable"
                ? "The flyer may be blurry, too dark, or low resolution."
                : status.key === "No Event"
                  ? p?.user_message || "This doesn't appear to be an event flyer, or the information isn't clear."
                  : status.key === "Refusal"
                    ? "This upload couldn't be processed. Try a different flyer or screenshot."
                    : "Please upload a JPG, PNG, WebP or PDF file (up to 10 MB)."
        return (
            <div style={wrap}>
                <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                    <Thumb s={s} />
                    <div style={{ fontSize: 14, color: SLATE, lineHeight: 1.5 }}>{detail}</div>
                </div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <button type="button" style={btn(true)} onClick={() => openPicker?.()}>
                        {primaryLabel}
                    </button>
                    {(status.key === "Error" || status.key === "Invalid") && (
                        <button type="button" style={btn(false)} onClick={flyerActions.autofill}>
                            Try again
                        </button>
                    )}
                    <button type="button" style={btn(false)} onClick={manual}>
                        Add event manually
                    </button>
                </div>
            </div>
        )
    }

    // 9: several events — choose one, then continue
    if (p?.outcome === "multiple_events" && s.eventIndex === null) {
        return (
            <div style={wrap}>
                <div role="radiogroup" aria-label="Which event would you like to submit?" style={{ display: "flex", flexDirection: "column", border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden" }}>
                    {events.map((e, i) => {
                        const get = (n: string) => e.fields.find((f) => f.name === n)?.value || ""
                        const when = [prettyDate(get("start_date")), get("start_time") && prettyTime(get("start_time"))].filter(Boolean).join(" · ")
                        return (
                            <label key={i} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "12px 14px", borderTop: i ? `1px solid ${SUBTLE}` : "none", background: pick === i ? FOAM : "#FFFFFF", cursor: "pointer" }}>
                                <input type="radio" name="flyer-event" checked={pick === i} onChange={() => setPick(i)} style={{ width: 18, height: 18, accentColor: BLUE, margin: "2px 0 0" }} />
                                <span style={{ display: "flex", flexDirection: "column" }}>
                                    <span style={{ fontSize: 15, fontWeight: 700 }}>{get("title") || `Event ${i + 1}`}</span>
                                    <span style={{ fontSize: 13, color: SLATE }}>{[when, get("town") || get("venue")].filter(Boolean).join(" · ") || "Details unclear"}</span>
                                </span>
                            </label>
                        )
                    })}
                </div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <button type="button" disabled={pick === null} style={{ ...btn(true), opacity: pick === null ? 0.5 : 1 }} onClick={() => pick !== null && flyerActions.chooseEvent(pick)}>
                        Continue with selected event
                    </button>
                    <button type="button" style={btn(false)} onClick={manual}>
                        Add event manually
                    </button>
                </div>
                <div style={{ fontSize: 13, color: SLATE }}>You can submit the other events separately.</div>
            </div>
        )
    }

    // Done: the details are in the form below (marked "?" where they need a look),
    // so no separate summary card
    return <CollapseSelf />
}

/**
 * 10: a similar event is already on Convene — view it, carry on, or remove the flyer.
 *
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 */
export function FlyerDuplicate() {
    const s = useFlyer()
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    if (isCanvas) return <div style={{ ...card, fontFamily: SANS, color: SLATE, fontSize: 14 }}>Possible duplicate actions appear here.</div>
    const d = duplicateFor(s) ? s.outcome?.checks?.duplicates?.[s.eventIndex!]?.[0] : null
    if (!d) return <CollapseSelf />
    const when = new Date(d.start).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    return (
        <div style={{ ...card, padding: 20, display: "flex", flexDirection: "column", gap: 12, fontFamily: SANS, color: INK }}>
            <div style={{ border: `1px solid ${SUBTLE}`, borderRadius: 12, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ fontSize: 15, fontWeight: 700 }}>{d.title}</div>
                <div style={{ fontSize: 13, color: SLATE }}>{when}</div>
                <a href={`/events/${d.slug}`} target="_blank" rel="noopener noreferrer" style={{ fontSize: 14, fontWeight: 600, color: BLUE }}>
                    View existing event →
                </a>
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button type="button" style={btn(true)} onClick={flyerActions.dismissDuplicate}>
                    Continue anyway
                </button>
                <button type="button" style={btn(false)} onClick={flyerActions.remove}>
                    Remove flyer
                </button>
            </div>
        </div>
    )
}
