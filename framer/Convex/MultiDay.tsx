/**
 * Multi-day events (one CMS item per event; the individual dates live in Convex,
 * see convex/occurrences.ts).
 *
 *  - withSeriesInRange (override on homepage Calendar Rows): with a date filter
 *    on, hides a multi-day event when none of its dates fall in the range
 *    (the list filter alone matches the whole span, gaps included). Also marks
 *    events that run across several days as multi-day and moves their Date
 *    Block to the next date that's still on (or the first day in the range).
 *  - withNextSeriesDate (override on the Featured Date in Home's Featured cards):
 *    the same next-date rule for the yellow date on the poster cards.
 *  - EventSchedule (event page): every date and time, "Save this date" for
 *    signed-in visitors, and admin tools to edit, cancel or add dates or cancel
 *    the whole series.
 */
import { forwardRef, useEffect, useRef, useState, type ComponentType, type CSSProperties } from "react"
import { addPropertyControls, ControlType, RenderTarget } from "framer"
import { convexCall, openSignIn, useConveneSession, withEventStatus } from "./ConveneAccount.tsx"

const INK = "var(--token-766c7b20-3a7a-431a-bb58-dce3789d11e9, #12334B)"
const SLATE = "var(--token-331fe234-a4d3-43b9-b5b5-4d091d2f2a82, #4F6676)"
const BLUE = "var(--token-f3f67ece-e2d9-4ae0-aa5e-632989d72bbc, #007FA8)"
const BORDER = "var(--token-d374ee71-46a4-4f76-8a28-4dd1b609e0e9, rgba(18, 51, 75, 0.16))"
const SUBTLE = "var(--token-9eaa5718-d990-40f2-9028-d071cc915fbc, rgba(18, 51, 75, 0.1))"
const FOAM = "var(--token-f2b63bc9-cffd-4037-bf7f-4aac97e4920f, #EAF7F7)"
const SAND = "var(--token-6aaf44c4-3672-4637-bee8-868e7c1c3d18, #F8F5EF)"
const SANS = '"Plus Jakarta Sans", sans-serif'

type Occurrence = { id: string; startAt: number; endAt: number | null; status: "scheduled" | "cancelled" }

// Calendar Row settings arrive keyed by internal variable ids
const ROW_SLUG = "kBg21nk8y"
const ROW_MULTIPLE = "oj2TVB4OG"
const ROW_DATE = "Mun7SLdjv"
const ROW_LAST_DATE = "FUKflYqy1"

// CMS dates are stored as UTC wall-clock (a 10 AM event is 10:00Z)
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const dayOf = (ms: number) => Math.floor(ms / DAY) * DAY
function toMs(v: unknown): number | null {
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime()
    if (typeof v === "string" && v) {
        const ms = Date.parse(v)
        return Number.isNaN(ms) ? null : ms
    }
    return null
}
function todayWallClock() {
    const d = new Date()
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
}

// ---------- Homepage: hide series with no date in the chosen range ----------

const cache = new Map<string, { startAt: number; endAt: number | null }[]>()
let pending = new Set<string>()
let timer = 0
const waiters = new Set<() => void>()
function loadSeries(slug: string) {
    if (cache.has(slug)) return
    pending.add(slug)
    if (timer) return
    timer = window.setTimeout(async () => {
        const slugs = [...pending]
        pending = new Set()
        timer = 0
        try {
            const r = await convexCall("query", "occurrences:forSlugs", { slugs })
            for (const s of slugs) cache.set(s, r[s] ?? [])
        } catch {
            for (const s of slugs) cache.set(s, [])
        }
        waiters.forEach((w) => w())
    }, 30)
}

function useUrlRange() {
    const read = () => {
        if (typeof window === "undefined") return null
        const p = new URLSearchParams(window.location.search)
        const to = p.get("to")
        const from = p.get("from")
        return to ? { from: from ? Date.parse(from) : -Infinity, to: Date.parse(to) } : null
    }
    const [range, setRange] = useState(read)
    useEffect(() => {
        const check = () => {
            const next = read()
            setRange((cur) => (cur?.from === next?.from && cur?.to === next?.to ? cur : next))
        }
        const t = window.setInterval(check, 400)
        window.addEventListener("popstate", check)
        return () => {
            window.clearInterval(t)
            window.removeEventListener("popstate", check)
        }
    }, [])
    return range
}

export function withSeriesInRange(Component: ComponentType<any>): ComponentType<any> {
    // Also shows Changed / Cancelled (see withEventStatus in ConveneAccount.tsx)
    const Row = withEventStatus(Component)
    return forwardRef((props: any, ref: any) => {
        const local = useRef<HTMLElement | null>(null)
        const slug: string = props.slug || props[ROW_SLUG] || ""
        const multiple = !!(props.multiple ?? props[ROW_MULTIPLE])
        const range = useUrlRange()
        const [, rerender] = useState(0)
        useEffect(() => {
            if (!multiple || !slug) return
            const w = () => rerender((n) => n + 1)
            waiters.add(w)
            loadSeries(slug)
            return () => {
                waiters.delete(w)
            }
        }, [slug, multiple])

        const dates = cache.get(slug)
        const hide = !!(multiple && range && dates && dates.length && !dates.some((d) => d.startAt <= range.to && (d.endAt ?? d.startAt) >= range.from))

        // Multi-day events: show the next date that's still on (or the first
        // date inside the chosen range) instead of the original start date.
        const rawDate = props.date ?? props[ROW_DATE]
        const startMs = toMs(rawDate)
        const lastMs = toMs(props.lastDate ?? props[ROW_LAST_DATE])
        const spans = startMs !== null && lastMs !== null && dayOf(lastMs) > dayOf(startMs) && lastMs - startMs >= 20 * HOUR
        const floor = range && Number.isFinite(range.from) ? dayOf(range.from + 1) : todayWallClock()
        let shownMs = startMs
        if (startMs !== null && startMs < floor) {
            if (multiple && dates && dates.length) {
                const next = dates.find((d) => (d.endAt ?? d.startAt) >= floor)
                if (next) shownMs = next.startAt
            } else if (spans) {
                shownMs = floor + (startMs - dayOf(startMs))
            }
        }
        const overrides: Record<string, unknown> = {}
        if (spans && !multiple) {
            overrides.multiple = true
            overrides[ROW_MULTIPLE] = true
        }
        if (shownMs !== null && shownMs !== startMs) {
            const shown = rawDate instanceof Date ? new Date(shownMs) : new Date(shownMs).toISOString()
            overrides.date = shown
            overrides[ROW_DATE] = shown
        }
        useEffect(() => {
            // Hide the list cell (not just the row) so no gap is left
            let cell = local.current as HTMLElement | null
            const list = cell?.closest('[data-framer-name="Upcoming Events List"]')
            while (cell && list && cell.parentElement !== list) cell = cell.parentElement
            if (cell) cell.style.display = hide ? "none" : ""
        }, [hide])

        const setRef = (el: HTMLElement | null) => {
            local.current = el
            if (typeof ref === "function") ref(el)
            else if (ref) ref.current = el
        }
        if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
        return <Row {...props} {...overrides} ref={setRef} />
    })
}

// ---------- Homepage Featured cards: next date of a multi-day event ----------

// Event/Featured Date settings (instances in the Featured list get them by name;
// the internal ids are a fallback)
const FD = { start: "c6R6qEQW1", lastDate: "Y4nHYPuOj", multiple: "BJmm1N9To", slug: "Ps2dlPWmn" }

/**
 * Featured Date (the yellow date on Home's "Don't miss these" cards): for an
 * event running across several days, shows the next date that's still on
 * instead of its first date — same rule as the Calendar Rows below it.
 */
export function withNextSeriesDate(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref: any) => {
        const slug: string = props.slug || props[FD.slug] || ""
        const multiple = !!(props.multiple ?? props[FD.multiple])
        const [, rerender] = useState(0)
        useEffect(() => {
            if (!multiple || !slug) return
            const w = () => rerender((n) => n + 1)
            waiters.add(w)
            loadSeries(slug)
            return () => {
                waiters.delete(w)
            }
        }, [slug, multiple])

        const rawDate = props.startTime ?? props[FD.start]
        const startMs = toMs(rawDate)
        const lastMs = toMs(props.lastDate ?? props[FD.lastDate])
        const spans = startMs !== null && lastMs !== null && dayOf(lastMs) > dayOf(startMs) && lastMs - startMs >= 20 * HOUR
        const floor = todayWallClock()
        let shownMs = startMs
        if (startMs !== null && startMs < floor) {
            const dates = cache.get(slug)
            if (multiple && dates && dates.length) {
                const next = dates.find((d) => (d.endAt ?? d.startAt) >= floor)
                if (next) shownMs = next.startAt
            } else if (spans || multiple) {
                // Runs every day (or dates not loaded yet): today, at the usual time
                shownMs = floor + (startMs - dayOf(startMs))
            }
            if (lastMs !== null && shownMs !== null && shownMs > lastMs) shownMs = startMs
        }
        if (RenderTarget.current() === RenderTarget.canvas || shownMs === null || shownMs === startMs) return <Component ref={ref} {...props} />
        const shown = rawDate instanceof Date ? new Date(shownMs) : new Date(shownMs).toISOString()
        return <Component ref={ref} {...props} startTime={shown} {...{ [FD.start]: shown }} />
    })
}

/** Hides this component's own container so it leaves no gap when empty. */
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

// ---------- Event page: all dates ----------

const fmtDay = (ms: number) => new Date(ms).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })
const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
const toDateInput = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const toTimeInput = (ms: number) => new Date(ms).toISOString().slice(11, 16)
function wallClock(date: string, time: string): number {
    const [y, m, d] = date.split("-").map(Number)
    const [h, min] = (time || "00:00").split(":").map(Number)
    return Date.UTC(y, m - 1, d, h, min)
}
function readable(e: unknown, fallback: string) {
    const msg = e instanceof Error ? e.message : String(e ?? "")
    const m = msg.match(/Uncaught Error: ([^\n]+)/)
    return m ? m[1].trim() : fallback
}

const btn: CSSProperties = { height: 34, padding: "0 14px", borderRadius: 999, border: `1px solid ${BORDER}`, background: "#FFFFFF", color: INK, fontFamily: SANS, fontSize: 13, fontWeight: 600, cursor: "pointer" }
const primaryBtn: CSSProperties = { ...btn, border: "none", background: BLUE, color: "#FFFFFF" }
const input: CSSProperties = { height: 36, borderRadius: 10, border: `1px solid ${BORDER}`, padding: "0 10px", fontFamily: SANS, fontSize: 14, color: INK }

function DateEditor({ initial, allDay, onSave, onCancel, saveLabel }: { initial?: { startAt: number; endAt: number | null }; allDay: boolean; onSave: (startAt: number, endAt?: number) => Promise<void>; onCancel: () => void; saveLabel: string }) {
    const [date, setDate] = useState(initial ? toDateInput(initial.startAt) : "")
    const [start, setStart] = useState(initial && !allDay ? toTimeInput(initial.startAt) : "")
    const [end, setEnd] = useState(initial?.endAt && !allDay ? toTimeInput(initial.endAt) : "")
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState("")
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "10px 12px", background: SAND, borderRadius: 10 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input aria-label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={input} />
                {!allDay && (
                    <>
                        <input aria-label="Start time" type="time" value={start} onChange={(e) => setStart(e.target.value)} style={input} />
                        <span style={{ color: SLATE }}>to</span>
                        <input aria-label="End time" type="time" value={end} onChange={(e) => setEnd(e.target.value)} style={input} />
                    </>
                )}
            </div>
            {error && <div role="alert" style={{ fontSize: 13, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>{error}</div>}
            <div style={{ display: "flex", gap: 8 }}>
                <button
                    type="button"
                    disabled={busy}
                    style={{ ...primaryBtn, opacity: busy ? 0.6 : 1 }}
                    onClick={async () => {
                        if (!date) return setError("Choose a date.")
                        if (!allDay && !start) return setError("Add a start time.")
                        setBusy(true)
                        setError("")
                        try {
                            await onSave(wallClock(date, allDay ? "" : start), end && !allDay ? wallClock(date, end) : undefined)
                        } catch (e) {
                            setError(readable(e, "Couldn't save that date."))
                        } finally {
                            setBusy(false)
                        }
                    }}
                >
                    {busy ? "Saving…" : saveLabel}
                </button>
                <button type="button" style={btn} onClick={onCancel}>
                    Cancel
                </button>
            </div>
        </div>
    )
}

/**
 * Every date of a multi-day event, with "Save this date". Admins can edit or
 * cancel one date, add dates, or cancel the whole series.
 *
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 */
export function EventSchedule(props: { title?: string; start?: string; end?: string; allDay?: boolean }) {
    const { title = "", start, end, allDay = false } = props
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    const { ready, user } = useConveneSession() as any
    const [slug, setSlug] = useState("")
    const [dates, setDates] = useState<Occurrence[] | null>(null)
    const [myDate, setMyDate] = useState<number | null>(null)
    const [saved, setSaved] = useState(false)
    const [editing, setEditing] = useState<string | null>(null)
    const [adding, setAdding] = useState(false)
    const [confirmSeries, setConfirmSeries] = useState(false)
    const [message, setMessage] = useState("")
    const [error, setError] = useState("")
    const isAdmin = !!user?.isAdmin

    const load = async (s = slug) => {
        if (!s) return
        try {
            setDates(await convexCall("query", "occurrences:forSlug", { slug: s }))
        } catch {
            setDates([])
        }
    }
    useEffect(() => {
        if (isCanvas) return
        const s = window.location.pathname.split("/").filter(Boolean).pop() ?? ""
        setSlug(s)
        load(s)
    }, [])
    useEffect(() => {
        if (isCanvas || !ready || !user || !slug) return
        Promise.all([convexCall("query", "savedEvents:myDates"), convexCall("query", "savedEvents:listMine")])
            .then(([mine, slugs]: [Record<string, number>, string[]]) => {
                setMyDate(mine[slug] ?? null)
                setSaved(slugs.includes(slug))
            })
            .catch(() => {})
    }, [ready, user, slug])

    const sample: Occurrence[] = [
        { id: "a", startAt: Date.UTC(2026, 10, 27, 11), endAt: Date.UTC(2026, 10, 27, 14), status: "scheduled" },
        { id: "b", startAt: Date.UTC(2026, 10, 28, 11), endAt: Date.UTC(2026, 10, 28, 14), status: "scheduled" },
        { id: "c", startAt: Date.UTC(2026, 10, 29, 11), endAt: Date.UTC(2026, 10, 29, 14), status: "cancelled" },
    ]
    const list = isCanvas ? sample : dates ?? []
    const multi = list.length > 1
    // Single-date events show nothing here (admins get "Add a date")
    if (!isCanvas && !multi && !isAdmin) return <CollapseSelf />
    if (!isCanvas && dates === null) return <CollapseSelf />

    const act = async (fn: () => Promise<unknown>, done: string) => {
        setError("")
        setMessage("")
        try {
            await fn()
            setMessage(done)
            setEditing(null)
            setAdding(false)
            setConfirmSeries(false)
            await load()
        } catch (e) {
            setError(readable(e, "Something went wrong. Please try again."))
            throw e
        }
    }
    const saveDate = async (o: Occurrence) => {
        if (!user) return openSignIn()
        const unsave = myDate === o.startAt
        try {
            await convexCall("mutation", "savedEvents:setSaved", { eventSlug: slug, saved: !unsave, ...(unsave ? {} : { occurrenceStart: o.startAt }) })
            setMyDate(unsave ? null : o.startAt)
            setSaved(!unsave)
        } catch (e) {
            setError(readable(e, "Couldn't save that date."))
        }
    }
    const now = Date.now()

    return (
        <section aria-label="All dates" style={{ width: "100%", display: "flex", flexDirection: "column", gap: 12, fontFamily: SANS, color: INK }}>
            {multi && (
                <>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: "-0.01em" }}>All dates</h2>
                        <span style={{ fontSize: 14, color: SLATE }}>{list.filter((o) => o.status === "scheduled").length} dates · save the one you plan to attend</span>
                    </div>
                    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", border: `1px solid ${SUBTLE}`, borderRadius: 14, overflow: "hidden" }}>
                        {list.map((o, i) => {
                            const cancelled = o.status === "cancelled"
                            const past = (o.endAt ?? o.startAt) < now - 12 * 60 * 60 * 1000
                            const mine = myDate === o.startAt
                            return (
                                <li key={o.id} style={{ borderTop: i ? `1px solid ${SUBTLE}` : "none", background: mine ? FOAM : "#FFFFFF", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", justifyContent: "space-between" }}>
                                        <div style={{ display: "flex", flexDirection: "column", gap: 2, opacity: cancelled || past ? 0.6 : 1 }}>
                                            <span style={{ fontSize: 15, fontWeight: 600, textDecoration: cancelled ? "line-through" : "none" }}>{fmtDay(o.startAt)}</span>
                                            <span style={{ fontSize: 14, color: SLATE }}>
                                                {allDay ? "All day" : `${fmtTime(o.startAt)}${o.endAt ? ` – ${fmtTime(o.endAt)}` : ""}`}
                                                {cancelled ? " · Cancelled" : past ? " · Ended" : ""}
                                            </span>
                                        </div>
                                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                            {!cancelled && !past && (
                                                <button type="button" aria-pressed={mine} onClick={() => saveDate(o)} style={mine ? { ...primaryBtn } : btn}>
                                                    {mine ? "♥ Saved" : "♡ Save this date"}
                                                </button>
                                            )}
                                            {isAdmin && !cancelled && (
                                                <>
                                                    <button type="button" style={{ ...btn, border: "none", background: "none", color: BLUE }} onClick={() => setEditing(editing === o.id ? null : o.id)}>
                                                        Edit
                                                    </button>
                                                    <button
                                                        type="button"
                                                        style={{ ...btn, border: "none", background: "none", color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}
                                                        onClick={() => act(() => convexCall("mutation", "occurrences:adminCancel", { id: o.id, title }), `${fmtDay(o.startAt)} was cancelled. The site updates in about a minute.`).catch(() => {})}
                                                    >
                                                        Cancel date
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                    </div>
                                    {isAdmin && editing === o.id && (
                                        <DateEditor
                                            initial={o}
                                            allDay={allDay}
                                            saveLabel="Save date"
                                            onCancel={() => setEditing(null)}
                                            onSave={(s, e) => act(() => convexCall("mutation", "occurrences:adminUpdate", { id: o.id, startAt: s, ...(e !== undefined ? { endAt: e } : {}), title }), "Date updated. The site updates in about a minute.")}
                                        />
                                    )}
                                </li>
                            )
                        })}
                    </ul>
                    {saved && !myDate && <div style={{ fontSize: 13, color: SLATE }}>You saved this event. Choose a date above to save the one you plan to attend.</div>}
                </>
            )}

            {(isAdmin || isCanvas) && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px", border: `1px dashed ${BORDER}`, borderRadius: 12 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: SLATE }}>Admin · dates</div>
                    {adding ? (
                        <DateEditor
                            allDay={allDay}
                            saveLabel="Add date"
                            onCancel={() => setAdding(false)}
                            onSave={(s, e) =>
                                act(
                                    () =>
                                        convexCall("mutation", "occurrences:adminAdd", {
                                            slug,
                                            title,
                                            startAt: s,
                                            ...(e !== undefined ? { endAt: e } : {}),
                                            ...(!multi && start ? { current: { startAt: Date.parse(start), ...(end ? { endAt: Date.parse(end) } : {}) } } : {}),
                                        }),
                                    "Date added. The site updates in about a minute.",
                                )
                            }
                        />
                    ) : (
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            <button type="button" style={btn} onClick={() => setAdding(true)}>
                                + Add a date
                            </button>
                            {multi &&
                                (confirmSeries ? (
                                    <>
                                        <button type="button" style={{ ...primaryBtn, background: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }} onClick={() => act(() => convexCall("mutation", "occurrences:adminCancelSeries", { slug, title }), "The whole series was cancelled and will be removed from the site.").catch(() => {})}>
                                            Yes, cancel every date
                                        </button>
                                        <button type="button" style={btn} onClick={() => setConfirmSeries(false)}>
                                            Keep it
                                        </button>
                                    </>
                                ) : (
                                    <button type="button" style={{ ...btn, border: "none", background: "none", color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }} onClick={() => setConfirmSeries(true)}>
                                        Cancel entire series
                                    </button>
                                ))}
                        </div>
                    )}
                </div>
            )}
            {message && <div role="status" style={{ fontSize: 14 }}>{message}</div>}
            {error && <div role="alert" style={{ fontSize: 14, color: "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" }}>{error}</div>}
        </section>
    )
}

addPropertyControls(EventSchedule, {
    title: { type: ControlType.String, title: "Title" },
    start: { type: ControlType.Date, title: "Start" },
    end: { type: ControlType.Date, title: "End" },
    allDay: { type: ControlType.Boolean, title: "All Day", defaultValue: false },
})
