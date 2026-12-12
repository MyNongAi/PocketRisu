import { changeFullscreen, checkNullish, sleep } from "./util"
import { v4 as uuidv4, v4 } from 'uuid';
import { tick, untrack } from "svelte";
import { fromStore, get } from "svelte/store";
import { chatsShownBesideSelection } from "./chatPanes.svelte";
import { followChatFold } from "./chatFold.svelte";
import { splitChatOpen } from "./chatSplitPane";
import streamSaver from 'streamsaver';
import { setDatabase, normalizeDatabase, type Database, type Chat, type Message, defaultSdDataFunc, getDatabase, appVer, nodeOnlyVer, getCurrentCharacter, loadTogglesFromChat } from "./storage/database.svelte";
import { applyMergedDbInPlace } from "./storage/applyRebasedDb";
import { mergeChatMessages, messageBase } from "./storage/chatMerge";
import { receivePresence, startPresencePublisher, type PresenceEvent as RemotePresenceEvent } from "./sync/remoteActivity";
import { lastReplyOutcome } from './gui/chatReplyStatus';
import { checkRisuUpdate } from "./update";
import { MobileGUI, botMakerMode, selectedCharID, loadedStore, DBState, LoadingStatusState, selIdState, ReloadGUIPointer, bodyIntercepterStore, chatHydrationOverlayStore, chatDeselected, moduleTreeRevision } from "./stores.svelte";
import { recordDbTransferSize } from "./transferSize";
import { newSaveTiming, recordSaveSample, type SaveOutcome, type SaveTiming } from "./storage/saveMetrics";
import { finishBootReport } from "./storage/bootReport";
import { loadPlugins } from "./plugins/plugins.svelte";
import { alertConfirm, alertConfirmMulti, alertError, alertMd, alertNormalWait, alertSelect, alertTOS, waitAlert, notifySuccess, notifyError, notifyInfo } from "./alert";
import { hasher } from "./parser/parser.svelte";
import { characterURLImport, hubURL } from "./characterCards";
import { defaultJailbreak, defaultMainPrompt, oldJailbreak, oldMainPrompt } from "./storage/defaultPrompts";
import { characterWithStubs, decodeRisuSave, encodeRisuSaveLegacy, findDangerousChatOps, normalizeJSON, PatchBaselineSnapshot, RisuSaveEncoder, RisuSavePatcher, type toSaveType } from "./storage/risuSave";
import { isHydrating, saveChatToServer, ensureChatHydrated, chatToStub, classifyChat, convertStubsToPlaceholders, evictHydratedChatCache, markHydratedChatDirty, markHydratedChatPersisted, hydratedChatDirtySeq, setHydratedChatEvictionGuard, hasDirtyHydratedChats, hydratedChatState, isChatSavedAsIs, isHydratedChatDirty, rehomeHydratedChats, replaceChatBody, suppressChatTracking } from "./storage/chatStorage";
import { startRealtimeSync, type ChatEvent, type DbPatchEvent, type RealtimeConnection } from "./sync/realtimeSync";
import { landRemoteDbPatch, type LandingPage, type LandResult } from "./sync/remoteDbPatch";
import { alreadyLanded, catchUp, queueNewestChat, type FeedCursor } from "./sync/remoteQueue";
import { AutoStorage } from "./storage/autoStorage";
import {
    ConflictError,
    ChatYieldError,
    isRequestTimeout,
    type PersistWarning,
    type AssetManifestDescriptor,
    type AssetManifestOperation,
    type AssetManifestTuple,
    type ServerDbPatch,
} from "./storage/nodeStorage";
import { getExternalAssetContentUrl, isExternalAssetLocation, parseExternalAssetLocation } from "./storage/externalAssets";
import { isNodeServer, supportsPatchSync } from "./platform";
import { updateAnimationSpeed } from "./gui/animation";
import { updateColorScheme, updateTextThemeAndCSS } from "./gui/colorscheme";
import { changeLanguage, language } from "src/lang";
import { startObserveDom } from "./observer.svelte";
import { updateGuisize } from "./gui/guisize";
import { deepTouch } from "./gui/deepTouch.svelte";
import { updateLorebooks, deselectCharacter } from "./characters";
import { applyCharacterOrderCheck, type CharacterOrderCheckOptions } from "./characterOrderCheck";
import { mergeServerDbWithTrackedLocalChanges, withTrackedCharacters, hasAmbiguousCharacterIds } from "./storage/rebaseMerge";
import { generationStates, chatGenKey, notifyDatabaseRebased, abortGeneration, doingChat as liveGenerationRunning, wasGenerationAborted } from "./process/generationState";
import { requestStatuses } from "./status/requestStatus";
import { pluginReplyPhase } from "./plugins/pluginReplyPhase";
import { rerollPlaceholders } from "./gui/rerollPlaceholder";
import { chatForSave } from "./chatCopySnapshot";
// OFFLINE-EDITS-KEPT
import { indexedDbOfflineChats, offlineChatKey, planOfflineRestore, type OfflineChatEntry } from './storage/offlineEdits'
import { whenBootSettled } from './storage/bootSettled'
import { isEmbeddedRisuPane } from './chatSplitPane'
import { onStaleBuild, setStaleBuildSaveState, watchServerBuild } from "./storage/buildFence";
import { stagedAssetRef } from "./stagedAssets";

/** A save the server will keep refusing in this state (or one that keeps
 *  conflicting after repeated rebases). Not transient: retrying re-downloads
 *  the whole DB for the same answer, so triggerSave surfaces it at once
 *  instead of feeding it to the generic retry/backoff path. */
/** Only chats another page is generating in are left: save them once it ends. */
class ChatBusyDeferral extends Error {
    constructor() {
        super('A chat is generating on another page; saving it once that ends')
        this.name = 'ChatBusyDeferral'
    }
}

export class SaveRejectedError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'SaveRejectedError'
    }
}
import { initMobileGesture } from "./hotkey";
import { moduleUpdate, refreshModules } from "./process/modules";
import { trackModuleTreeChanges } from "./process/moduleChangeTracker.svelte";
import { chatNeedsUpload, classifyChatSaveIntent, retainConfirmedChats } from './storage/chatSaveIntent'
import { isLocalNetworkUrl } from "./network/localNetwork";
import { isGeminiRelayTarget, resolveGeminiRelay, routeGeminiThroughLaptop } from "./process/request/geminiRelay";
import { geminiRotationRoutes, runGeminiRotation } from "./process/request/geminiRelayRotation";
import { waitForGeminiRelayDefaults } from "./process/request/geminiRelayDefaults";
import { decodeProxyJobWsChunk, formatProxyStreamErrorMessage, parseProxyJobWsEvent } from "./network/proxyJobWs";
import { getInlineImageMimeType } from "./media/imageMime";
export { getInlineImageMimeType } from "./media/imageMime";
import {
    createRequestLogScope, recordRequestLog, fetchRequestLogs,
    extractLegacyUsage,
    type RequestLogCategory, type RequestLogSource, type RequestLogRoute,
} from "./requestLog";
import { createManifestItemsLoader, getCachedFullAssetManifest } from './storage/assetManifestCache';
import { resolveNamesLocally } from './storage/assetNameLocalResolver';
import { createAssetNameResolver, createBatchedResolve, type AssetNameHit } from './storage/assetNameResolver'
import type { ImportWriteScope } from './importTransaction'
import { addLog } from './log'

export const forageStorage = new AutoStorage()

let lastBaselineResyncAt = 0
const BASELINE_RESYNC_MIN_INTERVAL_MS = 5 * 60_000

// One line for the system log: counts and flags first, because the message
// is the dedupe key and gets truncated, so the stable discriminator must
// survive the cut ahead of the (possibly long) id lists.
function summarizeHashMismatch(report: ReturnType<RisuSavePatcher['describeHashMismatch']>): string {
    const keySetDiffs = report.roots.onlyLocal.length + report.roots.onlyRemote.length
        + report.characters.onlyLocal.length + report.characters.onlyRemote.length
    const duplicates = report.duplicateCharIds.length + report.serverDuplicateCharIds.length
    return [
        `roots:${report.roots.mismatched.length} chars:${report.characters.mismatched.length} keyset:${keySetDiffs} dup:${duplicates}`,
        report.compositionOnly ? 'composition-only' : '',
        report.roots.mismatched.length ? `[${report.roots.mismatched.join(',')}]` : '',
        report.characters.mismatched.length ? `[${report.characters.mismatched.join(',')}]` : '',
    ].filter(Boolean).join(' ')
}

function errorMessage(error: unknown): string {
    if (error instanceof Error && error.message) return error.message
    if (typeof error === 'string') return error
    try {
        return JSON.stringify(error) ?? String(error)
    } catch {
        return String(error)
    }
}

export const loadAssetManifestItems = createManifestItemsLoader((manifest) => forageStorage.getAllAssetManifestItems(manifest))

// One call for character + modules, answers remembered per manifest set —
// see assetNameResolver.ts for why (module names lost to character fuzzy
// matches, and a round trip per parsed message).
//
// Local first: when every referenced manifest is in the full-manifest cache
// (prefetched at chat entry), the names match client-side and the chat
// render path touches no network — the v1.10 behavior. The server route is
// only the cold-cache fallback.
const resolveAssetNamesCached = createAssetNameResolver(async (owners, names, maxDistance) => {
    const local = resolveNamesLocally(owners, names, maxDistance)
    if (local) return local
    return resolveAssetNamesBatched(owners, names, maxDistance)
})

const resolveAssetNamesBatched = createBatchedResolve((owners, names, maxDistance) => forageStorage.resolveAssetManifestNames(owners, names, maxDistance))

// Manifest ids (and descriptor objects — a 404 refresh rewrites the id in
// place mid-load) already being fetched, so overlapping prefetch calls (chat
// entry effect + every parse) never duplicate a download.
const manifestPrefetchesInFlight = new Set<string>()
const manifestDescriptorsInFlight = new WeakSet<AssetManifestDescriptor>()

// Fire-and-forget: warm the full-manifest cache so name resolution and the
// CBS list functions run locally. Ids are content-addressed, so a cached
// manifest is never stale and a fetched one never needs refreshing.
export function prefetchAssetManifests(manifests: Array<AssetManifestDescriptor | undefined>): void {
    for (const manifest of manifests) {
        const id = manifest?.id
        if (!id) continue
        if (getCachedFullAssetManifest(id) || manifestPrefetchesInFlight.has(id) || manifestDescriptorsInFlight.has(manifest)) continue
        manifestPrefetchesInFlight.add(id)
        manifestDescriptorsInFlight.add(manifest)
        void loadAssetManifestItems(manifest)
            .catch((error) => console.warn('[Assets] asset manifest prefetch failed', error))
            .finally(() => {
                manifestPrefetchesInFlight.delete(id)
                manifestDescriptorsInFlight.delete(manifest)
            })
    }
}

export async function resolvePrioritizedAssetManifestNames(
    characterManifest: AssetManifestDescriptor | undefined,
    moduleManifests: AssetManifestDescriptor[],
    names: string[],
    { fuzzy = true }: { fuzzy?: boolean } = {},
): Promise<Record<string, AssetNameHit>> {
    // Start the resolve first: on a cold cache it falls back to the server,
    // and that small POST must enter the connection queue ahead of the
    // manifest page GETs the prefetch is about to fire — first paint is the
    // thing this whole path exists to protect.
    const result = resolveAssetNamesCached(characterManifest, moduleManifests, names, fuzzy, getDatabase().assetMaxDifference ?? 4)
    // Then warm the cache so the next parse resolves locally.
    prefetchAssetManifests([characterManifest, ...moduleManifests])
    return result
}

export async function editAssetManifest(
    manifest: AssetManifestDescriptor,
    operations: AssetManifestOperation[],
): Promise<AssetManifestDescriptor> {
    if (!manifest.ownerKind || !manifest.ownerId) {
        throw new Error('Asset manifest owner information is missing')
    }
    try {
        const descriptor = await forageStorage.editAssetManifest(
            manifest.ownerKind,
            manifest.ownerId,
            manifest.id,
            operations,
        )
        const updated = activeSavePatcher?.updateAssetManifestBaseline(manifest.ownerKind, manifest.ownerId, descriptor)
        // The baseline now is the server's new revision: take its ETag, so the
        // next save is not checked against the one before the edit.
        const revision = forageStorage.realStorage?.lastManifestDb
        if (updated && revision && activeSavePatcher?.hash() === revision.hash) forageStorage.setDbEtag(revision.etag)
        return descriptor
    } catch (error) {
        if (!(error instanceof ConflictError)) throw error
        const current = (error as ConflictError & { current?: AssetManifestDescriptor }).current
            ?? await forageStorage.getAssetManifestOwner(manifest.ownerKind, manifest.ownerId)
        if (current) {
            const enriched = { ...current, ownerKind: manifest.ownerKind, ownerId: manifest.ownerId }
            Object.assign(manifest, enriched)
            activeSavePatcher?.updateAssetManifestBaseline(manifest.ownerKind, manifest.ownerId, enriched)
        }
        // Asset operations are positional and not generally idempotent. Do not
        // replay automatically: a lost response followed by a 409 could append
        // twice or remove the next tuple. The refreshed descriptor lets the UI
        // reload safely before the user retries the edit.
        throw error
    }
}

export async function appendAssetManifestItems(
    manifest: AssetManifestDescriptor,
    items: AssetManifestTuple[],
): Promise<AssetManifestDescriptor> {
    let current = manifest
    for (let offset = 0; offset < items.length; offset += 1000) {
        current = await editAssetManifest(
            current,
            items.slice(offset, offset + 1000).map((item) => ({ type: 'append' as const, item })),
        )
    }
    return current
}

export function isAssetManifestConflict(error: unknown): error is ConflictError {
    return error instanceof ConflictError
}

export async function recoverAssetManifestConflict(
    error: unknown,
    reload: () => Promise<void>,
): Promise<boolean> {
    if (!isAssetManifestConflict(error)) return false
    notifyError(language.errors.assetManifestConflictTitle, {
        description: language.errors.assetManifestConflictDesc,
        source: 'asset-manifest-conflict',
    })
    await reload()
    return true
}

export async function downloadFile(name: string, dat: Uint8Array | ArrayBuffer | string) {
    if (typeof (dat) === 'string') {
        dat = Buffer.from(dat, 'utf-8')
    }
    const data = new Uint8Array(dat)
    const downloadURL = (data: string, fileName: string) => {
        const a = document.createElement('a')
        a.href = data
        a.download = fileName
        document.body.appendChild(a)
        a.style.display = 'none'
        a.click()
        a.remove()
    }

    const blob = new Blob([data], { type: 'application/octet-stream' })
    const url = URL.createObjectURL(blob)

    downloadURL(url, name)

    setTimeout(() => {
        URL.revokeObjectURL(url)
    }, 10000)
}

let fileCache: {
    origin: string[], res: (Uint8Array | 'loading' | 'done')[]
} = {
    origin: [],
    res: []
}

let pathCache: { [key: string]: string } = {}
let checkedPaths: string[] = []

function toInlineImageDataUri(loc: string, data: Uint8Array): string {
    return `data:${getInlineImageMimeType(loc, data)};base64,${Buffer.from(data).toString('base64')}`
}

function buildTimeoutSignal(signal: AbortSignal | undefined, timeoutMs: number | undefined) {
    if (!timeoutMs || timeoutMs <= 0) {
        return {
            signal,
            cleanup: () => {}
        }
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

    if (signal) {
        if (signal.aborted) {
            controller.abort()
        } else {
            signal.addEventListener('abort', () => controller.abort(), { once: true })
        }
    }

    return {
        signal: controller.signal,
        cleanup: () => clearTimeout(timeoutId)
    }
}

/**
 * Gets the source URL of a file.
 * 
 * @param {string} loc - The location of the file.
 * @returns {Promise<string>} - A promise that resolves to the source URL of the file.
 */
export async function getFileSrc(loc: string) {
    // External assets stay lazy: returning the authenticated content endpoint
    // does not read, decode, or cache the binary in JavaScript. The browser only
    // requests it if a live DOM node actually uses the URL.
    if (isExternalAssetLocation(loc)) {
        return getExternalAssetContentUrl(loc)
    }
    // NodeOnly: return a direct server URL instead of fetching + base64-encoding.
    // The browser will cache the response using HTTP Cache-Control headers,
    // so repeated renders (sidebar, chat) cost zero network after first load.
    if ((globalThis as any).__NODE__) {
        return `/api/asset/${Buffer.from(loc, 'utf-8').toString('hex')}`
    }
    try {
        if (usingSw) {
            const encoded = Buffer.from(loc, 'utf-8').toString('hex')
            let ind = fileCache.origin.indexOf(loc)
            if (ind === -1) {
                ind = fileCache.origin.length
                fileCache.origin.push(loc)
                fileCache.res.push('loading')
                try {
                    const hasCache: boolean = (await (await fetch("/sw/check/" + encoded)).json()).able
                    if (hasCache) {
                        fileCache.res[ind] = 'done'
                        return "/sw/img/" + encoded
                    }
                    else {
                        const f: Uint8Array = await forageStorage.getItem(loc) as unknown as Uint8Array
                        await fetch("/sw/register/" + encoded, {
                            method: "POST",
                            body: f as any
                        })
                        fileCache.res[ind] = 'done'
                        await sleep(10)
                    }
                    return "/sw/img/" + encoded
                } catch (error) {

                }
            }
            else {
                const f = fileCache.res[ind]
                if (f === 'loading') {
                    while (fileCache.res[ind] === 'loading') {
                        await sleep(10)
                    }
                }
                return "/sw/img/" + encoded
            }
        }
        else {
            let ind = fileCache.origin.indexOf(loc)
            if (ind === -1) {
                ind = fileCache.origin.length
                fileCache.origin.push(loc)
                fileCache.res.push('loading')
                const f: Uint8Array = await forageStorage.getItem(loc) as unknown as Uint8Array
                fileCache.res[ind] = f
                return toInlineImageDataUri(loc, f)
            }
            else {
                let cached = fileCache.res[ind]
                if (cached === 'loading') {
                    while (fileCache.res[ind] === 'loading') {
                        await sleep(10)
                    }
                    cached = fileCache.res[ind]
                }
                // The shared cache may contain the service-worker sentinel if
                // SW mode changed at runtime. Fetch the bytes instead of
                // treating that sentinel string as image data.
                if (cached === 'done') {
                    cached = await forageStorage.getItem(loc) as unknown as Uint8Array
                    fileCache.res[ind] = cached
                }
                if (cached === 'loading') throw new Error('Asset cache did not finish loading')
                return toInlineImageDataUri(loc, cached)
            }
        }
    } catch (error) {
        console.error(error)
        return ''
    }
}

/**
 * Gets a lightweight preview URL for an image asset.
 *
 * PocketRisu's Node server generates a bounded, disposable 320px WebP cache
 * on demand. Browser/Tauri builds without that endpoint keep the legacy
 * original URL behavior for compatibility.
 */
export async function getFileThumbnailSrc(loc: string) {
    if ((globalThis as any).__NODE__) {
        return `/api/asset-thumbnail/${Buffer.from(loc, 'utf-8').toString('hex')}`
    }
    return getFileSrc(loc)
}

/**
 * Reads an image file and returns its data.
 * 
 * @param {string} data - The path to the image file.
 * @returns {Promise<Uint8Array>} - A promise that resolves to the data of the image file.
 */
export async function readImage(data: string) {
    if (isExternalAssetLocation(data)) {
        return await forageStorage.readExternalAsset(data)
    }
    return (await forageStorage.getItem(data) as unknown as Uint8Array)
}

/**
 * Saves an asset file with the given data, custom ID, and file name.
 * 
 * @param {Uint8Array} data - The data of the asset file.
 * @param {string} [customId=''] - The custom ID for the asset file.
 * @param {string} [fileName=''] - The name of the asset file.
 * @param importScope - PocketRisu: the cancellable import this write belongs
 *   to. The write is refused once that import was cancelled, carries its id so
 *   the server journals what it created, and a rollback waits for it.
 * @returns {Promise<string>} - A promise that resolves to the path of the saved asset file.
 */
export async function saveAsset(data: Uint8Array, customId: string = '', fileName: string = '', importScope?: ImportWriteScope) {
    importScope?.check()
    // PocketRisu: an asset the server already stored for this import (stagedAssets.ts).
    const staged = customId === '' ? stagedAssetRef(data) : undefined
    if (staged) {
        return staged
    }
    let id = ''
    if (customId !== '') {
        id = customId
    }
    else {
        try {
            id = await hasher(data)
        } catch (error) {
            id = uuidv4()
        }
    }
    let fileExtension: string = 'png'
    if (fileName && fileName.split('.').length > 0) {
        fileExtension = fileName.split('.').pop()
    }
    let form = `assets/${id}.${fileExtension}`
    // Hashing took a while: do not start a write for an import cancelled meanwhile.
    importScope?.check()
    const replacer = importScope
        ? await importScope.track(forageStorage.setItem(form, data, undefined, { importId: importScope.id }))
        : await forageStorage.setItem(form, data)
    if (replacer) {
        return replacer
    }
    return form
}

/**
 * Loads an asset file with the given ID.
 * 
 * @param {string} id - The ID of the asset file to load.
 * @returns {Promise<Uint8Array>} - A promise that resolves to the data of the loaded asset file.
 */
export async function loadAsset(id: string) {
    if (parseExternalAssetLocation(id)) {
        return await forageStorage.readExternalAsset(id)
    }
    if (id && (typeof id !== 'string' || !id.startsWith('assets/') || id.split(/[\\/]/).includes('..'))) {
        throw new Error('Invalid asset id')
    }
    return await forageStorage.getItem(id) as unknown as Uint8Array
}

let lastSave = ''
export let saving = $state({
    state: false
})

/**
 * Saves the current state of the database.
 * 
 * @returns {Promise<void>} - A promise that resolves when the database has been saved.
 */
// Kept for upstream parity (callers still set it). saveDb builds a fresh
// encoder for every full write, so nothing here reads it any more.
export let requiresFullEncoderReload = $state({
    state: false
})

let requestImmediateSaveImpl: ((options?: {
    forceFullWrite?: boolean
}) => Promise<void> | void) = () => {}
let unsavedWorkImpl: () => boolean = () => false
let flushSavesImpl: () => Promise<boolean> = async () => false
let trackCharacterForSaveImpl: (chaId: string) => void = () => {}
let trackChatForSaveImpl: (chaId: string, chatId: string) => void = () => {}
let patchSyncBaseline: PatchBaselineSnapshot | null = null
let activeSavePatcher: RisuSavePatcher | null = null

/**
 * Whether this page holds `module` otherwise than the server does (an
 * unsaved edit, or a boot-time normalization such as updateLorebooks that
 * nothing tracked). True when there is no patch baseline to compare with.
 */
export function moduleDiffersFromSaved(module: { id?: string }): boolean {
    const saved = typeof module?.id === 'string' ? activeSavePatcher?.baselineModuleJson(module.id) : undefined
    if (saved === undefined) return true
    return JSON.stringify(normalizeJSON($state.snapshot(module))) !== saved
}

// Surfaces server-side persist failures (Stage 1 visibility — see issues.md).
// The same failure is re-attached on every patch response until cleared, so we
// dedupe by timestamp to fire one toast per distinct failure event.
let lastShownPersistWarningTs = 0

function showPersistWarningOnce(warning: PersistWarning) {
    if (warning.timestamp <= lastShownPersistWarningTs) return
    lastShownPersistWarningTs = warning.timestamp

    // Stub-flag-loss is the chat-data corruption guard firing at the disk
    // boundary — this means the persist was REFUSED, not that the save was
    // safely re-routed. Show the dedicated "save aborted" toast so the user
    // knows their latest changes may not be on disk yet.
    if (warning.source && warning.source.includes('stub-flag-loss')) {
        showChatGuardPersistAbortToast()
        return
    }

    const sizeStr = warning.attemptedSize != null
        ? ` (${language.errors.persistFailureAttemptedSize} ${(warning.attemptedSize / 1024 / 1024 / 1024).toFixed(2)}GB)`
        : ''
    notifyError(`${language.errors.persistFailureTitle}${sizeStr}`, {
        description: warning.message,
        source: 'persist-failure',
    })
}

// Throttle the client/server-PATCH chat-guard toast — the underlying root
// cause may keep firing every 5s save cycle, and we don't want to spam the
// user. One toast per 5-minute window is enough to surface the situation.
// Guards 2/3 fall through to a safe full-write so the data IS persisted —
// the toast is informational, not actionable.
const CHAT_GUARD_TOAST_INTERVAL_MS = 5 * 60 * 1000
let lastChatGuardToastTs = 0

function showChatGuardToastThrottled(source: 'client' | 'server') {
    const now = Date.now()
    if (now - lastChatGuardToastTs < CHAT_GUARD_TOAST_INTERVAL_MS) return
    lastChatGuardToastTs = now
    notifyError(language.errors.chatGuardTitle, {
        description: `${language.errors.chatGuardDesc} [${source}]`,
        source: 'chat-guard',
    })
}

// Persist-side guard (guard 1) refuses the disk write outright — there is no
// fallback path that recovers this cycle's changes automatically. Use a
// shorter throttle (30s) since this is more severe and actionable: the user
// should be aware before refreshing that their latest changes might not be
// persisted. Each separate persist-failure timestamp on the server gates this
// path via showPersistWarningOnce, so a single corruption won't repeat-toast.
const CHAT_GUARD_PERSIST_TOAST_INTERVAL_MS = 30 * 1000
let lastChatGuardPersistToastTs = 0

// Verbose chat-guard dump is gated behind a localStorage flag so chronic
// root-cause environments (e.g. a still-corrupt v1.4.x install) don't flood
// the console every 5-second save cycle. Toggle with:
//   localStorage.setItem('risu-chat-guard-debug', '1')
const CHAT_GUARD_DEBUG_KEY = 'risu-chat-guard-debug'
function isChatGuardDebugEnabled(): boolean {
    try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(CHAT_GUARD_DEBUG_KEY) === '1'
    } catch {
        return false
    }
}

function showChatGuardPersistAbortToast() {
    const now = Date.now()
    if (now - lastChatGuardPersistToastTs < CHAT_GUARD_PERSIST_TOAST_INTERVAL_MS) return
    lastChatGuardPersistToastTs = now
    notifyError(language.errors.chatGuardPersistTitle, {
        description: language.errors.chatGuardPersistDesc,
        source: 'chat-guard-persist',
    })
}

// Dev-only preview helpers — bypass throttling so the dev panel always shows
// the toast immediately. Mirror the production helpers above so any wording
// or source-tag tweak shows up in the preview without extra synchronization.
export function previewChatGuardToast(variant: 'client' | 'server' | 'server-persist') {
    if (variant === 'server-persist') {
        notifyError(language.errors.chatGuardPersistTitle, {
            description: language.errors.chatGuardPersistDesc,
            source: 'chat-guard-persist',
        })
        return
    }
    notifyError(language.errors.chatGuardTitle, {
        description: `${language.errors.chatGuardDesc} [${variant}]`,
        source: 'chat-guard',
    })
}

export function previewPersistFailureToast() {
    notifyError(`${language.errors.persistFailureTitle} (${language.errors.persistFailureAttemptedSize} 2.10GB)`, {
        description: 'preview: simulated kvSet failure (BLOB size > INT_MAX)',
        source: 'persist-failure',
    })
}

export function requestImmediateSave(options?: {
    forceFullWrite?: boolean
}) {
    return requestImmediateSaveImpl(options)
}

/**
 * Whether edits are still waiting on the server: the last save attempt failed
 * and is being retried, or a loaded chat has changes no save has acknowledged.
 */
export function hasUnsavedWork(): boolean {
    return unsavedWorkImpl()
}

/**
 * Resolves true once every change made before the call has reached the
 * server; false when saving keeps failing (the changes stay queued).
 */
export function flushSaves(): Promise<boolean> {
    return flushSavesImpl()
}

/** Include this character in the next save even if nothing tracked it. */
export function trackCharacterForSave(chaId: string) {
    trackCharacterForSaveImpl(chaId)
}

/**
 * Include this chat's body in the next save. Only the chat on screen is
 * tracked automatically, so a write to any other chat needs this; a failed
 * save keeps it queued like any other change.
 */
export function trackChatForSave(chaId: string, chatId: string) {
    trackChatForSaveImpl(chaId, chatId)
}

/**
 * Keep the database as the server sent it for saveDb's patcher. Called at
 * boot right after the decode, before setDatabase and the migrations mutate
 * that object. The snapshot is a normalizeJSON copy that saveDb's
 * patcher.init adopts as its baseline (see PatchBaselineSnapshot), so the
 * first patch after boot is diffed against, and hashed like, the server view.
 */
export function setPatchSyncBaseline(data: Database | null) {
    patchSyncBaseline = data ? new PatchBaselineSnapshot(data) : null
}

// A change the server made to the database at this page's request (stored
// modules, moduleCold.svelte.ts): the page's own stream skips it as its own,
// so it lands here like another device's patch. Set once saveDb's sync runs.
let landServerPatch: ((patch: ServerDbPatch) => void) | null = null
export function landServerDbPatch(patch: ServerDbPatch): boolean {
    if (!landServerPatch) return false
    landServerPatch(patch)
    return true
}
export function canLandServerDbPatch(): boolean {
    return landServerPatch !== null && activeSavePatcher !== null
}

export async function saveDb() {
    let changed = false
    let gotChannel = false
    const sessionID = v4()
    let saveInFlight: Promise<void> | null = null
    // Save attempts are numbered as they start; lastSavedSeq is the latest one
    // that ended 'saved'. flushSaves compares the two.
    let saveSeq = 0
    let lastSavedSeq = 0
    // Edits are numbered as the change effects see them; savedEditSeq is the
    // highest one a successful save started after. The difference is what a
    // session handoff would lose (the tracker itself always keeps the
    // selected character, so it cannot answer that).
    let editSeq = 0
    let savedEditSeq = 0
    const knownChatIdsByCharacter = new Map<string, Set<string>>(
        (getDatabase()?.characters ?? [])
            .filter(character => character?.chaId)
            .map(character => [
                character.chaId,
                new Set((character.chats ?? []).map(chat => chat?.id).filter(Boolean)),
            ])
    )
    let channel: BroadcastChannel
    if (window.BroadcastChannel) {
        channel = new BroadcastChannel('risu-db')
    }
    // Every way this tab loses the writer role ends here. Saving stops first
    // (gotChannel), so this stale page cannot overwrite the newer DB. With
    // nothing unsaved the page then reloads quietly once no generation is
    // running (a blocking confirmation interrupted nearly every sidebar or
    // settings action while a second client was alive); otherwise it reloads
    // only after the user chose it, with the unsaved edits downloadable
    // first. Cancel keeps the tab open with saving paused.
    let handoffDialogOpen = false
    async function resolveSessionHandoff(reason: string | null = null) {
        if (handoffDialogOpen) return
        handoffDialogOpen = true
        try {
            // A save cut off by the handoff fails and stays unsaved.
            if (saveInFlight) await saveInFlight.catch(() => {})
            if (editSeq <= savedEditSeq) {
                // An account import elsewhere blocks every write: say so first.
                if (reason === 'ACCOUNT_IMPORT_ACTIVE') {
                    await alertNormalWait(language.risuAccountImportActive)
                    location.reload()
                    return
                }
                setTimeout(reloadWhenIdle, 250)
                return
            }
            while (true) {
                const choice = await alertConfirmMulti(language.sessionUnsavedTitle, [
                    language.sessionUnsavedDownload,
                    { label: language.sessionUnsavedReload, variant: 'destructive' },
                ], language.sessionUnsavedDetail)
                if (choice === 0) {
                    try {
                        await downloadFile(`pocketrisu-unsaved-edits-${Date.now()}.json`, buildUnsavedEditsJson())
                    } catch (error) {
                        notifyError(error, { source: 'session-handoff' })
                    }
                    continue
                }
                if (choice === 1) {
                    location.reload()
                    return
                }
                notifyInfo(language.sessionUnsavedPaused)
                return
            }
        } finally {
            handoffDialogOpen = false
        }
    }
    function reloadWhenIdle() {
        void (async () => {
            // Dynamic import avoids the globalApi <-> process circular
            // dependency. Once startup is complete this resolves instantly.
            const { doingChat } = await import("./process/index.svelte")
            if (get(doingChat)) {
                setTimeout(reloadWhenIdle, 1000)
                return
            }
            try { sessionStorage.setItem('risu-session-handoff-reload', '1') } catch { /* toast is best-effort */ }
            location.reload()
        })().catch(() => {
            // An import/runtime race during startup must not re-enable stale
            // writes. Retry quietly after the app has had time to settle.
            setTimeout(reloadWhenIdle, 1500)
        })
    }
    // What the handoff would lose, as readable JSON: the tracked characters
    // with their loaded chats, and the root/preset/module blocks when those
    // were edited. Not the whole DB: that can exceed the JS string limit, and
    // chats that were never opened are only stubs here anyway.
    function buildUnsavedEditsJson() {
        const db = getDatabase()
        const charIds = new Set([...changeTracker.character, ...changeTracker.chat.map(([chaId]) => chaId)])
        const characters = (db.characters ?? [])
            .filter((character) => character?.chaId && charIds.has(character.chaId))
            .map((character) => ({
                ...character,
                chats: (character.chats ?? []).filter((chat) => chat && !chat._placeholder && !(chat as { _stub?: boolean })._stub),
            }))
        const out: Record<string, unknown> = { savedAt: new Date().toISOString(), characters }
        if (changeTracker.root) {
            const { characters: _c, botPresets: _b, modules: _m, plugins: _p, pluginCustomStorage: _s, ...root } = db
            out.root = root
        }
        if (changeTracker.botPreset) out.botPresets = db.botPresets
        if (changeTracker.modules) out.modules = db.modules
        // Plugin settings; plugin storage values live in the server kv.
        if (changeTracker.plugins) out.plugins = db.plugins
        // OFFLINE-EDITS-KEPT: retain vanished characters in the export.
        if (offlineOrphans.length) out.offlineChats = offlineOrphans
        return JSON.stringify(out, null, 2)
    }
    const handOffSession = (event?: Event) => {
        if (gotChannel) return
        gotChannel = true
        void resolveSessionHandoff((event as CustomEvent<{ code?: string | null }> | undefined)?.detail?.code ?? null)
    }
    // Same-browser handoff for legacy stores only: Node mode never broadcasts
    // saves (see persistTrackedChanges), since database/chat ETags and per-chat
    // leases already keep concurrent tabs from overwriting each other.
    if (channel && !supportsPatchSync) {
        channel.onmessage = (ev) => {
            if (ev.data === sessionID) {
                return
            }
            handOffSession()
        }
    }
    // Cross-device single-writer lock. With patch sync every database and chat
    // write is version-checked, and the server saves a stale session's writes
    // instead of refusing them (session-lock.cjs), so a 423 here is a single
    // refused request whose own error path reports it. It must not freeze this
    // page: the handoff stops the save loop until the reload happens, and
    // the leave-site guard can hold that reload off indefinitely — on
    // 2026-09-24 that silently dropped 40 minutes of chat. Legacy stores keep
    // the handoff.
    window.addEventListener('risu-session-deactivated', (event) => {
        // A RisuAI account import elsewhere refuses every write until it
        // ends, and every page loaded before it afterwards (its copy is the
        // old data), so those stop this page as on legacy stores.
        const code = (event as CustomEvent<{ code?: string | null }>).detail?.code ?? null
        if (supportsPatchSync && code !== 'ACCOUNT_IMPORT_ACTIVE' && code !== 'ACCOUNT_IMPORT_REPLACED') return
        handOffSession(event)
    })
    // Only an incompatible storage epoch stops saving. A different code
    // build continues through the normal save and conflict paths.
    onStaleBuild(() => {
        gotChannel = true
    })
    if (isNodeServer) watchServerBuild()

    // Do not reload merely because the window regained focus. Database and
    // chat writes carry optimistic-concurrency preconditions, so an unrelated
    // device can safely update another chat without invalidating this page;
    // version conflicts return 409 instead of discarding an in-memory
    // reroll/input during a surprise reload.

    // Post-handoff notice from a real 423/same-tab handoff in the previous page life.
    // Delayed so the toast container is mounted before it fires.
    try {
        if (sessionStorage.getItem('risu-session-handoff-reload')) {
            sessionStorage.removeItem('risu-session-handoff-reload')
            setTimeout(() => notifyInfo(language.sessionHandoffReload), 1500)
        }
    } catch { /* storage unavailable — skip the notice */ }

    const changeTracker: toSaveType = {
        character: [],
        chat: [],
        root: false,
        botPreset: false,
        modules: false,
        moduleIds: [],
        plugins: false,
        // Always false: plugin values are in the server kv, not the DB.
        pluginCustomStorage: false
    }
    // OFFLINE-EDITS-KEPT
    let activeToSave: toSaveType | null = null
    let offlineOrphans: OfflineChatEntry[] = []
    let lastStashAt = 0
    let lastStashSucceeded = false
    function stashUnsavedChats(reason: string, throttled = false): void {
        if (!isNodeServer || isEmbeddedRisuPane || (throttled && Date.now() - lastStashAt < 10_000)) return
        lastStashAt = Date.now()
        const db = getDatabase()
        const pairs = [...changeTracker.chat, ...(activeToSave?.chat ?? [])]
        const seen = new Set<string>()
        const writes: Promise<void>[] = []
        for (const [chaId, chatId] of pairs) {
            const key = offlineChatKey(chaId, chatId)
            if (seen.has(key)) continue
            seen.add(key)
            const chat = db.characters?.find((c) => c?.chaId === chaId)?.chats?.find((c) => c?.id === chatId)
            if (!chat || chat._placeholder || (chat as Chat & { _stub?: boolean })._stub || chatUnchangedSinceSave(chaId, chatId, chat)) continue
            try {
                const placeholder = get(rerollPlaceholders).get(chatId)
                const pendingId = placeholder ? get(generationStates).get(chatGenKey(chatId))?.generationId : undefined
                const entry: OfflineChatEntry = {
                    key, chaId, chatId,
                    chat: safeStructuredClone(chatForSave(chat, pendingId, placeholder)),
                    baseEtag: forageStorage.realStorage.getChatEtag(chaId, chatId) ?? null,
                    created: classifyChatSaveIntent(knownChatIdsByCharacter, chaId, chatId) === 'create',
                    editSeq, savedAt: Date.now(),
                }
                writes.push(indexedDbOfflineChats.put(entry))
            } catch (error) {
                lastStashSucceeded = false
                console.warn(`[Offline edits] could not snapshot chat (${reason})`, error)
            }
        }
        if (writes.length) void Promise.all(writes).then(() => { lastStashSucceeded = true }, (error) => {
            lastStashSucceeded = false
            console.warn(`[Offline edits] could not keep chats (${reason})`, error)
        })
    }

    let patcher = new RisuSavePatcher()
    // Landing other devices' patches (sync/remoteDbPatch.ts): chats this page
    // keeps open while the server points a character elsewhere, where the
    // baseline stands in the server's feed, and whether that chain is known
    // to be broken (a patch refused or missed), so a save catches up.
    const chatPageHolds = new Map<string, string>()
    let baselineCursor: FeedCursor | null = forageStorage.realStorage?.syncCursor ?? null
    let chainBroken = false
    let catchUpRequested = false
    let lastCatchUpAt = 0
    // The realtime worker holds the save slot; a save asked for meanwhile runs after it.
    let remoteHoldsSlot = false
    let saveRequestedWhileRemoteHeld = false
    let realtimeConnection: RealtimeConnection | null = null
    const dbPatchQueue: (DbPatchEvent & { receivedAt?: number })[] = []
    const chatQueue: ChatEvent[] = []
    const landingStats: Record<string, number> = {}
    const countLanding = (kind: string) => { landingStats[kind] = (landingStats[kind] ?? 0) + 1 }
    const requestCatchUp = (reason: string) => {
        catchUpRequested = true
        countLanding(`catchUp:${reason}`)
    }
    // A baseline seeded again: the holds start over, and from a server read
    // the chain does too, at the feed position of that read.
    const baselineReseeded = (fromServerRead: boolean) => {
        chatPageHolds.clear()
        chainBroken = false
        if (fromServerRead) baselineCursor = forageStorage.realStorage?.syncCursor ?? null
    }
    // Holds that no longer hold: the character is gone, it shows another
    // chat now, or the server opened the held one too.
    const pruneChatPageHolds = (db: Database) => {
        const baseline = patcher.baselineDb()?.characters ?? []
        for (const [chaId, chatId] of chatPageHolds) {
            const live = db.characters?.find((character) => character?.chaId === chaId)
            const synced = baseline.find((character: any) => character?.chaId === chaId)
            if (!live || live.chats?.[live.chatPage]?.id !== chatId || synced?.chats?.[synced.chatPage]?.id === chatId) chatPageHolds.delete(chaId)
        }
    }
    let seededFromBootBaseline = false
    let lastAttemptTimedOut = false
    if (supportsPatchSync) {
        seededFromBootBaseline = patchSyncBaseline !== null
        await patcher.init(patchSyncBaseline ?? getDatabase())
        activeSavePatcher = patcher
        patchSyncBaseline = null
        countPayloadSizesWhenIdle()
    } else {
        activeSavePatcher = null
    }
    // The [Boot] timing line, and the x-db-hash cross-check of a baseline
    // decoded from the bytes boot fetched (see bootReport.ts).
    finishBootReport({
        baselineHash: seededFromBootBaseline ? () => patcher.hash() : null,
        load: forageStorage.realStorage?.lastDbLoad ?? null,
        onHashMismatch: () => forageStorage.realStorage?.bootCache.suspend('x-db-hash mismatch'),
    })

    // patcher.init leaves the payload estimate's per-entry UTF-8 sizes
    // uncounted (about 0.5s over a large catalog's JSON on a desktop). Count
    // them in short slices once boot has settled, so neither boot nor the
    // first save's estimate pays for them in one block. `patcher` is read on
    // every slice: a save publishes a fork of it, which carries the counts
    // made so far.
    function countPayloadSizesWhenIdle() {
        const slice = () => {
            if (!patcher.countPayloadSizes(performance.now() + 8)) setTimeout(slice, 50)
        }
        setTimeout(slice, 3000)
    }

    function hasTrackedChanges(toSave: toSaveType) {
        return !!(
            toSave.botPreset ||
            toSave.modules ||
            toSave.plugins ||
            toSave.root ||
            toSave.character.length > 0 ||
            toSave.chat.length > 0
        )
    }

    function takeTrackedChanges() {
        const toSave = safeStructuredClone(changeTracker)
        changeTracker.character = changeTracker.character.length === 0 ? [] : [changeTracker.character[0]]
        changeTracker.chat = changeTracker.chat.length === 0 ? [] : [changeTracker.chat[0]]
        changeTracker.root = false
        changeTracker.botPreset = false
        changeTracker.modules = false
        changeTracker.moduleIds = []
        changeTracker.plugins = false
        return toSave
    }

    async function flushServerDbKeepalive() {
        try {
            fetch('/api/db/flush', {
                method: 'POST',
                keepalive: true,
                credentials: 'same-origin'
            }).catch(() => {})
        } catch {
            // ignore best-effort flush failures
        }
    }

    $effect.root(() => {

        let selIdState = $state(0)
        let knownCharacterIds = new Set<string>((getDatabase()?.characters ?? []).map((character) => character?.chaId).filter(Boolean))
        let didInitRootEffect = false
        let didInitBotPresetEffect = false
        let didInitPluginsEffect = false
        let didInitGeneralEffect = false
        let trackedActiveChatKey = ''

        const debounceTime = 500; // 500 milliseconds
        let saveTimeout: ReturnType<typeof setTimeout> | null = null;

        selectedCharID.subscribe((v) => {
            selIdState = v
        })

        function saveTimeoutExecute() {
            editSeq++
            if (saveTimeout) {
                clearTimeout(saveTimeout);
            }
            saveTimeout = setTimeout(() => {
                changed = true;
            }, debounceTime);
        }

        // Start a best-effort save immediately when the page is hidden/unloaded.
        function flushImmediate() {
            // OFFLINE-EDITS-KEPT: start IndexedDB before the network request.
            if (editSeq > savedEditSeq) stashUnsavedChats('page hidden')
            if (saveTimeout) {
                clearTimeout(saveTimeout);
                saveTimeout = null;
            }
            changed = true;
            void triggerSave({
                skipBroadcast: true,
            })
            void flushServerDbKeepalive()
        }
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') flushImmediate();
        });
        window.addEventListener('pagehide', flushImmediate);

        // One watcher per root key, so a change walks only that key's value.
        // A single watcher over all of them re-walked every root setting
        // (all personas, the model registry cache: ~46k nodes on a large
        // database) for one persona text or toggle. The outer effect reads
        // only the key list (Reflect.ownKeys does not track values) and the
        // database object: it re-runs, rebuilding the per-key watchers and
        // counting as a change, only when a key is added or removed or the
        // database is replaced.
        // Watches one value: re-walks it when anything inside changes and
        // reports that (not its first walk). Must run inside an effect.
        function watchDeep(read: () => unknown, onChange: () => void) {
            let didInit = false
            $effect(() => {
                deepTouch(read())
                if (!didInit) {
                    didInit = true
                    return
                }
                onChange()
            })
        }
        // Watches an array entry by entry: the outer effect reads only the
        // slots (an add, removal, reorder or replaced entry counts as a
        // change and rebuilds the entry watchers); each entry's fields are
        // walked by its own watcher.
        function watchEntriesDeep(read: () => unknown, onChange: () => void) {
            let didInit = false
            $effect(() => {
                const list = read()
                const entries: unknown[] = []
                if (Array.isArray(list)) {
                    for (let i = 0; i < list.length; i++) entries.push(list[i])
                } else {
                    deepTouch(list)
                }
                if (didInit) onChange()
                didInit = true
                for (const entry of entries) watchDeep(() => entry, onChange)
            })
        }

        const markRootChanged = () => {
            changeTracker.root = true
            saveTimeoutExecute()
        }
        $effect(() => {
            const db = DBState.db
            const keys = (Reflect.ownKeys(db) as Array<string | symbol>).filter((key): key is string =>
                typeof key === 'string'
                && key !== 'characters' && key !== 'botPresets' && key !== 'modules'
                && key !== 'plugins' && key !== 'pluginCustomStorage'
            )
            if (didInitRootEffect) markRootChanged()
            didInitRootEffect = true
            for (const key of keys) watchDeep(() => db[key], markRootChanged)
        })
        $effect(() => {
            DBState.db.botPresetsId
            try { deepTouch(DBState.db.botPresets) } catch (e) {
                console.warn('[Save] deepTouch(botPresets) failed:', e)
                return
            }
            if (!didInitBotPresetEffect) {
                didInitBotPresetEffect = true
                return
            }
            changeTracker.botPreset = true
            saveTimeoutExecute()
        })
        trackModuleTreeChanges(
            () => DBState.db.modules,
            (moduleChange) => {
                // An id list lets the patch writer serialize only the module
                // that changed. Structural/unsafe changes deliberately fall
                // back to a conservative whole-array save.
                if (moduleChange.kind === 'structure' || !moduleChange.moduleId) {
                    changeTracker.moduleIds = null
                } else if (changeTracker.moduleIds !== null && !changeTracker.moduleIds?.includes(moduleChange.moduleId)) {
                    changeTracker.moduleIds = [...(changeTracker.moduleIds ?? []), moduleChange.moduleId]
                }
                if (moduleChange.kind === 'structure' || moduleChange.replaced || moduleChange.routingChanged) {
                    refreshModules()
                }
                changeTracker.modules = true
                moduleTreeRevision.value += 1
                saveTimeoutExecute()
            },
        )
        $effect(() => {
            deepTouch(DBState.db.plugins)
            if (!didInitPluginsEffect) {
                didInitPluginsEffect = true
                return
            }
            changeTracker.plugins = true
            saveTimeoutExecute()
        })
        // No effect for db.pluginCustomStorage: plugin values live in the
        // server kv (pluginStorageStore) and the DB field stays {} forever, so
        // toSave.pluginCustomStorage is always false.
        $effect(() => {
            const currentCharacterIds = (DBState?.db?.characters ?? []).map((character) => character?.chaId).filter(Boolean)
            deepTouch(currentCharacterIds)

            const currentCharacterIdSet = new Set<string>(currentCharacterIds)
            for (const previousCharacterId of knownCharacterIds) {
                if (!currentCharacterIdSet.has(previousCharacterId)) {
                    changeTracker.character = [previousCharacterId, ...changeTracker.character.filter((v) => v !== previousCharacterId)]
                }
            }
            // A character added without being opened (an import) must be
            // tracked too: chat bodies are uploaded only for tracked
            // characters, so its chats would otherwise reach the server as
            // bodiless stubs. Appended, so the selected-character slot at the
            // head of the list keeps its meaning.
            for (const currentCharacterId of currentCharacterIdSet) {
                if (!knownCharacterIds.has(currentCharacterId) && !changeTracker.character.includes(currentCharacterId)) {
                    changeTracker.character.push(currentCharacterId)
                }
            }
            knownCharacterIds = currentCharacterIdSet

            const selected = DBState?.db?.characters?.[selIdState]
            if (selected) {
                const chaId = selected.chaId
                const markSelected = () => {
                    if (changeTracker.character[0] !== chaId) changeTracker.character.unshift(chaId)
                    saveTimeoutExecute()
                }
                // One watcher per field of the selected character and one per
                // lorebook entry, so an edit walks only what it touched. One
                // watcher over the whole character re-walked every lorebook
                // entry and long text (265k nodes on the largest bot) for a
                // single lorebook edit. Reflect.ownKeys reads the field list
                // without tracking values, so this effect itself re-runs only
                // on the structural changes above, a new selection, a replaced
                // character object or an added field.
                // Chats are excluded: they save through the per-chat path.
                const fields = (Reflect.ownKeys(selected) as Array<string | symbol>)
                    .filter((key): key is string => typeof key === 'string' && key !== 'chats')
                for (const key of fields) {
                    if (key === 'globalLore') watchEntriesDeep(() => selected.globalLore, markSelected)
                    else watchDeep(() => (selected as unknown as Record<string, unknown>)[key], markSelected)
                }
                // Track stub metadata and chat ordering for database.bin persistence.
                watchDeep(() => selected.chats.map(c => ({
                    id: c.id,
                    name: c.name,
                    lastDate: c.lastDate,
                    folderId: c.folderId,
                })), markSelected)
                if (changeTracker.character[0] !== chaId) {
                    changeTracker.character.unshift(chaId)
                }
            }
            if (!didInitGeneralEffect) {
                didInitGeneralEffect = true
                changeTracker.character = []
                changeTracker.chat = []
                return
            }
            saveTimeoutExecute()
        })
        $effect(() => {
            const activeChar = DBState?.db?.characters?.[selIdState]
            const activeChat = activeChar?.chats?.[activeChar?.chatPage]

            const activeChaId = activeChar?.chaId ?? ''
            const activeChatId = activeChat?.id ?? ''
            const activeKey = activeChaId && activeChatId ? `${activeChaId}|${activeChatId}` : ''

            if (!activeKey) {
                trackedActiveChatKey = ''
                return
            }

            const markActiveChatDirty = () => {
                if (isHydrating(activeChaId, activeChatId)) {
                    return
                }
                if (
                    changeTracker.chat[0]?.[0] !== activeChaId ||
                    changeTracker.chat[0]?.[1] !== activeChatId
                ) {
                    changeTracker.chat.unshift([activeChaId, activeChatId])
                }
                markHydratedChatDirty(activeChaId, activeChatId)
                saveTimeoutExecute()
            }

            // One watcher per chat field and one per message, so a streamed
            // chunk or a renamed chat walks only what changed. One watcher
            // over the whole chat re-walked every message of a long chat for
            // each streamed chunk. This effect reads the field list without
            // tracking values (Reflect.ownKeys); it re-runs on a new
            // selection, a replaced chat object or an added field.
            for (const key of Reflect.ownKeys(activeChat) as Array<string | symbol>) {
                if (typeof key !== 'string') continue
                if (key === 'message') watchEntriesDeep(() => activeChat.message, markActiveChatDirty)
                else watchDeep(() => (activeChat as unknown as Record<string, unknown>)[key], markActiveChatDirty)
            }

            // Selecting a different chat establishes a new baseline; only later edits are dirty.
            if (trackedActiveChatKey !== activeKey) {
                trackedActiveChatKey = activeKey
                return
            }
            // Same chat, replaced object (hydration excepted) or a new field.
            markActiveChatDirty()
        })

        // Chats besides the open one whose edits must still reach the server:
        // the one the other split pane shows (chatPanes.svelte.ts) and every
        // chat a reply is being written into. Only the open chat was watched,
        // so a reply finishing in a chat the user had left stayed saved only
        // while that chat was first in the save queue (2026-10-20).
        const generatingNow = fromStore(generationStates)
        const splitOpenNow = fromStore(splitChatOpen)
        const besideWatchers = new Map<string, { stop: () => void, mark: () => void }>()
        $effect(() => {
            const wanted = new Map<string, [string, string]>()
            for (const ids of chatsShownBesideSelection(splitOpenNow.current)) {
                wanted.set(`${ids.chaId}|${ids.chatId}`, [ids.chaId, ids.chatId])
            }
            const generatingChatIds = [...generatingNow.current.keys()]
            const selectedChar = DBState?.db?.characters?.[selIdState]
            const selectedKey = `${selectedChar?.chaId ?? ''}|${selectedChar?.chats?.[selectedChar.chatPage]?.id ?? ''}`
            untrack(() => {
                for (const chatId of generatingChatIds) {
                    const owner = (DBState?.db?.characters ?? []).find((c) => c?.chats?.some((chat) => chat?.id === chatId))
                    if (owner?.chaId) wanted.set(`${owner.chaId}|${chatId}`, [owner.chaId, chatId])
                }
                wanted.delete(selectedKey)
                for (const [key, watcher] of besideWatchers) {
                    if (wanted.has(key)) continue
                    watcher.stop()
                    besideWatchers.delete(key)
                    // Its last change may have landed in the same flush that
                    // ended the watch (a reply's final chunk with its end).
                    watcher.mark()
                }
                for (const [key, [chaId, chatId]] of wanted) {
                    if (!besideWatchers.has(key)) besideWatchers.set(key, watchChatBeside(chaId, chatId))
                }
            })
        })
        trackChatForSaveImpl = (chaId, chatId) => {
            if (!chaId || !chatId || isHydrating(chaId, chatId)) return
            // Counted as an unsaved edit even when the chat is already queued, so
            // a writer handoff offers to keep it instead of reloading it away.
            editSeq++
            if (!changeTracker.chat.some(([a, b]) => a === chaId && b === chatId)) changeTracker.chat.push([chaId, chatId])
            markHydratedChatDirty(chaId, chatId)
            saveTimeoutExecute()
        }
        function watchChatBeside(chaId: string, chatId: string) {
            const findChat = () => (DBState?.db?.characters ?? []).find((c) => c?.chaId === chaId)?.chats?.find((c) => c?.id === chatId)
            const mark = () => {
                if (isHydrating(chaId, chatId)) return
                const chat = untrack(findChat)
                if (!chat || chat._placeholder) return
                if (!changeTracker.chat.some(([a, b]) => a === chaId && b === chatId)) changeTracker.chat.push([chaId, chatId])
                markHydratedChatDirty(chaId, chatId)
                saveTimeoutExecute()
            }
            const stop = $effect.root(() => {
                let seen: Chat | undefined
                let seenFields = ''
                $effect(() => {
                    const characters = DBState?.db?.characters
                    const owner = untrack(() => characters?.find((c) => c?.chaId === chaId))
                    const chat = owner?.chats?.find((c) => c?.id === chatId)
                    if (!chat || chat._placeholder) return
                    const fields = (Reflect.ownKeys(chat) as Array<string | symbol>).filter((key): key is string => typeof key === 'string')
                    for (const key of fields) {
                        if (key === 'message') watchEntriesDeep(() => chat.message, mark)
                        else watchDeep(() => (chat as unknown as Record<string, unknown>)[key], mark)
                    }
                    const signature = fields.join('\u0000')
                    if (seen && (seen !== chat || seenFields !== signature)) mark()
                    seen = chat
                    seenFields = signature
                })
            })
            return { stop, mark }
        }
    })

    function requeueTrackedChanges(toSave: toSaveType) {
        changeTracker.character = [...new Set([...toSave.character, ...changeTracker.character])]
        const chatSeen = new Set<string>()
        changeTracker.chat = [...toSave.chat, ...changeTracker.chat].filter((chatPair) => {
            const key = `${chatPair?.[0] ?? ''}|${chatPair?.[1] ?? ''}`
            if (chatSeen.has(key)) {
                return false
            }
            chatSeen.add(key)
            return true
        })
        changeTracker.botPreset = changeTracker.botPreset || toSave.botPreset
        changeTracker.modules = changeTracker.modules || toSave.modules
        if (changeTracker.moduleIds === null || toSave.moduleIds === null) {
            changeTracker.moduleIds = null
        } else {
            changeTracker.moduleIds = [...new Set([
                ...(toSave.moduleIds ?? []),
                ...(changeTracker.moduleIds ?? []),
            ])]
        }
        changeTracker.plugins = changeTracker.plugins || toSave.plugins
        changeTracker.root = changeTracker.root || toSave.root
    }

    function collectChatsToPersist(db: Database, toSave: toSaveType): [string, string][] {
        const chatsToPersist: [string, string][] = []
        const seen = new Set<string>()
        const pushChat = (chaId: string, chatId: string) => {
            if (!chaId || !chatId) return
            const key = `${chaId}|${chatId}`
            if (seen.has(key)) return
            seen.add(key)
            chatsToPersist.push([chaId, chatId])
        }

        for (const [chaId, chatId] of toSave.chat) {
            pushChat(chaId, chatId)
        }

        for (const chaId of toSave.character) {
            const char = db.characters.find(c => c?.chaId === chaId)
            if (!char) continue
            const knownChatIds = knownChatIdsByCharacter.get(chaId) ?? new Set<string>()
            for (const chat of char.chats ?? []) {
                if (!chat?.id || chat._placeholder) continue
                if (!knownChatIds.has(chat.id)) {
                    pushChat(chaId, chat.id)
                }
            }
        }

        return chatsToPersist
    }

    // Already on the server as it is (chatNeedsUpload).
    function chatUnchangedSinceSave(chaId: string, chatId: string, chat: Chat): boolean {
        return !chatNeedsUpload({
            confirmed: knownChatIdsByCharacter.get(chaId)?.has(chatId) === true,
            busy: chat.isStreaming === true || get(generationStates).has(chatGenKey(chatId)) || get(rerollPlaceholders).has(chatId),
            state: hydratedChatState(chaId, chatId),
            savedAsIs: () => isChatSavedAsIs(chaId, chatId, chat),
        })
    }

    function updateKnownChatsAfterSuccessfulSave(db: Database, toSave: toSaveType) {
        for (const chaId of toSave.character) {
            const char = db.characters.find(c => c?.chaId === chaId)
            if (!char) {
                knownChatIdsByCharacter.delete(chaId)
                continue
            }
            // Only drops chats that disappeared locally — a chat is confirmed
            // where its body write is acknowledged, not here. See
            // retainConfirmedChats for why a catalog save cannot confirm one.
            knownChatIdsByCharacter.set(
                chaId,
                retainConfirmedChats(
                    knownChatIdsByCharacter.get(chaId),
                    (char.chats ?? []).map(chat => chat?.id).filter(Boolean),
                )
            )
        }

        for (const [chaId, chatId] of toSave.chat) {
            if (!chaId || !chatId) continue
            const knownChatIds = knownChatIdsByCharacter.get(chaId) ?? new Set<string>()
            knownChatIds.add(chatId)
            knownChatIdsByCharacter.set(chaId, knownChatIds)
        }
    }

    // After a full write the patcher was re-seeded from the bytes we sent,
    // while the server holds its own client view of the same data (chats
    // stubbed, asset lists as manifest descriptors, normalized). If the two
    // differ, every patch from here on 409s and falls back to a full write —
    // the "every save uploads the whole database" loop. The write response
    // carries the server view's hashes: on a difference, name it in the
    // system log and re-seed the patcher from the server view, but only when
    // nobody else wrote in between (the read must return the etag we wrote).
    async function resyncBaselineAfterFullWrite() {
        const diagnostics = forageStorage.realStorage?.takeDbWriteDiagnostics?.()
        if (!diagnostics?.serverHash) return
        let report: ReturnType<RisuSavePatcher['describeHashMismatch']>
        try {
            report = patcher.describeHashMismatch(diagnostics)
        } catch (e) {
            console.warn('[Save] Failed to compare baseline after full write:', e)
            return
        }
        if (report.localHash === report.serverHash) return
        console.warn('[Save] Baseline differs from server view after full write:', report)
        addLog({
            level: 'warning',
            source: 'save',
            message: `[Save] Baseline differs from server after full write: ${summarizeHashMismatch(report)}`.slice(0, 300),
            description: JSON.stringify(report),
        })
        const writtenEtag = forageStorage.getDbEtag()
        if (!writtenEtag) return
        // A divergence the re-seed cannot cure would otherwise cost a full
        // download on every full write; one attempt per interval keeps the
        // diagnostic and caps the traffic.
        if (Date.now() - lastBaselineResyncAt < BASELINE_RESYNC_MIN_INTERVAL_MS) {
            console.warn('[Save] Skipped baseline re-seed: one succeeded recently and the divergence persists')
            return
        }
        try {
            const serverBytes = await forageStorage.getItem('database/database.bin', { saveDeadline: true }) as unknown as Uint8Array
            const readEtag = forageStorage.getDbEtag()
            if (!serverBytes || serverBytes.length === 0 || readEtag !== writtenEtag) {
                // Someone else wrote meanwhile (or the read did not match the
                // write byte for byte). Keep the etag we wrote so the next
                // full write still runs into the conflict path instead of
                // silently overwriting theirs.
                forageStorage.setDbEtag(writtenEtag)
                console.warn('[Save] Skipped baseline re-seed: server etag moved since the full write')
                return
            }
            await patcher.init(await decodeRisuSave(serverBytes))
            baselineReseeded(true)
            // Stamped only on success: a transient failure must retry on
            // the next full write, while a divergence the re-seed cannot
            // cure is capped to one download per interval.
            lastBaselineResyncAt = Date.now()
            addLog({ level: 'info', source: 'save', message: '[Save] Baseline re-seeded from the server view after a full write' })
        } catch (e) {
            forageStorage.setDbEtag(writtenEtag)
            console.warn('[Save] Baseline re-seed failed:', e)
        }
    }

    // chaIds with a generation in flight. Their local chat object holds the
    // reply as it streams in; a rebase that rebuilt them from the server's
    // stubs would swap in an empty placeholder and strand the partial reply.
    function generatingCharacters(db: Database): Map<string, string[]> {
        const live = get(generationStates)
        const byChar = new Map<string, string[]>()
        if (live.size === 0) return byChar
        for (const char of Array.isArray(db.characters) ? db.characters : []) {
            if (!char?.chaId || !Array.isArray(char.chats)) continue
            const keys = char.chats.map((chat: any) => chatGenKey(chat?.id)).filter((key: string) => live.has(key))
            if (keys.length > 0) byChar.set(char.chaId, keys)
        }
        return byChar
    }

    // Abort the generations under these keys and wait for their entries to
    // clear (the send pipeline ends its entry on every exit path), bounded so
    // a stuck send cannot block saving. Returns whether all of them ended.
    async function abortGenerationsAndWait(keys: string[], timeoutMs: number): Promise<boolean> {
        for (const key of keys) abortGeneration(key)
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
            const live = get(generationStates)
            if (!keys.some((key) => live.has(key))) return true
            await sleep(50)
        }
        return false
    }

    async function rebaseTrackedLocalChangesOnLatestServerDb(
        conflictEtag: string | null, db: Database, toSave: toSaveType, syncedArchivedIds: ReadonlySet<string>,
        syncedBaselineDb: Database | null,
    ) {
        const etagBeforeRebase = forageStorage.getDbEtag()
        forageStorage.setDbEtag(conflictEtag ?? null)
        let rebaseSwapped = false
        try {
        const latestData = await forageStorage.getItem('database/database.bin', { saveDeadline: true }) as unknown as Uint8Array
        if (!latestData || latestData.length === 0) throw new Error('Rebase failed: the server returned no database')
        {
            const latestDb = await decodeRisuSave(latestData) as Database
            const localNames = new Map<string, string>(
                (Array.isArray(db.characters) ? db.characters : [])
                    .filter((char) => char?.chaId)
                    .map((char) => [char.chaId, char.name || char.chaId] as [string, string]),
            )
            // Merges the live DB and tracker as they are at the call. Changes
            // still waiting in the tracker (queued after this save took its
            // batch) are kept too: queued characters whole, queued chats on
            // their own. Field by field against the baseline (phase 2): what
            // only the server changed stays, another device's new chats
            // included.
            const rebaseConflicts = new Set<string>()
            const mergeLatest = () => {
                const generating = generatingCharacters(db)
                toSave = withTrackedCharacters(toSave, [...generating.keys(), ...changeTracker.character])
                rebaseConflicts.clear()
                const merged = mergeServerDbWithTrackedLocalChanges(
                    latestDb, db, toSave, safeStructuredClone, convertStubsToPlaceholders, syncedArchivedIds, syncedBaselineDb, normalizeJSON,
                    changeTracker.chat,
                    {
                        stubView: (character) => normalizeJSON(characterWithStubs(character)),
                        chatStubView: (chat) => normalizeJSON(chatToStub(chat)),
                        isChatBusy: (chaId, chatId) => chatInUseHere(chaId, chatId, false)
                            || chatsShownBesideSelection(get(splitChatOpen)).some((shown) => shown.chaId === chaId && shown.chatId === chatId),
                        selectedChaId: getCurrentCharacter()?.chaId,
                        holds: chatPageHolds,
                        onConflict: (kind) => rebaseConflicts.add(kind),
                    },
                )
                return { ...merged, generatingSkippedKeys: merged.skippedArchivedCharIds.flatMap((chaId) => generating.get(chaId) ?? []) }
            }
            let merged = mergeLatest()
            // A character deactivated elsewhere while a generation streams into
            // it has no slot in the merged DB. The send pipeline addresses its
            // target by index into DBState.db, so end those generations first
            // and only then swap the database: every write they still make
            // lands in the old object, which is discarded whole.
            while (merged.generatingSkippedKeys.length > 0) {
                console.warn('[Save] Aborting generations for characters deactivated elsewhere before rebase:', merged.skippedArchivedCharIds)
                if (!await abortGenerationsAndWait(merged.generatingSkippedKeys, 5000)) {
                    // Swapping now would let the still-running send write
                    // through its stale indices into the new database. Give
                    // up on this attempt instead: the changes are requeued by
                    // triggerSave's error path and the next attempt rebases
                    // again once the generation has ended. The pre-attempt etag is restored below.
                    requeueTrackedChanges(toSave)
                    throw new Error('Rebase deferred: a generation for a character deactivated elsewhere has not ended yet')
                }
                // Edits made while waiting (a trigger result, a chat switch)
                // are in the live DB and tracker but not in that merge. Merge
                // again; nothing awaits between the last merge and the swap.
                merged = mergeLatest()
            }
            const { mergedDb, skippedArchivedCharIds, holds: mergedHolds, removedOpenChat } = merged
            const selectedChaId = getCurrentCharacter()?.chaId
            if (rebaseConflicts.size > 0) {
                addLog({
                    level: 'warning',
                    source: 'save',
                    message: '[Save] Rebase kept this page\'s value where both devices changed the same thing',
                    description: [...rebaseConflicts].join(','),
                })
            }
            // Into the live database in place, not setDatabase(mergedDb):
            // swapping the whole object redrew every screen, so the open chat
            // flickered and jumped on each rebase (applyRebasedDb.ts).
            normalizeDatabase(mergedDb)
            const languageBefore = db.language
            const releaseChats = suppressChatTracking((db.characters ?? []).flatMap((character) =>
                (character?.chats ?? [])
                    .filter((chat) => chat?.id && !chat._placeholder)
                    .map((chat) => ({ chaId: character.chaId, chatId: chat.id })),
            ))
            try {
                applyMergedDbInPlace(db, mergedDb)
                rebaseSwapped = true
                rehomeHydratedChats(db.characters ?? [])
                // selectedCharID is an index into db.characters; the merged
                // array follows the server's order and may have gained or lost
                // entries, so re-point it at the same character (or clear it
                // if gone) before anything redraws: for one flush the old
                // index would show, and track, another bot (the review,
                // 2026-10-21).
                if (selectedChaId && !skippedArchivedCharIds.includes(selectedChaId)) {
                    const idx = (db.characters ?? []).findIndex((char) => char?.chaId === selectedChaId)
                    if (idx === -1) {
                        deselectCharacter()
                    } else if (idx !== get(selectedCharID)) {
                        selectedCharID.set(idx)
                    }
                } else if (selectedChaId) {
                    deselectCharacter()
                }
                await tick()
            } finally {
                releaseChats()
            }
            // setDatabase did this too: a language changed on another device applies here.
            if (db.language !== languageBefore) changeLanguage(db.language)
            // A send streaming into the old database object addresses it by
            // captured indices; let it re-resolve them against the new one.
            notifyDatabaseRebased()
            // The open chat was removed elsewhere, or the one shown now is not
            // loaded here: open it as a switch does, loading its body.
            const shown = getCurrentCharacter()
            if (selectedChaId && shown?.chaId === selectedChaId && (removedOpenChat || shown.chats?.[shown.chatPage]?._placeholder)) {
                if (removedOpenChat) notifyInfo(language.remoteOpenChatRemoved)
                changeChatTo(shown.chatPage)
            }
            if (skippedArchivedCharIds.length > 0) {
                // Deactivated on another device while this one still held
                // edits for them; the edits were dropped (see rebaseMerge).
                const names = skippedArchivedCharIds.map((chaId) => localNames.get(chaId) ?? chaId).join(', ')
                console.warn('[Save] Dropped local edits to characters deactivated elsewhere:', skippedArchivedCharIds)
                addLog({
                    level: 'warning',
                    source: 'save',
                    message: '[Save] Dropped local edits to characters deactivated on another device',
                    description: skippedArchivedCharIds.join(', '),
                })
                notifyError(language.rebaseSkippedArchived(names))
            }

            if (supportsPatchSync) {
                // Seed from the server's view, not the merged result: the
                // retry then sends the overlaid local changes as a patch
                // instead of an empty patch that 409s into a full write.
                patcher = new RisuSavePatcher()
                await patcher.init(latestDb)
                activeSavePatcher = patcher
                baselineReseeded(true)
                // Chats kept open here while the server's chatPage points elsewhere.
                for (const [chaId, chatId] of mergedHolds) chatPageHolds.set(chaId, chatId)
            }
        }
        requeueTrackedChanges(toSave)
        changed = true
        } catch (error) {
            if (!rebaseSwapped) forageStorage.setDbEtag(etagBeforeRebase)
            throw error
        }
    }

    async function persistTrackedChanges(
        toSave: toSaveType,
        timing: SaveTiming,
        editSeqAtStart: number,
        options?: {
            forceFullWrite?: boolean
            skipBroadcast?: boolean
        }
    ): Promise<'saved' | 'retry' | 'caught-up' | 'noop'> {
        if (gotChannel) {
            // Data is saved in another tab.
            await sleep(1000)
            return 'noop'
        }

        const db = getDatabase()
        if (!db.characters) {
            await sleep(1000)
            return 'noop'
        }

        // ── Save changed chat content to server ─────────────────────────
        let stageAt = performance.now()
        const lap = () => {
            const now = performance.now()
            const ms = Math.round(now - stageAt)
            stageAt = now
            return ms
        }
        const failedChats: { chaId: string, chatId: string, reason: string, busy: boolean }[] = []
        for (const [chaId, chatId] of collectChatsToPersist(db, toSave)) {
            const char = db.characters.find(c => c?.chaId === chaId)
            if (!char) continue
            const chatIndex = (char.chats ?? []).findIndex(c => c?.id === chatId)
            if (chatIndex === -1) continue
            const chat = char.chats[chatIndex]
            // Skip placeholders — they have no real data to save
            if (!chat || chat._placeholder) continue
            // The chat last opened stays in the tracker after every save
            // (takeTrackedChanges), also once the user has left it, so every
            // later save sent it again unchanged (2026-10-21). It stays
            // tracked: a write that reaches it unmarked (an illustration
            // finishing, a plugin) changes it and goes out with the next save.
            if (chatUnchangedSinceSave(chaId, chatId, chat)) {
                toSave.chat = toSave.chat.filter((pair) => pair?.[0] !== chaId || pair?.[1] !== chatId)
                // OFFLINE-EDITS-KEPT: the server holds this body already.
                void indexedDbOfflineChats.dropIfSaved(offlineChatKey(chaId, chatId), editSeqAtStart).catch(() => {})
                continue
            }
            try {
                const intent = classifyChatSaveIntent(knownChatIdsByCharacter, chaId, chatId)
                // Mid-reroll the old reply is out of the chat: save it in place
                // (chatCopySnapshot.ts), never the chat without it.
                const placeholder = get(rerollPlaceholders).get(chatId)
                const pendingGenerationId = placeholder ? get(generationStates).get(chatGenKey(chatId))?.generationId : undefined
                // An edit landing while the body uploads keeps the chat dirty.
                const sentSeq = hydratedChatDirtySeq(chaId, chatId)
                await saveChatToServer(chaId, chatIndex, chatId, chatForSave(chat, pendingGenerationId, placeholder), intent, {
                    preserveServerCopy: (serverChat) => keepServerChatCopy(char, serverChat),
                    applyMerged: (merged, sent) => applyMergedChat(char, chatId, merged, sent),
                })
                // The body endpoint has now acknowledged this identity even if
                // the following catalog PATCH needs to rebase/retry. A second
                // body save must use its ETag, not fail if-none-match again.
                const knownChatIds = knownChatIdsByCharacter.get(chaId) ?? new Set<string>()
                knownChatIds.add(chatId)
                knownChatIdsByCharacter.set(chaId, knownChatIds)
                markHydratedChatPersisted(chaId, chatId, sentSeq)
                // OFFLINE-EDITS-KEPT: the global edit sequence captured when
                // this save started bounds what its acknowledged body can clear.
                void indexedDbOfflineChats.dropIfSaved(offlineChatKey(chaId, chatId), editSeqAtStart)
                    .catch((error) => console.warn('[Offline edits] could not clear saved chat', error))
                // Saved: a rebase of the catalog below must not queue it
                // again. Re-saving an already saved chat kept two pages
                // overwriting each other's copy on every save cycle, each
                // time keeping the other's as "(다른 기기 사본)" (2026-10-15:
                // 80+ copies in an hour, PC and phone, nobody touching them).
                toSave.chat = toSave.chat.filter((pair) => pair?.[0] !== chaId || pair?.[1] !== chatId)
            } catch (e) {
                if (e instanceof ChatYieldError) {
                    console.warn(`[Save] chat ${chaId}/${chatId} conflicted again right after a copy was kept; taking the server's copy`)
                    await replaceChatBody(char.chats, chaId, chatId, e.serverChat)
                    markHydratedChatPersisted(chaId, chatId)
                    toSave.chat = toSave.chat.filter((pair) => pair?.[0] !== chaId || pair?.[1] !== chatId)
                    continue
                }
                if (isRequestTimeout(e)) throw e
                const busy = e instanceof ConflictError && e.code === 'CHAT_BUSY'
                if (busy) console.warn(`[Save] chat ${chaId}/${chatId} is generating on another page; saving it once that ends`)
                else console.error(`[Save] Failed to save chat ${chaId}/${chatId}:`, e)
                failedChats.push({
                    chaId,
                    chatId,
                    reason: e instanceof Error ? e.message : String(e),
                    busy,
                })
            }
        }
        // Only chats another page is generating in: wait quietly for it.
        if (failedChats.length > 0 && failedChats.every((chat) => chat.busy)) {
            throw new ChatBusyDeferral()
        }
        if (failedChats.length > 0) {
            const details = [...new Set(failedChats.map(chat => chat.reason))].slice(0, 2).join(' / ')
            throw new Error(
                  `Failed to save ${failedChats.length} chat${failedChats.length === 1 ? '' : 's'}`
                  + (details ? `: ${details}` : ''),
              )
        }
        timing.chatsMs = lap()

        let saved = false
        let newEtag: string | undefined
        // Characters the patcher saw change by hash in this attempt, so a
        // rebase overlays every edited character, not only the tracked ones.
        let attemptedChangedCharIds: string[] = []
        // Decided in the same tick as the ids above: rebase attributes edits
        // by chaId, so with a missing or repeated one the pre-existing
        // behaviour (full write, plain rebase) is kept for this save.
        let attemptedIdsAmbiguous = false
        // The deactivated list as of the last sync, read BEFORE set() below
        // advances the patcher's baseline to this attempt's local state; a
        // rebase classifies in-flight (de)activations against it.
        let syncedArchivedIds: ReadonlySet<string> = new Set()
        // Same baseline, whole: a rebase copies a root key from local only
        // when it differs from this. null (non-patch mode) = local wins.
        let syncedBaselineDb: Database | null = null

        if (supportsPatchSync && !options?.forceFullWrite) {
            // `set()` advances its baseline. Calculate on an isolated draft and
            // publish that draft only after /api/patch succeeds; a thrown fetch
            // or rejected response must leave the original retry baseline intact.
            syncedArchivedIds = patcher.baselineArchivedCharacterIds()
            syncedBaselineDb = patcher.baselineDb()
            const patchDraft = patcher.fork()
            lap()
            const patchData = await patchDraft.set(db, safeStructuredClone(toSave), { chatPageHolds })
            timing.patchSetMs = lap()
            attemptedChangedCharIds = patchDraft.changedCharacterIdsOfLastSet()
            attemptedIdsAmbiguous = hasAmbiguousCharacterIds(db.characters ?? [])
            // Refuse to send patches that would corrupt server-side lazy chats.
            // chatToStub strips chats to metadata before diffing, so the only
            // way these ops appear is a baseline desync. Falling through to a
            // full write rebuilds the server's stub view from scratch and
            // resyncs the patcher baseline. The console.error is the primary
            // breadcrumb for tracking down the unknown root cause.
            const dangerous = findDangerousChatOps(patchData.patch)
            if (dangerous.length > 0) {
                // Always log a one-line summary so production environments
                // see enough to file a bug report. The rich dump below is
                // gated behind a localStorage flag — chronic loops would
                // otherwise dump 5 console.errors every 5s save cycle.
                const sampleOps = dangerous.slice(0, 3).map(d => `${d.op} ${d.path}`).join(', ')
                console.error(
                    `[Save] Patcher emitted ${dangerous.length} chat-internal field op(s) — `
                    + `falling back to full write. sample: ${sampleOps}`
                    + ` (verbose dump: localStorage.setItem('${CHAT_GUARD_DEBUG_KEY}', '1') then reproduce)`
                )
                showChatGuardToastThrottled('client')
                timing.fullWriteReason = 'chat-guard'

                if (isChatGuardDebugEnabled()) {
                // ── Diagnostic dump for unknown root cause ────────────────
                // chatToStub is supposed to strip every chat down to 6
                // metadata fields before the diff. If non-stub fields end
                // up in patch ops, something slipped past it. Dump enough
                // shape info to figure out which side of the diff carries
                // the contraband (baseline vs current) and what flags the
                // chat object has.
                const affectedChats: Record<string, any> = {}
                const seen = new Set<string>()
                const baselineCharsLen = (patchDraft as any).lastSyncedDb?.characters?.length ?? -1
                const currentCharsLen = db.characters?.length ?? -1

                const summarize = (c: any) => {
                    if (c == null) return null
                    const keys = Object.keys(c)
                    // Per-key shape: which fields are strings vs arrays vs objects vs primitives
                    const keyShapes: Record<string, string> = {}
                    for (const k of keys) {
                        const v = c[k]
                        if (v === null) keyShapes[k] = 'null'
                        else if (Array.isArray(v)) keyShapes[k] = `Array(${v.length})`
                        else if (typeof v === 'object') keyShapes[k] = `Object(${Object.keys(v).length})`
                        else keyShapes[k] = `${typeof v}=${typeof v === 'string' && v.length > 30 ? v.slice(0, 30) + '…' : JSON.stringify(v)}`
                    }
                    return {
                        keys,                                  // full key list, not just length
                        keyShapes,                             // per-key type/preview
                        classification: classifyChat(c),
                        _stub: c._stub,
                        _placeholder: c._placeholder,
                        hasMessage: Array.isArray(c.message),
                        messageLen: Array.isArray(c.message) ? c.message.length : null,
                        id: c.id,
                        name: c.name,
                        // Type fingerprints help identify Svelte $state proxies
                        // or other wrapper objects that might bypass deep clone.
                        ctor: c?.constructor?.name,
                        isFrozen: Object.isFrozen(c),
                        isProxy: typeof c === 'object' && c !== null && (c as any)?.[Symbol.toStringTag] !== undefined,
                    }
                }

                // Re-run chatToStub on the current chat to see what the patcher
                // would have produced. If this still has non-stub fields, the
                // bug is INSIDE chatToStub's isChatStub short-circuit (chat
                // already has `_stub: true` but isn't actually a stub).
                const stubReplay = (c: any) => {
                    if (c == null) return null
                    try {
                        const result = chatToStub(c)
                        return summarize(result)
                    } catch (e) {
                        return { error: String(e) }
                    }
                }

                for (const op of dangerous) {
                    const m = op.path.match(/^\/characters\/(\d+)\/chats\/(\d+)\//)
                    if (!m) continue
                    const key = `${m[1]}/${m[2]}`
                    if (seen.has(key)) continue
                    seen.add(key)
                    if (seen.size > 5) break
                    const ci = +m[1], chi = +m[2]
                    const baselineChar = (patchDraft as any).lastSyncedDb?.characters?.[ci]
                    const currentChar = db.characters?.[ci]
                    const baselineChat = baselineChar?.chats?.[chi]
                    const currentChat = currentChar?.chats?.[chi]
                    const opsForThisChat = dangerous.filter(d => d.path.startsWith(`/characters/${ci}/chats/${chi}/`))
                    // Reference identity: same object? same chats array? same chat slot?
                    const refIdentity = {
                        sameCharacter: baselineChar === currentChar,
                        sameChatsArray: baselineChar?.chats === currentChar?.chats,
                        sameChatSlot: baselineChat === currentChat,
                    }
                    affectedChats[key] = {
                        characterContext: {
                            baselineChaId: baselineChar?.chaId,
                            currentChaId: currentChar?.chaId,
                            chaIdsMatch: baselineChar?.chaId === currentChar?.chaId,
                            baselineChatsLen: baselineChar?.chats?.length ?? -1,
                            currentChatsLen: currentChar?.chats?.length ?? -1,
                            refIdentity,
                        },
                        baselineChat: summarize(baselineChat),
                        currentChat: summarize(currentChat),
                        // The crucial diagnostic: if this still leaks message etc,
                        // chatToStub's isChatStub fast-path was the offender.
                        currentAfterChatToStub: stubReplay(currentChat),
                        baselineAfterChatToStub: stubReplay(baselineChat),
                        opsForThisChat,
                    }
                }

                // Distribution of stub/placeholder flags across the affected
                // characters' chats — useful to spot wholesale corruption
                // (e.g. a plugin replacing the entire chats array with
                // _stub-tagged objects).
                const charsDistribution: Record<string, any> = {}
                for (const k of Array.from(seen).slice(0, 3)) {
                    const ci = +k.split('/')[0]
                    const baselineChats = (patchDraft as any).lastSyncedDb?.characters?.[ci]?.chats ?? []
                    const currentChats = db.characters?.[ci]?.chats ?? []
                    const tally = (chats: any[]) => {
                        const t = { total: chats.length, stub: 0, placeholder: 0, hybrid: 0, full: 0, neither: 0 }
                        for (const c of chats) {
                            if (!c) continue
                            const isStub = c._stub === true
                            const isPh = c._placeholder === true
                            const hasMsg = Array.isArray(c.message)
                            if (isStub && hasMsg) t.hybrid++
                            else if (isStub) t.stub++
                            else if (isPh) t.placeholder++
                            else if (hasMsg) t.full++
                            else t.neither++
                        }
                        return t
                    }
                    charsDistribution[`character[${ci}]`] = {
                        baseline: tally(baselineChats),
                        current: tally(currentChats),
                    }
                }

                let activeCharID = -1
                try { selectedCharID.subscribe(v => { activeCharID = v })() } catch {}
                console.error('[Save:guard-debug] context:', {
                    baselineCharsLen,
                    currentCharsLen,
                    selectedCharID: activeCharID,
                    totalDangerousOps: dangerous.length,
                    uniqueAffectedChats: seen.size,
                })
                console.error('[Save:guard-debug] all dangerous ops:', dangerous)
                console.error('[Save:guard-debug] affected chats (baseline / current / stubReplay):', affectedChats)
                console.error('[Save:guard-debug] chats[] distribution per affected character:', charsDistribution)
                }
                // Leave saved=false so the full-write path below kicks in.
            } else {
                // The revision this client last synced against, read before
                // the patch: a 409 returns the server's current etag, which
                // is adopted only on success — adopting it on failure would
                // let the full-write fallback pass x-if-match over another
                // device's write.
                const syncedEtag = forageStorage.getDbEtag()
                const patchResult = await forageStorage.patchItem('database/database.bin', patchData)
                timing.patchRequestMs = lap()
                timing.server = patchResult.serverTimings
                saved = patchResult.success
                if (saved) {
                    patcher = patchDraft
                    // Asset-manifest edits update the baseline through
                    // activeSavePatcher; left on the replaced patcher they
                    // would edit a stale baseline and cost a 409 rebase.
                    activeSavePatcher = patcher
                    pruneChatPageHolds(db)
                    if (patchResult.etag) {
                        newEtag = patchResult.etag
                        forageStorage.setDbEtag(patchResult.etag)
                    }
                    // No full encode on a patch save: estimate the full-write
                    // payload from the patcher's per-entry JSON instead.
                    recordDbTransferSize(patcher.estimatePayloadBytes(), 'save')
                } else {
                    timing.fullWriteReason = 'rejected'
                }
                if (patchResult.persistWarning) {
                    showPersistWarningOnce(patchResult.persistWarning)
                }
                // Server's chat-internal-field guard rejected the patch — the
                // client-side guard above missed this case. Surface to user
                // and continue to the conflict handling below (rebase or full write).
                if (patchResult.chatGuardRejected) {
                    console.error('[Save] Server rejected patch — chat-internal field ops detected server-side')
                    showChatGuardToastThrottled('server')
                }
                // Hash mismatch: name the diverged keys so a repeated
                // conflict (every save falling through to a full write)
                // can be traced from the system log instead of only
                // "expected≠server" on the server console.
                if (!patchResult.success && patchResult.hashDiagnostics) {
                    try {
                        const report = patcher.describeHashMismatch(patchResult.hashDiagnostics)
                        console.warn('[Save] Patch hash mismatch, diverged keys:', report)
                        addLog({
                            level: 'warning',
                            source: 'save',
                            message: `[Save] Patch hash mismatch: ${summarizeHashMismatch(report)}`.slice(0, 300),
                            description: JSON.stringify(report),
                        })
                    } catch (e) {
                        console.warn('[Save] Failed to describe patch hash mismatch:', e)
                    }
                } else if (!patchResult.success && patchResult.conflictCode && !patchResult.chatGuardRejected) {
                    // Any other server guard (asset manifest, deactivated
                    // character): say which, or the fallback below hides it.
                    console.warn('[Save] Patch rejected by server:', patchResult.conflictCode, patchResult.conflictError ?? '')
                    addLog({
                        level: 'warning',
                        source: 'save',
                        message: `[Save] Patch rejected: ${patchResult.conflictCode}`,
                        description: patchResult.conflictError,
                    })
                    if (patchResult.conflictCode === 'ARCHIVE_GUARD_REJECTED' && patchResult.etag === syncedEtag) {
                        // Our own revision was refused for an invalid
                        // deactivation state (e.g. a character returned from
                        // the archive without /activate after a server
                        // restart). A full write or rebase would only replay
                        // the same state; surface it through the error path
                        // instead of cycling.
                        throw new SaveRejectedError(patchResult.conflictError ?? 'Save rejected: deactivated-character state is inconsistent')
                    }
                }
                // Another device wrote first and its patches are queued (or
                // arriving): land them, then retry this save as a patch on
                // top, instead of downloading the database to rebase.
                const serverHash = patchResult.hashDiagnostics?.serverHash
                if (!patchResult.success && patchResult.conflictCode === 'HASH_MISMATCH' && patchResult.etag
                    && patchResult.etag !== syncedEtag && !attemptedIdsAmbiguous && typeof serverHash === 'string') {
                    const caughtUp = await catchUp({
                        target: serverHash,
                        queue: dbPatchQueue,
                        hash: () => patcher.hash(),
                        cursor: () => baselineCursor,
                        land: async (event) => (await applyRemoteDbPatch(event)).status,
                        usable: () => !!realtimeConnection?.connected && !chainBroken,
                        deadlineMs: 1500,
                        sleep,
                    })
                    if (caughtUp) {
                        countLanding('caughtUp')
                        requeueTrackedChanges(toSave)
                        changed = true
                        return 'caught-up'
                    }
                    // Landings may have advanced the patcher: the rebase below compares against it.
                    syncedBaselineDb = patcher.baselineDb()
                    syncedArchivedIds = patcher.baselineArchivedCharacterIds()
                    countLanding('rebased')
                }
                if (!patchResult.success && patchResult.etag && patchResult.etag !== syncedEtag && attemptedIdsAmbiguous) {
                    // Rebase attributes edits by chaId; with a missing or
                    // repeated one the hash-detected widening could misplace
                    // an edit, so rebase with the tracked list only (the
                    // pre-existing conflict behaviour) and retry.
                    console.warn('[Save] Foreign revision conflict with ambiguous character ids, rebasing tracked changes only...')
                    await rebaseTrackedLocalChangesOnLatestServerDb(patchResult.etag, db, toSave, syncedArchivedIds, syncedBaselineDb)
                    await sleep(Math.min(500 * (savetrys + 1), 3000))
                    return 'retry'
                } else if (!patchResult.success && patchResult.etag && patchResult.etag !== syncedEtag) {
                    // The server's revision is not the one this client last
                    // synced against: someone else wrote in between. A full
                    // write would pass x-if-match with the server's etag and
                    // silently overwrite their changes, so merge theirs first
                    // (the same path a full-write 409 takes) and retry.
                    console.warn('[Save] Patch conflict with a foreign revision, rebasing tracked local changes on latest server DB...')
                    await rebaseTrackedLocalChangesOnLatestServerDb(
                        patchResult.etag, db, withTrackedCharacters(toSave, attemptedChangedCharIds), syncedArchivedIds, syncedBaselineDb,
                    )
                    await sleep(Math.min(500 * (savetrys + 1), 3000))
                    return 'retry'
                }
            }
        }
        if (!saved) {
            if (supportsPatchSync && !options?.forceFullWrite) {
                console.warn('[Save] Patch conflict, falling through to full write...')
            }
            timing.fullWriteReason ??= options?.forceFullWrite ? 'forced' : 'no-patch-sync'
            // ── database.bin: exclude chat payload (stubs only via encoder) ──
            // Encoded only here, from a fresh encoder: a patch save never
            // needs the whole payload, and a fresh init (then set, which adds
            // the root __directory) cannot carry stale preset/module blocks.
            lap()
            const fullEncoder = new RisuSaveEncoder()
            await fullEncoder.init(db, { compression: false })
            await fullEncoder.set(db, safeStructuredClone(toSave))
            const dbData = new Uint8Array(fullEncoder.encode())
            recordDbTransferSize(dbData.byteLength, 'save')
            timing.fullEncodeMs = lap()
            const currentEtag = forageStorage.getDbEtag()
            try {
                await forageStorage.setItem('database/database.bin', dbData, currentEtag ?? undefined, { saveDeadline: true })
            } catch (conflictErr) {
                if (conflictErr instanceof ConflictError) {
                    if (conflictErr.code === 'ARCHIVE_GUARD_REJECTED' && currentEtag && conflictErr.currentEtag === currentEtag) {
                        // Our own revision, refused for an inconsistent
                        // deactivation state: a rebase would download the DB
                        // and replay the same state into the same rejection.
                        throw new SaveRejectedError(conflictErr.message)
                    }
                    console.warn('[Save] Full-write conflict detected, rebasing tracked local changes on latest server DB...')
                    await rebaseTrackedLocalChangesOnLatestServerDb(
                        conflictErr.currentEtag ?? null, db,
                        attemptedIdsAmbiguous ? toSave : withTrackedCharacters(toSave, attemptedChangedCharIds),
                        syncedArchivedIds, syncedBaselineDb,
                    )
                    await sleep(Math.min(500 * (savetrys + 1), 3000))
                    return 'retry'
                }
                throw conflictErr
            }
            timing.fullWriteMs = lap()

            // Re-init patcher from the data we just wrote so both sides
            // share the same baseline (including setDatabase defaults).
            if (supportsPatchSync) {
                const decodedDb = await decodeRisuSave(dbData)
                await patcher.init(decodedDb)
                // A full write publishes db-stale; the chain starts over from it.
                baselineReseeded(false)
                await resyncBaselineAfterFullWrite()
            }
        }

        updateKnownChatsAfterSuccessfulSave(db, toSave)

        // The server now owns every full chat payload. After a successful save,
        // fold old server-hydrated chats back to metadata-only placeholders so
        // a long browsing session cannot grow memory without bound.
        const activeIndex = get(selectedCharID)
        const activeCharacter = db.characters[activeIndex]
        const activeChat = activeCharacter?.chats?.[activeCharacter.chatPage]
        await evictHydratedChatCache([
            { chaId: activeCharacter?.chaId, chatId: activeChat?.id },
            ...chatsShownBesideSelection(get(splitChatOpen)),
        ])

        if (newEtag) {
            forageStorage.setDbEtag(newEtag)
        }

        // Legacy stores still need the coarse same-browser handoff. Node mode
        // uses database/chat ETags plus per-chat leases, so broadcasting every
        // chat save would needlessly reload an unrelated conversation tab.
        if (channel && !supportsPatchSync && !options?.skipBroadcast) {
            channel.postMessage(sessionID)
        }


        return 'saved'
    }

    // A chat that changed on another device is saved over the server copy
    // anyway (NodeStorage.saveOverConflict). When that copy holds messages
    // this page lacks, it is kept first as a chat of its own — appended, so
    // no existing chat index shifts — and saved before the overwrite.
    // Loop breaker: a page that already kept a copy of this chat a moment ago
    // and conflicts on it again is fighting another page that keeps saving
    // its own version. It takes the server's copy then, instead of saving
    // over it and keeping yet another copy (2026-10-15: two pages did that
    // every save cycle). One copy per chat per page every 10 minutes.
    const CONFLICT_COPY_QUIET_MS = 10 * 60 * 1000
    const recentConflictCopies = new Map<string, number>()

    /**
     * A save merged this chat with another device's copy by message id
     * (chatMerge.ts): the chat on screen takes the merge, keeping whatever was
     * added here since the save began. Not while a reply is being written
     * into it, whose pipeline holds message indices: the save waits instead.
     */
    function applyMergedChat(char: { chaId: string, chats: Chat[] }, chatId: string, merged: Message[], sent: Message[]): boolean {
        if (get(generationStates).has(chatGenKey(chatId)) || get(rerollPlaceholders).has(chatId)) return false
        const live = (char.chats ?? []).find((chat) => chat?.id === chatId)
        if (!live || live._placeholder || !Array.isArray(live.message)) return true
        const sentBase = messageBase(sent)
        const next = sentBase ? mergeChatMessages(sentBase, live.message, merged) : null
        if (!next) return false
        if (next.length !== live.message.length || next.some((message, index) => message !== live.message[index])) {
            live.message.splice(0, live.message.length, ...next)
        }
        return true
    }

    async function keepServerChatCopy(char: { chaId: string, chats: Chat[] }, serverChat: Chat) {
        const key = `${char.chaId}|${serverChat.id}`
        const last = recentConflictCopies.get(key)
        if (last !== undefined && Date.now() - last < CONFLICT_COPY_QUIET_MS) throw new ChatYieldError(serverChat)
        recentConflictCopies.set(key, Date.now())
        const copy: Chat = { ...serverChat, id: v4(), name: language.chatConflictCopyName(serverChat.name ?? '') }
        char.chats.push(copy)
        await saveChatToServer(char.chaId, char.chats.length - 1, copy.id, copy, 'create')
        const knownChatIds = knownChatIdsByCharacter.get(char.chaId) ?? new Set<string>()
        knownChatIds.add(copy.id)
        knownChatIdsByCharacter.set(char.chaId, knownChatIds)
        notifyInfo(language.chatConflictCopySaved(copy.name))
    }

    let lastSaveFailureNotice = { message: '', at: 0 }

    async function triggerSave(options?: {
        forceFullWrite?: boolean
        skipBroadcast?: boolean
        /** Save even with nothing tracked: an empty patch meets the server's hash (requestCatchUp). */
        catchUp?: boolean
    }) {
        if (saveInFlight) {
            if (remoteHoldsSlot) saveRequestedWhileRemoteHeld = true
            return saveInFlight
        }
        // Handed off: leave the tracker as it is. Taking and requeueing it
        // every cycle would hide edits from the unsaved-edits download.
        if (gotChannel) {
            return
        }

        const toSave = takeTrackedChanges()
        activeToSave = toSave
        if (!hasTrackedChanges(toSave) && !options?.forceFullWrite && !options?.catchUp) {
            activeToSave = null
            return
        }
        const editSeqAtStart = editSeq

        const seq = ++saveSeq
        saveInFlight = (async () => {
            saving.state = true
            const startedAt = performance.now()
            const timing = newSaveTiming()
            const recordSample = (outcome: SaveOutcome) => recordSaveSample({
                ...timing, at: Date.now(), outcome, totalMs: Math.round(performance.now() - startedAt),
            })
            try {
                const result = await persistTrackedChanges(toSave, timing, editSeqAtStart, options)
                lastAttemptTimedOut = false
                if (result === 'saved') recordSample(timing.fullWriteReason ? 'full' : 'patch')
                else if (result === 'retry') recordSample('retry')
                if (result === 'saved') {
                    lastSavedSeq = seq
                    savedEditSeq = Math.max(savedEditSeq, editSeqAtStart)
                    savetrys = 0
                    lastSaveFailureNotice = { message: '', at: 0 }
                    consecutiveRetries = 0
                    consecutiveCaughtUp = 0
                    // Saved at the server's hash: nothing is missing any more.
                    chainBroken = false
                    catchUpRequested = false
                } else if (result === 'caught-up') {
                    // Landed what the server had, then retried at once; only a
                    // run of these that never settles counts as retrying.
                    recordSample('retry')
                    consecutiveCaughtUp += 1
                    if (consecutiveCaughtUp > 10) consecutiveRetries += 1
                } else if (result === 'retry') {
                    // A rebase requeued the changes; a conflict that never
                    // settles must surface instead of re-downloading forever.
                    consecutiveRetries += 1
                    if (consecutiveRetries > MAX_CONSECUTIVE_SAVE_RETRIES) {
                        // Another page keeps saving too (the other split
                        // pane, a phone): keep saving, more slowly, instead
                        // of stopping behind a modal that said to reload
                        // (the user's request, 2026-10-17).
                        const over = consecutiveRetries - MAX_CONSECUTIVE_SAVE_RETRIES
                        saveRetryAt = Date.now() + Math.min(2000 * over, 30000)
                        if (over === 1) console.warn('[Save] still rebasing after repeated conflicts; retrying with backoff')
                    }
                } else if (result === 'noop' && hasTrackedChanges(toSave)) {
                    requeueTrackedChanges(toSave)
                    changed = true
                }
            } catch (error) {
                lastAttemptTimedOut = isRequestTimeout(error)
                requeueTrackedChanges(toSave)
                if (error instanceof ChatBusyDeferral) {
                    recordSample('retry')
                    saveRetryAt = Date.now() + 5000
                    changed = true
                    return
                }
                recordSample('error')
                if (error instanceof SaveRejectedError) {
                    // Deterministic rejection: the generic backoff below would
                    // only repeat the download/replay cycle (up to 30 full
                    // downloads before this alert used to appear). Surface it
                    // now; the changes stay queued for the next edit.
                    console.error(error)
                    alertError(error)
                    savetrys = 0
                    return
                }
                // OFFLINE-EDITS-KEPT
                stashUnsavedChats('save failed', true)
                savetrys += 1
                console.error(error)
                if (savetrys < 5) {
                    await sleep(Math.min(500 * savetrys, 3000))
                } else {
                    // Keep retrying: the changes are requeued, but nothing
                    // else would start another save until the next edit.
                    // The wait runs outside saveInFlight so flushSaves is not
                    // held up by it. A toast rather than a modal, so typing is
                    // not interrupted; it repeats only for a different error
                    // or after a minute.
                    const message = error instanceof Error ? error.message : String(error)
                    if (lastSaveFailureNotice.message !== message
                        || Date.now() - lastSaveFailureNotice.at >= 60_000) {
                        notifyError(error, { source: 'save', description: lastStashSucceeded
                            ? language.offlineChatsKeptAfterFailure
                            : 'Unsaved changes are still in this tab. Do not refresh or close it before saving or copying them.' })
                        lastSaveFailureNotice = { message, at: Date.now() }
                    }
                    saveRetryAt = Date.now() + Math.min(5000 * (savetrys - 4), 30000)
                }
                changed = true
            } finally {
                saving.state = false
                saveInFlight = null
                activeToSave = null
            }
        })()

        return saveInFlight
    }

    requestImmediateSaveImpl = async (options) => {
        changed = true
        await tick()
        await triggerSave({
            forceFullWrite: options?.forceFullWrite,
        })
    }

    // ── Live changes from other devices ─────────────────────────────────
    // The server streams every accepted write (sync/realtimeSync.ts). Database
    // patches land by three-way merge (sync/remoteDbPatch.ts) while this page
    // holds the save slot, so a save and a landing never interleave; a page
    // with edits of its own still takes them. A patch that cannot land breaks
    // the chain: a catch-up save then meets the server's newer hash and
    // either lands what is queued (catchUp) or rebases, as before the stream.
    // Chat bodies are refreshed one chat at a time, newest event only.
    let remoteWorker: Promise<void> | null = null
    // Give up on chat refreshes blocked this long behind a generation; the
    // chat's own save conflict handling remains.
    const REMOTE_CHAT_WAIT_LIMIT_MS = 120_000
    // A backlog this long, or this old, cannot be landed in time: drop it and
    // catch up through a save instead.
    const DB_PATCH_QUEUE_LIMIT = 500
    const DB_PATCH_QUEUE_MAX_AGE_MS = 10 * 60_000

    // Function declarations: the rebase (above) asks these too.
    function chatSavePending(chaId: string, chatId: string) {
        return changeTracker.chat.some((pair) => pair?.[0] === chaId && pair?.[1] === chatId)
    }
    // A chat a reply is being written into, or with edits not saved yet;
    // with `queued`, also one waiting in the save tracker.
    function chatInUseHere(chaId: string, chatId: string, queued: boolean): boolean {
        if (get(generationStates).has(chatGenKey(chatId)) || get(rerollPlaceholders).has(chatId)) return true
        const chat = getDatabase().characters?.find((character) => character?.chaId === chaId)?.chats?.find((candidate) => candidate?.id === chatId)
        if (!chat) return false
        if (chat._placeholder) return isHydrating(chaId, chatId)
        // A loaded body the cache does not know counts as busy.
        return chat.isStreaming === true || hydratedChatState(chaId, chatId) !== 'clean' || (queued && chatSavePending(chaId, chatId))
    }

    // What a landing may touch on this page (remoteLanding.ts asks).
    const landingPage: LandingPage = {
        selectedChaId: () => getDatabase().characters?.[get(selectedCharID)]?.chaId ?? null,
        splitPaneChats: () => chatsShownBesideSelection(get(splitChatOpen)),
        isChatBusy: (chaId, chatId) => chatInUseHere(chaId, chatId, true),
        isCharacterGenerating: (chaId) => generatingCharacters(getDatabase()).has(chaId),
        suppressChatTracking: (chats) => suppressChatTracking([...chats]),
        deselect: () => deselectCharacter(),
        repointSelected: (chaId) => {
            if (!chaId) return
            const index = (getDatabase().characters ?? []).findIndex((character) => character?.chaId === chaId)
            if (index >= 0 && index !== get(selectedCharID)) selectedCharID.set(index)
        },
        notifyDatabaseRebased: () => notifyDatabaseRebased(),
        rehome: (characters) => rehomeHydratedChats(characters),
    }

    // Never fold a chat this page is using back to a placeholder: the one on
    // screen in either pane, or one a reply is on its way into.
    setHydratedChatEvictionGuard((chaId, chatId) => {
        if (chatInUseHere(chaId, chatId, true)) return true
        const selected = getDatabase().characters?.[get(selectedCharID)]
        if (selected?.chaId === chaId && selected.chats?.[selected.chatPage]?.id === chatId) return true
        return chatsShownBesideSelection(get(splitChatOpen)).some((ids) => ids.chaId === chaId && ids.chatId === chatId)
    })

    async function applyRemoteDbPatch(event: DbPatchEvent): Promise<LandResult> {
        if (!supportsPatchSync) return { status: 'invalid', reason: 'no-patch-sync' }
        if (alreadyLanded(event, baselineCursor)) {
            countLanding('already')
            return { status: 'already' }
        }
        // Log only for now: the server publishes the revision each patch built on.
        const etagNow = forageStorage.getDbEtag()
        if (event.prevEtag && etagNow && event.prevEtag !== etagNow) countLanding('etagMismatch')
        const db = getDatabase()
        const result = await landRemoteDbPatch({
            patcher,
            db,
            event,
            page: landingPage,
            holds: chatPageHolds,
            clone: safeStructuredClone,
            normalize: normalizeJSON,
            characterWithStubs,
            findDangerousChatOps,
            toPlaceholders: convertStubsToPlaceholders,
            writeSection: async (run) => {
                const out = run()
                try {
                    await tick()
                } finally {
                    out.release?.()
                }
                return out.result
            },
            commit: (next, plan) => {
                patcher = next
                activeSavePatcher = next
                if (typeof event.etag === 'string') forageStorage.setDbEtag(event.etag)
                if (event.instanceId) baselineCursor = { instanceId: event.instanceId, seq: event.seq }
                chainBroken = false
                for (const [chaId, chatId] of plan.holdUpdates) {
                    if (chatId === null) chatPageHolds.delete(chaId)
                    else chatPageHolds.set(chaId, chatId)
                }
            },
        })

        if (result.status === 'applied') {
            countLanding('applied')
            const plan = result.plan
            // Every chat in the catalog has a body on the server (a device
            // saves the body before listing it), so saves here update, not create.
            for (const [chaId, chatIds] of plan.knownChats) {
                const known = knownChatIdsByCharacter.get(chaId) ?? new Set<string>()
                for (const chatId of chatIds) known.add(chatId)
                knownChatIdsByCharacter.set(chaId, known)
            }
            for (const chaId of plan.removedCharacters) knownChatIdsByCharacter.delete(chaId)
            if (plan.languageChanged) changeLanguage(db.language)
            if (plan.removedOpenChat) notifyInfo(language.remoteOpenChatRemoved)
            if (plan.deselect) notifyInfo(language.remoteSelectedCharacterRemoved)
            // The page shows another chat now (its own was removed elsewhere),
            // or one not loaded here: open it as a switch does, loading its body.
            const selected = plan.deselect ? null : db.characters?.[get(selectedCharID)]
            if (selected && (plan.removedOpenChat || selected.chats?.[selected.chatPage]?._placeholder)) changeChatTo(selected.chatPage)
            return result
        }
        if (result.status === 'already' || result.status === 'busy') {
            if (result.status === 'already') countLanding('already')
            return result
        }
        countLanding(result.status)
        chainBroken = true
        requestCatchUp(result.status)
        const reasons = result.status === 'conflict' ? result.reasons.join(',') : result.status === 'invalid' ? result.reason : ''
        addLog({
            level: 'warning',
            source: 'save',
            message: `[RealtimeSync] a change from another device did not land (${result.status}); a save catches up`,
            description: reasons || undefined,
        })
        return result
    }

    async function applyRemoteChat(event: ChatEvent) {
        const storage = forageStorage.realStorage
        if (!storage?.refreshChatFromServer) return
        const db = getDatabase()
        const character = db.characters?.find((candidate) => candidate?.chaId === event.chaId)
        const chats = character?.chats
        if (!chats) return
        const index = chats.findIndex((chat) => chat?.id === event.chatId)
        const slot = index >= 0 ? chats[index] : null
        // A chat that is not loaded fetches the newest body when it is opened.
        if (!slot || slot._placeholder) return
        if (storage.getChatEtag(event.chaId, event.chatId) === event.etag) return

        // Edited here as well: both devices changed it, so let the save path's
        // conflict report it rather than pick a winner silently.
        // Queued for saving counts too, except as the chat last opened left
        // in the tracker unchanged since it was saved (takeTrackedChanges):
        // that one held another device's newer copy off this page for good.
        const edited = () => {
            const current = chats.find((chat) => chat?.id === event.chatId)
            return !current || current._placeholder || current.isStreaming
                || isHydratedChatDirty(event.chaId, event.chatId)
                || (chatSavePending(event.chaId, event.chatId) && !chatUnchangedSinceSave(event.chaId, event.chatId, current))
        }
        if (edited()) return
        await storage.refreshChatFromServer(event.chaId, index, event.chatId, async (full) => {
            if (edited()) return false
            return replaceChatBody(chats, event.chaId, event.chatId, full)
        })
    }

    /** Run `task` holding the save slot, as a save does. */
    async function holdingSaveSlot<T>(task: () => Promise<T>): Promise<T> {
        let release!: () => void
        saveInFlight = new Promise<void>((resolve) => { release = resolve })
        remoteHoldsSlot = true
        try {
            return await task()
        } finally {
            remoteHoldsSlot = false
            saveInFlight = null
            release()
            if (saveRequestedWhileRemoteHeld) {
                saveRequestedWhileRemoteHeld = false
                changed = true
            }
        }
    }

    async function runRemoteWorker() {
        const { doingChat } = await import("./process/index.svelte")
        let chatBlockedSince = 0
        while (dbPatchQueue.length > 0 || chatQueue.length > 0) {
            if (gotChannel) {
                dbPatchQueue.length = 0
                chatQueue.length = 0
                return
            }
            if (saveInFlight) {
                await saveInFlight.catch(() => {})
                continue
            }
            if (dbPatchQueue.length > 0) {
                const head = dbPatchQueue[0]
                if (dbPatchQueue.length > DB_PATCH_QUEUE_LIMIT || Date.now() - (head.receivedAt ?? Date.now()) > DB_PATCH_QUEUE_MAX_AGE_MS) {
                    console.info(`[RealtimeSync] dropped ${dbPatchQueue.length} queued change(s); a save catches up`)
                    dbPatchQueue.length = 0
                    chainBroken = true
                    requestCatchUp('queue-overflow')
                    continue
                }
                let result: LandResult | null = null
                try {
                    result = await holdingSaveSlot(() => applyRemoteDbPatch(head))
                } catch (error) {
                    console.warn('[RealtimeSync] could not apply a remote change:', error)
                    chainBroken = true
                    requestCatchUp('error')
                }
                if (result?.status === 'busy') {
                    await sleep(50)
                    continue
                }
                const at = dbPatchQueue.indexOf(head)
                if (at >= 0) dbPatchQueue.splice(at, 1)
                continue
            }
            // Chat refreshes wait for a reply being written here.
            if (get(doingChat)) {
                chatBlockedSince ||= Date.now()
                if (Date.now() - chatBlockedSince > REMOTE_CHAT_WAIT_LIMIT_MS) {
                    console.info(`[RealtimeSync] dropped ${chatQueue.length} chat refresh(es) that stayed blocked`)
                    chatQueue.length = 0
                    continue
                }
                await sleep(500)
                continue
            }
            chatBlockedSince = 0
            const event = chatQueue.shift()!
            try {
                await holdingSaveSlot(() => applyRemoteChat(event))
            } catch (error) {
                console.warn('[RealtimeSync] could not refresh a chat from another device:', error)
            }
        }
    }

    function startRemoteWorker() {
        remoteWorker ??= runRemoteWorker().finally(() => { remoteWorker = null })
    }

    function enqueueDbPatch(event: DbPatchEvent) {
        dbPatchQueue.push({ ...event, receivedAt: Date.now() })
        startRemoteWorker()
    }
    landServerPatch = (patch) => enqueueDbPatch({ type: 'db-patch', seq: 0, origin: '', ...patch })

    function enqueueChat(event: ChatEvent) {
        // Only the newest body matters. While another device streams a reply
        // it saves the chat every second or so; without this each save would
        // cost a full download of the conversation here.
        queueNewestChat(chatQueue, event)
        startRemoteWorker()
    }

    // How the landings went, counts and kinds only, every ten minutes and
    // when the page is hidden.
    const logLandingStats = () => {
        const entries = Object.entries(landingStats).filter(([, count]) => count > 0)
        if (entries.length === 0) return
        addLog({ level: 'info', source: 'save', message: `[RealtimeSync] ${entries.map(([kind, count]) => `${kind}=${count}`).join(' ')}` })
        for (const [kind] of entries) landingStats[kind] = 0
    }
    setInterval(logLandingStats, 10 * 60_000)
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') logLandingStats()
    })

    const syncStorage = forageStorage.realStorage
    if (supportsPatchSync && syncStorage?.openSyncStream) {
        const connection = startRealtimeSync({
            onDbPatch: enqueueDbPatch,
            onDbStale: (event) => {
                // Archive and activate never change the database root; the
                // archiving page's own patch arrives as a db-patch.
                if (event.reason === 'archive' || event.reason === 'activate') return
                // Unreplayable (full write, too large): what is queued can no
                // longer line up with the baseline.
                dbPatchQueue.length = 0
                chainBroken = true
                requestCatchUp(`stale:${event.reason}`)
            },
            onChat: enqueueChat,
            // Another device writing a reply or typing (remoteActivity.ts).
            onPresence: (event) => receivePresence(event as RemotePresenceEvent),
            // Events were lost. Catch the database up through a save, and
            // re-check the chat on screen.
            onResync: () => {
                chainBroken = true
                baselineCursor = null
                requestCatchUp('resync')
                const character = getDatabase()?.characters?.[get(selectedCharID)]
                const chat = character?.chats?.[character?.chatPage ?? 0]
                if (character?.chaId && chat?.id && !chat._placeholder) {
                    enqueueChat({ type: 'chat', seq: 0, origin: '', chaId: character.chaId, chatId: chat.id, etag: '' })
                }
            },
        }, {
            openStream: (query, signal) => syncStorage.openSyncStream(query, signal),
            clientId: syncStorage.getChatClientId(),
            initialCursor: syncStorage.syncCursor,
        })
        realtimeConnection = connection
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') connection.wake()
        })
        window.addEventListener('online', () => connection.wake())
        // And the replies this page writes, for the other devices.
        if (syncStorage.postPresence) {
            startPresencePublisher((body) => syncStorage.postPresence(body), {
                running: generationStates,
                statuses: requestStatuses,
                // A reply without a request card (the classic path) is measured in the chat.
                replyChars: (chatId) => {
                    const chaId = get(generationStates).get(chatId)?.context?.characterId
                    const characters = getDatabase()?.characters ?? []
                    const owner = characters.find((char) => char?.chaId === chaId)
                        ?? characters.find((char) => char?.chats?.some((chat) => chat?.id === chatId))
                    const last = owner?.chats?.find((chat) => chat?.id === chatId)?.message?.at(-1)
                    return last?.role === 'char' ? String(last.data ?? '').length : 0
                },
                replyPhase: (chatId) => pluginReplyPhase(get(generationStates).get(chatId)?.generationId),
                aborted: (chatId) => wasGenerationAborted(chatGenKey(chatId)),
                outcome: (chatId) => lastReplyOutcome(chatId),
            }, {
                statusCards: () => getDatabase()?.showRequestStatus !== false,
            })
        }
        // And its bot edit tools, for Claude Code, Codex, ... once the MCP server is on.
        void import('./process/mcp/externalBridge').then((bridge) => bridge.startExternalMcpBridge())
    }

    // A save attempt started after the caller's changes, and it succeeded.
    // triggerSave alone cannot promise that: it hands back a save already in
    // flight (which may predate the changes) and swallows failures.
    // An attempt that got no answer in time ends the wait at once: the link
    // is probably down, and every further attempt would wait out its own
    // deadlines (minutes for a full write). The changes stay queued, and the
    // callers report the save as failed.
    flushSavesImpl = async () => {
        await tick()
        for (let attempt = 0; attempt < 6; attempt++) {
            if (saveInFlight) {
                // A remote landing (holdingSaveSlot) is no save attempt: the
                // flag would still be an older save's.
                const awaitedSave = !remoteHoldsSlot
                await saveInFlight
                if (awaitedSave && lastAttemptTimedOut) return false
                continue
            }
            if (gotChannel) return false // this tab no longer saves
            const before = saveSeq
            await triggerSave()
            if (saveSeq === before) return true // nothing was tracked
            if (lastSavedSeq === saveSeq) return true
            if (lastAttemptTimedOut) return false
        }
        return false
    }

    trackCharacterForSaveImpl = (chaId) => {
        if (chaId && !changeTracker.character.includes(chaId)) changeTracker.character.push(chaId)
    }

    let savetrys = 0
    // After repeated failures the loop waits until this time before retrying.
    let saveRetryAt = 0
    unsavedWorkImpl = () => savetrys > 0 || hasDirtyHydratedChats()
    // What a reload into a newer build would lose: the same edit count the
    // handoff uses, failed saves, unsaved chats, or a reply still streaming.
    setStaleBuildSaveState({
        hasUnsavedWork: () => editSeq > savedEditSeq || unsavedWorkImpl() || get(liveGenerationRunning),
        downloadUnsavedEdits: () => downloadFile(`pocketrisu-unsaved-edits-${Date.now()}.json`, buildUnsavedEditsJson()),
    })

    // OFFLINE-EDITS-KEPT: restore once, after the tracker and boot baseline exist.
    if (isNodeServer && !isEmbeddedRisuPane) {
        void whenBootSettled(60_000).then(async () => {
            const restore = async () => {
                const entries = await indexedDbOfflineChats.list()
                for (const entry of entries) editSeq = Math.max(editSeq, entry.editSeq)
                const db = getDatabase()
                // A copy whose save reached the server before the page died
                // (pagehide starts both) must not come back as a conflict:
                // load the server's body first, so an equal one is dropped.
                for (const entry of entries) {
                    const owner = db.characters?.find((c) => c?.chaId === entry.chaId)
                    const index = owner?.chats?.findIndex((c) => c?.id === entry.chatId) ?? -1
                    if (owner && index >= 0 && owner.chats[index]?._placeholder) {
                        await ensureChatHydrated(owner.chats, index, entry.chaId).catch(() => null)
                    }
                }
                const plans = planOfflineRestore(entries, db.characters ?? [], v4, (name) => language.offlineChatCopyName(name))
                let resumed = 0
                offlineOrphans = []
                for (const plan of plans) {
                    const { entry } = plan
                    if (plan.kind === 'orphan') {
                        offlineOrphans.push(entry)
                        console.warn(`[Offline edits] character for chat ${entry.key} is missing; keeping local copy`)
                        continue
                    }
                    if (plan.kind === 'drop') {
                        await indexedDbOfflineChats.drop(entry.key)
                        continue
                    }
                    const character = db.characters.find((c) => c?.chaId === entry.chaId)
                    if (!character) continue
                    if (plan.kind === 'replace' && isHydratedChatDirty(entry.chaId, entry.chatId)) {
                        // Edited on this page before the restore ran: keep
                        // both, the kept copy beside it under a new id.
                        const copy = { ...entry.chat, id: v4(), name: language.offlineChatCopyName(entry.chat.name ?? '') }
                        await indexedDbOfflineChats.put({ ...entry, key: offlineChatKey(entry.chaId, copy.id), chatId: copy.id, chat: copy, created: true, baseEtag: null })
                        await indexedDbOfflineChats.drop(entry.key)
                        character.chats.push(safeStructuredClone(copy))
                        trackCharacterForSaveImpl(entry.chaId)
                        trackChatForSave(entry.chaId, copy.id)
                    } else if (plan.kind === 'replace') {
                        if (!await replaceChatBody(character.chats, entry.chaId, entry.chatId, safeStructuredClone(entry.chat), false)) continue
                        forageStorage.realStorage.adoptChatEtag(entry.chaId, entry.chatId, entry.baseEtag)
                        if (entry.created) knownChatIdsByCharacter.get(entry.chaId)?.delete(entry.chatId)
                        trackChatForSave(entry.chaId, entry.chatId)
                    } else {
                        const restoredChatId = plan.chat.id!
                        // A remotely deleted chat is a new, named local copy.
                        // Move its durable record first so a later boot cannot append it twice.
                        if (!entry.created) {
                            await indexedDbOfflineChats.put({ ...entry, key: offlineChatKey(entry.chaId, restoredChatId), chatId: restoredChatId, chat: plan.chat, created: true, baseEtag: null })
                            await indexedDbOfflineChats.drop(entry.key)
                        }
                        character.chats.push(safeStructuredClone(plan.chat))
                        trackCharacterForSaveImpl(entry.chaId)
                        trackChatForSave(entry.chaId, restoredChatId)
                    }
                    resumed++
                }
                if (resumed) notifyInfo(language.offlineChatsRestoring(resumed))
                if (offlineOrphans.length) notifyInfo(language.offlineChatsOrphaned(offlineOrphans.length))
            }
            if (navigator.locks?.request) await navigator.locks.request('pocketrisu-offline-edits', restore)
            else await restore()
        }).catch((error) => console.warn('[Offline edits] restore failed; local copies remain', error))
    }

    let consecutiveRetries = 0
    let consecutiveCaughtUp = 0

    const MAX_CONSECUTIVE_SAVE_RETRIES = 5
    while (true) {
        // A broken chain catches up through a save even with nothing to save,
        // at most every five seconds.
        const catchUpDue = catchUpRequested && Date.now() - lastCatchUpAt >= 5000
        if ((!changed && !catchUpDue) || Date.now() < saveRetryAt) {
            await sleep(200)
            continue
        }
        if (changed) {
            changed = false
            await triggerSave()
        } else {
            catchUpRequested = false
            lastCatchUpAt = Date.now()
            await triggerSave({ catchUp: true })
        }
        await sleep(100)
    }
}

/**
 * Retrieves the database backups.
 * 
 * @returns {Promise<number[]>} - A promise that resolves to an array of backup timestamps.
 */
export async function getDbBackups(currentDbSize?: number) {
    const keys = await forageStorage.keys()

    const backups = keys
        .filter(key => key.startsWith('database/dbbackup-'))
        .map(key => parseInt(key.slice(18, -4)))
        .sort((a, b) => b - a);

    const BACKUP_BUDGET = 500 * 1024 * 1024 // 500MB
    const maxBackups = currentDbSize
        ? Math.min(20, Math.max(3, Math.floor(BACKUP_BUDGET / currentDbSize)))
        : 20

    while (backups.length > maxBackups) {
        const last = backups.pop()
        await forageStorage.removeItem(`database/dbbackup-${last}.bin`)
    }
    return backups
}

let usingSw = false

export function setUsingSw(value: boolean) {
    usingSw = value
}


const knownHostes = ["localhost", "127.0.0.1", "0.0.0.0"];

/**
 * Interface representing the arguments for the global fetch function.
 * 
 * @interface GlobalFetchArgs
 * @property {boolean} [plainFetchForce] - Whether to force plain fetch.
 * @property {any} [body] - The body of the request.
 * @property {{ [key: string]: string }} [headers] - The headers of the request.
 * @property {boolean} [rawResponse] - Whether to return the raw response.
 * @property {'POST' | 'GET'} [method] - The HTTP method to use.
 * @property {AbortSignal} [abortSignal] - The abort signal to cancel the request.
 * @property {boolean} [useRisuToken] - Whether to use the Risu token.
 * @property {string} [chatId] - The chat ID associated with the request.
 */
interface GlobalFetchArgs {
    plainFetchForce?: boolean;
    plainFetchDeforce?: boolean;
    body?: any;
    headers?: { [key: string]: string };
    rawResponse?: boolean;
    method?: 'POST' | 'GET';
    abortSignal?: AbortSignal;
    useRisuToken?: boolean;
    chatId?: string;
    interceptor?: string;
    requestTimeoutMs?: number;
    networkRoute?: 'auto' | 'local_network';
    /** Request-log classification. Defaults to the neutral 'other'/'other';
     *  LLM call sites pass 'llm' plus the issuing part of the app so the log's
     *  default filter and the usage statistics can tell them apart. */
    logCategory?: RequestLogCategory;
    logSource?: RequestLogSource;
    logModel?: string;
    logPlugin?: string;
}

/**
 * Interface representing the result of the global fetch function.
 * 
 * @interface GlobalFetchResult
 * @property {boolean} ok - Whether the request was successful.
 * @property {any} data - The data returned from the request.
 * @property {{ [key: string]: string }} headers - The headers returned from the request.
 */
interface GlobalFetchResult {
    ok: boolean;
    data: any;
    headers: { [key: string]: string };
    status: number;
}

/**
 * Performs a global fetch request.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} [arg={}] - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
export async function globalFetch(url: string, arg: GlobalFetchArgs = {}): Promise<GlobalFetchResult> {
    try {
        const db = getDatabase();

        if (arg.abortSignal?.aborted) { return { ok: false, data: 'aborted', headers: {}, status: 400 }; }

        const urlHost = new URL(url).hostname
        const useLocalNetworkRoute = arg.networkRoute === 'local_network' && isLocalNetworkUrl(url)
        const forcePlainFetch = ((knownHostes.includes(urlHost)) || db.usePlainFetch || arg.plainFetchForce) && !arg.plainFetchDeforce && !useLocalNetworkRoute

        if(arg.interceptor){
            for (const interceptor of bodyIntercepterStore) {
                try {
                    arg.body = await interceptor.callback(arg.body, arg.interceptor) || arg.body
                }
                catch (e) {
                    console.error(e)
                }
            }
        }

        const timeoutSignal = buildTimeoutSignal(arg.abortSignal, arg.requestTimeoutMs)
        const requestArg = timeoutSignal.signal === arg.abortSignal
            ? arg
            : { ...arg, abortSignal: timeoutSignal.signal }

        try {
            if (useLocalNetworkRoute) {
                return await fetchWithProxy(url, requestArg);
            }

            if (forcePlainFetch) {
                return await fetchWithPlainFetch(url, requestArg);
            }
            //userScriptFetch is provided by userscript
            if (window.userScriptFetch && !arg.plainFetchDeforce) {
                return await fetchWithUSFetch(url, requestArg);
            }
            return await fetchWithProxy(url, requestArg);
        } finally {
            timeoutSignal.cleanup()
        }

    } catch (error) {
        console.error(error);
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Records a completed globalFetch request in the server request log.
 *
 * @param {any} response - The response data.
 * @param {boolean} success - Indicates if the fetch was successful.
 * @param {string} url - The URL of the fetch request.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @param {number} started - Epoch ms when the request was issued, for duration.
 */
function addFetchLogInGlobalFetch(response: any, success: boolean, url: string, arg: GlobalFetchArgs, status: number | undefined, started: number) {
    // Opt-in, same rule as fetchNative: untagged call sites (TTS polling,
    // asset downloads, plugin traffic) are not worth a persisted row.
    if (!arg.logCategory) return
    const stringify = (value: unknown) => {
        try {
            if (typeof value === 'string') return value
            // Raw responses (images, audio) are byte arrays: JSON.stringify
            // writes one key per byte, turning 1MB into tens of MB of text.
            if (value instanceof ArrayBuffer) return `[ArrayBuffer: ${value.byteLength} bytes]`
            if (ArrayBuffer.isView(value)) return `[${value.constructor.name}: ${value.byteLength} bytes]`
            return JSON.stringify(value, null, 2)
        } catch {
            return `${value}`
        }
    }
    recordRequestLog({
        timestamp: started,
        category: arg.logCategory ?? 'other',
        source: arg.logSource ?? 'other',
        chatId: arg.chatId,
        model: arg.logModel,
        provider: arg.logPlugin,
        url,
        method: arg.method ?? 'POST',
        status,
        success,
        streaming: false,
        durationMs: Date.now() - started,
        ...(arg.logCategory === 'llm' ? extractLegacyUsage(response) : undefined),
        requestHeaders: stringify(arg.headers ?? {}),
        requestBody: stringify(arg.body),
        responseBody: stringify(response),
    })
}

/**
 * Performs a fetch request using plain fetch.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithPlainFetch(url: string, arg: GlobalFetchArgs): Promise<GlobalFetchResult> {
    try {
        const started = Date.now();
        const headers = { 'Content-Type': 'application/json', ...arg.headers };
        const response = await fetch(new URL(url), { body: JSON.stringify(arg.body), headers, method: arg.method ?? "POST", signal: arg.abortSignal });
        const data = arg.rawResponse ? new Uint8Array(await response.arrayBuffer()) : await response.json();
        const ok = response.ok && response.status >= 200 && response.status < 300;
        addFetchLogInGlobalFetch(data, ok, url, arg, response.status, started);
        return { ok, data, headers: Object.fromEntries(response.headers), status: response.status };
    } catch (error) {
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Performs a fetch request using userscript provided fetch.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithUSFetch(url: string, arg: GlobalFetchArgs): Promise<GlobalFetchResult> {
    try {
        const started = Date.now();
        const headers = { 'Content-Type': 'application/json', ...arg.headers };
        const response = await userScriptFetch(url, { body: JSON.stringify(arg.body), headers, method: arg.method ?? "POST", signal: arg.abortSignal });
        const data = arg.rawResponse ? new Uint8Array(await response.arrayBuffer()) : await response.json();
        const ok = response.ok && response.status >= 200 && response.status < 300;
        addFetchLogInGlobalFetch(data, ok, url, arg, response.status, started);
        return { ok, data, headers: Object.fromEntries(response.headers), status: response.status };
    } catch (error) {
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Performs a fetch request using a proxy.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithProxy(url: string, arg: GlobalFetchArgs): Promise<GlobalFetchResult> {
    try {
        const started = Date.now();
        const furl = `/proxy2`;
        arg.headers["Content-Type"] ??= arg.body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json";
        const headers = {
            "risu-header": encodeURIComponent(JSON.stringify(arg.headers)),
            "risu-url": encodeURIComponent(url),
            "Content-Type": arg.body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json",
            ...(arg.useRisuToken && { "x-risu-tk": "use" }),
            ...(DBState?.db?.requestLocation && { "risu-location": DBState.db.requestLocation }),
        };

        // Add risu-auth header for Node.js server
        headers["risu-auth"] = await forageStorage.createAuth();

        const body = arg.body instanceof URLSearchParams ? arg.body.toString() : JSON.stringify(arg.body);

        // no-store: all targets share the /proxy2 URL (see fetchViaProxy2).
        const response = await fetch(furl, { body, headers, method: arg.method ?? "POST", signal: arg.abortSignal, cache: 'no-store' });
        const isSuccess = response.ok && response.status >= 200 && response.status < 300;

        if (arg.rawResponse) {
            const data = new Uint8Array(await response.arrayBuffer());
            addFetchLogInGlobalFetch("Uint8Array Response", isSuccess, url, arg, response.status, started);
            return { ok: isSuccess, data, headers: Object.fromEntries(response.headers), status: response.status };
        }

        const text = await response.text();
        try {
            const data = JSON.parse(text);
            addFetchLogInGlobalFetch(data, isSuccess, url, arg, response.status, started);
            return { ok: isSuccess, data, headers: Object.fromEntries(response.headers), status: response.status };
        } catch (error) {
            const errorMsg = text.startsWith('<!DOCTYPE') ? "Responded HTML. Is your URL, API key, and password correct?" : text;
            addFetchLogInGlobalFetch(text, false, url, arg, response.status, started);
            return { ok: false, data: errorMsg, headers: Object.fromEntries(response.headers), status: response.status };
        }
    } catch (error) {
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Regular expression to match backslashes.
 * 
 * @constant {RegExp}
 */
const re = /\\/g;

/**
 * Gets the basename of a given path.
 * 
 * @param {string} data - The path to get the basename from.
 * @returns {string} - The basename of the path.
 */
export function getBasename(data: string) {
    const splited = data.replace(re, '/').split('/');
    const lasts = splited[splited.length - 1];
    return lasts;
}

/**
 * Extracts "assets/..." path references from an arbitrary value. Non-string
 * values are serialized first so references nested inside plugin-stored JSON
 * (objects, arrays) are found too.
 *
 * @param {unknown} value - The value to scan.
 * @returns {string[]} - The asset paths found in the value.
 */
export function extractAssetRefs(value: unknown): string[] {
    let text: string;
    if (typeof value === 'string') {
        text = value;
    } else {
        try {
            text = JSON.stringify(value) ?? '';
        } catch {
            return [];
        }
    }
    return Array.from(text.matchAll(/assets[/\\][\w-]+\.\w+/g), (m) => m[0]);
}

/**
 * Retrieves uncleanable resources from the database.
 *
 * @param {Database} db - The database to retrieve uncleanable resources from.
 * @param {'basename'|'pure'} [uptype='basename'] - The type of uncleanable resources to retrieve.
 * @returns {string[]} - An array of uncleanable resources.
 */
export function getUncleanables(db: Database, uptype: 'basename' | 'pure' = 'basename') {
    const uncleanable = new Set<string>();

    /**
     * Adds a resource to the uncleanable list if it is not already included.
     * 
     * @param {string} data - The resource to add.
     */
    function addUncleanable(data: string) {
        if (!data) {
            return;
        }
        if (data === '') {
            return;
        }
        const bn = uptype === 'basename' ? getBasename(data) : data;
        uncleanable.add(bn);
    }

    addUncleanable(db.customBackground);
    addUncleanable(db.userIcon);
    // Uploaded notification sounds. Preset-id values (e.g. "bell") are not
    // asset paths, so they add a harmless basename that matches no stored asset.
    addUncleanable(db.messageSound);
    addUncleanable(db.translateSound);
    if (db.customSounds) {
        for (const s of db.customSounds) {
            addUncleanable(s.path);
        }
    }
    // Image-gen reference images hang off settings, not off a character. Missing
    // them here meant cleanChunks deleted an asset the app still points at.
    addUncleanable(db.NAIImgConfig?.character_image);
    addUncleanable(db.NAIImgConfig?.image);
    addUncleanable(db.wavespeedImage?.reference_image);

    for (const cha of db.characters) {
        if (cha.image) {
            addUncleanable(cha.image);
        }
        if (cha.emotionImages) {
            for (const em of cha.emotionImages) {
                addUncleanable(em[1]);
            }
        }
        if (cha.additionalAssets) {
            for (const em of cha.additionalAssets) {
                addUncleanable(em[1]);
            }
        }
        if (cha.vits) {
            const keys = Object.keys(cha.vits.files);
            for (const key of keys) {
                const vit = cha.vits.files[key];
                addUncleanable(vit);
            }
        }
        if (cha.ccAssets) {
            for (const asset of cha.ccAssets) {
                addUncleanable(asset.uri);
            }
        }
        // GPT-SoVITS reference audio is uploaded via saveAsset and read back on
        // every TTS run — assetId holds the full "assets/..." path.
        addUncleanable(cha.gptSoVitsConfig?.ref_audio_data?.assetId);
    }

    if (db.modules) {
        for (const module of db.modules) {
            const assets = module.assets
            if (assets) {
                for (const asset of assets) {
                    addUncleanable(asset[1])
                }
            }
            if(module.icon){
                addUncleanable(module.icon)
            }
        }
    }

    if (db.personas) {
        db.personas.map((v) => {
            addUncleanable(v.icon);
            // Legacy field: personas imported from character cards in older
            // versions kept an `image` alongside `icon`. Nothing reads it today,
            // but it is a live asset reference — omitting it here deleted the
            // asset for good.
            addUncleanable((v as unknown as { image?: string }).image);

            if(v.embeddedModule){
                const assets = v.embeddedModule.assets
                if (assets) {
                    for (const asset of assets) {
                        addUncleanable(asset[1])
                    }
                }
                if(v.embeddedModule.icon){
                    addUncleanable(v.embeddedModule.icon)
                }
            }
        });
    }

    if (db.characterOrder) {
        db.characterOrder.forEach((item) => {
            if (typeof item === 'object' && 'imgFile' in item) {
                addUncleanable(item.imgFile);
            }
        })
    }

    // Plugins can persist asset paths (from risuai.saveAsset) anywhere inside
    // their storage — as plain strings or nested in JSON values — so scan the
    // serialized text for "assets/..." references instead of assuming a structure.
    if (db.pluginCustomStorage) {
        for (const value of Object.values(db.pluginCustomStorage)) {
            for (const ref of extractAssetRefs(value)) {
                addUncleanable(ref);
            }
        }
    }
    return Array.from(uncleanable);
}


/**
 * Replaces database resources with the provided replacer object.
 * 
 * @param {Database} db - The database object containing resources to be replaced.
 * @param {{[key: string]: string}} replacer - An object mapping original resource keys to their replacements.
 * @returns {Database} - The updated database object with replaced resources.
 */
export function replaceDbResources(db: Database, replacer: { [key: string]: string }): Database {
    /**
     * Replaces a given data string with its corresponding value from the replacer object.
     * 
     * @param {string} data - The data string to be replaced.
     * @returns {string} - The replaced data string or the original data if no replacement is found.
     */
    function replaceData(data: string): string {
        if (!data) {
            return data;
        }
        return replacer[data] ?? data;
    }

    db.customBackground = replaceData(db.customBackground);
    db.userIcon = replaceData(db.userIcon);
    db.messageSound = replaceData(db.messageSound);
    db.translateSound = replaceData(db.translateSound);
    if (db.customSounds) {
        for (const s of db.customSounds) {
            s.path = replaceData(s.path);
        }
    }

    for (const cha of db.characters) {
        if (cha.image) {
            cha.image = replaceData(cha.image);
        }
        if (cha.emotionImages) {
            for (let i = 0; i < cha.emotionImages.length; i++) {
                cha.emotionImages[i][1] = replaceData(cha.emotionImages[i][1]);
            }
        }
        if (cha.additionalAssets) {
            for (let i = 0; i < cha.additionalAssets.length; i++) {
                cha.additionalAssets[i][1] = replaceData(cha.additionalAssets[i][1]);
            }
        }
    }
    return db;
}

/**
 * Checks and updates the character order in the database.
 * Ensures that all characters are properly ordered and removes any invalid entries,
 * and keeps loose deactivated characters in the idle-age folders at the bottom
 * (src/ts/characterOrderCheck.ts). Writes to the database only when something
 * changed, so an idle run never schedules a save. `now` is for tests.
 */
export function checkCharOrder(options: CharacterOrderCheckOptions = {}) {
    applyCharacterOrderCheck(getDatabase(), { favoritesFolderName: language.favoritesFolderName, ...options })
}

/**
 * Retrieves the most recent request logs. Kept for the plugin API (v3
 * getFetchLogs), which has always been Promise-returning, so moving the
 * storage server-side is invisible to plugins.
 */
export async function getFetchLogs(limit = 20) {
    return await fetchRequestLogs({ limit, bodies: true })
}

/**
 * Opens a URL in the appropriate environment.
 * 
 * @param {string} url - The URL to open.
 */
export function openURL(url: string) {
    window.open(url, "_blank")
}

/**
 * Converts FormData to a URL-encoded string.
 * 
 * @param {FormData} formData - The FormData to convert.
 * @returns {string} The URL-encoded string.
 */
function formDataToString(formData: FormData): string {
    const params: string[] = [];

    for (const [name, value] of formData.entries()) {
        params.push(`${encodeURIComponent(name)}=${encodeURIComponent(value.toString())}`);
    }

    return params.join('&');
}

/**
 * Class representing a local writer.
 */
export class LocalWriter {
    writer: WritableStreamDefaultWriter

    /**
     * Initializes the writer.
     * 
     * @param {string} [name='Binary'] - The name of the file.
     * @param {string[]} [ext=['bin']] - The file extensions.
     * @returns {Promise<boolean>} - A promise that resolves to a boolean indicating success.
     */
    async init(name = 'Binary', ext = ['bin']): Promise<boolean> {
        const writableStream = streamSaver.createWriteStream(name + '.' + ext[0])
        this.writer = writableStream.getWriter()
        return true
    }

    /**
     * Writes backup data to the file.
     * 
     * @param {string} name - The name of the backup.
     * @param {Uint8Array} data - The data to write.
     */
    async writeBackup(name: string, data: Uint8Array): Promise<void> {
        const encodedName = new TextEncoder().encode(getBasename(name))
        const nameLength = new Uint32Array([encodedName.byteLength])
        await this.writer.write(new Uint8Array(nameLength.buffer))
        await this.writer.write(encodedName)
        const dataLength = new Uint32Array([data.byteLength])
        await this.writer.write(new Uint8Array(dataLength.buffer))
        await this.writer.write(data)
    }

    /**
     * Writes data to the file.
     * 
     * @param {Uint8Array} data - The data to write.
     */
    async write(data: Uint8Array): Promise<void> {
        await this.writer.write(data)
    }

    /**
     * Closes the writer.
     */
    async close(): Promise<void> {
        await this.writer.close()
    }
}

/**
 * Class representing a virtual writer.
 */
export class VirtualWriter {
    buf = new AppendableBuffer()

    /**
     * Writes data to the buffer.
     * 
     * @param {Uint8Array} data - The data to write.
     */
    write(data: Uint8Array): void {
        this.buf.append(data)
    }

    /**
     * Closes the writer. (No operation for VirtualWriter)
     */
    close(): void {
        // do nothing
    }
}

/**
 * Index for fetch operations.
 * @type {number}
 */
let fetchIndex = 0

/**
 * Stores native fetch data.
 * @type {{ [key: string]: StreamedFetchChunk[] }}
 */
let nativeFetchData: { [key: string]: StreamedFetchChunk[] } = {}

/**
 * Interface representing a streamed fetch chunk data.
 * @interface
 */
interface StreamedFetchChunkData {
    type: 'chunk',
    body: string,
    id: string
}

/**
 * Interface representing a streamed fetch header data.
 * @interface
 */
interface StreamedFetchHeaderData {
    type: 'headers',
    body: { [key: string]: string },
    id: string,
    status: number
}

/**
 * Interface representing a streamed fetch end data.
 * @interface
 */
interface StreamedFetchEndData {
    type: 'end',
    id: string
}

/**
 * Type representing a streamed fetch chunk.
 * @typedef {StreamedFetchChunkData | StreamedFetchHeaderData | StreamedFetchEndData} StreamedFetchChunk
 */
type StreamedFetchChunk = StreamedFetchChunkData | StreamedFetchHeaderData | StreamedFetchEndData

/**
 * Interface representing a streamed fetch plugin.
 * @interface
 */
interface StreamedFetchPlugin {
    /**
     * Performs a streamed fetch operation.
     * @param {Object} options - The options for the fetch operation.
     * @param {string} options.id - The ID of the fetch operation.
     * @param {string} options.url - The URL to fetch.
     * @param {string} options.body - The body of the fetch request.
     * @param {{ [key: string]: string }} options.headers - The headers of the fetch request.
     * @returns {Promise<{ error: string, success: boolean }>} - The result of the fetch operation.
     */
    streamedFetch(options: { id: string, url: string, body: string, headers: { [key: string]: string } }): Promise<{ "error": string, "success": boolean }>;

    /**
     * Adds a listener for the specified event.
     * @param {string} eventName - The name of the event.
     * @param {(data: StreamedFetchChunk) => void} listenerFunc - The function to call when the event is triggered.
     */
    addListener(eventName: 'streamed_fetch', listenerFunc: (data: StreamedFetchChunk) => void): void;
}

/**
 * Indicates whether streamed fetch listening is active.
 * @type {boolean}
 */
let streamedFetchListening = false

/**
 * The streamed fetch plugin instance.
 * @type {StreamedFetchPlugin | undefined}
 */
let capStreamedFetch: StreamedFetchPlugin | undefined


/**
 * A class to manage a buffer that can be appended to and deappended from.
 */
export class AppendableBuffer {
    deapended: number = 0
    #buffer: Uint8Array
    #byteLength: number = 0

    /**
     * Creates an instance of AppendableBuffer.
     */
    constructor() {
        this.#buffer = new Uint8Array(128)
    }

    get buffer(): Uint8Array {
        return this.#buffer.slice(0, this.#byteLength)
    }

    /**
     * Appends data to the buffer.
     * @param {Uint8Array} data - The data to append.
     */
    append(data: Uint8Array) {
        // New way (faster)
        const requiredLength = this.#byteLength + data.length
        if (this.#buffer.byteLength < requiredLength) {
            let newLength = this.#buffer.byteLength * 2
            while (newLength < requiredLength) {
                newLength *= 2
            }
            const newBuffer = new Uint8Array(newLength)
            newBuffer.set(this.#buffer)
            this.#buffer = newBuffer
        }
        this.#buffer.set(data, this.#byteLength)
        this.#byteLength += data.length
    }

    /**
     * Deappends a specified length from the buffer.
     * @param {number} length - The length to deappend.
     */
    deappend(length: number) {
        this.#buffer = this.#buffer.slice(length)
        this.deapended += length
        this.#byteLength -= length
    }

    /**
     * Slices the buffer from start to end.
     * @param {number} start - The start index.
     * @param {number} end - The end index.
     * @returns {Uint8Array} - The sliced buffer.
     */
    slice(start: number, end: number) {
        return this.buffer.slice(start - this.deapended, end - this.deapended)
    }

    /**
     * Gets the total length of the buffer including deappended length.
     * @returns {number} - The total length.
     */
    length() {
        return this.#byteLength + this.deapended
    }

    /**
     * Clears the buffer.
     */
    clear() {
        this.#buffer = new Uint8Array(128)
        this.#byteLength = 0
        this.deapended = 0
    }
}

/**
 * Fetches data from a given URL using native fetch or through a proxy.
 * @param {string} url - The URL to fetch data from.
 * @param {Object} arg - The arguments for the fetch request.
 * @param {string} arg.body - The body of the request.
 * @param {Object} [arg.headers] - The headers of the request.
 * @param {string} [arg.method="POST"] - The HTTP method of the request.
 * @param {AbortSignal} [arg.signal] - The signal to abort the request.
 * @param {boolean} [arg.useRisuTk] - Whether to use Risu token.
 * @param {string} [arg.chatId] - The chat ID associated with the request.
 * @returns {Promise<Object>} - A promise that resolves to an object containing the response body, headers, and status.
 * @returns {ReadableStream<Uint8Array>} body - The response body as a readable stream.
 * @returns {Headers} headers - The response headers.
 * @returns {number} status - The response status code.
 * @throws {Error} - Throws an error if the request is aborted or if there is an error in the response.
 */
export interface FetchNativeArgs {
    body?: string | Uint8Array | ArrayBuffer,
    headers?: { [key: string]: string },
    method?: "POST" | "GET" | "PUT" | "DELETE",
    signal?: AbortSignal,
    useRisuTk?: boolean,
    chatId?: string
    interceptor?: string
    requestTimeoutMs?: number
    networkRoute?: 'auto' | 'local_network'
    /** Request-log classification; see GlobalFetchArgs for the same fields. */
    logCategory?: RequestLogCategory
    logSource?: RequestLogSource
    logModel?: string
    logPlugin?: string
    /** Logged in place of the sent body (GEMINI-PDF-INPUT logs the text form
     *  of a request sent as a PDF, so request-log chat recovery keeps working). */
    logBody?: string
    /** Reports which transport was actually used. Fires regardless of
     *  logCategory, so a caller that logs at a higher level (the model-preset
     *  path) can record the true route instead of guessing. */
    onLogRoute?: (route: RequestLogRoute) => void
}

export async function fetchNative(url: string, arg: FetchNativeArgs): Promise<Response> {
    // Logging is OPT-IN: only call sites that tag a category are recorded.
    // Logging everything that passes through here was actively harmful —
    // ComfyUI polls /history once a second, /view returns a PNG that would be
    // text-decoded and stored, an MCP SSE connection stays open for the whole
    // session, and makeProxiedFetch routes the model-preset path through here,
    // which produced a second, untagged row for every preset request.
    if (!arg.logCategory) {
        return fetchNativeRaw(url, arg, { onRoute: arg.onLogRoute })
    }
    // Logging wraps the transport rather than living inside it: fetchNativeRaw
    // returns from several branches (userscript / WS proxy job / proxy2 /
    // direct), and the response body is a stream that must be tee'd exactly
    // once. The scope handles both, and assembles the streamed text so the log
    // records the real response instead of a "Streamed Fetch" placeholder.
    const scope = createRequestLogScope({
        category: arg.logCategory ?? 'other',
        source: arg.logSource ?? 'other',
        chatId: arg.chatId,
        model: arg.logModel,
        logPlugin: arg.logPlugin,
        streaming: true,
    })
    const logged = scope.wrap(((_input: RequestInfo | URL, _init?: RequestInit) =>
        fetchNativeRaw(url, arg, {
            onRealBody: (body) => { if (arg.logBody === undefined) scope.setRequestBody(body) },
            onRoute: (route) => { scope.setRoute(route); arg.onLogRoute?.(route) },
        })
    ) as typeof fetch)
    try {
        const pending = logged(url, {
            method: arg.method ?? 'POST',
            headers: arg.headers,
            body: arg.body as BodyInit | undefined,
        })
        // The scope pushed this request's entry synchronously above.
        if (arg.logBody !== undefined) scope.setRequestBody(arg.logBody)
        return await pending
    } finally {
        // Fire-and-forget: close() waits for the tee'd body to finish
        // assembling, which outlives this return for a streamed response.
        void scope.close()
    }
}

async function fetchNativeRaw(url: string, arg: FetchNativeArgs, hooks?: {
    onRealBody?: (body: string) => void,
    onRoute?: (route: RequestLogRoute) => void,
}, geminiNormalPathOnly = false): Promise<Response> {
    const useInterceptor = !!arg.interceptor
    if (arg.body === undefined && (arg.method === 'POST' || arg.method === 'PUT')) {
        throw new Error('Body is required for POST and PUT requests')
    }

    arg.method = arg.method ?? 'POST'

    const headers = arg.headers ?? {}
    let realBody: Uint8Array | undefined

    if (arg.method === 'GET' || arg.method === 'DELETE') {
        realBody = undefined
    }
    else if (typeof arg.body === 'string') {
        let body: string = arg.body
        if(useInterceptor) {
            for (const interceptor of bodyIntercepterStore) {
                try {
                    body = await interceptor.callback(body, arg.interceptor) || body
                }
                catch (e) {
                    console.error(e)
                }
            }
        }
        realBody = new TextEncoder().encode(body)
    }
    else if (arg.body instanceof Uint8Array) {
        realBody = arg.body
    }
    else if (arg.body instanceof ArrayBuffer) {
        realBody = new Uint8Array(arg.body)
    }
    else {
        throw new Error('Invalid body type')
    }

    // The logged body is the one actually sent — after any body interceptor
    // rewrote it — which is why it is reported from here rather than from the
    // wrapper's view of arg.body.
    hooks?.onRealBody?.(realBody ? new TextDecoder().decode(realBody) : '')
    const useLocalNetworkRoute = arg.networkRoute === 'local_network' && isLocalNetworkUrl(url)
    const timeoutSignal = buildTimeoutSignal(arg.signal, arg.requestTimeoutMs)
    const requestSignal = timeoutSignal.signal
    const db = getDatabase()
    // GEMINI-RELAY: Gemini requests go through the chosen relay.
    if (isNodeServer && isGeminiRelayTarget(url) && (db.geminiRelayMode === 'us' || db.geminiRelayMode === 'jp') &&
        (!db.geminiRelayKey || (db.geminiRelayMode === 'jp' ? !db.geminiRelayJpUrl : !db.geminiRelayUsUrl))) {
        await waitForGeminiRelayDefaults()
    }
    // GEMINI-RELAY-ROTATE: a refused Gemini request moves on to the next route at once.
    if (!geminiNormalPathOnly && isNodeServer && db.geminiRelayMode === 'rotate' && isGeminiRelayTarget(url)) {
        await waitForGeminiRelayDefaults()
        const routes = geminiRotationRoutes(url, db)
        if (routes.length > 1) {
            let finalRoute: RequestLogRoute | undefined
            try {
                // The normal route reruns this function on the already-built body
                // (bytes, so interceptors do not run twice) with rotation off.
                return await runGeminiRotation(routes, () => !!requestSignal?.aborted, (route) => {
                    if (route.kind === 'normal') {
                        return fetchNativeRaw(url, { ...arg, body: realBody, signal: requestSignal },
                            { onRoute: (r) => { finalRoute = r } }, true)
                    }
                    finalRoute = 'relay'
                    return fetch(route.url, {
                        body: realBody as any,
                        headers: { ...headers, ...route.headers },
                        method: arg.method,
                        signal: requestSignal,
                    })
                })
            } finally {
                if (finalRoute) hooks?.onRoute?.(finalRoute)
                timeoutSignal.cleanup()
            }
        }
    }
    const relay = resolveGeminiRelay(url, db)
    let throughProxy = !db.usePlainFetch
    if (useLocalNetworkRoute) {
        throughProxy = true
    }

    try {
        // GEMINI-RELAY-LAPTOP: Gemini requests can go out through the laptop server.
        if (routeGeminiThroughLaptop(url, db, isNodeServer)) {
            hooks?.onRoute?.('proxy')
            return await fetchViaProxy2(url, headers, realBody, { ...arg, signal: requestSignal })
        }
        if (relay) {
            const relayHeaders = { ...headers, ...relay.headers }
            try {
                const res = await fetch(relay.url, {
                    body: realBody as any,
                    headers: relayHeaders,
                    method: arg.method,
                    signal: requestSignal,
                })
                hooks?.onRoute?.('relay')
                return res
            } catch (e) {
                if (requestSignal?.aborted) throw e
                hooks?.onRoute?.('relay')
                return await fetchViaProxy2(relay.url, relayHeaders, realBody, {
                    ...arg,
                    signal: requestSignal,
                })
            }
        }
        if (window.userScriptFetch && !throughProxy) {
            hooks?.onRoute?.('direct')
            return await window.userScriptFetch(url, {
                body: realBody as any,
                headers: headers,
                method: arg.method,
                signal: requestSignal
            })
        }

        // Local network streaming: try WebSocket proxy job, fallback to /proxy2
        const useProxyJobWs = useLocalNetworkRoute
            && arg.interceptor === 'openai_streaming'
            && arg.method === 'POST'
        if (useProxyJobWs) {
            try {
                const res = await fetchViaProxyJobWs(url, {
                    method: arg.method,
                    headers,
                    body: realBody,
                    signal: requestSignal,
                    requestTimeoutMs: arg.requestTimeoutMs,
                })
                hooks?.onRoute?.('proxy')
                return res
            } catch (wsErr) {
                console.warn('[ProxyJobWS] fallback to /proxy2 due to error:', wsErr)
            }
        }

        // Local network non-streaming or WS fallback: go through /proxy2 directly
        if (useLocalNetworkRoute) {
            hooks?.onRoute?.('proxy')
            return await fetchViaProxy2(url, headers, realBody, {
                ...arg,
                signal: requestSignal
            })
        }

        // Try direct fetch first (upstream behavior), fall back to proxy on CORS/network error
        try {
            const res = await fetch(url, {
                body: realBody as any,
                headers: headers,
                method: arg.method,
                signal: requestSignal,
            })
            hooks?.onRoute?.('direct')
            return res
        } catch (e) {
            if (requestSignal?.aborted) throw e
            // The route is only known once the direct attempt has failed, which
            // is why it is reported here rather than guessed up front.
            hooks?.onRoute?.('proxy')
            return await fetchViaProxy2(url, headers, realBody, {
                ...arg,
                signal: requestSignal
            })
        }
    } finally {
        timeoutSignal.cleanup()
    }
}

const defaultProxyJobHeartbeatSec = 15

export async function fetchViaProxy2(
    url: string,
    headers: Record<string, string>,
    realBody: Uint8Array | undefined,
    arg: { method?: string, signal?: AbortSignal, useRisuTk?: boolean, requestTimeoutMs?: number }
): Promise<Response> {
    const proxyHeaders: Record<string, string> = {
        "risu-header": encodeURIComponent(JSON.stringify(headers)),
        "risu-url": encodeURIComponent(url),
        "risu-auth": await forageStorage.createAuth(),
        ...(arg.useRisuTk ? { "x-risu-tk": "use" } : {}),
        ...(arg.requestTimeoutMs && { "risu-timeout-ms": Math.max(1, Math.floor(arg.requestTimeoutMs)).toString() }),
        ...(DBState?.db?.requestLocation ? { "risu-location": DBState.db.requestLocation } : {}),
    }

    if (realBody) {
        proxyHeaders["Content-Type"] = headers["Content-Type"] ?? headers["content-type"] ?? "application/json"
    }

    // Every target shares the one /proxy2 URL (the real one is in risu-url), so
    // a cached GET response would be served for a different target.
    const r = await fetch(`/proxy2`, {
        body: realBody as any,
        headers: proxyHeaders,
        method: arg.method,
        signal: arg.signal,
        cache: 'no-store',
    })

    return new Response(r.body, {
        headers: r.headers,
        status: r.status
    })
}

async function fetchViaProxyJobWs(url: string, arg: {
    method: string,
    headers: Record<string, string>,
    body?: Uint8Array,
    signal?: AbortSignal,
    requestTimeoutMs?: number,
}): Promise<Response> {
    const auth = await forageStorage.createAuth()
    const bodyBase64 = arg.body ? Buffer.from(arg.body).toString('base64') : ''

    const jobRes = await fetch('/proxy-stream-jobs', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'risu-auth': auth,
        },
        body: JSON.stringify({
            url,
            method: arg.method,
            headers: arg.headers,
            bodyBase64,
            timeoutMs: arg.requestTimeoutMs,
            heartbeatSec: defaultProxyJobHeartbeatSec,
        }),
        signal: arg.signal,
    })

    if (!jobRes.ok) {
        throw new Error(`Failed to create proxy stream job: ${jobRes.status} ${await jobRes.text()}`)
    }

    const { jobId } = await jobRes.json() as { jobId: string }
    const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = `${wsProtocol}//${location.host}/proxy-stream-jobs/${encodeURIComponent(jobId)}/ws?risu-auth=${encodeURIComponent(auth)}`

    return new Promise<Response>((resolve, reject) => {
        const ws = new WebSocket(wsUrl)
        let resolved = false
        let responseStatus = 200
        let responseHeaders: Record<string, string> = {}
        let streamController: ReadableStreamDefaultController<Uint8Array> | null = null

        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                streamController = controller
            },
            cancel() {
                ws.close()
                fetch(`/proxy-stream-jobs/${encodeURIComponent(jobId)}`, {
                    method: 'DELETE',
                    headers: { 'risu-auth': auth },
                }).catch(() => {})
            }
        })

        const abortHandler = () => {
            ws.close()
            fetch(`/proxy-stream-jobs/${encodeURIComponent(jobId)}`, {
                method: 'DELETE',
                headers: { 'risu-auth': auth },
            }).catch(() => {})
            if (!resolved) {
                resolved = true
                reject(new DOMException('Aborted', 'AbortError'))
            }
        }

        if (arg.signal) {
            if (arg.signal.aborted) {
                abortHandler()
                return
            }
            arg.signal.addEventListener('abort', abortHandler, { once: true })
        }

        ws.onmessage = (ev) => {
            const event = parseProxyJobWsEvent(typeof ev.data === 'string' ? ev.data : '')
            if (!event) return

            switch (event.type) {
                case 'job_accepted':
                case 'ping':
                    break
                case 'upstream_headers':
                    responseStatus = event.status
                    responseHeaders = event.headers
                    if (!resolved) {
                        resolved = true
                        resolve(new Response(stream, {
                            status: responseStatus,
                            headers: responseHeaders,
                        }))
                    }
                    break
                case 'chunk': {
                    const bytes = decodeProxyJobWsChunk(event.dataBase64)
                    streamController?.enqueue(bytes)
                    break
                }
                case 'error': {
                    const msg = formatProxyStreamErrorMessage(event.status, event.message)
                    if (!resolved) {
                        resolved = true
                        resolve(new Response(msg, {
                            status: event.status ?? 502,
                            headers: { 'content-type': 'text/plain' },
                        }))
                    }
                    streamController?.close()
                    break
                }
                case 'done':
                    streamController?.close()
                    break
            }
        }

        ws.onerror = () => {
            if (!resolved) {
                resolved = true
                reject(new Error('WebSocket connection failed'))
            }
        }

        ws.onclose = () => {
            arg.signal?.removeEventListener('abort', abortHandler)
            try { streamController?.close() } catch { /* already closed */ }
            if (!resolved) {
                resolved = true
                reject(new Error('WebSocket closed before response'))
            }
        }
    })
}

/**
 * Converts a ReadableStream of Uint8Array to a text string.
 * 
 * @param {ReadableStream<Uint8Array>} stream - The readable stream to convert.
 * @returns {Promise<string>} A promise that resolves to the text content of the stream.
 */
export function textifyReadableStream(stream: ReadableStream<Uint8Array>) {
    return new Response(stream).text()
}

/**
 * Toggles the fullscreen mode of the document.
 * If the document is currently in fullscreen mode, it exits fullscreen.
 * If the document is not in fullscreen mode, it requests fullscreen with navigation UI hidden.
 */
export function toggleFullscreen() {
    const fullscreenElement = document.fullscreenElement
    fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({
        navigationUI: "hide"
    })
}

/**
 * Removes non-Latin characters from a string, replaces multiple spaces with a single space, and trims the string.
 * 
 * @param {string} data - The input string to be processed.
 * @returns {string} The processed string with non-Latin characters removed, multiple spaces replaced by a single space, and trimmed.
 */
export function trimNonLatin(data: string) {
    return data.replace(/[^\x00-\x7F]/g, "")
        .replace(/ +/g, ' ')
        .trim()
}

/**
 * A class that provides a blank writer implementation.
 * 
 * This class is used to provide a no-op implementation of a writer, making it compatible with other writer interfaces.
 */
export class BlankWriter {
    constructor() {
    }

    /**
     * Initializes the writer.
     * 
     * This method does nothing and is provided for compatibility with other writer interfaces.
     */
    async init() {
        //do nothing, just to make compatible with other writer
    }

    /**
     * Writes data to the writer.
     * 
     * This method does nothing and is provided for compatibility with other writer interfaces.
     * 
     * @param {string} key - The key associated with the data.
     * @param {Uint8Array|string} data - The data to be written.
     */
    async write(key: string, data: Uint8Array | string) {
        //do nothing, just to make compatible with other writer
    }

    /**
     * Ends the writing process.
     * 
     * This method does nothing and is provided for compatibility with other writer interfaces.
     */
    async end() {
        //do nothing, just to make compatible with other writer
    }
}

export async function loadInternalBackup() {

    const keys = await forageStorage.keys()
    const internalBackups = keys
        .filter((key) => key.startsWith('database/dbbackup-'))
        .sort((a, b) => {
            const aTs = parseInt(a.replace('database/dbbackup-', '').replace('.bin', ''))
            const bTs = parseInt(b.replace('database/dbbackup-', '').replace('.bin', ''))
            return bTs - aTs
        })

    const selectOptions = [
        'Cancel',
        ...(internalBackups.map((a) => {
            return (new Date(parseInt(a.replace('database/dbbackup-', '').replace('dbbackup-', '')) * 100)).toLocaleString()
        }))
    ]

    const alertResult = parseInt(
        await alertSelect(selectOptions)
    ) - 1

    if (alertResult === -1) {
        return
    }

    const selectedBackup = internalBackups[alertResult]

    const data = await forageStorage.getItem(selectedBackup)

    const backupDecoded = await decodeRisuSave(Buffer.from(data) as unknown as Uint8Array)
    setDatabase(backupDecoded)

    notifySuccess('Loaded backup')



}

/**
 * A debugging class for performance measurement.
*/

export class PerformanceDebugger {
    kv: { [key: string]: number[] } = {}
    startTime: number
    endTime: number

    /**
     * Starts the timing measurement.
    */
    start() {
        this.startTime = performance.now()
    }

    /**
     * Ends the timing measurement and records the time difference.
     * 
     * @param {string} key - The key to associate with the recorded time.
    */
    endAndRecord(key: string) {
        this.endTime = performance.now()
        if (!this.kv[key]) {
            this.kv[key] = []
        }
        this.kv[key].push(this.endTime - this.startTime)
    }

    /**
     * Ends the timing measurement, records the time difference, and starts a new timing measurement.
     * 
     * @param {string} key - The key to associate with the recorded time.
    */
    endAndRecordAndStart(key: string) {
        this.endAndRecord(key)
        this.start()
    }

    /**
     * Logs the average time for each key to the console.
    */
    log() {
        let table: { [key: string]: number } = {}

        for (const key in this.kv) {
            table[key] = this.kv[key].reduce((a, b) => a + b, 0) / this.kv[key].length
        }


        console.table(table)
    }

    combine(other: PerformanceDebugger) {
        for (const key in other.kv) {
            if (!this.kv[key]) {
                this.kv[key] = []
            }
            this.kv[key].push(...other.kv[key])
        }
    }
}

export function getLanguageCodes() {
    let languageCodes: {
        code: string
        name: string
    }[] = []

    for (let i = 0x41; i <= 0x5A; i++) {
        for (let j = 0x41; j <= 0x5A; j++) {
            languageCodes.push({
                code: String.fromCharCode(i) + String.fromCharCode(j),
                name: ''
            })
        }
    }

    languageCodes = languageCodes.map(v => {
        return {
            code: v.code.toLocaleLowerCase(),
            name: new Intl.DisplayNames([
                DBState.db.language === 'cn' ? 'zh' : DBState.db.language
            ], {
                type: 'language',
                fallback: 'none'
            }).of(v.code)
        }
    }).filter((a) => {
        return a.name
    }).sort((a, b) => a.name.localeCompare(b.name))

    return languageCodes
}

export function getVersionString(): string {
    return nodeOnlyVer
}

export function toGetter<T extends object>(
    getterFn: () => T,
    args?: {
        //blocks this.children from being accessed
        restrictChildren:string[]
    }
): T {

    const dummyTarget = () => { };

    return new Proxy(dummyTarget, {
        get(target, prop, receiver) {

            const realInstance = getterFn();
            
            if (args?.restrictChildren && args.restrictChildren.includes(prop as string)) {
                throw new Error(`Access to property '${String(prop)}' is restricted`);
            }

            if (realInstance === null || realInstance === undefined) {
                return (realInstance as any)[prop];
            }

            const value = Reflect.get(realInstance as object, prop);

            if (typeof value === 'function') {
                return value.bind(realInstance);
            }

            return value;
        },

        set(target, prop, value, receiver) {

            if(args?.restrictChildren && args.restrictChildren.includes(prop as string)) {
                throw new Error(`Access to property '${String(prop)}' is restricted`);
            }
            const realInstance = getterFn();
            return Reflect.set(realInstance as object, prop, value, receiver);
        },

        has(target, prop) {
            const realInstance = getterFn();
            return Reflect.has(realInstance as object, prop);
        },

        ownKeys(target) {
            const realInstance = getterFn();
            return Reflect.ownKeys(realInstance as object);
        },

        construct(target, argArray, newTarget) {
            const realInstance = getterFn() as any;
            return new realInstance(...argArray);
        },

        deleteProperty(target, prop) {
            const realInstance = getterFn();
            return Reflect.deleteProperty(realInstance as object, prop);
        },

        getPrototypeOf() {
            const realInstance = getterFn();
            return Reflect.getPrototypeOf(realInstance as object);
        }
    }) as unknown as T;
}

const countriesWithAiLaw = new Set<string>([

    // EU
    // AI Act
    // https://artificialintelligenceact.eu/
    
    "AT",
    "BE",
    "BG",
    "HR",
    "CY",
    "CZ",
    "DK",
    "EE",
    "FI",
    "FR",
    "DE",
    "EL",
    "GR",
    "HU",
    "IE",
    "IT",
    "LV",
    "LT",
    "LU",
    "MT",
    "NL",
    "PL",
    "PT",
    "RO",
    "SK",
    "SI",
    "ES",
    "SE",

    //China 
    //Measures for Labeling of AI-Generated Synthetic Content
    // 关于印发《人工智能生成合成内容标识办法》的通知 
    // https://www.cac.gov.cn/2025-03/14/c_1743654684782215.htm
    "CN",

    //Although CN Law doesn't apply, just in case
    "HK",
    "MO",

    //TW isn't under mainland china jurisdiction
    //de facto, de jure in TW law, unlike HK and MO,
    //So we don't include it for now
    //"TW", 

    // Republic of Korea
    // AI Basic Act
    // 인공지능 발전과 신뢰 기반 조성 등에 관한 기본법
    // https://www.law.go.kr/%EB%B2%95%EB%A0%B9/%EC%9D%B8%EA%B3%B5%EC%A7%80%EB%8A%A5%20%EB%B0%9C%EC%A0%84%EA%B3%BC%20%EC%8B%A0%EB%A2%B0%20%EA%B8%B0%EB%B0%98%20%EC%A1%B0%EC%84%B1%20%EB%93%B1%EC%97%90%20%EA%B4%80%ED%95%9C%20%EA%B8%B0%EB%B3%B8%EB%B2%95/(20676,20250121)
    "KR",

    // Vietnam
    // Digital Tech Law
    // Luật Công nghệ số
    "VN",

])

export function aiLawApplies(): boolean {

    //TODO: implement actual logic
    //lets now assume it always applies
    //so we don't have legal issues later

    return true
}

export function aiWatermarkingLawApplies(): boolean {

    //TODO: implement actual logic
    //lets now assume it is false for now,
    //becuase very few countries have it for now
    return false
}

export const chatFoldedState = $state<{
    data: null| {
        targetCharacterId: string,
        targetChatId: string,
        targetMessageId: string,
    }
}>({
    data: null
})

//Since its exported, we cannot use $derived here
export let chatFoldedStateMessageIndex = $state({
    index: -1
})

$effect.root(() => {
    // chatFold.svelte.ts: these threw when the selection moved to another bot.
    followChatFold(chatFoldedState, chatFoldedStateMessageIndex, () => DBState?.db?.characters?.[selIdState?.selId])
})

export function foldChatToMessage(targetMessageIdOrIndex: string | number) {
    let targetMessageId = ''
    if (typeof targetMessageIdOrIndex === 'number') {
        const char = getCurrentCharacter()
        const chat = char.chats[char.chatPage]
        const message = chat.message[targetMessageIdOrIndex]
        targetMessageId = message.chatId
    }
    else{
        targetMessageId = targetMessageIdOrIndex
    }
    const char = getCurrentCharacter()
    const chat = char.chats[char.chatPage]
    chatFoldedState.data = {
        targetCharacterId: char.chaId,
        targetChatId: chat.id,
        targetMessageId: targetMessageId,
    }
}

const CHAT_HYDRATION_INDICATOR_DELAY_MS = 180
let chatSwitchHydrationSerial = 0

function hideChatSwitchHydrationIndicator(requestId?: string) {
    chatHydrationOverlayStore.update((current) => {
        if(requestId && current.requestId !== requestId) return current
        return { active: false, text: '', onCancel: null, requestId: null }
    })
}

export function changeChatTo(IdOrIndex: string | number) {
    let index = -1
    if (typeof IdOrIndex === 'number') {
        index = IdOrIndex
    }

    if (typeof IdOrIndex === 'string') {
        const currentCharacter = getCurrentCharacter()
        index = currentCharacter.chats.findIndex((v) => {
            return v.id === IdOrIndex
        })
    }

    if(index === -1){
        return
    }

    const hydrationSerial = ++chatSwitchHydrationSerial
    const hydrationRequestId = `chat:${hydrationSerial}`
    hideChatSwitchHydrationIndicator()
    chatDeselected.set(false)
    const char = DBState.db.characters[selIdState.selId]
    char.chatPage = index
    const newChat = char.chats[index]
    if(newChat){
        if(newChat._placeholder){
            const capturedIndex = index
            let cancelled = false
            const indicatorTimer = setTimeout(() => {
                if(cancelled || hydrationSerial !== chatSwitchHydrationSerial || char.chatPage !== capturedIndex) return
                chatHydrationOverlayStore.set({ active: true, text: language.chatLoading ?? language.loading ?? '', requestId: hydrationRequestId, onCancel: () => {
                    cancelled = true
                    chatSwitchHydrationSerial++
                    chatDeselected.set(true)
                    hideChatSwitchHydrationIndicator(hydrationRequestId)
                }})
            }, CHAT_HYDRATION_INDICATOR_DELAY_MS)
            void ensureChatHydrated(char.chats, capturedIndex, char.chaId).then((hydrated) => {
                if(cancelled || hydrationSerial !== chatSwitchHydrationSerial) return
                if(hydrated && char.chatPage === capturedIndex) loadTogglesFromChat(hydrated)
            }).catch((e) => {
                console.error('[changeChatTo] hydration failed:', e)
            }).finally(() => {
                clearTimeout(indicatorTimer)
                if(!cancelled && hydrationSerial === chatSwitchHydrationSerial) hideChatSwitchHydrationIndicator(hydrationRequestId)
            })
        } else {
            loadTogglesFromChat(newChat)
        }
    }
    ReloadGUIPointer.set(Math.random())
}

export function createChatCopyName(originalName: string,type:'Copy'|'Branch'): string {
    let name = originalName.replaceAll(/\(((Copy|Branch)( \d+)?)\)$/g, '').trim()
    let copyIndex = 1
    let newName = `${name} (${type})`
    const char = getCurrentCharacter()
    while (char.chats.find((v) => v.name === newName)) {
        copyIndex++
        newName = `${name} (${type} ${copyIndex})`
    }
    return newName
}
