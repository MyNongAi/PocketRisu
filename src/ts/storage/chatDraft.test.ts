import { describe, test, expect, vi, beforeEach } from 'vitest'

// In-memory forage stub. `setItemDelay` lets a save be made slower than a
// following remove (so the ordering test fails loudly if writes ever run
// concurrently again); `setItemThrowsAfterStore` simulates a write the server
// commits but whose response is lost.
const { mockStore, mockState } = vi.hoisted(() => ({
    mockStore: new Map<string, Uint8Array>(),
    mockState: { setItemDelay: 0, setItemThrowsAfterStore: false, keysFailures: 0, keysCalls: 0 },
}))

vi.mock('../globalApi.svelte', () => ({
    forageStorage: {
        async keys(prefix = '') {
            mockState.keysCalls++
            if (mockState.keysFailures-- > 0) throw new Error('temporary list failure')
            return [...mockStore.keys()].filter((k) => k.startsWith(prefix))
        },
        async setItem(key: string, value: Uint8Array) {
            if (mockState.setItemDelay) await new Promise((r) => setTimeout(r, mockState.setItemDelay))
            mockStore.set(key, value) // server commits
            if (mockState.setItemThrowsAfterStore) throw new Error('response lost') // ...but the response is dropped
        },
        async getItem(key: string) {
            return mockStore.get(key) ?? null
        },
        async removeItem(key: string) {
            mockStore.delete(key)
        },
    },
}))

const {
    loadChatDraft,
    flushChatDraft,
    removeChatDraft,
    sweepOrphanDrafts,
    chatDraftKey,
    scheduleSaveChatDraft,
    copyChatDraft,
    composerDraft,
    resetChatDraftIndexForTests,
} = await import('./chatDraft')

beforeEach(() => {
    mockStore.clear()
    mockState.setItemDelay = 0
    mockState.setItemThrowsAfterStore = false
    mockState.keysFailures = 0
    mockState.keysCalls = 0
})

// Each test uses a distinct character id so the module-level index cannot leak
// between cases.

describe('chatDraft write ordering', () => {
    test('a draft write in flight delays a compatible build reload', async () => {
        const { reportNewBuild, resetBuildFenceForTests, setStaleBuildSaveState } = await import('./buildFence')
        const reload = vi.fn()
        const mark = new Map<string, string>()
        const storage = {
            getItem: (key: string) => mark.get(key) ?? null,
            setItem: (key: string, value: string) => { mark.set(key, value) },
            removeItem: (key: string) => { mark.delete(key) },
        }
        try {
            setStaleBuildSaveState({ hasUnsavedWork: () => false })
            mockState.setItemDelay = 50
            flushChatDraft('inflight', 'c1', { m: 'typed', t: '' })
            expect(reportNewBuild('next-build', { reload, storage })).toBe('notice')
            expect(reload).not.toHaveBeenCalled()
            await loadChatDraft('inflight', 'c1')
            expect(reload).toHaveBeenCalledOnce()
        } finally {
            resetBuildFenceForTests()
        }
    })
    test('a delayed save cannot resurrect a draft a later remove deleted', async () => {
        mockState.setItemDelay = 50 // make the save land well after the remove would
        flushChatDraft('ser', 'c1', { m: 'hello', t: '' })
        removeChatDraft('ser', 'c1') // sent: must still win the race
        const loaded = await loadChatDraft('ser', 'c1') // drains the queue, then reads
        expect(loaded).toBeNull()
        expect(mockStore.has(chatDraftKey('ser', 'c1'))).toBe(false)
    })

    test('a sent chat can still hold a new draft afterwards', async () => {
        flushChatDraft('ser2', 'c1', { m: 'first', t: '' })
        removeChatDraft('ser2', 'c1') // message sent
        flushChatDraft('ser2', 'c1', { m: 'second', t: '' }) // user types again
        const loaded = await loadChatDraft('ser2', 'c1')
        expect(loaded).toEqual({ m: 'second', t: '' })
    })

    test('send removes a draft whose save response was lost (server has it, index does not)', async () => {
        mockState.setItemThrowsAfterStore = true
        flushChatDraft('lost', 'c1', { m: 'sent text', t: '' }) // server stores it, response dropped
        await new Promise((r) => setTimeout(r, 0)) // let the failed save settle (not indexed)
        mockState.setItemThrowsAfterStore = false
        expect(mockStore.has(chatDraftKey('lost', 'c1'))).toBe(true) // stale draft sits on the server
        removeChatDraft('lost', 'c1') // sent: must remove despite the missing index entry
        await loadChatDraft('lost', 'c1') // drain
        expect(mockStore.has(chatDraftKey('lost', 'c1'))).toBe(false)
    })
})

describe('sweepOrphanDrafts', () => {
    test('removes drafts whose chat is gone, keeps existing ones', async () => {
        flushChatDraft('keep', 'c1', { m: 'still here', t: '' })
        flushChatDraft('gone', 'c1', { m: 'orphan', t: '' })
        await loadChatDraft('keep', 'c1') // drain the saves
        await sweepOrphanDrafts(new Set([chatDraftKey('keep', 'c1')]))
        await loadChatDraft('keep', 'c1') // drain the sweep removes
        expect(mockStore.has(chatDraftKey('keep', 'c1'))).toBe(true)
        expect(mockStore.has(chatDraftKey('gone', 'c1'))).toBe(false)
    })
})

describe('chatDraft round trip', () => {
    test('retries the draft index after a transient list failure', async () => {
        resetChatDraftIndexForTests()
        const key = chatDraftKey('retry-index', 'c1')
        mockStore.set(key, new TextEncoder().encode(JSON.stringify({ m: 'server draft', t: '' })))
        mockState.keysFailures = 1

        expect(await loadChatDraft('retry-index', 'c1')).toEqual({ m: 'server draft', t: '' })
        expect(await loadChatDraft('retry-index', 'c1')).toEqual({ m: 'server draft', t: '' })
        expect(mockState.keysCalls).toBe(2)
    })
    test('load returns a saved draft including the translate buffer', async () => {
        flushChatDraft('load', 'c1', { m: 'remember me', t: 'tr' })
        const loaded = await loadChatDraft('load', 'c1')
        expect(loaded).toEqual({ m: 'remember me', t: 'tr' })
    })

    test('load returns null for a chat with no draft', async () => {
        const loaded = await loadChatDraft('empty', 'c1')
        expect(loaded).toBeNull()
    })
})

describe('on an outdated client build', () => {
    test('drafts are no longer written; the text stays in the tab', async () => {
        const { reportStaleBuild, resetBuildFenceForTests } = await import('./buildFence')
        try {
            reportStaleBuild('new-build', { reload: vi.fn(), storage: null })
            flushChatDraft('stale', 'c1', { m: 'kept on screen', t: '' })
            await loadChatDraft('stale', 'c1') // drain
            expect(mockStore.has(chatDraftKey('stale', 'c1'))).toBe(false)
        } finally {
            resetBuildFenceForTests()
        }
    })
})

describe('copyChatDraft', () => {
    test('the copy gets the text in the input now, before its debounced save ran', async () => {
        scheduleSaveChatDraft('cp', 'src', { m: 'half-written reply', t: 'tr' }) // still debounced
        copyChatDraft('cp', 'src', 'copy')
        expect(await loadChatDraft('cp', 'copy')).toEqual({ m: 'half-written reply', t: 'tr' })
        flushChatDraft('cp', 'src', { m: 'half-written reply', t: 'tr' }) // the source keeps its own
        expect(await loadChatDraft('cp', 'src')).toEqual({ m: 'half-written reply', t: 'tr' })
    })

    test('a chat not typed in this session copies its stored draft', async () => {
        mockStore.set(chatDraftKey('cp2', 'src'), new TextEncoder().encode(JSON.stringify({ m: 'from another device', t: '' })))
        copyChatDraft('cp2', 'src', 'copy')
        expect(await loadChatDraft('cp2', 'copy')).toEqual({ m: 'from another device', t: '' })
    })

    test('nothing to copy: the copy has no draft', async () => {
        flushChatDraft('cp3', 'src', { m: 'sent', t: '' })
        removeChatDraft('cp3', 'src')
        copyChatDraft('cp3', 'src', 'copy')
        expect(await loadChatDraft('cp3', 'copy')).toBeNull()
    })
})

// The same chat open in both split panes: two composers, one draft.
describe('composerDraft', () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

    test('the other pane’s empty composer does not delete what this one typed', async () => {
        const a = composerDraft()
        const b = composerDraft()
        a.loaded(null)
        b.loaded(null)
        a.edited('cd1', 'c', { m: 'hello', t: '' })
        a.flush('cd1', 'c', { m: 'hello', t: '' })
        b.flush('cd1', 'c', { m: '', t: '' })
        expect(await loadChatDraft('cd1', 'c')).toEqual({ m: 'hello', t: '' })
    })

    test('older text in the other pane does not roll back newer text', async () => {
        flushChatDraft('cd2', 'c', { m: 'abc', t: '' })
        const a = composerDraft()
        const b = composerDraft()
        a.loaded(await loadChatDraft('cd2', 'c'))
        b.loaded(await loadChatDraft('cd2', 'c'))
        a.edited('cd2', 'c', { m: 'abcdef', t: '' })
        a.flush('cd2', 'c', { m: 'abcdef', t: '' })
        b.flush('cd2', 'c', { m: 'abc', t: '' })
        expect(await loadChatDraft('cd2', 'c')).toEqual({ m: 'abcdef', t: '' })
    })

    test('a sent draft is not brought back by the other pane', async () => {
        flushChatDraft('cd3', 'c', { m: 'to send', t: '' })
        const b = composerDraft()
        b.loaded(await loadChatDraft('cd3', 'c'))
        removeChatDraft('cd3', 'c')
        b.flush('cd3', 'c', { m: 'to send', t: '' })
        expect(await loadChatDraft('cd3', 'c')).toBeNull()
    })

    test('leaving a chat before its draft loaded keeps the draft', async () => {
        flushChatDraft('cd4', 'c', { m: 'long text', t: '' })
        const c = composerDraft()
        c.loaded(null)
        c.flush('cd4', 'c', { m: '', t: '' })
        expect(await loadChatDraft('cd4', 'c')).toEqual({ m: 'long text', t: '' })
    })

    test('typing back to the loaded text is still saved', async () => {
        flushChatDraft('cd5', 'c', { m: 'abc', t: '' })
        const c = composerDraft()
        c.loaded(await loadChatDraft('cd5', 'c'))
        c.edited('cd5', 'c', { m: 'abcx', t: '' })
        c.flush('cd5', 'c', { m: 'abcx', t: '' })
        c.edited('cd5', 'c', { m: 'abc', t: '' })
        c.flush('cd5', 'c', { m: 'abc', t: '' })
        expect(await loadChatDraft('cd5', 'c')).toEqual({ m: 'abc', t: '' })
    })

    test('typing in one chat no longer cancels another chat’s pending save', async () => {
        scheduleSaveChatDraft('cd6', 'one', { m: 'one', t: '' })
        scheduleSaveChatDraft('cd6', 'two', { m: 'two', t: '' })
        await wait(900)
        expect(await loadChatDraft('cd6', 'one')).toEqual({ m: 'one', t: '' })
        expect(await loadChatDraft('cd6', 'two')).toEqual({ m: 'two', t: '' })
    })
})

// Review of the composer change: what a copy takes, and another device's text.
describe('composerDraft with text from elsewhere', () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    // Written straight to the store, as another device's save lands.
    const otherDeviceSaves = (chaId: string, chatId: string, m: string) =>
        mockStore.set(chatDraftKey(chaId, chatId), new TextEncoder().encode(JSON.stringify({ m, t: '' })))

    test('a copy takes the text the composer loaded, not older text typed here before', async () => {
        flushChatDraft('ce1', 'a', { m: 'xyz', t: '' })
        await loadChatDraft('ce1', 'a')
        // Another device changed the draft meanwhile; the chat is opened again.
        otherDeviceSaves('ce1', 'a', 'phone text')
        const c = composerDraft()
        c.loaded({ m: 'phone text', t: '' }, { chaId: 'ce1', chatId: 'a' })
        copyChatDraft('ce1', 'a', 'copy')
        expect(await loadChatDraft('ce1', 'copy')).toEqual({ m: 'phone text', t: '' })
    })

    test("another device's newer text drops a save still pending here", async () => {
        const c = composerDraft()
        c.loaded(null, { chaId: 'ce2', chatId: 'a' })
        c.edited('ce2', 'a', { m: 'abc', t: '' })
        // The other device saved its text; it arrives before this save ran.
        otherDeviceSaves('ce2', 'a', 'xyz')
        c.loaded({ m: 'xyz', t: '' }, { chaId: 'ce2', chatId: 'a', newer: true })
        await wait(900)
        await loadChatDraft('ce2', 'other') // the write queue has run
        const stored = mockStore.get(chatDraftKey('ce2', 'a'))
        expect(stored && JSON.parse(new TextDecoder().decode(stored))).toEqual({ m: 'xyz', t: '' })
    })
})
