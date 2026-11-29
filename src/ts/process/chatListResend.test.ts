import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
    const generation = new Map<string, unknown>()
    const remote = new Map<string, unknown>()
    return {
        generation, remote, characters: [] as any[],
        hydrate: vi.fn(), claim: vi.fn(), release: vi.fn(), save: vi.fn(),
        send: vi.fn(), capture: vi.fn(), register: vi.fn(), end: vi.fn(),
        clear: vi.fn(), record: vi.fn(), mark: vi.fn(),
    }
})
vi.mock('svelte/store', () => ({ get: (store: { value: unknown }) => store.value }))
vi.mock('../stores.svelte', () => ({ DBState: { db: { characters: mocks.characters } } }))
vi.mock('../storage/chatStorage', () => ({ ensureChatHydrated: mocks.hydrate }))
vi.mock('../globalApi.svelte', () => ({
    forageStorage: { claimChatWriterSession: mocks.claim, releaseChatWriterSession: mocks.release },
    requestImmediateSave: mocks.save,
}))
vi.mock('./generationTarget', () => ({ captureGenerationTarget: mocks.capture }))
vi.mock('./generationState', () => ({
    chatGenKey: (id: string) => id, generationStates: { value: mocks.generation },
    registerAbort: mocks.register, endGeneration: mocks.end,
}))
vi.mock('../sync/remoteActivity', () => ({ remoteGenerations: { value: mocks.remote } }))
vi.mock('../gui/chatReplyStatus', () => ({ clearFinishedReply: mocks.clear, recordReplyOutcome: mocks.record, markFinishedReply: mocks.mark }))
vi.mock('./index.svelte', () => ({ sendChat: mocks.send }))
vi.mock('../inputVersions', () => ({ pressedInput: () => undefined, recordSentRequestInput: vi.fn() }))
vi.mock('../chatSwipes', () => ({ findLastReplyIndex: () => -1, markErrorLikeReply: vi.fn() }))
vi.mock('../gui/inputEcho', () => ({ previousInputIndex: () => -1 }))
vi.mock('../chatTitleState', () => ({ ageManualChatTitle: vi.fn() }))

import { resendFromChatList } from './chatListResend'

describe('resendFromChatList', () => {
    const owner = { chaId: 'owner', chats: [{ id: 'target', message: [{ role: 'user', data: 'synthetic' }] }] } as any
    beforeEach(() => {
        vi.clearAllMocks()
        mocks.generation.clear()
        mocks.remote.clear()
        mocks.characters.splice(0, mocks.characters.length, owner)
        owner.chats = [{ id: 'target', message: [{ role: 'user', data: 'synthetic' }] }]
        mocks.claim.mockResolvedValue({ ok: true })
        mocks.send.mockResolvedValue(true)
        mocks.save.mockResolvedValue(undefined)
        mocks.capture.mockImplementation((_char, chat) => ({ characterId: 'owner', chatId: chat.id }))
    })

    it('skips a chat already generating', async () => {
        mocks.generation.set('target', {})
        expect(await resendFromChatList(owner, 'target')).toBe('busy')
        expect(mocks.claim).not.toHaveBeenCalled()
    })

    it('hydrates a stub and sends to its own identity, clearing the warning first', async () => {
        owner.chats[0] = { id: 'target', _placeholder: true }
        mocks.hydrate.mockImplementation(async () => {
            owner.chats[0] = { id: 'target', message: [{ role: 'user', data: 'synthetic' }] }
            return owner.chats[0]
        })
        expect(await resendFromChatList(owner, 'target')).toBe('sent')
        expect(mocks.hydrate).toHaveBeenCalledWith(owner.chats, 0, 'owner')
        expect(mocks.capture).toHaveBeenCalledWith(owner, owner.chats[0])
        expect(mocks.send).toHaveBeenCalledWith(-1, expect.objectContaining({ generationTarget: { characterId: 'owner', chatId: 'target' }, signal: expect.any(AbortSignal) }))
        expect(mocks.clear).toHaveBeenCalledWith('target')
        expect(mocks.clear.mock.invocationCallOrder[0]).toBeLessThan(mocks.send.mock.invocationCallOrder[0])
        expect(mocks.release).toHaveBeenCalledWith('owner', 'target')
    })

    it('records a thrown send as failed', async () => {
        mocks.send.mockRejectedValue(new Error('synthetic error'))
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            expect(await resendFromChatList(owner, 'target')).toBe('sent')
        } finally { spy.mockRestore() }
        expect(mocks.record).toHaveBeenCalledWith('target', 'failed')
        expect(mocks.mark).toHaveBeenCalledWith('target', 'failed')
        expect(mocks.end).toHaveBeenCalledWith('target', expect.objectContaining({ controller: expect.any(AbortController) }))
    })

    it('opens an assistant tail for the screen reroll flow', async () => {
        owner.chats[0].message = [{ role: 'char', data: 'synthetic' }]
        expect(await resendFromChatList(owner, 'target')).toBe('open')
        expect(mocks.send).not.toHaveBeenCalled()
    })
})
