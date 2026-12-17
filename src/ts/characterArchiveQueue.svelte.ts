import { get } from 'svelte/store'
import { language } from 'src/lang'
import { notifyError, notifySuccess } from './alert'
import { archiveCharacters, isBulkArchiveRunning, type BulkArchiveOutcome } from './characterArchive'
import { deselectCharacter } from './characters'
import { flushSaves } from './globalApi.svelte'
import { DBState, selectedCharID } from './stores.svelte'

const STORAGE_KEY = 'pocketrisu.pendingArchives.v1'

export interface PendingArchive {
    chaId: string
    name: string
    trash: boolean
    trashedAt?: number
    queuedAt: number
}

export function mergePendingArchives(current: readonly PendingArchive[], added: readonly PendingArchive[]): PendingArchive[] {
    const byId = new Map(current.map(entry => [entry.chaId, entry]))
    for (const entry of added) {
        const previous = byId.get(entry.chaId)
        if (!previous || (entry.trash && !previous.trash)) byId.set(entry.chaId, entry)
    }
    return [...byId.values()]
}

export function parsePendingArchives(raw: string | null): PendingArchive[] {
    if (!raw) return []
    try {
        const items = JSON.parse(raw)
        if (!Array.isArray(items)) return []
        return mergePendingArchives([], items.filter(item =>
            typeof item?.chaId === 'string' && item.chaId.length > 0 && typeof item.name === 'string'
            && typeof item.trash === 'boolean' && Number.isFinite(item.queuedAt)
            && (item.trashedAt === undefined || Number.isFinite(item.trashedAt))))
    } catch {
        return []
    }
}

export function serializePendingArchives(entries: readonly PendingArchive[]): string {
    return JSON.stringify(entries)
}

// Only classify exceptions from the archive request itself. HTTP refusals
// (including missing chat bodies) are CharacterArchiveErrors, not fetch errors,
// except a gateway answering for a server that is down: authFetch already
// retried 502/503/504 and the CharacterArchiveError then says HTTP_50x.
const GATEWAY_CODES = new Set(['HTTP_502', 'HTTP_503', 'HTTP_504'])

export function isArchiveNetworkError(error: unknown): boolean {
    if (error instanceof TypeError) return true
    if (!(error instanceof Error || error instanceof DOMException)) return false
    return error.name === 'TimeoutError' || GATEWAY_CODES.has(String((error as { code?: unknown }).code))
}

function readQueue(): PendingArchive[] {
    try {
        return parsePendingArchives(localStorage.getItem(STORAGE_KEY))
    } catch {
        return []
    }
}

function indexEntries(entries: PendingArchive[]) {
    const byId = new Map(entries.map(entry => [entry.chaId, entry]))
    return { byId, ids: new Set(byId.keys()) }
}

// Replace the indexes together, so one read also tracks a deactivate → trash upgrade.
export const pendingArchiveState = $state(indexEntries(readQueue()))

export function pendingArchiveIds(): ReadonlySet<string> {
    return pendingArchiveState.ids
}

export function isPendingArchive(chaId: string): boolean {
    return pendingArchiveIds().has(chaId)
}

let started = false
let interval: ReturnType<typeof setInterval> | undefined
let bootTimer: ReturnType<typeof setTimeout> | undefined
let running: Promise<void> | undefined

function update(entries: PendingArchive[], persist = true) {
    if (persist) {
        try {
            localStorage.setItem(STORAGE_KEY, serializePendingArchives(entries))
        } catch {
            // Keep the request usable in this page even when storage is full.
            notifyError(language.archiveQueueStorageFailed)
        }
    }
    Object.assign(pendingArchiveState, indexEntries(entries))
    updateTriggers()
}

if (typeof window !== 'undefined') {
    window.addEventListener('storage', event => {
        if (event.storageArea && event.storageArea !== localStorage) return
        if (event.key === STORAGE_KEY || event.key === null) {
            update(parsePendingArchives(event.newValue), false)
        }
    })
}

type ArchiveRequest = Omit<PendingArchive, 'queuedAt'> & { queuedAt?: number }

export function queueArchive(entries: readonly ArchiveRequest[], notify = true) {
    if (!entries.length) return
    const now = Date.now()
    const added = entries.map(entry => ({ ...entry, queuedAt: entry.queuedAt ?? now }))
    const ids = new Set(added.map(entry => entry.chaId))
    update(mergePendingArchives([...pendingArchiveState.byId.values()], added))
    const selected = DBState.db.characters[get(selectedCharID)]?.chaId
    if (selected && ids.has(selected)) {
        selectedCharID.set(-1)
        deselectCharacter()
    }
    if (!notify) return
    if (ids.size === 1) {
        const first = pendingArchiveState.byId.get(added[0].chaId)!
        notifySuccess(language.archiveQueued(first.name, first.trash))
    } else {
        const trashed = [...ids].filter(id => pendingArchiveState.byId.get(id)?.trash).length
        notifySuccess([
            trashed < ids.size && language.bulkArchiveQueued(ids.size - trashed, false),
            trashed > 0 && language.bulkArchiveQueued(trashed, true),
        ].filter(Boolean).join(' '))
    }
}

function removeEntries(ids: ReadonlySet<string>) {
    if (ids.size) update([...pendingArchiveState.byId.values()].filter(entry => !ids.has(entry.chaId)))
}

export function cancelPendingArchive(chaId: string) {
    if (isPendingArchive(chaId)) removeEntries(new Set([chaId]))
}

async function flushQueue() {
    if (!pendingArchiveState.byId.size || isBulkArchiveRunning()) return
    const live = new Set(DBState.db.characters.map(c => c?.chaId))
    removeEntries(new Set([...pendingArchiveIds()].filter(id => !live.has(id))))
    if (!pendingArchiveState.byId.size || !await flushSaves()) return

    let deactivated = 0
    let trashed = 0
    const refused: string[] = []
    const lost: string[] = []
    for (const trash of [false, true]) {
        if (isBulkArchiveRunning()) break
        const group = [...pendingArchiveState.byId.values()].filter(entry => entry.trash === trash)
        if (!group.length) continue
        const ids = group.map(entry => entry.chaId)
        let outcome: BulkArchiveOutcome
        try {
            outcome = await archiveCharacters(ids, { trash, quiet: true })
        } catch (error) {
            if (isArchiveNetworkError(error)) break
            // A refusal of the batch as a whole has no per-character result.
            refused.push(...group.map(entry => entry.name))
            removeEntries(new Set(ids))
            continue
        }
        if (trash) trashed += outcome.done
        else deactivated += outcome.done
        refused.push(...outcome.failed.map(item => item.name))
        lost.push(...outcome.lost.map(item => item.name))
        // Successful rows have already left the live array, even if saving
        // their stubs stopped the run. Preserve upgrades made during a save.
        const remaining = new Set(DBState.db.characters.map(c => c?.chaId))
        const rejected = new Set([...outcome.failed, ...outcome.lost].map(item => item.chaId))
        const settled = new Set<string>()
        for (const entry of group) {
            const current = pendingArchiveState.byId.get(entry.chaId)
            if (current?.trash !== trash || current.queuedAt !== entry.queuedAt) continue
            if (!outcome.stopped || rejected.has(entry.chaId) || !remaining.has(entry.chaId)) settled.add(entry.chaId)
        }
        removeEntries(settled)
        if (outcome.stopped) break
    }
    const messages: string[] = []
    if (refused.length) messages.push(language.archiveQueueRefused(refused.join(', ')))
    if (lost.length) messages.push(language.archiveQueueLostChats(lost.join(', ')))
    if (messages.length) notifyError(messages.join('\n'))
    if (deactivated + trashed) notifySuccess(language.archiveQueueDone(deactivated, trashed))
}

export function flushPendingArchives(): Promise<void> {
    return running ??= flushQueue().finally(() => { running = undefined })
}

function retry() {
    void flushPendingArchives().catch(error => console.warn('[ArchiveQueue] retry failed', error))
}

function onVisibilityChange() {
    if (document.visibilityState === 'visible') retry()
}

function updateTriggers() {
    if (!started) return
    if (pendingArchiveState.byId.size) {
        if (interval !== undefined) return
        window.addEventListener('online', retry)
        document.addEventListener('visibilitychange', onVisibilityChange)
        interval = setInterval(retry, 30_000)
    } else {
        window.removeEventListener('online', retry)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        clearInterval(interval)
        clearTimeout(bootTimer)
        interval = undefined
    }
}

// Only start after the live DB is loaded: an empty boot placeholder must
// never be mistaken for characters removed on another device.
export function startArchiveQueue() {
    if (started || typeof window === 'undefined') return
    started = true
    updateTriggers()
    if (pendingArchiveState.byId.size) bootTimer = setTimeout(retry, 5_000)
}
