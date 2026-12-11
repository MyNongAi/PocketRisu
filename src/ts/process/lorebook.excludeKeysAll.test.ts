import { describe, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: null as any }))
vi.mock('../stores.svelte', () => ({
    selectedCharID: { subscribe: (run: (value: number) => void) => { run(0); return () => {} } },
    DBState: { get db() { return state.db } },
}))
vi.mock('./auxLorebook', () => ({ loreRole: () => 'main' }))
vi.mock('./modules', () => ({ getModuleLorebooks: () => [] }))
vi.mock('./unifiedAssets', () => ({ stripImageInstructionLines: (text: string) => text }))
vi.mock('../tokenizer', () => ({ tokenize: async (text: string) => text.length }))
vi.mock('../parser/parser.svelte', () => ({ risuChatParser: (text: string) => text }))
vi.mock('../util', () => ({ parseKeyValue: () => [], pickHashRand: () => 1, findCharacterbyId: () => null, selectSingleFile: vi.fn() }))
vi.mock('../globalApi.svelte', () => ({ downloadFile: vi.fn(), saveAsset: vi.fn() }))
vi.mock('../alert', () => ({ alertError: vi.fn(), notifySuccess: vi.fn() }))
vi.mock('../../lang', () => ({ language: {} }))
vi.mock('@risuai/ccardlib', () => ({
    CCardLib: { decorator: { parse: (content: string, onDecorator: (name: string, args: string[]) => unknown) =>
        content.replace(/^@@(\w+)\s+(.+)$/gm, (_line: string, name: string, args: string) => {
            onDecorator(name, args.trim().split(/\s+/))
            return ''
        }).trim() } },
}))

const { loadLoreBookV3Prompt } = await import('./lorebook.svelte')

function setup(messages: string[]) {
    const chat = { message: messages.map((data, index) => ({ role: 'user', data, chatId: `${index}` })), localLore: [] }
    const char = {
        name: 'Synthetic', chats: [chat], chatPage: 0, defaultVariables: '',
        loreSettings: { scanDepth: 10, tokenBudget: 1000, recursiveScanning: false },
        globalLore: [{ key: 'alpha', content: '@@exclude_keys_all alpha beta\nLore content', comment: 'excluded', mode: 'normal', insertorder: 100 }],
    }
    state.db = { characters: [char], username: 'User', loreBookDepth: 10, loreBookToken: 1000, templateDefaultVariables: '' }
}

describe('exclude_keys_all', () => {
    test('keeps the entry active when only one exclusion key is present', async () => {
        vi.stubGlobal('safeStructuredClone', structuredClone)
        setup(['unrelated', 'alpha'])
        expect((await loadLoreBookV3Prompt()).actives).toHaveLength(1)
    })

    test('excludes when a later message has every exclusion key', async () => {
        vi.stubGlobal('safeStructuredClone', structuredClone)
        setup(['unrelated', 'alpha beta'])
        expect((await loadLoreBookV3Prompt()).actives).toEqual([])
    })

    test('excludes when all keys appear across the search range', async () => {
        vi.stubGlobal('safeStructuredClone', structuredClone)
        setup(['alpha', 'beta'])
        expect((await loadLoreBookV3Prompt()).actives).toEqual([])
    })
})
