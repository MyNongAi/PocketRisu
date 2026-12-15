import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writable } from 'svelte/store'

const archiveCharacter = vi.fn()
const db: { characters: { chaId: string; lastInteraction: number }[]; nodeOnlyAutoDeactivateAfterDays: number; nodeOnlyAutoDeactivateLastRun?: number } = {
    characters: [],
    nodeOnlyAutoDeactivateAfterDays: 30,
}

vi.mock('./characterArchive', () => ({ archiveCharacter: (...args: unknown[]) => archiveCharacter(...args) }))
vi.mock('./storage/database.svelte', () => ({ getDatabase: () => db }))
vi.mock('./process/generationState', () => ({ generationStates: writable(new Map()) }))
vi.mock('./stores.svelte', () => ({ selectedCharID: writable(-1) }))
vi.mock('./platform', () => ({ isNodeServer: true }))

const { runAutoDeactivationSweep } = await import('./characterAutoArchive')

const DAY = 24 * 60 * 60 * 1000
const START = Date.UTC(2026, 11, 15, 12)

function oldCharacter(chaId: string, ageDays = 90) {
    return { chaId, lastInteraction: START - ageDays * DAY }
}

beforeEach(() => {
    vi.useFakeTimers({ now: START })
    db.characters = []
    db.nodeOnlyAutoDeactivateLastRun = undefined
    archiveCharacter.mockReset()
    // A deactivation that lands takes the character out of the list.
    archiveCharacter.mockImplementation(async (index: number) => {
        db.characters.splice(index, 1)
        return true
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

// Each character waits for an idle turn, so step the clock until the sweep ends.
async function settle(until: () => boolean) {
    for (let i = 0; i < 400 && !until(); i++) await vi.advanceTimersByTimeAsync(5)
}

async function sweep(force = false) {
    let done = false
    const run = runAutoDeactivationSweep({ force }).finally(() => { done = true })
    await settle(() => done)
    return run
}

describe('characters the sweep cannot deactivate', () => {
    it('are not retried by the one-minute continuation', async () => {
        db.characters = [oldCharacter('lost-chat'), oldCharacter('fine')]
        archiveCharacter.mockImplementation(async (index: number) => {
            if (db.characters[index].chaId === 'lost-chat') throw new Error('1 chat(s) have no body on the server')
            db.characters.splice(index, 1)
            return true
        })

        const result = await sweep()
        expect(result).toMatchObject({ eligible: 2, deactivated: 1, failed: 1 })
        expect(archiveCharacter).toHaveBeenCalledTimes(2)

        // Before the fix the failed character counted as remaining, so the
        // sweep rescheduled itself every minute and failed again each time.
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
        expect(archiveCharacter).toHaveBeenCalledTimes(2)
    })

    it('are tried again at the next twelve-hour sweep', async () => {
        db.characters = [oldCharacter('lost-again')]
        archiveCharacter.mockRejectedValue(new Error('no body'))

        await sweep()
        expect(archiveCharacter).toHaveBeenCalledTimes(1)

        // A forced run inside the window (a settings change) still skips it.
        expect(await sweep(true)).toMatchObject({ eligible: 0, failed: 0 })
        expect(archiveCharacter).toHaveBeenCalledTimes(1)

        vi.setSystemTime(START + 12 * 60 * 60 * 1000 + 1000)
        expect(await sweep()).toMatchObject({ eligible: 1, failed: 1 })
        expect(archiveCharacter).toHaveBeenCalledTimes(2)
    })

    it('do not stop the continuation for characters not tried yet', async () => {
        db.characters = Array.from({ length: 25 }, (_, i) => oldCharacter(`c${i}`, 90 - i))
        archiveCharacter.mockImplementation(async (index: number) => {
            if (db.characters[index].chaId === 'c0') throw new Error('no body')
            db.characters.splice(index, 1)
            return true
        })

        expect(await sweep()).toMatchObject({ eligible: 25, deactivated: 19, failed: 1 })
        expect(vi.getTimerCount()).toBe(1)

        await vi.advanceTimersByTimeAsync(60 * 1000)
        await settle(() => archiveCharacter.mock.calls.length >= 25 && vi.getTimerCount() === 0)
        expect(archiveCharacter).toHaveBeenCalledTimes(25)
        expect(db.characters.map((c) => c.chaId)).toEqual(['c0'])
        expect(vi.getTimerCount()).toBe(0)
    })
})
