// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import { DBState, selectedCharID } from './stores.svelte'
import { useTogglesTestDb } from '../lib/SideBars/togglesTestDb.svelte'

const mocks = vi.hoisted(() => ({
    confirm: vi.fn(async (..._args: unknown[]) => true),
    select: vi.fn(async (..._args: unknown[]) => '0'),
    selectFiles: vi.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve(null)),
    saveImage: vi.fn(async (..._args: unknown[]) => ''),
    archive: vi.fn(async (..._args: unknown[]) => {}),
    download: vi.fn(async (..._args: unknown[]) => {}),
    error: vi.fn(),
}))

vi.mock('./alert', async (importOriginal) => ({
    ...await importOriginal<typeof import('./alert')>(),
    alertConfirm: (...args: unknown[]) => mocks.confirm(...args),
    alertSelect: (...args: unknown[]) => mocks.select(...args),
    alertError: (...args: unknown[]) => mocks.error(...args),
}))
vi.mock('./util', async (importOriginal) => ({
    ...await importOriginal<typeof import('./util')>(),
    selectMultipleFile: (...args: unknown[]) => mocks.selectFiles(...args),
}))
vi.mock('./storage/database.svelte', async (importOriginal) => ({
    ...await importOriginal<typeof import('./storage/database.svelte')>(),
    saveImage: (...args: unknown[]) => mocks.saveImage(...args),
}))
vi.mock('./characterArchive', async (importOriginal) => ({
    ...await importOriginal<typeof import('./characterArchive')>(),
    archiveCharacter: (...args: unknown[]) => mocks.archive(...args),
}))
vi.mock('./globalApi.svelte', async (importOriginal) => ({
    ...await importOriginal<typeof import('./globalApi.svelte')>(),
    downloadFile: (...args: unknown[]) => mocks.download(...args),
}))

const { removeChar, exportChat } = await import('./characters')

const chat = (id: string) => ({ id, name: id, message: [], note: '', localLore: [] })
const character = (chaId: string) => ({ chaId, name: chaId, chats: [chat('A'), chat('B')], emotionImages: [], chatFolders: [] })

beforeEach(() => {
    vi.clearAllMocks()
    const db = useTogglesTestDb()
    db.characters = [character('A'), character('B')] as any
    selectedCharID.set(0)
    mocks.confirm.mockResolvedValue(true)
    mocks.select.mockResolvedValue('0')
    mocks.saveImage.mockResolvedValue('asset://saved')
})

describe('targets held through tucked-away questions', () => {
    it('moves the clicked character to trash after an earlier character is inserted', async () => {
        let answer!: (yes: boolean) => void
        mocks.confirm.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
        const pending = removeChar(1, 'B')
        DBState.db.characters.unshift(character('NEW') as any)
        answer(true)
        await pending
        expect(DBState.db.characters[Number(mocks.archive.mock.calls[0][0])].chaId).toBe('B')
    })

    it('does not trash a removed character', async () => {
        let answer!: (yes: boolean) => void
        mocks.confirm.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
        const pending = removeChar(1, 'B')
        DBState.db.characters.splice(1, 1)
        answer(true)
        await pending
        expect(mocks.archive).not.toHaveBeenCalled()
    })

    it('exports the clicked chat after the list changes', async () => {
        let select!: (mode: string) => void
        mocks.select.mockImplementationOnce(() => new Promise(resolve => { select = resolve }))
        const pending = exportChat(1)
        DBState.db.characters[0].chats.unshift(chat('NEW') as any)
        select('0')
        await pending
        const payload = JSON.parse(String(mocks.download.mock.calls[0][1]))
        expect(payload.data.id).toBe('B')
    })

    it('exports the original bot chat after another bot is selected', async () => {
        let select!: (mode: string) => void
        mocks.select.mockImplementationOnce(() => new Promise(resolve => { select = resolve }))
        const pending = exportChat(1)
        DBState.db.characters[1].chats = [chat('OTHER') as any]
        selectedCharID.set(1)
        select('0')
        await pending
        const payload = JSON.parse(String(mocks.download.mock.calls[0][1]))
        expect(payload.data.id).toBe('B')
    })

    it('skips export if the clicked chat was removed', async () => {
        let select!: (mode: string) => void
        mocks.select.mockImplementationOnce(() => new Promise(resolve => { select = resolve }))
        const pending = exportChat(1)
        DBState.db.characters[0].chats.splice(1, 1)
        select('0')
        await pending
        expect(mocks.download).not.toHaveBeenCalled()
    })
})

