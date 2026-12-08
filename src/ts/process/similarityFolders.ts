import { v4 } from 'uuid'
import {
    duplicateNameSimilarity,
    findHighSimilarityNameGroups,
    normalizeDuplicateName,
} from '../sourceCollectionDuplicates'
import { FAVORITES_FOLDER_ID, FAVORITES_FOLDER_MARKER } from '../favoritesFolder'

export interface SimilarityCandidateInfo {
    kind: 'character' | 'module'
    key: string
}

export interface SimilarityCharacterFolder {
    id: string
    name: string
    data: string[]
    color: string
    favorite?: boolean
    duplicateCandidate?: SimilarityCandidateInfo
    // The markers of the other generated folders (storage/database.svelte.ts).
    nodeOnlySystem?: string
    nodeOnlyCreatorKey?: string
    nodeOnlyLinkFolder?: boolean
    sourceInfo?: unknown
}

export interface SimilarityModuleFolder {
    id: string
    name: string
    duplicateCandidate?: SimilarityCandidateInfo
    titleColor?: string
    favorite?: boolean
    sortOrder?: number
}

export interface SimilarityFolderDatabase {
    characters: Array<{ chaId?: string, name?: unknown, sourceInfo?: { label?: string } }>
    characterOrder: Array<string | SimilarityCharacterFolder>
    modules: Array<{ id?: string, name?: unknown, folderId?: string, sourceInfo?: { label?: string } }>
    moduleFolders?: SimilarityModuleFolder[]
    moduleActivationHistory?: string[]
}

const SIMILARITY_THRESHOLD = 0.9

/**
 * A folder the user filed bots into by hand: one they made, or the ★
 * favorites. Not [유사 후보], [제작자], [링크], a source folder or the
 * deactivated buckets, which the app fills itself.
 */
function isManualCharacterFolder(entry: SimilarityCharacterFolder): boolean {
    if(entry.id === FAVORITES_FOLDER_ID || entry.nodeOnlySystem === FAVORITES_FOLDER_MARKER) return true
    return !entry.duplicateCandidate
        && !entry.nodeOnlySystem
        && !entry.nodeOnlyCreatorKey
        && !entry.nodeOnlyLinkFolder
        && !entry.sourceInfo
}

/**
 * Bots the user filed into a folder by hand stay there when a near-duplicate
 * arrives, and are left out of [유사 후보] (SIMILAR-SKIPS-MANUAL-FOLDERS, the
 * user's request, 2026-12-09).
 */
function excludeManuallyFiled<T extends { chaId?: string }>(
    characters: readonly T[],
    order: SimilarityFolderDatabase['characterOrder'],
): T[] {
    const filed = new Set<string>()
    for(const entry of order){
        if(typeof entry !== 'string' && isManualCharacterFolder(entry)) for(const id of entry.data) filed.add(id)
    }
    if(filed.size === 0) return [...characters]
    return characters.filter((character) => !character.chaId || !filed.has(character.chaId))
}

function createUniqueId(
    db: SimilarityFolderDatabase,
    createId: () => string,
    reserved: Set<string> = new Set(),
): string {
    const used = new Set<string>()
    for(const character of db.characters) if(character.chaId) used.add(character.chaId)
    for(const entry of db.characterOrder){
        if(typeof entry === 'string') used.add(entry)
        else if(entry.id) used.add(entry.id)
    }
    for(const module of db.modules) if(module.id) used.add(module.id)
    for(const folder of db.moduleFolders ?? []) used.add(folder.id)
    for(const id of reserved) used.add(id)

    for(let attempt = 0; attempt < 100; attempt++){
        const id = createId()
        if(id && !used.has(id)){
            reserved.add(id)
            return id
        }
    }
    throw new Error('Could not allocate a unique similarity folder id')
}

function folderName(label: string, count: number, sourceLabels: readonly string[]): string {
    const sources = [...new Set(sourceLabels.filter(Boolean))].join(' · ')
    return `[유사 후보] ${label} · ${count}개${sources ? ` · ${sources}` : ''}`
}

function similarityComponent<T extends { name?: unknown }>(items: readonly T[], seed: T): T[] {
    const component: T[] = [seed]
    const included = new Set<T>(component)

    for(let cursor = 0; cursor < component.length; cursor++){
        const current = component[cursor]
        for(const candidate of items){
            if(included.has(candidate)) continue
            if(duplicateNameSimilarity(current.name, candidate.name) < SIMILARITY_THRESHOLD) continue
            included.add(candidate)
            component.push(candidate)
        }
    }
    return component
}

/** Groups of two or more items whose names are near-duplicates (the [유사 후보] rule). */
export function similarNameGroups<T extends { name?: unknown }>(items: readonly T[]): T[][] {
    const seen = new Set<T>()
    const groups: T[][] = []
    for(const item of items){
        if(seen.has(item)) continue
        const component = similarityComponent(items, item)
        for(const member of component) seen.add(member)
        if(component.length >= 2) groups.push(component)
    }
    return groups
}

/** A [유사 후보] folder's name for these members. */
export function similarityFolderName(members: readonly { name?: unknown, sourceInfo?: { label?: string } }[]): string {
    const representative = members[0]
    const label = typeof representative?.name === 'string' ? representative.name.trim() : normalizeDuplicateName(representative?.name)
    return folderName(label, members.length, members.map((member) => member.sourceInfo?.label ?? ''))
}

function promoteModuleGroups(db: SimilarityFolderDatabase, groups: readonly string[][]): void {
    const promoted = new Set(groups.flat())
    const history = (db.moduleActivationHistory ?? []).filter((id) => !promoted.has(id))
    // History is oldest -> newest. Append groups in reverse display order so
    // the first generated folder receives the newest (topmost) anchor.
    for(const ids of [...groups].reverse()) history.push(...ids)
    db.moduleActivationHistory = history
}

function normalizeSimilarityModuleFolders(value: unknown): SimilarityModuleFolder[] {
    if(!Array.isArray(value)) return []
    const ids = new Set<string>()
    const folders: SimilarityModuleFolder[] = []
    for(const entry of value){
        if(!entry || typeof entry !== 'object') continue
        const folder = entry as Partial<SimilarityModuleFolder>
        if(typeof folder.id !== 'string' || !folder.id || ids.has(folder.id)) continue
        ids.add(folder.id)
        folders.push({
            ...folder,
            id: folder.id,
            name: typeof folder.name === 'string' ? folder.name : '',
        })
    }
    return folders
}

export function organizeAllCharacterSimilarityFolders(
    db: SimilarityFolderDatabase,
    createId: () => string = v4,
): void {
    const groups = findHighSimilarityNameGroups(excludeManuallyFiled(db.characters, db.characterOrder), SIMILARITY_THRESHOLD)
        .map((group) => ({
            ...group,
            members: group.members.filter((character) => typeof character.chaId === 'string' && !!character.chaId),
        }))
        .filter((group) => group.members.length > 1)
    const candidateIds = new Set(groups.flatMap((group) => group.members.map((character) => character.chaId!)))
    const oldFolders = new Map(
        db.characterOrder
            .filter((entry): entry is SimilarityCharacterFolder => typeof entry !== 'string' && entry.duplicateCandidate?.kind === 'character')
            .map((folder) => [folder.duplicateCandidate!.key, folder]),
    )
    const reservedIds = new Set<string>()
    const baseOrder: Array<string | SimilarityCharacterFolder> = []
    for(const entry of db.characterOrder){
        if(typeof entry === 'string'){
            if(!candidateIds.has(entry)) baseOrder.push(entry)
            continue
        }
        if(entry.duplicateCandidate?.kind === 'character'){
            for(const id of entry.data){
                if(!candidateIds.has(id) && !baseOrder.includes(id)) baseOrder.push(id)
            }
            continue
        }
        baseOrder.push({ ...entry, data: entry.data.filter((id) => !candidateIds.has(id)) })
    }
    const folders = groups.map((group) => {
        const existing = oldFolders.get(group.key)
        return {
            id: existing?.id ?? createUniqueId(db, createId, reservedIds),
            name: folderName(
                group.label,
                group.members.length,
                group.members.map((member) => member.sourceInfo?.label ?? ''),
            ),
            data: group.members.map((character) => character.chaId!),
            color: existing?.color ?? 'yellow',
            duplicateCandidate: { kind: 'character', key: group.key } as const,
        }
    })
    db.characterOrder = [...folders, ...baseOrder]
}

export function organizeAllModuleSimilarityFolders(
    db: SimilarityFolderDatabase,
    createId: () => string = v4,
): void {
    const groups = findHighSimilarityNameGroups(db.modules, SIMILARITY_THRESHOLD)
        .map((group) => ({
            ...group,
            members: group.members.filter((module) => typeof module.id === 'string' && !!module.id),
        }))
        .filter((group) => group.members.length > 1)
    const candidateIds = new Set(groups.flatMap((group) => group.members.map((module) => module.id!)))
    const normalizedFolders = normalizeSimilarityModuleFolders(db.moduleFolders)
    const oldFolders = new Map(
        normalizedFolders
            .filter((folder) => folder.duplicateCandidate?.kind === 'module')
            .map((folder) => [folder.duplicateCandidate!.key, folder]),
    )
    const reservedIds = new Set<string>()
    const oldGeneratedIds = new Set(
        normalizedFolders
            .filter((folder) => folder.duplicateCandidate?.kind === 'module')
            .map((folder) => folder.id),
    )
    const baseFolders = normalizedFolders.filter((folder) => folder.duplicateCandidate?.kind !== 'module')
    for(const module of db.modules){
        if(module.folderId && oldGeneratedIds.has(module.folderId) && !candidateIds.has(module.id ?? '')){
            delete module.folderId
        }
    }
    const folderGroups = groups.map((group) => {
        const existing = oldFolders.get(group.key)
        const folder: SimilarityModuleFolder = {
            ...existing,
            id: existing?.id ?? createUniqueId(db, createId, reservedIds),
            name: folderName(
                group.label,
                group.members.length,
                group.members.map((member) => member.sourceInfo?.label ?? ''),
            ),
            duplicateCandidate: { kind: 'module', key: group.key },
        }
        const moduleIds = group.members.map((module) => module.id!)
        for(const module of group.members) module.folderId = folder.id
        return { folder, moduleIds }
    })
    db.moduleFolders = [...folderGroups.map((entry) => entry.folder), ...baseFolders]
    promoteModuleGroups(db, folderGroups.map((entry) => entry.moduleIds))
}

export function organizeAllSimilarityFolders(
    db: SimilarityFolderDatabase,
    createId: () => string = v4,
): void {
    organizeAllCharacterSimilarityFolders(db, createId)
    organizeAllModuleSimilarityFolders(db, createId)
}

export function organizeImportedCharacterSimilarity(
    db: SimilarityFolderDatabase,
    characterId: string,
    createId: () => string = v4,
): void {
    const pool = excludeManuallyFiled(db.characters, db.characterOrder)
    const seed = pool.find((character) => character.chaId === characterId)
    if(!seed) return
    const members = similarityComponent(pool, seed)
        .filter((character) => typeof character.chaId === 'string' && !!character.chaId)
        .sort((left, right) => db.characters.indexOf(left) - db.characters.indexOf(right))
    if(members.length < 2) return

    const memberIds = new Set(members.map((character) => character.chaId!))
    const existing = db.characterOrder.find((entry): entry is SimilarityCharacterFolder =>
        typeof entry !== 'string'
        && entry.duplicateCandidate?.kind === 'character'
        && entry.data.some((id) => memberIds.has(id)),
    )
    const baseOrder: Array<string | SimilarityCharacterFolder> = []
    for(const entry of db.characterOrder){
        if(typeof entry === 'string'){
            if(!memberIds.has(entry)) baseOrder.push(entry)
            continue
        }
        const remaining = entry.data.filter((id) => !memberIds.has(id))
        if(entry.id === existing?.id){
            // A generated folder can become stale after a rename. Keep its old
            // non-matching members visible at root instead of duplicating the
            // folder id or silently hiding those characters.
            for(const id of remaining) if(!baseOrder.includes(id)) baseOrder.push(id)
        }
        else if(remaining.length > 0) baseOrder.push({ ...entry, data: remaining })
    }
    const representative = members[0]
    const key = normalizeDuplicateName(representative.name)
    db.characterOrder = [{
        id: existing?.id ?? createUniqueId(db, createId),
        name: folderName(
            typeof representative.name === 'string' ? representative.name.trim() : key,
            members.length,
            members.map((member) => member.sourceInfo?.label ?? ''),
        ),
        data: members.map((character) => character.chaId!),
        color: existing?.color ?? 'yellow',
        duplicateCandidate: { kind: 'character', key },
    }, ...baseOrder]
}

export function organizeImportedModuleSimilarity(
    db: SimilarityFolderDatabase,
    moduleId: string,
    createId: () => string = v4,
): void {
    const seed = db.modules.find((module) => module.id === moduleId)
    if(!seed) return
    const members = similarityComponent(db.modules, seed)
        .filter((module) => typeof module.id === 'string' && !!module.id)
        .sort((left, right) => db.modules.indexOf(left) - db.modules.indexOf(right))
    if(members.length < 2) return

    const memberIds = new Set(members.map((module) => module.id!))
    const folders = normalizeSimilarityModuleFolders(db.moduleFolders)
    const moduleById = new Map(db.modules.map((module) => [module.id, module]))
    const existing = folders.find((folder) =>
        folder.duplicateCandidate?.kind === 'module'
        && [...memberIds].some((id) => moduleById.get(id)?.folderId === folder.id),
    )
    const baseFolders = folders.filter((folder) => folder.id !== existing?.id)
    const representative = members[0]
    const key = normalizeDuplicateName(representative.name)
    const generated: SimilarityModuleFolder = {
        ...existing,
        id: existing?.id ?? createUniqueId(db, createId),
        name: folderName(
            typeof representative.name === 'string' ? representative.name.trim() : key,
            members.length,
            members.map((member) => member.sourceInfo?.label ?? ''),
        ),
        duplicateCandidate: { kind: 'module', key },
    }
    if(existing){
        for(const module of db.modules){
            if(module.folderId === existing.id && !memberIds.has(module.id ?? '')) delete module.folderId
        }
    }
    for(const module of members) module.folderId = generated.id
    db.moduleFolders = [generated, ...baseFolders]
    promoteModuleGroups(db, [members.map((module) => module.id!)])
}
