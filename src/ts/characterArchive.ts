/**
 * Character archive — shown to users as "deactivate / activate".
 *
 * A deactivated character leaves `db.characters` and is kept as a small stub in
 * `db.nodeOnlyArchivedCharacters`; its full body (chats, asset list) lives on
 * the server in kv `archive/<chaId>/<archivedAt>` (one immutable row per
 * deactivation; the stub names its row). Lists render the stub in place (dimmed)
 * and every other consumer — plugins, scripts, search, dataset export — sees
 * the character as if it had been deleted.
 *
 * Both moves happen here on the client, after the server has written/read the
 * payload, so the change reaches the server through the normal save path
 * (/api/patch) and dbCache, hashes and etag stay in one flow. The server
 * rejects a patch that would leave a chaId in both lists.
 */
import { get } from "svelte/store"
import { language } from "src/lang"
import { alertConfirm, alertError, notifyError, notifyLoading, notifySuccess } from "./alert"
import { isArchiveNetworkError, pendingArchiveState, queueArchive } from "./characterArchiveQueue.svelte"
import { changeChar, deselectCharacter } from "./characters"
import { checkCharOrder, flushSaves, forageStorage, requestImmediateSave, requiresFullEncoderReload, trackCharacterForSave } from "./globalApi.svelte"
import { DBState, loadingOverlayStore, selectedCharID } from "./stores.svelte"
import { convertStubsToPlaceholders } from "./storage/chatStorage"
import type { ArchivedCharacterStub, character } from "./storage/database.svelte"
import { CharacterArchiveError, type ArchiveBatchResult, type NodeStorage } from "./storage/nodeStorage"
import { v4 } from "uuid"
import { getCharacterAssetCount } from "./gui/characterAssetCount"
import { exactCharacterDefinitionFingerprint } from "./gui/characterCatalogMetrics"
import { promoteRecentlyViewedCharacter } from "./characterRecentOrder"
import { placeReactivatedCharacter } from "./deactivatedCharacterFolders"

export { CharacterArchiveError }

function storage(): NodeStorage {
    return forageStorage.realStorage as NodeStorage
}

export function getArchivedStubs(): ArchivedCharacterStub[] {
    return DBState.db.nodeOnlyArchivedCharacters ?? []
}

export function findArchivedStub(chaId: string): ArchivedCharacterStub | undefined {
    return getArchivedStubs().find((s) => s?.chaId === chaId)
}

// The trash takes a character out of characterOrder (checkCharOrder), folder
// included. Remember the folder so restoring can put it back.
function markTrashed(stub: ArchivedCharacterStub, trashedAt: number) {
    stub.trashedAt = trashedAt
    const folder = DBState.db.characterOrder?.find((e) => typeof e !== 'string' && e?.data?.includes(stub.chaId))
    if (folder && typeof folder !== 'string') stub.trashedFromFolder = folder.id
    else delete stub.trashedFromFolder
}

export function isArchivedCharacter(chaId: string): boolean {
    return !!findArchivedStub(chaId)
}

function withOverlay<T>(fn: () => Promise<T>): Promise<T> {
    loadingOverlayStore.set({ active: true, text: language.loading ?? '', onCancel: null })
    return fn().finally(() => {
        loadingOverlayStore.set({ active: false, text: '', onCancel: null })
    })
}

function bulletList(names: string[], max = 5): string {
    const lines = names.slice(0, max).map((n) => `• ${n || '—'}`)
    if (names.length > max) lines.push(`• … +${names.length - max}`)
    return lines.join('\n')
}

type ArchivedStubCatalogMeta = Pick<ArchivedCharacterStub, 'assetCount' | 'titleColor' | 'sourceInfo' | 'exactDefinitionFingerprint' | 'importedAt' | 'realmId' | 'nodeOnlyProtonSource'>

/**
 * Catalog metadata a stub keeps while the full character is cold (asset
 * count, title color, source badge, exact-duplicate fingerprint). Read from
 * the live character before it leaves `characters`.
 */
function archivedStubCatalogMeta(char: character, trash: boolean): ArchivedStubCatalogMeta {
    const meta: ArchivedStubCatalogMeta = {
        assetCount: getCharacterAssetCount(char),
        titleColor: char.titleColor,
        sourceInfo: char.sourceInfo ? { ...char.sourceInfo } : undefined,
        importedAt: char.importedAt,
        realmId: char.realmId,
        nodeOnlyProtonSource: char.nodeOnlyProtonSource ? { ...char.nodeOnlyProtonSource } : undefined,
    }
    // Trashed stubs are excluded from duplicate counts, so serializing a large
    // card merely to compute a never-read fingerprint wastes several temporary
    // copies at the most memory-sensitive point of the operation.
    if (!trash) {
        try {
            const fingerprint = exactCharacterDefinitionFingerprint(char as unknown as Record<string, unknown>)
            if (fingerprint) meta.exactDefinitionFingerprint = fingerprint
        } catch (error) {
            // Catalog metadata must never prevent a verified archive operation.
            console.warn('[Archive] exact duplicate fingerprint skipped:', error)
        }
    }
    return meta
}

/**
 * Deactivate the character at `index`. Asks for confirmation, then:
 * server writes + verifies the payload → the character moves from
 * `characters` to the stub list (one save tick) → selection is cleared.
 * Returns true only after deactivation. Queued requests leave the character live and return false.
 */
type ArchiveOptions = { skipConfirm?: boolean; trash?: boolean; trashedAt?: number; silent?: boolean; automatic?: boolean; nonBlocking?: boolean; offlineQueue?: boolean }
const pendingArchives = new Map<string, Promise<boolean>>()

// A link that is up but does not answer (a phone whose tunnel dropped while
// the phone still reports online) kept the overlay up for minutes, or for good
// when nothing was left to save. A queueable request that has not finished by
// then waits in the queue instead (characterArchiveQueue.svelte.ts); an answer
// that still arrives completes the move, and the queue drops its entry.
const ARCHIVE_QUEUE_AFTER_MS = 15_000
// The queue's own retries have no overlay, but a request that never answers
// must not hold the queue's single run forever.
const QUEUE_REQUEST_DEADLINE_MS = 60_000
const LATE = Symbol('late')
function withinDeadline<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), ms) })
    return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

export function archiveCharacter(index: number, arg: ArchiveOptions = {}): Promise<boolean> {
    const id = DBState.db.characters[index]?.chaId
    if (!id) return Promise.resolve(false)
    const pending = pendingArchives.get(id)
    if (pending) return pending
    const operation = archiveCharacterOnce(index, arg).finally(() => pendingArchives.delete(id))
    pendingArchives.set(id, operation)
    return operation
}

async function archiveCharacterOnce(index: number, arg: ArchiveOptions): Promise<boolean> {
    const char = DBState.db.characters[index]
    if (!char?.chaId) return false
    const name = char.name || 'Unnamed'
    // skipConfirm: bulk callers (character manager) confirm once for the whole set.
    // trash: the trash is "deactivated + trashedAt marker" — same server row,
    // the stub just carries the marker (exported as upstream's trashTime).
    if (!arg.skipConfirm && !await alertConfirm(language.deactivateCharacterConfirm(name))) return false

    const offlineQueue = !arg.automatic && (arg.offlineQueue ?? !arg.silent)
    const enqueue = () => {
        queueArchive([{ chaId: char.chaId, name, trash: !!arg.trash, trashedAt: arg.trashedAt }])
        return false
    }
    if (offlineQueue && globalThis.navigator?.onLine === false) return enqueue()
    const catalogMeta = archivedStubCatalogMeta(char, !!arg.trash)

    // acceptLostChats: chats whose body the server no longer has (lost before
    // this build) are stored as the empty chats they already show as. The
    // trash accepts that outright; a deactivation asks first.
    const run = async (acceptLostChats: boolean) => {
        const startedAt = Date.now()
        const wait = <T,>(work: Promise<T>): Promise<T | typeof LATE> =>
            offlineQueue ? withinDeadline(work, startedAt + ARCHIVE_QUEUE_AFTER_MS - Date.now()) : work
        // A chat without an id is never uploaded by the save path; give it
        // one so its body reaches the server with the save below.
        let assignedIds = false
        for (const chat of char.chats ?? []) {
            if (chat && !chat._placeholder && !chat.id) {
                chat.id = v4()
                assignedIds = true
            }
        }
        if (assignedIds) trackCharacterForSave(char.chaId)
        // The server builds the payload from its own view: every edit (and
        // every chat body this browser holds) must have reached it first,
        // or the archived copy would silently miss them.
        if (await wait(flushSaves()) !== true) {
            if (offlineQueue) return enqueue()
            throw new Error(language.archiveSaveFailed)
        }
        const request: Promise<ArchivedCharacterStub> = storage().archiveCharacter(char.chaId, { acceptLostChats })
        let answer: ArchivedCharacterStub | typeof LATE
        try {
            answer = await wait(request)
        } catch (error) {
            if (offlineQueue && isArchiveNetworkError(error)) return enqueue()
            throw error
        }
        if (answer === LATE) {
            // The archive row written by an answer that still comes is the
            // one the stub points at; a queue retry before it only writes a
            // spare row, and whichever lands second finds the character gone.
            void request.then((stub) => finish(stub, true)).catch(() => {})
            return enqueue()
        }
        return await finish(answer, false)
    }
    const finish = async (stub: ArchivedCharacterStub, late: boolean) => {
        // Re-resolve both: a save above may have rebased the database object,
        // and the array may have shifted while the server worked.
        const db = DBState.db
        const idx = db.characters.findIndex((c) => c?.chaId === char.chaId)
        if (idx === -1) return false
        if (!Array.isArray(db.nodeOnlyArchivedCharacters)) db.nodeOnlyArchivedCharacters = []
        if (arg.trash) markTrashed(stub, arg.trashedAt ?? Date.now())
        Object.assign(stub, catalogMeta)
        if (arg.automatic) stub.autoDeactivatedAt = Date.now()
        db.nodeOnlyArchivedCharacters.push(stub)
        const selectedIndex = get(selectedCharID)
        // Let go of the open character before the splice: deselecting records
        // the departure of whatever sits at the selected index, which after
        // the splice is the next card, and would promote that card instead.
        if (selectedIndex === idx) selectedCharID.set(-1)
        db.characters.splice(idx, 1)
        checkCharOrder()
        requiresFullEncoderReload.state = true
        // Keep whatever else was selected (bulk actions and the boot-time
        // trash migration run while a chat may be open); only the archived
        // character itself loses the selection. Indices after `idx` shift by one.
        if (selectedIndex === idx || selectedIndex < 0) deselectCharacter()
        else if (selectedIndex > idx) selectedCharID.set(selectedIndex - 1)
        // Until this save lands the server still sees the character active.
        // The overlay stays up meanwhile; activation also waits for it.
        if (arg.silent && !late) {
            void requestImmediateSave()
        } else if (await (offlineQueue ? withinDeadline(flushSaves(), ARCHIVE_QUEUE_AFTER_MS) : flushSaves()) === true) {
            notifySuccess(arg.trash ? language.trashCharacterDone : language.deactivateCharacterDone)
        } else {
            // Done here, not yet on the server; the save queue keeps retrying.
            notifyError(language.archiveSavePending)
        }
        return true
    }
    // silent: no overlay, no dialogs — the caller reports (migration logs).
    // nonBlocking: keep success/error feedback, but never cover and lock
    // the whole chat while a reversible trash move is written.
    const attempt = (acceptLostChats: boolean) => arg.silent || arg.nonBlocking ? run(acceptLostChats) : withOverlay(() => run(acceptLostChats))
    const fail = (error: unknown) => {
        alertError(language.deactivateCharacterFailed + (error instanceof Error ? error.message : String(error)))
        return false
    }
    try {
        return await attempt(!!arg.trash)
    } catch (error) {
        if (arg.silent) throw error
        if (!(error instanceof CharacterArchiveError && error.code === 'ARCHIVE_CHATS_UNAVAILABLE')) return fail(error)
        if (!await alertConfirm(language.deactivateCharacterLostChats(name, error.chats.length, bulletList(error.chats)))) return false
        return await attempt(true).catch(fail)
    }
}

const BULK_ARCHIVE_CHUNK = 20
let bulkArchiveRunning = false

export interface BulkArchiveOutcome {
    /** Characters moved to the stub list. */
    done: number
    queued: number
    /** Characters left active, with the reason. */
    failed: { chaId: string; name: string; reason: string }[]
    /** Refused because some chats have no content anywhere (only without acceptLostChats). */
    lost: { chaId: string; name: string; chats: string[] }[]
    /** A save or request was interrupted. Later chunks were not attempted. */
    stopped: boolean
}

export function isBulkArchiveRunning(): boolean {
    return bulkArchiveRunning
}

// The chunk's successes, applied in one synchronous step to the database
// current after the request: the characters leave `characters`, their stubs
// join the stub list, the order is normalised once and the selection follows
// its character by id.
function applyArchived(successes: { chaId: string; stub: any }[], trash: boolean, quiet: boolean): number {
    const db = DBState.db
    const selectedChaId = db.characters[get(selectedCharID)]?.chaId
    if (!Array.isArray(db.nodeOnlyArchivedCharacters)) db.nodeOnlyArchivedCharacters = []
    const moved = new Set<string>()
    const now = Date.now()
    for (const { chaId, stub } of successes) {
        if (!db.characters.some((c) => c?.chaId === chaId)) continue
        if (trash) markTrashed(stub, (quiet ? pendingArchiveState.byId.get(chaId)?.trashedAt : undefined) ?? now)
        if (!db.nodeOnlyArchivedCharacters.some((s) => s?.chaId === chaId)) db.nodeOnlyArchivedCharacters.push(stub)
        moved.add(chaId)
    }
    if (moved.size === 0) return 0
    // As in a single deactivation: never let deselecting read a shifted index.
    if (selectedChaId && moved.has(selectedChaId)) selectedCharID.set(-1)
    for (let i = db.characters.length - 1; i >= 0; i--) {
        if (moved.has(db.characters[i]?.chaId)) db.characters.splice(i, 1)
    }
    checkCharOrder()
    requiresFullEncoderReload.state = true
    if (selectedChaId && moved.has(selectedChaId)) {
        deselectCharacter()
    } else if (selectedChaId) {
        const idx = db.characters.findIndex((c) => c?.chaId === selectedChaId)
        if (idx !== get(selectedCharID)) selectedCharID.set(idx)
    }
    return moved.size
}

type BulkArchiveOptions = { trash?: boolean; acceptLostChats?: boolean; quiet?: boolean }
let backgroundRun: Promise<BulkArchiveOutcome> | undefined

/**
 * Deactivate (or trash) many characters. Rows are written in chunks by
 * /api/characters/archive-batch, which rewrites database.bin once per chunk
 * instead of once per character; after each chunk its successes are applied
 * and saved before the next one starts, so every character that leaves the
 * list is on the server first. Only foreground runs show progress.
 */
export async function archiveCharacters(chaIds: string[], arg: BulkArchiveOptions = {}): Promise<BulkArchiveOutcome> {
    const outcome: BulkArchiveOutcome = { done: 0, queued: 0, failed: [], lost: [], stopped: false }
    if (arg.quiet) {
        if (bulkArchiveRunning || backgroundRun) return { ...outcome, stopped: true }
        backgroundRun = runBulkArchive(chaIds, arg, outcome)
        try {
            return await backgroundRun
        } finally {
            backgroundRun = undefined
        }
    }
    if (bulkArchiveRunning) throw new Error(language.bulkArchiveBusy)
    bulkArchiveRunning = true
    try {
        // A user action takes the next slot, even if a retry is already sending.
        if (backgroundRun) await backgroundRun.catch(() => {})
        return await runBulkArchive(chaIds, arg, outcome)
    } finally {
        loadingOverlayStore.set({ active: false, text: '', onCancel: null })
        bulkArchiveRunning = false
    }
}

async function runBulkArchive(chaIds: string[], arg: BulkArchiveOptions, outcome: BulkArchiveOutcome) {
    const trash = !!arg.trash
    const progress = (done: number, total: number) => {
        if (!arg.quiet) loadingOverlayStore.set({ active: true, text: language.bulkArchiveProgress(done, total, trash), onCancel: null })
    }
    const names = new Map<string, string>()
    const catalogMeta = new Map<string, ArchivedStubCatalogMeta>()
    const targets: string[] = []
    const queued = arg.quiet ? pendingArchiveState.byId : undefined
    const stop = (from: number) => {
        outcome.stopped = true
        if (!arg.quiet) {
            const entries = targets.slice(from).map(chaId => ({ chaId, name: names.get(chaId)!, trash }))
            queueArchive(entries, false) // CharacterManager reports the whole run once.
            outcome.queued = entries.length
        }
        return outcome
    }
    const offline = !arg.quiet && globalThis.navigator?.onLine === false
    for (const chaId of new Set(chaIds)) {
        const char = DBState.db.characters.find((c) => c?.chaId === chaId)
        if (!char) continue
        names.set(chaId, char.name || 'Unnamed')
        targets.push(chaId)
        if (offline) continue
        // Same catalog metadata a single deactivation keeps on its stub.
        catalogMeta.set(chaId, archivedStubCatalogMeta(char, trash))
        // Same as a single deactivation: a chat without an id is never
        // uploaded, so it gets one before the first save below.
        let assigned = false
        for (const chat of char.chats ?? []) {
            if (chat && !chat._placeholder && !chat.id) {
                chat.id = v4()
                assigned = true
            }
        }
        if (assigned) trackCharacterForSave(chaId)
    }
    if (targets.length === 0) return outcome
    if (offline) return stop(0)
    progress(0, targets.length)
    // A user run that cannot save in time queues its targets (see ARCHIVE_QUEUE_AFTER_MS).
    if (await (arg.quiet ? flushSaves() : withinDeadline(flushSaves(), ARCHIVE_QUEUE_AFTER_MS)) !== true) return stop(0)
    for (let i = 0; i < targets.length; i += BULK_ARCHIVE_CHUNK) {
        // A cancellation during a save must still prevent the next POST.
        const chunk = targets.slice(i, i + BULK_ARCHIVE_CHUNK)
            .filter(id => {
                const request = queued?.get(id)
                if (!request) return true
                const current = pendingArchiveState.byId.get(id)
                return current?.trash === trash && current.queuedAt === request.queuedAt
            })
        if (!chunk.length) continue
        let results: ArchiveBatchResult[]
        try {
            const request = storage().archiveCharacters(chunk, { acceptLostChats: arg.acceptLostChats ?? trash })
            const answer = arg.quiet ? await withinDeadline(request, QUEUE_REQUEST_DEADLINE_MS) : await request
            // No answer: keep the entries for the next retry (a late success only leaves spare rows).
            if (answer === LATE) return stop(i)
            results = answer
        } catch (error) {
            if (isArchiveNetworkError(error)) return stop(i)
            if (!arg.quiet || !(error instanceof CharacterArchiveError)) throw error
            // The server rejected this whole chunk, not later, unsent chunks.
            results = chunk.map(chaId => ({ chaId, ok: false, code: error.code, error: error.message, chats: error.chats }))
        }
        const successes: { chaId: string; stub: any }[] = []
        for (const r of results) {
            const name = names.get(r.chaId) ?? r.chaId
            if (r.ok) {
                const stub = (r as Extract<ArchiveBatchResult, { ok: true }>).stub
                Object.assign(stub, catalogMeta.get(r.chaId))
                successes.push({ chaId: r.chaId, stub })
                continue
            }
            const f = r as Extract<ArchiveBatchResult, { ok: false }>
            if (f.code === 'ARCHIVE_CHATS_UNAVAILABLE') outcome.lost.push({ chaId: f.chaId, name, chats: f.chats ?? [] })
            else outcome.failed.push({ chaId: f.chaId, name, reason: f.error })
        }
        outcome.done += applyArchived(successes, trash, !!arg.quiet)
        if (!await flushSaves()) return stop(i + BULK_ARCHIVE_CHUNK)
        progress(Math.min(i + chunk.length, targets.length), targets.length)
    }
    return outcome
}

/**
 * Re-activate a deactivated character. Server registers its chats and hands
 * back the client view; the character returns to `characters` and the stub is
 * removed (one save tick). Resolves to the new index, or -1 when there was
 * nothing to activate. Throws CharacterArchiveError on server failure.
 */
export async function activateCharacter(chaId: string): Promise<number> {
    const list = DBState.db.nodeOnlyArchivedCharacters ?? []
    const stubIndex = list.findIndex((s) => s?.chaId === chaId)
    const existing = DBState.db.characters.findIndex((c) => c?.chaId === chaId)
    if (existing !== -1) {
        // Already active (e.g. another device activated it): just drop the stub.
        if (stubIndex !== -1) list.splice(stubIndex, 1)
        return existing
    }
    if (stubIndex === -1) return -1

    // Name the exact row this stub was made with (rows are versioned).
    const archivedAt = list[stubIndex]?.archivedAt
    let restored: character
    try {
        restored = await storage().activateCharacter(chaId, archivedAt)
    } catch (error) {
        if (!(error instanceof CharacterArchiveError && error.code === 'ARCHIVE_ALREADY_ACTIVE')) throw error
        // Usually our own deactivation has not reached the server yet: it
        // still lists the character as active. Dropping the stub here used to
        // make the save that followed delete the character outright. Finish
        // saving, then ask again; the stub stays whatever happens.
        if (!await flushSaves()) throw new CharacterArchiveError(error.code, language.archiveSaveFailed)
        try {
            restored = await storage().activateCharacter(chaId, archivedAt)
        } catch (retryError) {
            if (retryError instanceof CharacterArchiveError && retryError.code === 'ARCHIVE_ALREADY_ACTIVE') {
                throw new CharacterArchiveError(retryError.code, language.activateCharacterAlreadyActive)
            }
            throw retryError
        }
    }
    // Re-read: a save while we waited may have rebased the database object.
    const db = DBState.db
    if (db.characters.some((c) => c?.chaId === chaId)) {
        const stubIdx = (db.nodeOnlyArchivedCharacters ?? []).findIndex((s) => s?.chaId === chaId)
        if (stubIdx !== -1) db.nodeOnlyArchivedCharacters!.splice(stubIdx, 1)
        return db.characters.findIndex((c) => c?.chaId === chaId)
    }
    // The server sends chats as stubs; the client works with placeholders
    // (same conversion bootstrap applies to the whole database).
    restored.chats = convertStubsToPlaceholders(restored.chats ?? [])
    // The trash marker lives on the stub, never on the body (a body archived
    // by the legacy-trash migration may still carry the old flag).
    delete restored.trashTime
    db.characters.push(restored)
    // Its restored card (or containing folder) must be visible immediately
    // instead of remaining buried in the archived slot. A card in an idle-age
    // folder first moves to the top level; one inside a regular folder stays
    // there and the whole folder rises with it.
    const favoriteIds = new Set(
        db.characters
            .filter((candidate) => candidate?.favorite && !candidate.trashTime)
            .map((candidate) => candidate.chaId),
    )
    db.characterOrder = promoteRecentlyViewedCharacter(
        placeReactivatedCharacter(db.characterOrder ?? [], restored.chaId),
        restored.chaId,
        favoriteIds,
    )
    const stubIdxNow = (db.nodeOnlyArchivedCharacters ?? []).findIndex((s) => s?.chaId === chaId)
    if (stubIdxNow !== -1) db.nodeOnlyArchivedCharacters!.splice(stubIdxNow, 1)
    checkCharOrder()
    requiresFullEncoderReload.state = true
    void requestImmediateSave()
    return db.characters.length - 1
}

/** Move an already-deactivated character to the trash (marker only; nothing moves on the server). */
export function trashDeactivatedCharacter(chaId: string): boolean {
    const stub = findArchivedStub(chaId)
    if (!stub || stub.trashedAt) return false
    markTrashed(stub, Date.now())
    checkCharOrder()
    void requestImmediateSave()
    return true
}

/** Take a trashed character out of the trash. It stays deactivated (its previous state) until opened. */
export function restoreTrashedCharacter(chaId: string): boolean {
    const stub = findArchivedStub(chaId)
    if (!stub || !stub.trashedAt) return false
    delete stub.trashedAt
    const folderId = stub.trashedFromFolder
    delete stub.trashedFromFolder
    const folder = folderId && DBState.db.characterOrder?.find((e) => typeof e !== 'string' && e?.id === folderId)
    if (folder && typeof folder !== 'string' && !folder.data.includes(chaId)) folder.data.push(chaId)
    checkCharOrder()
    void requestImmediateSave()
    return true
}

/** Permanently delete a trashed character: server rows first, then the stub. Throws CharacterArchiveError. */
export async function deleteTrashedCharacter(chaId: string): Promise<boolean> {
    const stub = findArchivedStub(chaId)
    if (!stub) return false
    await storage().deleteArchivedCharacter(chaId)
    return removeArchivedStub(chaId)
}

/**
 * Legacy trash (a live character carrying `trashTime`, written by older
 * builds, upstream imports or .bin restores) → deactivated + trashedAt.
 * Best effort at boot: a character that fails to archive stays legacy and is
 * retried next boot. The lists render both shapes.
 */
export async function migrateLegacyTrash(): Promise<void> {
    const db = DBState.db
    const ids = db.characters.filter((c) => c?.chaId && c.trashTime).map((c) => c.chaId)
    for (const chaId of ids) {
        const idx = db.characters.findIndex((c) => c?.chaId === chaId)
        if (idx === -1) continue
        const trashedAt = db.characters[idx].trashTime
        try {
            await archiveCharacter(idx, { skipConfirm: true, trash: true, trashedAt, silent: true })
        } catch (error) {
            console.warn('[Trash] legacy trash migration skipped for', chaId, error)
        }
    }
}

/** Drop a stub whose payload is gone for good (recovery path; nothing else is deleted). */
export function removeArchivedStub(chaId: string): boolean {
    const list = DBState.db.nodeOnlyArchivedCharacters ?? []
    const idx = list.findIndex((s) => s?.chaId === chaId)
    if (idx === -1) return false
    list.splice(idx, 1)
    checkCharOrder()
    requiresFullEncoderReload.state = true
    void requestImmediateSave()
    return true
}

// A bot being activated: a second click on it while it loads waits for the first.
const activating = new Map<string, Promise<boolean>>()

/**
 * List-click entry point: "This character is deactivated. Activate it?" →
 * activate → open it like a normal selection.
 */
export function promptActivateCharacter(chaId: string, arg: { reseter?: () => any } = {}): Promise<boolean> {
    const running = activating.get(chaId)
    if (running) return running
    const run = promptActivateCharacterOnce(chaId, arg).finally(() => activating.delete(chaId))
    activating.set(chaId, run)
    return run
}

async function promptActivateCharacterOnce(chaId: string, arg: { reseter?: () => any }): Promise<boolean> {
    const stub = findArchivedStub(chaId)
    if (!stub) return false
    const name = stub.name || 'Unnamed'
    if (!stub.autoDeactivatedAt && !await alertConfirm(language.activateCharacterConfirm(name))) return false
    // A toast, not the overlay over the whole app, while the body comes back
    // from the server (the user's report, 2026-10-31: the lock got in the way).
    const selectedBefore = get(selectedCharID)
    const loaded = notifyLoading(language.activateCharacterLoading.replace('{name}', name))
    try {
        const index = await activateCharacter(chaId)
        if (index < 0) return false
        // Another bot was opened meanwhile: that one stays on screen.
        if (get(selectedCharID) !== selectedBefore) {
            notifySuccess(language.activateCharacterReady.replace('{name}', name))
            return false
        }
        changeChar(index, arg)
        return true
    } catch (error) {
        if (error instanceof CharacterArchiveError
            && (error.code === 'ARCHIVE_PAYLOAD_MISSING' || error.code === 'ARCHIVE_PAYLOAD_INVALID')) {
            // Nothing to restore from: offer to drop the stub so the dashboard,
            // orphan sweep and export stop failing closed on it.
            if (await alertConfirm(language.activateCharacterMissing + '\n\n' + language.activateCharacterRemoveStub)) {
                removeArchivedStub(chaId)
            }
        } else {
            alertError(language.activateCharacterFailed + (error instanceof Error ? error.message : String(error)))
        }
        return false
    } finally {
        loaded()
    }
}

/** Every deactivated character as a full record (for the client-assembled partial backup). */
export async function fetchArchivedCharactersInline(): Promise<character[]> {
    if (getArchivedStubs().length === 0) return []
    return await storage().fetchArchivedCharactersInline()
}

export function isCharacterSelected(index: number): boolean {
    return get(selectedCharID) === index
}
