// ── NodeOnly: server-side JWT ────────────────────────────────────────────────
// Upstream uses client-side ECDSA JWT (crypto.subtle) which requires Secure
// Context (HTTPS/localhost). NodeOnly needs HTTP remote access, so JWT
// signing is moved to the server. The client only caches and forwards
// server-issued tokens. If upstream changes its auth flow, sync manually.
// Server counterpart: server/node/server.cjs (createServerJwt, checkAuth,
// /api/login, /api/token/refresh)
import { language } from "src/lang"
import { alertInput, waitAlert, notifyError } from "../alert"
import { decodeRisuSave, encodeRisuSaveLegacy } from "./risuSave"
import { normalizeChat } from "./database.svelte"
import type { PatchServerTimings } from "./saveMetrics"
import type { ChatSaveIntent } from './chatSaveIntent'
import { chatHoldsAllMessages } from './chatConflict'
import { mergeChatMessages, messageBase, type MessageBaseEntry } from './chatMerge'
import { BootAuthError, BootFallback, loadDatabaseViaBoot } from './bootPayload'
import { BootCacheController, browserBootCacheEnv } from './bootPayloadCache'
import { addBuildIdHeader, readStaleBuildRefusal, readStaleBuildRefusalXhr, reportStaleBuild, setXhrBuildIdHeader, StaleBuildError } from './buildFence'
import { bootReason, previousPageChecked } from '../bootReason'
import type { InputWordRankRequest, InputWordRankResult } from '../inputWordRank'

/** How the last database.bin read went (the [Boot] log line, storage settings). */
export interface DbLoadInfo {
    /** 'boot': delta boot (bootPayload.ts); 'read': GET /api/read. */
    mode: 'boot' | 'read'
    /** Why a delta boot fell back to the read, if it did. */
    fallbackReason: string | null
    total: number
    /** Payload bytes the server sent, before HTTP compression. */
    received: number
    segments: number | null
    cachedSegments: number | null
    ms: number
    /** Delta boot only: until the response headers arrived, then until the payload was assembled. */
    replyMs?: number
    assembleMs?: number
    /** Delta boot only: cached segments were hashed again (the cache state was not yet marked checked). */
    cacheRechecked?: boolean
}

export interface ChatSaveOptions {
    /**
     * Keep the server's copy of a chat as a chat of its own. Called before a
     * conflicting save overwrites a server copy holding messages this device
     * lacks; without it such a save is refused as before.
     */
    preserveServerCopy?: (serverChat: any) => Promise<void>
    /**
     * A conflicting save merged by message id (chatMerge.ts): bring the
     * chat on screen to `merged` (it was `sent` when the save began).
     * False when it cannot take it now (a reply is being written into it);
     * the save is then retried later instead of writing the merge.
     */
    applyMerged?: (merged: any[], sent: any[]) => boolean
}

const AUTH_FETCH_TRANSIENT_MAX_RETRIES = 3
const MAX_CHAT_MERGE_BASES = 24
const AUTH_FETCH_TRANSIENT_BASE_DELAY_MS = 500
const AUTH_FETCH_TRANSIENT_JITTER_MIN = 0.5
const AUTH_FETCH_TRANSIENT_JITTER_MAX = 1.5
const AUTH_FETCH_TRANSIENT_STATUS = new Set([502, 503, 504])
const FIRST_BYTE_TIMEOUT_MS = 30_000
const RISU_ACCOUNT_REQUEST_TIMEOUT_MS = 30_000
// Every storage call waits for the shared authentication (test_auth,
// password hashing, login, token refresh, session cookie), so one of those
// requests that never answers (dropped phone link) would hold up the whole
// app, boot included. Each is cut off after this long, headers and body;
// only the password prompt waits for the user without a limit.
const AUTH_REQUEST_TIMEOUT_MS = 30_000
// The autosave requests (chat bodies, patch, full write, and the reads of a
// rebase). The save loop runs one save at a time, so one of them that never
// answers (dropped phone link) would stop every later save (#114). Each is
// cut off when its response headers have not arrived within the base time
// plus an allowance for uploading the body, or when its body stops arriving
// for SAVE_BODY_IDLE_MS. fetch reports no upload progress, so the allowance
// assumes a slow link; the server's own request timeout (Node's 300 s)
// already ends any longer upload. The base also covers the server's storage
// queue, where a database optimize or restore can sit ahead of the save.
// A live download of a large database.bin is not cut off however long it
// takes, as long as data keeps coming.
const SAVE_RESPONSE_BASE_MS = 120_000
const SAVE_UPLOAD_MIN_BYTES_PER_SECOND = 16 * 1024
const SAVE_UPLOAD_ALLOWANCE_MAX_MS = 300_000
const SAVE_BODY_IDLE_MS = 60_000

export function saveResponseDeadlineMs(uploadBytes: number): number {
    const allowance = Math.ceil(uploadBytes / SAVE_UPLOAD_MIN_BYTES_PER_SECOND * 1000)
    return SAVE_RESPONSE_BASE_MS + Math.min(SAVE_UPLOAD_ALLOWANCE_MAX_MS, allowance)
}

/** A request cut off for getting no answer in time (a save deadline or an auth request). */
export function isRequestTimeout(error: unknown): boolean {
    return (error instanceof DOMException || error instanceof Error) && error.name === 'TimeoutError'
}

/**
 * The same response with its body read through an idle watchdog: a read that
 * gets no data for idleMs fails, and abort() ends the request. The watchdog
 * fails the stream itself, since a fetch that ignores the abort never rejects
 * read().
 */
function withBodyIdleTimeout(response: Response, idleMs: number, abort: () => void, label: string): Response {
    const source = response.body
    if (!source) return response
    const reader = source.getReader()
    let timer: ReturnType<typeof setTimeout> | undefined
    const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
            const idle = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    reject(new DOMException(`No response data for ${idleMs}ms: ${label}`, 'TimeoutError'))
                }, idleMs)
            })
            try {
                const chunk = await Promise.race([reader.read(), idle])
                if (chunk.done) controller.close()
                else controller.enqueue(chunk.value)
            } catch (error) {
                abort()
                reader.cancel(error).catch(() => {})
                controller.error(error)
            } finally {
                clearTimeout(timer)
            }
        },
        cancel(reason) {
            clearTimeout(timer)
            abort()
            return reader.cancel(reason)
        },
    // Pulled only while the caller reads: a body nobody reads (a chat save
    // answered 200) is not watched.
    }, { highWaterMark: 0 })
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}

export type StorageFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface AuthFetchRetryOptions {
    maxRetries: number
    baseDelayMs: number
    jitterMin: number
    jitterMax: number
    random: () => number
    delay: (ms: number) => Promise<void>
}

const defaultStorageFetch: StorageFetch = (input, init) => fetch(input, init)

/** fetch, then read the response, both within AUTH_REQUEST_TIMEOUT_MS. */
async function authRequest<T>(input: string, init: RequestInit, read: (response: Response) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // Raced as well as aborted, like risuAccountRequest.
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            controller.abort()
            reject(new DOMException(`No answer within ${AUTH_REQUEST_TIMEOUT_MS}ms: ${input}`, 'TimeoutError'))
        }, AUTH_REQUEST_TIMEOUT_MS)
    })
    timeout.catch(() => {})
    try {
        return await Promise.race([fetch(input, { ...init, signal: controller.signal }).then(read), timeout])
    } finally {
        clearTimeout(timer)
    }
}
const defaultAuthFetchRetryOptions: AuthFetchRetryOptions = {
    maxRetries: AUTH_FETCH_TRANSIENT_MAX_RETRIES,
    baseDelayMs: AUTH_FETCH_TRANSIENT_BASE_DELAY_MS,
    jitterMin: AUTH_FETCH_TRANSIENT_JITTER_MIN,
    jitterMax: AUTH_FETCH_TRANSIENT_JITTER_MAX,
    random: Math.random,
    delay: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
}

// ── User-gesture recency for the write lock ─────────────────────────────────
// The server moves the single-writer lock only on writes that follow a real
// user gesture (x-user-active header). The app also writes automatically —
// boot housekeeping, the flush-on-hide keepalive — and those must never move
// the lock: a phone tab going to background fires a flush, and without this
// distinction it silently stole the lock from the device actually in use.
const USER_GESTURE_WINDOW_MS = 15_000
let lastUserGestureAt = 0
if (typeof window !== 'undefined') {
    const markGesture = () => { lastUserGestureAt = Date.now() }
    window.addEventListener('pointerdown', markGesture, { capture: true, passive: true })
    window.addEventListener('keydown', markGesture, { capture: true, passive: true })
}
function isUserActive(): boolean {
    return Date.now() - lastUserGestureAt < USER_GESTURE_WINDOW_MS
}

const WRITER_SESSION_ID_KEY = 'risu-writer-session-id'
function mintWriterSessionId(): string {
    return crypto?.randomUUID?.() ?? (Date.now().toString(36) + Math.random().toString(36).slice(2))
}

// Custom error class for database conflict detection
/**
 * Thrown from a conflict copy hook (ChatSaveOptions.preserveServerCopy) when
 * this page should take the server's copy instead of saving over it; the
 * save loop puts `serverChat` in place of the local body.
 */
export class ChatYieldError extends Error {
    serverChat: any
    constructor(serverChat: any) {
        super('Took the server copy of the chat instead of saving over it')
        this.name = 'ChatYieldError'
        this.serverChat = serverChat
    }
}

export class ConflictError extends Error {
    currentEtag: string
    /** Server guard code (e.g. ARCHIVE_GUARD_REJECTED); undefined for a plain etag conflict. */
    code?: string
    constructor(message: string, currentEtag: string, code?: string) {
        super(message)
        this.name = 'ConflictError'
        this.currentEtag = currentEtag
        this.code = code
    }
}

export type ChatWriterClaimResult =
    | { ok: true }
    | {
        ok: false
        reason: 'busy' | 'conflict' | 'unavailable' | 'rejected'
        retryAfterMs?: number
        message?: string
    }

export function chatWriterClaimMessage(result: Exclude<ChatWriterClaimResult, { ok: true }>): string {
    if (result.reason === 'busy') {
        const seconds = result.retryAfterMs ? Math.max(1, Math.ceil(result.retryAfterMs / 1000)) : null
        return seconds
            ? `This chat is still generating on another page or device. Try again in up to ${seconds} seconds.`
            : 'This chat is still generating on another page or device. Wait for it to finish, then try again.'
    }
    if (result.reason === 'conflict') {
        return 'This chat changed on another page or device. Reload the page before sending so no messages are overwritten.'
    }
    if (result.reason === 'unavailable') {
        return 'Could not check this chat with the server. Check the connection and try again.'
    }
    return result.message || 'The server rejected this chat request. Reload the page and try again.'
}

export class StorageRequestError extends Error {
    constructor(
        message: string,
        public readonly op: string,
        public readonly status?: number,
        public readonly serverMessage?: string
    ) {
        super(message)
        this.name = 'StorageRequestError'
        Object.setPrototypeOf(this, StorageRequestError.prototype)
    }
}

// Thrown by importBackup when the server rejects a backup. `code` is the
// server's machine-readable reason (e.g. BACKUP_ENCRYPTED) so the UI can show
// a localized explanation instead of the raw message.
export class BackupImportError extends Error {
    constructor(message: string, public readonly code: string | null = null) {
        super(message)
        this.name = 'BackupImportError'
        Object.setPrototypeOf(this, BackupImportError.prototype)
    }
}

// Warning the server attaches to /api/patch responses when the most recent
// debounced persist failed (Stage 1 visibility — see issues.md).
export interface PersistWarning {
    timestamp: number
    message: string
    attemptedSize: number | null
    source: string
}

export interface PatchItemResult {
    success: boolean
    etag?: string
    persistWarning?: PersistWarning
    /** Hash-baseline 409. Must rebase; never reuse its ETag for a blind full write. */
    conflict?: boolean
    /** Set when the server's chat-internal-field guard rejected the patch. */
    chatGuardRejected?: boolean
    /** Server-side per-key hashes sent with a hash-mismatch 409. */
    hashDiagnostics?: PatchHashDiagnostics
    /** `code` / `error` of a 409 body, for logging which guard rejected the patch. */
    conflictCode?: string
    conflictError?: string
    /** Server stage timings on success (older servers omit them). */
    serverTimings?: PatchServerTimings
}

/** Hash fields a 409 or a full-write response may carry; null when absent. */
export function parseHashDiagnostics(data: any): PatchHashDiagnostics | null {
    if (!data || typeof data !== 'object') return null
    if (!(data.keyHashes || data.characterHashes || typeof data.serverHash === 'string')) return null
    return {
        serverHash: typeof data.serverHash === 'string' ? data.serverHash : undefined,
        keyHashes: data.keyHashes && typeof data.keyHashes === 'object' ? data.keyHashes : undefined,
        characterHashes: data.characterHashes && typeof data.characterHashes === 'object' ? data.characterHashes : undefined,
        duplicateCharIds: Array.isArray(data.duplicateCharIds) ? data.duplicateCharIds.filter((id: unknown) => typeof id === 'string') : undefined,
    }
}

export interface PatchHashDiagnostics {
    serverHash?: string
    /** Root key → hex hash of the server's current value. */
    keyHashes?: Record<string, string>
    /** chaId (or `#index` when missing) → hex hash of the server's stubbed character (first occurrence). */
    characterHashes?: Record<string, string>
    /** chaIds that repeat in the server's characters array. */
    duplicateCharIds?: string[]
}

export interface ExportBackupOptions {
    /** Strip NodeOnly-only inlay namespaces so upstream RisuAI can import it. */
    target?: 'upstream'
    /** Drop characters, chats and inlay images — a seed for a fresh instance. */
    mode?: 'settings'
    /**
     * Carry asset-pack module images. Defaults to true; set false to leave out
     * what is usually the bulk of a settings backup. Only meaningful with
     * `mode: 'settings'`.
     */
    moduleAssets?: boolean
}

/** Size breakdown backing the settings-only confirm dialog. */
export interface PluginStorageIndex {
    entries: { key: string, size: number }[]
    migrated: boolean
}

export interface SettingsBackupEstimate {
    dbBytes: number
    baseAssets: { count: number, bytes: number }
    moduleAssets: { count: number, bytes: number, moduleCount: number }
}

export type ExternalAssetProviderConfig =
    | { type: 'filesystem', root: string }
    | {
        type: 'http'
        baseUrl: string
        headers?: Record<string, string>
        hasCredentials?: boolean
        readOnly?: boolean
        timeoutMs?: number
    }
    | { type: 'android-saf', treeUri?: string }

export interface ExternalAssetConfig {
    version?: number
    enabled: boolean
    activeProvider: string
    trashRoot: string
    cacheMaxBytes: number
    retryCount: number
    providers: Record<string, ExternalAssetProviderConfig>
}

export interface ExternalAssetStatus {
    config: ExternalAssetConfig
    providerCapabilities: Record<string, {
        read: boolean
        write: boolean
        available: boolean
        reason?: string
    }>
    manifest: {
        count: number
        bytes: number
        verified: number
        fallback: number
        migrations: Array<Record<string, unknown>>
        missingProviders?: string[]
    }
    cache: { entries: number, bytes: number, maxBytes: number }
}

export interface ExternalAssetMigrationScan {
    references: number
    uniqueAssets: number
    bytes: number
    missing: string[]
    alreadyExternal: number
}

export type ExternalAssetMigrationJobStatus =
    | 'planning' | 'queued' | 'running' | 'paused' | 'staged'
    | 'verifying' | 'verification-failed' | 'staged-verified' | 'finalizing'
    | 'published' | 'verified' | 'cleaned' | 'canceled' | 'failed'

export interface ExternalAssetMigrationJob {
    id: string
    providerId: string
    databaseHash: string | null
    status: ExternalAssetMigrationJobStatus
    totalItems: number
    totalBytes: number
    stagedItems: number
    stagedBytes: number
    failedItems: number
    verifiedStagedItems: number
    verifiedStagedBytes: number
    verificationFailedItems: number
    verificationProgress: number
    staleItems: number
    publishedItems: number
    cleanedItems: number
    createdAt: number
    updatedAt: number
    error: string | null
    safetyBackupKey: string | null
    progress: number
    metadata?: {
        references?: number
        alreadyExternal?: number
        uniqueAssets?: number
        missingCount?: number
        missingSamples?: string[]
        databaseBytes?: number
        [key: string]: unknown
    } | null
    planning?: {
        phase?: string
        current?: number
        total?: number
        databaseBytes?: number
        uniqueAssets?: number
        items?: number
        bytes?: number
    }
}

export interface ExternalAssetRestoreHealth {
    references: number
    mapped: number
    missingManifest: number
    missingManifestSamples?: string[]
    missingProviders: string[]
    unavailableProviders?: string[]
    unavailableAssets?: number
    unavailableSamples?: Array<{ uri?: string, error: string }>
    availabilityChecked?: number
    healthCheckError?: string
    requiresConfiguration?: boolean
}

export type AssetDoctorJobStatus = 'queued' | 'running' | 'completed' | 'failed'

export interface AssetDoctorIssue {
    id: string
    code: 'internal-missing' | 'manifest-missing' | 'provider-missing' | 'provider-unavailable'
        | 'size-mismatch' | 'hash-mismatch' | 'cache-corrupt' | 'decode-failed' | 'invalid-external-reference'
        | 'internal-read-failed'
    message: string
    reference: string
    kind: 'internal' | 'external' | 'invalid-external'
    occurrences: number
    owners: Array<{ ownerType: string, ownerId: string | null, field: string | null, path: string | null }>
    providerId?: string
    expectedSize?: number | null
    actualSize?: number | null
    expectedHash?: string
    actualHash?: string
    fallbackAvailable?: boolean
    fallbackSource?: 'trash' | 'internal' | null
    servingFallback?: boolean
    repairable: boolean
    repairAction?: 'invalidate-cache' | 'restore-exact-hash' | null
    error?: { code?: string | null, message: string }
}

export interface AssetDoctorResult {
    summary: {
        references: number
        uniqueAssets: number
        internalAssets: number
        externalAssets: number
        invalidExternalAssets: number
        healthy: number
        problems: number
        missing: number
        cacheProblems: number
        providerProblems: number
        integrityProblems: number
        fallbackCandidates: number
        hashVerifiedSamples: number
        decodedSamples: number
        decodeFailures: number
        skippedLargeSamples: number
    }
    issues: AssetDoctorIssue[]
    issuesTruncated: number
    samplePolicy: { maxSamples: number, maxBytesPerSample: number, note: string }
}

export interface AssetDoctorJob {
    id: string
    status: AssetDoctorJobStatus
    createdAt: number
    updatedAt: number
    progress: { phase: string, current: number, total: number }
    result: AssetDoctorResult | null
    error: string | null
    repair?: {
        id: string
        status: string
        manifestBackupKey: string | null
        repaired: number
        failed: number
        results: Array<Record<string, unknown>>
    } | null
}

export interface BackupImportResult {
    ok: boolean
    assetsRestored: number
    coldStorageFailed?: number
    pluginStorageColdFailed?: number
    externalAssets?: ExternalAssetRestoreHealth
}

/** Server-side RisuAI account import (server/node/risu-account-import.cjs). */
export type RisuAccountImportState =
    'idle' | 'preparing' | 'ready' | 'downloading' | 'paused' | 'needs-login' | 'downloaded' | 'applying'

export interface RisuAccountImportSummary {
    accountId: string
    characters: number
    chats: number
    assets: number
    assetsStaged: number
    cold: number
    coldStaged: number
    skipped: number
    unresolvedRemotes: number
    /** Blocks of the account database that could not be read (left out). */
    damaged: number
    damagedNames: string[]
    estimatedSeconds: number
}

export interface RisuAccountImportStep {
    done: number
    total: number
    bytes?: number
}

export interface RisuAccountImportStatus {
    state: RisuAccountImportState
    /** Set from the user's confirmation until the import is applied or cancelled; the app shows only the import screen. */
    blocking: boolean
    error: { message: string, code: string | null } | null
    accountId: string | null
    summary: RisuAccountImportSummary | null
    /** The account check (database, remote characters). */
    progress: { phase: 'database' | 'remotes', done: number, total: number | null, bytes: number } | null
    phase: 'cold' | 'assets' | 'apply' | null
    /** apply counts bytes. */
    steps: { cold: RisuAccountImportStep, assets: RisuAccountImportStep, apply: RisuAccountImportStep | null } | null
    remainingSeconds: number | null
    missingCount: number
    missing: { kind: 'asset' | 'cold', key: string, status: number, reason: 'not-found' | 'unreadable' }[]
    result: { missing: number, assetsRestored?: number, coldStorageFailed?: number, pluginStorageColdFailed?: number } | null
    /** Files already downloaded by a started import the server lost its plan for (after a restart). */
    staged: { files: number, total: number | null } | null
}

export class RisuAccountImportError extends Error {
    code: string | null
    status: number
    constructor(message: string, code: string | null, status: number) {
        super(message)
        this.code = code
        this.status = status
    }
}

export type AssetManifestTuple = [string, string] | [string, string, string]

export type AssetNameResolution = { resolved: Record<string, string>; fuzzy: string[] }

export interface AssetManifestDescriptor {
    id: string
    version: number
    count: number
    sha256: string
    ownerKind?: 'module' | 'character' | 'persona-module'
    ownerId?: string
}

export interface AssetManifestPage {
    total: number
    offset: number
    limit: number
    items: AssetManifestTuple[]
}

export type AssetManifestOperation =
    | { type: 'append'; item: AssetManifestTuple }
    | { type: 'insert'; index: number; item: AssetManifestTuple }
    | { type: 'remove'; index: number }
    | { type: 'rename'; index: number; name: string }
    | { type: 'replace'; index: number; item: AssetManifestTuple }

export class NodeStorage{
    private chatEtags = new Map<string, string>()
    // Recent chats' messages as this page last synced them, at which ETag:
    // the base a conflicting save merges against (chatMerge.ts).
    private chatBases = new Map<string, { etag: string | undefined, entries: MessageBaseEntry[] }>()

    /** Remember `messages` as what the server holds for a chat at its current ETag. */
    rememberChatBase(chaId: string, chatId: string, messages: readonly any[] | undefined): void {
        const key = this.chatEtagKey(chaId, chatId)
        const entries = messageBase(messages)
        if (entries) {
            this.chatBases.delete(key)
            this.chatBases.set(key, { etag: this.chatEtags.get(key), entries })
            if (this.chatBases.size > MAX_CHAT_MERGE_BASES) this.chatBases.delete(this.chatBases.keys().next().value!)
        }
        else this.chatBases.delete(key)
    }

    // An ETag renewed for the same body (a chat session claim) keeps its base.
    private carryChatBase(key: string, previousEtag: string | undefined, nextEtag: string | undefined): void {
        const base = this.chatBases.get(key)
        if (base && base.etag === previousEtag) base.etag = nextEtag
    }
    private chatLeaseHeartbeats = new Map<string, ReturnType<typeof setInterval>>()
    private chatOperations = new Map<string, Promise<unknown>>()

    private async runChatOperation<T>(key: string, operation: () => Promise<T>): Promise<T> {
        const previous = this.chatOperations.get(key) ?? Promise.resolve()
        const current = previous.catch(() => {}).then(operation)
        this.chatOperations.set(key, current)
        try {
            return await current
        } finally {
            if (this.chatOperations.get(key) === current) this.chatOperations.delete(key)
        }
    }

    private chatEtagKey(chaId: string, chatId: string) {
        return `${chaId}/${chatId}`
    }
    private static readonly BULK_WRITE_CLIENT_BATCH = 20

    // Cross-device single-writer lock identity. Persisted in sessionStorage so
    // a reload or an OS tab restore of the SAME tab keeps the same identity —
    // a phone tab resurrected in the background must not look like a new
    // device (which used to silently steal the write lock from a PC
    // mid-session). Still per-tab: a genuinely new tab gets a new id, and
    // same-device multi-tab is handled by the BroadcastChannel lock.
    private static sessionId: string = (() => {
        const minted = mintWriterSessionId()
        try {
            const stored = sessionStorage.getItem(WRITER_SESSION_ID_KEY)
            if (stored) return stored
            sessionStorage.setItem(WRITER_SESSION_ID_KEY, minted)
        } catch { /* storage unavailable (rare privacy modes) — per-load id */ }
        return minted
    })()
    // Per-page identity for chat leases. Unlike sessionId this is deliberately
    // not persisted: duplicated browser tabs can inherit sessionStorage, but
    // they must never be treated as the same live chat writer.
    private static readonly chatClientId: string = globalThis.crypto?.randomUUID?.()
        ?? (Date.now().toString(36) + Math.random().toString(36).slice(2))

    _lastDbEtag: string | null = null
    /** x-db-hash of the last database.bin read: the server's hash of that view. */
    lastBootDbHash: string | null = null
    lastDbLoad: DbLoadInfo | null = null
    /** Delta boot policy and encrypted segment cache (bootPayloadCache.ts). */
    bootCache = new BootCacheController(browserBootCacheEnv())

    private _lastDbWriteDiagnostics: PatchHashDiagnostics | null = null
    authChecked = false
    private cachedJwt: { token: string; expiresAt: number } | null = null
    private static sessionInitialized = false
    private static sessionPending: Promise<void> | null = null
    private refreshPending: Promise<string> | null = null

    constructor(
        private readonly fetchFn: StorageFetch = defaultStorageFetch,
        private readonly retryOptions: Partial<AuthFetchRetryOptions> = {}
    ) {}

    async createAuth(){
        const now = Date.now()
        if (this.cachedJwt && this.cachedJwt.expiresAt - now > 30_000) {
            return this.cachedJwt.token
        }
        const token = await this._refreshToken()
        return token
    }

    // ── Live change feed (see src/ts/sync/realtimeSync.ts) ──────────────────

    /** Feed position of the last database copy read, for a gap-free first connect. */
    syncCursor: { instanceId: string, seq: number } | null = null

    /** Open the server-sent event stream of other devices' writes. */
    openSyncStream(query: string, signal: AbortSignal): Promise<Response> {
        return this.authFetch(`/api/sync/events${query ? `?${query}` : ''}`, {
            signal,
            cache: 'no-store',
            headers: { accept: 'text/event-stream' },
        })
    }

    /** Tell other devices what this page is doing now (sync/remoteActivity.ts). */
    async postPresence(body: Record<string, unknown>): Promise<void> {
        await this.authFetch('/api/sync/presence', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
    }

    /** This page's identity on writes; events it caused carry it as `origin`. */
    getChatClientId(): string {
        return NodeStorage.chatClientId
    }

    /** The ETag this page last synced a chat body at, if any. */
    getChatEtag(chaId: string, chatId: string): string | undefined {
        return this.chatEtags.get(this.chatEtagKey(chaId, chatId))
    }

    // OFFLINE-EDITS-KEPT: an unknown base must fail the precondition if a
    // server body exists; fetching its fresh ETag first could overwrite it.
    adoptChatEtag(chaId: string, chatId: string, etag: string | null): void {
        const key = this.chatEtagKey(chaId, chatId)
        const adopted = etag ?? '"offline-base-unknown"'
        if (this.chatEtags.get(key) !== adopted) this.chatBases.delete(key)
        this.chatEtags.set(key, adopted)
    }

    /**
     * Fetch a chat body another device changed and hand it to `apply`, queued
     * behind any save of the same chat. The new ETag is adopted only when
     * `apply` reports it replaced the local copy: a refresh skipped because
     * the chat was edited meanwhile must leave the old ETag, so that edit's
     * save hits a visible conflict instead of silently overwriting the newer
     * body.
     */
    async refreshChatFromServer(
        chaId: string,
        chatIndex: number,
        chatId: string,
        apply: (chat: any) => boolean | Promise<boolean>,
    ): Promise<'applied' | 'skipped' | 'missing'> {
        const key = this.chatEtagKey(chaId, chatId)
        return this.runChatOperation(key, async () => {
            const da = await this.authFetchGetWithFirstByteTimeout(`/api/chat-content/${encodeURIComponent(chaId)}/${chatIndex}`, {
                headers: { 'x-chat-id': chatId },
            })
            if (da.status === 404) return 'missing'
            if (da.status < 200 || da.status >= 300) throw new Error(`refreshChatFromServer error: ${da.status}`)
            const etag = da.headers.get('x-chat-etag') || da.headers.get('etag')
            const chat = normalizeChat(await decodeRisuSave(new Uint8Array(await da.arrayBuffer())))
            const sent = chat.message
            if (!await apply(chat)) return 'skipped'
            if (etag) this.chatEtags.set(key, etag)
            this.rememberChatBase(chaId, chatId, sent)
            return 'applied'
        })
    }

    getSessionId(): string {
        return NodeStorage.sessionId
    }

    // Called once after JWT auth is confirmed. Issues a session cookie so that
    // <img src="/api/asset/..."> can be served without JS-injected headers.
    private async initSession() {
        if (NodeStorage.sessionInitialized) return
        if (NodeStorage.sessionPending) return NodeStorage.sessionPending
        NodeStorage.sessionPending = this._doInitSession()
        return NodeStorage.sessionPending
    }

    private async _doInitSession() {
        try {
            // A lost page's mark is told apart from an open tab's within
            // 100ms of the app loading; usually long over by now.
            await previousPageChecked()
            const ok = await authRequest('/api/session', {
                method: 'POST',
                headers: {
                    'risu-auth': await this.createAuth(),
                    'x-session-id': NodeStorage.sessionId,
                    // Logged by the server: why this page opened (bootReason.ts).
                    'x-boot-reason': bootReason(),
                },
            }, async (res) => res.ok)
            if (ok) {
                NodeStorage.sessionInitialized = true
            }
            // Non-ok (400/401/500): will retry on next checkAuth() call.
        } catch {
            // Network error or no answer in time: will retry on next checkAuth() call.
        } finally {
            NodeStorage.sessionPending = null
        }
    }

    private async _refreshToken(): Promise<string> {
        if (this.refreshPending) return this.refreshPending
        this.refreshPending = this._doRefreshToken()
        try { return await this.refreshPending }
        finally { this.refreshPending = null }
    }

    private async _doRefreshToken(): Promise<string> {
        const data = await authRequest('/api/token/refresh', {
            method: 'POST',
            headers: { 'risu-auth': this.cachedJwt?.token ?? '' }
        }, async (res) => res.ok ? await res.json() : null)
        if (data) {
            this.cachedJwt = { token: data.token, expiresAt: Date.now() + 5 * 60 * 1000 }
            return data.token
        }
        return this.cachedJwt?.token ?? ''
    }

    private async loginWithPassword(password: string) {
        const { status, data } = await authRequest('/api/login', {
            method: "POST",
            body: JSON.stringify({ password }),
            headers: {
                'content-type': 'application/json'
            }
        }, async (response) => ({
            status: response.status,
            // A success must carry JSON; an error body is optional.
            data: response.ok ? await response.json() : await response.json().catch(() => null),
        }))

        if(status === 429){
            notifyError(`Too many attempts. Please wait and try again later.`)
            await waitAlert()
            throw new Error('Too many login attempts')
        }

        if(status < 200 || status >= 300){
            throw new Error(data?.error ?? 'Node login failed')
        }

        if (data.token) {
            this.cachedJwt = { token: data.token, expiresAt: Date.now() + 5 * 60 * 1000 }
        }
        this.authChecked = true
    }

    private async shouldRetryAuth(response: Response) {
        if(response.status !== 400 && response.status !== 401){
            return false
        }

        try {
            const data = await response.clone().json()
            return [
                'No auth header',
                'Invalid Signature',
                'Token Expired'
            ].includes(data?.error)
        } catch {
            return false
        }
    }

    private getAuthFetchRetryOptions(): AuthFetchRetryOptions {
        return {
            ...defaultAuthFetchRetryOptions,
            ...this.retryOptions,
        }
    }

    private getTransientRetryDelay(attempt: number, options: AuthFetchRetryOptions): number {
        if (options.baseDelayMs <= 0) return 0
        const jitterRange = options.jitterMax - options.jitterMin
        const jitter = options.jitterMin + (options.random() * jitterRange)
        return options.baseDelayMs * (2 ** attempt) * jitter
    }

    private isAbortError(error: unknown): boolean {
        return error instanceof DOMException && error.name === 'AbortError'
            || error instanceof Error && error.name === 'AbortError'
    }

    private isTransientStatus(status: number): boolean {
        return AUTH_FETCH_TRANSIENT_STATUS.has(status)
    }

    private abortReason(signal: AbortSignal): unknown {
        return (signal as AbortSignal & { reason?: unknown }).reason
            ?? new DOMException('The operation was aborted.', 'AbortError')
    }

    private async authFetch(input: RequestInfo | URL, init: RequestInit = {}, retry = true) {
        const retryOptions = this.getAuthFetchRetryOptions()
        let transientRetries = 0

        while (true) {
            if (init.signal?.aborted) {
                throw this.abortReason(init.signal)
            }

            try {
                const response = await this.authFetchOnce(input, init, retry)
                if (!this.isTransientStatus(response.status) || transientRetries >= retryOptions.maxRetries) {
                    return response
                }

                const delayMs = this.getTransientRetryDelay(transientRetries, retryOptions)
                transientRetries += 1
                await retryOptions.delay(delayMs)
            } catch (error) {
                if (init.signal?.aborted || this.isAbortError(error)) {
                    throw error
                }
                // Only genuine network failures retry — fetch rejects those as
                // TypeError. Auth/login errors and bugs must surface at once.
                if (!(error instanceof TypeError)) {
                    throw error
                }
                if (transientRetries >= retryOptions.maxRetries) {
                    throw error
                }

                const delayMs = this.getTransientRetryDelay(transientRetries, retryOptions)
                transientRetries += 1
                await retryOptions.delay(delayMs)
            }
        }
    }

    // A half-open remote link (a phone on Tailscale that silently dropped)
    // leaves a fetch hanging forever. For the idempotent GETs on the chat
    // entry path, give the server this long to send response headers, then
    // abort and try once more. The body is deliberately not limited: once
    // headers arrive the link is alive, and a large chat may take a while.
    private async authFetchGetWithFirstByteTimeout(
        input: RequestInfo | URL,
        init: RequestInit = {},
        timeoutMs = FIRST_BYTE_TIMEOUT_MS,
    ): Promise<Response> {
        // A caller-supplied signal keeps full control; nothing is layered on top.
        if (init.signal) return this.authFetch(input, init)
        for (let attempt = 0; ; attempt++) {
            const controller = new AbortController()
            let timedOut = false
            let cancelTimer: () => void = () => {}
            // Raced rather than relying on the signal alone: the auth and
            // session pre-flight inside authFetch use their own fetches that
            // do not carry this signal, and a hang there must still time out.
            const timeout = new Promise<never>((_resolve, reject) => {
                const timer = setTimeout(() => {
                    timedOut = true
                    controller.abort()
                    reject(new DOMException(`No response headers within ${timeoutMs}ms`, 'AbortError'))
                }, timeoutMs)
                cancelTimer = () => clearTimeout(timer)
            })
            try {
                return await Promise.race([this.authFetch(input, { ...init, signal: controller.signal }), timeout])
            } catch (error) {
                if (!timedOut || attempt >= 1) throw error
                console.warn(`[Storage] No response headers within ${timeoutMs}ms, retrying once: ${String(input)}`)
            } finally {
                cancelTimer()
            }
        }
    }

    /** authFetch for an autosave request, with the deadlines at SAVE_RESPONSE_BASE_MS. */
    private async authFetchForSave(input: string, init: RequestInit, uploadBytes: number, once = false): Promise<Response> {
        const controller = new AbortController()
        const deadlineMs = saveResponseDeadlineMs(uploadBytes)
        let timer: ReturnType<typeof setTimeout> | undefined
        // Raced as well as aborted: the auth and session pre-flight inside
        // authFetch use their own fetches, which do not carry this signal.
        const timeout = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                controller.abort()
                reject(new DOMException(`No response within ${deadlineMs}ms: ${input}`, 'TimeoutError'))
            }, deadlineMs)
        })
        let response: Response
        try {
            // once: the delta boot (bootFetch) makes a single attempt.
            const request = once
                ? this.authFetchOnce(input, { ...init, signal: controller.signal })
                : this.authFetch(input, { ...init, signal: controller.signal })
            response = await Promise.race([request, timeout])
        } finally {
            clearTimeout(timer)
        }
        return withBodyIdleTimeout(response, SAVE_BODY_IDLE_MS, () => controller.abort(), input)
    }

    private async authFetchOnce(input: RequestInfo | URL, init: RequestInit = {}, retry = true) {
        await this.checkAuth()
        const headers = new Headers(init.headers)
        headers.set('risu-auth', await this.createAuth())
        headers.set('x-session-id', NodeStorage.sessionId)
        headers.set('x-chat-client-id', NodeStorage.chatClientId)
        if (isUserActive()) headers.set('x-user-active', '1')
        addBuildIdHeader(headers)

        const response = await this.fetchFn(input, {
            ...init,
            headers
        })

        // The server serves a newer client build and refused this request
        // unapplied (buildFence.ts). Throw rather than return it, so no caller
        // retries the write another way (a refused patch must not turn into a
        // full write).
        const staleFor = await readStaleBuildRefusal(response)
        if (staleFor !== null) {
            reportStaleBuild(staleFor)
            throw new StaleBuildError(staleFor)
        }

        if (response.status === 423) {
            // ACCOUNT_IMPORT_ACTIVE: a RisuAI account import blocks every write.
            let code: string | null = null
            try {
                code = (await response.clone().json())?.code ?? null
            } catch { /* no JSON body */ }
            window.dispatchEvent(new CustomEvent('risu-session-deactivated', { detail: { code } }))
        }

        if(retry && await this.shouldRetryAuth(response)){
            this.authChecked = false
            this.cachedJwt = null
            await this.checkAuth()
            return this.authFetchOnce(input, init, false)
        }

        return response
    }

    private async readStorageServerMessage(response: Response): Promise<string | undefined> {
        try {
            const data = await response.clone().json()
            return typeof data?.error === 'string' ? data.error : undefined
        } catch (error) {
            // A save request whose error body stopped arriving: report that,
            // not an error without detail (see SAVE_RESPONSE_BASE_MS).
            if (isRequestTimeout(error)) throw error
            return undefined
        }
    }

    private buildStorageRequestMessage(op: string, status?: number, serverMessage?: string): string {
        let message = status === 413 && (op === 'setItem' || op === 'setItems')
            ? language.errors.storageRequestTooLarge
            : `${op} failed${status ? ` with HTTP ${status}` : ''}`
        if (serverMessage) {
            message += `: ${serverMessage}`
        }
        return message
    }

    private async storageRequestError(op: string, response: Response): Promise<StorageRequestError> {
        const serverMessage = await this.readStorageServerMessage(response)
        return new StorageRequestError(
            this.buildStorageRequestMessage(op, response.status, serverMessage),
            op,
            response.status,
            serverMessage
        )
    }

    async setItem(key:string, value:Uint8Array, etag?:string, options: { importId?: string, saveDeadline?: boolean } = {}): Promise<string|undefined> {
        const headers: Record<string, string> = {
            'content-type': 'application/octet-stream',
            'file-path': Buffer.from(key, 'utf-8').toString('hex')
        }
        if (etag) {
            headers['x-if-match'] = etag
        }
        // The server journals which asset objects this import created, so a
        // cancel can delete exactly those (importTransaction.ts).
        if (options.importId && key.startsWith('assets/')) {
            headers['x-import-id'] = options.importId
        }
        if (key.startsWith('assets/')) {
            try {
                const external = await this.authFetch('/api/external-assets/write', {
                    method: 'POST',
                    body: value as any,
                    headers,
                })
                if (external.ok) {
                    const data = await external.json()
                    if (typeof data?.uri === 'string' && data.uri.startsWith('external://')) {
                        return data.uri
                    }
                } else {
                    console.warn(
                        `[ExternalAssets] Direct write failed (${external.status}); falling back to internal storage:`,
                        await this.readStorageServerMessage(external),
                    )
                }
            } catch (error) {
                if (error instanceof StaleBuildError) throw error
                console.warn('[ExternalAssets] Direct write unavailable; falling back to internal storage:', error)
            }
        }
        const init: RequestInit = {
            method: "POST",
            body: value as any,
            headers
        }
        const da = options?.saveDeadline
            ? await this.authFetchForSave('/api/write', init, value.byteLength)
            : await this.authFetch('/api/write', init)
        if(da.status === 409){
            const data = await da.json()
            throw new ConflictError(data.error, data.currentEtag, typeof data.code === 'string' ? data.code : undefined)
        }
        if(da.status < 200 || da.status >= 300){
            throw await this.storageRequestError('setItem', da)
        }
        const data = await da.json()
        if(data.error){
            throw data.error
        }
        const nextEtag = data.etag as string | undefined
        if (key === 'database/database.bin' && nextEtag) {
            this._lastDbEtag = nextEtag
        }
        if (key === 'database/database.bin') {
            this._lastDbWriteDiagnostics = parseHashDiagnostics(data)
        }
    }

    /** Hashes of the view the last database.bin full write persisted; consumed once. */
    takeDbWriteDiagnostics(): PatchHashDiagnostics | null {
        const diagnostics = this._lastDbWriteDiagnostics
        this._lastDbWriteDiagnostics = null
        return diagnostics
    }
    async getItem(key:string, options?: { saveDeadline?: boolean }):Promise<Buffer> {
        const isDatabase = key === 'database/database.bin'
        let fallbackReason: string | null = null
        // A save's read (rebase, resync) takes the delta boot too, under the
        // save deadlines: a phone rebasing would otherwise download all of it.
        if (isDatabase && this.bootCache.usable()) {
            const boot = await this.getDatabaseViaBoot(options?.saveDeadline === true)
            if (!('fallback' in boot)) return boot.data
            fallbackReason = boot.fallback
        }
        const startedAt = performance.now()
        const headers: Record<string, string> = {
            'file-path': Buffer.from(key, 'utf-8').toString('hex')
        }

        // After a failed delta boot, skip the HTTP cache: the full bytes must
        // come from the server.
        const init: RequestInit = {
            method: "GET",
            headers,
            ...(fallbackReason !== null ? { cache: 'no-store' as RequestCache } : {}),
        }
        const da = options?.saveDeadline
            ? await this.authFetchForSave('/api/read', init, 0)
            : await this.authFetch('/api/read', init)
        if(da.status < 200 || da.status >= 300){
            throw await this.storageRequestError('getItem', da)
        }

        const data = Buffer.from(await da.arrayBuffer())

        // Capture ETag for database.bin, only once its data has arrived: a
        // read that fails midway must leave the revision this client holds.
        const etag = da.headers.get('x-db-etag')
        if (etag) {
            this._lastDbEtag = etag
        }
        const syncInstance = da.headers.get('x-sync-instance')
        const syncSeq = Number(da.headers.get('x-sync-seq'))
        if (syncInstance && Number.isInteger(syncSeq) && syncSeq >= 0) {
            this.syncCursor = { instanceId: syncInstance, seq: syncSeq }
        }
        if (isDatabase) {
            this.lastBootDbHash = da.headers.get('x-db-hash')?.trim().toLowerCase() || null
        }

        if (isDatabase) {
            this.lastDbLoad = {
                mode: 'read',
                fallbackReason,
                total: data.length,
                received: data.length,
                segments: null,
                cachedSegments: null,
                ms: Math.round(performance.now() - startedAt),
            }
        }
        if (data.length === 0){
            return null
        }

        return data
    }

    /**
     * database.bin through the delta boot (bootPayload.ts). A fallback reason
     * means the caller reads it the legacy way; authentication failures throw
     * as the legacy read would.
     */
    private async getDatabaseViaBoot(saveDeadline = false): Promise<{ data: Buffer | null } | { fallback: string }> {
        try {
            const result = await loadDatabaseViaBoot({
                fetch: (input, init) => this.bootFetch(input, init, saveDeadline),
                cache: this.bootCache.cache(),
                subtle: this.bootCache.subtle,
            })
            this.bootCache.noteSuccess()
            if (result.etag) this._lastDbEtag = result.etag
            if (result.cursor) this.syncCursor = result.cursor
            this.lastBootDbHash = result.dbHash
            const stats = result.stats
            this.lastDbLoad = {
                mode: 'boot',
                fallbackReason: null,
                total: stats?.total ?? 0,
                received: stats?.includedBytes ?? 0,
                segments: stats?.segments ?? null,
                cachedSegments: stats?.cachedSegments ?? null,
                ms: stats?.ms ?? 0,
                ...(stats ? { replyMs: stats.replyMs, assembleMs: stats.assembleMs, cacheRechecked: stats.cacheRechecked } : {}),
            }
            if (result.commit) this.bootCache.scheduleCommit(result.commit)
            const bytes = result.bytes
            if (!bytes || bytes.length === 0) return { data: null }
            // A view, not a copy: decodeRisuSave slices a Buffer without copying.
            return { data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) }
        } catch (error) {
            if (error instanceof BootAuthError) {
                if (error.response) throw await this.storageRequestError('getItem', error.response)
                throw error.cause ?? error
            }
            // A save's read that ran out of time fails as /api/read would:
            // reading the whole file next would wait out the deadlines again.
            const timeout = isRequestTimeout(error) ? error
                : error instanceof BootFallback && isRequestTimeout(error.cause) ? error.cause : null
            if (saveDeadline && timeout) throw timeout
            const reason = error instanceof BootFallback ? error.reason : 'error'
            console.warn('[Boot] Delta boot unavailable, reading database.bin in full:', error)
            this.bootCache.noteFallback(reason)
            return { fallback: reason }
        }
    }

    // One attempt, no transient retries: a 503 from /api/db/boot means the
    // delta boot is disabled, and the legacy read is the retry.
    private async bootFetch(input: string, init: RequestInit, saveDeadline = false): Promise<Response> {
        try {
            return saveDeadline
                ? await this.authFetchForSave(input, init, 0, true)
                : await this.authFetchOnce(input, init)
        } catch (error) {
            // Network failures fall back to the legacy read; anything else came
            // from the login flow and must surface as it does today.
            if (error instanceof TypeError || this.isAbortError(error) || isRequestTimeout(error)) throw error
            throw new BootAuthError({ cause: error })
        }
    }

    /** Drop this device's encrypted boot segment cache (storage settings). */
    clearBootCache(): Promise<void> {
        return this.bootCache.clear()
    }
    async keys(prefix: string = ''):Promise<string[]>{
        const headers: Record<string, string> = {
        }
        if (prefix) {
            headers['key-prefix'] = prefix
        }
        const da = await this.authFetch('/api/list', {
            method: "GET",
            headers
        })
        if(da.status < 200 || da.status >= 300){
            throw await this.storageRequestError('listItem', da)
        }
        const data = await da.json()
        if(data.error){
            throw data.error
        }
        return data.content
    }
    async removeItem(key:string){
        const da = await this.authFetch('/api/remove', {
            method: "GET",
            headers: {
                'file-path': Buffer.from(key, 'utf-8').toString('hex')
            }
        })
        if(da.status < 200 || da.status >= 300){
            throw await this.storageRequestError('removeItem', da)
        }
        const data = await da.json()
        if(data.error){
            throw data.error
        }
    }

    // Boot fires several storage calls at once. Without sharing one check,
    // each sent its own test_auth and, on an unset or wrong password, each
    // opened its own password prompt.
    private authPending: Promise<void> | null = null

    private async checkAuth(){
        if(!this.authChecked){
            this.authPending ??= this.runAuthCheck().finally(() => {
                this.authPending = null
            })
            await this.authPending
            return
        }
        await this.initSession()
    }

    private async runAuthCheck(){

        if(!this.authChecked){
            const data = await authRequest('/api/test_auth',{
                headers: {
                    'risu-auth': this.cachedJwt?.token ?? ''
                }
            }, (res) => res.json())

            if(data.status === 'unset'){
                const input = await digestPassword(await alertInput(language.setNodePassword, undefined, undefined, { hideText: true }))
                const status = await authRequest('/api/set_password',{
                    method: "POST",
                    body:JSON.stringify({
                        password: input 
                    }),
                    headers: {
                        'content-type': 'application/json'
                    }
                }, async (res) => res.status)

                if(status < 200 || status >= 300){
                    throw new Error('Failed to set node password')
                }

                await this.loginWithPassword(input)
                await this.initSession()
                return
            }
            else if(data.status === 'incorrect'){
                const input = await digestPassword(await alertInput(language.inputNodePassword, undefined, undefined, { hideText: true }))
                await this.loginWithPassword(input)
                await this.initSession()
                return
            }
            else{
                if (data.token) {
                    this.cachedJwt = { token: data.token, expiresAt: Date.now() + 5 * 60 * 1000 }
                }
                this.authChecked = true
            }
        }
        await this.initSession()
    }

    listItem = this.keys

    /** Set cached ETag for database.bin */
    setDbEtag(etag: string | null) {
        this._lastDbEtag = etag
    }

    /** Writer-lock state of THIS session (side-effect free; reload-on-return
     *  check). 'stale' = another device wrote after this page booted — our
     *  in-memory copy is outdated and must reload before writing again. */
    async getWriterLockState(): Promise<'free' | 'active' | 'fresh' | 'stale' | 'unknown'> {
        try {
            const res = await this.authFetch('/api/session/lock-status')
            if (!res.ok) return 'unknown'
            const data = await res.json()
            return data?.state ?? 'unknown'
        } catch {
            return 'unknown'
        }
    }

    /** Claim the single-writer session for an explicit user action. The
     *  x-user-active override is intentional: callers invoke this only from a
     *  send/reroll gesture, and a long model request must not let the ordinary
     *  15-second gesture window expire before persistence begins. */
    async claimWriterSession(): Promise<boolean> {
        try {
            const res = await this.authFetch('/api/session/claim', {
                method: 'POST',
                headers: { 'x-user-active': '1' },
            })
            return res.ok
        } catch {
            return false
        }
    }

    /** Claim only one conversation for a model request. Other conversations
     * remain writable on other devices. The cached ETag makes this a preflight
     * version check as well as a short-lived lease. */
    async claimChatWriterSession(chaId: string, chatId: string, options: { force?: boolean } = {}): Promise<ChatWriterClaimResult> {
        return this.runChatOperation(this.chatEtagKey(chaId, chatId), () => this.claimChatWriterSessionNow(chaId, chatId, options))
    }

    private async claimChatWriterSessionNow(chaId: string, chatId: string, options: { force?: boolean } = {}): Promise<ChatWriterClaimResult> {
        const key = this.chatEtagKey(chaId, chatId)
        const headers: Record<string, string> = {}
        const baselineEtag = this.chatEtags.get(key)
        if (baselineEtag) headers['x-chat-etag'] = baselineEtag
        if (options.force) headers['x-chat-force'] = '1'
        try {
            const res = await this.authFetch(
                `/api/chat-session/${encodeURIComponent(chaId)}/${encodeURIComponent(chatId)}/claim`,
                { method: 'POST', headers },
            )
            if (!res.ok) {
                const data = await res.json().catch(() => ({}))
                if (data.code === 'CHAT_BUSY') {
                    return { ok: false, reason: 'busy', retryAfterMs: data.retryAfterMs }
                }
                if (data.code === 'CHAT_VERSION_CONFLICT') {
                    // A conflict is not a hydration. Adopting the peer's ETag
                    // here would allow the next retry to overwrite unseen data.
                    return { ok: false, reason: 'conflict', message: data.error }
                }
                return { ok: false, reason: 'rejected', message: data.error }
            }
            const data = await res.json().catch(() => ({}))
            if ('etag' in data && !data.repairMissingPayload && this.chatEtags.get(key) === baselineEtag) {
                if (data.etag) this.chatEtags.set(key, data.etag)
                else this.chatEtags.delete(key)
                this.carryChatBase(key, baselineEtag, data.etag || undefined)
            }

            const previous = this.chatLeaseHeartbeats.get(key)
            if (previous) clearInterval(previous)
            const timer = setInterval(() => {
                const currentEtag = this.chatEtags.get(key)
                const heartbeatHeaders: Record<string, string> = {}
                if (currentEtag) heartbeatHeaders['x-chat-etag'] = currentEtag
                void this.authFetch(
                    `/api/chat-session/${encodeURIComponent(chaId)}/${encodeURIComponent(chatId)}/claim`,
                    { method: 'POST', headers: heartbeatHeaders },
                ).then(async (heartbeat) => {
                    if (this.chatLeaseHeartbeats.get(key) !== timer) return
                    if (!heartbeat.ok) {
                        clearInterval(timer)
                        this.chatLeaseHeartbeats.delete(key)
                        return
                    }
                    const data = await heartbeat.json().catch(() => ({}))
                    // A slow heartbeat can arrive after a save acknowledged a
                    // newer version. Never rewind that save's precondition.
                    if ('etag' in data && !data.repairMissingPayload && this.chatLeaseHeartbeats.get(key) === timer
                        && this.chatEtags.get(key) === currentEtag) {
                        if (data.etag) this.chatEtags.set(key, data.etag)
                        else this.chatEtags.delete(key)
                        this.carryChatBase(key, currentEtag, data.etag || undefined)
                    }
                }).catch((error) => {
                    // A tab on an outdated build holds no lease worth renewing.
                    if (error instanceof StaleBuildError && this.chatLeaseHeartbeats.get(key) === timer) {
                        clearInterval(timer)
                        this.chatLeaseHeartbeats.delete(key)
                    }
                })
            }, 45_000)
            this.chatLeaseHeartbeats.set(key, timer)
            return { ok: true }
        } catch (error) {
            // Not a connection problem: the stale-build notice explains it.
            if (error instanceof StaleBuildError) return { ok: false, reason: 'rejected', message: error.message }
            return { ok: false, reason: 'unavailable' }
        }
    }

    async releaseChatWriterSession(chaId: string, chatId: string): Promise<void> {
        const key = this.chatEtagKey(chaId, chatId)
        const timer = this.chatLeaseHeartbeats.get(key)
        if (timer) clearInterval(timer)
        this.chatLeaseHeartbeats.delete(key)
        try {
            await this.authFetch(
                `/api/chat-session/${encodeURIComponent(chaId)}/${encodeURIComponent(chatId)}`,
                { method: 'DELETE' },
            )
        } catch {
            // The server lease expires automatically; release is best-effort.
        }
    }

    async patchItem(key: string, patchData: { patch: any[], expectedHash: string }): Promise<PatchItemResult> {
        const body = JSON.stringify(patchData)
        const da = await this.authFetchForSave('/api/patch', {
            method: "POST",
            body,
            headers: {
                'content-type': 'application/json',
                'file-path': Buffer.from(key, 'utf-8').toString('hex')
            }
        }, new TextEncoder().encode(body).byteLength)

        if (da.status === 409) {
            const data = await da.json()
            // The server's etag is returned for the caller to compare, not
            // adopted: if it differs from the one this client last synced
            // against, someone else wrote in between, and adopting it would
            // let the full-write fallback pass x-if-match and overwrite them.
            const currentEtag = data.currentEtag as string | undefined
            // Server signals chat-guard rejection via explicit fields. The
            // error string fallback is kept for forward-compat with deployed
            // servers that haven't shipped the explicit fields yet.
            const rejectedByChatGuard = data.chatGuardRejected === true
                || data.code === 'CHAT_GUARD_REJECTED'
                || (typeof data.error === 'string' && data.error.includes('chat-internal field ops'))
            return {
                success: false,
                etag: currentEtag,
                conflict: !rejectedByChatGuard,
                chatGuardRejected: rejectedByChatGuard,
                hashDiagnostics: parseHashDiagnostics(data) ?? undefined,
                conflictCode: typeof data.code === 'string' ? data.code : undefined,
                conflictError: typeof data.error === 'string' ? data.error : undefined,
            }
        }
        if (da.status < 200 || da.status >= 300) {
            // Surface the server's error detail — without this the browser
            // console shows nothing while every save silently falls back to
            // a full write.
            const body = await da.text().catch((error) => {
                if (isRequestTimeout(error)) throw error
                return ''
            })
            console.error(`[Patch] Server rejected patch (${da.status}):`, body)
            return { success: false }
        }
        const data = await da.json()
        if (data.error) {
            return { success: false }
        }
        const nextEtag = data.etag as string | undefined
        if (key === 'database/database.bin' && nextEtag) {
            this._lastDbEtag = nextEtag
        }
        const persistWarning = data.persistWarning as PersistWarning | undefined
        const serverTimings = data.timings && typeof data.timings === 'object'
            ? data.timings as PatchServerTimings
            : undefined
        return { success: true, etag: nextEtag, persistWarning, serverTimings }
    }

    // ── Bulk asset operations (3-2-B) ──────────────────────────────────────────
    async getItems(keys: string[]): Promise<{key: string, value: Buffer}[]> {
        const da = await this.authFetch('/api/assets/bulk-read', {
            method: 'POST',
            body: JSON.stringify(keys),
            headers: {
                'content-type': 'application/json',
                'accept': 'application/octet-stream'
            }
        })
        if (da.status < 200 || da.status >= 300) throw 'getItems Error'

        const ct = da.headers.get('content-type') || ''
        if (ct.includes('application/octet-stream')) {
            // Binary protocol: [count(4)] then per entry: [keyLen(4)][key][valLen(4)][value]
            const buf = Buffer.from(await da.arrayBuffer())
            let offset = 0
            const count = buf.readUInt32BE(offset); offset += 4
            const results: {key: string, value: Buffer}[] = []
            for (let i = 0; i < count; i++) {
                const keyLen = buf.readUInt32BE(offset); offset += 4
                const key = buf.subarray(offset, offset + keyLen).toString('utf-8'); offset += keyLen
                const valLen = buf.readUInt32BE(offset); offset += 4
                const value = buf.subarray(offset, offset + valLen) as Buffer; offset += valLen
                results.push({ key, value })
            }
            return results
        }

        // Fallback: JSON+base64
        const results: {key: string, value: string}[] = await da.json()
        return results.map(r => ({ key: r.key, value: Buffer.from(r.value, 'base64') }))
    }

    async setItems(entries: {key: string, value: Uint8Array}[]) {
        for (let i = 0; i < entries.length; i += NodeStorage.BULK_WRITE_CLIENT_BATCH) {
            const batch = entries.slice(i, i + NodeStorage.BULK_WRITE_CLIENT_BATCH)
            const body = batch.map(e => ({
                key: e.key,
                value: Buffer.from(e.value).toString('base64')
            }))
            const da = await this.authFetch('/api/assets/bulk-write', {
                method: 'POST',
                body: JSON.stringify(body),
                headers: {
                    'content-type': 'application/json'
                }
            })
            if (da.status < 200 || da.status >= 300) throw await this.storageRequestError('setItems', da)
        }
    }

    // ─── Cancellable imports (importTransaction.ts) ──────────────────────────
    /** Opens the server's journal for one import; false when the server cannot keep one. */
    async beginImportJournal(id: string): Promise<boolean> {
        const response = await this.authFetch('/api/import-journal/begin', {
            method: 'POST',
            body: JSON.stringify({ id }),
            headers: { 'content-type': 'application/json' },
        })
        return response.ok
    }

    /** The import finished: the server forgets it and deletes nothing. */
    async commitImportJournal(id: string): Promise<void> {
        const response = await this.authFetch('/api/import-journal/commit', {
            method: 'POST',
            body: JSON.stringify({ id }),
            headers: { 'content-type': 'application/json' },
        })
        if (!response.ok) throw await this.storageRequestError('commitImportJournal', response)
    }

    /**
     * The import was cancelled: the server deletes the asset objects only it
     * created and nothing else uses, and keeps the rest.
     */
    async rollbackImportJournal(id: string): Promise<{ removed: number, kept: number, tracked: boolean }> {
        const response = await this.authFetch('/api/import-journal/rollback', {
            method: 'POST',
            body: JSON.stringify({ id }),
            headers: { 'content-type': 'application/json' },
        })
        if (!response.ok) throw await this.storageRequestError('rollbackImportJournal', response)
        const data = await response.json()
        return {
            removed: Number(data?.removed) || 0,
            kept: Number(data?.kept) || 0,
            // The server lost the journal (restart, expiry): it deleted nothing.
            tracked: data?.unknown !== true,
        }
    }

    // ─── External asset store ───────────────────────────────────────────────
    async readExternalAsset(uri: string): Promise<Buffer> {
        const encoded = Buffer.from(uri, 'utf-8').toString('hex')
        const response = await this.authFetch(`/api/external-assets/content/${encoded}`, {
            headers: { 'cache-control': 'no-cache' },
        })
        if (!response.ok) {
            let message = `external asset read failed: ${response.status}`
            try { message = (await response.json())?.error ?? message } catch {}
            throw new Error(message)
        }
        return Buffer.from(await response.arrayBuffer())
    }

    async inspectAssetReferences(paths: string[]): Promise<Array<{
        path: string; status: 'exists' | 'missing' | 'error' | 'unsupported' | 'unknown';
        size: number | null; source?: string; code?: string; warning?: string; retryable?: boolean;
    }>> {
        if (!Array.isArray(paths) || paths.length > 128 || paths.some(path => typeof path !== 'string' || path.length > 2048)) {
            throw new Error('Expected up to 128 asset references')
        }
        const response = await this.authFetch('/api/assets/inspect', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths }),
        })
        if (!response.ok) throw new Error(`Asset inspection failed: HTTP ${response.status}`)
        const body = await response.json()
        if (!Array.isArray(body.results) || body.results.length !== paths.length) throw new Error('Invalid asset inspection response')
        return body.results
    }

    async externalAssetStatus(): Promise<ExternalAssetStatus> {
        const response = await this.authFetch('/api/external-assets/status')
        if (!response.ok) throw new Error(`external asset status failed: ${response.status}`)
        return await response.json()
    }

    async updateExternalAssetConfig(config: Partial<ExternalAssetConfig>): Promise<ExternalAssetStatus> {
        const response = await this.authFetch('/api/external-assets/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(config),
        })
        if (!response.ok) {
            const body = await response.json().catch(() => ({}))
            throw new Error(body.error || `external asset config failed: ${response.status}`)
        }
        return await response.json()
    }

    async scanExternalAssetMigration(providerId?: string): Promise<ExternalAssetMigrationJob> {
        const response = await this.authFetch('/api/external-assets/migrate/scan', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ providerId }),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `external asset migration scan failed: ${response.status}`)
        return body.job
    }

    async startAssetDiagnosis(options: { sampleLimit?: number, maxSampleBytes?: number } = {}): Promise<AssetDoctorJob> {
        const response = await this.authFetch('/api/external-assets/doctor/scan', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(options),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `asset diagnosis failed to start: ${response.status}`)
        return body.job
    }

    async listAssetDiagnosisJobs(): Promise<AssetDoctorJob[]> {
        const response = await this.authFetch('/api/external-assets/doctor/jobs')
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `asset diagnosis list failed: ${response.status}`)
        return body.jobs ?? []
    }

    async getAssetDiagnosisJob(jobId: string): Promise<AssetDoctorJob> {
        const response = await this.authFetch(`/api/external-assets/doctor/jobs/${encodeURIComponent(jobId)}`)
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `asset diagnosis status failed: ${response.status}`)
        return body.job
    }

    async repairAssetDiagnosis(jobId: string, issueIds?: string[]): Promise<{
        ok: boolean
        repair: NonNullable<AssetDoctorJob['repair']>
    }> {
        const response = await this.authFetch(`/api/external-assets/doctor/jobs/${encodeURIComponent(jobId)}/repair`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirmed: true, issueIds }),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `asset repair failed: ${response.status}`)
        return body
    }

    async migrateExternalAssets(providerId?: string): Promise<{ migrationId: string, job: ExternalAssetMigrationJob }> {
        const response = await this.authFetch('/api/external-assets/migrate/execute', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ providerId }),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `external asset migration failed: ${response.status}`)
        return body
    }

    async listExternalAssetMigrationJobs(limit = 20): Promise<ExternalAssetMigrationJob[]> {
        const response = await this.authFetch(`/api/external-assets/migrate/jobs?limit=${encodeURIComponent(limit)}`)
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `external asset migration jobs failed: ${response.status}`)
        return body.jobs ?? []
    }

    async getExternalAssetMigrationJob(jobId: string): Promise<ExternalAssetMigrationJob> {
        const response = await this.authFetch(`/api/external-assets/migrate/jobs/${encodeURIComponent(jobId)}`)
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `external asset migration job failed: ${response.status}`)
        return body.job
    }

    private async externalAssetMigrationAction(jobId: string, action: 'pause'|'resume'|'cancel'|'verify-staged'|'finalize'): Promise<Record<string, any>> {
        const response = await this.authFetch(`/api/external-assets/migrate/jobs/${encodeURIComponent(jobId)}/${action}`, {
            method: 'POST',
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `external asset migration ${action} failed: ${response.status}`)
        return body
    }

    async pauseExternalAssetMigration(jobId: string): Promise<ExternalAssetMigrationJob> {
        return (await this.externalAssetMigrationAction(jobId, 'pause')).job
    }

    async resumeExternalAssetMigration(jobId: string): Promise<ExternalAssetMigrationJob> {
        return (await this.externalAssetMigrationAction(jobId, 'resume')).job
    }

    async cancelExternalAssetMigration(jobId: string): Promise<ExternalAssetMigrationJob> {
        return (await this.externalAssetMigrationAction(jobId, 'cancel')).job
    }

    async verifyStagedExternalAssetMigration(jobId: string): Promise<ExternalAssetMigrationJob> {
        return (await this.externalAssetMigrationAction(jobId, 'verify-staged')).job
    }

    async finalizeExternalAssetMigration(jobId: string): Promise<Record<string, any>> {
        return await this.externalAssetMigrationAction(jobId, 'finalize')
    }

    async verifyExternalAssets(migrationId?: string): Promise<Record<string, any>> {
        const response = await this.authFetch('/api/external-assets/verify', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ migrationId, onlyUnverified: true }),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `external asset verification failed: ${response.status}`)
        return body
    }

    async purgeExternalAssetTrash(migrationId?: string): Promise<Record<string, any>> {
        const response = await this.authFetch('/api/external-assets/trash/purge', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ migrationId, userVerified: true }),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || `external asset trash purge failed: ${response.status}`)
        return body
    }

    // ── Lazy asset-reference manifests ────────────────────────────────────────
    async getAssetManifestPage(
        manifest: string | AssetManifestDescriptor,
        options: { offset?: number; limit?: number; search?: string } = {},
    ): Promise<AssetManifestPage> {
        const descriptor = typeof manifest === 'string' ? null : manifest
        let manifestId = typeof manifest === 'string' ? manifest : manifest.id
        const params = new URLSearchParams()
        if (options.offset != null) params.set('offset', String(options.offset))
        if (options.limit != null) params.set('limit', String(options.limit))
        if (options.search) params.set('search', options.search)
        // The server caches pages as immutable (content-addressed ids); the
        // format version in the URL keeps a newer client from reading a page
        // shape cached by an older one.
        if (descriptor?.version != null) params.set('v', String(descriptor.version))
        const query = params.toString()
        for (let attempt = 0; attempt < 2; attempt++) {
            const da = await this.authFetchGetWithFirstByteTimeout(`/api/asset-manifests/${encodeURIComponent(manifestId)}${query ? `?${query}` : ''}`)
            if (da.ok) return await da.json()
            if (da.status !== 404 || !descriptor?.ownerKind || !descriptor.ownerId || attempt > 0) {
                throw new Error(`asset manifest read error: ${da.status}`)
            }

            // Superseded manifest rows are pruned on activation. A 404 for a
            // descriptor that carries owner information means the client must
            // refresh the owner's live descriptor and retry once.
            const live = await this.getAssetManifestOwner(descriptor.ownerKind, descriptor.ownerId)
            if (!live) throw new Error('asset manifest owner is no longer live')
            Object.assign(descriptor, live)
            manifestId = live.id
        }
        throw new Error('asset manifest read retry exhausted')
    }

    async getAssetManifestOwner(ownerKind: string, ownerId: string): Promise<AssetManifestDescriptor | null> {
        const da = await this.authFetch(
            `/api/asset-manifests/owner/${encodeURIComponent(ownerKind)}/${encodeURIComponent(ownerId)}`,
        )
        if (da.status === 404) return null
        if (!da.ok) throw new Error(`asset manifest owner read error: ${da.status}`)
        return await da.json()
    }

    async getAllAssetManifestItems(manifest: AssetManifestDescriptor): Promise<AssetManifestTuple[]> {
        const pageSize = 500
        // Pages are fetched in parallel: sequential paging cost one RTT per
        // 500 assets (a 5,000-asset manifest = ~10 round trips), which is
        // what made warming the manifest cache slow over remote links.
        // getAssetManifestPage may refresh the descriptor in place when the
        // revision was superseded mid-flight; tuples from two revisions must
        // never mix, so any id change discards everything and restarts
        // against the fresh descriptor.
        for (let attempt = 0; attempt < 3; attempt++) {
            const requestedManifestId = manifest.id
            const count = manifest.count
            if (count <= 0) return []
            const pageCount = Math.ceil(count / pageSize)
            const pages = await Promise.all(Array.from({ length: pageCount }, (_, i) =>
                this.getAssetManifestPage(manifest, { offset: i * pageSize, limit: pageSize }),
            ))
            if (manifest.id !== requestedManifestId) continue
            const items = pages.flatMap((page) => page.items)
            if (items.length !== count) {
                throw new Error(`asset manifest count mismatch: expected ${count}, got ${items.length}`)
            }
            return items
        }
        throw new Error('asset manifest kept changing while loading; retry exhausted')
    }

    async resolveAssetManifestNames(
        owners: Array<{ kind?: string; ownerId?: string; manifestId?: string; fuzzy?: boolean }>,
        names: string[],
        maxDistance: number,
    ): Promise<AssetNameResolution> {
        const da = await this.authFetch('/api/asset-manifests/resolve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ owners, names, maxDistance }),
        })
        if (!da.ok) throw new Error(`asset manifest resolve error: ${da.status}`)
        const body = await da.json()
        // `fuzzy` lists the names only the fuzzy fallback matched (older
        // servers omit it: treat everything as exact, as before).
        return { resolved: body.resolved ?? {}, fuzzy: Array.isArray(body.fuzzy) ? body.fuzzy : [] }
    }

    async editAssetManifest(
        ownerKind: string,
        ownerId: string,
        expectedManifestId: string,
        operations: AssetManifestOperation[],
    ): Promise<AssetManifestDescriptor> {
        const da = await this.authFetch(
            `/api/asset-manifests/owner/${encodeURIComponent(ownerKind)}/${encodeURIComponent(ownerId)}`,
            {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ expectedManifestId, operations }),
            },
        )
        if (da.status === 409) {
            const body = await da.json().catch(() => ({}))
            const error = new ConflictError('Asset manifest revision conflict', '') as ConflictError & {
                current?: AssetManifestDescriptor
            }
            error.current = body?.current
            throw error
        }
        if (!da.ok) throw new Error(`asset manifest edit error: ${da.status}`)
        // The database revision the edit made (headers, so the descriptor
        // JSON, which goes into the database, stays as it was).
        const etag = da.headers.get('x-db-etag')
        const hash = da.headers.get('x-db-hash')
        this.lastManifestDb = etag && hash ? { etag, hash } : null
        return await da.json()
    }

    /** The database ETag and hash the last asset manifest edit left on the server. */
    lastManifestDb: { etag: string, hash: string } | null = null

    /** Hands the backup export to the browser's own download manager. */
    async downloadBackupExport(opts?: ExportBackupOptions): Promise<void> {
        const params = new URLSearchParams()
        if (opts?.target === 'upstream') params.set('target', 'upstream')
        if (opts?.mode === 'settings') params.set('mode', 'settings')
        if (opts?.moduleAssets === false) params.set('moduleAssets', '0')
        const query = params.toString()
        await this.startCookieDownload(query ? `/api/backup/export?${query}` : '/api/backup/export')
    }

    // A backup is streamed by the browser's download manager straight to disk
    // instead of relayed through this tab (whose memory Safari fills with the
    // whole file, and which non-secure origins route through a third-party
    // page). The GET authenticates with the session cookie, so refresh it
    // first. No x-session-id: registering a boot here would disturb the
    // writer lock.
    private async startCookieDownload(url: string): Promise<void> {
        const res = await fetch('/api/session', {
            method: 'POST',
            headers: { 'risu-auth': await this.createAuth() },
        })
        if (!res.ok) throw new Error(`session refresh failed: ${res.status}`)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = ''
        anchor.style.display = 'none'
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
    }

    // Key names + sizes only; values stay on the server until read per key.
    async getPluginStorageIndex(): Promise<PluginStorageIndex> {
        const da = await this.authFetch('/api/plugin-storage/index', { method: 'GET' })
        if (da.status < 200 || da.status >= 300) throw await this.storageRequestError('pluginStorageIndex', da)
        return await da.json()
    }

    // Streams every plugin-storage value (NDJSON `[key, json]` per line).
    async getPluginStorageAll(onEntry: (key: string, text: string) => void): Promise<void> {
        const da = await this.authFetch('/api/plugin-storage/all', { method: 'GET' })
        if (da.status < 200 || da.status >= 300) throw await this.storageRequestError('pluginStorageAll', da)
        const reader = da.body!.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split('\n')
            buffer = lines.pop()!
            for (const line of lines) {
                if (!line) continue
                const [key, text] = JSON.parse(line)
                onEntry(key, text)
            }
        }
        buffer += decoder.decode()
        if (buffer.trim()) {
            const [key, text] = JSON.parse(buffer)
            onEntry(key, text)
        }
    }

    async settingsBackupEstimate(): Promise<SettingsBackupEstimate> {
        const da = await this.authFetch('/api/backup/export/settings-estimate')
        if (da.status < 200 || da.status >= 300) throw `settings estimate error: ${da.status}`
        return await da.json()
    }

    async prepareImport(size: number): Promise<void> {
        const da = await this.authFetch('/api/backup/import/prepare', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ size }),
        })
        if (da.status === 409) throw new Error('Another import is already in progress')
        if (da.status === 413) throw new Error('Backup file is too large')
        if (da.status === 507) {
            const body = await da.json().catch(() => ({}))
            const avail = body.available != null ? ` (available: ${Math.round(body.available / 1024 / 1024)} MB)` : ''
            throw new Error(`Insufficient disk space${avail}`)
        }
        if (da.status < 200 || da.status >= 300) throw new Error(`backup prepare error: ${da.status}`)
    }

    async importBackup(
        file: Blob,
        onProgress?: (loaded: number, total: number) => void
    ): Promise<BackupImportResult> {
        await this.prepareImport(file.size)
        const authHeader = await this.createAuth()

        return await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest()
            xhr.open('POST', '/api/backup/import')
            xhr.setRequestHeader('content-type', 'application/x-risu-backup')
            xhr.setRequestHeader('risu-auth', authHeader)
            xhr.setRequestHeader('x-session-id', NodeStorage.sessionId)
            if (isUserActive()) xhr.setRequestHeader('x-user-active', '1')
            setXhrBuildIdHeader(xhr)
            // Opt into NDJSON streaming so the server keeps the response socket
            // alive during long post-upload work — prevents reverse-proxy 502s.
            xhr.setRequestHeader('accept', 'application/x-ndjson')

            let uploadComplete = false
            xhr.upload.onprogress = (event) => {
                if (event.lengthComputable) {
                    onProgress?.(event.loaded, event.total)
                }
            }
            xhr.upload.onload = () => { uploadComplete = true }

            let parsedIndex = 0
            let leftover = ''
            let result: BackupImportResult | null = null
            let serverErrorMsg: string | null = null
            let serverErrorCode: string | null = null

            const drainNdjson = () => {
                const text = xhr.responseText
                if (text.length <= parsedIndex) return
                leftover += text.slice(parsedIndex)
                parsedIndex = text.length
                const lines = leftover.split('\n')
                leftover = lines.pop() ?? ''
                for (const line of lines) {
                    if (!line) continue
                    let msg: any
                    try { msg = JSON.parse(line) } catch { continue }
                    if (msg.type === 'progress' && uploadComplete) {
                        // After upload finishes, surface server-side processing
                        // progress through the same callback for UI continuity.
                        onProgress?.(msg.bytes, msg.totalBytes)
                    } else if (msg.type === 'done') {
                        result = msg
                    } else if (msg.type === 'error') {
                        serverErrorMsg = typeof msg.message === 'string' ? msg.message : 'backup import failed'
                        serverErrorCode = typeof msg.code === 'string' ? msg.code : null
                    }
                    // Ignore 'heartbeat' and unknown event types.
                }
            }

            xhr.onprogress = drainNdjson
            xhr.onerror = () => reject(new Error('backup import request failed'))
            xhr.onload = () => {
                const staleFor = readStaleBuildRefusalXhr(xhr)
                if (staleFor !== null) {
                    reportStaleBuild(staleFor)
                    reject(new StaleBuildError(staleFor))
                    return
                }
                if (xhr.status < 200 || xhr.status >= 300) {
                    let msg = `backup import error: ${xhr.status}`
                    try {
                        const body = JSON.parse(xhr.responseText)
                        if (body?.error) msg = String(body.error)
                    } catch {}
                    reject(new Error(msg))
                    return
                }
                drainNdjson()
                if (serverErrorMsg) reject(new BackupImportError(serverErrorMsg, serverErrorCode))
                else if (result) resolve(result)
                else reject(new Error('backup import: no result received'))
            }

            xhr.send(file)
        })
    }

    // ── Server-side backup ─────────────────────────────────────────────────────

    async saveServerBackup(
        onProgress?: (current: number, total: number, bytes: number, totalBytes: number) => void
    ): Promise<{ok: boolean, filename: string, size: number, dir?: string}> {
        const da = await this.authFetch('/api/backup/server/save', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-session-id': NodeStorage.sessionId,
            },
        })
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({}))
            throw new Error(body.error || `server backup save error: ${da.status}`)
        }

        const reader = da.body!.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let result: {ok: boolean, filename: string, size: number, dir?: string} | null = null

        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split('\n')
            buffer = lines.pop()!
            for (const line of lines) {
                if (!line) continue
                const msg = JSON.parse(line)
                if (msg.type === 'progress') {
                    onProgress?.(msg.current, msg.total, msg.bytes, msg.totalBytes)
                } else if (msg.type === 'done') {
                    result = msg
                } else if (msg.type === 'error') {
                    throw new Error(msg.message)
                }
            }
        }
        if (!result) throw new Error('Server backup: no result received')
        return result
    }

    async listServerBackups(): Promise<{backups: Array<{filename: string, size: number, createdAt: number}>}> {
        const da = await this.authFetch('/api/backup/server/list')
        if (da.status < 200 || da.status >= 300) throw new Error(`server backup list error: ${da.status}`)
        return da.json()
    }

    async restoreServerBackup(
        filename: string,
        onProgress?: (bytes: number, totalBytes: number) => void
    ): Promise<BackupImportResult> {
        const da = await this.authFetch('/api/backup/server/restore', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-session-id': NodeStorage.sessionId,
            },
            body: JSON.stringify({ filename }),
        })
        if (da.status === 404) throw new Error('Backup file not found')
        if (da.status === 409) throw new Error('Another import is already in progress')
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({}))
            throw new Error(body.error || `server backup restore error: ${da.status}`)
        }

        const reader = da.body!.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let result: BackupImportResult | null = null

        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split('\n')
            buffer = lines.pop()!
            for (const line of lines) {
                if (!line) continue
                const msg = JSON.parse(line)
                if (msg.type === 'progress') {
                    onProgress?.(msg.bytes, msg.totalBytes)
                } else if (msg.type === 'done') {
                    result = msg
                } else if (msg.type === 'error') {
                    throw new Error(msg.message)
                }
            }
        }
        if (!result) throw new Error('Server backup restore: no result received')
        return result
    }

    async deleteServerBackup(filename: string): Promise<void> {
        const da = await this.authFetch(`/api/backup/server/${encodeURIComponent(filename)}`, {
            method: 'DELETE',
        })
        if (da.status === 404) throw new Error('Backup file not found')
        if (da.status < 200 || da.status >= 300) throw new Error(`server backup delete error: ${da.status}`)
    }

    async downloadServerBackup(filename: string): Promise<void> {
        await this.startCookieDownload(`/api/backup/server/download/${encodeURIComponent(filename)}`)
    }

    // ── RisuAI account import ───────────────────────────────────────────────

    private async risuAccountRequest<T>(urlPath: string, init: RequestInit = {}): Promise<T> {
        // At boot this is the first request, and the login prompt it may
        // show must not count against the time limit below. Later checks
        // (session init) stay inside it.
        if (!this.authChecked) await this.checkAuth()
        // These calls answer at once (the work runs in the background). One
        // whose answer, headers or body, is not complete in time is dropped,
        // so the next status poll still runs on a dropped phone link. Raced
        // as well as aborted: the auth pre-flight fetches do not carry the
        // signal.
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                controller.abort()
                reject(new DOMException(`No complete answer within ${RISU_ACCOUNT_REQUEST_TIMEOUT_MS}ms`, 'AbortError'))
            }, RISU_ACCOUNT_REQUEST_TIMEOUT_MS)
        })
        timeout.catch(() => {})
        try {
            const da = await Promise.race([this.authFetch(urlPath, { ...init, signal: controller.signal }), timeout])
            const ok = da.status >= 200 && da.status < 300
            // A success body that is cut off must fail, not read as an empty
            // answer; only an error answer may lack a JSON body.
            const body = await Promise.race([ok ? da.json() : da.json().catch(() => ({})), timeout])
            if (!ok) {
                throw new RisuAccountImportError(body.error || `RisuAI account import error: ${da.status}`, body.code ?? null, da.status)
            }
            return body as T
        } finally {
            clearTimeout(timer)
        }
    }

    private postRisuAccount<T>(action: string, body: unknown = {}): Promise<T> {
        return this.risuAccountRequest<T>(`/api/risu-account/${action}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
    }

    getRisuAccountImportConfig(): Promise<{ loginUrl: string, loginOrigin: string }> {
        return this.risuAccountRequest('/api/risu-account/config')
    }

    getRisuAccountImportStatus(): Promise<RisuAccountImportStatus> {
        return this.risuAccountRequest('/api/risu-account/status')
    }

    /** Starts reading the account database; poll the status for the summary. */
    async prepareRisuAccountImport(token: string, id: string): Promise<void> {
        await this.postRisuAccount('prepare', { token, id })
    }

    async startRisuAccountDownload(): Promise<void> {
        await this.postRisuAccount('download')
    }

    async cancelRisuAccountImport(): Promise<void> {
        await this.postRisuAccount('cancel')
    }

    /** Applies a download that has missing items; poll the status for the outcome. */
    async applyRisuAccountImport(): Promise<void> {
        await this.postRisuAccount('apply')
    }

    // ── Chat content (runtime lazy load) ────────────────────────────────────

    async fetchChatContent(chaId: string, chatIndex: number, chatId: string): Promise<any | null> {
        const da = await this.authFetchGetWithFirstByteTimeout(`/api/chat-content/${encodeURIComponent(chaId)}/${chatIndex}`, {
            headers: { 'x-chat-id': chatId },
        })
        if (da.status === 404) return null
        if (da.status < 200 || da.status >= 300) throw new Error(`fetchChatContent error: ${da.status}`)
        const etag = da.headers.get('x-chat-etag') || da.headers.get('etag')
        const buffer = new Uint8Array(await da.arrayBuffer())
        const chat = normalizeChat(await decodeRisuSave(buffer))
        if (etag) this.chatEtags.set(this.chatEtagKey(chaId, chatId), etag)
        this.rememberChatBase(chaId, chatId, chat.message)
        return chat
    }

    /**
     * Read a chat body without adopting it: no ETag is recorded (nor any delta
     * base or local copy, which live in chatDeltaSync), so a read-only view
     * such as the branch graph never changes what a later save of that chat
     * is checked against.
     */
    async peekChatContent(chaId: string, chatIndex: number, chatId: string, signal?: AbortSignal): Promise<any | null> {
        const da = await this.authFetchGetWithFirstByteTimeout(`/api/chat-content/${encodeURIComponent(chaId)}/${chatIndex}`, {
            headers: { 'x-chat-id': chatId },
            signal,
        })
        if (da.status === 404) return null
        if (da.status < 200 || da.status >= 300) throw new Error(`peekChatContent error: ${da.status}`)
        return normalizeChat(await decodeRisuSave(new Uint8Array(await da.arrayBuffer())))
    }

    /**
     * Chat delta sync (see server `sendChatContent`): with a base, the server
     * answers with only the messages after it when the prefix verifies —
     * `deltaBase` is then set and `chat.message` holds just the rest.
     */
    async fetchChatContentDelta(chaId: string, chatIndex: number, chatId: string, base: { count: number, fp: string } | null): Promise<{ chat: any, deltaBase: number | null } | null> {
        const headers: Record<string, string> = { 'x-chat-id': chatId }
        if (base) {
            headers['x-chat-base-count'] = String(base.count)
            headers['x-chat-base-fp'] = base.fp
        }
        const da = await this.authFetchGetWithFirstByteTimeout(`/api/chat-content/${encodeURIComponent(chaId)}/${chatIndex}`, { headers })
        if (da.status === 404) return null
        if (da.status < 200 || da.status >= 300) throw new Error(`fetchChatContent error: ${da.status}`)
        const deltaHeader = da.headers.get('x-chat-delta-base')
        const deltaBase = deltaHeader !== null && base && Number(deltaHeader) === base.count ? base.count : null
        // x-chat-etag versions the whole chat even when the body is a delta;
        // the plain ETag hashes the bytes sent, so it only stands in for a
        // whole body. Later saves send this as their precondition.
        const etag = da.headers.get('x-chat-etag') || (deltaHeader === null ? da.headers.get('etag') : null)
        const buffer = new Uint8Array(await da.arrayBuffer())
        const chat = normalizeChat(await decodeRisuSave(buffer))
        if (etag) this.chatEtags.set(this.chatEtagKey(chaId, chatId), etag)
        return { chat, deltaBase }
    }

    /**
     * Save a chat, optionally as a delta: `base` names the prefix the server
     * already holds and `chat.message` carries only the messages after it.
     * The body is gzipped when the browser can. Returns 'base-mismatch' when
     * the server could not verify the prefix (the caller then saves in full).
     *
     * A delta is only a smaller way to send an ordinary update, so it carries
     * the same chat ETag precondition. Any conflict on it is answered with
     * 'base-mismatch' too: the full save that follows goes through
     * saveChatContent, which alone decides whether a changed or missing
     * server copy may be overwritten (saveOverConflict).
     */
    async saveChatContentDelta(
        chaId: string,
        chatIndex: number,
        chatId: string,
        chat: any,
        base: { count: number, fp: string } | null,
        intent: ChatSaveIntent = 'update',
        options: ChatSaveOptions = {},
    ): Promise<'ok' | 'base-mismatch'> {
        if (!base) {
            await this.saveChatContent(chaId, chatIndex, chatId, chat, intent, options)
            return 'ok'
        }
        const encoded = encodeRisuSaveLegacy(chat)
        const key = this.chatEtagKey(chaId, chatId)
        return this.runChatOperation(key, async () => {
            // Without a version to check against there is nothing a delta
            // can safely build on; the full save establishes one.
            if (intent !== 'update' || !this.chatEtags.has(key)) return 'base-mismatch'
            try {
                await this.saveEncodedChatContent(chaId, chatIndex, chatId, encoded, 'update', base)
                return 'ok'
            } catch (error) {
                // A chat generating elsewhere frees up shortly; retry later.
                if (!(error instanceof ConflictError) || error.code === 'CHAT_BUSY') throw error
                return 'base-mismatch'
            }
        })
    }

    async saveChatContent(
        chaId: string,
        chatIndex: number,
        chatId: string,
        chat: any,
        intent: ChatSaveIntent = 'update',
        options: ChatSaveOptions = {},
    ): Promise<void> {
        // Capture this call's snapshot now; recovery and the background saver
        // can both write the same chat. Serialize only that chat's requests so
        // each uses the preceding acknowledgement, not a shared stale ETag.
        const encoded = encodeRisuSaveLegacy(chat)
        const snapshot = { message: [...(chat?.message ?? [])] }
        return this.runChatOperation(this.chatEtagKey(chaId, chatId), async () => {
            try {
                await this.saveEncodedChatContent(chaId, chatIndex, chatId, encoded, intent)
                this.rememberChatBase(chaId, chatId, snapshot.message)
            } catch (error) {
                // A chat generating elsewhere frees up shortly; retry later.
                if (!(error instanceof ConflictError) || error.code === 'CHAT_BUSY') throw error
                await this.saveOverConflict(chaId, chatIndex, chatId, chat, encoded, snapshot, error, options)
            }
        })
    }

    /**
     * The server copy changed or vanished since this device loaded it. Save
     * anyway (see chatConflict.ts): a vanished chat is written back, and a
     * changed one is overwritten once nothing only the server has would be
     * lost — directly when this copy holds every server message, otherwise
     * after the server copy is kept as its own chat.
     */
    private async saveOverConflict(
        chaId: string,
        chatIndex: number,
        chatId: string,
        chat: any,
        encoded: ReturnType<typeof encodeRisuSaveLegacy>,
        local: { message: any[] },
        conflict: ConflictError,
        options: ChatSaveOptions,
    ): Promise<void> {
        // The messages this save started from, if known at the ETag it was
        // checked against; fetching the server copy below replaces them.
        const key = this.chatEtagKey(chaId, chatId)
        const known = this.chatBases.get(key)
        const base = known && known.etag === this.chatEtags.get(key) ? known.entries : null
        let current: any
        try {
            current = await this.fetchChatContent(chaId, chatIndex, chatId)
        } catch {
            // Without the server copy nothing can be judged safe to overwrite;
            // report the conflict and let the next save try again.
            throw conflict
        }
        if (!current) {
            console.warn(`[Save] chat ${chaId}/${chatId} is gone from the server; saving it back`)
            this.chatEtags.delete(this.chatEtagKey(chaId, chatId))
            await this.saveEncodedChatContent(chaId, chatIndex, chatId, encoded, 'create')
            return
        }
        if (!chatHoldsAllMessages(local, current)) {
            // Both sides' messages, merged by id, instead of a copy of the
            // server's (chatMerge.ts). The chat on screen takes the merge
            // first, so a later save carries the other device's messages too.
            const merged = base && options.applyMerged ? mergeChatMessages(base, local.message, current.message ?? []) : null
            if (merged) {
                if (!options.applyMerged!(merged, local.message)) {
                    throw new ConflictError('A reply is being written into this chat; merging once it ends', '', 'CHAT_BUSY')
                }
                console.warn(`[Save] chat ${chaId}/${chatId} changed on another device; merged both by message id`)
                await this.saveEncodedChatContent(chaId, chatIndex, chatId, encodeRisuSaveLegacy({ ...chat, message: merged }), 'update')
                this.rememberChatBase(chaId, chatId, merged)
                return
            }
            if (!options.preserveServerCopy) throw conflict
            await options.preserveServerCopy(current)
        }
        console.warn(`[Save] chat ${chaId}/${chatId} changed on another device; saving this device's copy over it`)
        // fetchChatContent cached the server's ETag, so this is still a
        // conditional write: a third write in between conflicts again.
        await this.saveEncodedChatContent(chaId, chatIndex, chatId, encoded, 'update')
        this.rememberChatBase(chaId, chatId, local.message)
    }

    private async saveEncodedChatContent(
        chaId: string,
        chatIndex: number,
        chatId: string,
        encoded: ReturnType<typeof encodeRisuSaveLegacy>,
        intent: ChatSaveIntent,
        deltaBase: { count: number, fp: string } | null = null,
    ): Promise<void> {
        const headers: Record<string, string> = {
            'content-type': 'application/octet-stream',
            'x-chat-id': chatId,
        }
        if (deltaBase) {
            headers['x-chat-base-count'] = String(deltaBase.count)
            headers['x-chat-base-fp'] = deltaBase.fp
        }
        const etagKey = this.chatEtagKey(chaId, chatId)
        let baselineEtag = this.chatEtags.get(etagKey)
        // May be downgraded to 'create' below when the server turns out to
        // hold no body for this chat.
        let effectiveIntent = intent
        if (intent === 'update' && !baselineEtag) {
            const current = await this.fetchChatContent(chaId, chatIndex, chatId)
            if (!current) {
                // Defensive: an 'update' whose body is missing server-side used
                // to be refused outright, which stranded the edits in the tab
                // and lost them on close. There is nothing to overwrite, so
                // write the chat back instead. 'if-none-match' keeps that safe
                // — a peer that creates this chat first still wins with a 409.
                console.warn(`[Save] chat ${chaId}/${chatId} has no body on the server; saving it as a new chat`)
                effectiveIntent = 'create'
            } else {
                baselineEtag = this.chatEtags.get(etagKey)
                if (!baselineEtag) {
                    throw new ConflictError('Could not establish a safe chat save baseline', '')
                }
            }
        }
        if (effectiveIntent === 'create') headers['if-none-match'] = '*'
        else if (baselineEtag) headers['x-if-match'] = baselineEtag
        const gzipped = await gzipForUpload(encoded)
        if (gzipped) headers['content-encoding'] = 'gzip'
        const body = gzipped ?? encoded
        const da = await this.authFetchForSave(`/api/chat-content/${encodeURIComponent(chaId)}/${chatIndex}`, {
            method: 'POST',
            headers,
            body: body as BodyInit,
        }, body.byteLength)
        if (da.status === 409) {
            const data = await da.json().catch((error) => {
                if (isRequestTimeout(error)) throw error
                return {}
            })
            throw new ConflictError(data.error || 'Chat changed on another device', data.currentEtag || '', data.code)
        }
        if (da.status < 200 || da.status >= 300) throw new Error(`saveChatContent error: ${da.status}`)
        const data = await da.json().catch((error) => {
            if (isRequestTimeout(error)) throw error
            return {}
        })
        const nextEtag = data.etag || da.headers.get('etag')
        if (nextEtag) this.chatEtags.set(etagKey, nextEtag)
    }

    // ── Character archive (deactivate / activate) — see src/ts/characterArchive.ts ──

    /** Server writes + verifies the payload; returns the stub to keep in the database. */
    async archiveCharacter(chaId: string, arg: { acceptLostChats?: boolean } = {}): Promise<any> {
        const da = await this.authFetch(`/api/characters/${encodeURIComponent(chaId)}/archive`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ acceptLostChats: arg.acceptLostChats === true }),
        })
        const body = await da.json().catch(() => ({})) as { ok?: boolean; stub?: any; error?: string; code?: string; chats?: string[] }
        if (da.status < 200 || da.status >= 300 || !body?.stub) {
            throw new CharacterArchiveError(body?.code ?? `HTTP_${da.status}`, body?.error ?? `archive error: ${da.status}`, body?.chats)
        }
        return body.stub
    }

    /**
     * Archive rows for many characters in one request. Throws only when the
     * request as a whole fails; each character's outcome is in its result.
     */
    async archiveCharacters(chaIds: string[], arg: { acceptLostChats?: boolean } = {}): Promise<ArchiveBatchResult[]> {
        const da = await this.authFetch('/api/characters/archive-batch', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ chaIds, acceptLostChats: arg.acceptLostChats === true }),
        })
        const body = await da.json().catch(() => ({})) as { ok?: boolean; results?: ArchiveBatchResult[]; error?: string; code?: string }
        if (da.status < 200 || da.status >= 300 || !Array.isArray(body?.results)) {
            throw new CharacterArchiveError(body?.code ?? `HTTP_${da.status}`, body?.error ?? `archive error: ${da.status}`)
        }
        return body.results
    }

    /** Server registers the chats and returns the client-view character (stub chats, manifest descriptor). */
    async activateCharacter(chaId: string, archivedAt?: number): Promise<any> {
        const da = await this.authFetch(`/api/characters/${encodeURIComponent(chaId)}/activate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ archivedAt }),
        })
        const body = await da.json().catch(() => ({})) as { ok?: boolean; character?: any; error?: string; code?: string }
        if (da.status < 200 || da.status >= 300 || !body?.character) {
            throw new CharacterArchiveError(body?.code ?? `HTTP_${da.status}`, body?.error ?? `activate error: ${da.status}`)
        }
        return body.character
    }

    /** Permanently delete every archive row of a deactivated character (the caller drops the stub). */
    async deleteArchivedCharacter(chaId: string): Promise<void> {
        const da = await this.authFetch(`/api/characters/${encodeURIComponent(chaId)}/archive`, { method: 'DELETE' })
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({})) as { error?: string; code?: string }
            throw new CharacterArchiveError(body?.code ?? `HTTP_${da.status}`, body?.error ?? `archive delete error: ${da.status}`)
        }
    }

    /** Server-side inlay reference scan over every chat body (lazy-loaded and deactivated ones included). */
    async fetchInlayReferences(): Promise<{ scannedAt: number; totalMessages: number; refCounts: Record<string, number> }> {
        const da = await this.authFetch('/api/inlays/references')
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({})) as { error?: string }
            throw new Error(body?.error ?? `inlay reference scan error: ${da.status}`)
        }
        return await da.json()
    }

    /** Input word rank counted on the server (server/node/input-word-rank.cjs); null when the chat or bot is gone. */
    async rankInputWords(request: InputWordRankRequest, signal?: AbortSignal): Promise<InputWordRankResult | null> {
        const da = await this.authFetch('/api/input-word-rank', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(request),
            signal,
        })
        if (da.status === 404) return null
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({})) as { error?: string }
            throw new Error(body?.error ?? `input word rank error: ${da.status}`)
        }
        return await da.json()
    }

    /** Every deactivated character as a full legacy record (partial backup). */
    async fetchArchivedCharactersInline(): Promise<any[]> {
        const da = await this.authFetch('/api/characters/archived/inline')
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({})) as { error?: string; code?: string }
            throw new CharacterArchiveError(body?.code ?? `HTTP_${da.status}`, body?.error ?? `archived inline error: ${da.status}`)
        }
        const decoded = await decodeRisuSave(new Uint8Array(await da.arrayBuffer())) as { characters?: any[] }
        return Array.isArray(decoded?.characters) ? decoded.characters : []
    }

    /**
     * Store modules nothing uses (module-cold-store.cjs). The server takes
     * their bodies out itself; `published` is that change, for this page to
     * land like another device's patch (null when nothing was stored).
     */
    async storeColdModules(ids: string[]): Promise<{ results: ColdModuleResult[]; published: ServerDbPatch | null }> {
        const da = await this.authFetch('/api/modules/cold', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ids }),
        })
        const body = await da.json().catch(() => ({})) as { results?: ColdModuleResult[]; published?: ServerDbPatch | null; error?: string }
        if (da.status < 200 || da.status >= 300 || !Array.isArray(body?.results)) {
            throw new Error(body?.error ?? `module store error: ${da.status}`)
        }
        return { results: body.results, published: body.published ?? null }
    }

    /** Bodies of stored modules by their rows; `missing` when a row is gone. */
    async readColdModuleBodies(refs: { id: string; archivedAt: number }[]): Promise<ColdModuleBody[]> {
        const da = await this.authFetch('/api/modules/cold-bodies', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ refs }),
        })
        const body = await da.json().catch(() => ({})) as { bodies?: ColdModuleBody[]; error?: string }
        if (da.status < 200 || da.status >= 300 || !Array.isArray(body?.bodies)) {
            throw new Error(body?.error ?? `module body error: ${da.status}`)
        }
        return body.bodies
    }

    // ── Save-folder migration ─────────────────────────────────────────────────

    async scanSaveFolder(folderPath?: string): Promise<{count: number, totalSize: number, hasDatabase: boolean}> {
        const da = await this.authFetch('/api/migrate/save-folder/scan', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: folderPath }),
        })
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({}))
            throw new Error(body.error || `scan error: ${da.status}`)
        }
        return da.json()
    }

    async executeSaveFolderImport(folderPath?: string): Promise<{ok: boolean, imported: number}> {
        const da = await this.authFetch('/api/migrate/save-folder/execute', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: folderPath }),
        })
        if (da.status === 409) throw new Error('Another import is already in progress')
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({}))
            throw new Error(body.error || `import error: ${da.status}`)
        }
        return da.json()
    }

    async uploadSaveFolderZip(
        file: Blob,
        onProgress?: (loaded: number, total: number) => void
    ): Promise<{ok: boolean, imported: number}> {
        const authHeader = await this.createAuth()

        return await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest()
            xhr.open('POST', '/api/migrate/save-folder/upload')
            xhr.setRequestHeader('content-type', 'application/zip')
            xhr.setRequestHeader('risu-auth', authHeader)
            xhr.setRequestHeader('x-session-id', NodeStorage.sessionId)
            if (isUserActive()) xhr.setRequestHeader('x-user-active', '1')
            setXhrBuildIdHeader(xhr)

            xhr.upload.onprogress = (event) => {
                if (event.lengthComputable) {
                    onProgress?.(event.loaded, event.total)
                }
            }

            xhr.onerror = () => reject(new Error('zip upload failed'))
            xhr.onload = () => {
                const staleFor = readStaleBuildRefusalXhr(xhr)
                if (staleFor !== null) {
                    reportStaleBuild(staleFor)
                    reject(new StaleBuildError(staleFor))
                    return
                }
                if (xhr.status < 200 || xhr.status >= 300) {
                    let msg = `zip import error: ${xhr.status}`
                    try { msg = JSON.parse(xhr.responseText).error || msg } catch {}
                    reject(new Error(msg))
                    return
                }
                try {
                    resolve(JSON.parse(xhr.responseText))
                } catch (error) {
                    reject(error)
                }
            }

            xhr.send(file)
        })
    }

    async scanCleanup(): Promise<{count: number, totalSize: number}> {
        const da = await this.authFetch('/api/migrate/save-folder/cleanup/scan', {
            method: 'POST',
        })
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({}))
            throw new Error(body.error || `cleanup scan error: ${da.status}`)
        }
        return da.json()
    }

    async executeCleanup(): Promise<{ok: boolean, removed: number, freedBytes: number}> {
        const da = await this.authFetch('/api/migrate/save-folder/cleanup/execute', {
            method: 'POST',
        })
        if (da.status < 200 || da.status >= 300) {
            const body = await da.json().catch(() => ({}))
            throw new Error(body.error || `cleanup error: ${da.status}`)
        }
        return da.json()
    }

}

async function digestPassword(message:string) {
    return await authRequest('/api/crypto', {
        body: JSON.stringify({
            data: message
        }),
        headers: {
            'content-type': 'application/json'
        },
        method: "POST"
    }, async (res) => {
        if(res.status < 200 || res.status >= 300){
            throw new Error(`Password hashing failed (${res.status})`)
        }
        return await res.text()
    })
}

/** One module's outcome in /api/modules/cold. */
export type ColdModuleResult =
    | { id: string; ok: true; marker: { archivedAt: number; bytes: number } }
    | { id: string; ok: false; code: string; error?: string }

export type ColdModuleBody =
    | { id: string; archivedAt: number; body: Record<string, unknown> }
    | { id: string; archivedAt: number; missing: true }

/** A change the server made to the database itself, published as a db-patch. */
export interface ServerDbPatch {
    prevHash: string
    nextHash: string
    etag: string
    prevEtag?: string
    ops: any[]
}

/** Failure reported by the character archive endpoints; `code` is the server's error code. */
/** One character's outcome in /api/characters/archive-batch. */
export type ArchiveBatchResult =
    | { chaId: string; ok: true; stub: any }
    | { chaId: string; ok: false; code: string; error: string; chats?: string[] }

export class CharacterArchiveError extends Error {
    code: string
    /** Names of the chats the failure is about (ARCHIVE_CHATS_UNAVAILABLE). */
    chats: string[]
    constructor(code: string, message: string, chats: string[] = []) {
        super(message)
        this.name = 'CharacterArchiveError'
        this.code = code
        this.chats = Array.isArray(chats) ? chats : []
    }
}

// Chat bodies are text-heavy (Korean prose is ~3 bytes a character), so the
// upload shrinks several-fold; small bodies are not worth the round trip
// through the stream. The server's express.raw() inflates Content-Encoding
// gzip transparently, and old servers never see this header from old code.
const GZIP_MIN_BYTES = 8 * 1024

async function gzipForUpload(bytes: Uint8Array): Promise<Uint8Array | null> {
    if (!bytes || bytes.byteLength < GZIP_MIN_BYTES || typeof CompressionStream === 'undefined') return null
    try {
        const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'))
        return new Uint8Array(await new Response(stream).arrayBuffer())
    } catch {
        return null
    }
}
