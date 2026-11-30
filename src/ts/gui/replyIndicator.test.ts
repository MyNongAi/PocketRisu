import { describe, expect, it } from 'vitest'
import { composerSpinnerClass, replyIndicator } from './replyIndicator'
import type { RequestPhase } from '../status/requestStatus'

describe('replyIndicator', () => {
    it('uses the pipeline stage before the request phase', () => {
        for (const stage of [0, 1]) {
            expect(replyIndicator({ stage, kind: 'live' }, 'responding')).toBe('waiting')
        }
        for (const phase of [undefined, 'connecting', 'thinking', 'responding', 'retrying', 'stalled', 'background', 'done', 'failed', 'aborted'] as const) {
            expect(replyIndicator({ stage: 2, kind: 'live' }, phase)).toBe('memory')
            expect(replyIndicator({ stage: 4, kind: 'live' }, phase)).toBe('responding')
        }
    })

    it('shows orange for thinking and green for answer chunks at stage three', () => {
        const expected: Record<RequestPhase, 'waiting' | 'thinking' | 'responding'> = {
            connecting: 'waiting', thinking: 'thinking', responding: 'responding',
            retrying: 'waiting', stalled: 'waiting', background: 'waiting',
            done: 'waiting', failed: 'waiting', aborted: 'waiting',
        }
        expect(replyIndicator({ stage: 3, kind: 'live' })).toBe('waiting')
        for (const [phase, colour] of Object.entries(expected)) {
            expect(replyIndicator({ stage: 3, kind: 'live' }, phase as RequestPhase)).toBe(colour)
        }
    })

    it('keeps background jobs waiting and maps remote phases without a local generation', () => {
        expect(replyIndicator({ stage: 3, kind: 'background' }, 'responding')).toBe('waiting')
        for (const phase of ['connecting', 'retrying', 'stalled', 'background'] as const) {
            expect(replyIndicator(undefined, undefined, phase)).toBe('waiting')
        }
        expect(replyIndicator(undefined, undefined, 'thinking')).toBe('thinking')
        expect(replyIndicator(undefined, undefined, 'responding')).toBe('responding')
        for (const phase of [undefined, 'done', 'failed', 'aborted'] as const) {
            expect(replyIndicator(undefined, undefined, phase)).toBeNull()
            expect(replyIndicator(undefined, phase)).toBeNull()
        }
    })
})

describe('composerSpinnerClass', () => {
    it('uses waiting while a send prepares, even if an older phase is present', () => {
        expect(composerSpinnerClass(true, 'responding', 3)).toBe('reply-phase-waiting')
    })

    it('maps every reply phase to the matching spinner class', () => {
        for (const phase of ['waiting', 'thinking', 'responding', 'memory'] as const) {
            expect(composerSpinnerClass(false, phase, 0)).toBe(`reply-phase-${phase}`)
        }
    })

    it('keeps the stage class when only auxiliary work is running', () => {
        for (const stage of [0, 1, 2, 3, 4]) {
            expect(composerSpinnerClass(false, null, stage)).toBe(`chat-process-stage-${stage}`)
        }
    })
})
