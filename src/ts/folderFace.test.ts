// FOLDER-FACE-RECENT
import { describe, expect, it } from 'vitest'
import type { folder } from './storage/database.svelte'
import { characterRecency, folderFaces, type FaceCandidate } from './folderFace'
import { folderChildren, interleaveFolderSlots, railRecencySnapshot } from './folderNesting'
import { promoteNewlyImportedCharacter, promoteRecentlyViewedCharacter } from './characterRecentOrder'
import { organizeImportedCharacterSimilarity } from './process/similarityFolders'
import { creatorsOf, placeImportedByCreator } from './creatorFolders'

const face = (img: string, recency: number): FaceCandidate => ({ img, recency })

describe('characterRecency', () => {
    it('takes the later of the last use and the time it was received', () => {
        expect(characterRecency({ lastInteraction: 100, importedAt: 50 })).toBe(100)
        expect(characterRecency({ lastInteraction: 0, importedAt: 500 })).toBe(500)
        expect(characterRecency({ sourceInfo: { importedAt: 70 } })).toBe(70)
        expect(characterRecency({ lastInteraction: Number.NaN })).toBe(0)
        expect(characterRecency(undefined)).toBe(0)
    })
})

describe('folderFaces', () => {
    it('shows the bot used or received last, not the first one listed', () => {
        const faces = folderFaces(new Map([['A', [face('old.png', 10), face('new.png', 90), face('mid.png', 50)]]]), new Map())
        expect(faces.get('A')?.img).toBe('new.png')
    })

    it('counts the folders shown inside, however deep', () => {
        const members = new Map([
            ['A', [face('a.png', 10)]],
            ['B', [face('b.png', 20)]],
            ['C', [face('c.png', 99)]],
        ])
        const faces = folderFaces(members, new Map([['A', ['B']], ['B', ['C']]]))
        expect(faces.get('A')?.img).toBe('c.png')
        expect(faces.get('B')?.img).toBe('c.png')
        expect(faces.get('C')?.img).toBe('c.png')
    })

    it('keeps the first bot when none was ever used, and skips bots without a picture', () => {
        const faces = folderFaces(new Map([
            ['A', [face('first.png', 0), face('second.png', 0)]],
            ['B', [face('', 99), face('pictured.png', 1)]],
            ['C', [face('', 5)]],
        ]), new Map([['A', ['C']]]))
        expect(faces.get('A')?.img).toBe('first.png')
        expect(faces.get('B')?.img).toBe('pictured.png')
        expect(faces.has('C')).toBe(false)
    })
})

describe('a bot received into a folder within a folder', () => {
    function receive() {
        const kim = (chaId: string, name: string, extra: Record<string, unknown> = {}) => ({ chaId, name, creator: 'Kim', ...extra })
        const db = {
            characters: [
                kim('k1', 'Totally Different', { lastInteraction: 300 }),
                kim('alice1', 'Alice Card v1', { lastInteraction: 200 }),
                { chaId: 'x', name: 'Someone Else', lastInteraction: 400 },
            ] as Array<{ chaId: string, name: string, creator?: string, favorite?: boolean, lastInteraction?: number, importedAt?: number }>,
            characterOrder: [
                'x',
                { id: 'creator', name: '[제작자] Kim', color: '', data: ['k1', 'alice1'], nodeOnlyCreatorKey: 'kim' },
            ] as Array<string | folder>,
            modules: [],
        }
        // The steps of appendImportedCharacter (characterCards.ts).
        db.characters.push(kim('alice2', 'Alice Card v2', { importedAt: 1000 }))
        const favorites = new Set<string>()
        db.characterOrder = promoteNewlyImportedCharacter(db.characterOrder, 'alice2', favorites)
        organizeImportedCharacterSimilarity(db, 'alice2', () => 'similar')
        db.characterOrder = placeImportedByCreator(db.characterOrder, 'alice2', creatorsOf(db.characters))
        db.characterOrder = promoteRecentlyViewedCharacter(db.characterOrder, 'alice2', favorites)
        return db
    }

    it('lifts the folders it sits in to the top, with the new bot first', () => {
        const { characterOrder } = receive()
        expect(characterOrder[0]).toMatchObject({ id: 'creator' })
        expect(characterOrder[1]).toMatchObject({ id: 'similar', nodeOnlyParentFolderId: 'creator', data: ['alice2', 'alice1'] })
    })

    it('shows the inner folder above the bots of the outer one, and the new face on both', () => {
        const db = receive()
        const recency = railRecencySnapshot(db.characters)
        const outer = db.characterOrder[0] as folder
        const inner = db.characterOrder[1] as folder
        const slots = interleaveFolderSlots(
            outer.data.map((id) => recency.get(id) ?? 0),
            [{ item: inner.id, recency: Math.max(...inner.data.map((id) => recency.get(id) ?? 0)) }],
        )
        expect(slots[0]).toEqual(['similar'])

        const members = new Map(db.characterOrder.filter((entry): entry is folder => typeof entry !== 'string').map((entry) => [
            entry.id,
            entry.data.map((id) => face(`${id}.png`, recency.get(id) ?? 0)),
        ]))
        const faces = folderFaces(members, folderChildren(db.characterOrder))
        expect(faces.get('creator')?.img).toBe('alice2.png')
        expect(faces.get('similar')?.img).toBe('alice2.png')
    })
})
