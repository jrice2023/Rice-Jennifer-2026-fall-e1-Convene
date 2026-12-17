import { forwardRef, useEffect, useRef, useState, type ComponentType, type CSSProperties, type FormEvent, type MouseEvent } from "react"
import { createPortal } from "react-dom"
import { addPropertyControls, ControlType, RenderTarget } from "framer"

/**
 * Convene accounts + saved events, backed by Convex (project convene-saved-events).
 * Everything lives in this one file so all pieces share the same session:
 *  - default export: Account Button (sign in / create account / sign out)
 *  - withSaveEvent: override for the Save Button component
 *  - withOnlySaved, withShowWhenSignedOut, withShowWhenNoSaves, withOpenSignIn: /saved page overrides
 *  - with(Upcoming|Past)Tab, withShowWhenHasSaves, withShowWhenNo(Upcoming|Past): Upcoming / Past toggle on /saved
 *  - withEventStatus: Changed / Cancelled on Calendar Rows (also used inside withOnlySaved and MultiDay's withSeriesInRange)
 */



const CONVEX_URL = "https://wooden-pelican-55.convex.cloud"

const TOKEN_KEY = "convene:auth:token"
const REFRESH_KEY = "convene:auth:refresh"
const LOCAL_SAVES_KEY = "convene:saved-events" // saves made before signing in
const CHANGE_EVENT = "convene:session-change"
const OPEN_SIGN_IN_EVENT = "convene:open-sign-in"

type User = { email: string | null; firstName?: string | null; lastName?: string | null; username?: string | null; isAdmin?: boolean }
type SignUpProfile = { firstName: string; lastName: string; username: string; marketingOptIn: boolean }
type State = { ready: boolean; user: User | null; saved: string[] }

let state: State = { ready: false, user: null, saved: [] }
let started = false

function setState(patch: Partial<State>) {
    state = { ...state, ...patch }
    window.dispatchEvent(new Event(CHANGE_EVENT))
}

function storageGet(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

function storageSet(key: string, value: string | null) {
    try {
        if (value === null) localStorage.removeItem(key)
        else localStorage.setItem(key, value)
    } catch {}
}

async function call(kind: "query" | "mutation" | "action", path: string, args: object = {}) {
    const token = storageGet(TOKEN_KEY)
    const res = await fetch(`${CONVEX_URL}/api/${kind}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ path, args, format: "json" }),
    })
    const body = await res.json()
    if (body.status !== "success") throw new Error(body.errorMessage || "Request failed")
    return body.value
}

function storeTokens(tokens: { token: string; refreshToken: string } | null) {
    storageSet(TOKEN_KEY, tokens ? tokens.token : null)
    storageSet(REFRESH_KEY, tokens ? tokens.refreshToken : null)
}

/** Get a fresh access token from the refresh token (sessions last 30 days). */
async function refreshSession(): Promise<boolean> {
    const refreshToken = storageGet(REFRESH_KEY)
    if (!refreshToken) return false
    try {
        const result = await call("action", "auth:signIn", { refreshToken })
        storeTokens(result.tokens ?? null)
        return !!result.tokens
    } catch {
        storeTokens(null)
        return false
    }
}

/** Copy any saves made while signed out into the account. */
async function mergeLocalSaves() {
    let local: string[] = []
    try {
        local = JSON.parse(storageGet(LOCAL_SAVES_KEY) || "[]")
    } catch {}
    for (const slug of local) {
        await call("mutation", "savedEvents:setSaved", { eventSlug: slug, saved: true }).catch(() => {})
    }
    storageSet(LOCAL_SAVES_KEY, null)
}

async function loadAccount() {
    const user = await call("query", "users:me").catch(() => null)
    const saved = user ? await call("query", "savedEvents:listMine").catch(() => []) : []
    setState({ ready: true, user, saved })
}

/** Runs once per page load: restores the session if the visitor was signed in. */
function start() {
    if (started || typeof window === "undefined") return
    started = true
    refreshSession().then(loadAccount)
    // Keep tokens fresh while the page is open (access tokens last 1 hour)
    window.setInterval(() => {
        if (state.user) refreshSession()
    }, 45 * 60 * 1000)
}

async function signIn(email: string, password: string, flow: "signIn" | "signUp", profile?: SignUpProfile) {
    const result = await call("action", "auth:signIn", {
        provider: "password",
        params: { email, password, flow, ...(flow === "signUp" ? profile : {}) },
    })
    if (!result.tokens) throw new Error("Sign in failed")
    storeTokens(result.tokens)
    await mergeLocalSaves()
    await loadAccount()
}

/** Email a one-time password reset code (Convex Auth "reset" flow). */
async function requestPasswordReset(email: string) {
    await call("action", "auth:signIn", { provider: "password", params: { email, flow: "reset" } })
}

/** Check the emailed code, set the new password and sign in. */
async function resetPassword(email: string, code: string, newPassword: string) {
    const result = await call("action", "auth:signIn", {
        provider: "password",
        params: { email, code, newPassword, flow: "reset-verification" },
    })
    if (!result.tokens) throw new Error("Reset failed")
    storeTokens(result.tokens)
    await mergeLocalSaves()
    await loadAccount()
}

async function signOut() {
    await call("action", "auth:signOut").catch(() => {})
    storeTokens(null)
    setState({ user: null, saved: [] })
}

/** Save or unsave an event. Signed-out visitors are asked to sign in. */
async function toggleSaved(slug: string) {
    if (!slug) return
    if (!state.user) {
        openSignIn()
        return
    }
    const saved = !state.saved.includes(slug)
    // Update the heart immediately, then confirm with Convex
    const previous = state.saved
    setState({ saved: saved ? [...previous, slug] : previous.filter((s) => s !== slug) })
    try {
        await call("mutation", "savedEvents:setSaved", { eventSlug: slug, saved })
    } catch {
        setState({ saved: previous })
    }
}

function openSignIn() {
    window.dispatchEvent(new Event(OPEN_SIGN_IN_EVENT))
}

function onOpenSignIn(listener: () => void) {
    window.addEventListener(OPEN_SIGN_IN_EVENT, listener)
    return () => window.removeEventListener(OPEN_SIGN_IN_EVENT, listener)
}

/** React hook: current user + saved slugs, kept in sync across the page. */
function useConveneSession(): State {
    const [snapshot, setSnapshot] = useState<State>(state)
    useEffect(() => {
        const sync = () => setSnapshot(state)
        window.addEventListener(CHANGE_EVENT, sync)
        start()
        sync()
        return () => window.removeEventListener(CHANGE_EVENT, sync)
    }, [])
    return snapshot
}

// Shared with Convex/EventSubmissions.tsx (submission form and admin review page)
export { call as convexCall, useConveneSession, openSignIn }

// ---------- Overrides ----------

// Framer passes component settings to overrides by name ("slug") when the instance
// sits directly on a page, and by internal id when it is nested inside another component.
const SAVE_BUTTON_SLUG = "BCIqEBcio" // Buttons/Save Button → "Slug"
const SAVE_VARIANT_DEFAULT = "TvVeeIWSb"
const SAVE_VARIANT_SAVED = "LtnbFsVEp"
const CALENDAR_ROW_SLUG = "kBg21nk8y" // Event/Calendar Row → "Slug"

// Top-level pages that are not event pages (event pages live at /<slug>)
const NON_EVENT_PAGES = ["saved", "submit-event", "events", "organizers"]

/** Slug of the event detail page being viewed (/<slug>, or the older /events/<slug>), or "". */
function currentEventSlug(): string {
    if (typeof window === "undefined") return ""
    const parts = window.location.pathname.split("/").filter(Boolean).map(decodeURIComponent)
    if (parts[0] === "events" && parts[1]) return parts[1]
    return parts.length === 1 && !NON_EVENT_PAGES.includes(parts[0]) ? parts[0] : ""
}

function saveButton(Component: ComponentType<any>, getSlug: (props: any) => string): ComponentType<any> {
    return forwardRef((props: any, ref) => {
        const { saved } = useConveneSession()
        const slug = getSlug(props)
        const isSaved = !!slug && saved.includes(slug)

        const onClick = (event: MouseEvent) => {
            // Don't trigger the row's own click/link
            event.preventDefault()
            event.stopPropagation()
            toggleSaved(slug)
        }

        return (
            <Component
                ref={ref}
                {...props}
                variant={isSaved ? SAVE_VARIANT_SAVED : SAVE_VARIANT_DEFAULT}
                onClick={onClick}
            />
        )
    })
}

/** Save Button: shows Saved for the signed-in user's saves; asks signed-out visitors to sign in. */
export function withSaveEvent(Component: ComponentType<any>): ComponentType<any> {
    return saveButton(Component, (props) => props.slug || props[SAVE_BUTTON_SLUG] || "")
}

/** Save Button on an event page: saves the event shown on that page. */
export function withSaveCurrentEvent(Component: ComponentType<any>): ComponentType<any> {
    return saveButton(Component, () => currentEventSlug())
}

// ---------- Event status on Calendar Rows (Changed / Cancelled) ----------
//
// The row's Status setting comes from the CMS (Scheduled / Changed / Cancelled)
// and picks the Status Pill variant on the canvas. This adds the per-person
// part: a saved event whose details changed after it was saved reads "Changed"
// (same changes as the notifications bell). Cancelled from the CMS always wins.
const ROW_STATUS = "h3IQWX3Hn" // Event/Calendar Row → "Status" (option)
const STATUS_CASES: Record<string, string> = { Scheduled: "LfLf_52r8", Changed: "nMNolIWr0", Cancelled: "WFQjhdtwm" }
/** The row's Status arrives as an option id (or its name); return the name. */
function statusName(value: unknown): string {
    if (typeof value !== "string" || !value) return "Scheduled"
    if (STATUS_CASES[value]) return value
    return Object.keys(STATUS_CASES).find((name) => STATUS_CASES[name] === value) ?? "Scheduled"
}
const STATUS_EVENT = "convene:event-status"
let changedSlugs: Set<string> | null = null
let changedFor = ""
let changedLoading = false

function loadChangedSlugs(userKey: string) {
    if (changedFor === userKey && (changedSlugs || changedLoading)) return
    changedFor = userKey
    changedSlugs = null
    changedLoading = true
    call("query", "notifications:list")
        .then((r: any) => {
            if (changedFor !== userKey) return
            const items: { slug: string; kind: string }[] = r?.items ?? []
            changedSlugs = new Set(items.filter((i) => i.kind === "updated").map((i) => i.slug))
        })
        .catch(() => {
            if (changedFor === userKey) changedSlugs = new Set()
        })
        .finally(() => {
            changedLoading = false
            window.dispatchEvent(new Event(STATUS_EVENT))
        })
}

function useEventStatus(slug: string, cmsStatus: unknown): string {
    const { ready, user } = useConveneSession()
    const [, rerender] = useState(0)
    useEffect(() => {
        const sync = () => rerender((n) => n + 1)
        window.addEventListener(STATUS_EVENT, sync)
        return () => window.removeEventListener(STATUS_EVENT, sync)
    }, [])
    const userKey = user ? user.email || user.username || "signed-in" : ""
    useEffect(() => {
        if (ready && userKey) loadChangedSlugs(userKey)
    }, [ready, userKey])
    const fromCms = statusName(cmsStatus)
    if (fromCms === "Cancelled") return "Cancelled"
    if (userKey && changedFor === userKey && slug && changedSlugs?.has(slug)) return "Changed"
    return fromCms
}

/** Calendar Row: sets Status (and so the Status Pill variant) from the CMS plus the visitor's saved-event changes. */
export function withEventStatus(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref) => {
        const slug: string = props.slug || props[CALENDAR_ROW_SLUG] || ""
        const status = useEventStatus(slug, props.status ?? props[ROW_STATUS])
        if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
        const id = STATUS_CASES[status]
        return <Component ref={ref} {...props} status={id} {...{ [ROW_STATUS]: id }} />
    })
}

// ---------- Upcoming / Past toggle on /saved ----------
//
// Saved slugs come from Convex, dates come from the CMS, so each Calendar Row on
// /saved reports its event's date here and the toggle, counts and empty
// messages are worked out from that.
type SavedTab = "upcoming" | "past"
const SAVED_TAB_EVENT = "convene:saved-tab"
const SAVED_EVENTS_LIST = "Saved Events List"
const CALENDAR_ROW_PAST = "J83jNNXr5" // Event/Calendar Row → "Past" variant
let savedTab: SavedTab = "upcoming"
const eventTimes = new Map<string, { start: number; end: number; cancelled?: boolean }>()
let notifyTimer = 0

function notifySavedTab() {
    if (notifyTimer) return
    notifyTimer = window.setTimeout(() => {
        notifyTimer = 0
        window.dispatchEvent(new Event(SAVED_TAB_EVENT))
    }, 0)
}

function setSavedTab(tab: SavedTab) {
    savedTab = tab
    notifySavedTab()
}

function toTime(value: any): number {
    return value ? new Date(value).getTime() : NaN
}

/** CMS dates are UTC wall-clock, so "today" starts at midnight UTC of the visitor's date. */
function isPastEvent(times: { start: number; end: number; cancelled?: boolean }): boolean {
    if (times.cancelled) return true // cancelled events live in the Past tab
    const now = new Date()
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
    return (isNaN(times.end) ? times.start : times.end) < today
}

function useSavedTab() {
    const session = useConveneSession()
    const [, rerender] = useState(0)
    useEffect(() => {
        const sync = () => rerender((n) => n + 1)
        window.addEventListener(SAVED_TAB_EVENT, sync)
        return () => window.removeEventListener(SAVED_TAB_EVENT, sync)
    }, [])
    const counts = { upcoming: 0, past: 0 }
    for (const slug of session.saved) {
        const times = eventTimes.get(slug)
        if (times) counts[isPastEvent(times) ? "past" : "upcoming"]++
    }
    // Rows report their dates just after the first render
    const loaded = eventTimes.size > 0
    return { session, tab: savedTab, counts, loaded }
}

/**
 * Calendar Row on /saved: only renders events the user has saved, in the
 * selected tab. Past events use the Past style, most recent first.
 */
export function withOnlySaved(Component: ComponentType<any>): ComponentType<any> {
    // Cancelled saved events stay listed and read "Cancelled" instead of disappearing
    const Row = withEventStatus(Component)
    return forwardRef((props: any, ref) => {
        const { session, tab } = useSavedTab()
        const wrapper = useRef<HTMLDivElement | null>(null)
        const slug: string = props.slug || props[CALENDAR_ROW_SLUG] || ""
        // Multi-day events count as upcoming until their last date ("FUKflYqy1" = Calendar Row → Last Date)
        const times = {
            start: toTime(props.date),
            end: toTime(props.lastDate || props["FUKflYqy1"] || props.end),
            cancelled: statusName(props.status ?? props[ROW_STATUS]) === "Cancelled",
        }
        const past = isPastEvent(times)
        const show = session.saved.includes(slug) && (tab === "past") === past

        useEffect(() => {
            const known = eventTimes.get(slug)
            if (!slug || isNaN(times.start) || (known && known.start === times.start && known.end === times.end && known.cancelled === times.cancelled))
                return
            eventTimes.set(slug, times)
            notifySavedTab()
        }, [slug, times.start, times.end, times.cancelled])

        useEffect(() => {
            // The list is sorted oldest first; flip the order for past events
            const list = wrapper.current?.closest(`[data-framer-name="${SAVED_EVENTS_LIST}"]`)
            let cell = wrapper.current as HTMLElement | null
            while (cell && cell.parentElement !== list) cell = cell.parentElement
            if (cell) cell.style.order = show && past ? String(-Math.floor(times.start / 60000)) : ""
        })

        if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
        if (!show) return null
        return (
            <div ref={wrapper} style={{ width: "100%", paddingBottom: 12 }}>
                <Row ref={ref} {...props} variant={past ? CALENDAR_ROW_PAST : props.variant} />
            </div>
        )
    })
}

// Buttons/Chip ids: settings and variants arrive keyed by internal id when nested
const CHIP_LABEL = "zXQf7x1qP"
const CHIP_DEFAULT = "rlVjiCGf0"
const CHIP_ACTIVE = "hCe0DUn88"

/** A Buttons/Chip tab: Active when selected, labelled with its count, e.g. "Upcoming (3)". */
function savedTabChip(tab: SavedTab, label: string) {
    return (Component: ComponentType<any>): ComponentType<any> =>
        forwardRef((props: any, ref) => {
            const { tab: current, counts, loaded } = useSavedTab()
            if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
            const text = loaded ? `${label} (${counts[tab]})` : label
            return (
                <Component
                    ref={ref}
                    {...props}
                    label={text}
                    {...{ [CHIP_LABEL]: text }}
                    variant={current === tab ? CHIP_ACTIVE : CHIP_DEFAULT}
                    onClick={() => setSavedTab(tab)}
                />
            )
        })
}

export function withUpcomingTab(Component: ComponentType<any>): ComponentType<any> {
    return savedTabChip("upcoming", "Upcoming")(Component)
}
export function withPastTab(Component: ComponentType<any>): ComponentType<any> {
    return savedTabChip("past", "Past")(Component)
}

/**
 * Stands in for a hidden component instance. Framer keeps the instance's
 * container in the page stack, which would leave an empty gap, so hide it too.
 */
function CollapseContainer() {
    const marker = useRef<HTMLSpanElement | null>(null)
    useEffect(() => {
        const container = marker.current?.parentElement
        // Only a component instance's own container (plain frames have no container)
        if (!container || container.children.length !== 1) return
        const previous = container.style.display
        container.style.display = "none"
        return () => {
            container.style.display = previous
        }
    }, [])
    return <span ref={marker} style={{ display: "none" }} />
}

/** Shows a layer on /saved when the test passes (always shown on the canvas). */
function showWhenSaved(test: (info: ReturnType<typeof useSavedTab>) => boolean) {
    return (Component: ComponentType<any>): ComponentType<any> =>
        forwardRef((props: any, ref) => {
            const info = useSavedTab()
            if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
            return info.session.ready && test(info) ? <Component ref={ref} {...props} /> : <CollapseContainer />
        })
}

const hasSaves = (i: ReturnType<typeof useSavedTab>) => i.counts.upcoming + i.counts.past > 0

/** The Upcoming / Past toggle: shown once the user has saved events. */
export function withShowWhenHasSaves(Component: ComponentType<any>): ComponentType<any> {
    return showWhenSaved((i) => !!i.session.user && hasSaves(i))(Component)
}

/** Message for an empty Upcoming tab. */
export function withShowWhenNoUpcoming(Component: ComponentType<any>): ComponentType<any> {
    return showWhenSaved((i) => !!i.session.user && hasSaves(i) && i.tab === "upcoming" && i.counts.upcoming === 0)(Component)
}

/** Message for an empty Past tab. */
export function withShowWhenNoPast(Component: ComponentType<any>): ComponentType<any> {
    return showWhenSaved((i) => !!i.session.user && hasSaves(i) && i.tab === "past" && i.counts.past === 0)(Component)
}

function showWhen(test: (s: State) => boolean) {
    return (Component: ComponentType<any>): ComponentType<any> =>
        forwardRef((props: any, ref) => {
            const session = useConveneSession()
            if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
            return session.ready && test(session) ? <Component ref={ref} {...props} /> : <CollapseContainer />
        })
}

// ---------- "You may also like" on /saved ----------
//
// Framer list filters can't see which events a visitor saved (that comes from
// Convex at runtime), so /saved renders a hidden "Tag Index" list of every
// event's slug + tag slugs, and the cards below match against it here.
// These layer names on /saved are used to find things — keep them in sync.
const TAG_INDEX_ITEM = "Tag Index Item"
const INDEX_SLUG = "Index Slug"
const INDEX_TAG = "Index Tag"
const SUGGESTIONS_LIST = "Suggested Events List"
const SUGGESTIONS_SECTION = "Suggestions Section"
const MAX_SUGGESTIONS = 8
const EVENT_CARD_DATE = "Rvot3uPZY" // Event/Event Card → "Date"

function readTagIndex(): Map<string, Set<string>> {
    const index = new Map<string, Set<string>>()
    document.querySelectorAll(`[data-framer-name="${TAG_INDEX_ITEM}"]`).forEach((item) => {
        const slug = item.querySelector(`[data-framer-name="${INDEX_SLUG}"]`)?.textContent?.trim()
        if (!slug) return
        const tags = new Set<string>()
        item.querySelectorAll(`[data-framer-name="${INDEX_TAG}"]`).forEach((t) => {
            const tag = t.textContent?.trim()
            if (tag) tags.add(tag)
        })
        index.set(slug, tags)
    })
    return index
}

function slugFromHref(href: string): string {
    const parts = new URL(href, window.location.href).pathname.split("/").filter(Boolean)
    return parts.length ? decodeURIComponent(parts[parts.length - 1]) : ""
}

/** Shows the first MAX_SUGGESTIONS matching cells and hides the section when none match. */
function layoutSuggestions(list: HTMLElement) {
    let shown = 0
    for (const cell of Array.from(list.children) as HTMLElement[]) {
        const show = cell.dataset.match === "1" && shown < MAX_SUGGESTIONS
        cell.style.display = show ? "" : "none"
        if (show) shown++
    }
    const section = list.closest(`[data-framer-name="${SUGGESTIONS_SECTION}"]`) as HTMLElement | null
    if (section) section.style.display = shown > 0 ? "" : "none"
}

/** The hidden "Tag Index" list on /saved: rendered for its data, never shown. */
export function withHiddenTagIndex(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref) => {
        if (RenderTarget.current() === RenderTarget.canvas) return <Component ref={ref} {...props} />
        return (
            <div aria-hidden="true" style={{ display: "none" }}>
                <Component ref={ref} {...props} />
            </div>
        )
    })
}

/**
 * Event Card in "You may also like" on /saved: shows upcoming events that share
 * a tag with any of the visitor's saved events, excluding ones already saved.
 */
export function withSuggestedEventCard(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref: any) => {
        const { ready, user, saved } = useConveneSession()
        const local = useRef<HTMLElement | null>(null)
        // Multi-day events: hidden only after their last date ("BJitsZb7D" = Event Card → Last Date)
        const date = props.lastDate || props["BJitsZb7D"] || props.date || props[EVENT_CARD_DATE]
        // "K3sLHNLGN" = Event Card → Status; "pIURi6du0" = Cancelled
        const cancelled = [props.status, props["K3sLHNLGN"]].some((v) => v === "pIURi6du0" || v === "Cancelled")

        useEffect(() => {
            if (RenderTarget.current() === RenderTarget.canvas) return
            const card = local.current
            const list = card?.closest(`[data-framer-name="${SUGGESTIONS_LIST}"]`) as HTMLElement | null
            if (!card || !list) return
            let cell: HTMLElement = card
            while (cell.parentElement && cell.parentElement !== list) cell = cell.parentElement

            const link = card.closest("a") || cell.querySelector("a")
            const slug = link?.getAttribute("href") ? slugFromHref(link.getAttribute("href")!) : ""
            const time = date ? new Date(date).getTime() : NaN
            const now = new Date()
            const upcoming = !isNaN(time) && time >= Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())

            let match = false
            if (ready && user && slug && upcoming && !cancelled && !saved.includes(slug)) {
                const index = readTagIndex()
                const mine = index.get(slug)
                if (mine) {
                    for (const s of saved) {
                        const theirs = index.get(s)
                        if (theirs && [...theirs].some((t) => mine.has(t))) {
                            match = true
                            break
                        }
                    }
                }
            }
            cell.dataset.match = match ? "1" : "0"
            layoutSuggestions(list)
        }, [ready, user, saved, date, cancelled])

        const setRef = (el: HTMLElement | null) => {
            local.current = el
            if (typeof ref === "function") ref(el)
            else if (ref) ref.current = el
        }

        return <Component {...props} ref={setRef} />
    })
}

const MESSAGE_BUTTON_CLICK = "Op87nj2OP" // Cards/Message → "Button Click"

/** Message shown on /saved when nobody is signed in. */
export function withShowWhenSignedOut(Component: ComponentType<any>): ComponentType<any> {
    // The Cards/Message button opens the sign-in window ("Button Click" may arrive by name or internal id)
    const WithSignIn = forwardRef((props: any, ref) => (
        <Component ref={ref} {...props} onButtonClick={openSignIn} {...{ [MESSAGE_BUTTON_CLICK]: openSignIn }} />
    ))
    return showWhen((s) => !s.user)(WithSignIn)
}

const MESSAGE_BODY = "bVNjaqD6n" // Cards/Message → "Body"

/** Admin card on /saved: only admins see it, with the number of events waiting for review. */
export function withShowWhenAdmin(Component: ComponentType<any>): ComponentType<any> {
    const WithCount = forwardRef((props: any, ref) => {
        const [pending, setPending] = useState<number | null>(null)
        useEffect(() => {
            call("query", "submissions:pendingCount").then(setPending, () => setPending(null))
        }, [])
        if (pending === null) return <Component ref={ref} {...props} />
        const body =
            pending === 0
                ? "No events are waiting for review right now."
                : `${pending} ${pending === 1 ? "event is" : "events are"} waiting for review.`
        return <Component ref={ref} {...props} body={body} {...{ [MESSAGE_BODY]: body }} />
    })
    return showWhen((s) => !!s.user?.isAdmin)(WithCount)
}

/** Message shown on /saved when the user has no saved events yet. */
export function withShowWhenNoSaves(Component: ComponentType<any>): ComponentType<any> {
    // Also covers saves of events that are no longer in the CMS
    return showWhenSaved((i) => !!i.session.user && (i.session.saved.length === 0 || (i.loaded && !hasSaves(i))))(Component)
}

/** Any button/frame that should open the sign-in window. */
export function withOpenSignIn(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref) => (
        <Component
            ref={ref}
            {...props}
            onClick={(event: MouseEvent) => {
                event.preventDefault()
                openSignIn()
            }}
        />
    ))
}

// ---------- Account Button ----------

const INK = "var(--token-766c7b20-3a7a-431a-bb58-dce3789d11e9, #12334B)" // Brand/Deep Ocean
const SLATE = "var(--token-331fe234-a4d3-43b9-b5b5-4d091d2f2a82, #4F6676)" // Text/Secondary
const BLUE = "var(--token-f3f67ece-e2d9-4ae0-aa5e-632989d72bbc, #007FA8)" // Brand/Coastal Blue
const CORAL = "var(--token-6971725f-0d41-4d3f-b4a4-80850efb950b, #F06A5A)" // Brand/Coral
const BORDER = "var(--token-d374ee71-46a4-4f76-8a28-4dd1b609e0e9, rgba(18, 51, 75, 0.16))" // Border/Strong
const SAND = "var(--token-f2b63bc9-cffd-4037-bf7f-4aac97e4920f, #EAF7F7)" // Surface/Sea Foam
const SANS = '"Plus Jakarta Sans", sans-serif'
const SERIF = '"Plus Jakarta Sans", sans-serif' // headings

const pill: CSSProperties = {
    height: 38,
    padding: "0 18px",
    borderRadius: 999,
    fontFamily: SANS,
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    whiteSpace: "nowrap",
}

const input: CSSProperties = {
    height: 44,
    padding: "0 14px",
    borderRadius: 12,
    border: `1px solid ${BORDER}`,
    fontFamily: SANS,
    fontSize: 15,
    color: INK,
    outline: "none",
    width: "100%",
    boxSizing: "border-box",
}

type Flow = "signIn" | "signUp" | "forgot" | "reset"

const TITLES: Record<Flow, string> = { signIn: "Sign in", signUp: "Create account", forgot: "Reset your password", reset: "Choose a new password" }
const SUBMIT_LABELS: Record<Flow, string> = { signIn: "Sign in", signUp: "Create account", forgot: "Email me a code", reset: "Set new password" }

function friendlyError(message: string, flow: Flow) {
    // Sign-up validation messages from Convex are already written for visitors
    const serverMessage = message.match(/(?:Uncaught Error: )?((?:First name|Last name|Username|Email) [^\n]*?(?:required|fewer|underscores)\.|That username is already taken\.)/)
    if (serverMessage) return serverMessage[1]
    if (/Invalid password/.test(message)) return "Use a password with at least 8 characters."
    if (/TooManyFailedAttempts|rate/i.test(message)) return "Too many attempts. Please wait a few minutes."
    if (flow === "reset") return "That code is incorrect or has expired. Check the email or send a new code."
    if (flow === "forgot") return "We couldn't send the email right now. Please try again later."
    if (/InvalidSecret|InvalidAccountId/.test(message)) return "Email or password is incorrect."
    if (/already exists/.test(message)) return "An account with this email already exists. Try signing in."
    return flow === "signUp" ? "Couldn't create your account. Please try again." : "Couldn't sign you in. Please try again."
}

/** Eye icon for the password toggle; crossed out while the password is visible. */
function EyeIcon({ crossed }: { crossed: boolean }) {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {crossed ? (
                <>
                    <path d="M10.7 5.1A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1" />
                    <path d="M6.6 6.6A17.4 17.4 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6" />
                    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
                    <path d="M2 2l20 20" />
                </>
            ) : (
                <>
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
                    <circle cx="12" cy="12" r="3" />
                </>
            )}
        </svg>
    )
}

function SignInDialog({ onClose }: { onClose: () => void }) {
    const [flow, setFlow] = useState<Flow>("signIn")
    const [email, setEmail] = useState("")
    const [password, setPassword] = useState("")
    const [code, setCode] = useState("")
    const [showPassword, setShowPassword] = useState(false)
    const [firstName, setFirstName] = useState("")
    const [lastName, setLastName] = useState("")
    const [username, setUsername] = useState("")
    const [marketingOptIn, setMarketingOptIn] = useState(false)
    const [notice, setNotice] = useState("")
    const [error, setError] = useState("")
    const [busy, setBusy] = useState(false)

    const go = (next: Flow) => {
        setFlow(next)
        setError("")
        setNotice("")
        setPassword("")
        setCode("")
        setShowPassword(false)
    }

    // Sends the reset code. Unknown emails get the same message as real ones,
    // so the form can't be used to find out who has an account.
    const sendCode = async (address: string) => {
        try {
            await requestPasswordReset(address)
        } catch (e: any) {
            if (!/InvalidAccountId/.test(String(e?.message || e))) throw e
        }
        go("reset")
        setNotice(`If an account exists for ${address}, we've emailed it an 8-digit code. It expires in 15 minutes.`)
    }

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose()
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [onClose])

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        setError("")
        setBusy(true)
        const address = email.trim().toLowerCase()
        try {
            if (flow === "forgot") {
                await sendCode(address)
                return
            }
            if (flow === "reset") await resetPassword(address, code.trim(), password)
            else if (flow === "signUp")
                await signIn(address, password, "signUp", {
                    firstName: firstName.trim(),
                    lastName: lastName.trim(),
                    username: username.trim().toLowerCase(),
                    marketingOptIn,
                })
            else await signIn(address, password, "signIn")
            onClose()
        } catch (e: any) {
            setError(friendlyError(String(e?.message || e), flow))
        } finally {
            setBusy(false)
        }
    }

    return createPortal(
        <div
            onClick={onClose}
            style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(24, 34, 45, 0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
        >
            <form
                onClick={(e) => e.stopPropagation()}
                onSubmit={submit}
                role="dialog"
                aria-modal="true"
                aria-label={TITLES[flow]}
                style={{ width: "100%", maxWidth: 400, background: "#FFFFFF", borderRadius: 18, padding: 28, display: "flex", flexDirection: "column", gap: 14, boxShadow: "0px 20px 50px rgba(24, 34, 45, 0.25)", fontFamily: SANS, color: INK }}
            >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                    <div style={{ fontFamily: SERIF, fontSize: 24, fontWeight: 800, lineHeight: 1.1 }}>
                        {TITLES[flow]}
                    </div>
                    <button type="button" onClick={onClose} aria-label="Close" style={{ border: "none", background: "none", fontSize: 22, lineHeight: 1, cursor: "pointer", color: SLATE }}>
                        ×
                    </button>
                </div>
                <div style={{ fontSize: 14, color: SLATE, lineHeight: 1.5 }}>
                    {flow === "forgot"
                        ? "Enter the email you signed up with and we'll send you a code to reset your password."
                        : flow === "reset"
                          ? notice
                          : "Save events and see them on any device."}
                </div>
                {flow === "signUp" && (
                    <>
                        <div style={{ display: "flex", gap: 10 }}>
                            <input style={input} required maxLength={50} autoComplete="given-name" placeholder="First name" aria-label="First name" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
                            <input style={input} required maxLength={50} autoComplete="family-name" placeholder="Last name" aria-label="Last name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
                        </div>
                        <input
                            style={input}
                            required
                            minLength={3}
                            maxLength={20}
                            pattern="[A-Za-z0-9_]{3,20}"
                            title="3–20 characters: letters, numbers or underscores"
                            autoComplete="username"
                            autoCapitalize="none"
                            spellCheck={false}
                            placeholder="Username"
                            aria-label="Username"
                            value={username}
                            onChange={(e) => setUsername(e.target.value.replace(/\s/g, ""))}
                        />
                    </>
                )}
                {flow !== "reset" && (
                    <input style={input} type="email" required autoComplete="email" placeholder={flow === "signUp" ? "Email address" : "Email"} aria-label="Email address" value={email} onChange={(e) => setEmail(e.target.value)} />
                )}
                {flow === "reset" && (
                    <input
                        style={input}
                        required
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{8}"
                        maxLength={8}
                        placeholder="8-digit code"
                        value={code}
                        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                    />
                )}
                {flow !== "forgot" && (
                    <div style={{ position: "relative" }}>
                        <input
                            style={{ ...input, paddingRight: 48 }}
                            type={showPassword ? "text" : "password"}
                            required
                            minLength={8}
                            autoComplete={flow === "signIn" ? "current-password" : "new-password"}
                            placeholder={flow === "signUp" ? "Password (8+ characters)" : flow === "reset" ? "New password (8+ characters)" : "Password"}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                        />
                        <button
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            aria-label={showPassword ? "Hide password" : "Show password"}
                            aria-pressed={showPassword}
                            style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", width: 36, height: 36, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", border: "none", borderRadius: 999, background: "transparent", cursor: "pointer", color: SLATE }}
                        >
                            <EyeIcon crossed={showPassword} />
                        </button>
                    </div>
                )}
                {flow === "signIn" && (
                    <button
                        type="button"
                        onClick={() => go("forgot")}
                        style={{ alignSelf: "flex-end", marginTop: -6, border: "none", background: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: SLATE, textDecoration: "underline" }}
                    >
                        Forgot password?
                    </button>
                )}
                {flow === "signUp" && (
                    <>
                        <label style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 14, lineHeight: 1.4, color: INK, cursor: "pointer" }}>
                            <input
                                type="checkbox"
                                checked={marketingOptIn}
                                onChange={(e) => setMarketingOptIn(e.target.checked)}
                                style={{ width: 18, height: 18, margin: "1px 0 0", accentColor: INK, flexShrink: 0, cursor: "pointer" }}
                            />
                            Send me updates about Cape Cod events.
                        </label>
                    </>
                )}
                {error && <div role="alert" style={{ fontSize: 13, color: CORAL }}>{error}</div>}
                <button type="submit" disabled={busy} style={{ ...pill, height: 44, justifyContent: "center", border: "none", background: BLUE, color: "#FFFFFF", opacity: busy ? 0.6 : 1 }}>
                    {busy ? "Please wait…" : SUBMIT_LABELS[flow]}
                </button>
                {flow === "signUp" && (
                    <div style={{ marginTop: -4, fontSize: 12, lineHeight: 1.5, color: SLATE, textAlign: "center" }}>
                        By creating an account, you agree to our Terms of Service and Privacy Policy.
                    </div>
                )}
                {flow === "reset" && (
                    <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                            setError("")
                            setBusy(true)
                            try {
                                await sendCode(email.trim().toLowerCase())
                            } catch (e: any) {
                                setError(friendlyError(String(e?.message || e), "forgot"))
                            } finally {
                                setBusy(false)
                            }
                        }}
                        style={{ border: "none", background: "none", cursor: "pointer", fontFamily: SANS, fontSize: 13, color: SLATE }}
                    >
                        Didn't get it? Send a new code
                    </button>
                )}
                <button
                    type="button"
                    onClick={() => go(flow === "signIn" ? "signUp" : "signIn")}
                    style={{ border: "none", background: "none", cursor: "pointer", fontFamily: SANS, fontSize: 13, color: SLATE }}
                >
                    {flow === "signIn" ? "New here? Create an account" : flow === "signUp" ? "Already have an account? Sign in" : "Back to sign in"}
                </button>
            </form>
        </div>,
        document.body
    )
}

/**
 * @framerSupportedLayoutWidth auto
 * @framerSupportedLayoutHeight auto
 */
export default function AccountButton(props: any) {
    const { signInLabel = "Sign in" } = props
    const { user } = useConveneSession()
    const [dialogOpen, setDialogOpen] = useState(false)
    const [menuOpen, setMenuOpen] = useState(false)
    const [hovered, setHovered] = useState(false) // subtle hover, matching the other header links
    const hover = { onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false) }

    useEffect(() => onOpenSignIn(() => setDialogOpen(true)), [])

    if (RenderTarget.current() === RenderTarget.canvas || !user) {
        return (
            <>
                <button type="button" {...hover} onClick={() => setDialogOpen(true)} style={{ ...pill, border: "none", background: BLUE, color: "#FFFFFF", opacity: hovered ? 0.85 : 1, transition: "opacity 0.2s, background 0.2s" }}>
                    {signInLabel}
                </button>
                {dialogOpen && <SignInDialog onClose={() => setDialogOpen(false)} />}
            </>
        )
    }

    const email = user.firstName || user.email || "Account"
    return (
        <div style={{ position: "relative" }}>
            <button
                type="button"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(!menuOpen)}
                {...hover}
                style={{ ...pill, padding: "0 14px 0 6px", border: `1px solid ${BORDER}`, background: hovered || menuOpen ? SAND : "#FFFFFF", color: INK, transition: "background 0.2s" }}
            >
                <span style={{ width: 26, height: 26, borderRadius: 999, background: BLUE, color: "#FFFFFF", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700 }}>
                    {email.charAt(0).toUpperCase()}
                </span>
                <span style={{ maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis" }}>{email}</span>
            </button>
            {menuOpen && (
                <div style={{ position: "absolute", right: 0, top: 46, zIndex: 50, background: "#FFFFFF", border: `1px solid ${BORDER}`, borderRadius: 14, padding: 8, minWidth: 180, boxShadow: "0px 10px 24px rgba(24, 34, 45, 0.12)" }}>
                    <a href="/saved" style={{ display: "block", padding: "10px 12px", fontFamily: SANS, fontSize: 14, color: INK, textDecoration: "none" }}>
                        Saved events
                    </a>
                    <button
                        type="button"
                        onClick={() => {
                            setMenuOpen(false)
                            signOut()
                        }}
                        style={{ display: "block", width: "100%", textAlign: "left", padding: "10px 12px", border: "none", background: "none", cursor: "pointer", fontFamily: SANS, fontSize: 14, color: CORAL }}
                    >
                        Sign out
                    </button>
                </div>
            )}
        </div>
    )
}

AccountButton.displayName = "Account Button"

addPropertyControls(AccountButton, {
    signInLabel: { type: ControlType.String, title: "Sign in label", defaultValue: "Sign in" },
})

