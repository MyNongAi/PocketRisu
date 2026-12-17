/**
 * Row model for the character manager: one entry per live, deactivated or
 * trashed character, keyed by chaId. Pure; the Svelte component derives it
 * from the DB and re-derives on change.
 */
import type { Database, folder } from './storage/database.svelte'
import { matchesCatalogText } from './gui/catalogSearch'
import { getCharacterAssetCount } from './gui/characterAssetCount'
import { isRealmAssetRecoveryAvailable, shownMissingAssetCount } from './gui/titleColors'
import { localOriginOf, resolveCharacterSourceBadge, type CharacterSourceBadge } from './gui/characterSourceBadge'
import { isDeactivatedSystemFolder } from './deactivatedCharacterFolders'
import { isFolderEntry, type OrderEntry } from './characterOrder'
import type { SidebarInsertTarget } from '../lib/SideBars/sidebarDrag'

export interface ManagerEntry {
    chaId: string
    /** Index into db.characters, or -1 for deactivated stubs. */
    index: number
    name: string
    image: string
    chatCount: number
    assetCount: number
    sourceBadge: CharacterSourceBadge
    sourceRecorded: boolean
    missingAssetCount: number
    realmRecoveryAvailable: boolean
    titleColor?: string
    lastInteraction: number
    creationDate: number
    /** When this install imported the card; 0 for cards that predate the field. */
    importedAt: number
    pending: 'deactivate' | 'trash' | null
    archived: boolean
    hidden: boolean
    trashed: boolean
}

export type ManagerSort = 'order' | 'recent' | 'name' | 'created' | 'chats'
export type ManagerFilter = 'all' | 'hidden' | 'archived'

export function buildManagerEntries(db: Database, pending: ReadonlyMap<string, { trash: boolean }> = new Map()): Map<string, ManagerEntry> {
    const hidden = new Set(db.nodeOnlyHiddenCharacterIds ?? [])
    const out = new Map<string, ManagerEntry>()
    for (let i = 0; i < db.characters.length; i++) {
        const c = db.characters[i]
        if (!c?.chaId || c.chaId === '§temp' || c.chaId === '§playground') continue
        const source = resolveCharacterSourceBadge(c.sourceInfo?.label, localOriginOf(c))
        out.set(c.chaId, {
            chaId: c.chaId,
            index: i,
            name: c.name || 'Unnamed',
            image: c.image ?? '',
            chatCount: c.chats?.length ?? 0,
            assetCount: getCharacterAssetCount(c),
            sourceBadge: source.label,
            sourceRecorded: source.recorded,
            missingAssetCount: shownMissingAssetCount(c.sourceInfo),
            realmRecoveryAvailable: isRealmAssetRecoveryAvailable(c),
            titleColor: c.titleColor,
            lastInteraction: c.lastInteraction ?? 0,
            creationDate: c.creation_date ?? 0,
            importedAt: c.importedAt ?? c.sourceInfo?.importedAt ?? 0,
            pending: pending.has(c.chaId) ? (pending.get(c.chaId)!.trash ? 'trash' : 'deactivate') : null,
            archived: false,
            hidden: hidden.has(c.chaId),
            trashed: !!c.trashTime,
        })
    }
    for (const stub of db.nodeOnlyArchivedCharacters ?? []) {
        if (!stub?.chaId || out.has(stub.chaId)) continue
        const source = resolveCharacterSourceBadge(stub.sourceInfo?.label, localOriginOf(stub))
        out.set(stub.chaId, {
            chaId: stub.chaId,
            index: -1,
            name: stub.name || 'Unnamed',
            image: stub.image ?? '',
            chatCount: stub.chatCount ?? 0,
            assetCount: Math.max(0, Number(stub.assetCount) || 0),
            sourceBadge: source.label,
            sourceRecorded: source.recorded,
            missingAssetCount: shownMissingAssetCount(stub.sourceInfo),
            realmRecoveryAvailable: isRealmAssetRecoveryAvailable(stub),
            titleColor: stub.titleColor,
            lastInteraction: stub.lastInteraction ?? 0,
            creationDate: stub.creation_date ?? 0,
            importedAt: (stub as { importedAt?: number }).importedAt ?? stub.sourceInfo?.importedAt ?? 0,
            pending: null,
            archived: true,
            hidden: hidden.has(stub.chaId),
            trashed: !!stub.trashedAt,
        })
    }
    return out
}

export function matchesSearch(name: string, search: string): boolean {
    return matchesCatalogText(name, search)
}

/**
 * Characters a folder-name match shows. As in the sidebar, a folder whose
 * name matches the search shows all of its characters; an idle-age folder
 * never matches by its name (short, common keystrokes like "비", "일" or
 * digits), only by its members.
 */
export function folderNameMatchIds(order: readonly (string | folder)[], search: string): Set<string> {
    const ids = new Set<string>()
    if (!search) return ids
    for (const entry of order) {
        if (typeof entry === 'string' || isDeactivatedSystemFolder(entry) || !matchesSearch(entry.name, search)) continue
        for (const id of entry.data) ids.add(id)
    }
    return ids
}

export function matchesFilter(entry: ManagerEntry, filter: ManagerFilter): boolean {
    if (filter === 'hidden') return entry.hidden
    if (filter === 'archived') return entry.archived
    return true
}

/** Flat sort for every mode except 'order' (which follows characterOrder). */
export function sortEntries(entries: ManagerEntry[], sort: ManagerSort): ManagerEntry[] {
    const list = [...entries]
    const byName = (a: ManagerEntry, b: ManagerEntry) => a.name.localeCompare(b.name)
    switch (sort) {
        case 'recent':
            return list.sort((a, b) => (b.lastInteraction - a.lastInteraction) || byName(a, b))
        case 'name':
            return list.sort(byName)
        case 'created':
            return list.sort((a, b) => (b.creationDate - a.creationDate) || byName(a, b))
        case 'chats':
            return list.sort((a, b) => (b.chatCount - a.chatCount) || byName(a, b))
        default:
            return list
    }
}

/** One block of the grid's 'order' view: a folder, or a run of loose characters between folders. */
export interface GridSection {
    key: string
    folder?: folder
    items: ManagerEntry[]
    /** Offset of the first item in the flattened grid, so a paging window can cut across sections. */
    start: number
}

/**
 * Where a thumbnail dropped in the grid goes in the rail order: before the
 * tile it now sits in front of (`nextId`), else after the one before it
 * (`prevId`), in `folderId` or at the top level. Placing by neighbour, not
 * by position, leaves the characters the grid does not draw (trashed, a page
 * not yet shown) where they are. Null when a neighbour is not where the grid
 * showed it.
 */
export function gridDropTarget(
    order: readonly OrderEntry[],
    folderId: string | undefined,
    prevId?: string,
    nextId?: string,
): SidebarInsertTarget | null {
    if (folderId !== undefined) {
        const target = order.find((entry): entry is folder => isFolderEntry(entry) && entry.id === folderId)
        if (!target) return null
        if (nextId) return target.data.includes(nextId) ? { kind: 'folder', folderId, index: target.data.indexOf(nextId) } : null
        if (prevId) return target.data.includes(prevId) ? { kind: 'folder', folderId, index: target.data.indexOf(prevId) + 1 } : null
        return { kind: 'folder', folderId, index: target.data.length }
    }
    const at = (id: string) => order.findIndex((entry) => entry === id)
    if (nextId) return at(nextId) >= 0 ? { kind: 'root', index: at(nextId) } : null
    if (prevId) return at(prevId) >= 0 ? { kind: 'root', index: at(prevId) + 1 } : null
    return null
}

/**
 * The rail sequence as grid sections: one per folder (empty ones only when
 * `keepEmptyFolders`) and untitled runs of loose characters between them.
 * Trashed, invisible and repeated characters are skipped.
 */
export function buildGridSections(
    order: OrderEntry[],
    entries: Map<string, ManagerEntry>,
    visible: (entry: ManagerEntry) => boolean,
    keepEmptyFolders: boolean,
): GridSection[] {
    const sections: Omit<GridSection, 'start'>[] = []
    const seen = new Set<string>()
    const take = (id: string, into: ManagerEntry[]) => {
        const e = entries.get(id)
        if (e && !e.trashed && !seen.has(id) && visible(e)) { seen.add(id); into.push(e) }
    }
    for (const entry of order) {
        if (isFolderEntry(entry)) {
            const items: ManagerEntry[] = []
            entry.data.forEach((id) => take(id, items))
            if (items.length > 0 || keepEmptyFolders) sections.push({ key: `folder:${entry.id}`, folder: entry, items })
        } else {
            let last = sections[sections.length - 1]
            if (!last || last.folder) sections.push(last = { key: `loose:${sections.length}`, items: [] })
            take(entry, last.items)
        }
    }
    let start = 0
    return sections.filter((s) => s.folder || s.items.length > 0).map((s) => {
        const out = { ...s, start }
        start += s.items.length
        return out
    })
}
