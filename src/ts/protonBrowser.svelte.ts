// State and pure helpers for the Proton folder browser
// (src/lib/Others/ProtonFolderBrowser.svelte).
//
// The importer opens the browser with the first listing. Each import press
// hands off a batch; the promise settles when the browser closes.

import { classifySharedImport, type ImportOrigin, type SharedImportKind } from './shareTargetRouting'
import type { ProtonEntry, ProtonInspectResult } from './protonShareClient'

/** One file the user chose, with the folders it sits in (outermost first). */
export interface ProtonPick {
    entry: ProtonEntry
    path: string[]
}

export type ProtonRowKind = 'folder' | SharedImportKind | 'unsupported'
export type ProtonBrowserMode = 'standard' | 'plugin'

export interface ProtonRow {
    entry: ProtonEntry
    kind: ProtonRowKind
    /** Files PocketRisu knows how to import; folders are opened, not picked. */
    importable: boolean
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function compareProtonRowsByName(a: ProtonRow, b: ProtonRow): number {
    const folderOrder = Number(b.kind === 'folder') - Number(a.kind === 'folder')
    return folderOrder || collator.compare(a.entry.name, b.entry.name)
}

/** Folders first, then files, each in natural order ("2" before "10"). */
export function buildProtonRows(entries: readonly ProtonEntry[], origin: ImportOrigin = 'character', mode: ProtonBrowserMode = 'standard'): ProtonRow[] {
    const rows = entries.map((entry): ProtonRow => {
        if (entry.type === 1) return { entry, kind: 'folder', importable: false }
        if (mode === 'plugin') return /\.(js|ts)$/i.test(entry.name)
            ? { entry, kind: 'plugin', importable: true }
            : { entry, kind: 'unsupported', importable: false }
        const kind = classifySharedImport(entry.name, entry.mediaType ?? '', origin)
        // No plugins here: the plugin page's Proton button installs them, with
        // its warning (protonImport.ts, 2026-11-08).
        return kind && kind !== 'plugin' ? { entry, kind, importable: true } : { entry, kind: 'unsupported', importable: false }
    })
    return rows.sort(compareProtonRowsByName)
}

/** Filter this folder without changing the rows or the user's picks. */
export function filterProtonRows(
    rows: readonly ProtonRow[],
    { query, onlyImportable, newestFirst }: { query: string; onlyImportable: boolean; newestFirst: boolean },
): { visible: ProtonRow[]; hiddenCount: number } {
    const search = query.trim().toLowerCase()
    const hiddenCount = onlyImportable ? rows.filter((row) => row.kind !== 'folder' && !row.importable).length : 0
    const visible = rows.filter((row) =>
        (!onlyImportable || row.kind === 'folder' || row.importable)
        && (!search || row.entry.name.toLowerCase().includes(search)))
    visible.sort((a, b) => {
        const folderOrder = Number(b.kind === 'folder') - Number(a.kind === 'folder')
        const timeOrder = newestFirst ? modificationTime(b.entry.modifiedAt) - modificationTime(a.entry.modifiedAt) : 0
        return folderOrder || timeOrder || compareProtonRowsByName(a, b)
    })
    return { visible, hiddenCount }
}

function modificationTime(ms: number | null | undefined): number {
    return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0
}

/** The local YYYY-MM-DD format used by the upstream Proton import dialog. */
export function formatProtonDate(ms: number | null | undefined): string {
    const time = modificationTime(ms)
    if (!time) return ''
    const date = new Date(time)
    if (Number.isNaN(date.getTime())) return ''
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function formatProtonSize(bytes: number | null | undefined): string {
    if (!bytes || bytes < 0) return ''
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export const protonBrowserState = $state<{
    open: boolean
    url: string
    password: string
    initial: ProtonInspectResult | null
    origin: ImportOrigin
    mode: ProtonBrowserMode
    session: number
    itemStates: Record<string, ProtonItemState>
}>({
    open: false,
    url: '',
    password: '',
    initial: null,
    origin: 'character',
    mode: 'standard',
    session: 0,
    itemStates: {},
})

export type ProtonItemState = { phase: 'importing' | 'done' | 'failed', error?: string }

/**
 * The files chosen, and what the user imports them as: a .charx or
 * .json is read as that. A file only one importer takes (.risum, an image
 * card, a preset) keeps its own kind (classifySharedImport).
 */
export interface ProtonBrowserChoice {
    picks: ProtonPick[]
    as: ImportOrigin
}

let resolveClose: (() => void) | null = null
let importPicks: ((choice: ProtonBrowserChoice, report: (pick: ProtonPick, state: ProtonItemState) => void) => void) | null = null
let confirmPicks: ((picks: ProtonPick[]) => Promise<boolean>) | null = null
let generation = 0
let attempts: Record<string, number> = {}

/** Show the browser on `initial` and resolve when it closes. */
export function openProtonBrowser(
    url: string,
    password: string,
    initial: ProtonInspectResult,
    origin: ImportOrigin = 'character',
    onImport?: (choice: ProtonBrowserChoice, report: (pick: ProtonPick, state: ProtonItemState) => void) => void,
    options: { mode?: ProtonBrowserMode, confirm?: (picks: ProtonPick[]) => Promise<boolean> } = {},
): Promise<void> {
    // A replacement closes the old browser; already handed-off batches continue.
    resolveClose?.()
    generation++
    protonBrowserState.session = generation
    importPicks = onImport ?? null
    confirmPicks = options.confirm ?? null
    protonBrowserState.url = url
    protonBrowserState.password = password
    protonBrowserState.initial = initial
    protonBrowserState.origin = origin
    protonBrowserState.mode = options.mode ?? 'standard'
    protonBrowserState.itemStates = {}
    attempts = {}
    protonBrowserState.open = true
    return new Promise((resolve) => {
        resolveClose = resolve
    })
}

/** Hand a snapshot to the importer while the browser remains open. */
export function submitProtonBrowser(picks: ProtonPick[], as: ImportOrigin = protonBrowserState.origin): Promise<boolean> {
    return submitProtonBrowserConfirmed(picks, as)
}

async function submitProtonBrowserConfirmed(picks: ProtonPick[], as: ImportOrigin): Promise<boolean> {
    if (!protonBrowserState.open || !picks.length) return false
    const currentGeneration = generation
    if (confirmPicks && !await confirmPicks(picks)) return false
    if (!protonBrowserState.open || generation !== currentGeneration) return false
    const thisAttempt = new Map<string, number>()
    for (const pick of picks) {
        const id = pick.entry.linkId
        thisAttempt.set(id, attempts[id] = (attempts[id] ?? 0) + 1)
        protonBrowserState.itemStates[id] = { phase: 'importing' }
    }
    importPicks?.({ picks, as }, (pick, state) => {
        if (generation === currentGeneration && protonBrowserState.open && attempts[pick.entry.linkId] === thisAttempt.get(pick.entry.linkId)) {
            protonBrowserState.itemStates[pick.entry.linkId] = state
        }
    })
    return true
}

export function closeProtonBrowser(): void {
    const resolve = resolveClose
    resolveClose = null
    importPicks = null
    confirmPicks = null
    generation++
    protonBrowserState.open = false
    protonBrowserState.initial = null
    protonBrowserState.url = ''
    protonBrowserState.password = ''
    protonBrowserState.itemStates = {}
    attempts = {}
    resolve?.()
}
