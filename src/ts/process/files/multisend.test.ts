import { get } from 'svelte/store'
import { beforeEach, expect, test, vi } from 'vitest'

const fixtures = vi.hoisted(() => ({
    database: { characters: [] as any[] },
    sendChat: vi.fn<() => Promise<boolean>>(),
}))
const selectedCharID = vi.hoisted(() => ({
    subscribe(fn: (value: number) => void) { fn(0); return () => {} },
}))

vi.mock('src/ts/storage/database.svelte', () => ({ getDatabase: () => fixtures.database }))
vi.mock('src/ts/stores.svelte', () => ({ selectedCharID }))
vi.mock('../index.svelte', () => ({ sendChat: fixtures.sendChat }))
vi.mock('src/ts/globalApi.svelte', () => ({ downloadFile: vi.fn() }))
vi.mock('../memory/hypamemory', () => ({ HypaProcesser: vi.fn() }))
vi.mock('src/ts/util', () => ({ BufferToText: (data: Uint8Array) => Buffer.from(data).toString('utf8'), selectMultipleFile: vi.fn() }))
vi.mock('./inlays', () => ({ postInlayAsset: vi.fn() }))
vi.mock('src/ts/alert', () => ({ alertError: vi.fn() }))
vi.mock('src/lang', () => ({ language: { chatFileSkipped: 'Skipped' } }))
vi.mock('src/ts/gui/chatReplyStatus', () => ({ recordReplyOutcome: vi.fn(), trackFinishedReplies: vi.fn() }))

import { postChatFile } from './multisend'
import { chatGenKey, endAllGenerations, generationStates, startGeneration } from '../generationState'

beforeEach(() => {
    endAllGenerations()
    fixtures.sendChat.mockReset()
    fixtures.database.characters = [{ chatPage: 0, chats: [{ id: 'synthetic-chat', message: [] }] }]
})

function poFile() {
    return { name: 'synthetic.po', data: Buffer.from('msgid "Hello"\n\n') }
}

test.each(['success', 'failure'])('.po send releases its generation after %s', async (outcome) => {
    fixtures.sendChat.mockImplementation(async () => {
        startGeneration(chatGenKey('synthetic-chat'), 'synthetic-send')
        if (outcome === 'failure') throw new Error('synthetic failure')
        fixtures.database.characters[0].chats[0].message.push({ role: 'char', data: 'Translated' })
        return true
    })
    if (outcome === 'failure') {
        await expect(postChatFile(poFile())).rejects.toThrow('synthetic failure')
    } else {
        await postChatFile(poFile())
    }
    expect(get(generationStates).has(chatGenKey('synthetic-chat'))).toBe(false)
})

test('.po upload leaves an existing generation owned by its original send', async () => {
    startGeneration(chatGenKey('synthetic-chat'), 'existing-send')
    await expect(postChatFile(poFile())).rejects.toThrow('Chat is already generating')
    expect(get(generationStates).get(chatGenKey('synthetic-chat'))?.generationId).toBe('existing-send')
    expect(fixtures.database.characters[0].chats[0].message).toEqual([])
})
