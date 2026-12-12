import { describe, expect, it } from 'vitest'
import { filterFolderGroups, folderDepth, folderTree, foldersMatchingByName, groupByFolder, isFolderCollapsed, nestGroups, shownInside } from './folders'

const folders = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]

describe('groupByFolder', () => {
    it('groups indexes by folder in folder order, uncategorized last', () => {
        const groups = groupByFolder(['b', undefined, 'a', 'b'], folders)
        expect(groups.map(g => [g.folder?.id ?? null, g.indexes])).toEqual([
            ['a', [2]],
            ['b', [0, 3]],
            [null, [1]],
        ])
    })

    it('treats items pointing at a missing folder as uncategorized', () => {
        const groups = groupByFolder(['gone', 'a'], folders)
        expect(groups.find(g => g.folder === null)?.indexes).toEqual([0])
    })

    it('always yields an uncategorized group even with no folders', () => {
        const groups = groupByFolder([undefined, undefined], [])
        expect(groups).toEqual([{ folder: null, indexes: [0, 1] }])
    })
})

describe('isFolderCollapsed', () => {
    it('keeps ordinary lists open by default and respects saved collapse exceptions', () => {
        expect(isFolderCollapsed('a', new Set())).toBe(false)
        expect(isFolderCollapsed('a', new Set(['a']))).toBe(true)
    })

    it('starts module folders and newly imported folders closed, but preserves explicit expansion', () => {
        expect(isFolderCollapsed('a', new Set(), true)).toBe(true)
        expect(isFolderCollapsed('new-folder', new Set(['a']), true)).toBe(true)
        expect(isFolderCollapsed('a', new Set(['a']), true)).toBe(false)
    })

    it('leaves uncategorized modules visible with either default', () => {
        expect(isFolderCollapsed('', new Set(), true)).toBe(false)
        expect(isFolderCollapsed('', new Set(['']), true)).toBe(true)
    })
})

describe('folders in folders', () => {
    const a = { id: 'a', name: 'A' }
    const a1 = { id: 'a1', name: 'A1', nodeOnlyParentFolderId: 'a' }
    const b = { id: 'b', name: 'B' }
    const deep = { id: 'deep', name: 'Deep', nodeOnlyParentFolderId: 'a1' }
    const lost = { id: 'lost', name: 'Lost', nodeOnlyParentFolderId: 'gone' }

    it('resolves the parent; a missing parent or the folder itself leaves it on top', () => {
        const folders = [a, a1, b, deep, lost]
        expect(shownInside(a1, folders)).toBe('a')
        // Folders nest at any depth now (FolderedList limits how deep the user goes).
        expect(shownInside(deep, folders)).toBe('a1')
        expect(shownInside(lost, folders)).toBeUndefined()
        expect(shownInside({ id: 'self', name: 'S', nodeOnlyParentFolderId: 'self' }, folders)).toBeUndefined()
    })

    it('puts each folder right after the one it is shown inside', () => {
        const folders = [a1, b, a]
        expect(folderTree(folders).map(({ folder, depth }) => `${folder.id}:${depth}`)).toEqual(['b:0', 'a:0', 'a1:1'])
    })

    it('nests groups and keeps the uncategorized group and orphans in place', () => {
        const folders = [a, a1, b]
        const groups = groupByFolder(['a1', 'b', undefined], folders)
        expect(nestGroups(groups, folders).map(({ group, depth }) => `${group.folder?.id ?? '-'}:${depth}`))
            .toEqual(['a:0', 'a1:1', 'b:0', '-:0'])
        // The parent group was filtered out: the child shows on its own.
        expect(nestGroups(groups.filter((group) => group.folder?.id !== 'a'), folders).map(({ group }) => group.folder?.id ?? '-'))
            .toEqual(['a1', 'b', '-'])
    })

    it('nests deeper, depth first, and leaves a loop on top', () => {
        const folders = [deep, b, a1, a]
        expect(folderTree(folders).map(({ folder, depth }) => `${folder.id}:${depth}`)).toEqual(['b:0', 'a:0', 'a1:1', 'deep:2'])
        expect(folderDepth(deep, folders)).toBe(2)
        const x = { id: 'x', name: 'X', nodeOnlyParentFolderId: 'y' }
        const y = { id: 'y', name: 'Y', nodeOnlyParentFolderId: 'x' }
        expect(shownInside(x, [x, y])).toBeUndefined()
        expect(folderTree([x, y]).map(({ folder, depth }) => `${folder.id}:${depth}`)).toEqual(['x:0', 'y:0'])
    })
})

describe('foldersMatchingByName (2026-11-08)', () => {
    const f = (id: string, name: string, parent?: string) => ({ id, name, nodeOnlyParentFolderId: parent }) as never
    const folders = [f('h', '히로인'), f('hs', '시즌2', 'h'), f('hss', '외전', 'hs'), f('o', '기타'), f('ho', '히로인 모음2')]

    it('finds a folder by its name, with the folders shown inside it at any depth', () => {
        expect([...foldersMatchingByName(folders, '히로인')].sort()).toEqual(['h', 'ho', 'hs', 'hss'])
        expect([...foldersMatchingByName(folders, '시즌')].sort()).toEqual(['hs', 'hss'])
        // As item titles are matched: spaces ignored, an initial-consonant query too.
        expect([...foldersMatchingByName(folders, 'ㅎㄹㅇ')].sort()).toEqual(['h', 'ho', 'hs', 'hss'])
    })

    it('finds nothing for an empty query or no match', () => {
        expect(foldersMatchingByName(folders, '').size).toBe(0)
        expect(foldersMatchingByName(folders, '없는폴더').size).toBe(0)
    })
})

describe('filterFolderGroups', () => {
    const all = groupByFolder(['a', 'b', 'a', 'missing'], folders)
    const labels = ['Alpha', 'Beta', 'Gamma', 'delta']

    it('keeps original indexes and leaves the full drag order intact', () => {
        expect(filterFolderGroups(all, labels, ' GAM ')).toEqual([{ folder: folders[0], indexes: [2] }])
        expect(filterFolderGroups(all, labels, 'delta')).toEqual([{ folder: null, indexes: [3] }])
        expect(filterFolderGroups(all, labels, '   ')).toBe(all)
        expect(all[0].indexes).toEqual([0, 2])
    })

    it('keeps interleaved module block keys and standalone row placement', () => {
        const blocks = [{ folder: null, key: 'root:0', promotedRoot: true, indexes: [0, 2] }]
        expect(filterFolderGroups(blocks, labels, 'gamma')).toEqual([{ ...blocks[0], indexes: [2] }])
        expect(blocks[0].indexes).toEqual([0, 2])
    })

    it('does not leave empty headers for unmatched searches', () => {
        expect(filterFolderGroups(all, labels, 'unmatched')).toEqual([])
    })
})
