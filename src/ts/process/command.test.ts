import { describe, expect, test, vi } from 'vitest'

const db = vi.hoisted(() => ({ characters: [] as any[] }))
vi.mock('../storage/database.svelte', () => ({ getDatabase: () => db, setDatabase: vi.fn() }))
vi.mock('../stores.svelte', () => ({ selectedCharID: { subscribe: (fn: (value: number) => void) => { fn(0); return () => {} } } }))
vi.mock('../parser/parser.svelte', () => ({ risuChatParser: (value: string) => value }))
vi.mock('../alert', () => ({ alertInput: vi.fn(), alertMd: vi.fn(), alertNormal: vi.fn(), alertSelect: vi.fn() }))
vi.mock('./index.svelte', () => ({ sendChat: vi.fn() }))
vi.mock('./generationState', () => ({ chatGenKey: vi.fn(), endGeneration: vi.fn() }))
vi.mock('./lorebook.svelte', () => ({ loadLoreBookV3Prompt: vi.fn() }))
vi.mock('./triggers', () => ({ runTrigger: vi.fn() }))
vi.mock('./generationTarget', () => ({ captureGenerationTarget: vi.fn() }))
vi.mock('./tts', () => ({ sayTTS: vi.fn() }))

import { processMultiCommand } from './command'

function context() {
    const chat = { message: ['a', 'b', 'c'].map((data) => ({ role: 'user', data })) }
    const character = { type: 'character', chats: [chat], chatPage: 0 }
    db.characters = [character]
    return { chat, character } as any
}

describe('chat deletion commands', () => {
    test('/cut 1 removes only the indexed message', async () => {
        const target = context()
        await processMultiCommand('/cut 1', target)
        expect(target.chat.message.map((message: any) => message.data)).toEqual(['a', 'c'])
    })

    test('/del 1 removes the last message and /del 0 leaves the chat intact', async () => {
        const target = context()
        await processMultiCommand('/del 1', target)
        expect(target.chat.message.map((message: any) => message.data)).toEqual(['a', 'b'])
        await processMultiCommand('/del 0', target)
        expect(target.chat.message.map((message: any) => message.data)).toEqual(['a', 'b'])
    })

    test('/del past the chat length removes all messages', async () => {
        const target = context()
        await processMultiCommand('/del 4', target)
        expect(target.chat.message).toEqual([])
    })

    test('/cut range keeps its existing slice semantics', async () => {
        const target = context()
        await processMultiCommand('/cut 1-3', target)
        expect(target.chat.message.map((message: any) => message.data)).toEqual(['b', 'c'])
    })
})
