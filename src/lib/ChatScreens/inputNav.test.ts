import { describe, expect, it } from 'vitest'
import { pickInputTarget, type NavInput } from './inputNav'

// Inputs at message 1, 3 and 5 (replies in between are not listed).
const inputs: NavInput[] = [
    { idx: 1, top: -900 },
    { idx: 3, top: -200 },
    { idx: 5, top: 400 },
]

describe('pickInputTarget', () => {
    it('goes to the next input below the top edge and the previous one above it, skipping replies', () => {
        expect(pickInputTarget(inputs, 'next', { threshold: 30 })).toBe(5)
        expect(pickInputTarget(inputs, 'prev', { threshold: 30 })).toBe(3)
    })

    it('does not count the input already sitting at the top', () => {
        const atTop: NavInput[] = [{ idx: 1, top: -600 }, { idx: 3, top: 2 }, { idx: 5, top: 700 }]
        expect(pickInputTarget(atTop, 'next', { threshold: 30 })).toBe(5)
        expect(pickInputTarget(atTop, 'prev', { threshold: 30 })).toBe(1)
    })

    it('returns null when no input lies that way', () => {
        expect(pickInputTarget([{ idx: 3, top: -50 }], 'next', { threshold: 30 })).toBeNull()
        expect(pickInputTarget([{ idx: 3, top: 50 }], 'prev', { threshold: 30 })).toBeNull()
        expect(pickInputTarget([], 'next', { threshold: 30 })).toBeNull()
    })

    it('steps on from the last target while its scroll still runs', () => {
        // Mid-scroll toward 5: by position 5 would be picked again.
        expect(pickInputTarget(inputs, 'next', { threshold: 30, after: 5 })).toBeNull()
        expect(pickInputTarget(inputs, 'next', { threshold: 30, after: 1 })).toBe(3)
        expect(pickInputTarget(inputs, 'prev', { threshold: 30, after: 5 })).toBe(3)
        expect(pickInputTarget(inputs, 'prev', { threshold: 30, after: 3 })).toBe(1)
    })

    it('does not depend on the order the inputs come in', () => {
        const shuffled: NavInput[] = [inputs[2], inputs[0], inputs[1]]
        expect(pickInputTarget(shuffled, 'next', { threshold: 30 })).toBe(5)
        expect(pickInputTarget(shuffled, 'prev', { threshold: 30 })).toBe(3)
    })
})
