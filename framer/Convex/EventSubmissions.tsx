/**
 * Event submissions — the /submit-event form and the admin review page.
 *
 *  - SubmitEventForm: signed-in visitors submit an event (saved in Convex as
 *    "Pending review"), see the status of their own submissions, and ask to
 *    edit or cancel the ones that are published (also reviewed by an admin).
 *  - SubmissionReview: admins approve or decline submissions, edits and
 *    cancellations. Approving updates the Events CMS and republishes the site
 *    (convex/framerPublish.ts).
 *
 * Sign-in comes from ConveneAccount.tsx, so the header account button and these
 * components share one session.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react"
import { addPropertyControls, RenderTarget } from "framer"
import { convexCall, openSignIn, useConveneSession } from "./ConveneAccount.tsx"
import { chosenEvent, flyerActions, prepareImage, registerFormHandlers, useAiMotionStyles, useFlyer, type AIField, type FieldStatus } from "./FlyerAssistant.tsx"

// Must match TOWNS in convex/submissions.ts (the Events CMS "Town" options)
const TOWNS = [
    "Barnstable Village", "Bourne", "Brewster", "Centerville", "Chatham", "Cotuit", "Dennis", "Eastham", "Falmouth",
    "Harwich", "Hyannis", "Marstons Mills", "Mashpee", "Orleans", "Osterville", "Provincetown", "Sandwich", "Truro",
    "Wellfleet", "West Barnstable", "Yarmouth",
]
const MAX_IMAGE_MB = 5

const INK = "var(--token-766c7b20-3a7a-431a-bb58-dce3789d11e9, #12334B)" // Brand/Deep Ocean
const SLATE = "var(--token-331fe234-a4d3-43b9-b5b5-4d091d2f2a82, #4F6676)" // Text/Secondary
const BLUE = "var(--token-f3f67ece-e2d9-4ae0-aa5e-632989d72bbc, #007FA8)" // Brand/Coastal Blue
const CORAL = "var(--token-6971725f-0d41-4d3f-b4a4-80850efb950b, #F06A5A)" // Brand/Coral
const BORDER = "var(--token-d374ee71-46a4-4f76-8a28-4dd1b609e0e9, rgba(18, 51, 75, 0.16))" // Border/Strong
const SUBTLE = "var(--token-9eaa5718-d990-40f2-9028-d071cc915fbc, rgba(18, 51, 75, 0.1))" // Border/Subtle
const FOAM = "var(--token-f2b63bc9-cffd-4037-bf7f-4aac97e4920f, #EAF7F7)" // Surface/Sea Foam
const SAND = "var(--token-6aaf44c4-3672-4637-bee8-868e7c1c3d18, #F8F5EF)" // Surface/Soft Sand
const SANS = '"Plus Jakarta Sans", sans-serif'

type Status = "pending" | "publishing" | "published" | "declined" | "failed" | "cancelled"
type RequestStatus = "pending" | "publishing" | "applied" | "declined" | "failed"
type ChangeRequest = { kind: "edit" | "cancel"; status: RequestStatus; reviewNote: string | null; requestedAt: number }
type Submission = {
    id: string
    title: string
    startAt: number
    endAt: number | null
    allDay: boolean
    venue: string | null
    address: string
    town: string
    description: string
    organizerName: string
    website: string | null
    imageUrl: string | null
    status: Status
    submittedAt: number
    submitterName: string
    submitterEmail: string
    reviewedAt: number | null
    reviewNote: string | null
    publishedSlug: string | null
    request?: ChangeRequest | null // latest edit/cancel request (own submissions only)
    extraDates?: { startAt: number; endAt?: number }[]
    costType?: "free" | "donation" | "paid" | null
    costAmount?: number | null
    method?: "manual" | "ai"
    flyerUrl?: string | null // admins only: the private original flyer
    aiReview?: {
        model: string | null
        runId: string | null
        message: string
        issues: string[]
        eventsOnFlyer: number
        duplicates: { title: string; slug: string; start: string }[]
        imageFromFlyer: boolean
        recurrence?: string
        statusNote?: string
        details?: { label: string; value: string; source_text: string }[]
        fields: { field: string; status: string; note: string; source: string; aiValue: string; changedBySubmitter: boolean }[]
    } | null
}

const FORM_LABEL: Record<string, string> = {
    title: "Event name",
    description: "Description",
    organizerName: "Organizer",
    website: "Website",
    startDate: "Start date",
    startTime: "Start time",
    endDate: "End date",
    endTime: "End time",
    allDay: "All-day",
    venue: "Venue",
    address: "Street address",
    town: "Town",
    costType: "Cost",
}

/** Admin page: what the AI did for an AI-assisted submission. */
function AIReviewNotes({ s }: { s: Submission }) {
    const r = s.aiReview
    if (s.method !== "ai" || !r) return null
    const unsure = r.fields.filter((f) => ["unclear", "conflicting", "inferred"].includes(f.status) && f.field !== "description")
    const missing = r.fields.filter((f) => f.status === "missing")
    const changed = r.fields.filter((f) => f.changedBySubmitter)
    const name = (k: string) => FORM_LABEL[k] ?? k
    const word: Record<string, string> = { unclear: "unclear on the flyer", conflicting: "the flyer shows more than one", inferred: "suggested, not written on the flyer" }
    return (
        <div style={{ background: SAND, borderRadius: 12, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 6, fontSize: 14, lineHeight: 1.5 }}>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ display: "inline-flex", alignItems: "center", height: 24, padding: "0 9px", borderRadius: 999, background: "rgba(0, 127, 168, 0.12)", color: BLUE, fontSize: 12, fontWeight: 700 }}>✦ Added with AI</span>
                {s.flyerUrl && (
                    <a href={s.flyerUrl} target="_blank" rel="noopener noreferrer" style={{ color: BLUE, fontWeight: 600 }}>
                        View the original flyer (private)
                    </a>
                )}
                {r.imageFromFlyer && <span style={{ color: SLATE }}>Event image is the flyer</span>}
            </div>
            {unsure.length > 0 && (
                <div>
                    <b>The AI wasn't sure about:</b> {unsure.map((f) => `${name(f.field)} (${word[f.status]}${f.changedBySubmitter ? ", then changed by the submitter" : ""})`).join("; ")}
                </div>
            )}
            {missing.length > 0 && (
                <div>
                    <b>Not on the flyer, added by the submitter or left blank:</b> {missing.map((f) => name(f.field)).join(", ")}
                </div>
            )}
            {changed.length > 0 && (
                <div>
                    <b>Changed by the submitter after autofill:</b> {changed.map((f) => name(f.field)).join(", ")}
                </div>
            )}
            {r.duplicates?.length > 0 && (
                <div>
                    <b>Possible duplicate:</b>{" "}
                    {r.duplicates.map((d) => (
                        <a key={d.slug} href={`/events/${d.slug}`} target="_blank" rel="noopener noreferrer" style={{ color: BLUE, marginRight: 8 }}>
                            {d.title}
                        </a>
                    ))}
                </div>
            )}
            {r.eventsOnFlyer > 1 && <div>The flyer listed {r.eventsOnFlyer} events; the submitter chose this one.</div>}
            {r.statusNote && (
                <div>
                    <b>Status on the flyer:</b> {r.statusNote}
                </div>
            )}
            {r.recurrence && (
                <div>
                    <b>Repeats:</b> {r.recurrence}
                </div>
            )}
            {r.details && r.details.length > 0 && (
                <div>
                    <b>Also on the flyer:</b> {r.details.map((d) => `${d.label}: ${d.value}`).join("; ")}
                </div>
            )}
            {r.issues?.length > 0 && (
                <details>
                    <summary style={{ cursor: "pointer", fontWeight: 600 }}>Notes from the flyer reader ({r.issues.length})</summary>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 20 }}>
                        {r.issues.map((i) => (
                            <li key={i}>{i}</li>
                        ))}
                    </ul>
                </details>
            )}
            <div style={{ fontSize: 12, color: SLATE }}>Run {r.runId ?? "—"} · {r.model ?? "—"}</div>
        </div>
    )
}

// ---------- Shared bits ----------

/** Convex error messages arrive wrapped ("Uncaught Error: …\n at handler"); keep the readable part. */
function readableError(error: unknown, fallback: string): string {
    const message = error instanceof Error ? error.message : String(error)
    const match = message.match(/Uncaught Error: ([^\n]+)/)
    return match ? match[1] : fallback
}

/** CMS dates are wall-clock times stored as UTC, so format them in UTC. */
function formatWhen(s: Pick<Submission, "startAt" | "endAt" | "allDay">): string {
    const day = (ms: number) =>
        new Date(ms).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" })
    const time = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" })
    const sameDay = s.endAt !== null && day(s.endAt) === day(s.startAt)
    if (s.allDay) return s.endAt && !sameDay ? `${day(s.startAt)} – ${day(s.endAt)} · All day` : `${day(s.startAt)} · All day`
    if (s.endAt === null) return `${day(s.startAt)} · ${time(s.startAt)}`
    return sameDay ? `${day(s.startAt)} · ${time(s.startAt)} – ${time(s.endAt)}` : `${day(s.startAt)} ${time(s.startAt)} – ${day(s.endAt)} ${time(s.endAt)}`
}

function formatSubmitted(ms: number): string {
    return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
}

const STATUS_LABEL: Record<Status, { label: string; color: string; background: string }> = {
    pending: { label: "Pending review", color: "var(--token-63b02c75-7853-492b-8c75-05ce79f994c3, #7A5300)", background: "rgba(255, 198, 92, 0.28)" },
    publishing: { label: "Approved · publishing", color: BLUE, background: FOAM },
    published: { label: "Published", color: "#0B6B68", background: "rgba(53, 185, 181, 0.18)" },
    declined: { label: "Declined", color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)", background: "rgba(240, 106, 90, 0.14)" },
    failed: { label: "Approved · needs attention", color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)", background: "rgba(240, 106, 90, 0.14)" },
    cancelled: { label: "Cancelled", color: SLATE, background: SAND },
}

function StatusPill({ status, forSubmitter = false }: { status: Status; forSubmitter?: boolean }) {
    // Submitters don't need to know about publishing hiccups
    const shown = forSubmitter && status === "failed" ? "publishing" : status
    const s = STATUS_LABEL[shown]
    return (
        <span style={{ display: "inline-flex", alignItems: "center", height: 26, padding: "0 10px", borderRadius: 999, background: s.background, color: s.color, fontSize: 12, fontWeight: 700, letterSpacing: "0.02em", whiteSpace: "nowrap" }}>
            {s.label}
        </span>
    )
}

const label: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, fontSize: 14, fontWeight: 600, color: INK, minWidth: 0 }
const hint: CSSProperties = { fontSize: 13, fontWeight: 400, color: SLATE }
const field: CSSProperties = {
    width: "100%",
    boxSizing: "border-box",
    height: 44,
    padding: "0 14px",
    border: `1px solid ${BORDER}`,
    borderRadius: 12,
    background: "#FFFFFF",
    fontFamily: SANS,
    fontSize: 15,
    color: INK,
    outline: "none",
}
const primaryButton: CSSProperties = {
    height: 44,
    padding: "0 22px",
    border: "none",
    borderRadius: 999,
    background: BLUE,
    color: "#FFFFFF",
    fontFamily: SANS,
    fontSize: 15,
    fontWeight: 600,
    cursor: "pointer",
}
const secondaryButton: CSSProperties = {
    ...primaryButton,
    background: "#FFFFFF",
    color: INK,
    border: `1px solid ${BORDER}`,
}
const card: CSSProperties = { background: "#FFFFFF", border: `1px solid ${SUBTLE}`, borderRadius: 16, padding: 24 }

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
    return (
        <fieldset style={{ border: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 16 }}>
            <legend style={{ padding: 0, marginBottom: 4, fontSize: 18, fontWeight: 800, color: INK, letterSpacing: "-0.01em" }}>{title}</legend>
            {description && <p style={{ margin: "-8px 0 0", ...hint }}>{description}</p>}
            {children}
        </fieldset>
    )
}

function Row({ children }: { children: ReactNode }) {
    return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16 }}>{children}</div>
}

function SignInPrompt({ title, body }: { title: string; body: string }) {
    return (
        <div style={{ ...card, background: FOAM, border: "none", display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
            <div style={{ fontSize: 22, fontWeight: 700, color: INK }}>{title}</div>
            <div style={{ fontSize: 15, color: SLATE, lineHeight: 1.5 }}>{body}</div>
            <button type="button" onClick={openSignIn} style={{ ...primaryButton, marginTop: 6, height: 40, fontSize: 14 }}>
                Sign in
            </button>
        </div>
    )
}

function useSubmissions<T extends { status: string } = Submission>(path: string, enabled: boolean) {
    const [items, setItems] = useState<T[] | null>(null)
    const [error, setError] = useState("")
    const load = useCallback(async () => {
        if (!enabled) return
        try {
            setItems(await convexCall("query", path))
            setError("")
        } catch (e) {
            setError(readableError(e, "Couldn't load submissions."))
        }
    }, [path, enabled])
    useEffect(() => {
        load()
    }, [load])
    // Keep statuses fresh while something is being published
    useEffect(() => {
        if (!items?.some((s) => s.status === "publishing")) return
        const timer = window.setInterval(load, 5000)
        return () => window.clearInterval(timer)
    }, [items, load])
    return { items, error, reload: load }
}

/** "$10" or "$12.50". */
function money(n: number): string {
    return Number.isInteger(n) ? "$" + n : "$" + n.toFixed(2)
}
/** "Free", "Donation-based", "Suggested donation $5", "$10". */
function costText(type?: string | null, amount?: number | null): string {
    if (type === "free") return "Free"
    if (type === "donation") return amount ? "Suggested donation " + money(amount) : "Donation-based"
    if (type === "paid" && amount) return money(amount)
    return ""
}

// ---------- /submit-event ----------

const emptyForm = {
    title: "",
    description: "",
    organizerName: "",
    website: "",
    startDate: "",
    startTime: "",
    endDate: "",
    endTime: "",
    allDay: false,
    venue: "",
    address: "",
    town: "",
    permission: false,
    // Multi-day events: the dates after the first
    extraDates: [] as { date: string; start: string; end: string }[],
    // Cost (optional)
    costType: "" as "" | "free" | "donation" | "paid",
    costAmount: "",
}

/** A submission's details as form values (dates are UTC wall-clock, like the CMS). */
function toForm(s: Submission): typeof emptyForm {
    const date = (ms: number) => new Date(ms).toISOString().slice(0, 10)
    const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16)
    const endDate = s.endAt !== null && date(s.endAt) !== date(s.startAt) ? date(s.endAt) : ""
    return {
        title: s.title,
        description: s.description,
        organizerName: s.organizerName,
        website: s.website ?? "",
        startDate: date(s.startAt),
        startTime: s.allDay ? "" : clock(s.startAt),
        endDate,
        endTime: s.endAt !== null && !s.allDay ? clock(s.endAt) : "",
        allDay: s.allDay,
        venue: s.venue ?? "",
        address: s.address,
        town: s.town,
        permission: false,
        costType: s.costType ?? "",
        costAmount: s.costAmount != null ? String(s.costAmount) : "",
        extraDates: (s.extraDates ?? []).map((d) => ({ date: date(d.startAt), start: s.allDay ? "" : clock(d.startAt), end: d.endAt !== undefined && !s.allDay ? clock(d.endAt) : "" })),
    }
}

/** "2026-11-20" + "18:30" → UTC milliseconds for that wall-clock time (how the CMS stores dates). */
function wallClock(date: string, time: string): number {
    const [y, m, d] = date.split("-").map(Number)
    const [h, min] = (time || "00:00").split(":").map(Number)
    return Date.UTC(y, m - 1, d, h, min)
}


// ---------- "Add with AI": review helpers for the form ----------

type FormKey = keyof typeof emptyForm
type Prov = {
    status: FieldStatus
    source: string
    note: string
    aiValue: string
    yearOptions?: string[] // when the flyer shows a date without a year
    suggestions?: string[] // possible organizer matches (never selected automatically)
    matched?: boolean // organizer matches an existing Convene organizer exactly
}

const AI_TO_FORM: Record<string, FormKey> = {
    title: "title",
    description: "description",
    organizer_name: "organizerName",
    website: "website",
    start_date: "startDate",
    start_time: "startTime",
    end_time: "endTime",
    all_day: "allDay",
    venue: "venue",
    street_address: "address",
    town: "town",
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s)
const isTime = (s: string) => /^\d{2}:\d{2}$/.test(s)

function weekdayOf(date: string) {
    const [y, m, d] = date.split("-").map(Number)
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
}

/** Turn one AI field into a form value plus what to show about where it came from. */
function toFormValue(f: AIField, startDate: string): { value: string | boolean | null; prov: Prov } {
    const prov: Prov = { status: f.status, source: f.source_text || "", note: f.note || "", aiValue: f.value || "" }
    const v = (f.value || "").trim()
    switch (f.name) {
        case "start_date":
        case "end_date": {
            // Same day as the start (with or without a year): a one-day event, leave the end blank
            if (f.name === "end_date" && v && v === startDate) return { value: "", prov: { ...prov, status: prov.status === "conflicting" ? "conflicting" : "inferred", note: "Same day as the start, so it's left blank (one-day event)." } }
            const m = v.match(/^\?{4}-(\d{2})-(\d{2})$/)
            if (m) {
                const y = new Date().getFullYear()
                prov.yearOptions = [y, y + 1].map((year) => `${year}-${m[1]}-${m[2]}`)
                if (prov.status !== "conflicting") prov.status = "unclear"
                return { value: "", prov }
            }
            if (v && !isDate(v)) return { value: "", prov: { ...prov, status: "unclear", note: `We couldn't use “${v}” as a date. ${prov.note}`.trim() } }
            if (f.name === "end_date" && v && v === startDate) return { value: "", prov: { ...prov, note: prov.note || "Same day as the start, so it's left blank (one-day event)." } }
            return { value: v, prov }
        }
        case "start_time":
        case "end_time":
            if (v && !isTime(v)) return { value: "", prov: { ...prov, status: "unclear", note: `We couldn't use “${v}” as a time. ${prov.note}`.trim() } }
            return { value: v, prov }
        case "all_day":
            return { value: v === "yes" ? true : v === "no" ? false : null, prov }
        case "town":
            if (v && !TOWNS.includes(v)) return { value: "", prov: { ...prov, status: "unclear", note: `“${v}” isn't one of Convene's towns. ${prov.note}`.trim() } }
            return { value: v, prov }
        case "website":
            if (v && !/^https?:\/\/\S+\.\S+/.test(v)) return { value: "", prov: { ...prov, status: "unclear", note: `“${v}” doesn't look like a web address. ${prov.note}`.trim() } }
            return { value: v, prov }
        default:
            return { value: v, prov }
    }
}

function AITag({
    prov,
    edited,
    onPick,
}: {
    prov?: Prov
    edited?: boolean
    reading?: boolean
    onClear?: () => void
    onRestore?: () => void
    onPick?: (value: string) => void
    onShowFlyer?: () => void
}) {
    if (!prov || edited) return null
    const pickBtn: CSSProperties = { ...secondaryButton, height: 30, padding: "0 12px", fontSize: 13 }
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, fontWeight: 400 }}>
            {prov.aiValue && !prov.yearOptions && (
                <span style={{ display: "inline-flex", alignSelf: "flex-start", alignItems: "center", gap: 6, height: 24, padding: "0 9px", borderRadius: 999, background: "rgba(53, 185, 181, 0.14)", color: "var(--token-8c0a8983-f4f8-4e47-9cd4-b3093afd40e5, #1F6B57)", fontSize: 12, fontWeight: 700 }}>
                    <span aria-hidden="true">✓</span>
                    From your flyer
                </span>
            )}
            {prov.yearOptions && onPick && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }} role="group" aria-label="Choose the year">
                    {prov.yearOptions.map((d) => (
                        <button key={d} type="button" style={pickBtn} onClick={() => onPick(d)}>
                            {weekdayOf(d)}
                        </button>
                    ))}
                </div>
            )}
            {prov.suggestions && onPick && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }} role="group" aria-label="Organizers already on Convene">
                    {prov.suggestions.map((name) => (
                        <button key={name} type="button" style={pickBtn} onClick={() => onPick(name)}>
                            {name}
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
}


/** The uploaded flyer next to the form (desktop) or as an expandable bar (phone). */
function FlyerPanel({ url, isPdf, compact, zoom, setZoom, scanning }: { url: string; isPdf: boolean; compact: boolean; zoom: boolean; setZoom: (z: boolean) => void; scanning: boolean }) {
    const [open, setOpen] = useState(false)
    useAiMotionStyles()
    // "#toolbar=0" hides the viewer's download/print bar (Chrome, Edge, Firefox)
    const pdfUrl = `${url}#toolbar=0&navpanes=0&scrollbar=0&view=FitH`
    const image = isPdf ? (
        <object data={pdfUrl} type="application/pdf" style={{ width: "100%", height: compact ? 360 : 520, borderRadius: 12, border: `1px solid ${SUBTLE}` }}>
            <a href={url} target="_blank" rel="noopener noreferrer" style={{ color: BLUE }}>
                Open the PDF flyer
            </a>
        </object>
    ) : (
        <div style={{ position: "relative", width: "100%" }}>
            <button type="button" onClick={() => setZoom(true)} aria-label="Enlarge flyer" style={{ padding: 0, border: "none", background: "none", cursor: "zoom-in", width: "100%", borderRadius: 12, display: "block" }}>
                <img src={url} alt="Your uploaded flyer" style={{ width: "100%", maxHeight: compact ? 420 : "70vh", objectFit: "contain", borderRadius: 12, border: `1px solid ${SUBTLE}`, background: SAND, display: "block" }} />
            </button>
            <button
                type="button"
                onClick={() => setZoom(true)}
                aria-label="Enlarge flyer"
                title="Enlarge"
                style={{ position: "absolute", top: 8, right: 8, width: 34, height: 34, borderRadius: 999, border: `1px solid ${SUBTLE}`, background: "rgba(255, 255, 255, 0.92)", color: INK, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", boxShadow: "0 2px 8px rgba(18, 51, 75, 0.12)", padding: 0 }}
            >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            </button>
        </div>
    )
    return (
        <>
            {compact ? (
                <div style={{ position: "sticky", top: 8, zIndex: 5, background: "#FFFFFF", border: `1px solid ${SUBTLE}`, borderRadius: 12, padding: 10, boxShadow: "0 4px 16px rgba(18, 51, 75, 0.08)" }}>
                    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} style={{ ...secondaryButton, width: "100%", height: 38, fontSize: 14, border: "none", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span>{open ? "Hide flyer" : "View flyer"}</span>
                        <span aria-hidden="true">{open ? "▴" : "▾"}</span>
                    </button>
                    {open && <div style={{ marginTop: 8 }}>{image}</div>}
                </div>
            ) : (
                <div style={{ position: "sticky", top: 16, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: SLATE }}>Your flyer</div>
                    {image}
                </div>
            )}
            {zoom && !isPdf && (
                <div
                    role="dialog"
                    aria-label="Flyer, enlarged"
                    onClick={() => setZoom(false)}
                    onKeyDown={(e) => e.key === "Escape" && setZoom(false)}
                    style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(18, 51, 75, 0.82)", overflow: "auto", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 24 }}
                >
                    <button type="button" autoFocus onClick={() => setZoom(false)} style={{ ...secondaryButton, position: "fixed", top: 16, right: 16, zIndex: 1001 }}>
                        Close
                    </button>
                    <img src={url} alt="Your uploaded flyer, enlarged" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "none", width: "min(1400px, 200%)", borderRadius: 8, cursor: "default" }} />
                </div>
            )}
        </>
    )
}

/** The note at the top of the form after autofill. */
function ReviewBanner({
    keptEdits,
    demo,
    onUndo,
    onReplaceKept,
}: {
    prov?: unknown
    edited?: unknown
    issues?: string[]
    recurrence?: string
    statusNote?: string
    details?: { label: string; value: string; source_text: string }[]
    keptEdits: FormKey[]
    duplicates?: unknown
    demo: boolean
    onUndo: () => void
    onReplaceKept: () => void
    onAddDetail?: (text: string) => void
}) {
    const link: CSSProperties = { background: "none", border: "none", padding: 0, color: BLUE, fontFamily: SANS, fontSize: 14, fontWeight: 600, cursor: "pointer" }
    return (
        <div style={{ background: FOAM, borderRadius: 12, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
                <div style={{ fontSize: 15, fontWeight: 600, flex: "1 1 260px" }}>We've filled in the details from your flyer. Please review before submitting.</div>
            </div>
            {demo && <div style={{ fontSize: 13, fontWeight: 700, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>Demo response — this form can't be submitted.</div>}
            {keptEdits.length > 0 && (
                <div style={{ fontSize: 14, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                    <span>We kept {keptEdits.length === 1 ? "1 field" : `${keptEdits.length} fields`} you changed.</span>
                    <button type="button" onClick={onReplaceKept} style={link}>
                        Use the new details for those too
                    </button>
                </div>
            )}
        </div>
    )
}


/**
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 *
 * The event submission form on /submit-event, plus the signed-in visitor's
 * own submissions and their review status.
 */
export function SubmitEventForm() {
    const { ready, user } = useConveneSession()
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    const [form, setForm] = useState(emptyForm)
    const [image, setImage] = useState<File | null>(null)
    const [preview, setPreview] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState("")
    const [done, setDone] = useState<"" | "submitted" | "edited" | "cancelled">("")
    const [editing, setEditing] = useState<Submission | null>(null)
    const [cancelling, setCancelling] = useState<string | null>(null)
    const [cancelReason, setCancelReason] = useState("")
    const [listError, setListError] = useState("")
    const mine = useSubmissions("submissions:listMine", !!user)

    // ----- Add with AI (FlyerAssistant.tsx fills this same form) -----
    const flyer = useFlyer()
    const [prov, setProvState] = useState<Partial<Record<FormKey, Prov>>>({})
    const [edited, setEditedState] = useState<Partial<Record<FormKey, boolean>>>({})
    const [keptEdits, setKeptEdits] = useState<FormKey[]>([])
    const [imageChoice, setImageChoice] = useState<"flyer" | "upload" | "none">("flyer")
    const [zoom, setZoom] = useState(false)
    const [wide, setWide] = useState(true)
    const layoutObserver = useRef<ResizeObserver | null>(null)
    // Callback ref: the form appears only after sign-in loads, so start measuring then
    const layoutRef = useCallback((el: HTMLDivElement | null) => {
        layoutObserver.current?.disconnect()
        layoutObserver.current = null
        if (!el || typeof ResizeObserver === "undefined") return
        setWide(el.clientWidth >= 880)
        layoutObserver.current = new ResizeObserver(() => setWide(el.clientWidth >= 880))
        layoutObserver.current.observe(el)
    }, [])
    const formNow = useRef(form)
    const provNow = useRef(prov)
    const editedNow = useRef(edited)
    const snapshot = useRef<typeof emptyForm | null>(null)
    formNow.current = form
    const setProv = (p: Partial<Record<FormKey, Prov>>) => {
        provNow.current = p
        setProvState(p)
    }
    const setEdited = (e: Partial<Record<FormKey, boolean>>) => {
        editedNow.current = e
        setEditedState(e)
    }

    const busyAI = flyer.phase === "uploading" || flyer.phase === "reading" || flyer.phase === "identifying" || flyer.phase === "preparing"
    const showFlyer = flyer.mode === "ai" && !!flyer.file && flyer.phase !== "selected" && flyer.phase !== "idle"
    const flyerIsImage = !!flyer.file && flyer.file.type.startsWith("image/")
    const aiEvent = chosenEvent(flyer)

    /** Put AI values into the form. Fields the person changed are kept unless `force`. */
    const applyFields = (fields: AIField[], final: boolean, force = false) => {
        if (!snapshot.current) snapshot.current = formNow.current
        const next: any = { ...formNow.current }
        const nextProv: Partial<Record<FormKey, Prov>> = final ? {} : { ...provNow.current }
        const kept: FormKey[] = []
        const startDate = fields.find((f) => f.name === "start_date")?.value ?? ""
        const organizer = final && flyer.eventIndex !== null ? flyer.outcome?.checks?.organizer?.[flyer.eventIndex] : undefined
        for (const f of fields) {
            const key = AI_TO_FORM[f.name]
            if (!key || (!final && nextProv[key])) continue
            let { value, prov: p } = toFormValue(f, startDate)
            if (key === "organizerName" && organizer && "kind" in organizer) {
                if (organizer.kind === "exact") {
                    value = organizer.name
                    p = { ...p, matched: true }
                } else if (organizer.kind === "possible") p = { ...p, suggestions: organizer.candidates }
            }
            nextProv[key] = p
            if (editedNow.current[key] && !force) {
                kept.push(key)
                continue
            }
            if (value !== null) next[key] = value
        }
        // Cost from the flyer's price details ("Free", "$5 suggested donation", "$10")
        if (final && flyer.eventIndex !== null) {
            const ev = flyer.outcome?.parsed?.events?.[flyer.eventIndex]
            const price = ev?.details?.find((d) => /price|cost|admission|ticket|free/i.test(d.label + " " + d.value))
            if (!price && !editedNow.current.costType) {
                next.costType = snapshot.current?.costType ?? ""
                next.costAmount = snapshot.current?.costAmount ?? ""
            }
            if (price) {
                const text = `${price.value} ${price.source_text}`.toLowerCase()
                const amount = text.match(/\$\s?(\d+(?:\.\d{1,2})?)/)?.[1] ?? ""
                const type = /donat/.test(text) ? "donation" : /\bfree\b/.test(text) && !amount ? "free" : amount ? "paid" : ""
                if (type) {
                    nextProv.costType = { status: "found", source: price.source_text, note: "", aiValue: type }
                    if (!editedNow.current.costType || force) {
                        next.costType = type
                        next.costAmount = type === "free" ? "" : amount
                    }
                }
            }
        }
        if (force) setEdited({})
        setProv(nextProv)
        setForm(next)
        if (final) setKeptEdits(force ? [] : kept)
    }
    const undoAutofill = () => {
        if (snapshot.current) setForm(snapshot.current)
        snapshot.current = null
        setProv({})
        setEdited({})
        setKeptEdits([])
    }
    // New reading started: tags are recalculated, the person's changes stay
    useEffect(() => {
        if (flyer.phase === "uploading") setProv({})
    }, [flyer.phase])
    // Progressive response: fill fields as the model writes them
    useEffect(() => {
        if (flyer.phase === "identifying" && flyer.partial.length) applyFields(flyer.partial, false)
    }, [flyer.partial])
    // Final response for the chosen event
    useEffect(() => {
        if (flyer.applyCount && aiEvent) applyFields(aiEvent.fields, true)
    }, [flyer.applyCount])
    // No usable event (several to choose from, none found, failed): take back the streamed values
    useEffect(() => {
        if ((flyer.phase === "done" && flyer.eventIndex === null) || flyer.phase === "failed") {
            if (snapshot.current && Object.keys(provNow.current).length) {
                const back: any = { ...formNow.current }
                for (const k of Object.keys(provNow.current) as FormKey[]) if (!editedNow.current[k]) back[k] = (snapshot.current as any)[k]
                setForm(back)
                setProv({})
            }
        }
    }, [flyer.phase, flyer.eventIndex])
    // Flyer removed: take back what the AI filled in, keep what the person typed or changed
    useEffect(() => {
        if (!flyer.file) {
            const base = snapshot.current
            const filled = Object.keys(provNow.current) as FormKey[]
            const typed = { ...editedNow.current } // read before the edit record is cleared below
            if (base && filled.length) {
                setForm((f) => {
                    const back: any = { ...f }
                    for (const k of filled) if (!typed[k]) back[k] = (base as any)[k]
                    return back
                })
            }
            setEdited({})
            setProv({})
            setKeptEdits([])
            snapshot.current = null
        }
    }, [flyer.file])

    // Let the response cards above the form act on it (focus a field, clear/restore the date, undo)
    const formEl = useRef<HTMLFormElement | null>(null)
    const restoreField = (key: FormKey) => {
        const p = provNow.current[key]
        if (!p) return
        const name = Object.keys(AI_TO_FORM).find((n) => AI_TO_FORM[n] === key)!
        const { value } = toFormValue({ name, value: p.aiValue, status: p.status, source_text: p.source, note: p.note }, formNow.current.startDate)
        if (value !== null) setForm((f) => ({ ...f, [key]: value }))
        // An explicit choice counts as reviewed
        setEdited({ ...editedNow.current, [key]: true })
    }
    useEffect(() =>
        registerFormHandlers({
            focus: (key) => {
                const el = formEl.current
                if (!el) return
                const selector: Record<string, string> = { title: 'input[placeholder^="e.g. Holiday Stroll"]', startDate: 'input[type="date"]' }
                const target = (key && el.querySelector<HTMLElement>(selector[key] ?? "")) || el
                target.scrollIntoView({ behavior: "smooth", block: key ? "center" : "start" })
                if (target !== el) window.setTimeout(() => target.focus({ preventScroll: true }), 350)
            },
            undo: () => undoAutofill(),
            clear: (key) => {
                setForm((f) => ({ ...f, [key]: "" }))
                setEdited({ ...editedNow.current, [key]: true })
            },
            restoreField: (key) => restoreField(key as FormKey),
        }),
    )

    // After an autofill: mark required fields that are still empty, and fields the AI wasn't sure about
    const autofilled = Object.keys(prov).length > 0 && !busyAI
    const REQUIRED: FormKey[] = ["title", "description", "organizerName", "startDate", "address", "town"]
    const attn = (key: FormKey) => {
        if (!autofilled) return false
        // Required and empty: always marked, even after it was touched
        if (!form[key] && (REQUIRED.includes(key) || (key === "startTime" && !form.allDay))) return true
        if (edited[key]) return false
        const p = prov[key]
        return !!p && (p.status === "unclear" || p.status === "conflicting" || !!p.yearOptions) && !!p.aiValue
    }
    const fieldFor = (key: FormKey, base: CSSProperties = field): CSSProperties =>
        attn(key) ? { ...base, borderColor: "#E0A82E", boxShadow: "0 0 0 3px rgba(255, 198, 92, 0.35)" } : base
    const Q = ({ show, hint }: { show: boolean; hint: string }) =>
        show ? (
            <span role="img" aria-label={hint} title={hint} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, borderRadius: 999, background: "#FFC65C", color: INK, fontSize: 12, fontWeight: 800, marginLeft: 6, verticalAlign: "middle" }}>
                ?
            </span>
        ) : null
    const qHint = (key: FormKey) => (form[key] ? "Please check this" : "Please add this")
    // Tell the status banner how many fields still need a look (0 → green "all filled in")
    const attentionCount = autofilled ? (Object.keys(emptyForm) as FormKey[]).filter((k) => attn(k)).length : null
    useEffect(() => {
        flyerActions.setAttention(attentionCount)
    }, [attentionCount])

    const tag = (key: FormKey) => (
        <AITag
            prov={key === "allDay" || (!form[key] && !prov[key]?.yearOptions && !prov[key]?.suggestions) ? undefined : prov[key]}
            edited={!!edited[key]}
            reading={busyAI && flyer.mode === "ai" && !prov[key] && !edited[key]}
            onClear={() => {
                setForm((f) => ({ ...f, [key]: typeof f[key] === "boolean" ? false : "" }))
                setEdited({ ...editedNow.current, [key]: true })
            }}
            onRestore={() => {
                const p = prov[key]
                if (!p) return
                const { value } = toFormValue({ name: Object.keys(AI_TO_FORM).find((n) => AI_TO_FORM[n] === key)!, value: p.aiValue, status: p.status, source_text: p.source, note: p.note }, form.startDate)
                if (value !== null) setForm((f) => ({ ...f, [key]: value }))
                const e = { ...editedNow.current }
                delete e[key]
                setEdited(e)
            }}
            onPick={(value) => {
                setForm((f) => ({ ...f, [key]: value }))
                setEdited({ ...editedNow.current, [key]: true })
            }}
            onShowFlyer={() => (flyerIsImage ? setZoom(true) : undefined)}
        />
    )

    const startEditing = (s: Submission) => {
        setEditing(s)
        setForm(toForm(s))
        setImage(null)
        setError("")
        setDone("")
        window.scrollTo({ top: 0, behavior: "smooth" })
    }
    const stopEditing = () => {
        setEditing(null)
        setForm(emptyForm)
        setImage(null)
        setError("")
    }
    const requestCancel = async (id: string) => {
        setListError("")
        try {
            await convexCall("mutation", "submissions:requestCancel", { id, ...(cancelReason.trim() ? { reason: cancelReason } : {}) })
            setCancelling(null)
            setCancelReason("")
            setDone("cancelled")
            mine.reload()
            window.scrollTo({ top: 0, behavior: "smooth" })
        } catch (e) {
            setListError(readableError(e, "Couldn't send the cancellation. Please try again."))
        }
    }

    // "Edit event" on an event page links here with ?edit=<submission id>
    useEffect(() => {
        if (!mine.items) return
        const params = new URLSearchParams(window.location.search)
        const id = params.get("edit")
        if (!id) return
        const s = mine.items.find((x) => x.id === id && x.status === "published")
        const open = s?.request && ["pending", "publishing", "failed"].includes(s.request.status)
        if (s && !open) startEditing(s)
        params.delete("edit")
        const qs = params.toString()
        window.history.replaceState(window.history.state, "", window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash)
    }, [mine.items])

    useEffect(() => {
        if (!image) return setPreview(null)
        const url = URL.createObjectURL(image)
        setPreview(url)
        return () => URL.revokeObjectURL(url)
    }, [image])

    const set = (key: keyof typeof emptyForm) => (e: { target: { value: string; checked?: boolean; type?: string } }) => {
        setForm((f) => ({ ...f, [key]: e.target.type === "checkbox" ? !!e.target.checked : e.target.value }))
        if (provNow.current[key as FormKey] && !editedNow.current[key as FormKey]) setEdited({ ...editedNow.current, [key]: true })
    }

    const setExtra = (i: number, patch: Partial<{ date: string; start: string; end: string }>) =>
        setForm((f) => ({ ...f, extraDates: f.extraDates.map((d, j) => (j === i ? { ...d, ...patch } : d)) }))
    const removeExtra = (i: number) => setForm((f) => ({ ...f, extraDates: f.extraDates.filter((_, j) => j !== i) }))
    const addExtra = () =>
        setForm((f) => {
            const prev = f.extraDates[f.extraDates.length - 1] ?? { date: f.startDate, start: f.startTime, end: f.endTime }
            const next = prev.date ? new Date(Date.parse(prev.date) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10) : ""
            return { ...f, extraDates: [...f.extraDates, { date: next, start: prev.start, end: prev.end }] }
        })

    const pickImage = (file: File | undefined) => {
        setError("")
        if (!file) return setImage(null)
        if (!file.type.startsWith("image/")) return setError("The image must be a JPG, PNG or WebP file.")
        if (file.size > MAX_IMAGE_MB * 1024 * 1024) return setError(`The image must be ${MAX_IMAGE_MB} MB or smaller.`)
        setImage(file)
    }

    const submit = async (e: FormEvent) => {
        e.preventDefault()
        setError("")
        if (flyer.demo) return setError("This is a demo response, so it can't be submitted. Exit demo mode to submit a real event.")
        if (!form.permission) return setError("Please confirm you have permission to share this event.")
        if (!form.allDay && !form.startTime) return setError("Add a start time, or mark the event as all day.")
        const startAt = wallClock(form.startDate, form.allDay ? "" : form.startTime)
        const DAY = 24 * 60 * 60 * 1000
        // End time is on the same day; one earlier than the start means it ends after midnight
        const endOf = (date: string, start: number, end: string) => {
            if (form.allDay || !end) return undefined
            const t = wallClock(date, end)
            return t <= start ? t + DAY : t
        }
        const endAt = endOf(form.startDate, startAt, form.endTime)
        const extraDates = form.extraDates
            .filter((d) => d.date)
            .map((d) => {
                const startAt = wallClock(d.date, form.allDay ? "" : d.start || form.startTime)
                const endAt = endOf(d.date, startAt, d.end)
                return { startAt, ...(endAt !== undefined ? { endAt } : {}) }
            })
        if (extraDates.some((d) => d.startAt <= startAt)) return setError("Add the dates in order, each after the first date.")
        const costAmount = form.costAmount.trim() ? Number(form.costAmount) : undefined
        if (form.costType === "paid" && !costAmount) return setError("Enter the price, or choose Free or Donation-based.")
        if (extraDates.some((d) => d.endAt !== undefined && d.endAt < d.startAt)) return setError("Each added date must end after it starts.")
        setBusy(true)
        try {
            let imageId: string | undefined
            const flyerFile = flyerActions.localFile()
            const useFlyerImage = !editing && !image && showFlyer && flyerIsImage && imageChoice === "flyer" && !!flyerFile
            const upload = image ?? (useFlyerImage ? await prepareImage(flyerFile!) : null)
            if (upload) {
                const uploadUrl = await convexCall("mutation", "submissions:generateUploadUrl")
                const res = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": upload.type || "image/jpeg" }, body: upload })
                if (!res.ok) throw new Error("Uncaught Error: The image upload failed. Please try again.")
                imageId = (await res.json()).storageId
            }
            await convexCall("mutation", editing ? "submissions:requestEdit" : "submissions:submit", {
                ...(editing ? { id: editing.id } : { organizerName: form.organizerName }),
                title: form.title,
                description: form.description,
                ...(form.website.trim() ? { website: form.website.trim() } : {}),
                startAt,
                ...(endAt !== undefined ? { endAt } : {}),
                allDay: form.allDay,
                ...(form.venue.trim() ? { venue: form.venue } : {}),
                address: form.address,
                town: form.town,
                ...(imageId ? { imageId } : {}),
                ...(editing || extraDates.length ? { extraDates } : {}),
                ...(form.costType ? { costType: form.costType, ...(form.costType !== "free" && costAmount ? { costAmount } : {}) } : {}),
                ...(!editing && flyer.extractionId && Object.keys(prov).length
                    ? {
                          extractionId: flyer.extractionId,
                          aiReview: {
                              model: flyer.outcome?.model ?? null,
                              runId: flyer.outcome?.runId ?? null,
                              outcome: flyer.outcome?.parsed?.outcome ?? flyer.outcome?.kind ?? null,
                              message: flyer.outcome?.parsed?.user_message ?? "",
                              issues: flyer.outcome?.parsed?.issues ?? [],
                              eventIndex: flyer.eventIndex,
                              eventsOnFlyer: flyer.outcome?.parsed?.events?.length ?? 0,
                              duplicates: flyer.eventIndex !== null ? flyer.outcome?.checks?.duplicates?.[flyer.eventIndex] ?? [] : [],
                              imageFromFlyer: useFlyerImage,
                              recurrence: aiEvent?.recurrence ?? "",
                              statusNote: aiEvent?.event_status_note ?? "",
                              details: aiEvent?.details ?? [],
                              fields: (Object.entries(prov) as [FormKey, Prov][]).map(([k, p]) => ({
                                  field: k,
                                  status: p.status,
                                  note: p.note,
                                  source: p.source,
                                  aiValue: p.aiValue,
                                  changedBySubmitter: !!edited[k],
                              })),
                          },
                      }
                    : {}),
            })
            setDone(editing ? "edited" : "submitted")
            setEditing(null)
            setForm(emptyForm)
            setImage(null)
            if (!editing) {
                setProv({})
                setEdited({})
                snapshot.current = null
                flyerActions.remove()
            }
            mine.reload()
            window.scrollTo({ top: 0, behavior: "smooth" })
        } catch (err) {
            setError(readableError(err, editing ? "Couldn't send your changes. Please try again." : "Couldn't submit your event. Please try again."))
        } finally {
            setBusy(false)
        }
    }

    // The form keeps its usual width; it widens only to show the flyer beside it
    const wrapper: CSSProperties = { width: "100%", maxWidth: showFlyer ? 1120 : 760, display: "flex", flexDirection: "column", gap: 32, fontFamily: SANS, color: INK }

    if (!isCanvas && !ready) return <div style={{ ...wrapper, minHeight: 200 }} />
    if (!isCanvas && !user) {
        return (
            <div style={wrapper}>
                <SignInPrompt
                    title="Sign in to submit an event"
                    body="Use your free Convene account so we can follow up about your event and you can track its review."
                />
            </div>
        )
    }

    return (
        <div style={wrapper}>
            {done ? (
                <div role="status" style={{ ...card, background: FOAM, border: "none", display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
                    <div style={{ fontSize: 22, fontWeight: 700 }}>
                        {done === "submitted" ? "Thanks! Your event was submitted." : done === "edited" ? "Thanks! Your changes were sent for review." : "Your cancellation request was sent."}
                    </div>
                    <div style={{ fontSize: 15, color: SLATE, lineHeight: 1.5 }}>
                        {done === "submitted"
                            ? "It's now pending review. Once a Convene admin approves it, it will appear on the site. You can check its status below."
                            : done === "edited"
                              ? "The event stays as it is on the site until a Convene admin approves your changes. People who saved it will be notified once it's updated."
                              : "Once a Convene admin approves it, the event will be removed from the site and people who saved it will be notified."}
                    </div>
                    <button type="button" onClick={() => setDone("")} style={{ ...secondaryButton, marginTop: 6, height: 40, fontSize: 14 }}>
                        Submit another event
                    </button>
                </div>
            ) : (
                <div ref={layoutRef} style={showFlyer && wide ? { display: "grid", gridTemplateColumns: "minmax(240px, 320px) minmax(0, 1fr)", gap: 24, alignItems: "start" } : { display: "flex", flexDirection: "column", gap: 12 }}>
                {showFlyer && flyer.file && <FlyerPanel url={flyer.file.previewUrl} isPdf={!flyer.file.previewIsImage} compact={!wide} zoom={zoom} setZoom={setZoom} scanning={busyAI} />}
                <form ref={formEl} onSubmit={submit} style={{ ...card, display: "flex", flexDirection: "column", gap: 32, minWidth: 0 }}>
                    {Object.keys(prov).length > 0 && !busyAI && aiEvent && (
                        <ReviewBanner
                            prov={prov}
                            edited={edited}
                            issues={flyer.outcome?.parsed?.issues ?? []}
                            recurrence={aiEvent.recurrence}
                            statusNote={aiEvent.event_status_note}
                            details={aiEvent.details}
                            keptEdits={keptEdits}
                            duplicates={flyer.eventIndex !== null ? flyer.outcome?.checks?.duplicates?.[flyer.eventIndex] ?? [] : []}
                            demo={!!flyer.demo}
                            onUndo={undoAutofill}
                            onReplaceKept={() => applyFields(aiEvent.fields, true, true)}
                            onAddDetail={(text) => setForm((f) => ({ ...f, description: f.description.trim() ? `${f.description.trim()}\n\n${text}` : text }))}
                        />
                    )}
                    {editing && (
                        <div style={{ background: FOAM, borderRadius: 12, padding: "16px 18px", display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
                            <div style={{ flex: "1 1 280px" }}>
                                <div style={{ fontSize: 16, fontWeight: 700 }}>Editing “{editing.title}”</div>
                                <div style={{ fontSize: 14, color: SLATE, marginTop: 4, lineHeight: 1.5 }}>Your changes go to a Convene admin for review. The event stays as it is on the site until they're approved.</div>
                            </div>
                            <button type="button" onClick={stopEditing} style={{ ...secondaryButton, height: 38, fontSize: 14 }}>
                                Stop editing
                            </button>
                        </div>
                    )}
                    <Section title="About the event">
                        <label style={label}>
                            <span>Event name *<Q show={attn("title")} hint={qHint("title")} /></span>
                            <input style={fieldFor("title")} value={form.title} onChange={set("title")} required maxLength={120} placeholder="e.g. Holiday Stroll on Main Street" />
                            {tag("title")}
                        </label>
                        <label style={label}>
                            <span>Description *<Q show={attn("description")} hint={qHint("description")} /></span>
                            <span style={hint}>What should families know? Ages, what to bring, registration.</span>
                            <textarea
                                style={{ ...fieldFor("description"), height: 140, padding: "12px 14px", lineHeight: 1.5, resize: "vertical" }}
                                value={form.description}
                                onChange={set("description")}
                                required
                                maxLength={2000}
                            />
                            {tag("description")}
                        </label>
                        <Row>
                            <label style={label}>
                                <span>Organizer or host *<Q show={attn("organizerName")} hint={qHint("organizerName")} /></span>
                                <input style={{ ...fieldFor("organizerName"), ...(editing ? { background: SAND, color: SLATE } : {}) }} value={form.organizerName} onChange={set("organizerName")} required maxLength={120} readOnly={!!editing} placeholder="e.g. Falmouth Public Library" />
                                {editing && <span style={hint}>To change the organizer, contact Convene.</span>}
                            {tag("organizerName")}
                            </label>
                            <label style={label}>
                                <span>Event website or tickets<Q show={attn("website")} hint={qHint("website")} /></span>
                                <input style={fieldFor("website")} type="url" value={form.website} onChange={set("website")} maxLength={300} placeholder="https://" />
                            {tag("website")}
                            </label>
                        </Row>
                    </Section>

                    <Section title="When">
                        <label style={{ ...label, flexDirection: "row", alignItems: "center", gap: 10, fontWeight: 500 }}>
                            <input type="checkbox" checked={form.allDay} onChange={set("allDay")} style={{ width: 18, height: 18, accentColor: BLUE, margin: 0 }} />
                            All-day event
                        </label>
                        {tag("allDay")}
                        <div role="group" aria-label="Date and time" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <div style={{ fontSize: 14, fontWeight: 600 }}>{form.extraDates.length ? "First date *" : "Date *"}<Q show={attn("startDate") || attn("startTime") || attn("endTime")} hint={!form.startDate || (!form.allDay && !form.startTime) ? "Please add this" : "Please check this"} /></div>
                            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                <input aria-label="Date" type="date" style={{ ...fieldFor("startDate"), width: 170 }} value={form.startDate} onChange={set("startDate")} required />
                                {!form.allDay && (
                                    <>
                                        <input aria-label="Start time" type="time" style={{ ...fieldFor("startTime"), width: 150 }} value={form.startTime} onChange={set("startTime")} required />
                                        <span style={{ fontSize: 14, color: SLATE }}>to</span>
                                        <input aria-label="End time" type="time" style={{ ...fieldFor("endTime"), width: 150 }} value={form.endTime} onChange={set("endTime")} />
                                    </>
                                )}
                            </div>
                            {prov.startDate?.status === "conflicting" && !edited.startDate && prov.startDate.aiValue ? (
                                <div role="radiogroup" aria-label="Which date?" style={{ display: "flex", flexDirection: "column", border: `1px solid ${BORDER}`, borderRadius: 12, overflow: "hidden", fontWeight: 400 }}>
                                    <label style={{ display: "flex", gap: 12, alignItems: "center", padding: "10px 14px", cursor: "pointer", fontSize: 14 }}>
                                        <input
                                            type="radio"
                                            name="conflict-date"
                                            onChange={() => {
                                                setForm((f) => ({ ...f, startDate: prov.startDate!.aiValue }))
                                                setEdited({ ...editedNow.current, startDate: true })
                                            }}
                                            style={{ width: 18, height: 18, accentColor: BLUE, margin: 0 }}
                                        />
                                        <span>
                                            <b>{weekdayOf(prov.startDate.aiValue)}</b> <span style={{ color: SLATE }}>(main event date on the flyer)</span>
                                        </span>
                                    </label>
                                    <label style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "10px 14px", borderTop: `1px solid ${SUBTLE}`, cursor: "pointer", fontSize: 14 }}>
                                        <input
                                            type="radio"
                                            name="conflict-date"
                                            onChange={() => {
                                                setForm((f) => ({ ...f, startDate: "" }))
                                                setEdited({ ...editedNow.current, startDate: true })
                                                window.setTimeout(() => formEl.current?.querySelector<HTMLInputElement>('input[aria-label="Date"]')?.focus(), 50)
                                            }}
                                            style={{ width: 18, height: 18, accentColor: BLUE, margin: "2px 0 0", flexShrink: 0 }}
                                        />
                                        <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                                            <span>
                                                A different date from the flyer <span style={{ color: SLATE }}>(optional)</span>
                                            </span>
                                            {prov.startDate.note && <span style={{ fontSize: 13, color: SLATE }}>{prov.startDate.note}</span>}
                                        </span>
                                    </label>
                                </div>
                            ) : prov.startDate ? (
                                tag("startDate")
                            ) : (
                                tag("startTime")
                            )}
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            {form.extraDates.length > 0 && <div style={{ fontSize: 14, fontWeight: 600 }}>More dates</div>}
                            {form.extraDates.map((d, i) => (
                                <div key={i} role="group" aria-label={`Date ${i + 2}`} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                    <input aria-label={`Date ${i + 2}`} type="date" style={{ ...field, width: 170 }} value={d.date} min={form.startDate || undefined} onChange={(e) => setExtra(i, { date: e.target.value })} required />
                                    {!form.allDay && (
                                        <>
                                            <input aria-label={`Date ${i + 2} start time`} type="time" style={{ ...field, width: 150 }} value={d.start} onChange={(e) => setExtra(i, { start: e.target.value })} />
                                            <span style={{ fontSize: 14, color: SLATE }}>to</span>
                                            <input aria-label={`Date ${i + 2} end time`} type="time" style={{ ...field, width: 150 }} value={d.end} onChange={(e) => setExtra(i, { end: e.target.value })} />
                                        </>
                                    )}
                                    <button type="button" aria-label={`Remove date ${i + 2}`} onClick={() => removeExtra(i)} style={{ ...secondaryButton, height: 36, width: 36, padding: 0, fontSize: 14 }}>
                                        ✕
                                    </button>
                                </div>
                            ))}
                            <button type="button" onClick={addExtra} disabled={!form.startDate} style={{ ...secondaryButton, alignSelf: "flex-start", height: 38, fontSize: 14, opacity: form.startDate ? 1 : 0.5 }}>
                                + Add another date
                            </button>
                            <span style={hint}>On more than one day? Add each date. New dates start with the same times as the one before.</span>
                        </div>
                    </Section>

                    <Section title="Where">
                        <label style={label}>
                            <span>Venue name<Q show={attn("venue")} hint={qHint("venue")} /></span>
                            <input style={fieldFor("venue")} value={form.venue} onChange={set("venue")} maxLength={120} placeholder="e.g. Heritage Museums & Gardens" />
                            {tag("venue")}
                        </label>
                        <Row>
                            <label style={label}>
                                <span>Street address *<Q show={attn("address")} hint={qHint("address")} /></span>
                                <input style={fieldFor("address")} value={form.address} onChange={set("address")} required maxLength={200} placeholder="e.g. 67 Grove St" />
                            {tag("address")}
                            </label>
                            <label style={label}>
                                <span>Town *<Q show={attn("town")} hint={qHint("town")} /></span>
                                <select style={{ ...fieldFor("town"), appearance: "auto" }} value={form.town} onChange={set("town")} required>
                                    <option value="" disabled>
                                        Choose a town
                                    </option>
                                    {TOWNS.map((t) => (
                                        <option key={t} value={t}>
                                            {t}
                                        </option>
                                    ))}
                                </select>
                                {tag("town")}
                            </label>
                        </Row>
                    </Section>

                    <Section title="Cost" description="Optional. Let families know what to expect.">
                        <div role="radiogroup" aria-label="Cost" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                            {([
                                ["free", "Free"],
                                ["donation", "Donation-based"],
                                ["paid", "Paid"],
                            ] as const).map(([value, text]) => {
                                const on = form.costType === value
                                return (
                                    <button
                                        key={value}
                                        type="button"
                                        role="radio"
                                        aria-checked={on}
                                        onClick={() => {
                                            setForm((f) => ({ ...f, costType: on ? "" : value, costAmount: value === "free" || on ? "" : f.costAmount }))
                                            if (provNow.current.costType && !editedNow.current.costType) setEdited({ ...editedNow.current, costType: true })
                                        }}
                                        style={{ height: 40, padding: "0 18px", borderRadius: 999, border: `1px solid ${on ? BLUE : BORDER}`, background: on ? BLUE : "#FFFFFF", color: on ? "#FFFFFF" : INK, fontFamily: SANS, fontSize: 14, fontWeight: 600, cursor: "pointer" }}
                                    >
                                        {on ? "✓ " : ""}
                                        {text}
                                    </button>
                                )
                            })}
                        </div>
                        {(form.costType === "paid" || form.costType === "donation") && (
                            <label style={{ ...label, maxWidth: 260 }}>
                                {form.costType === "paid" ? "Price *" : "Suggested donation (optional)"}
                                <div style={{ position: "relative" }}>
                                    <span style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", color: SLATE, fontWeight: 500 }}>$</span>
                                    <input
                                        style={{ ...field, paddingLeft: 28 }}
                                        type="number"
                                        inputMode="decimal"
                                        min="0.01"
                                        max="10000"
                                        step="0.01"
                                        placeholder={form.costType === "paid" ? "10" : "5"}
                                        value={form.costAmount}
                                        onChange={set("costAmount")}
                                        required={form.costType === "paid"}
                                    />
                                </div>
                                <span style={hint}>{form.costType === "paid" ? "Per person. Mention any family or child prices in the description." : "Leave blank if any amount is welcome."}</span>
                            </label>
                        )}
                        {tag("costType")}
                    </Section>

                    <Section title="Image" description={`Optional. A poster or photo, JPG, PNG or WebP up to ${MAX_IMAGE_MB} MB. Landscape images look best.`}>
                        {showFlyer && flyerIsImage && !editing && (
                            <div role="radiogroup" aria-label="Event image" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                {([
                                    ["flyer", "Use my flyer as the event image"],
                                    ["upload", "Choose a different image"],
                                    ["none", "No image"],
                                ] as const).map(([value, text]) => (
                                    <label key={value} style={{ ...label, flexDirection: "row", alignItems: "center", gap: 10, fontWeight: 500 }}>
                                        <input type="radio" name="imageChoice" checked={imageChoice === value} onChange={() => { setImageChoice(value); if (value !== "upload") setImage(null) }} style={{ width: 18, height: 18, accentColor: BLUE, margin: 0 }} />
                                        {text}
                                    </label>
                                ))}
                                <span style={hint}>Your original upload stays private either way: only Convene admins can see it while reviewing your event.</span>
                            </div>
                        )}
                        {!(showFlyer && flyerIsImage && !editing && imageChoice !== "upload") && (
                        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                            <div style={{ width: 160, height: 100, borderRadius: 12, background: preview || editing?.imageUrl ? `center / cover no-repeat url(${preview || editing?.imageUrl})` : FOAM, border: `1px dashed ${BORDER}`, flexShrink: 0 }} />
                            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                                <label style={{ ...secondaryButton, display: "inline-flex", alignItems: "center", height: 40, fontSize: 14 }}>
                                    {image || editing?.imageUrl ? "Choose a different image" : "Choose image"}
                                    <input type="file" accept="image/jpeg,image/png,image/webp" style={{ display: "none" }} onChange={(e) => pickImage(e.target.files?.[0])} />
                                </label>
                                {image && (
                                    <button type="button" onClick={() => setImage(null)} style={{ ...secondaryButton, height: 40, fontSize: 14, border: "none", background: "none", color: SLATE }}>
                                        Remove
                                    </button>
                                )}
                            </div>
                        </div>
                        )}
                    </Section>

                    <div style={{ display: "flex", flexDirection: "column", gap: 16, borderTop: `1px solid ${SUBTLE}`, paddingTop: 24 }}>
                        <label style={{ ...label, flexDirection: "row", alignItems: "flex-start", gap: 10, fontWeight: 400, color: INK, lineHeight: 1.5 }}>
                            <input type="checkbox" checked={form.permission} onChange={set("permission")} style={{ width: 18, height: 18, accentColor: BLUE, margin: "2px 0 0", flexShrink: 0 }} />
                            I'm the organizer, or I have permission to share this event and its image.
                        </label>
                        {error && (
                            <div role="alert" style={{ fontSize: 14, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>
                                {error}
                            </div>
                        )}
                        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                            <button type="submit" disabled={busy || busyAI || !!flyer.demo} style={{ ...primaryButton, opacity: busy || busyAI || flyer.demo ? 0.6 : 1 }}>
                                {busy ? "Sending…" : editing ? "Send changes for review" : "Submit for review"}
                            </button>
                            <span style={hint}>
                                {editing
                                    ? "A Convene admin reviews every change before it goes live."
                                    : "A Convene admin reviews every event before it goes live. Once approved, it will be published on Convene."}
                            </span>
                        </div>
                    </div>
                </form>
                </div>
            )}

            {mine.items && mine.items.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: "-0.01em" }}>Your submissions</div>
                    {mine.items.map((s) => (
                        <div key={s.id} style={{ ...card, padding: 18, display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                            <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                                <div style={{ fontSize: 16, fontWeight: 700 }}>{s.title}</div>
                                <div style={{ fontSize: 14, color: SLATE, marginTop: 4 }}>
                                    {formatWhen(s)} · {s.town}
                                </div>
                                {s.status === "declined" && s.reviewNote && <div style={{ fontSize: 14, color: SLATE, marginTop: 6 }}>Reason: {s.reviewNote}</div>}
                                {s.request?.status === "declined" && s.status === "published" && (
                                    <div style={{ fontSize: 14, color: SLATE, marginTop: 6 }}>
                                        Your requested {s.request.kind === "edit" ? "changes were" : "cancellation was"} declined{s.request.reviewNote ? `: ${s.request.reviewNote}` : "."}
                                    </div>
                                )}
                                {cancelling === s.id && (
                                    <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
                                        <label style={label}>
                                            Why are you cancelling? (optional)
                                            <textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} maxLength={500} style={{ ...field, height: 72, padding: "10px 14px", resize: "vertical" }} />
                                        </label>
                                        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                                            <button type="button" onClick={() => requestCancel(s.id)} style={{ ...primaryButton, background: CORAL, height: 38, fontSize: 14 }}>
                                                Request cancellation
                                            </button>
                                            <button type="button" onClick={() => setCancelling(null)} style={{ ...secondaryButton, height: 38, fontSize: 14 }}>
                                                Keep event
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                            {(() => {
                                const open = s.request && (s.request.status === "pending" || s.request.status === "publishing" || s.request.status === "failed")
                                if (s.status === "published" && open) {
                                    return (
                                        <span style={{ display: "inline-flex", alignItems: "center", height: 26, padding: "0 10px", borderRadius: 999, background: "rgba(255, 198, 92, 0.28)", color: "var(--token-63b02c75-7853-492b-8c75-05ce79f994c3, #7A5300)", fontSize: 12, fontWeight: 700, whiteSpace: "nowrap" }}>
                                            {s.request!.kind === "edit" ? "Edit pending review" : "Cancellation pending review"}
                                        </span>
                                    )
                                }
                                return <StatusPill status={s.status} forSubmitter />
                            })()}
                            {s.status === "published" && s.publishedSlug && (
                                <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
                                    <a href={`/events/${s.publishedSlug}`} style={{ fontSize: 14, fontWeight: 600, color: BLUE, textDecoration: "none" }}>
                                        View event →
                                    </a>
                                    {!(s.request && ["pending", "publishing", "failed"].includes(s.request.status)) && cancelling !== s.id && (
                                        <>
                                            <button type="button" onClick={() => startEditing(s)} style={{ ...secondaryButton, height: 34, padding: "0 14px", fontSize: 13 }}>
                                                Edit
                                            </button>
                                            <button type="button" onClick={() => { setCancelling(s.id); setCancelReason("") }} style={{ ...secondaryButton, height: 34, padding: "0 14px", fontSize: 13, border: "none", background: "none", color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>
                                                Cancel event
                                            </button>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    ))}
                    {listError && (
                        <div role="alert" style={{ fontSize: 14, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>
                            {listError}
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}

// ---------- Event page: "You submitted this event" ----------

type OwnedEvent = { id: string; title: string; request: { kind: "edit" | "cancel"; status: RequestStatus; reviewNote: string | null } | null }

/** Hides this code component's own container so it leaves no gap when empty. */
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

/**
 * Shown on an event page only to the signed-in organizer who submitted it:
 * Edit event (opens the form on /submit-event) and Cancel event. Both go to an
 * admin for review, like on the Submit an Event page.
 *
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 */
export function OwnerEventPanel() {
    const { ready, user } = useConveneSession()
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    const [owned, setOwned] = useState<OwnedEvent | null>(null)
    const [cancelling, setCancelling] = useState(false)
    const [reason, setReason] = useState("")
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState("")
    const [sent, setSent] = useState(false)

    const load = useCallback(() => {
        const slug = window.location.pathname.split("/").filter(Boolean).pop() ?? ""
        convexCall("query", "submissions:mineForSlug", { slug })
            .then((r: OwnedEvent | null) => setOwned(r))
            .catch(() => setOwned(null))
    }, [])
    useEffect(() => {
        if (isCanvas) return
        if (ready && user) load()
        else setOwned(null)
    }, [ready, user, isCanvas, load])

    const sample: OwnedEvent = { id: "", title: "Sample event", request: null }
    const event = isCanvas ? sample : owned
    if (!event) return <CollapseSelf />

    const open = event.request && ["pending", "publishing", "failed"].includes(event.request.status)
    const declined = event.request?.status === "declined"

    const cancel = async () => {
        setBusy(true)
        setError("")
        try {
            await convexCall("mutation", "submissions:requestCancel", { id: event.id, ...(reason.trim() ? { reason } : {}) })
            setCancelling(false)
            setSent(true)
            load()
        } catch (e) {
            setError(readableError(e, "Couldn't send the cancellation. Please try again."))
        } finally {
            setBusy(false)
        }
    }

    return (
        <section
            aria-label="Manage your event"
            style={{ ...card, width: "100%", boxSizing: "border-box", padding: 18, background: FOAM, border: "none", fontFamily: SANS, color: INK, display: "flex", flexDirection: "column", gap: 12 }}
        >
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", justifyContent: "space-between" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>You submitted this event</div>
                    <div style={{ fontSize: 13, color: SLATE }}>Changes and cancellations are reviewed by a Convene admin before they appear here.</div>
                </div>
                {open ? (
                    <span style={{ display: "inline-flex", alignItems: "center", height: 26, padding: "0 10px", borderRadius: 999, background: "rgba(255, 198, 92, 0.28)", color: "var(--token-63b02c75-7853-492b-8c75-05ce79f994c3, #7A5300)", fontSize: 12, fontWeight: 700, whiteSpace: "nowrap" }}>
                        {event.request!.kind === "edit" ? "Edit pending review" : "Cancellation pending review"}
                    </span>
                ) : (
                    !cancelling && (
                        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                            <a href={`/submit-event?edit=${event.id}`} style={{ ...secondaryButton, height: 36, padding: "0 16px", fontSize: 14, display: "inline-flex", alignItems: "center", textDecoration: "none", background: "#FFFFFF" }}>
                                Edit event
                            </a>
                            <button type="button" onClick={() => { setCancelling(true); setReason(""); setSent(false) }} style={{ ...secondaryButton, height: 36, padding: "0 12px", fontSize: 14, border: "none", background: "none", color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>
                                Cancel event
                            </button>
                        </div>
                    )
                )}
            </div>
            {sent && open && <div role="status" style={{ fontSize: 14 }}>Your cancellation request was sent. The event stays up until an admin approves it.</div>}
            {declined && !open && !cancelling && (
                <div style={{ fontSize: 14, color: SLATE }}>
                    Your requested {event.request!.kind === "edit" ? "changes were" : "cancellation was"} declined{event.request!.reviewNote ? `: ${event.request!.reviewNote}` : "."}
                </div>
            )}
            {cancelling && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <label style={label}>
                        Why are you cancelling? (optional)
                        <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} style={{ ...field, height: 72, padding: "10px 14px", resize: "vertical", background: "#FFFFFF" }} />
                    </label>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                        <button type="button" disabled={busy} onClick={cancel} style={{ ...primaryButton, background: CORAL, height: 38, fontSize: 14, opacity: busy ? 0.6 : 1 }}>
                            {busy ? "Sending…" : "Request cancellation"}
                        </button>
                        <button type="button" onClick={() => setCancelling(false)} style={{ ...secondaryButton, height: 38, fontSize: 14, background: "#FFFFFF" }}>
                            Keep event
                        </button>
                    </div>
                </div>
            )}
            {error && <div role="alert" style={{ fontSize: 14, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>{error}</div>}
        </section>
    )
}

// ---------- Admin review page ----------

type TabKey = Status | "attention" | "requests"
const TABS: { key: TabKey; label: string }[] = [
    { key: "pending", label: "Pending review" },
    { key: "requests", label: "Edits & cancellations" },
    { key: "published", label: "Published" },
    { key: "declined", label: "Declined" },
]

type EventValues = Pick<Submission, "title" | "startAt" | "endAt" | "allDay" | "venue" | "address" | "town" | "description" | "website" | "imageUrl">
type AdminRequest = {
    id: string
    kind: "edit" | "cancel"
    status: RequestStatus
    requestedAt: number
    reviewedAt: number | null
    reviewNote: string | null
    reason: string | null
    changedFields: string[]
    current: Submission
    proposed: (Omit<EventValues, "endAt" | "venue" | "website"> & { endAt?: number; venue?: string; website?: string }) | null
}

const REQUEST_LABEL: Record<RequestStatus, { label: string; color: string; background: string }> = {
    pending: STATUS_LABEL.pending,
    publishing: STATUS_LABEL.publishing,
    applied: { label: "Applied", color: "#0B6B68", background: "rgba(53, 185, 181, 0.18)" },
    declined: STATUS_LABEL.declined,
    failed: { label: "Needs attention", color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)", background: "rgba(240, 106, 90, 0.14)" },
}

const FIELD_LABEL: Record<string, string> = {
    title: "Name",
    startAt: "Starts",
    endAt: "Ends",
    allDay: "All day",
    venue: "Venue",
    address: "Address",
    town: "Town",
    description: "Description",
    website: "Website",
    imageId: "Image",
    extraDates: "More dates",
    costType: "Cost",
    costAmount: "Cost amount",
}

/** One field's value, readable, for the before → after table. */
function fieldValue(field: string, v: Partial<EventValues> & { endAt?: number | null }): string {
    const when = (ms: number | null | undefined, allDay?: boolean) =>
        ms === null || ms === undefined
            ? "—"
            : new Date(ms).toLocaleString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric", ...(allDay ? {} : { hour: "numeric", minute: "2-digit" }) })
    switch (field) {
        case "startAt":
            return when(v.startAt, v.allDay)
        case "endAt":
            return when(v.endAt, v.allDay)
        case "allDay":
            return v.allDay ? "Yes" : "No"
        case "costType":
            return ({ free: "Free", donation: "Donation-based", paid: "Paid" } as Record<string, string>)[String((v as Record<string, unknown>).costType)] ?? "—"
        case "costAmount": {
            const a = (v as Record<string, unknown>).costAmount
            return typeof a === "number" ? money(a) : "—"
        }
        case "extraDates": {
            const list = ((v as { extraDates?: { startAt: number; endAt?: number }[] }).extraDates ?? []).map((d) => when(d.startAt, v.allDay))
            return list.length ? list.join("; ") : "—"
        }
        case "description": {
            const d = v.description ?? ""
            return d.length > 160 ? d.slice(0, 160) + "…" : d || "—"
        }
        default: {
            const value = (v as Record<string, unknown>)[field]
            return value === null || value === undefined || value === "" ? "—" : String(value)
        }
    }
}

function Pill({ text, color, background }: { text: string; color: string; background: string }) {
    return (
        <span style={{ display: "inline-flex", alignItems: "center", height: 26, padding: "0 10px", borderRadius: 999, background, color, fontSize: 12, fontWeight: 700, letterSpacing: "0.02em", whiteSpace: "nowrap" }}>
            {text}
        </span>
    )
}

/**
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 *
 * Admin page: review submitted events, then approve (publishes to the site) or decline.
 */
export function SubmissionReview() {
    const { ready, user } = useConveneSession()
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    const isAdmin = !!user?.isAdmin
    const { items, error, reload } = useSubmissions("submissions:listForReview", isAdmin)
    const requests = useSubmissions<AdminRequest>("submissions:listRequestsForReview", isAdmin)
    const [tab, setTab] = useState<TabKey>("pending")
    const [working, setWorking] = useState<string | null>(null)
    const [declining, setDeclining] = useState<string | null>(null)
    const [reason, setReason] = useState("")
    const [actionError, setActionError] = useState("")

    const wrapper: CSSProperties = { width: "100%", display: "flex", flexDirection: "column", gap: 24, fontFamily: SANS, color: INK }
    if (!isCanvas && !ready) return <div style={{ ...wrapper, minHeight: 200 }} />
    if (!isCanvas && !user) return <div style={wrapper}><SignInPrompt title="Admins only" body="Sign in with a Convene admin account to review submitted events." /></div>
    if (!isCanvas && !isAdmin) {
        return (
            <div style={wrapper}>
                <div style={{ ...card, background: FOAM, border: "none" }}>
                    <div style={{ fontSize: 22, fontWeight: 700 }}>This page is for Convene admins</div>
                    <div style={{ fontSize: 15, color: SLATE, marginTop: 8 }}>Your account doesn't have access to event review.</div>
                </div>
            </div>
        )
    }

    const list = items ?? []
    const inTab = (s: Submission) =>
        tab === "attention" ? s.status === "failed" : tab === "pending" ? s.status === "pending" || s.status === "publishing" : s.status === tab
    const openRequest = (r: AdminRequest) => r.status === "pending" || r.status === "publishing" || r.status === "failed"
    const requestList = [...(requests.items ?? [])].sort((a, b) => Number(openRequest(b)) - Number(openRequest(a)))
    const count = (key: TabKey) =>
        key === "requests"
            ? requestList.filter(openRequest).length
            : list.filter((s) => (key === "attention" ? s.status === "failed" : key === "pending" ? s.status === "pending" || s.status === "publishing" : s.status === key)).length
    const tabs = [
        ...TABS,
        ...(count("cancelled") > 0 ? [{ key: "cancelled" as const, label: "Cancelled" }] : []),
        ...(count("attention") > 0 ? [{ key: "attention" as const, label: "Needs attention" }] : []),
    ]
    const shown = tab === "requests" ? [] : list.filter(inTab)

    const act = async (id: string, path: string, args: object = {}) => {
        setWorking(id)
        setActionError("")
        try {
            await convexCall("mutation", path, { id, ...args })
            setDeclining(null)
            setReason("")
            await Promise.all([reload(), requests.reload()])
        } catch (e) {
            setActionError(readableError(e, "That didn't work. Please try again."))
        } finally {
            setWorking(null)
        }
    }

    return (
        <div style={wrapper}>
            <div role="tablist" aria-label="Submission status" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                {tabs.map((t) => {
                    const on = t.key === tab
                    return (
                        <button
                            key={t.key}
                            role="tab"
                            aria-selected={on}
                            type="button"
                            onClick={() => setTab(t.key)}
                            style={{
                                height: 38,
                                padding: "0 16px",
                                borderRadius: 999,
                                border: `1px solid ${on ? BLUE : BORDER}`,
                                background: on ? BLUE : "#FFFFFF",
                                color: on ? "#FFFFFF" : INK,
                                fontFamily: SANS,
                                fontSize: 14,
                                fontWeight: on ? 600 : 500,
                                cursor: "pointer",
                            }}
                        >
                            {t.label} ({count(t.key)})
                        </button>
                    )
                })}
            </div>

            {(error || actionError) && (
                <div role="alert" style={{ fontSize: 14, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>
                    {error || actionError}
                </div>
            )}
            {items === null && !error && <div style={{ color: SLATE }}>Loading submissions…</div>}
            {tab !== "requests" && items !== null && shown.length === 0 && (
                <div style={{ ...card, background: SAND, border: "none", color: SLATE }}>
                    {tab === "pending" ? "No events waiting for review. 🎉" : "Nothing here yet."}
                </div>
            )}
            {tab === "requests" && requests.items !== null && requestList.length === 0 && (
                <div style={{ ...card, background: SAND, border: "none", color: SLATE }}>No edit or cancellation requests yet.</div>
            )}

            {tab === "requests" &&
                requestList.map((r) => {
                    const p = r.proposed
                    const busy = working === r.id
                    return (
                        <article key={r.id} style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                                <Pill
                                    text={r.kind === "edit" ? "Edit request" : "Cancellation request"}
                                    color={r.kind === "edit" ? BLUE : "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)"}
                                    background={r.kind === "edit" ? FOAM : "rgba(240, 106, 90, 0.14)"}
                                />
                                <Pill text={REQUEST_LABEL[r.status].label} color={REQUEST_LABEL[r.status].color} background={REQUEST_LABEL[r.status].background} />
                                <span style={{ fontSize: 13, color: SLATE }}>
                                    Requested {formatSubmitted(r.requestedAt)} by {r.current.submitterName} ({r.current.submitterEmail})
                                </span>
                            </div>
                            <div style={{ fontSize: 21, fontWeight: 700, letterSpacing: "-0.01em" }}>{r.current.title}</div>
                            <div style={{ fontSize: 14, color: SLATE }}>
                                {formatWhen(r.current)} · {r.current.town}
                                {r.current.publishedSlug && (
                                    <>
                                        {" · "}
                                        <a href={`/events/${r.current.publishedSlug}`} target="_blank" rel="noopener noreferrer" style={{ color: BLUE }}>
                                            Live event
                                        </a>
                                    </>
                                )}
                            </div>

                            {r.kind === "edit" && p && (
                                <div style={{ display: "grid", gridTemplateColumns: "110px 1fr 1fr", gap: "8px 16px", marginTop: 6, fontSize: 14, alignItems: "start" }}>
                                    <div style={{ ...hint, fontWeight: 700 }}>Field</div>
                                    <div style={{ ...hint, fontWeight: 700 }}>Now</div>
                                    <div style={{ ...hint, fontWeight: 700 }}>Requested</div>
                                    {r.changedFields.map((field) => (
                                        <div key={field} style={{ display: "contents" }}>
                                            <div style={{ fontWeight: 600 }}>{FIELD_LABEL[field] ?? field}</div>
                                            {field === "imageId" ? (
                                                <>
                                                    <div style={{ width: 120, height: 80, borderRadius: 8, background: r.current.imageUrl ? `center / cover no-repeat url(${r.current.imageUrl})` : FOAM }} />
                                                    <div style={{ width: 120, height: 80, borderRadius: 8, background: p.imageUrl ? `center / cover no-repeat url(${p.imageUrl})` : FOAM }} />
                                                </>
                                            ) : (
                                                <>
                                                    <div style={{ color: SLATE, textDecoration: "line-through", wordBreak: "break-word" }}>{fieldValue(field, r.current)}</div>
                                                    <div style={{ color: INK, fontWeight: 600, wordBreak: "break-word" }}>{fieldValue(field, p)}</div>
                                                </>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                            {r.kind === "cancel" && (
                                <div style={{ fontSize: 14, color: INK }}>
                                    {r.reason ? `Reason: ${r.reason}` : "No reason given."} Approving removes the event from the site.
                                </div>
                            )}
                            {r.reviewNote && (r.status === "declined" || r.status === "failed") && (
                                <div style={{ fontSize: 14, color: r.status === "failed" ? "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" : SLATE }}>
                                    {r.status === "declined" ? "Reason: " : ""}
                                    {r.reviewNote}
                                </div>
                            )}

                            {(r.status === "pending" || r.status === "failed") && declining !== r.id && (
                                <div style={{ display: "flex", gap: 10, marginTop: 6, flexWrap: "wrap" }}>
                                    <button type="button" disabled={busy} onClick={() => act(r.id, "submissions:approveRequest")} style={{ ...primaryButton, height: 40, fontSize: 14, opacity: busy ? 0.6 : 1, ...(r.kind === "cancel" ? { background: CORAL } : {}) }}>
                                        {r.status === "failed" ? "Retry" : r.kind === "edit" ? "Approve & publish" : "Approve & remove from site"}
                                    </button>
                                    {r.status === "pending" && (
                                        <button type="button" disabled={busy} onClick={() => setDeclining(r.id)} style={{ ...secondaryButton, height: 40, fontSize: 14 }}>
                                            Decline
                                        </button>
                                    )}
                                </div>
                            )}
                            {declining === r.id && (
                                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 6 }}>
                                    <label style={label}>
                                        Reason (optional, shown to the organizer)
                                        <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} style={{ ...field, height: 80, padding: "10px 14px", resize: "vertical" }} />
                                    </label>
                                    <div style={{ display: "flex", gap: 10 }}>
                                        <button type="button" disabled={busy} onClick={() => act(r.id, "submissions:declineRequest", reason.trim() ? { reason } : {})} style={{ ...primaryButton, background: CORAL, height: 40, fontSize: 14 }}>
                                            Decline request
                                        </button>
                                        <button type="button" onClick={() => setDeclining(null)} style={{ ...secondaryButton, height: 40, fontSize: 14 }}>
                                            Cancel
                                        </button>
                                    </div>
                                </div>
                            )}
                            {r.status === "publishing" && <div style={{ fontSize: 14, color: BLUE }}>Updating the site and republishing… this takes about a minute.</div>}
                        </article>
                    )
                })}

            {shown.map((s) => (
                <article key={s.id} style={{ ...card, display: "flex", gap: 24, flexWrap: "wrap" }}>
                    <div
                        style={{
                            width: 220,
                            height: 150,
                            borderRadius: 12,
                            flexShrink: 0,
                            background: s.imageUrl ? `center / cover no-repeat url(${s.imageUrl})` : FOAM,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: SLATE,
                            fontSize: 13,
                        }}
                    >
                        {!s.imageUrl && "No image"}
                    </div>
                    <div style={{ flex: "1 1 320px", minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                            <StatusPill status={s.status} />
                            <span style={{ fontSize: 13, color: SLATE }}>
                                Submitted {formatSubmitted(s.submittedAt)} by {s.submitterName} ({s.submitterEmail})
                            </span>
                        </div>
                        <div style={{ fontSize: 21, fontWeight: 700, letterSpacing: "-0.01em" }}>{s.title}</div>
                        <div style={{ fontSize: 14, color: INK, fontWeight: 500 }}>{formatWhen(s)}</div>
                        <div style={{ fontSize: 14, color: SLATE }}>
                            {[s.venue, s.address, s.town].filter(Boolean).join(", ")}
                        </div>
                        <div style={{ fontSize: 14, color: SLATE }}>
                            {s.costType && (
                                <>
                                    Cost: <span style={{ color: INK }}>{costText(s.costType, s.costAmount)}</span>
                                    {" · "}
                                </>
                            )}
                            Organizer: <span style={{ color: INK }}>{s.organizerName}</span>
                            {s.website && (
                                <>
                                    {" · "}
                                    <a href={s.website} target="_blank" rel="noopener noreferrer" style={{ color: BLUE }}>
                                        Website
                                    </a>
                                </>
                            )}
                        </div>
                        <p style={{ margin: "4px 0 0", fontSize: 15, lineHeight: 1.55, color: INK, whiteSpace: "pre-wrap" }}>{s.description}</p>
                        <AIReviewNotes s={s} />
                        {s.reviewNote && (s.status === "declined" || s.status === "failed") && (
                            <div style={{ fontSize: 14, color: s.status === "failed" ? "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" : SLATE }}>
                                {s.status === "declined" ? "Reason: " : ""}
                                {s.reviewNote}
                            </div>
                        )}

                        {(s.status === "pending" || s.status === "failed") && declining !== s.id && (
                            <div style={{ display: "flex", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
                                <button type="button" disabled={working === s.id} onClick={() => act(s.id, "submissions:approve")} style={{ ...primaryButton, height: 40, fontSize: 14, opacity: working === s.id ? 0.6 : 1 }}>
                                    {s.status === "failed" ? "Retry publishing" : "Approve & publish"}
                                </button>
                                {s.status === "pending" && (
                                    <button type="button" disabled={working === s.id} onClick={() => setDeclining(s.id)} style={{ ...secondaryButton, height: 40, fontSize: 14 }}>
                                        Decline
                                    </button>
                                )}
                            </div>
                        )}
                        {declining === s.id && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
                                <label style={label}>
                                    Reason (optional, shown to the submitter)
                                    <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} style={{ ...field, height: 80, padding: "10px 14px", resize: "vertical" }} />
                                </label>
                                <div style={{ display: "flex", gap: 10 }}>
                                    <button type="button" disabled={working === s.id} onClick={() => act(s.id, "submissions:decline", reason.trim() ? { reason } : {})} style={{ ...primaryButton, background: CORAL, height: 40, fontSize: 14 }}>
                                        Decline event
                                    </button>
                                    <button type="button" onClick={() => setDeclining(null)} style={{ ...secondaryButton, height: 40, fontSize: 14 }}>
                                        Cancel
                                    </button>
                                </div>
                            </div>
                        )}
                        {s.status === "publishing" && <div style={{ fontSize: 14, color: BLUE, marginTop: 6 }}>Adding to the site and republishing… this takes about a minute.</div>}
                        {s.status === "published" && s.publishedSlug && (
                            <a href={`/events/${s.publishedSlug}`} target="_blank" rel="noopener noreferrer" style={{ fontSize: 14, fontWeight: 600, color: BLUE, marginTop: 6, textDecoration: "none" }}>
                                View on site →
                            </a>
                        )}
                    </div>
                </article>
            ))}
        </div>
    )
}

addPropertyControls(SubmitEventForm, {})
addPropertyControls(SubmissionReview, {})
