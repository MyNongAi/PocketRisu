import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { get, writable } from 'svelte/store'
import type { BulkArchiveOutcome } from './characterArchive'

const key = 'pocketrisu.pendingArchives.v1'
const db = { characters: [] as { chaId: string; name: string }[] }
const selectedCharID = writable(-1)
const deselectCharacter = vi.fn()
const flushSaves = vi.fn<() => Promise<boolean>>()
const archiveCharacters = vi.fn<typeof import('./characterArchive').archiveCharacters>()
const isBulkArchiveRunning = vi.fn()
const notifySuccess = vi.fn()
const notifyError = vi.fn()

vi.mock('./characterArchive', () => ({ archiveCharacters, isBulkArchiveRunning }))
vi.mock('./globalApi.svelte', () => ({ flushSaves }))
vi.mock('./storage/database.svelte', () => ({ getDatabase: () => db }))
vi.mock('./stores.svelte', () => ({ DBState: { db }, selectedCharID }))
vi.mock('./characters', () => ({ deselectCharacter }))
vi.mock('./alert', () => ({ notifySuccess, notifyError }))
vi.mock('src/lang', () => ({
    language: {
        archiveQueued: (name: string, trash: boolean) => [name, trash],
        bulkArchiveQueued: (count: number, trash: boolean) => [count, trash],
        archiveQueueDone: (deactivated: number, trashed: number) => [deactivated, trashed],
        archiveQueueRefused: (names: string) => 'refused ' + names,
        archiveQueueLostChats: (names: string) => 'confirm ' + names,
    },
}))

const entry = (chaId: string, trash = false) => ({ chaId, name: chaId.toUpperCase(), trash, queuedAt: 123 })
const result = (overrides: Partial<BulkArchiveOutcome> = {}): BulkArchiveOutcome =>
    ({ done: 0, queued: 0, stopped: false, failed: [], lost: [], ...overrides })

async function loadQueue() {
    vi.resetModules()
    return import('./characterArchiveQueue.svelte')
}

beforeEach(() => {
    vi.resetAllMocks()
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', {
        getItem: (name: string) => data.get(name) ?? null,
        setItem: (name: string, value: string) => data.set(name, value),
    })
    selectedCharID.set(-1)
    db.characters = ['a', 'b', 'c', 'd'].map(id => entry(id))
    flushSaves.mockResolvedValue(true)
    isBulkArchiveRunning.mockReturnValue(false)
})

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe('device-local archive requests', () => {
    it('persists immediately, upgrades once to trash and restores the queue on reload', async () => {
        const queue = await loadQueue()
        selectedCharID.set(0)
        queue.queueArchive([entry('a')])
        expect(get(selectedCharID)).toBe(-1)
        expect(deselectCharacter).toHaveBeenCalledOnce()
        expect(notifySuccess).toHaveBeenCalledWith(['A', false])
        const trash = { ...entry('a', true), trashedAt: 456 }
        queue.queueArchive([entry('a'), trash, entry('a')])
        expect(JSON.parse(localStorage.getItem(key)!)).toEqual([trash])
        expect(db.characters).toHaveLength(4)
        const fresh = await loadQueue()
        expect(fresh.pendingArchiveState.byId.get('a')).toEqual(trash)
        fresh.cancelPendingArchive('a')
        expect(fresh.isPendingArchive('a')).toBe(false)
        expect(localStorage.getItem(key)).toBe('[]')
        expect(db.characters).toHaveLength(4)
    })

    it('ignores corrupt storage and follows additions, upgrades and clears in other tabs', async () => {
        localStorage.setItem(key, '{')
        const queue = await loadQueue()
        expect(queue.pendingArchiveIds().size).toBe(0)
        expect(queue.parsePendingArchives('[null,{},42]')).toEqual([])
        for (const trash of [false, true]) {
            const newValue = queue.serializePendingArchives([entry('b', trash)])
            window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }))
            expect(queue.pendingArchiveState.byId.get('b')?.trash).toBe(trash)
        }
        window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue: null }))
        expect(queue.pendingArchiveIds().size).toBe(0)
        expect(localStorage.getItem(key)).toBe('{')
    })

    it('does not send from a non-saving tab or during a user bulk run', async () => {
        const queue = await loadQueue()
        queue.queueArchive([entry('a')])
        isBulkArchiveRunning.mockReturnValueOnce(true)
        await queue.flushPendingArchives()
        expect(flushSaves).not.toHaveBeenCalled()
        flushSaves.mockResolvedValue(false)
        const first = queue.flushPendingArchives()
        expect(queue.flushPendingArchives()).toBe(first)
        await first
        expect(flushSaves).toHaveBeenCalledOnce()
        expect(archiveCharacters).not.toHaveBeenCalled()
        expect(queue.isPendingArchive('a')).toBe(true)
    })

    it('drops characters that are no longer live without saving or sending', async () => {
        const queue = await loadQueue()
        queue.queueArchive([entry('gone')])
        await queue.flushPendingArchives()
        expect(flushSaves).not.toHaveBeenCalled()
        expect(archiveCharacters).not.toHaveBeenCalled()
        expect(localStorage.getItem(key)).toBe('[]')
    })

    it('groups the two actions and reports successes and named refusals once each', async () => {
        const queue = await loadQueue()
        queue.queueArchive([entry('a'), entry('b'), entry('c'), entry('d', true)])
        notifySuccess.mockClear()
        archiveCharacters.mockResolvedValueOnce(result({
            done: 1,
            failed: [{ chaId: 'b', name: 'B', reason: 'refused' }],
            lost: [{ chaId: 'c', name: 'C', chats: ['empty'] }],
        })).mockResolvedValueOnce(result({ done: 1 }))
        await queue.flushPendingArchives()
        expect(archiveCharacters).toHaveBeenNthCalledWith(1, ['a', 'b', 'c'], { trash: false, quiet: true })
        expect(archiveCharacters).toHaveBeenNthCalledWith(2, ['d'], { trash: true, quiet: true })
        expect(queue.pendingArchiveIds().size).toBe(0)
        expect(notifyError).toHaveBeenCalledOnce()
        expect(notifyError).toHaveBeenCalledWith('refused B\nconfirm C')
        expect(notifySuccess).toHaveBeenCalledOnce()
        expect(notifySuccess).toHaveBeenCalledWith([1, 1])
    })

    it('retains unattempted rows after a stop and retries network failures later', async () => {
        const queue = await loadQueue()
        queue.queueArchive([entry('a'), entry('b'), entry('c'), entry('d', true)])
        archiveCharacters.mockImplementationOnce(async () => {
            db.characters.shift()
            return result({ done: 1, stopped: true, failed: [{ chaId: 'b', name: 'B', reason: 'bad' }] })
        })
        await queue.flushPendingArchives()
        expect(archiveCharacters).toHaveBeenCalledOnce()
        expect([...queue.pendingArchiveIds()]).toEqual(['c', 'd'])
        archiveCharacters.mockRejectedValueOnce(new TypeError('Failed to fetch'))
        await queue.flushPendingArchives()
        expect([...queue.pendingArchiveIds()]).toEqual(['c', 'd'])
        expect(queue.isArchiveNetworkError(new DOMException('timeout', 'TimeoutError'))).toBe(true)
        expect(queue.isArchiveNetworkError(new Error('HTTP 503'))).toBe(false)
        const gateway = Object.assign(new Error('archive error: 502'), { code: 'HTTP_502' })
        expect(queue.isArchiveNetworkError(gateway)).toBe(true)
        const refused = Object.assign(new Error('nope'), { code: 'ARCHIVE_CHATS_UNAVAILABLE' })
        expect(queue.isArchiveNetworkError(refused)).toBe(false)
    })

    it('retries after boot, reconnect, visibility and every 30 seconds only while nonempty', async () => {
        vi.useFakeTimers()
        localStorage.setItem(key, JSON.stringify([entry('a')]))
        const queue = await loadQueue()
        flushSaves.mockResolvedValue(false)
        expect(flushSaves).not.toHaveBeenCalled()
        queue.startArchiveQueue()
        queue.startArchiveQueue()
        await vi.advanceTimersByTimeAsync(5_000)
        expect(flushSaves).toHaveBeenCalledOnce()
        window.dispatchEvent(new Event('online'))
        await vi.advanceTimersByTimeAsync(25_000)
        expect(flushSaves).toHaveBeenCalledTimes(3)
        const original = Object.getOwnPropertyDescriptor(document, 'visibilityState')
        let visibility = 'hidden'
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
        try {
            document.dispatchEvent(new Event('visibilitychange'))
            expect(flushSaves).toHaveBeenCalledTimes(3)
            visibility = 'visible'
            document.dispatchEvent(new Event('visibilitychange'))
            await vi.advanceTimersByTimeAsync(0)
            expect(flushSaves).toHaveBeenCalledTimes(4)
        } finally {
            if (original) Object.defineProperty(document, 'visibilityState', original)
            else delete (document as { visibilityState?: unknown }).visibilityState
            queue.cancelPendingArchive('a')
        }
        window.dispatchEvent(new Event('online'))
        await vi.advanceTimersByTimeAsync(60_000)
        expect(flushSaves).toHaveBeenCalledTimes(4)
    })
})
