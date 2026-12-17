import { forwardRef, useEffect, useState, type ComponentType, type MouseEvent } from "react"

// Saved events are stored per visitor in this browser as a list of event slugs.
const STORAGE_KEY = "convene:saved-events"
const CHANGE_EVENT = "convene:saved-events-change"

// Framer passes component settings and variants to overrides by internal id.
// These belong to the Buttons/Save Button component.
const SLUG_PROP = "BCIqEBcio" // "Slug" setting
const VARIANT_DEFAULT = "TvVeeIWSb"
const VARIANT_SAVED = "LtnbFsVEp"

function readSaved(): string[] {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]")
    } catch {
        return []
    }
}

function writeSaved(slugs: string[]) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(slugs))
    } catch {}
    // Keep every Save Button on the page in sync
    window.dispatchEvent(new Event(CHANGE_EVENT))
}

/**
 * Apply to the Save Button component. Uses its "Slug" setting to
 * toggle the event in/out of the saved list and shows the "Saved" variant.
 */
export function withSaveEvent(Component: ComponentType<any>): ComponentType<any> {
    return forwardRef((props: any, ref) => {
        const slug: string = props[SLUG_PROP] || ""
        const [saved, setSaved] = useState(false)

        useEffect(() => {
            const sync = () => setSaved(!!slug && readSaved().includes(slug))
            sync()
            window.addEventListener(CHANGE_EVENT, sync)
            window.addEventListener("storage", sync)
            return () => {
                window.removeEventListener(CHANGE_EVENT, sync)
                window.removeEventListener("storage", sync)
            }
        }, [slug])

        const toggle = (event: MouseEvent) => {
            // Don't trigger the row's own click/link
            event.preventDefault()
            event.stopPropagation()
            if (!slug) return
            const others = readSaved().filter((s) => s !== slug)
            writeSaved(saved ? others : [...others, slug])
        }

        return (
            <Component
                ref={ref}
                {...props}
                variant={saved ? VARIANT_SAVED : VARIANT_DEFAULT}
                onClick={toggle}
            />
        )
    })
}
