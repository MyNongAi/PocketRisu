import { beforeEach, describe, expect, it, vi } from 'vitest'

const { db, globalFetch } = vi.hoisted(() => ({
    db: {
        translatorType: 'deeplX',
        combineTranslation: true,
        translator: 'ko',
        aiModel: 'test',
        noWaitForTranslate: true,
        deeplXOptions: { url: 'http://localhost:1188', token: '' },
    },
    globalFetch: vi.fn(async (_url: string, options?: { body?: { text?: string } }) => ({
        ok: true,
        data: { data: options?.body?.text ?? "" },
    })),
}))

vi.mock('../storage/database.svelte', () => ({ getDatabase: () => db }))
vi.mock('../globalApi.svelte', () => ({ globalFetch }))
vi.mock('../alert', () => ({ notifyError: vi.fn() }))
vi.mock('../process/index.svelte', () => ({ doingChat: { subscribe: (fn: (value: boolean) => void) => { fn(false); return () => {} } } }))
vi.mock('../parser/parser.svelte', () => ({ applyMarkdownToNode: vi.fn(), risuChatParser: (text: string) => text }))
vi.mock('../stores.svelte', () => ({ selectedCharID: { subscribe: (fn: (value: number) => void) => { fn(0); return () => {} } } }))
vi.mock('../process/modules', () => ({ getModuleRegexScripts: () => [] }))
vi.mock('../process/scripts', () => ({ processScriptFull: async (_char: unknown, text: string) => ({ data: text }) }))
vi.mock('../notificationSound', () => ({ playNotificationSound: vi.fn() }))
vi.mock('./presets', async (original) => ({
    ...(await original<object>()),
    getCurrentTranslatorPresetFromState: () => ({ prompt: '', maxResponse: 100 }),
}))

import { translateHTML } from './translator'

describe('DeepLX HTML chunks', () => {
    beforeEach(() => globalFetch.mockClear())

    it('flushes a short combined paragraph before awaiting it', async () => {
        const result = await translateHTML('<p>short paragraph</p>', false, '', -1)
        expect(result).toContain('short paragraph')
        expect(globalFetch).toHaveBeenCalledTimes(1)
    }, 3000)

    it('flushes short text nodes before the twelfth node waits for them', async () => {
        const html = Array.from({ length: 12 }, (_, index) => `<span>node${index}</span>`).join('')
        const result = await translateHTML(html, false, '', -1)
        for (let index = 0; index < 12; index++) expect(result).toContain(`node${index}`)
        expect(globalFetch).toHaveBeenCalled()
    }, 3000)
})
