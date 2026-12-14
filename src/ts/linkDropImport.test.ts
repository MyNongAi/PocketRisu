import { beforeEach, describe, expect, test, vi } from 'vitest'

const importCharacterLink = vi.fn(async (_url: string) => true)
const importModuleLink = vi.fn(async (_url: string) => true)
const openImportedCharacter = vi.fn()
const notifyWarning = vi.fn()
const BEFORE = new Set(['already-there'])

vi.mock('./characters', () => ({
    importCharacterLink: (url: string) => importCharacterLink(url),
    characterIdsNow: () => BEFORE,
    openImportedCharacter: (before: unknown) => openImportedCharacter(before),
}))
vi.mock('./process/moduleImport', () => ({ importModuleLink: (url: string) => importModuleLink(url) }))
vi.mock('./alert', () => ({ notifyWarning: (msg: unknown) => notifyWarning(msg) }))
vi.mock('src/lang', () => ({ language: { linkDropUnsupported: 'unsupported link' } }))

const { findDroppedLink } = await import('./droppedLink')
const { importDroppedLink } = await import('./linkDropImport')

const realm = 'https://realm.risuai.net/character/0b8a4c55-3a63-4b8e-9c2c-1d3f5b2a7e10'

beforeEach(() => {
    importCharacterLink.mockClear().mockResolvedValue(true)
    importModuleLink.mockClear().mockResolvedValue(true)
    openImportedCharacter.mockClear()
    notifyWarning.mockClear()
})

const share = 'https://drive.proton.me/urls/ABC#key_1-2'

describe('findDroppedLink', () => {
    test('extracts in reading order across lines, without tracking parameters or punctuation', () => {
        expect(findDroppedLink(`글 https://example.com\n(https://drive.proton.me/urls/ABC/?utm=x#key_1-2). 끝\n${realm}`)).toBe(share)
        expect(findDroppedLink(`글 [${realm}], 끝 ${share}`)).toBe(realm)
        expect(findDroppedLink(`${share}\nhttps://drive.proton.me/urls/DEF#other`)).toBe(share)
        expect(findDroppedLink('참고 realm.risuai.net/character/abc!')).toBe('realm.risuai.net/character/abc')
        expect(findDroppedLink(`${share},${realm}`)).toBe(share)
        expect(findDroppedLink('drive.proton.me/urls/A-B_C#key')).toBe('https://drive.proton.me/urls/A-B_C#key')
        expect(findDroppedLink('링크가 없는 글')).toBeNull()
    })

    test('unwraps both plain and encoded warning pages before checking either kind of link', () => {
        for (const link of [share, realm]) {
            expect(findDroppedLink(`앞 https://unsafelink.com/${link} 뒤`)).toBe(link)
            expect(findDroppedLink(`앞 https://unsafelink.com/${encodeURIComponent(link)} 뒤`)).toBe(link)
        }
    })
})

describe('importDroppedLink', () => {
    test('plain text on the module page goes to the module popup importer only', async () => {
        await importDroppedLink(findDroppedLink(`자료\n${share} 확인`), 'module')
        expect(importModuleLink).toHaveBeenCalledWith(share)
        expect(importCharacterLink).not.toHaveBeenCalled()
    })

    test('missing links warn once without opening an importer', async () => {
        await expect(importDroppedLink(null, 'module')).resolves.toBe(false)
        expect(notifyWarning).toHaveBeenCalledExactlyOnceWith('unsupported link')
        expect(importModuleLink).not.toHaveBeenCalled()
        expect(importCharacterLink).not.toHaveBeenCalled()
    })

    test('anywhere in the app, the link imports as the bot Proton box imports it', async () => {
        await expect(importDroppedLink(realm, 'character')).resolves.toBe(true)
        expect(importCharacterLink).toHaveBeenCalledWith(realm)
        expect(importModuleLink).not.toHaveBeenCalled()
        expect(notifyWarning).not.toHaveBeenCalled()
    })

    test('the bot it brought is handed to the "go to the character on import" check, with the bots there before', async () => {
        await importDroppedLink(realm, 'character')
        expect(openImportedCharacter).toHaveBeenCalledWith(BEFORE)
    })

    test('on the module page, as that page\'s Proton box imports it', async () => {
        await expect(importDroppedLink(realm, 'module')).resolves.toBe(true)
        expect(importModuleLink).toHaveBeenCalledWith(realm)
        expect(importCharacterLink).not.toHaveBeenCalled()
        expect(openImportedCharacter).not.toHaveBeenCalled()
    })

    test('a link neither box can import says so, with no file picker', async () => {
        importCharacterLink.mockResolvedValue(false)
        await expect(importDroppedLink('https://example.com/page', 'character')).resolves.toBe(false)
        expect(notifyWarning).toHaveBeenCalledWith('unsupported link')
        expect(openImportedCharacter).not.toHaveBeenCalled()
    })
})
