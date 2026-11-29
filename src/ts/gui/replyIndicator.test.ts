import { describe, expect, it } from 'vitest'
import { replyIndicator } from './replyIndicator'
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

    it('shows green only while stage three receives chunks', () => {
        const expected: Record<RequestPhase, 'waiting' | 'responding'> = {
            connecting: 'waiting', thinking: 'responding', responding: 'responding',
            retrying: 'waiting', stalled: 'waiting', background: 'waiting',
            done: 'waiting', failed: 'waiting', aborted: 'waiting',
        }
        expect(replyIndicator({ stage: 3, kind: 'live' })).toBe('waiting')
        for (const [phase, colour] of Object.entries(expected)) {
            expect(replyIndicator({ stage: 3, kind: 'live' }, phase as RequestPhase)).toBe(colour)
        }
    })

    it('keeps background jobs yellow and maps remote phases without a local generation', () => {
        expect(replyIndicator({ stage: 3, kind: 'background' }, 'responding')).toBe('waiting')
        for (const phase of ['connecting', 'retrying', 'stalled', 'background'] as const) {
            expect(replyIndicator(undefined, undefined, phase)).toBe('waiting')
        }
        for (const phase of ['thinking', 'responding'] as const) {
            expect(replyIndicator(undefined, undefined, phase)).toBe('responding')
        }
        for (const phase of [undefined, 'done', 'failed', 'aborted'] as const) {
            expect(replyIndicator(undefined, undefined, phase)).toBeNull()
            expect(replyIndicator(undefined, phase)).toBeNull()
        }
    })
})
