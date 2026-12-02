import { afterEach, describe, expect, it } from 'vitest'
import { get } from 'svelte/store'
import { dismissRequestToast, foldsWhenDone, staysOpenUnseen, staysUntilClosed, dockState, isMinimizedRequest, keepsDoneButton, leavesAtOnce, minimizedRequests, minimizeRequest, requestToastDismissed, requestToastShown, unminimizeRequest } from './requestStatusDock'
import { requestStatuses } from './requestStatus'

afterEach(() => {
    minimizedRequests.set([])
    requestStatuses.set(new Map())
})

describe('requestStatusDock', () => {
    it('folds and unfolds a request once, in order', () => {
        minimizeRequest('a')
        minimizeRequest('b')
        minimizeRequest('a')
        expect(get(minimizedRequests)).toEqual(['a', 'b'])
        unminimizeRequest('a')
        expect(isMinimizedRequest('a')).toBe(false)
        expect(get(minimizedRequests)).toEqual(['b'])
    })

    it('spins while running, checks when done, flags a failure or cancel', () => {
        expect(dockState({ phase: 'responding' })).toBe('running')
        expect(dockState({ phase: 'stalled' })).toBe('running')
        expect(dockState({ phase: 'done' })).toBe('done')
        expect(dockState({ phase: 'failed' })).toBe('failed')
        expect(dockState({ phase: 'aborted' })).toBe('failed')
    })

    it('keeps the check only for a main reply written in another chat', () => {
        expect(keepsDoneButton({ phase: 'done', kind: 'main', chatId: 'c1' }, 'c2')).toBe(true)
        expect(keepsDoneButton({ phase: 'done', kind: 'main', chatId: 'c1' }, 'c1')).toBe(false)
        expect(keepsDoneButton({ phase: 'done', kind: 'translate', chatId: 'c1' }, 'c2')).toBe(false)
        expect(keepsDoneButton({ phase: 'done', kind: 'main', chatId: undefined }, 'c2')).toBe(false)
        expect(keepsDoneButton({ phase: 'failed', kind: 'main', chatId: 'c1' }, 'c2')).toBe(false)
    })

    it('folds a running request when its card is swiped, not when the app closes it', () => {
        requestStatuses.set(new Map([
            ['run', { phase: 'streaming' } as any],
            ['done', { phase: 'done' } as any],
        ]))
        requestToastShown('run')
        requestToastDismissed('run')
        expect(isMinimizedRequest('run')).toBe(true)
        unminimizeRequest('run')

        // The app's own dismissal (the "−", a finished card leaving) is not a swipe.
        dismissRequestToast('run')
        requestToastDismissed('run')
        expect(isMinimizedRequest('run')).toBe(false)

        // A finished request's card just closes.
        requestToastDismissed('done')
        expect(isMinimizedRequest('done')).toBe(false)
    })

    it('folds a reply that went well into its check, also when its card is swiped (2026-11-18)', () => {
        expect(foldsWhenDone({ phase: 'done', kind: 'main' })).toBe(true)
        expect(foldsWhenDone({ phase: 'responding', kind: 'main' })).toBe(false)
        expect(foldsWhenDone({ phase: 'failed', kind: 'main' })).toBe(false)
        expect(foldsWhenDone({ phase: 'aborted', kind: 'main' })).toBe(false)
        expect(foldsWhenDone({ phase: 'done', kind: 'memory' })).toBe(false)

        requestStatuses.set(new Map([
            ['reply', { phase: 'done', kind: 'main' } as any],
            ['failed', { phase: 'failed', kind: 'main' } as any],
            ['memory', { phase: 'done', kind: 'memory' } as any],
        ]))
        for (const id of ['reply', 'failed', 'memory']) {
            requestToastShown(id)
            requestToastDismissed(id)
        }
        // A failure folds into its ❗ too: only its "×" closes it (2026-12-02).
        expect(get(minimizedRequests)).toEqual(['reply', 'failed'])
    })

    it('keeps a failed card until its "×", open or folded (2026-12-02)', () => {
        expect(staysUntilClosed({ phase: 'failed' })).toBe(true)
        expect(staysUntilClosed({ phase: 'done' })).toBe(false)
        expect(staysUntilClosed({ phase: 'aborted' })).toBe(false)
        expect(staysUntilClosed({ phase: 'responding' })).toBe(false)

        requestStatuses.set(new Map([['cancelled', { phase: 'aborted', kind: 'main' } as any]]))
        requestToastShown('cancelled')
        requestToastDismissed('cancelled')
        expect(isMinimizedRequest('cancelled')).toBe(false)
    })

    it('keeps an open card of a reply finished in another chat until that chat is on screen', () => {
        const done = { phase: 'done', kind: 'main', chatId: 'other' } as const
        expect(staysOpenUnseen(done, 'here')).toBe(true)
        expect(staysOpenUnseen({ ...done, phase: 'failed' }, 'here')).toBe(true)
        expect(staysOpenUnseen(done, 'other')).toBe(false)
        expect(staysOpenUnseen({ ...done, kind: 'translate' }, 'here')).toBe(false)
        expect(staysOpenUnseen({ ...done, phase: 'aborted' }, 'here')).toBe(false)
    })

    it('lets a finished auxiliary card go at once, a failed one or a reply as before', () => {
        expect(leavesAtOnce({ phase: 'done', kind: 'memory' })).toBe(true)
        expect(leavesAtOnce({ phase: 'done', kind: 'translate' })).toBe(true)
        expect(leavesAtOnce({ phase: 'failed', kind: 'memory' })).toBe(false)
        expect(leavesAtOnce({ phase: 'aborted', kind: 'memory' })).toBe(false)
        expect(leavesAtOnce({ phase: 'done', kind: 'main' })).toBe(false)
    })
})
