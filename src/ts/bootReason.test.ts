// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** BroadcastChannel between the "pages" of one test: delivered to every other instance. */
class TestChannel {
    static open: TestChannel[] = []
    private listeners: Array<(event: MessageEvent) => void> = []
    constructor(readonly name: string) { TestChannel.open.push(this) }
    addEventListener(_type: 'message', listener: (event: MessageEvent) => void) { this.listeners.push(listener) }
    removeEventListener(_type: 'message', listener: (event: MessageEvent) => void) { this.listeners = this.listeners.filter((l) => l !== listener) }
    postMessage(data: unknown) {
        for (const other of TestChannel.open) {
            if (other === this || other.name !== this.name) continue
            queueMicrotask(() => { for (const listener of other.listeners.slice()) listener({ data } as MessageEvent) })
        }
    }
    close() {}
}

function setVisibility(state: 'hidden' | 'visible') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
    document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
    TestChannel.open = []
    vi.stubGlobal('BroadcastChannel', TestChannel)
})

afterEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    vi.unstubAllGlobals()
    vi.resetModules()
})

describe('bootReason', () => {
    it('reports how long the previous page was in the background, once', async () => {
        sessionStorage.setItem('pocketrisu-hidden-at', String(Date.now() - 95_000))
        const { bootReason } = await import('./bootReason')
        // Seconds from the mark to the module load, however long the import took.
        const hidden = Number(/hidden=(\d+)s/.exec(bootReason())?.[1])
        expect(hidden).toBeGreaterThanOrEqual(95)
        expect(hidden).toBeLessThan(160)
        expect(bootReason()).not.toContain('build-reload')
        expect(sessionStorage.getItem('pocketrisu-hidden-at')).toBeNull()
    })

    it("names a page the build fence reloaded, and remembers going hidden", async () => {
        sessionStorage.setItem('pocketrisu-stale-build-reload', 'abc-123')
        const { bootReason } = await import('./bootReason')
        expect(bootReason()).toContain('build-reload')
        setVisibility('hidden')
        expect(Number(sessionStorage.getItem('pocketrisu-hidden-at'))).toBeGreaterThan(0)
        setVisibility('visible')
        expect(sessionStorage.getItem('pocketrisu-hidden-at')).toBeNull()
    })

    // PAGE-LOSS-LOG: Android ended the browser with the app in the background;
    // only local storage survived (the user's report, 2026-12-03).
    it('reports a page lost in the background from its local storage mark', async () => {
        localStorage.setItem('pocketrisu-last-hidden', JSON.stringify({ page: 'lostpage', at: Date.now() - 42_000, heapMB: 612 }))
        const { bootReason, previousPageChecked } = await import('./bootReason')
        expect(bootReason()).toMatch(/prev-hidden=4\d+s\?/)
        await previousPageChecked()
        expect(bootReason()).toMatch(/prev-hidden=4\ds prev-heap=612MB/)
        expect(bootReason()).not.toContain(' hidden=')
        expect(localStorage.getItem('pocketrisu-last-hidden')).toBeNull()
    })

    it('a mark left by a tab that is still open is not a lost page', async () => {
        // The other tab: hidden, so its mark is in local storage.
        const other = await import('./bootReason')
        setVisibility('hidden')
        const mark = localStorage.getItem('pocketrisu-last-hidden')
        expect(JSON.parse(mark!)).toMatchObject({ at: expect.any(Number) })
        vi.resetModules()

        const { bootReason, previousPageChecked } = await import('./bootReason')
        await previousPageChecked()
        expect(bootReason()).not.toContain('prev-hidden')
        expect(localStorage.getItem('pocketrisu-last-hidden')).toBe(mark)
        expect(other).toBeDefined()
    })

    it('a page coming back, or unloading, leaves no mark', async () => {
        await import('./bootReason')
        setVisibility('hidden')
        expect(localStorage.getItem('pocketrisu-last-hidden')).not.toBeNull()
        setVisibility('visible')
        expect(localStorage.getItem('pocketrisu-last-hidden')).toBeNull()

        // A reload: pagehide first, then the last visibilitychange.
        window.dispatchEvent(new Event('pagehide'))
        setVisibility('hidden')
        expect(localStorage.getItem('pocketrisu-last-hidden')).toBeNull()
        // ...but session storage still notes it, as before (hidden=0s).
        expect(Number(sessionStorage.getItem('pocketrisu-hidden-at'))).toBeGreaterThan(0)
    })
})
