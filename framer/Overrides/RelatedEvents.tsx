import { forwardRef, useEffect, useRef, type ComponentType } from "react"

// Event/Event Card "Date" setting. Instances placed directly on a page receive
// it as `date`; nested instances receive it by internal id.
const DATE_PROP = "Rvot3uPZY"

// Status settings (option ids) — cancelled events count as past
const ROW_STATUS = "h3IQWX3Hn" // Event/Calendar Row → "Status"
const ROW_CANCELLED = "WFQjhdtwm"
const CARD_STATUS = "K3sLHNLGN" // Event/Event Card → "Status"
const CARD_CANCELLED = "pIURi6du0"
function isCancelled(props: any, key: string, cancelledId: string): boolean {
    return [props.status, props[key]].some((v) => v === cancelledId || v === "Cancelled")
}

function lastSegment(path: string): string {
    const parts = path.split(/[?#]/)[0].split("/").filter(Boolean)
    return parts.length ? decodeURIComponent(parts[parts.length - 1]) : ""
}

// The CMS stores dates as UTC wall-clock time (an event on Oct 30 is
// 2026-10-30T00:00Z), so "today" starts at the visitor's calendar date in UTC.
function startOfToday(): number {
    const now = new Date()
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
}

/**
 * Apply to the Event Card inside "You might also like". Hides cards for past
 * events and for the event being viewed. If no cards are left, the whole
 * "You might also like" section is hidden.
 */
export function withRelatedEventCard(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref: any) => {
        const local = useRef<HTMLElement | null>(null)
        // Multi-day events count as upcoming until their last date ("BJitsZb7D" = Event Card → Last Date)
        const date = props.lastDate || props["BJitsZb7D"] || props.date || props[DATE_PROP]
        const cancelled = isCancelled(props, CARD_STATUS, CARD_CANCELLED)

        useEffect(() => {
            const card = local.current
            // Layer names on the event page (Framer renders them as data-framer-name)
            const list = card?.closest('[data-framer-name="Related Events List"]') as HTMLElement | null
            if (!card || !list) return
            // The list's direct child that holds this card
            let cell: HTMLElement = card
            while (cell.parentElement && cell.parentElement !== list) cell = cell.parentElement

            const time = date ? new Date(date).getTime() : NaN
            const isPast = !isNaN(time) && time < startOfToday()

            const link = card.closest("a") || cell.querySelector("a")
            const href = link?.getAttribute("href") || ""
            const isCurrent =
                !!href && lastSegment(new URL(href, window.location.href).pathname) === lastSegment(window.location.pathname)

            cell.style.display = isPast || isCurrent || cancelled ? "none" : ""

            // Hide the section when every card in the row is hidden
            const cells = Array.from(list.children) as HTMLElement[]
            const anyVisible = cells.some((c) => c.style.display !== "none" && c.getAttribute("data-framer-name") !== "Empty State")
            const section = list.closest('[data-framer-name="You Might Also Like"]') as HTMLElement | null
            if (section) section.style.display = anyVisible ? "" : "none"
        }, [date, cancelled])

        const setRef = (el: HTMLElement | null) => {
            local.current = el
            if (typeof ref === "function") ref(el)
            else if (ref) ref.current = el
        }

        return <Component {...props} ref={setRef} />
    })
}

// ---------- Organizer pages and /events: split event lists into Upcoming / Past ----------
//
// Organizer pages and the /events directory each have two lists of events. These
// overrides go on the Calendar Row in each list and hide rows on the wrong
// side of today; withOrganizerEvents (on the block holding both lists) then
// hides empty sections and shows "No events" when there are none at all.
// Layer names below are used to find things — keep them in sync with the page.
const CALENDAR_ROW_DATE = "Mun7SLdjv" // Event/Calendar Row → "Date"
const CALENDAR_ROW_LAST_DATE = "FUKflYqy1" // Event/Calendar Row → "Last Date" (multi-day events)
const EVENT_LIST = '[data-framer-name="Organizer Event List"], [data-framer-name="Event List"]'
const EVENT_SECTION = '[data-framer-name="Organizer Event Section"], [data-framer-name="Event Section"]'

function splitByDate(Component: ComponentType<any>, keepPast: boolean): ComponentType<any> {
    return forwardRef((props: any, ref: any) => {
        const local = useRef<HTMLElement | null>(null)
        // Multi-day events stay "upcoming" until their last date has ended
        const date = props.lastDate || props[CALENDAR_ROW_LAST_DATE] || props.date || props[CALENDAR_ROW_DATE]
        // Cancelled events move to the Past list whatever their date
        const cancelled = isCancelled(props, ROW_STATUS, ROW_CANCELLED)

        useEffect(() => {
            const row = local.current
            const list = row?.closest(EVENT_LIST) as HTMLElement | null
            if (!row || !list) return
            let cell: HTMLElement = row
            while (cell.parentElement && cell.parentElement !== list) cell = cell.parentElement

            const time = date ? new Date(date).getTime() : NaN
            const isPast = cancelled || (!isNaN(time) && time < startOfToday())
            cell.style.display = (cancelled || !isNaN(time)) && isPast === keepPast ? "" : "none"
        }, [date, cancelled])

        const setRef = (el: HTMLElement | null) => {
            local.current = el
            if (typeof ref === "function") ref(el)
            else if (ref) ref.current = el
        }

        return <Component {...props} ref={setRef} />
    })
}

/** Calendar Row in an "Upcoming events" list: hides past events. */
export function withUpcomingEventRow(Component: ComponentType<any>): ComponentType<any> {
    return splitByDate(Component, false)
}

/** Calendar Row in a "Past events" list: hides upcoming events. */
export function withPastEventRow(Component: ComponentType<any>): ComponentType<any> {
    return splitByDate(Component, true)
}

/**
 * The block holding both lists (organizer pages, /events): hides a section whose list
 * has no visible rows, and shows "No Events Message" only when both are empty.
 */
export function withOrganizerEvents(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref: any) => {
        const local = useRef<HTMLElement | null>(null)

        useEffect(() => {
            const block = local.current
            if (!block) return
            const update = () => {
                let total = 0
                block.querySelectorAll<HTMLElement>(EVENT_SECTION).forEach((section) => {
                    const list = section.querySelector(EVENT_LIST)
                    const rows = list
                        ? (Array.from(list.children) as HTMLElement[]).filter(
                              (c) => c.style.display !== "none" && c.getAttribute("data-framer-name") !== "Empty State"
                          ).length
                        : 0
                    if (section.style.display !== (rows ? "" : "none")) section.style.display = rows ? "" : "none"
                    total += rows
                })
                const message = block.querySelector<HTMLElement>('[data-framer-name="No Events Message"]')
                if (message && message.style.display !== (total ? "none" : "")) message.style.display = total ? "none" : ""
            }
            update()
            const observer = new MutationObserver(update)
            observer.observe(block, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] })
            return () => observer.disconnect()
        }, [])

        const setRef = (el: HTMLElement | null) => {
            local.current = el
            if (typeof ref === "function") ref(el)
            else if (ref) ref.current = el
        }

        return <Component {...props} ref={setRef} />
    })
}
