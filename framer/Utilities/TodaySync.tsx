import { RenderTarget } from "framer"
import { useEffect } from "react"

// Same date logic as DateRangeFilter.tsx; keep the two in sync.
type Range = "all" | "today" | "week" | "month"

const DAY = 24 * 60 * 60 * 1000

// The CMS stores dates as UTC wall-clock time (an event on Oct 30 is
// 2026-10-30T00:00Z), so build boundaries from the visitor's local calendar
// date at UTC midnight rather than their local midnight.
function startOfDay(d: Date) {
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
}

// Framer's Start Time "is after" / "is before" filters include the boundary
// itself, so `from` sits 1ms before today's midnight and `to` 1ms before the
// range's closing midnight (otherwise a 12:00 AM event the next day slips in).
function todayFloor() {
    return new Date(startOfDay(new Date()).getTime() - 1).toISOString()
}

function rangeFor(range: Range): { from: string; to: string } | null {
    if (range === "all") return null
    const today = startOfDay(new Date())
    let end: Date
    if (range === "today") {
        end = new Date(today.getTime() + DAY)
    } else if (range === "week") {
        // Rolling week: today plus the next 6 days (a calendar week would
        // shrink to a single day on Sundays)
        end = new Date(today.getTime() + 7 * DAY)
    } else {
        end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1))
    }
    return {
        from: new Date(today.getTime() - 1).toISOString(),
        to: new Date(end.getTime() - 1).toISOString(),
    }
}

export function readRange(): Range {
    if (typeof window === "undefined") return "all"
    const r = new URLSearchParams(window.location.search).get("range")
    return r === "today" || r === "week" || r === "month" ? r : "all"
}

export function applyUrl(url: string) {
    try {
        // Update the query string in place, then notify Framer so page
        // variables re-read it. state: null keeps the router from navigating.
        window.history.replaceState(window.history.state, "", url)
        window.dispatchEvent(new PopStateEvent("popstate", { state: null }))
    } catch {
        window.location.href = url
    }
}

export function urlFor(range: Range) {
    const params = new URLSearchParams(window.location.search)
    const dates = rangeFor(range)
    // `from` is always set so Upcoming starts today and Past ends yesterday
    params.set("from", todayFloor())
    if (dates) {
        params.set("range", range)
        params.set("to", dates.to)
    } else {
        params.delete("range")
        params.delete("to")
    }
    const qs = params.toString()
    return window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash
}

/**
 * Invisible helper: keeps the From date pinned to today so the Upcoming and
 * Past lists split correctly, and refreshes old dates in shared links.
 *
 * @framerSupportedLayoutWidth fixed
 * @framerSupportedLayoutHeight fixed
 */
export default function TodaySync() {
    useEffect(() => {
        if (RenderTarget.current() === RenderTarget.canvas) return
        const url = urlFor(readRange())
        const current = window.location.pathname + window.location.search + window.location.hash
        if (url !== current) applyUrl(url)
    }, [])
    return <div style={{ width: 1, height: 1 }} />
}

TodaySync.displayName = "Today Sync"
