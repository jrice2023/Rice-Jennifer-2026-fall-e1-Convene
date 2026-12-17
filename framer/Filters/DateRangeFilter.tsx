import { addPropertyControls, ControlType, RenderTarget } from "framer"
import { forwardRef, useEffect, useRef, useState, type ComponentType } from "react"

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
 * @framerSupportedLayoutWidth auto
 * @framerSupportedLayoutHeight auto
 */
export default function DateRangeFilter(props: any) {
    const {
        todayLabel,
        weekLabel,
        monthLabel,
        fontFamily,
        fontSize,
        textColor,
        activeTextColor,
        fill,
        activeFill,
        borderColor,
        hoverFill = "#EAF7F7",
        hoverTextColor = "#007FA8",
        hoverBorderColor = "#007FA8",
        gap,
    } = props
    const isCanvas = RenderTarget.current() === RenderTarget.canvas
    const [active, setActive] = useState<Range>("all")

    useEffect(() => {
        if (isCanvas) return
        setActive(readRange())
        const sync = () => setActive(readRange())
        window.addEventListener("popstate", sync)
        return () => window.removeEventListener("popstate", sync)
    }, [])

    // Clicking the active button again clears the date filter
    const select = (clicked: Range) => {
        if (isCanvas) return
        const range: Range = clicked === active ? "all" : clicked
        setActive(range)
        applyUrl(urlFor(range))
    }

    // Hover and keyboard focus share one highlight
    const [highlighted, setHighlighted] = useState<Range | null>(null)

    const options: [Range, string][] = [
        ["today", todayLabel],
        ["week", weekLabel],
        ["month", monthLabel],
    ]

    return (
        <div role="group" aria-label="Filter by date" style={{ display: "flex", flexWrap: "wrap", gap }}>
            {options.map(([range, label]) => {
                const on = range === active
                const lit = range === highlighted
                return (
                    <button
                        key={range}
                        type="button"
                        aria-pressed={on}
                        onClick={() => select(range)}
                        onMouseEnter={() => setHighlighted(range)}
                        onMouseLeave={() => setHighlighted(null)}
                        onFocus={() => setHighlighted(range)}
                        onBlur={() => setHighlighted(null)}
                        style={{
                            fontFamily,
                            fontSize,
                            fontWeight: 500,
                            lineHeight: 1,
                            height: 38,
                            padding: "0 16px",
                            borderRadius: 999,
                            border: `1px solid ${on ? activeFill : lit ? hoverBorderColor : borderColor}`,
                            background: on ? activeFill : lit ? hoverFill : fill,
                            color: on ? activeTextColor : lit ? hoverTextColor : textColor,
                            opacity: on && lit ? 0.88 : 1,
                            outline: "none",
                            cursor: "pointer",
                            whiteSpace: "nowrap",
                            transition: "background 0.15s, color 0.15s, border-color 0.15s, opacity 0.15s",
                        }}
                    >
                        {label}
                    </button>
                )
            })}
        </div>
    )
}

DateRangeFilter.displayName = "Date Range Filter"

addPropertyControls(DateRangeFilter, {
    todayLabel: { type: ControlType.String, title: "Today", defaultValue: "Today" },
    weekLabel: { type: ControlType.String, title: "Week", defaultValue: "This Week" },
    monthLabel: { type: ControlType.String, title: "Month", defaultValue: "This Month" },
    fontFamily: { type: ControlType.String, title: "Font", defaultValue: "\"DM Sans\", sans-serif" },
    fontSize: { type: ControlType.Number, title: "Font Size", defaultValue: 14, min: 10, max: 24 },
    textColor: { type: ControlType.Color, title: "Text", defaultValue: "#18222D" },
    activeTextColor: { type: ControlType.Color, title: "Active Text", defaultValue: "#FFFFFF" },
    fill: { type: ControlType.Color, title: "Fill", defaultValue: "#FFFFFF" },
    activeFill: { type: ControlType.Color, title: "Active Fill", defaultValue: "#18222D" },
    borderColor: { type: ControlType.Color, title: "Border", defaultValue: "rgba(24, 34, 45, 0.14)" },
    hoverFill: { type: ControlType.Color, title: "Hover Fill", defaultValue: "#EAF7F7" },
    hoverTextColor: { type: ControlType.Color, title: "Hover Text", defaultValue: "#007FA8" },
    hoverBorderColor: { type: ControlType.Color, title: "Hover Border", defaultValue: "#007FA8" },
    gap: { type: ControlType.Number, title: "Gap", defaultValue: 10, min: 0, max: 40 },
})

// ---------- "Clear filters" chip ----------
//
// Shown next to the filters only while a filter is on (town, Featured, organizer
// or a date range). `from` and `view` aren't filters the visitor picks (`from`
// keeps Upcoming starting today; `view` is the Upcoming/Past tab), so they stay.

const FILTER_PARAMS = ["town", "featured", "organizer", "range", "to"]

function filtersActive() {
    if (typeof window === "undefined") return false
    const params = new URLSearchParams(window.location.search)
    return FILTER_PARAMS.some((key) => params.has(key))
}

function clearFiltersUrl() {
    const params = new URLSearchParams(window.location.search)
    for (const key of FILTER_PARAMS) params.delete(key)
    const qs = params.toString()
    return window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash
}

/** Hides the instance's own container too, so the hidden chip leaves no gap. */
function CollapseInstance() {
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

export function withClearFilters(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref) => {
        const [active, setActive] = useState(false)
        useEffect(() => {
            // Framer's filters update the URL without an event, so check it regularly
            const check = () => setActive(filtersActive())
            check()
            const timer = window.setInterval(check, 300)
            window.addEventListener("popstate", check)
            return () => {
                window.clearInterval(timer)
                window.removeEventListener("popstate", check)
            }
        }, [])
        if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
        if (!active) return <CollapseInstance />
        return (
            <Component
                ref={ref}
                {...props}
                onClick={() => {
                    applyUrl(clearFiltersUrl())
                    setActive(false)
                }}
            />
        )
    })
}
