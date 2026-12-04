import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('src/lang', () => ({
    language: {
        protonInspecting: 'reading',
        protonImportFailed: 'failed',
        protonPasswordPrompt: 'enter password',
        protonPasswordWrong: 'wrong password',
        protonPluginBatchConfirm: (names: string) => `Warning: ${names}`,
        protonPluginBatchSuccess: (n: number) => `${n} installed`,
        protonUnsupportedFile: 'unsupported',
        errors: { noData: 'empty' },
    },
}))
const alertInput = vi.fn()
const alertError = vi.fn()
const alertConfirm = vi.fn()
const notifySuccess = vi.fn()
vi.mock('./alert', () => ({
    alertClear: () => {},
    alertWait: () => {},
    notifyLoading: () => () => {},
    alertError: (m: string) => alertError(m),
    alertInput: (...a: unknown[]) => alertInput(...a),
    notifySuccess: (...a: unknown[]) => notifySuccess(...a),
    alertConfirm: (...a: unknown[]) => alertConfirm(...a),
}))
const inspectProtonShare = vi.fn()
vi.mock('./protonShareClient', async () => {
    const actual = await vi.importActual<typeof import('./protonShareClient')>('./protonShareClient')
    return {
        ...actual,
        inspectProtonShare: (...a: unknown[]) => inspectProtonShare(...a),
        downloadProtonEntry: vi.fn(),
        stageProtonEntry: (...a: unknown[]) => stageProtonEntry(...a),
    }
})
const stageProtonEntry = vi.fn()
const journal = { id: '11111111-2222-4333-8444-555555555555', journaled: true }
const openImportJournal = vi.fn(async () => journal)
const closeImportJournal = vi.fn(async (..._a: unknown[]) => {})
const runImportTransaction = vi.fn(async (_report: unknown, work: (scope: unknown) => Promise<unknown>, _deps?: unknown, _opened?: unknown) => work('transaction'))
vi.mock('./importTransaction', () => ({
    openImportJournal: () => openImportJournal(),
    closeImportJournal: (...a: unknown[]) => closeImportJournal(...a),
    runImportTransaction: (...a: Parameters<typeof runImportTransaction>) => runImportTransaction(...a),
}))
vi.mock('./globalApi.svelte', () => ({ forageStorage: {} }))
vi.mock('./importProgress', () => ({ runPrefetchedImportBatch: vi.fn() }))
vi.mock('./protonBrowser.svelte', async () => {
    const actual = await vi.importActual<typeof import('./protonBrowser.svelte')>('./protonBrowser.svelte')
    return { buildProtonRows: actual.buildProtonRows, openProtonBrowser: vi.fn() }
})
vi.mock('./shareTargetRouting', () => ({ classifySharedImport: vi.fn() }))
vi.mock('./characterCards', () => ({ importCharacterProcess: vi.fn() }))
vi.mock('./process/moduleImport', () => ({ importModuleFile: vi.fn() }))
vi.mock('./storage/database.svelte', () => ({ importPreset: vi.fn(), getDatabase: () => ({}) }))
vi.mock('./protonSource', () => ({ snapshotImportedIds: () => ({}), stampProtonSource: () => ({ characters: [] }) }))
const importPluginMock = vi.fn()
vi.mock('./plugins/plugins.svelte', () => ({ importPlugin: (...a: unknown[]) => importPluginMock(...a) }))
vi.mock('./proton/protonImport', () => ({ protonImportDialogOpen: { set: vi.fn() } }))

const { ProtonRequestError } = await import('./protonShareClient')
const { openProtonShare, importFromProtonLink, fetchProtonFile, importProtonFile, discardProtonFile } = await import('./protonImport')
const { stagedAssetRef } = await import('./stagedAssets')
const { confirmProtonPlugins, installProtonPlugins } = await import('./pluginProtonImport')

describe('plugin Proton folder import', () => {
    beforeEach(() => vi.clearAllMocks())

    test('one warning lists every picked name and cancellation installs nothing', async () => {
        const picks = [
            { entry: { linkId: 'a', name: 'first.js', size: 4 }, path: [] },
            { entry: { linkId: 'b', name: 'second.ts', size: 4 }, path: ['folder'] },
        ] as Parameters<typeof confirmProtonPlugins>[0]
        alertConfirm.mockResolvedValueOnce(false)
        expect(await confirmProtonPlugins(picks)).toBe(false)
        expect(alertConfirm).toHaveBeenCalledWith('Warning: first.js\nsecond.ts')
        expect(importPluginMock).not.toHaveBeenCalled()
    })

    test('confirmed plugins install in pick order with TypeScript flag and item failures', async () => {
        const picks = [
            { entry: { linkId: 'a', name: 'first.js', size: 4 }, path: [] },
            { entry: { linkId: 'b', name: 'second.ts', size: 4 }, path: ['folder'] },
        ] as Parameters<typeof confirmProtonPlugins>[0]
        alertConfirm.mockResolvedValueOnce(true)
        expect(await confirmProtonPlugins(picks)).toBe(true)
        stageProtonEntry.mockResolvedValueOnce({ name: 'first.js', data: new Uint8Array([0xef, 0xbb, 0xbf, 0x61]) })
            .mockResolvedValueOnce({ name: 'second.ts', data: new Uint8Array([0x62]) })
        importPluginMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
        const states: string[] = []
        const completed = await installProtonPlugins(LINK, '', picks, true, (pick, state) => states.push(`${pick.entry.linkId}:${state.phase}`))
        expect(completed).toBe(1)
        expect(importPluginMock.mock.calls).toEqual([['a', { isTypescript: false }], ['b', { isTypescript: true }]])
        expect(states).toEqual(['a:importing', 'a:done', 'b:importing', 'b:failed'])
        expect(notifySuccess).toHaveBeenCalledWith('1 installed')
    })
})

const LINK = 'https://drive.proton.me/urls/ABC123#key'
const LISTING = { kind: 'file', name: 'bot.charx', entries: [], trail: [] }
const needsPassword = () => new ProtonRequestError('This link needs the password its owner set', 401)

describe('openProtonShare', () => {
    beforeEach(() => vi.clearAllMocks())

    test('an open link reads straight away without a prompt', async () => {
        inspectProtonShare.mockResolvedValueOnce(LISTING)
        await expect(openProtonShare(LINK)).resolves.toEqual({ info: LISTING, password: '' })
        expect(alertInput).not.toHaveBeenCalled()
    })

    test('a password-protected link asks for the password (masked) and keeps it for later calls', async () => {
        inspectProtonShare.mockRejectedValueOnce(needsPassword()).mockResolvedValueOnce(LISTING)
        alertInput.mockResolvedValueOnce('secret')
        await expect(openProtonShare(LINK)).resolves.toEqual({ info: LISTING, password: 'secret' })
        expect(alertInput).toHaveBeenCalledWith('enter password', [], '', { hideText: true })
        expect(inspectProtonShare.mock.calls[1]).toEqual([LINK, 'secret'])
    })

    test('a refused password asks again, saying it was wrong', async () => {
        inspectProtonShare
            .mockRejectedValueOnce(needsPassword())
            .mockRejectedValueOnce(new ProtonRequestError('Incorrect login credentials', 502))
            .mockResolvedValueOnce(LISTING)
        alertInput.mockResolvedValueOnce('wrong').mockResolvedValueOnce('right')
        await expect(openProtonShare(LINK)).resolves.toEqual({ info: LISTING, password: 'right' })
        expect(alertInput.mock.calls[1][0]).toContain('wrong password')
        expect(alertError).not.toHaveBeenCalled()
    })

    test('cancelling the prompt stops without an error', async () => {
        inspectProtonShare.mockRejectedValueOnce(needsPassword())
        alertInput.mockResolvedValueOnce('')
        await expect(openProtonShare(LINK)).resolves.toBeNull()
        expect(alertError).not.toHaveBeenCalled()
    })

    test('a link that fails for another reason is reported, not prompted', async () => {
        inspectProtonShare.mockRejectedValueOnce(new ProtonRequestError('Proton has no such link', 404))
        await expect(openProtonShare(LINK)).resolves.toBeNull()
        expect(alertInput).not.toHaveBeenCalled()
        expect(alertError).toHaveBeenCalledWith('failed\nProton has no such link')
    })

    test('a subject heads the prompt when the link came from somewhere else', async () => {
        inspectProtonShare.mockRejectedValueOnce(needsPassword()).mockResolvedValueOnce(LISTING)
        alertInput.mockResolvedValueOnce('pw')
        await openProtonShare(LINK, '', 'Companion module\nlink')
        expect(alertInput.mock.calls[0][0]).toBe('Companion module\nlink\n\nenter password')
    })
})

describe('importFromProtonLink', () => {
    beforeEach(() => vi.clearAllMocks())

    test('a link from an arca.live post opens the share inside its unsafelink wrapper', async () => {
        inspectProtonShare.mockRejectedValueOnce(new ProtonRequestError('Proton has no such link', 404))
        await expect(importFromProtonLink(`https://unsafelink.com/${LINK}`)).resolves.toBe(true)
        expect(inspectProtonShare).toHaveBeenCalledWith(LINK, '')
    })

    test('a link that is no Proton share is left to the caller', async () => {
        await expect(importFromProtonLink('https://unsafelink.com/https://example.com/file')).resolves.toBe(false)
        expect(inspectProtonShare).not.toHaveBeenCalled()
    })
})

describe('a share file fetched for import (staged on the server)', () => {
    const NONCE = 'abcdefabcdefabcdefabcdefabcdef12'
    const TARGET = { path: [], expectedSize: 10 }
    beforeEach(() => vi.clearAllMocks())

    test('a staged reply keeps the journal open; its import runs on it with the stubs accepted', async () => {
        stageProtonEntry.mockResolvedValueOnce({ name: 'bot.charx', data: new Uint8Array([1]), stagedNonce: NONCE })
        const file = await fetchProtonFile(LINK, 'pw', TARGET, () => {})
        expect(stageProtonEntry.mock.calls[0]).toEqual([LINK, 'pw', TARGET, expect.any(Function), journal.id])
        expect(file.staged).toEqual({ nonce: NONCE, journal })
        expect(closeImportJournal).not.toHaveBeenCalled()

        const stub = new TextEncoder().encode(`PRSTAGE1:${NONCE}:assets/${'b'.repeat(64)}.png\n`)
        const result = await importProtonFile(file, () => {}, async (scope) => [scope, stagedAssetRef(stub)])
        expect(result).toEqual(['transaction', `assets/${'b'.repeat(64)}.png`])
        expect(runImportTransaction.mock.calls[0][3]).toBe(journal)
        expect(stagedAssetRef(stub)).toBeUndefined()
    })

    test('a file sent whole closes the journal without undoing, and imports as before', async () => {
        stageProtonEntry.mockResolvedValueOnce({ name: 'preset.risup', data: new Uint8Array([2]) })
        const file = await fetchProtonFile(LINK, '', TARGET, () => {})
        expect(file.staged).toBeUndefined()
        expect(closeImportJournal).toHaveBeenCalledWith(journal, false)
        await expect(importProtonFile(file, () => {}, async (scope) => scope)).resolves.toBeUndefined()
        expect(runImportTransaction).not.toHaveBeenCalled()
    })

    test('a failed download undoes what the server stored, and fails', async () => {
        stageProtonEntry.mockRejectedValueOnce(new ProtonRequestError('Proton has no such link', 404))
        await expect(fetchProtonFile(LINK, '', TARGET, () => {})).rejects.toThrow('Proton has no such link')
        expect(closeImportJournal).toHaveBeenCalledWith(journal, true)
    })

    test('a staged file dropped before its import takes its assets back', async () => {
        await discardProtonFile({ name: 'bot.charx', data: new Uint8Array(), staged: { nonce: NONCE, journal } })
        expect(closeImportJournal).toHaveBeenCalledWith(journal, true)
        await discardProtonFile({ name: 'preset.risup', data: new Uint8Array() })
        expect(closeImportJournal).toHaveBeenCalledTimes(1)
    })
})
describe('the folder browser import choices', () => {
    beforeEach(() => vi.clearAllMocks())

    test('the picked files are read as the pressed button says, not as the page that opened it', async () => {
        const { openProtonBrowser } = await import('./protonBrowser.svelte')
        const { runPrefetchedImportBatch } = await import('./importProgress')
        const { classifySharedImport } = await import('./shareTargetRouting')
        const { importModuleFile } = await import('./process/moduleImport')
        const { importProtonShare } = await import('./protonImport')
        const pick = { entry: { linkId: 'l1', name: 'pack.charx', type: 2, size: 1 }, path: ['d1'] }
        vi.mocked(openProtonBrowser).mockImplementationOnce((async (...args: Parameters<typeof openProtonBrowser>) => {
            args[4]?.({ picks: [pick as never], as: 'module' }, () => {})
        }) as never)
        vi.mocked(runPrefetchedImportBatch).mockImplementationOnce((async (items: { pick: unknown }[], _fetch: unknown, run: (item: unknown, file: unknown, report: () => void) => Promise<void>) => {
            for (const item of items) await run(item, { name: 'pack.charx', data: new Uint8Array([1]) }, () => {})
            return { completed: items.length, total: items.length }
        }) as never)
        vi.mocked(classifySharedImport).mockImplementation((_name, _type, origin) => origin === 'module' ? 'module' : 'character')

        // Opened from the bot page, imported through the module menu item.
        await importProtonShare(LINK, '', { kind: 'folder', name: 'f', entries: [], trail: [] } as never, 'character')
        expect(vi.mocked(classifySharedImport)).toHaveBeenCalledWith('pack.charx', '', 'module')
        expect(vi.mocked(importModuleFile)).toHaveBeenCalledTimes(1)
    })

    test('waits for closing and both batches, and reports modules from each batch', async () => {
        const { openProtonBrowser } = await import('./protonBrowser.svelte')
        const { runPrefetchedImportBatch } = await import('./importProgress')
        const { classifySharedImport } = await import('./shareTargetRouting')
        const { importModuleFile } = await import('./process/moduleImport')
        const { importProtonShare } = await import('./protonImport')
        const modules = vi.fn()
        let close!: () => void
        let releaseFirst!: () => void
        let releaseSecond!: () => void
        let press!: NonNullable<Parameters<typeof openProtonBrowser>[4]>
        const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
        const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve })
        vi.mocked(openProtonBrowser).mockImplementationOnce((async (...args: Parameters<typeof openProtonBrowser>) => {
            press = args[4]!
            await new Promise<void>((resolve) => { close = resolve })
        }) as never)
        vi.mocked(classifySharedImport).mockReturnValue('module')
        vi.mocked(importModuleFile).mockResolvedValueOnce({ id: 'first' } as never).mockResolvedValueOnce({ id: 'second' } as never)
        let batchNumber = 0
        vi.mocked(runPrefetchedImportBatch).mockImplementation((async (items: { pick: { entry: { name: string } } }[], _fetch: unknown, run: (item: unknown, file: unknown, report: () => void) => Promise<void>) => {
            await [firstGate, secondGate][batchNumber++]
            for (const item of items) await run(item, { name: item.pick.entry.name, data: new Uint8Array() }, () => {})
            return { completed: items.length, failed: 0, total: items.length }
        }) as never)
        let finished = false
        const importing = importProtonShare(LINK, '', { kind: 'folder', name: 'f', entries: [], trail: [] } as never, 'module', modules).then(() => { finished = true })
        await Promise.resolve()
        press({ picks: [{ entry: { linkId: 'one', name: 'one.risum', type: 2, size: 1 } as never, path: [] }], as: 'module' }, () => {})
        press({ picks: [{ entry: { linkId: 'two', name: 'two.risum', type: 2, size: 1 } as never, path: [] }], as: 'module' }, () => {})
        releaseFirst()
        await Promise.resolve()
        expect(finished).toBe(false)
        close()
        await Promise.resolve()
        expect(finished).toBe(false)
        releaseSecond()
        await importing
        expect(modules.mock.calls.map(([module]) => module.id)).toEqual(['first', 'second'])
        expect(finished).toBe(true)
    })
})

describe('a shared folder with one file to import downloads it without the browser (PROTON-LONE-FILE)', () => {
    const file = (linkId: string, name: string) => ({ linkId, name, type: 2, size: 1, mediaType: null })
    const folder = (linkId: string, name: string) => ({ linkId, name, type: 1, size: null, mediaType: null })
    const share = (...entries: unknown[]) => ({ kind: 'folder', name: 'f', entries, trail: [] }) as never

    beforeEach(async () => {
        vi.clearAllMocks()
        const { classifySharedImport } = await import('./shareTargetRouting')
        vi.mocked(classifySharedImport).mockImplementation((name) => name.endsWith('.charx') ? 'character' : null)
        const { runPrefetchedImportBatch } = await import('./importProgress')
        vi.mocked(runPrefetchedImportBatch).mockResolvedValue({ completed: 1, failed: 0, total: 1 } as never)
    })

    test('one bot and a readme: the bot downloads from the folder, no browser', async () => {
        const { openProtonBrowser } = await import('./protonBrowser.svelte')
        const { runPrefetchedImportBatch } = await import('./importProgress')
        const { importProtonShare } = await import('./protonImport')
        stageProtonEntry.mockResolvedValueOnce({ name: 'bot.charx', data: new Uint8Array([1]) })
        await importProtonShare(LINK, 'pw', share(file('r1', 'readme.txt'), file('b1', 'bot.charx')), 'character')
        expect(openProtonBrowser).not.toHaveBeenCalled()
        const [items, fetch] = vi.mocked(runPrefetchedImportBatch).mock.calls[0] as unknown as [{ pick: { entry: { name: string }, path: string[] } }[], (item: unknown, report: () => void) => Promise<unknown>]
        expect(items.map((item) => [item.pick.entry.name, item.pick.path])).toEqual([['bot.charx', []]])
        await fetch(items[0], () => {})
        expect(stageProtonEntry.mock.calls[0].slice(0, 3)).toEqual([LINK, 'pw', { linkId: 'b1', path: [], expectedSize: 1 }])
    })

    test('two files to import, or a folder inside, open the browser as before', async () => {
        const { openProtonBrowser } = await import('./protonBrowser.svelte')
        const { runPrefetchedImportBatch } = await import('./importProgress')
        const { importProtonShare } = await import('./protonImport')
        vi.mocked(openProtonBrowser).mockResolvedValue(undefined)
        await importProtonShare(LINK, '', share(file('a', 'a.charx'), file('b', 'b.charx')), 'character')
        await importProtonShare(LINK, '', share(folder('d', 'more'), file('a', 'a.charx')), 'character')
        await importProtonShare(LINK, '', share(file('r', 'readme.txt')), 'character')
        expect(openProtonBrowser).toHaveBeenCalledTimes(3)
        expect(runPrefetchedImportBatch).not.toHaveBeenCalled()
    })

    test('the Realm companion still asks first (browse)', async () => {
        const { openProtonBrowser } = await import('./protonBrowser.svelte')
        const { importProtonShare } = await import('./protonImport')
        vi.mocked(openProtonBrowser).mockResolvedValue(undefined)
        await importProtonShare(LINK, '', share(file('a', 'a.charx')), 'module', undefined, { browse: true })
        expect(openProtonBrowser).toHaveBeenCalledTimes(1)
    })
})

describe('no plugins through the bot, module and preset pages\' Proton import (2026-11-08)', () => {
    beforeEach(() => vi.clearAllMocks())

    test('a picked .js is skipped as unsupported, not installed', async () => {
        const { openProtonBrowser } = await import('./protonBrowser.svelte')
        const { runPrefetchedImportBatch } = await import('./importProgress')
        const { classifySharedImport } = await import('./shareTargetRouting')
        const { importProtonShare } = await import('./protonImport')
        vi.mocked(openProtonBrowser).mockImplementationOnce((async (...args: Parameters<typeof openProtonBrowser>) => {
            args[4]?.({ picks: [{ entry: { linkId: 'p', name: 'x.js', type: 2, size: 1 } as never, path: [] }], as: 'character' }, () => {})
        }) as never)
        let thrown: unknown = null
        vi.mocked(runPrefetchedImportBatch).mockImplementationOnce((async (items: unknown[], _fetch: unknown, run: (item: unknown, file: unknown, report: () => void) => Promise<void>) => {
            for (const item of items) { try { await run(item, { name: 'x.js', data: new Uint8Array([1]) }, () => {}) } catch (error) { thrown = error } }
            return { completed: 0, total: items.length }
        }) as never)
        vi.mocked(classifySharedImport).mockReturnValue('plugin')
        await importProtonShare(LINK, '', { kind: 'folder', name: 'f', entries: [], trail: [] } as never, 'character')
        expect(thrown).toBeTruthy()
        expect(alertError).toHaveBeenCalled()
    })
})
