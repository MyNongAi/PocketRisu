// Why this page life started, sent once with the session boot (nodeStorage)
// so the server log tells apart a browser that dropped the tab while it was
// in the background, the app reloading itself into a new build
// (storage/buildFence.ts), and a reload or fresh open by the user (the
// user's report, 2026-10-13: on the phone the app opened anew after a short
// time in the background).
//
// PAGE-LOSS-LOG (2026-12-04): when Android ends the whole browser, session
// storage goes with it, so `hidden=` is missing exactly on the phone's fresh
// starts. A second mark in local storage survives that: how long ago the lost
// page went to the background (`prev-hidden=`), the JS heap it held then
// (`prev-heap=`, Chromium's coarse figure), and the device memory (`ram=`).

import { startedByBuildReload } from './storage/buildFence'

const HIDDEN_AT_KEY = 'pocketrisu-hidden-at'
const LAST_HIDDEN_KEY = 'pocketrisu-last-hidden'
const PAGE_CHANNEL = 'pocketrisu-page-life'
/** A page that has not answered in this long is gone (an open tab answers within a few ms). */
export const PAGE_ANSWER_WAIT_MS = 100

interface HiddenRecord {
    page: string
    at: number
    heapMB: number | null
}

const pageId = Math.random().toString(36).slice(2, 12)

// Seconds the previous page life had been in the background when this one
// started, read before the listener below clears the mark.
let hiddenForSeconds: number | null = null
// The page that left the local storage mark, and whether it turned out gone.
let previous: { record: HiddenRecord, seconds: number, state: 'pending' | 'gone' | 'alive' } | null = null
let previousChecked: Promise<void> = Promise.resolve()

function readRecord(): HiddenRecord | null {
    try {
        const value = JSON.parse(localStorage.getItem(LAST_HIDDEN_KEY) ?? 'null')
        if (!value || typeof value.page !== 'string' || !(Number(value.at) > 0)) return null
        return { page: value.page, at: Number(value.at), heapMB: Number.isFinite(value.heapMB) ? value.heapMB : null }
    } catch {
        return null
    }
}

function removeRecordOf(page: string) {
    try {
        if (readRecord()?.page === page) localStorage.removeItem(LAST_HIDDEN_KEY)
    } catch {
        // best-effort
    }
}

/** Chromium only, bucketed, and refreshed at most every 20 minutes. */
function heapMB(): number | null {
    const used = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize
    return typeof used === 'number' && used > 0 ? Math.round(used / 1024 / 1024) : null
}

if (typeof document !== 'undefined') {
    try {
        const hiddenAt = Number(sessionStorage.getItem(HIDDEN_AT_KEY))
        if (hiddenAt > 0) hiddenForSeconds = Math.max(0, Math.round((Date.now() - hiddenAt) / 1000))
        sessionStorage.removeItem(HIDDEN_AT_KEY)
    } catch {
        // No session storage: the reason goes without the hidden time.
    }

    // Other tabs of the app answer for themselves, so a mark left by a tab
    // that is still open is not taken for a lost page.
    let channel: BroadcastChannel | null = null
    try {
        channel = new BroadcastChannel(PAGE_CHANNEL)
        channel.addEventListener('message', (event) => {
            if (event.data?.type === 'alive?' && event.data.page === pageId) channel?.postMessage({ type: 'alive', page: pageId })
        })
    } catch {
        channel = null
    }

    const record = readRecord()
    if (record && record.page !== pageId) {
        const found = { record, seconds: Math.max(0, Math.round((Date.now() - record.at) / 1000)), state: 'pending' as const }
        previous = found
        const gone = () => {
            if (previous !== found) return
            previous = { ...found, state: 'gone' }
            removeRecordOf(record.page)
        }
        if (!channel) {
            gone()
        } else {
            const answering = channel
            previousChecked = new Promise<void>((resolve) => {
                const timer = setTimeout(() => {
                    answering.removeEventListener('message', onAnswer)
                    gone()
                    resolve()
                }, PAGE_ANSWER_WAIT_MS)
                function onAnswer(event: MessageEvent) {
                    if (event.data?.type !== 'alive' || event.data.page !== record.page) return
                    clearTimeout(timer)
                    answering.removeEventListener('message', onAnswer)
                    if (previous === found) previous = { ...found, state: 'alive' }
                    resolve()
                }
                answering.addEventListener('message', onAnswer)
                answering.postMessage({ type: 'alive?', page: record.page })
            })
        }
    }

    // An unloading page fires pagehide before its last visibilitychange; it
    // leaves no local storage mark (a reload or navigation is not a loss).
    let unloading = false
    window.addEventListener('pagehide', () => {
        unloading = true
        removeRecordOf(pageId)
    })
    window.addEventListener('pageshow', () => { unloading = false })
    document.addEventListener('visibilitychange', () => {
        try {
            if (document.visibilityState === 'hidden') {
                sessionStorage.setItem(HIDDEN_AT_KEY, String(Date.now()))
                if (!unloading) {
                    const mark: HiddenRecord = { page: pageId, at: Date.now(), heapMB: heapMB() }
                    localStorage.setItem(LAST_HIDDEN_KEY, JSON.stringify(mark))
                }
            } else {
                sessionStorage.removeItem(HIDDEN_AT_KEY)
                removeRecordOf(pageId)
            }
        } catch {
            // best-effort
        }
    })
}

/**
 * Resolves once the page that left the local storage mark answered or did
 * not: at most PAGE_ANSWER_WAIT_MS after this module loaded.
 */
export function previousPageChecked(): Promise<void> {
    return previousChecked
}

/** e.g. "nav=navigate prev-hidden=95s prev-heap=420MB app ram=8GB"; empty outside a browser. */
export function bootReason(): string {
    if (typeof document === 'undefined') return ''
    const parts: string[] = []
    try {
        const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
        if (navigation?.type) parts.push(`nav=${navigation.type}`)
    } catch {
        // older browsers
    }
    // Chromium: the tab was discarded in the background and reloaded on return.
    if ((document as Document & { wasDiscarded?: boolean }).wasDiscarded) parts.push('discarded')
    if (startedByBuildReload()) parts.push('build-reload')
    if (hiddenForSeconds !== null) parts.push(`hidden=${hiddenForSeconds}s`)
    // A lost page's mark; `?` while its tab has not been ruled out yet.
    if (previous && previous.state !== 'alive') {
        parts.push(`prev-hidden=${previous.seconds}s${previous.state === 'pending' ? '?' : ''}`)
        if (previous.record.heapMB !== null) parts.push(`prev-heap=${previous.record.heapMB}MB`)
    }
    try {
        if (matchMedia('(display-mode: standalone)').matches) parts.push('app')
    } catch {
        // no matchMedia
    }
    const ram = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    if (typeof ram === 'number' && ram > 0) parts.push(`ram=${ram}GB`)
    return parts.join(' ')
}
