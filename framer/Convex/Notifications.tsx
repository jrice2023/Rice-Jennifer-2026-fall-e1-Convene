/**
 * Notifications for changes to saved events.
 *
 *  - NotificationBell: header bell (signed-in only) with an unread bubble and a
 *    dropdown of the latest changes to the visitor's saved events.
 *  - NotificationsList: the full history on /notifications.
 *
 * Changes are detected in Convex (eventSync.ts) after each publish: date, time,
 * all day, town, address, title, Tentative/Confirmed, Cancelled, and removed events.
 * Sign-in comes from ConveneAccount.tsx.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react"
import { addPropertyControls, RenderTarget } from "framer"
import { convexCall, openSignIn, useConveneSession } from "./ConveneAccount.tsx"

const INK = "var(--token-766c7b20-3a7a-431a-bb58-dce3789d11e9, #12334B)" // Brand/Deep Ocean
const SLATE = "var(--token-331fe234-a4d3-43b9-b5b5-4d091d2f2a82, #4F6676)" // Text/Secondary
const BLUE = "var(--token-f3f67ece-e2d9-4ae0-aa5e-632989d72bbc, #007FA8)" // Brand/Coastal Blue
const CORAL = "var(--token-6971725f-0d41-4d3f-b4a4-80850efb950b, #F06A5A)" // Brand/Coral
const BORDER = "var(--token-d374ee71-46a4-4f76-8a28-4dd1b609e0e9, rgba(18, 51, 75, 0.16))" // Border/Strong
const SUBTLE = "var(--token-9eaa5718-d990-40f2-9028-d071cc915fbc, rgba(18, 51, 75, 0.1))" // Border/Subtle
const FOAM = "var(--token-f2b63bc9-cffd-4037-bf7f-4aac97e4920f, #EAF7F7)" // Surface/Sea Foam
const SANS = '"Plus Jakarta Sans", sans-serif'

type Change = { field: string; from?: string; to?: string }
type Notification = {
    id: string
    slug: string
    title: string
    kind: "updated" | "removed"
    changes: Change[]
    eventStart: string | null
    detectedAt: number
    unread: boolean
}
type Summary = { unread: number; total: number; items: Notification[] }

// ---------- Describing a change ----------

// CMS dates are wall-clock times stored as UTC, so format them in UTC
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" })

/** "Start time: 10:00 AM → 11:00 AM", "Date: Fri, Dec 4 → Sat, Dec 5", "Town: Hyannis → Falmouth" … */
function describe(change: Change): string {
    const { field, from, to } = change
    if (field === "start" || field === "end") {
        const which = field === "start" ? "Start" : "End"
        if (!from && to) return `${which} added: ${day(to)}, ${time(to)}`
        if (from && !to) return `${which} time removed`
        if (!from || !to) return `${which} changed`
        const dayChanged = day(from) !== day(to)
        const timeChanged = time(from) !== time(to)
        if (dayChanged && timeChanged) return `${which}s: ${day(from)}, ${time(from)} → ${day(to)}, ${time(to)}`
        if (dayChanged) return `${field === "start" ? "Date" : "End date"}: ${day(from)} → ${day(to)}`
        return `${which} time: ${time(from)} → ${time(to)}`
    }
    if (field === "allDay") return to === "true" ? "Now an all-day event" : "No longer an all-day event"
    // Multi-day events: one date changed (from convex/occurrences.ts)
    if (field === "occurrence") {
        if (to === "Cancelled") return `${from} was cancelled`
        if (!from && to?.startsWith("Added ")) return `New date added: ${to.slice(6)}`
        return `Date changed: ${from} → ${to}`
    }
    // Event status (Events CMS "Status"): Scheduled is stored as empty
    if (field === "status") {
        if (to === "Cancelled") return "This event was cancelled"
        if (from === "Cancelled") return "This event is back on"
        return "" // Changed: the other lines say what changed
    }
    const label: Record<string, string> = { title: "Name", town: "Town", address: "Address", confirmation: "Status" }
    const name = label[field] ?? field
    if (!from) return `${name} added: ${to}`
    if (!to) return `${name} removed`
    return `${name}: ${from} → ${to}`
}

function lines(n: Notification): string[] {
    if (n.kind === "removed") return ["This event was removed from Convene."]
    const out = n.changes.map(describe).filter(Boolean)
    return out.length ? out : ["Event details were updated"]
}

const isCancellation = (n: Notification) => n.kind === "removed" || n.changes.some((c) => c.field === "status" && c.to === "Cancelled")

function ago(ms: number): string {
    const minutes = Math.round((Date.now() - ms) / 60000)
    if (minutes < 1) return "Just now"
    if (minutes < 60) return `${minutes} min ago`
    const hours = Math.round(minutes / 60)
    if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`
    const days = Math.round(hours / 24)
    if (days < 7) return `${days} ${days === 1 ? "day" : "days"} ago`
    return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

function useNotifications(path: "notifications:summary" | "notifications:list", enabled: boolean) {
    const [data, setData] = useState<Summary | null>(null)
    const load = useCallback(async () => {
        if (!enabled) return setData(null)
        try {
            setData(await convexCall("query", path))
        } catch {}
    }, [path, enabled])
    useEffect(() => {
        load()
        if (!enabled) return
        const timer = window.setInterval(load, 60000)
        window.addEventListener("focus", load)
        return () => {
            window.clearInterval(timer)
            window.removeEventListener("focus", load)
        }
    }, [load, enabled])
    return { data, setData, reload: load }
}

function NotificationItem({ n, compact }: { n: Notification; compact: boolean }) {
    const content = (
        <>
            {n.unread && <span aria-label="New" style={{ position: "absolute", left: compact ? 10 : 14, top: compact ? 20 : 26, width: 8, height: 8, borderRadius: 999, background: BLUE }} />}
            <div style={{ fontSize: compact ? 14 : 16, fontWeight: 700, color: INK, lineHeight: 1.3 }}>{n.title}</div>
            {lines(n).map((line, i) => (
                <div key={i} style={{ fontSize: compact ? 13 : 14, color: isCancellation(n) ? "var(--token-3bb0a046-97ad-440d-8665-bd672eba2a5a, #B23A2B)" : INK, lineHeight: 1.45, marginTop: 2 }}>
                    {line}
                </div>
            ))}
            <div style={{ fontSize: 12, color: SLATE, marginTop: 4 }}>{ago(n.detectedAt)}</div>
        </>
    )
    const style: CSSProperties = {
        position: "relative",
        display: "block",
        padding: compact ? "12px 14px 12px 26px" : "18px 20px 18px 34px",
        borderRadius: 12,
        background: n.unread ? FOAM : "transparent",
        textDecoration: "none",
    }
    return n.kind === "removed" ? <div style={style}>{content}</div> : <a href={`/events/${n.slug}`} style={style}>{content}</a>
}

// ---------- Header bell ----------

function BellIcon() {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
    )
}

/**
 * @framerSupportedLayoutWidth auto
 * @framerSupportedLayoutHeight auto
 *
 * Notification bell for the site header. Hidden when signed out.
 */
export function NotificationBell() {
    const { ready, user } = useConveneSession()
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    const signedIn = !!user
    const { data, setData } = useNotifications("notifications:summary", signedIn && !isCanvas)
    const [open, setOpen] = useState(false)
    const [hovered, setHovered] = useState(false)
    const root = useRef<HTMLDivElement | null>(null)

    // Hide the whole header slot when signed out, so it doesn't leave a gap
    useEffect(() => {
        const container = root.current?.parentElement
        if (!container || isCanvas || container.children.length !== 1) return
        container.style.display = ready && signedIn ? "" : "none"
    }, [ready, signedIn, isCanvas])

    useEffect(() => {
        if (!open) return
        const close = (e: MouseEvent | KeyboardEvent) => {
            if (e instanceof KeyboardEvent ? e.key === "Escape" : !root.current?.contains(e.target as Node)) setOpen(false)
        }
        document.addEventListener("mousedown", close)
        document.addEventListener("keydown", close)
        return () => {
            document.removeEventListener("mousedown", close)
            document.removeEventListener("keydown", close)
        }
    }, [open])

    const toggle = () => {
        const next = !open
        setOpen(next)
        if (next && data && data.unread > 0) {
            // Mark as seen; keep this list's highlights until the dropdown closes
            convexCall("mutation", "notifications:markSeen").catch(() => {})
            setData({ ...data, unread: 0 })
        }
    }

    // Once the dropdown closes (button, outside click or Escape), its items count as read
    useEffect(() => {
        if (!open && data?.items.some((n) => n.unread)) setData({ ...data, items: data.items.map((n) => ({ ...n, unread: false })) })
    }, [open])

    const unread = isCanvas ? 2 : data?.unread ?? 0
    const items = data?.items ?? []

    return (
        <div ref={root} style={{ position: "relative", fontFamily: SANS, display: !isCanvas && !(ready && signedIn) ? "none" : "block" }}>
            <button
                type="button"
                onClick={toggle}
                onMouseEnter={() => setHovered(true)}
                onMouseLeave={() => setHovered(false)}
                aria-haspopup="true"
                aria-expanded={open}
                aria-label={unread ? `Notifications, ${unread} new` : "Notifications"}
                style={{
                    position: "relative",
                    width: 40,
                    height: 40,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 999,
                    border: `1px solid ${open || hovered ? BLUE : BORDER}`,
                    background: open || hovered ? FOAM : "#FFFFFF",
                    color: open || hovered ? BLUE : INK,
                    cursor: "pointer",
                    transition: "background 0.15s, color 0.15s, border-color 0.15s",
                }}
            >
                <BellIcon />
                {unread > 0 && (
                    <span
                        aria-hidden="true"
                        style={{
                            position: "absolute",
                            top: -4,
                            right: -4,
                            minWidth: 18,
                            height: 18,
                            padding: "0 5px",
                            boxSizing: "border-box",
                            borderRadius: 999,
                            background: CORAL,
                            color: "#FFFFFF",
                            fontSize: 11,
                            fontWeight: 700,
                            lineHeight: "18px",
                            textAlign: "center",
                            border: "2px solid #FFFFFF",
                        }}
                    >
                        {unread > 9 ? "9+" : unread}
                    </span>
                )}
            </button>

            {open && (
                <div
                    role="dialog"
                    aria-label="Notifications"
                    style={{
                        position: "absolute",
                        right: 0,
                        top: 50,
                        zIndex: 60,
                        width: 380,
                        maxWidth: "calc(100vw - 32px)",
                        background: "#FFFFFF",
                        border: `1px solid ${SUBTLE}`,
                        borderRadius: 16,
                        boxShadow: "0 16px 40px rgba(18, 51, 75, 0.16)",
                        overflow: "hidden",
                    }}
                >
                    <div style={{ padding: "16px 18px 10px", fontSize: 16, fontWeight: 800, color: INK }}>Notifications</div>
                    <div style={{ maxHeight: 420, overflowY: "auto", padding: "0 8px 8px", display: "flex", flexDirection: "column", gap: 4 }}>
                        {data === null && <div style={{ padding: "8px 10px 14px", fontSize: 14, color: SLATE }}>Loading…</div>}
                        {data !== null && items.length === 0 && (
                            <div style={{ padding: "6px 10px 16px", fontSize: 14, color: SLATE, lineHeight: 1.5 }}>
                                No updates yet. If the date, time or location of an event you saved changes, you'll see it here.
                            </div>
                        )}
                        {items.map((n) => (
                            <NotificationItem key={n.id} n={n} compact />
                        ))}
                    </div>
                    <a
                        href="/notifications"
                        style={{ display: "block", padding: "13px 18px", borderTop: `1px solid ${SUBTLE}`, fontSize: 14, fontWeight: 600, color: BLUE, textDecoration: "none", textAlign: "center" }}
                    >
                        See all notifications
                    </a>
                </div>
            )}
        </div>
    )
}

// ---------- /notifications page ----------

/**
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 *
 * Every recent change to the visitor's saved events, newest first.
 */
export function NotificationsList() {
    const { ready, user } = useConveneSession()
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    const { data } = useNotifications("notifications:list", !!user && !isCanvas)
    const marked = useRef(false)

    // Viewing the page counts as seeing them (clears the header bubble)
    useEffect(() => {
        if (!data || marked.current || data.unread === 0) return
        marked.current = true
        convexCall("mutation", "notifications:markSeen").catch(() => {})
    }, [data])

    const wrapper: CSSProperties = { width: "100%", display: "flex", flexDirection: "column", gap: 28, fontFamily: SANS, color: INK }
    const card: CSSProperties = { background: "#FFFFFF", border: `1px solid ${SUBTLE}`, borderRadius: 16, padding: 8, display: "flex", flexDirection: "column", gap: 4 }

    if (!isCanvas && !ready) return <div style={{ ...wrapper, minHeight: 200 }} />
    if (!isCanvas && !user) {
        return (
            <div style={wrapper}>
                <div style={{ background: FOAM, borderRadius: 16, padding: 28, display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
                    <div style={{ fontSize: 22, fontWeight: 700 }}>Sign in to see your notifications</div>
                    <div style={{ fontSize: 15, color: SLATE, lineHeight: 1.5 }}>Save events, and we'll let you know here if their date, time or location changes.</div>
                    <button type="button" onClick={openSignIn} style={{ marginTop: 6, height: 40, padding: "0 20px", border: "none", borderRadius: 999, background: BLUE, color: "#FFFFFF", fontFamily: SANS, fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
                        Sign in
                    </button>
                </div>
            </div>
        )
    }
    if (!data) return <div style={{ ...wrapper, color: SLATE }}>{isCanvas ? "Notifications appear here for signed-in visitors." : "Loading…"}</div>

    const fresh = data.items.filter((n) => n.unread)
    const earlier = data.items.filter((n) => !n.unread)
    const group = (title: string, list: Notification[]) =>
        list.length > 0 && (
            <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, letterSpacing: "-0.01em" }}>{title}</h2>
                <div style={card}>
                    {list.map((n) => (
                        <NotificationItem key={n.id} n={n} compact={false} />
                    ))}
                </div>
            </section>
        )

    return (
        <div style={wrapper}>
            {data.items.length === 0 ? (
                <div style={{ background: FOAM, borderRadius: 16, padding: 28, display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
                    <div style={{ fontSize: 22, fontWeight: 700 }}>No notifications yet</div>
                    <div style={{ fontSize: 15, color: SLATE, lineHeight: 1.5 }}>
                        If the date, time, location or status of an event you saved changes, it will show up here.
                    </div>
                    <a href="/" style={{ marginTop: 6, display: "inline-flex", alignItems: "center", height: 40, padding: "0 20px", borderRadius: 999, background: BLUE, color: "#FFFFFF", fontSize: 14, fontWeight: 600, textDecoration: "none" }}>
                        Browse events
                    </a>
                </div>
            ) : (
                <>
                    {group("New", fresh)}
                    {group(fresh.length > 0 ? "Earlier" : "Recent", earlier)}
                </>
            )}
        </div>
    )
}

addPropertyControls(NotificationBell, {})
addPropertyControls(NotificationsList, {})
