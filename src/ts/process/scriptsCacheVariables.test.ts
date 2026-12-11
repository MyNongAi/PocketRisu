import { beforeEach, describe, expect, it, vi } from 'vitest'

const { chat, db, parse } = vi.hoisted(() => {
    const chat = { id: 'synthetic-chat', scriptstate: { $mood: 'calm' } }
    const character = { type: 'character', chaId: 'synthetic-char', chatPage: 0, chats: [chat], customscript: [] as any[] }
    const db = { characters: [character], presetRegex: [], dynamicAssets: false }
    const parse = vi.fn((text: string) => text.replace(/{{getvar::mood}}/g, chat.scriptstate.$mood))
    return { chat, db, parse }
})

vi.mock('../storage/database.svelte', () => ({
    getDatabase: () => db,
    getCurrentCharacter: () => db.characters[0],
    getCurrentChat: () => chat,
}))
vi.mock('../stores.svelte', () => ({ CharEmotion: { subscribe: vi.fn() }, selectedCharID: { subscribe: vi.fn() } }))
vi.mock('../globalApi.svelte', () => ({ loadAssetManifestItems: vi.fn(), downloadFile: vi.fn() }))
vi.mock('../alert', () => ({ alertConfirm: vi.fn(), alertError: vi.fn(), notifySuccess: vi.fn() }))
vi.mock('src/lang', () => ({ language: {} }))
vi.mock('../util', () => ({ selectSingleFile: vi.fn() }))
vi.mock('../parser/parser.svelte', () => ({ assetRegex: /$^/g, risuChatParser: parse }))
vi.mock('../parser/assetListHydration', () => ({ hydrateAssetListsForCbs: async () => {} }))
vi.mock('./modules', () => ({ getModuleAssets: () => [], getModuleRegexScripts: () => [], getModules: () => [] }))
vi.mock('./memory/hypamemory', () => ({ HypaProcesser: class {} }))
vi.mock('./scriptings', () => ({ runLuaEditTrigger: async (_char: unknown, _mode: string, text: string) => text }))
vi.mock('../plugins/plugins.svelte', () => ({
    pluginV2: { editinput: new Set(), editoutput: new Set(), editprocess: new Set(), editdisplay: new Set() },
}))
vi.mock('./triggers', () => ({ runTrigger: vi.fn() }))
vi.mock('../firstMessage', () => ({ getFirstMessageAtIndex: vi.fn() }))
vi.mock('./unifiedAssetsRuntime', () => ({ unifiedAssetsOn: () => false, unifyImageTags: vi.fn(), withoutImageScripts: (scripts: unknown[]) => scripts }))

import { processScriptFull, resetScriptCache } from './scripts'

beforeEach(() => {
    resetScriptCache()
    db.characters[0].customscript = []
    chat.scriptstate.$mood = 'calm'
    parse.mockClear()
})

describe('regex output cache', () => {
    it('reads the current chat variable on a repeated input', async () => {
        db.characters[0].customscript = [{ type: 'editoutput', in: 'hello', out: '{{getvar::mood}}' }]
        expect((await processScriptFull(db.characters[0] as any, 'hello', 'editoutput')).data).toBe('calm')
        chat.scriptstate.$mood = 'happy'
        expect((await processScriptFull(db.characters[0] as any, 'hello', 'editoutput')).data).toBe('happy')
    })

    it('still caches output without variable-reading CBS', async () => {
        db.characters[0].customscript = [{ type: 'editoutput', in: 'hello', out: 'fixed' }]
        expect((await processScriptFull(db.characters[0] as any, 'hello', 'editoutput')).data).toBe('fixed')
        const firstParseCount = parse.mock.calls.length
        expect((await processScriptFull(db.characters[0] as any, 'hello', 'editoutput')).data).toBe('fixed')
        expect(parse.mock.calls.length - firstParseCount).toBe(1)
    })
})
