const express = require('express');
const app = express();
const http = require('http');
const https = require('https');
const path = require('path');
const net = require('net');
const compression = require('compression');
const { messageFingerprints, prefixFingerprint } = require('./chatFingerprint.cjs');
const htmlparser = require('node-html-parser');
const { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, statSync } = require('fs');
const fs = require('fs/promises')
const nodeCrypto = require('crypto')
const zlib = require('zlib')
const rateLimit = require('express-rate-limit')
const { WebSocketServer } = require('ws')
const Vips = require('wasm-vips')
let _vipsPromise = null
const getVips = () => {
    if (!_vipsPromise) {
        _vipsPromise = Vips().catch(err => {
            _vipsPromise = null
            throw err
        })
    }
    return _vipsPromise
}

// Offline absorbers replace database.bin atomically after a long verified copy.
// Refuse to boot while that process is alive, otherwise a stale in-memory
// server can publish its pre-import cache afterward and silently undo the merge.
const offlineImportLockPath = path.join(process.cwd(), 'save', '.offline-import.lock');
if (existsSync(offlineImportLockPath)) {
    let lock = null;
    try { lock = JSON.parse(readFileSync(offlineImportLockPath, 'utf8')); } catch { /* stale malformed lock */ }
    let active = false;
    if (Number.isSafeInteger(Number(lock?.pid)) && Number(lock.pid) > 0) {
        try {
            process.kill(Number(lock.pid), 0);
            active = true;
        } catch (error) {
            active = error?.code === 'EPERM';
        }
    }
    if (active) {
        throw new Error(`PocketRisu cannot start during offline data import (PID ${lock.pid})`);
    }
    try { unlinkSync(offlineImportLockPath); } catch { /* another process cleared it */ }
}

const { kvGet, kvSet, kvDel, kvList, kvListExactPrefix, kvExists,
        kvDelPrefix, kvListWithSizes, kvPrefixStats, kvIterateWithSizes, kvStoredSize, kvSummarizePrefixes,
        kvSize, kvGetUpdatedAt, kvCopyValue, clearEntities, checkpointWal,
        gcChunks, reclaimableChunkBytes, isDbBlobChunked, snapshotFootprints, isChunkedAs, dbBlob, db: sqliteDb } = require('./db.cjs');
const {
    addLogBatch, queryLogs, clearLogs, countLogs,
    logger, installProcessHandlers, expressErrorMiddleware,
} = require('./logs.cjs');
const { createRequestLogs } = require('./request-logs.cjs');
const { createGeminiRelayDefaults } = require('./gemini-relay-defaults.cjs');
const { forwardRealmSearch } = require('./realmRelay.cjs');
const { cacheFileName, createThumbnailCache } = require('./thumbnail-cache.cjs');
const { validateInspectionBatch, inspectAssetReferences } = require('./plugin-asset-inspection.cjs');
const {
    SNAPSHOT_INTERVAL_DEFAULT_MS,
    SNAPSHOT_INTERVAL_OPTIONS_MS,
    isAllowedSnapshotInterval,
    latestSnapshotTimestamp,
    parseConfiguredSnapshotInterval,
    parseSnapshotIntervalOverride,
    selectSnapshotsToTrim,
} = require('./snapshot-policy.cjs');
const {
    createAndroidSafProvider,
    createExternalAssetService,
    createFilesystemProvider,
    createHttpProvider,
    externalAssetProviderFingerprint,
    isExternalAssetUri,
    makeExternalAssetUri,
    parseExternalAssetUri,
    sha256: sha256Hex,
} = require('./external-assets.cjs');
const { createSqliteManifestStore } = require('./external-asset-manifest-store.cjs');
const {
    collectEmbeddedAssetReferenceCounts,
    collectExternalAssetReferences,
    rewriteExternalAssetReferences,
} = require('./external-asset-references.cjs');
const { createImportAssetJournal, isImportId } = require('./import-asset-journal.cjs');
// Which asset objects each cancellable client import created, so a cancel
// deletes exactly those and nothing another writer relies on.
const importAssetJournal = createImportAssetJournal();
const { StagingStopped, newStagingNonce, stageImportFilePath, refuseWholeFile } = require('./import-staging.cjs');
const { diagnoseAssetReferences } = require('./asset-doctor.cjs');
const { createExternalAssetMigrationJournal } = require('./external-asset-migration-journal.cjs');
const { verifyStagedMigration } = require('./external-asset-staged-verifier.cjs');
// The test-mode audits' reference; /api/patch applies with applyValidatedPatch.
const { applyPatch } = require('fast-json-patch');
const { decodeRisuSave, encodeRisuSaveLegacyBuffer, calculateHash, normalizeJSON, normalizeForwardHeaders, hasRemoteBlocks, hasSplitChatBlocks } = require('./utils.cjs');
const { computeChatEtag } = require('./chat-content-etag.cjs');
const { createPendingChatPayloads } = require('./pending-chat-payloads.cjs');
const pendingChatPayloads = createPendingChatPayloads({ kvGet, kvSet, kvDel, kvList: kvListExactPrefix, kvExists });
const { COLD_PREFIX, createModuleColdStore, findDanglingColdModules, patchTouchesModules } = require('./module-cold-store.cjs');
const moduleColdStore = createModuleColdStore({
    kvGet, kvSet, kvDel, kvSize, kvList: kvListExactPrefix,
    encode: (value) => encodeRisuSaveLegacyBuffer(value),
    decode: decodeRisuSave,
    normalize: normalizeJSON,
    hash: calculateHash,
});
const { createChatBodyStore, chatToStub, mergeChatStubWithFullChat, deepFreeze, StoredChatBytes } = require('./chat-body-store.cjs');
const { createDbPersister, isPersistMode } = require('./db-persister.cjs');
const {
    createBootPayloadPlanner, ifNoneMatchIncludes, isLoopbackAddress, isTrueLoopbackRequest,
    encodeBootHeader, parseHaveList, deriveBootCacheKey, BOOT_PROTOCOL, BOOT_CONTENT_TYPE,
} = require('./boot-payload.cjs');
const { createRuntimeFlags } = require('./runtime-flags.cjs');
const { BUILD_ID_FILE_NAME, createBuildIdReader, createBuildFence } = require('./build-fence.cjs');
const { createUseTracker, requestLaptopRestart, DEFAULT_SWITCH_URL } = require('./laptop-switch.cjs');
const { cdcSplit } = require('./chunkStore.cjs');
// Test hardening only: every root installed in dbCache is deep-frozen, chat
// objects the store hands to a persist are frozen, and stored body bytes are
// checked on every read, so an in-place mutation of cached state fails a test.
const TEST_FREEZE_CACHE = process.env.POCKETRISU_TEST_FREEZE_CACHE === '1';
// Chat bodies, held as msgpack bytes (chat-body-store.cjs). Replaces the
// fullChatStore Map of chat objects.
const chatBodyStore = createChatBodyStore({
    pendingChatPayloads,
    logger,
    isColdStorageChat: (chat) => isColdStorageChat(chat),
    testHardening: TEST_FREEZE_CACHE,
});
const { createPatchHashCache, decodePointerSegment } = require('./patch-hash-cache.cjs');
const { clonePatchSnapshot, applyPatchCopyOnWrite } = require('./patch-selective-clone.cjs');
const { applyValidatedPatch } = require('./patch-validated-apply.cjs');
const pluginStorage = require('./plugin-storage-store.cjs');
const upstreamPluginStorage = require('./upstream-plugin-storage.cjs');
const { createAssetManifestStore } = require('./assetManifestStore.cjs');
const {
    stripAssetManifests,
    hydrateAssetManifests,
    findAssetManifestLossOwners,
    assetManifestSummary,
    moduleOwnerId,
    characterOwnerId,
    personaOwnerId,
} = require('./assetManifestMigration.cjs');
const { spawn, execSync, execFileSync } = require('child_process');
const os = require('os');
const v8 = require('v8');
const { Readable, Transform } = require('stream');
const { Worker } = require('worker_threads');

// Install process-level error handlers before any other init so early crashes get logged.
installProcessHandlers();

// Node.js version check
const [nodeMajor] = process.version.slice(1).split('.').map(Number);
if (nodeMajor < 24) {
    logger.warn(`[Server] Node.js ${process.version} is below the recommended version (v24.x). Consider upgrading for best compatibility.`);
}

// Configuration flags for patch-based sync
const enablePatchSync = true;

// In-memory database cache for patch-based sync
// dbCache stores the STRIPPED (stubs-only) version matching what the client sees.
// chatBodyStore keeps the actual chat data keyed by chaId→chatId.
// Invariant: server code never mutates a cached database's nested branches
// in place. /api/patch derives the next root via applyPatchCopyOnWrite
// (untouched top-level branches are shared with the previous root, and so is
// every characters[i] / modules[i] no op writes into, wherever the patch
// moves it) and keeps per-branch and per-element hashes in
// databasePatchHashCache keyed on those objects —
// an in-place edit would silently alias into the previous snapshots and
// leave stale hashes. Replace the branch (or the whole root) instead. This
// includes the chats a persist hydrates: inline and hybrid chats are the
// root's own objects there. A check that finds the invariant broken calls
// reportCachedRootMutation.
let dbCache = TEST_FREEZE_CACHE
    ? new Proxy({}, {
        set(target, key, value) {
            target[key] = deepFreeze(value);
            return true;
        },
    })
    : {};
let saveTimers = {};
const SAVE_INTERVAL = 5000;
const databasePatchHashCache = createPatchHashCache(calculateHash);
// Live change feed for other devices; see sync-hub.cjs and /api/sync/events.
const { createSyncHub } = require('./sync-hub.cjs');
const syncHub = createSyncHub();
// PocketRisu as an MCP server for Claude Code, Codex, Gemini CLI, Antigravity;
// see mcp-bridge.cjs and /mcp below.
const { createMcpBridge } = require('./mcp-bridge.cjs');
const mcpBridge = createMcpBridge({ dir: path.join(process.cwd(), 'save'), logger });

// ETag for database.bin
let dbEtag = null;
// The /api/read payload of a client-view root as content-addressed segments
// (boot-payload.cjs): the database etag, the streamed read and /api/db/boot.
const bootPayload = createBootPayloadPlanner({
    logger,
    onMutation: (detail) => reportCachedRootMutation('boot-payload', detail),
});

// The single place a check reports that an installed dbCache root, or
// something reachable from it, was changed in place (see the invariant
// above). The callers are the test-mode patch audit in /api/patch, the
// asset-manifest PATCH, the persister's idle audit (db-persister.cjs) and
// the boot planner's segment digest re-check (boot-payload.cjs, which also
// disables the planner). Such a change breaks every cache keyed on object
// identity, so those are dropped and the next request recomputes them from
// the current content: the per-root and per-element hashes, the etag, the
// persister's layout and the planner's plans and digests. dbCache itself is
// kept, as it still holds every acknowledged write, and it is written again
// in full: the blob on disk may hold the owner as it was before the change.
let cachedRootMutationReports = 0;
function reportCachedRootMutation(source, detail) {
    cachedRootMutationReports++;
    logger.error(`[Cache] In-place change of an installed database root reported by ${source}`
        + `${detail ? `: ${detail}` : ''}. Dropping the identity-keyed caches and the etag; rewriting database.bin.`);
    databasePatchHashCache.reset();
    bootPayload.reset();
    dbEtag = null;
    dbPersister.reset('root-mutation');
    if (dbCache[DB_HEX_KEY] && !saveTimers[DB_HEX_KEY]) scheduleDatabasePersist('cache-mutation');
}

// fast-json-patch formats its errors with the whole document pretty-printed
// into the message (and keeps it as .tree). On a large database that is
// hundreds of MB: it crashed the server with "Invalid string length", and it
// would copy chat and prompt text into logs.db and the 500 response. /api/patch
// now applies through patch-validated-apply.cjs, whose errors carry no
// document, but their message can still carry the op's value and the audits
// below use the library itself. Keep the first message line, the op index
// and the op's type/path (never its value).
function compactPatchError(error) {
    if (!error || typeof error !== 'object') return error;
    if (!('tree' in error) && !('operation' in error)) return error;
    const op = error.operation && typeof error.operation === 'object' ? error.operation : null;
    const where = op
        ? ` (op #${error.index ?? '?'}: ${String(op.op)} ${String(op.path).slice(0, 200)}${op.from ? ` from ${String(op.from).slice(0, 200)}` : ''})`
        : '';
    const firstLine = String(error.message ?? '').split('\n', 1)[0].slice(0, 300);
    const compact = new Error(`${firstLine}${where}`);
    compact.name = typeof error.name === 'string' ? error.name : 'PatchError';
    return compact;
}

// Test hardening (POCKETRISU_TEST_FREEZE_CACHE): the installed roots are
// frozen, but fast-json-patch is sloppy-mode code, so an op that reached a
// shared frozen object would be dropped silently instead of throwing. Every
// patch is therefore also applied the pre-B2 way, cloning each touched
// top-level branch whole, and the two results must encode to the same bytes;
// the hash the cache produced must equal a full calculateHash. A mismatch is
// reported and fails the request before the new root is installed.
function auditPatchedRootForTests(source, previous, referencePatch, next) {
    let reference;
    try {
        reference = applyPatch(clonePatchSnapshot(previous, referencePatch, { shareElements: false }), referencePatch, true).newDocument;
    } catch (error) {
        return failPatchAudit(source, `the whole-branch reference failed where the patch succeeded: ${compactPatchError(error)?.message}`);
    }
    if (!encodeRisuSaveLegacyBuffer(reference).equals(encodeRisuSaveLegacyBuffer(next))) {
        return failPatchAudit(source, 'the result differs from the whole-branch reference');
    }
}

// The same audit for a patch that failed: the reference must fail too, with
// the same error name at the same op.
function auditFailedPatchForTests(source, previous, referencePatch, error) {
    try {
        applyPatch(clonePatchSnapshot(previous, referencePatch, { shareElements: false }), referencePatch, true);
    } catch (referenceError) {
        if (referenceError?.name !== error?.name || referenceError?.index !== error?.index) {
            failPatchAudit(source, `the whole-branch reference failed with ${referenceError?.name} at op ${referenceError?.index}, the patch with ${error?.name} at op ${error?.index}`);
        }
        return;
    }
    failPatchAudit(source, 'the patch failed where the whole-branch reference succeeded');
}

function auditPatchedHashForTests(source, root, cachedHash) {
    const fullHash = calculateHash(root);
    if (cachedHash !== fullHash) {
        failPatchAudit(source, `cached hash ${cachedHash.toString(16)} != calculateHash ${fullHash.toString(16)}`);
    }
}

function failPatchAudit(source, detail) {
    reportCachedRootMutation(source, detail);
    throw Object.assign(new Error(`Test-mode patch audit failed (${source}): ${detail}`), { code: 'PATCH_AUDIT_FAILED' });
}

function computeBufferEtag(buffer) {
    return nodeCrypto.createHash('md5').update(buffer).digest('hex');
}

// Every encode in this file goes through encodeRisuSaveLegacyBuffer. It
// returns the same bytes as encodeRisuSaveLegacy in a Buffer that owns an
// exact-size ArrayBuffer: not msgpackr's shared encode scratch and not the
// Buffer pool (see utils.cjs). A later encode never writes into it, so a
// caller may keep it (kvSet, an export value, an asynchronous res.send)
// without copying. Buffer.from(encodeRisuSaveLegacy(x)), used before, copied
// the whole output once more: a second ~500MB block per database encode.
function computeDatabaseEtagFromObject(databaseObject) {
    return computeBufferEtag(encodeRisuSaveLegacyBuffer(databaseObject));
}

// The etag of a client-view root, i.e. of the bytes /api/read serves for it:
// the boot planner's Merkle etag (milliseconds for a root that shares its
// elements with a planned one), or, while the planner is disabled, the md5
// of the whole encode. Every view etag comes from here; the import and
// restore paths keep the md5 of the disk blob, which matches no view and so
// makes every client rebase.
function dbEtagFor(databaseObject) {
    const plan = bootPayload.tryPlan(databaseObject);
    return plan ? plan.etag : computeDatabaseEtagFromObject(databaseObject);
}

// Per-root-key and per-character hashes of a client-view database, in the
// hex form RisuSavePatcher.describeHashMismatch compares against its own
// baseline. Characters are keyed by chaId (or `#index` when missing); the
// first occurrence of a repeated id wins and the repeats are listed so the
// client sees a stable pair instead of a last-writer-wins collision.
function databaseHashDiagnostics(databaseObject) {
    const keyHashes = {};
    for (const [key, value] of Object.entries(databasePatchHashCache.keyHashes(databaseObject))) {
        keyHashes[key] = value.toString(16);
    }
    const characterHashes = {};
    const duplicateCharIds = [];
    const characters = Array.isArray(databaseObject?.characters) ? databaseObject.characters : [];
    characters.forEach((character, index) => {
        const id = typeof character?.chaId === 'string' && character.chaId ? character.chaId : `#${index}`;
        if (Object.prototype.hasOwnProperty.call(characterHashes, id)) {
            duplicateCharIds.push(id);
            return;
        }
        characterHashes[id] = databasePatchHashCache.elementHash(character).toString(16);
    });
    return { keyHashes, characterHashes, duplicateCharIds };
}

let storageOperationQueue = Promise.resolve();
function queueStorageOperation(operation) {
    const operationRun = storageOperationQueue.then(operation, operation);
    storageOperationQueue = operationRun.catch(() => {});
    return operationRun;
}

function storageLockedError() {
    const reason = typeof exclusiveStorageReason === 'string' && exclusiveStorageReason
        ? exclusiveStorageReason
        : 'an exclusive storage operation';
    return Object.assign(new Error(`Storage is temporarily locked for ${reason}`), {
        code: 'STORAGE_LOCKED',
        status: 409,
        statusCode: 409,
    });
}

// Admission is checked when the operation actually joins the queue, not only
// when its HTTP route starts. A request may spend time authenticating or doing
// disk preflight while an import claims the exclusive lock in the meantime.
function queueMutableStorageOperation(operation) {
    if (exclusiveStorageReason) return Promise.reject(storageLockedError());
    return queueStorageOperation(operation);
}

const DB_HEX_KEY = Buffer.from('database/database.bin', 'utf-8').toString('hex');
const assetManifestStore = createAssetManifestStore(sqliteDb, {
    maxCacheBytes: process.env.POCKETRISU_ASSET_MANIFEST_CACHE_BYTES
        ? Number(process.env.POCKETRISU_ASSET_MANIFEST_CACHE_BYTES)
        : undefined,
});

// Runtime switches: save/pocketrisu-flags.json or POCKETRISU_FLAG_* (see
// runtime-flags.cjs), re-read without a restart.
//  persistMode: how the debounced persist writes database.bin (see
//    db-persister.cjs): 'reference' (hydrate + encode + putValue, the old
//    path), 'full-plan' (the same bytes composed per owner, chunked whole)
//    or 'incremental' (unchanged owners copied from the blob on disk; off
//    unless the flags file turns it on). An unknown value means 'reference'.
//  prewarmDb: true loads database.bin and plans its read payload shortly
//    after the server starts, so the first read after a restart is a warm
//    one (see schedulePrewarmDatabase). Off unless the flags file turns it on.
const DEFAULT_PERSIST_MODE = 'full-plan';
const runtimeFlags = createRuntimeFlags({
    defaults: { persistMode: DEFAULT_PERSIST_MODE, prewarmDb: false },
    logger,
    ...(process.env.POCKETRISU_FLAGS_STAT_INTERVAL_MS
        ? { statIntervalMs: Number(process.env.POCKETRISU_FLAGS_STAT_INTERVAL_MS) }
        : {}),
});
let unknownPersistModeLogged = null;
function currentPersistMode() {
    const value = runtimeFlags.get('persistMode');
    if (isPersistMode(value)) return value;
    if (unknownPersistModeLogged !== String(value)) {
        unknownPersistModeLogged = String(value);
        logger.warn(`[Persist] unknown persistMode ${JSON.stringify(value)}; using 'reference'`);
    }
    return 'reference';
}
// Every planned persist is compared with the reference encoder's bytes
// (tests, and POCKETRISU_PERSIST_VERIFY=1 on a machine being watched): a
// mismatch is counted and logged, and the reference path writes that persist.
const PERSIST_VERIFY = process.env.POCKETRISU_PERSIST_VERIFY === '1' || TEST_FREEZE_CACHE;
let persistVerifyFailures = 0;
// The persister's idle audit waits for this long without a request
// (POCKETRISU_PERSIST_AUDIT_IDLE_MS: tests).
const PERSIST_AUDIT_IDLE_MS = process.env.POCKETRISU_PERSIST_AUDIT_IDLE_MS
    ? Number(process.env.POCKETRISU_PERSIST_AUDIT_IDLE_MS)
    : 2000;
let lastRequestAt = 0;
const dbPersister = createDbPersister({
    blob: dbBlob,
    chatBodyStore,
    assetManifestStore,
    hydrateAssetManifests,
    mergeChatStubWithFullChat,
    StoredChatBytes,
    hydrateDatabaseForDisk,
    applyArchivedChatBodies,
    logger,
    audit: {
        getRoot: () => dbCache[DB_HEX_KEY] ?? null,
        isIdle: () => !saveTimers[DB_HEX_KEY] && !exclusiveStorageReason
            && Date.now() - lastRequestAt >= PERSIST_AUDIT_IDLE_MS,
        onMismatch: (m) => reportCachedRootMutation('persist-audit',
            `${m.owner}${m.index !== null ? ` #${m.index}` : ''} at ${m.off} (${m.len} bytes) differs from its encoding`),
        ...(process.env.POCKETRISU_PERSIST_AUDIT_INTERVAL_MS
            ? { intervalMs: Number(process.env.POCKETRISU_PERSIST_AUDIT_INTERVAL_MS), startDelayMs: 200, retryMs: 200 }
            : {}),
    },
    // Layout discovery (see scheduleLayoutDiscovery) walks the root the
    // audit reads, and only while persistMode is 'incremental'.
    discovery: {
        isEnabled: () => currentPersistMode() === 'incremental',
        ...(process.env.POCKETRISU_PERSIST_DISCOVERY_DELAY_MS
            ? { startDelayMs: Number(process.env.POCKETRISU_PERSIST_DISCOVERY_DELAY_MS) }
            : {}),
    },
});

// The layout of database.bin is unknown after a cold load, a full write
// (/api/write) and a persist that left none (the reference path): the
// persister learns it from the blob on disk in the background (read-only,
// sliced; db-persister.cjs), so the next incremental persist copies the
// owners that did not change instead of encoding the whole database. Other
// modes never read it, so nothing runs there.
function scheduleLayoutDiscovery(reason) {
    if (currentPersistMode() !== 'incremental') return;
    dbPersister.scheduleDiscovery(reason);
}

// ─── Persist failure tracking (Stage 1 visibility) ───────────────────────────
// Debounced persist runs in setTimeout, so failures cannot be returned in the
// triggering response. Record the latest failure here and surface it on the
// next /api/patch response. Cleared on next successful persist.
let lastPersistFailure = null;

function recordPersistFailure(error, source) {
    const message = String(error?.message || error || 'unknown error');
    const attemptedSize = typeof error?.attemptedSize === 'number' ? error.attemptedSize : null;
    // Preserve timestamp when the failure is identical to the last one — every
    // debounce cycle re-records the same failure, and clients dedupe by ts.
    // Without this guard a fresh ts every 5s would re-fire the toast.
    if (lastPersistFailure
        && lastPersistFailure.source === source
        && lastPersistFailure.message === message
        && lastPersistFailure.attemptedSize === attemptedSize) {
        return;
    }
    lastPersistFailure = {
        timestamp: Date.now(),
        message,
        attemptedSize,
        source,
    };
}

function clearPersistFailure() {
    lastPersistFailure = null;
}

function currentPersistWarning() {
    return lastPersistFailure;
}

// ─── Server-side database backup (DB-only snapshots) ────────────────────────
//
// Snapshots live as `database/dbbackup-{ts}.bin` keys inside the kv table.
// They're created after successful persists (with a persistent cooldown) and
// rotated to fit user-configured count/size limits — see SNAPSHOT_LIMIT_* below.
const SNAPSHOT_LIMIT_COUNT_KEY = 'config/snapshot-max-count';
const SNAPSHOT_LIMIT_BYTES_KEY = 'config/snapshot-max-bytes';
const SNAPSHOT_INTERVAL_KEY = 'config/snapshot-interval-ms';
const SNAPSHOT_LIMIT_DEFAULT_COUNT = 20;
const SNAPSHOT_LIMIT_DEFAULT_BYTES = 500 * 1024 * 1024; // 500 MB
// Safety bounds to keep a stray PUT from making the system unusable.
const SNAPSHOT_LIMIT_MIN_COUNT = 1;
const SNAPSHOT_LIMIT_MAX_COUNT = 100;
const SNAPSHOT_LIMIT_MIN_BYTES = 10 * 1024 * 1024;        // 10 MB
const SNAPSHOT_LIMIT_MAX_BYTES = 50 * 1024 * 1024 * 1024; // 50 GB
// Legacy test/operator override. Unlike the persisted value, 0 means "no
// cooldown" here so existing compat tests can still force every snapshot.
const SNAPSHOT_INTERVAL_OVERRIDE_MS = parseSnapshotIntervalOverride(
    process.env.POCKETRISU_BACKUP_INTERVAL_MS,
);

function readSnapshotConfigInt(key, fallback, min, max) {
    try {
        const raw = kvGet(key);
        if (!raw) return fallback;
        const n = parseInt(Buffer.from(raw).toString('utf-8').trim(), 10);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
    } catch { return fallback; }
}

function getSnapshotLimits() {
    return {
        maxCount: readSnapshotConfigInt(
            SNAPSHOT_LIMIT_COUNT_KEY, SNAPSHOT_LIMIT_DEFAULT_COUNT,
            SNAPSHOT_LIMIT_MIN_COUNT, SNAPSHOT_LIMIT_MAX_COUNT,
        ),
        maxBytes: readSnapshotConfigInt(
            SNAPSHOT_LIMIT_BYTES_KEY, SNAPSHOT_LIMIT_DEFAULT_BYTES,
            SNAPSHOT_LIMIT_MIN_BYTES, SNAPSHOT_LIMIT_MAX_BYTES,
        ),
    };
}

function getConfiguredSnapshotIntervalMs() {
    try {
        return parseConfiguredSnapshotInterval(kvGet(SNAPSHOT_INTERVAL_KEY));
    } catch {
        return SNAPSHOT_INTERVAL_DEFAULT_MS;
    }
}

function getEffectiveSnapshotSchedule() {
    if (SNAPSHOT_INTERVAL_OVERRIDE_MS !== null) {
        return { enabled: true, intervalMs: SNAPSHOT_INTERVAL_OVERRIDE_MS };
    }
    const intervalMs = getConfiguredSnapshotIntervalMs();
    return { enabled: intervalMs !== 0, intervalMs };
}

// Walk newest → oldest; keep within both limits, delete the rest
// (selectSnapshotsToTrim in snapshot-policy.cjs).
// Snapshot a restore is reading from. The restore flushes a pending save
// first, and that flush can take a new snapshot and trim the oldest one —
// which may be the very snapshot being restored.
let restoringSnapshotKey = null;
// Snapshot taken right before a backup import replaces the database, kept
// until the import is done: the plugin-storage split near its end forces
// another snapshot, and with a small count or byte limit that trim dropped
// the only copy from before the import.
let preImportSnapshotKey = null;

function trimSnapshotsToLimits() {
    const pluginSize = snapshotPluginSizer();
    const keys = listSnapshotKeys();
    // Size each snapshot by its marginal disk cost (chunks not shared with the
    // live blob), not its logical size — chunked snapshots share chunks, so a
    // logical measure would over-trim ones that cost almost nothing on disk.
    // All snapshots in one pass (snapshotFootprints: the per-key numbers).
    const footprints = snapshotFootprints(keys);
    const entries = keys.map((key) => {
        const tsRaw = parseInt(key.slice(DB_BACKUP_PREFIX.length, -4), 10);
        // Plugin bytes are marginal too: blobs only this snapshot references
        // (see plugin-storage-store.cjs snapshotBytes).
        return { key, size: footprints.get(key) + pluginSize(key).bytes, ts: Number.isFinite(tsRaw) ? tsRaw : 0 };
    });
    const toDelete = selectSnapshotsToTrim(entries, getSnapshotLimits(), restoringSnapshotKey)
        .filter((key) => key !== preImportSnapshotKey);
    for (const key of toDelete) deleteSnapshot(key);
    return { kept: entries.length - toDelete.length, removed: toDelete.length };
}

// ── Snapshot ↔ plugin storage ───────────────────────────────────────────────
// The blob under database/dbbackup-* holds an empty pluginCustomStorage once
// the split has run, so every snapshot also carries a content-addressed map
// of the plugin-storage/ rows (see plugin-storage-store.cjs snapshotTo).
// These helpers keep the two halves created, sized, deleted and restored
// together. snapshotPluginSizer gives the marginal cost (blobs only that
// snapshot references + its map row); dropping a snapshot GCs its unique
// blobs in the same transaction.
// Only the exact `database/dbbackup-<digits>.bin` shape names a snapshot. A
// looser check (prefix + strip 4 chars) let `dbbackup-1234xxxx` map to plugin
// id `1234` and GC another snapshot's blobs while its DB blob stayed behind.
function isSnapshotKey(key) {
    return typeof key === 'string' && DB_BACKUP_KEY_RE.test(key);
}

function snapshotPluginId(key) {
    const m = typeof key === 'string' ? DB_BACKUP_KEY_RE.exec(key) : null;
    if (!m) throw new Error(`Not a snapshot key: ${key}`);
    return m[1];
}

// Sizes the plugin halves of all snapshots in one pass and returns
// key → { bytes, logicalBytes }; bytes is the marginal cost.
function snapshotPluginSizer() {
    const sizeOf = pluginStorage.snapshotSizer();
    return (key) => sizeOf(snapshotPluginId(key));
}

function deleteSnapshot(key) {
    const id = snapshotPluginId(key);
    kvDel(key);
    pluginStorage.dropSnapshot(id);
}

// Current snapshot count + two totals:
//   bytes        — marginal disk cost (snapshotFootprints), the SAME measure the
//                  byte limit/trim uses, so the limit gauge matches what trimming
//                  sees. kvListWithSizes would report a chunked snapshot's marker.
//   logicalBytes — sum of each snapshot's full logical size (kvSize), i.e. what
//                  the snapshots would cost WITHOUT dedup. Drives the "saved by
//                  deduplication" figure; never used for trimming.
function listSnapshotKeys() {
    // isSnapshotKey keeps only the exact (lowercase) shape, so the index-backed
    // exact-prefix listing yields the keys a LIKE scan of every kv row did.
    return kvListExactPrefix(DB_BACKUP_PREFIX).filter(isSnapshotKey);
}

function snapshotUsage() {
    const keys = listSnapshotKeys();
    const pluginSize = snapshotPluginSizer();
    const footprints = snapshotFootprints(keys);
    let bytes = 0, logicalBytes = 0;
    for (const k of keys) {
        const plugin = pluginSize(k);
        bytes += footprints.get(k) + plugin.bytes;
        logicalBytes += (kvSize(k) || 0) + plugin.logicalBytes;
    }
    return { count: keys.length, bytes, logicalBytes };
}

// `force` skips the cooldown for one-way migrations. A snapshot being
// restored is protected from the trim below by restoringSnapshotKey.
let lastSnapshotStamp = 0;

function createBackupAndRotate({ force = false } = {}) {
    const now = Date.now();
    const schedule = getEffectiveSnapshotSchedule();
    if (!force && !schedule.enabled) {
        return { created: false, reason: 'disabled' };
    }

    // Derive the cooldown anchor from persisted keys rather than process
    // memory. A server restart therefore cannot manufacture an extra snapshot
    // on its first save and prematurely rotate the oldest recovery point.
    const previousSnapshotTime = latestSnapshotTimestamp(
        kvListExactPrefix(DB_BACKUP_PREFIX),
        DB_BACKUP_PREFIX,
    );
    if (!force && previousSnapshotTime !== null && now - previousSnapshotTime < schedule.intervalMs) {
        return { created: false, reason: 'cooldown' };
    }

    if (!kvExists('database/database.bin')) {
        logger.warn('[Snapshots] Skipped snapshot because database/database.bin is missing.');
        return { created: false, reason: 'missing-source' };
    }

    // Each key sorts after every existing snapshot, including after a clock rollback.
    if (lastSnapshotStamp === 0) {
        for (const key of listSnapshotKeys()) {
            const existing = Number(key.slice(DB_BACKUP_PREFIX.length, -4));
            if (Number.isFinite(existing) && existing > lastSnapshotStamp) lastSnapshotStamp = existing;
        }
    }
    let stamp = Math.max(Math.round(now / 100), lastSnapshotStamp + 1);
    let backupKey = '';
    sqliteDb.transaction(() => {
        while (kvSize(`${DB_BACKUP_PREFIX}${stamp}.bin`) !== null) stamp++;
        backupKey = `${DB_BACKUP_PREFIX}${stamp}.bin`;
        kvCopyValue('database/database.bin', backupKey);
        pluginStorage.snapshotTo(snapshotPluginId(backupKey));
    })();
    // kvCopyValue intentionally no-ops for a missing source. Treat that as a
    // failed attempt: without a persisted key there is no timestamp to advance,
    // so the next successful DB persist can retry immediately.
    if (!kvExists(backupKey)) {
        logger.warn('[Snapshots] Skipped snapshot because database/database.bin is missing.');
        return { created: false, reason: 'missing-source' };
    }
    lastSnapshotStamp = stamp;
    const trim = trimSnapshotsToLimits();
    return { created: true, key: backupKey, removed: trim.removed };
}

// Callers hold the storage queue (queueStorageOperation(flushPendingDb) when
// they are not inside an operation already). Outside it, the no-root branch
// below wrote the root it decoded over any write that landed during the
// decode, and a persist kept re-reading a root that patches kept replacing.
async function flushPendingDb() {
    const pendingTimer = saveTimers[DB_HEX_KEY];
    if (pendingTimer) {
        clearTimeout(pendingTimer);
        const cold = !dbCache[DB_HEX_KEY];
        try {
            if (dbCache[DB_HEX_KEY]) {
                await persistDbCacheWithChats(DB_HEX_KEY, 'database/database.bin');
            } else if (chatBodyStore.loaded && chatBodyStore.characterCount > 0) {
                // No stripped cache but chat store has data — merge and persist directly
                const raw = kvGet('database/database.bin');
                if (raw) {
                    const dbObj = normalizeJSON(await decodeRisuSave(raw));
                    // No await from the token to acceptPersistedDatabase.
                    const token = chatBodyStore.snapshotToken();
                    const fullDb = hydrateDatabaseForDisk(stripDatabaseForClient(dbObj, { reconcileManifests: true }));
                    kvSet('database/database.bin', encodeRisuSaveLegacyBuffer(fullDb));
                    // fullDb is a fresh decode; its catalog is the disk one,
                    // not a live root, so nothing is pruned from the store.
                    chatBodyStore.acceptPersistedDatabase(fullDb, token, { fixInPlace: true, prune: false });
                    clearPersistFailure();
                }
            }
        } catch (error) {
            // The pending timer stays in saveTimers as the record that memory
            // is ahead of disk (an exclusive-storage barrier flushes it again);
            // also retry on a timer instead of waiting for the next edit.
            if (cold) retryColdPersistLater('flush', pendingTimer);
            else retryDatabasePersistLater('flush', pendingTimer);
            throw error;
        }
        if (saveTimers[DB_HEX_KEY] === pendingTimer) delete saveTimers[DB_HEX_KEY];
        try { createBackupAndRotate(); }
        catch (backupError) { logger.warn('[Flush] Backup rotation failed:', backupError); }
    }
}

// A failed persist used to drop its timer, so nothing wrote the pending
// changes again until the next edit (and a restart lost them). Try again
// later while the cache still holds them. A guard that refused to persist
// drops dbCache on purpose; then there is nothing to retry, and a no-op
// "success" must not clear the failure it recorded.
const PERSIST_RETRY_MS = process.env.POCKETRISU_PERSIST_RETRY_MS
    ? Number(process.env.POCKETRISU_PERSIST_RETRY_MS)
    : 30_000; // override for tests
// A failed flush or accepted-write timer leaves its own (spent) handle in
// saveTimers so the exclusive-storage barrier still sees the pending write;
// the caller passes that handle as `failedTimer` so it is replaced by the
// retry rather than mistaken for one already scheduled.
function retryDatabasePersistLater(source, failedTimer = null) {
    if (!dbCache[DB_HEX_KEY]) return;
    if (saveTimers[DB_HEX_KEY] && saveTimers[DB_HEX_KEY] !== failedTimer) return;
    scheduleDatabasePersist(`${source}:retry`, PERSIST_RETRY_MS);
}

// The same for a write of the chat store with no dbCache (right after a
// restart or an import): the store is still ahead of disk. The timer is the
// record of that — the next flush writes again, a cold load's included,
// which then fails rather than rebuild the store without those bodies — and
// it also retries on its own.
function retryColdPersistLater(source, failedTimer = null) {
    if (saveTimers[DB_HEX_KEY] && saveTimers[DB_HEX_KEY] !== failedTimer) return;
    const timer = setTimeout(() => {
        queueStorageOperation(async () => {
            if (saveTimers[DB_HEX_KEY] !== timer) return;
            await flushPendingDb();
        }).catch((error) => logger.error(`[${source}] Retry failed:`, error));
    }, PERSIST_RETRY_MS);
    saveTimers[DB_HEX_KEY] = timer;
}

// ── /api/patch × plugin storage ─────────────────────────────────────────────
// During the mixed old/new client window, an older client still patches
// `/pluginCustomStorage/<key>` in database.bin. Applying those to dbCache
// would land them in the blob, where the next cold decode discards them
// (kv-wins re-migration). So direct-child add/replace/remove ops are routed
// to the kv store and stripped from the DB patch; anything else touching the
// subtree (deeper paths, the field itself, move/copy/test) is rejected so
// the client falls back to a full write, which splits DB-wins.
const PLUGIN_STORAGE_POINTER = '/pluginCustomStorage';
const PLUGIN_STORAGE_KV_OPS = new Set(['add', 'replace', 'remove']);

function partitionPluginStorageOps(patch) {
    const kvOps = [];
    const rejected = [];
    const rest = [];
    for (const op of Array.isArray(patch) ? patch : []) {
        const path = typeof op?.path === 'string' ? op.path : '';
        const from = typeof op?.from === 'string' ? op.from : '';
        const inSubtree = (p) => p === PLUGIN_STORAGE_POINTER || p.startsWith(`${PLUGIN_STORAGE_POINTER}/`);
        if (!inSubtree(path) && !inSubtree(from)) {
            rest.push(op);
            continue;
        }
        const tail = path.slice(PLUGIN_STORAGE_POINTER.length + 1);
        const directChild = path.startsWith(`${PLUGIN_STORAGE_POINTER}/`) && !tail.includes('/');
        if (directChild && PLUGIN_STORAGE_KV_OPS.has(op.op) && !from) {
            kvOps.push({ op: op.op, key: decodePointerSegment(tail), value: op.value });
        } else {
            rejected.push(op);
        }
    }
    return { kvOps, rejected, rest };
}

// Cold-load database.bin into dbCache (stripped) + chatBodyStore. Every
// caller must run this inside queueStorageOperation: /api/read used to decode
// outside the queue, so a concurrent /api/patch could cold-load, apply and
// cache first, then be overwritten by the read's older snapshot — losing an
// acknowledged patch on the next persist. Re-checks the cache inside the
// queue so a load that already happened while waiting is not repeated.
// Returns false when there is no blob on disk.
//
// The load reloads chatBodyStore from disk. A cold root does not mean the
// store is cold: a chat save only loads the store, and a persist guard drops
// the root but keeps the store. A pending save timer is the record that the
// store holds acknowledged bodies disk does not have yet, so write them first
// (flushPendingDb's no-root branch hydrates the disk root with the live
// store). If that write fails, nothing is loaded and the error propagates.
// The reload itself also keeps every body the store holds that is not on
// disk (chat-body-store.cjs), so a caller that reaches it without that flush
// cannot drop them either.
async function loadDbCacheIfMissing({ createBackup = false } = {}) {
    if (dbCache[DB_HEX_KEY]) return true;
    if (saveTimers[DB_HEX_KEY]) await flushPendingDb();
    const raw = kvGet('database/database.bin');
    if (!raw) return false;
    const dbObj = await initChatStoreFromDisk(await decodeDatabaseWithPersistentChatIds(raw, { createBackup }));
    dbCache[DB_HEX_KEY] = normalizeJSON(stripDatabaseForClient(dbObj, { reconcileManifests: true }));
    scheduleLayoutDiscovery('cold-load');
    return true;
}

// A journaled body (pendingChatPayloads) waits for a persisted catalog that
// lists its chat. A chat the catalog listed and a later patch dropped again
// before that persist was deleted: its journal row goes, so the next persist
// prunes the body instead of every reload bringing it back.
function isChatListedIn(dbObj, chaId, chatId) {
    const char = Array.isArray(dbObj?.characters) ? dbObj.characters.find((c) => c?.chaId === chaId) : null;
    return Array.isArray(char?.chats) && char.chats.some((chat) => chat?.id === chatId);
}

function discardDroppedPendingChats(before, after) {
    for (const [chaId, chatId] of pendingChatPayloads.pairs()) {
        if (isChatListedIn(before, chaId, chatId) && !isChatListedIn(after, chaId, chatId)) {
            pendingChatPayloads.discard(chaId, chatId);
        }
    }
}

function invalidateDbCache() {
    delete dbCache[DB_HEX_KEY];
    chatBodyStore.reset();
    dbPersister.reset('invalidate');
    if (saveTimers[DB_HEX_KEY]) {
        clearTimeout(saveTimers[DB_HEX_KEY]);
        delete saveTimers[DB_HEX_KEY];
    }
    dbEtag = null;
}

// ─── Chat runtime lazy load helpers ─────────────────────────────────────────

function assignMissingChatIds(dbObj) {
    let changed = false;
    if (!dbObj?.characters) return changed;
    for (const char of dbObj.characters) {
        if (!char?.chats) continue;
        for (const chat of char.chats) {
            if (!chat || chat._stub || chat.id) continue;
            chat.id = nodeCrypto.randomUUID();
            changed = true;
        }
    }
    return changed;
}

// Character and chat ids made unique the way the browser's assignIds
// (src/ts/bootstrap.ts) does it — one set over every chaId and chat id, in
// order, the first occurrence keeps its id — but here, on the full decoded
// database, where each chat still carries its body. The browser renaming a
// duplicate on its own left the server's body under the old id: the chat
// opened empty and the next save dropped the body from disk (and two chats
// sharing an id inside one character shared one body on the server). Once
// this has run and persisted, the browser finds nothing to rename.
function dedupeCharacterAndChatIds(dbObj) {
    const renamed = [];
    if (!Array.isArray(dbObj?.characters)) return renamed;
    const seen = new Set();
    for (const char of dbObj.characters) {
        if (!char || typeof char !== 'object') continue;
        if (!char.chaId || seen.has(char.chaId)) {
            const next = nodeCrypto.randomUUID();
            if (char.chaId) renamed.push(`character ${char.chaId} → ${next}`);
            char.chaId = next;
        }
        seen.add(char.chaId);
        if (!Array.isArray(char.chats)) continue;
        for (const chat of char.chats) {
            if (!chat || typeof chat !== 'object') continue;
            if (!chat.id || seen.has(chat.id)) {
                const next = nodeCrypto.randomUUID();
                if (chat.id) renamed.push(`chat ${char.chaId}/${chat.id} → ${next}`);
                chat.id = next;
            }
            seen.add(chat.id);
        }
    }
    return renamed;
}

// Recovers chats whose folderId points to a deleted folder. The previous merge
// layer silently kept stale folderId on disk when a user moved a chat out of a
// folder, then later deleting that folder produced orphans invisible in the
// sidebar (rendered into neither the no-folder section nor any folder section).
// Boot-time normalize so historical corruption self-heals; new corruption is
// blocked by the merge fix in mergeChatStubWithFullChat.
function normalizeOrphanFolderIds(dbObj) {
    let changed = false;
    if (!dbObj?.characters) return changed;
    for (const char of dbObj.characters) {
        if (!char?.chats) continue;
        const validIds = new Set((char.chatFolders ?? []).map(f => f?.id).filter(Boolean));
        for (const chat of char.chats) {
            if (!chat) continue;
            if (chat.folderId && !validIds.has(chat.folderId)) {
                chat.folderId = null;
                changed = true;
            }
        }
    }
    return changed;
}

async function decodeDatabaseWithPersistentChatIds(raw, options = {}) {
    const { createBackup = false, migrationResult = null } = options;
    // Convert legacy REMOTE-block layouts to inline format before decoding.
    // If migration ran it overwrote database.bin, so the caller's `raw` is
    // stale and we re-read from KV. Idempotent on the no-op path.
    const migration = await migrateRemoteBlocksIfNeeded();
    if (migration.ran) {
        const fresh = kvGet('database/database.bin');
        if (fresh) raw = fresh;
    }
    const dbObj = normalizeJSON(await decodeRisuSave(raw));
    let needsPersist = false;

    const hadMissingIds = assignMissingChatIds(dbObj);
    if (hadMissingIds) needsPersist = true;

    const hadOrphanFolderIds = normalizeOrphanFolderIds(dbObj);
    if (hadOrphanFolderIds) needsPersist = true;

    // One-time migration: restore upstream cold storage characters to full characters.
    // This runs when upstream data first enters NodeOnly (backup import or save folder copy).
    // After restore, the coldstorage field is removed and the clean DB is persisted.
    // Failed characters are promoted to safe blank characters — their KV data is preserved for manual recovery.
    const coldRestoreResult = restoreColdStorageCharactersInDb(dbObj);
    if (coldRestoreResult.restored > 0 || coldRestoreResult.failed > 0) needsPersist = true;

    // After the cold-storage restore: it replaces restored characters' chats
    // wholesale and may bring duplicate or missing ids back.
    const renamedIds = dedupeCharacterAndChatIds(dbObj);
    if (renamedIds.length > 0) {
        needsPersist = true;
        logger.warn(`[Load] Renamed ${renamedIds.length} duplicate character/chat id(s), keeping each chat's content: ${renamedIds.slice(0, 5).join(', ')}`);
    }
    if (coldRestoreResult.failed > 0) {
        logger.error(`[ColdStorage] ${coldRestoreResult.failed} character(s) could not be restored and were converted to safe blank characters. Cold storage KV data is preserved.`);
        for (const name of coldRestoreResult.failedNames) {
            logger.error(`[ColdStorage]   - "${name}"`);
        }
    }

    // Same one-time path for upstream's cold-storage-backed plugin storage.
    // Must run before the kv split below so the restored values move with it.
    const coldPluginResult = restoreColdPluginStorageInDb(dbObj);
    if (coldPluginResult) {
        needsPersist = true;
        logPluginStorageRestore('Restored', coldPluginResult);
    }

    // One-time move of pluginCustomStorage into kv (plugin-storage/*). Runs on
    // every cold decode (boot, /api/read, /api/patch, import, snapshot restore)
    // so a blob written by an older build or upstream is split on first load.
    // Throws leave dbObj and the blob untouched; the next load retries.
    // Not on the migrationResult failure path: a failed migration keeps the
    // data in the blob, which is still a fully working state.
    // kvWinsOnRemigration: if the marker already exists, the blob still
    // holding data means the emptied blob never persisted; kv has since been
    // the live copy, so it must not be clobbered (see store comment).
    let pluginSplit = false;
    try {
        const pluginMigration = pluginStorage.migrateFromDb(dbObj, {
            createSnapshot: () => createBackupAndRotate({ force: true }),
            kvWinsOnRemigration: true,
        });
        if (pluginMigration.migrated) {
            dbObj.pluginCustomStorage = {};
            needsPersist = true;
            pluginSplit = true;
            logger.info(`[PluginStorage] Migrated ${pluginMigration.keys} key(s), ${(pluginMigration.bytes / 1024 / 1024).toFixed(1)}MB from database.bin to kv`);
        }
    } catch (e) {
        logger.error('[PluginStorage] Migration failed; plugin data stays in database.bin', e);
    }

    let leakedPluginResult = null;
    try {
        leakedPluginResult = recoverLeakedPluginStorageKeys(dbObj);
    } catch (e) {
        logger.error('[PluginStorage] Recovering upstream plugin storage keys from kv failed; they stay as they are', e);
    }
    if (leakedPluginResult) {
        needsPersist = true;
        logPluginStorageRestore('Recovered', leakedPluginResult);
    }

    if (needsPersist) {
        try {
            kvSet('database/database.bin', encodeRisuSaveLegacyBuffer(dbObj));
        } catch (e) {
            // The split already committed to kv, so the decoded (emptied) DB is
            // the correct live state even if the blob could not be rewritten
            // (e.g. size limit). Serve it rather than failing the request;
            // the next cold decode re-splits the stale blob kv-wins.
            if (!pluginSplit) throw e;
            logger.error('[PluginStorage] Blob persist after split failed; serving from kv', e);
            recordPersistFailure(e, 'decode:plugin-split');
            return dbObj;
        }
        if (createBackup) {
            createBackupAndRotate();
        }
    }
    if (migrationResult) {
        migrationResult.coldStorageFailed = coldRestoreResult.failed;
        migrationResult.pluginStorageColdFailed = (coldPluginResult?.failed || 0) + (leakedPluginResult?.failed || 0);
    }
    return dbObj;
}

// chatToStub and mergeChatStubWithFullChat live in chat-body-store.cjs: the
// store's merge fast path must match the merge used here byte for byte.

/**
 * Load the chat store from a database just decoded from disk. A reactivated
 * character can sit on disk with bodiless `_stub` chats whose bodies only its
 * archive rows hold; restore them before anything reads the store, or a chat
 * opened before the next save loads empty and the edit that follows replaces
 * the history for good. A failure here only logs: the app must still load,
 * and the persist path refuses on its own when a row is unreadable.
 * A chat body journaled by an accepted save (pendingChatPayloads) is newer
 * than any archive row: it replaces a row body for a chat that is a bodiless
 * stub on disk. The load fixes hybrids and missing ids in `db` in place, as
 * before (it is a fresh decode the caller strips next).
 * Returns the database the store was built from.
 */
async function initChatStoreFromDisk(dbObj) {
    let db = dbObj;
    if (findUnmergedArchivedChats(dbObj).length > 0) {
        try {
            db = await restoreArchivedChatsForDisk(dbObj, 'load');
        } catch (error) {
            logger.warn(`[Archive] load: could not restore chats from archive rows: ${error?.message || error}`);
        }
    }
    chatBodyStore.loadFromDatabase(db, {
        fixInPlace: true,
        pendingOverridesBodilessStubsOf: db !== dbObj ? dbObj : null,
    });
    return db;
}

/**
 * Strip full chat data from a decoded database object, replacing with stubs.
 * Returns a new object — does not mutate input.
 */
function stripChatsFromDb(dbObj) {
    if (!dbObj?.characters) return dbObj;
    const stripped = { ...dbObj };
    stripped.characters = dbObj.characters.map(char => {
        if (!char?.chats) return char;
        return { ...char, chats: char.chats.map(chatToStub) };
    });
    return stripped;
}

/**
 * Browser runtime view: chat bodies and large asset-reference arrays are kept
 * server-side. The on-disk database remains legacy-compatible until the
 * explicit slim-database cutover is implemented and verified.
 */
function stripDatabaseForClient(dbObj, { reconcileManifests = false } = {}) {
    const chatStripped = stripChatsFromDb(dbObj);
    return stripAssetManifests(chatStripped, assetManifestStore, {
        activate: reconcileManifests ? 'reconcile' : true,
        // A reconcile strip rebuilds manifests from arrays read back from
        // disk or just written (cold load, the cache-less persist fallbacks,
        // a full write, a character leaving the archive). Those writes are
        // not reads, so they stay out of the LRU; getPage, resolveNames and
        // loadItems still cache what requests ask for.
        cache: !reconcileManifests,
    }).db;
}

/**
 * Rebuild the exact legacy shape before any database.bin disk write.
 * `storedBytes`: the result is only guarded (findStubFlagLossChats, archive
 * rows), encoded and handed to acceptPersistedDatabase, so a chat whose
 * merge changes nothing may stand in it as its stored bytes
 * (StoredChatBytes) instead of a decoded object.
 */
function hydrateDatabaseForDisk(clientDb, { storedBytes = false } = {}) {
    const chatsHydrated = reassembleFullDb(clientDb, { storedBytes });
    return hydrateAssetManifests(chatsHydrated, assetManifestStore);
}

/**
 * Reassemble a full database from a stripped DB + chatBodyStore.
 * Replaces stubs with full chats from the store (each a fresh decode merged
 * with its stub, or with `storedBytes` a StoredChatBytes when that merge
 * changes nothing). Returns a new object; chats without a stored body, inline
 * chats and hybrids are the stripped DB's own objects. Fails closed when the
 * store is not loaded (it used to return the stubs, which a writer would have
 * put on disk without their bodies).
 */
function reassembleFullDb(strippedDb, { storedBytes = false } = {}) {
    if (!strippedDb?.characters) return strippedDb;
    return mapStoredChats(strippedDb, storedBytes
        ? (chaId, chat) => chatBodyStore.getMergedChatForDisk(chaId, chat)
        : (chaId, chat) => chatBodyStore.getMergedChat(chaId, chat));
}

// reassembleFullDb's shape without decoding any body: a stub the store holds
// a body for becomes `{ id }` (like a merged chat, it is no longer a
// `_stub`). Enough for findUnmergedArchivedChats and loadArchivedChatBodies,
// which only look for the stubs that stay bodiless.
function reassembleChatShapes(strippedDb) {
    if (!strippedDb?.characters) return strippedDb;
    return mapStoredChats(strippedDb, (chaId, chat) => (chatBodyStore.has(chaId, chat.id) ? { id: chat.id } : undefined));
}

function mapStoredChats(strippedDb, mapStub) {
    if (!chatBodyStore.loaded) {
        throw Object.assign(new Error('chat body store is not loaded'), { code: 'CHAT_STORE_NOT_LOADED' });
    }
    const full = { ...strippedDb };
    full.characters = strippedDb.characters.map(char => {
        if (!char?.chaId || !char.chats) return char;
        if (!chatBodyStore.hasCharacter(char.chaId)) return char;
        return {
            ...char,
            chats: char.chats.map(chat => {
                if (chat && chat._stub && chat.id) {
                    return mapStub(char.chaId, chat) ?? chat;
                }
                return chat;
            }),
        };
    });
    return full;
}

// ─── Remote-block migration ─────────────────────────────────────────────────
//
// Background: upstream RisuAI (and very early NodeOnly versions) split each
// character's data out of database.bin into a separate `remotes/<chaId>.local.bin`
// file. The main database.bin then carries a REMOTE pointer block instead of the
// character payload. The server-side RisuSaveDecoder used to skip those blocks
// outright, so any decode pass — /api/read, /api/chat-content fallback, chat
// store init — saw the character as missing and lost its chats.
//
// NodeOnly never wanted this split (`disableRemoteSaving` is hardcoded to
// true), so we one-shot convert any leftover REMOTE blocks to inline raw blocks
// the first time a server with such data boots. The reencoded database.bin is
// stored in legacy msgpack format, which has no block structure at all — so
// the REMOTE code path becomes unreachable for future decodes.
//
// Idempotent via a KV marker. The marker lives in KV (not on disk) so a backup
// import — which wipes most KV prefixes and INSERTs a new database.bin — naturally
// clears it, letting the new contents be re-evaluated.

const REMOTE_MIGRATION_MARKER_KEY = 'migration/disable-remote-saving';
const REMOTE_MIGRATION_MARKER_VALUE = Buffer.from('done', 'utf-8');

function isRemoteMigrationDone() {
    const value = kvGet(REMOTE_MIGRATION_MARKER_KEY);
    return value !== null && value.length > 0;
}

function markRemoteMigrationDone() {
    kvSet(REMOTE_MIGRATION_MARKER_KEY, REMOTE_MIGRATION_MARKER_VALUE);
}

/**
 * Convert any leftover REMOTE blocks in database.bin into inline raw blocks.
 * Safe to call repeatedly: idempotent via KV marker.
 */
async function migrateRemoteBlocksIfNeeded() {
    if (isRemoteMigrationDone()) return { ran: false, reason: 'already-done' };

    const raw = kvGet('database/database.bin');
    if (!raw) {
        markRemoteMigrationDone();
        return { ran: false, reason: 'no-database' };
    }

    if (!hasRemoteBlocks(raw)) {
        markRemoteMigrationDone();
        return { ran: false, reason: 'no-remote-blocks' };
    }

    logger.info('[Migration] REMOTE blocks detected in database.bin; converting to inline format');

    // Pre-migration backup so a botched migration can be rolled back manually.
    // Use a dedicated prefix — `database/dbbackup-` is on a 20-snapshot rotation
    // whose timestamp parser would assign this entry ts=0 (because of the
    // non-numeric suffix), making it the first to evict. The migration safety
    // net must outlive ordinary backup churn.
    const backupKey = `migration-backup/pre-remote-fix-${Date.now()}.bin`;
    kvCopyValue('database/database.bin', backupKey);

    const dbObj = await decodeRisuSave(raw, {
        resolveRemote: async (name) => {
            const value = kvGet(`remotes/${name}.local.bin`);
            return value || null;
        },
    });

    const reEncoded = encodeRisuSaveLegacyBuffer(dbObj, 'compression');

    // Single transaction so swap + marker move together.
    // remotes/ files are intentionally NOT deleted here: pre-migration
    // dbbackup-* snapshots and the migration-backup we just wrote both
    // only carry database.bin (kvCopyValue is single-key). If a user later
    // restores one of those snapshots — which holds REMOTE pointers —
    // resolveRemote needs the remotes/<id>.local.bin payloads to still
    // exist, otherwise every REMOTE-pointed character drops on the next
    // decode and the backup is effectively dead. The orphans don't grow
    // (NodeOnly's disableRemoteSaving = true on writes), so leaving them
    // costs a few MB of disk for full backup recoverability.
    sqliteDb.transaction(() => {
        kvSet('database/database.bin', reEncoded);
        markRemoteMigrationDone();
    })();

    // Reset in-memory caches whose contents were derived from the pre-migration
    // bytes — next reader recomputes from the migrated database.bin.
    invalidateDbCache();
    dbEtag = null;

    const characterCount = Array.isArray(dbObj.characters) ? dbObj.characters.length : 0;
    logger.info(`[Migration] Remote-block migration complete. Inlined ${characterCount} character(s); pre-migration backup at ${backupKey}`);
    return { ran: true, characterCount, backupKey };
}

/**
 * Ensure chatBodyStore is loaded. Loads from disk if needed.
 */
async function ensureChatStore() {
    if (chatBodyStore.loaded) return;
    // Run remote-block migration first so the decode below sees an inline DB.
    // Idempotent — skipped on every subsequent call.
    await migrateRemoteBlocksIfNeeded();
    const raw = kvGet('database/database.bin');
    if (!raw) {
        // Nothing on disk: only the journaled bodies.
        chatBodyStore.loadFromDatabase(null);
        return;
    }
    const dbObj = await decodeDatabaseWithPersistentChatIds(raw, {
        createBackup: true,
    });
    await initChatStoreFromDisk(dbObj);
}

// Stub metadata fields a JSON Patch may legitimately touch on a `chats[i]`
// entry. Anything else is a chat-internal field — those live in chatBodyStore,
// not in dbCache, and should never appear in a /api/patch payload. Keep in
// sync with chatToStub on both server and client.
const STUB_METADATA_FIELDS = new Set(['id', 'name', '_stub', 'lastDate', 'folderId', 'modules']);

// Only add/replace/remove are produced by the legitimate patcher. move/copy
// could alias _stub or other chat-internal fields through `from`, bypassing
// the path-based field allowlist. Reject those op types outright on chat
// paths. test ops can also reveal/manipulate state; deny for symmetry.
const ALLOWED_CHAT_OP_TYPES = new Set(['add', 'replace', 'remove']);

const CHAT_FIELD_PATH_RE = /^\/characters\/\d+\/chats\/\d+\/([^/]+)/;

/**
 * Detect JSON Patch ops that mutate chat-internal fields (anything beyond
 * STUB_METADATA_FIELDS). Such ops are the loss vector: applying them to
 * dbCache leaves a metadata-only chat without `_stub`, which then bypasses
 * fullChat merge in reassembleFullDb and gets persisted as-is.
 *
 * Whole-chat ops (path = `/characters/N/chats/M` or `/characters/N/chats`)
 * are allowed — those replace/add/remove chat slots wholesale and the
 * reassemble guard takes care of validating the resulting state.
 *
 * The `_stub` field gets stricter treatment than other allowed fields: only
 * `add`/`replace` with literal value `true` is permitted. Any op that could
 * remove the flag or set it to a falsy value is itself the loss mechanism
 * (reassembleFullDb skips merge when `_stub` is falsy), so it must be
 * blocked at the patch boundary, not just at the persist boundary.
 *
 * `move`/`copy` ops are rejected wholesale on chat-internal paths because
 * the field-name allowlist on `path` alone can't catch a `from` that points
 * at `_stub` or another chat-internal field. Both `path` and `from` are
 * checked when present.
 */
function findChatInternalFieldOps(patch) {
    if (!Array.isArray(patch)) return [];
    const violations = [];
    for (const op of patch) {
        if (!op || typeof op !== 'object' || typeof op.path !== 'string') continue;

        const pathMatch = op.path.match(CHAT_FIELD_PATH_RE);
        const fromMatch = typeof op.from === 'string' ? op.from.match(CHAT_FIELD_PATH_RE) : null;
        if (!pathMatch && !fromMatch) continue;

        if (!ALLOWED_CHAT_OP_TYPES.has(op.op)) {
            violations.push({
                op: op.op,
                path: op.path,
                field: (pathMatch && pathMatch[1]) || (fromMatch && fromMatch[1]) || '',
                reason: 'disallowed op type on chat field',
            });
            continue;
        }

        if (pathMatch) {
            const field = pathMatch[1];
            if (!STUB_METADATA_FIELDS.has(field)) {
                violations.push({ op: op.op, path: op.path, field });
                continue;
            }
            if (field === '_stub') {
                if (op.op === 'remove') {
                    violations.push({ op: op.op, path: op.path, field, reason: 'remove _stub' });
                } else if ((op.op === 'add' || op.op === 'replace') && op.value !== true) {
                    violations.push({ op: op.op, path: op.path, field, reason: 'non-true _stub value' });
                }
            }
        }
    }
    return violations;
}

/**
 * Detect chats that lost their `_stub` flag without being upgraded to a real
 * Chat. reassembleFullDb skips merge when `_stub` is falsy, so persisting such
 * a chat would write metadata-only to disk and silently strip messages — the
 * exact data-loss path reported with PATCH `remove /chats/N/{message,...}` ops.
 *
 * A real Chat has `message` (Array). A real stub has `_stub === true`. Anything
 * with neither is a malformed in-between state; treat as a corruption signal.
 */
function findStubFlagLossChats(fullDb) {
    if (!fullDb?.characters) return [];
    const losses = [];
    for (let ci = 0; ci < fullDb.characters.length; ci++) {
        const char = fullDb.characters[ci];
        if (!char?.chats) continue;
        for (let chi = 0; chi < char.chats.length; chi++) {
            const chat = char.chats[chi];
            if (!chat || typeof chat !== 'object') continue;
            const isStub = chat._stub === true;
            const hasMessage = chat instanceof StoredChatBytes ? chat.hasMessageArray : Array.isArray(chat.message);
            if (!isStub && !hasMessage) {
                losses.push({
                    chaId: char.chaId,
                    charIndex: ci,
                    chatIndex: chi,
                    chatId: chat.id || null,
                });
            }
        }
    }
    return losses;
}

/**
 * Persist dbCache to disk with full chats merged back in.
 */
// Duration of the last successful debounced database write, reported with
// /api/patch responses for the client's save dashboard.
let lastDbPersistMs = null;
// See the root re-read loop in persistDbCacheWithChats.
const PERSIST_ROOT_PASSES = 3;

// Stage timer: each call returns the whole milliseconds since the previous
// call (or since startAt). /api/patch reports its stages to the client's save
// dashboard (saveMetrics.ts); the persist and database read log theirs.
function createStageLap(startAt = performance.now()) {
    let stageAt = startAt;
    return () => {
        const now = performance.now();
        const ms = Math.round(now - stageAt);
        stageAt = now;
        return ms;
    };
}

function formatStageTimings(timings) {
    return Object.entries(timings).map(([stage, ms]) => `${stage.replace(/Ms$/, '')} ${ms}`).join(' ');
}

function formatMegabytes(bytes) {
    return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

// Process memory for the timing lines: a machine being watched through its
// console cannot call the authenticated /api/debug/memory.
function formatProcessMemory() {
    const { rss, heapUsed } = process.memoryUsage();
    return `rss ${Math.round(rss / 1024 / 1024)}MB heap ${Math.round(heapUsed / 1024 / 1024)}MB`;
}

async function persistDbCacheWithChats(filePath, decodedKey) {
    if (!dbCache[filePath]) return;
    const persistStartedAt = performance.now();
    const lap = createStageLap(persistStartedAt);
    const timings = {};
    await ensureChatStore();
    // Read the root only after every await, and hydrate, write and rebuild
    // the chat store below without awaiting in between. A persist that ran
    // outside the storage queue (the old /api/read flush) let patches and
    // chat saves land while it waited: a root read before the wait wrote an
    // older state, and the store rebuilt from it reverted an acknowledged
    // chat body that the next persist then wrote. The archive rows (see
    // below) are therefore decoded before hydrating, again if the root was
    // replaced meanwhile.
    //
    // Every persist runs inside the storage queue now, so the root cannot
    // be replaced during these awaits; the re-read is defense in depth and
    // is capped at PERSIST_ROOT_PASSES, so a stream of replacements cannot
    // hold a persist indefinitely. After the last pass the latest root is
    // hydrated, still with no await before kvSet, with the rows decoded for
    // the root before it. That stays correct: those bodies only fill chats
    // the server holds no body for (applyArchivedChatBodies), and a chat
    // they miss stays a bodiless stub, which drops nothing from disk (every
    // body in the blob is in the chat store) and is filled from its row by
    // the next persist or cold load.
    let strippedDb;
    let archived = null;
    for (let pass = 1; ; pass++) {
        strippedDb = dbCache[filePath];
        if (!strippedDb) return;
        archived = null;
        if (decodedKey === 'database/database.bin') {
            const chatsView = reassembleChatShapes(strippedDb);
            if (findUnmergedArchivedChats(chatsView).length > 0) {
                archived = await loadArchivedChatBodies(chatsView).then((bodies) => ({ bodies }), (error) => ({ error }));
            }
        }
        if (dbCache[filePath] === strippedDb) break;
        if (pass >= PERSIST_ROOT_PASSES) {
            strippedDb = dbCache[filePath];
            if (!strippedDb) return;
            logger.warn(`[Persist] ${decodedKey}: root replaced during ${pass} archive-row decodes; writing the latest root`);
            break;
        }
    }
    timings.waitMs = lap();
    if (decodedKey === 'database/database.bin') {
        const planned = persistDatabaseWithPlan(filePath, strippedDb, archived);
        if (planned) {
            // A full-plan persist (or a blob stored raw) leaves no layout.
            if (!dbPersister.hasLayout()) scheduleLayoutDiscovery('persist');
            Object.assign(timings, planned.timings);
            lastDbPersistMs = Math.round(performance.now() - persistStartedAt);
            logger.debug(`[Persist] ${decodedKey} ${formatMegabytes(planned.bytes)} (${planned.mode}): ${formatStageTimings(timings)} total ${lastDbPersistMs} ms ${formatProcessMemory()}`);
            return;
        }
    }
    // No await from the token to acceptPersistedDatabase below. fullDb is
    // only guarded, encoded and accepted here, so unchanged chats stay
    // their stored bytes (no decode, no re-encode).
    const chatStoreToken = chatBodyStore.snapshotToken();
    let fullDb = hydrateDatabaseForDisk(strippedDb, { storedBytes: decodedKey === 'database/database.bin' });
    timings.hydrateMs = lap();

    if (decodedKey === 'database/database.bin') {
        assertDatabaseDiskGuards(filePath, findStubFlagLossChats(fullDb), archived);
        if (archived) fullDb = applyArchivedChatsForDisk(fullDb, archived.bodies, 'persist');
    }
    timings.guardsMs = lap();

    // No copy: kvSet binds the owned Buffer synchronously and keeps nothing.
    const data = encodeRisuSaveLegacyBuffer(fullDb);
    timings.encodeMs = lap();
    try {
        kvSet(decodedKey, data);
    } catch (err) {
        // Tag with BLOB size so the visibility layer can surface it to the user.
        // The dominant failure mode (better-sqlite3 INT_MAX) is size-driven.
        if (err && typeof err === 'object') {
            try { err.attemptedSize = data.length; } catch {}
        }
        throw err;
    }
    timings.kvSetMs = lap();
    // Refresh chatBodyStore from the persisted snapshot so subsequent
    // /api/chat-content GETs return the same metadata (folderId, modules)
    // that just hit disk. Without this, PATCH-only clears of stub fields
    // leave the store holding stale bodies, and hydration would resurrect
    // the cleared values until the next /api/read. Also retires the
    // journal of new chats that reached disk. fullDb shares its inline and
    // hybrid chats with the cached root, so their fixes go to the store's
    // copy only (fixInPlace false).
    if (decodedKey === 'database/database.bin') {
        chatBodyStore.acceptPersistedDatabase(fullDb, chatStoreToken);
        timings.storeMs = lap();
        lastDbPersistMs = Math.round(performance.now() - persistStartedAt);
        scheduleLayoutDiscovery('reference-persist');
    }
    logger.debug(`[Persist] ${decodedKey} ${formatMegabytes(data.length)}: ${formatStageTimings(timings)} total ${Math.round(performance.now() - persistStartedAt)} ms ${formatProcessMemory()}`);
}

// The disk guards of a database persist, shared by the reference and the
// planned path (same inputs, same messages, same failure sources).
// losses: findStubFlagLossChats of the hydrated database. archived: the
// archive-row decode of this persist (see persistDbCacheWithChats).
function assertDatabaseDiskGuards(filePath, losses, archived) {
    // Disk protection guard: abort persist when reassemble produced metadata-only
    // chats. Writing them would lock the loss in (next /api/read returns the
    // stripped chat with no `_stub`, so hydration never re-merges chatBodyStore).
    // Invalidate dbCache so the next request re-reads from disk and rebuilds a
    // consistent stub view; client receives 409 on next /api/patch via hash mismatch.
    if (losses.length > 0) {
        const sample = losses.slice(0, 3).map(l => `${l.chaId}/${l.chatId ?? l.chatIndex}`).join(', ');
        const err = new Error(
            `persist aborted: ${losses.length} chat(s) lost _stub flag without upgrade — `
            + `would silently strip messages on disk. sample=[${sample}]`
        );
        recordPersistFailure(err, 'persistDbCacheWithChats:stub-flag-loss');
        delete dbCache[filePath];
        throw err;
    }
    // A character that came back from the archive without its chats
    // registered in this process (e.g. server restarted in between) still
    // has bodiless `_stub` chats after reassembly. Its payload is intact
    // in kv: fill them from there instead of writing stubs over them.
    // Refusing the whole persist instead left every save failing with no
    // way out for the user. Only an unreadable row still aborts.
    if (archived?.error) {
        const error = archived.error;
        const err = new Error(`persist aborted: a deactivated character's archive row is unreadable — ${error?.message || error}`);
        recordPersistFailure(err, 'persistDbCacheWithChats:archive-unreadable');
        delete dbCache[filePath];
        throw err;
    }
}

// database.bin through db-persister.cjs (persistMode full-plan or
// incremental). Returns null when the reference path must write this
// persist: mode 'reference', a shape the composer leaves to the reference
// encoder, or a plan or commit that failed before anything was committed
// (logged; the reference path then writes the same state). The disk guards
// abort exactly as on the reference path. Synchronous from the store token
// to acceptPersisted.
const loggedPlanFallbacks = new Set();
function persistDatabaseWithPlan(filePath, strippedDb, archived) {
    const mode = currentPersistMode();
    if (mode === 'reference') {
        dbPersister.reset('mode');
        return null;
    }
    const fallBack = (stage, error) => {
        const key = `${stage}:${error?.code || error?.message}`;
        const text = `[Persist] ${stage} failed in ${mode} mode, writing with the reference encoder: ${error?.message || error}`;
        // A condition that repeats on every persist is logged once as a warning.
        if (loggedPlanFallbacks.has(key)) logger.debug(text);
        else {
            loggedPlanFallbacks.add(key);
            logger.warn(text);
        }
        dbPersister.reset(stage);
        return null;
    };
    let prepared;
    try {
        prepared = dbPersister.prepare(strippedDb, { mode, archivedBodies: archived && !archived.error ? archived.bodies : null });
    } catch (error) {
        return fallBack('plan', error);
    }
    if (!prepared) return null;
    assertDatabaseDiskGuards(filePath, prepared.losses, archived);
    try {
        chatBodyStore.assertPersistComplete({ root: strippedDb, written: prepared.written });
    } catch (error) {
        return fallBack('store check', error);
    }
    let committed;
    try {
        committed = dbPersister.commit(prepared, {
            // A recovery point from before the first write in this process
            // that copies bytes from the old blob.
            beforeFirstIncremental: ({ hashes }) => ensureRecoveryPointBeforeIncremental(hashes),
        });
    } catch (error) {
        return fallBack('commit', error);
    }
    if (PERSIST_VERIFY) {
        const mismatch = comparePlannedPersist(strippedDb, archived);
        if (mismatch) {
            persistVerifyFailures++;
            logger.error(`[Persist] verify: the ${mode} write differs from the reference encoder (${mismatch}); rewriting with the reference encoder`);
            dbPersister.reset('verify');
            return null;
        }
    }
    // The blob is written. A failure to update the store from here on is not
    // a failed persist: the store keeps its bodies (marked unwritten), and
    // the next persist writes them again.
    const storeStartedAt = performance.now();
    try {
        chatBodyStore.acceptPersisted({ token: prepared.token, root: strippedDb, written: prepared.written });
    } catch (error) {
        logger.error(`[Persist] database.bin was written, but updating the chat store after it failed: ${error?.message || error}`);
    }
    const { stats } = committed;
    return {
        mode,
        bytes: stats.total,
        timings: {
            encodeMs: Math.round(stats.encodeMs),
            chunkMs: Math.round(stats.chunkMs ?? 0),
            walkMs: Math.round(stats.walkMs ?? 0),
            commitMs: Math.round(stats.commitMs ?? 0),
            storeMs: Math.round(performance.now() - storeStartedAt),
        },
    };
}

// The recovery point the persister needs before the first commit of this
// process that copies bytes from the old blob: a snapshot of exactly that
// blob. `hashes` is its chunk list, which commitChunks then requires the
// live manifest to be. When the newest snapshot is stored as exactly that
// chunk list it already is that recovery point (the same bytes, and the
// newest snapshot is the one a trim always keeps), so no snapshot is taken:
// a forced snapshot costs seconds on a large database (the manifest copy,
// the trim, the plugin-storage half) and would also rotate out the oldest
// recovery point once per boot. Otherwise a forced snapshot, as before.
// The skip looks at the database blob only; the snapshot's plugin-storage
// half is from its own time, as for any snapshot.
let recoveryPointSkips = 0;
function ensureRecoveryPointBeforeIncremental(hashes) {
    let newest = null;
    let newestTs = -Infinity;
    for (const key of listSnapshotKeys()) {
        const tsRaw = parseInt(key.slice(DB_BACKUP_PREFIX.length, -4), 10);
        const ts = Number.isFinite(tsRaw) ? tsRaw : 0;
        if (ts > newestTs) {
            newest = key;
            newestTs = ts;
        }
    }
    if (newest && Array.isArray(hashes) && isChunkedAs(newest, hashes)) {
        recoveryPointSkips++;
        return { created: false, reason: 'newest-snapshot-matches', key: newest };
    }
    return createBackupAndRotate({ force: true });
}

// PERSIST_VERIFY: database.bin as committed against the bytes the reference
// path writes for the same state, and its manifest against cdcSplit of
// those bytes. Returns a description of the first difference, or null.
function comparePlannedPersist(strippedDb, archived) {
    let fullDb = hydrateDatabaseForDisk(strippedDb, { storedBytes: true });
    if (archived && !archived.error) fullDb = applyArchivedChatBodies(fullDb, archived.bodies).db;
    const expected = encodeRisuSaveLegacyBuffer(fullDb);
    const actual = kvGet('database/database.bin');
    if (!actual || !actual.equals(expected)) {
        let at = 0;
        const limit = Math.min(expected.length, actual?.length ?? 0);
        while (at < limit && expected[at] === actual[at]) at++;
        return `bytes differ at ${at} of ${expected.length} (written ${actual?.length ?? 0})`;
    }
    if (dbBlob.isChunked()) {
        const hashes = dbBlob.readManifestWithLengths().hashes;
        const reference = cdcSplit(expected);
        if (hashes.length !== reference.length || reference.some((c, i) => c.hash !== hashes[i])) return 'the chunk list differs from cdcSplit';
    }
    return null;
}

function scheduleDatabasePersist(source = 'database', delay = SAVE_INTERVAL) {
    if (saveTimers[DB_HEX_KEY]) clearTimeout(saveTimers[DB_HEX_KEY]);
    const timer = setTimeout(() => {
        queueStorageOperation(async () => {
            if (saveTimers[DB_HEX_KEY] !== timer) return;
            let failed = false;
            try {
                await persistDbCacheWithChats(DB_HEX_KEY, 'database/database.bin');
                clearPersistFailure();
                try { createBackupAndRotate(); }
                catch (backupError) { logger.warn(`[${source}] Backup rotation failed:`, backupError); }
            } catch (error) {
                logger.error(`[${source}] Error saving database.bin:`, error);
                recordPersistFailure(error, source);
                failed = true;
            } finally {
                // A failed persist keeps its spent handle, as the patch and
                // chat-content timers do: it is the record that memory is
                // ahead of disk. A guard that dropped the root leaves nothing
                // to retry, and without the handle the next cold load
                // (loadDbCacheIfMissing) rebuilt the chat store over the
                // bodies acknowledged since the last persist.
                if (!failed && saveTimers[DB_HEX_KEY] === timer) delete saveTimers[DB_HEX_KEY];
            }
            if (failed) retryDatabasePersistLater(source, timer);
        }).catch((error) => logger.error(`[${source}] Storage queue failed:`, error));
    }, delay);
    saveTimers[DB_HEX_KEY] = timer;
}

// Manifest edits need the canonical client-view cache. Reuses the shared cold
// loader so the decode/strip path stays identical to /api/read and /api/patch;
// callers must already hold the storage queue.
async function ensureDatabaseCache() {
    if (!(await loadDbCacheIfMissing())) throw new Error('Database not found');
    return dbCache[DB_HEX_KEY];
}

function locateAssetManifestOwner(database, kind, ownerId) {
    if (kind === 'module') {
        const index = (database.modules || []).findIndex((owner, i) => moduleOwnerId(owner, i) === ownerId);
        return { collectionKey: 'modules', index, descriptorKey: 'assetManifest', nested: false };
    }
    if (kind === 'character') {
        const index = (database.characters || []).findIndex((owner, i) => characterOwnerId(owner, i) === ownerId);
        return { collectionKey: 'characters', index, descriptorKey: 'additionalAssetManifest', nested: false };
    }
    if (kind === 'persona-module') {
        const index = (database.personas || []).findIndex((owner, i) => personaOwnerId(owner, i) === ownerId);
        return { collectionKey: 'personas', index, descriptorKey: 'assetManifest', nested: true };
    }
    return null;
}

function replaceCachedAssetManifestDescriptor(database, kind, ownerId, descriptor) {
    const location = locateAssetManifestOwner(database, kind, ownerId);
    if (!location || location.index < 0) {
        const error = new Error(`Asset manifest owner not found in database cache: ${kind}/${ownerId}`);
        error.code = 'MANIFEST_VALIDATION';
        throw error;
    }
    const currentList = database[location.collectionKey];
    const currentOwner = currentList[location.index];
    let nextOwner;
    if (location.nested) {
        nextOwner = {
            ...currentOwner,
            embeddedModule: {
                ...currentOwner.embeddedModule,
                [location.descriptorKey]: descriptor,
            },
        };
    } else {
        nextOwner = { ...currentOwner, [location.descriptorKey]: descriptor };
    }
    const nextList = currentList.slice();
    nextList[location.index] = nextOwner;
    return {
        nextDatabase: { ...database, [location.collectionKey]: nextList },
        collectionKey: location.collectionKey,
    };
}

function shouldCompress(req, res) {
    // A database payload for a browser on this machine (isTrueLoopbackRequest).
    if (res.locals && res.locals.skipCompression) {
        return false;
    }
    // Proxy/hub-proxy: pass through external responses without compression.
    // Original upstream server has no compression middleware at all,
    // so proxy responses were never compressed in the first place.
    const url = req.originalUrl || req.url;
    if (url.startsWith('/proxy') || url.startsWith('/hub-proxy') || url.startsWith('/api/backup/export') || url.startsWith('/api/backup/server/download/')) {
        return false;
    }
    // A Proton share is already a compressed archive, so gzip buys nothing and
    // costs the content-length the client's progress bar reads.
    if (url.startsWith('/api/import/proton/download')) {
        return false;
    }

    const contentType = String(res.getHeader('Content-Type') || '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
        return false;
    }
    // NDJSON endpoints (backup import/restore, inlay bulk compression) emit
    // small per-line events and rely on real-time flushes — keepalive
    // heartbeats in particular must reach reverse proxies before their
    // response timeout fires. gzip would buffer those lines until enough
    // bytes accumulated for an efficient compression block, defeating the
    // 502-avoidance the streaming endpoints were built for. compressible's
    // mime-db happens not to list application/x-ndjson today (so this is
    // a no-op in practice) but a future dep upgrade could flip it on.
    // Exception: the plugin-storage dump is a bulk transfer the client reads
    // to the end (no heartbeats), and long-term-memory plugins push it to
    // hundreds of MB of text — over a remote link gzip pays off (#93).
    if (contentType.includes('application/x-ndjson')) {
        if (url.split('?')[0] === '/api/plugin-storage/all') {
            return true;
        }
        return false;
    }
    // Already-compressed media formats: gzip adds CPU cost with ~0% size gain
    if (contentType.startsWith('image/') || contentType.startsWith('video/') || contentType.startsWith('audio/')) {
        return false;
    }
    if (contentType.includes('application/octet-stream') || contentType.includes(BOOT_CONTENT_TYPE)) {
        return true;
    }
    return compression.filter(req, res);
}

// Request activity, for the persister's idle audit (dbPersister above).
app.use((req, res, next) => {
    lastRequestAt = Date.now();
    next();
});
// Someone using the app, for the laptop's night-time sleep (laptop-switch.cjs).
const laptopUse = createUseTracker();
app.use(laptopUse.middleware);
app.use(compression({
    filter: shouldCompress,
}));
// Vite 산출물은 해시 파일명이므로 /assets는 장기 캐시 안전
app.use('/assets', express.static(path.join(process.cwd(), 'dist/assets'), {
    maxAge: '1y',
    immutable: true,
}));
app.use(express.static(path.join(process.cwd(), 'dist'), {index: false, maxAge: 0}));
// Refuse writes from a tab still running an older client build (see
// build-fence.cjs). Before the body parsers, so a refused body is never read.
const readServedBuildId = createBuildIdReader({ file: path.join(process.cwd(), 'dist', BUILD_ID_FILE_NAME) });
const startupBuildId = readServedBuildId();
console.log(startupBuildId
    ? `[BuildFence] serving client build ${startupBuildId}`
    : `[BuildFence] no dist/${BUILD_ID_FILE_NAME}; writes from older client builds are not refused`);
app.use(createBuildFence({ readBuildId: readServedBuildId, logger }));
app.use(express.json({ limit: '100mb' }));

// PocketRisu -> Termux native Android notification
app.post('/api/termux-notify', async (req, res) => {
    if (!await checkAuth(req, res)) return;

    // A request relayed through a local reverse proxy arrives with a loopback
    // remoteAddress even when the browser is remote, so any forwarded request
    // counts as non-local.
    const isLoopback =
        !req.headers['x-forwarded-for'] &&
        isLoopbackAddress(String(req.socket.remoteAddress || ''));

    if (!isLoopback) {
        return res.status(403).json({ error: 'localhost only' });
    }

    const prefix = process.env.PREFIX;

    if (!prefix) {
        return res.status(503).json({
            error: 'Termux environment not available'
        });
    }

    const bin = path.join(prefix, 'bin', 'termux-notification');

    if (!existsSync(bin)) {
        return res.status(503).json({
            error: 'termux-notification not installed'
        });
    }

    const elapsedMs = Number(req.body?.elapsedMs);

    const elapsedText = Number.isFinite(elapsedMs)
        ? `${(elapsedMs / 1000).toFixed(1)}s`
        : 'time unavailable';

    const character =
        typeof req.body?.character === 'string'
            ? req.body.character.trim().slice(0, 80)
            : '';

    const title = character
        ? `PocketRisu · ${character}`
        : 'PocketRisu';

    // Reuse one notification slot so repeated responses do not stack.
    const child = spawn(bin, [
        '--id', '8472',
        '--title', title,
        '--content', `Response complete · ${elapsedText}`,
        '--priority', 'high',
        '--sound'
    ], {
        stdio: 'ignore'
    });

    let replied = false;

    child.once('error', (error) => {
        console.error('[TermuxNotify]', error);

        if (!replied) {
            replied = true;
            res.status(500).json({
                error: 'notification failed'
            });
        }
    });

    child.once('close', (code) => {
        if (!replied) {
            replied = true;
            res.status(code === 0 ? 200 : 500).json({
                ok: code === 0
            });
        }
    });
});

app.use((req, res, next) => {
    // Skip express.raw() for backup import — it must stream, not buffer into memory
    if (req.path === '/api/backup/import') return next();
    return express.raw({ type: 'application/octet-stream', limit: '2gb' })(req, res, next);
});
app.use(express.text({ limit: '100mb' }));
const {pipeline} = require('stream/promises')
const sslPath = path.join(process.cwd(), 'server/node/ssl/certificate');
const hubURL = 'https://sv.risuai.xyz';

let password = ''

// Ensure /save/ exists for password file and migration source
const savePath = path.join(process.cwd(), "save")
if(!existsSync(savePath)){
    mkdirSync(savePath)
}

// Patch sync normally persists only database.bin, but the protocol accepts
// other KV paths too. Drain every accepted debounce before an import/migration
// barrier starts so an old delayed write cannot land in the replacement DB.
async function flushPendingStorageOperations() {
    const pendingPaths = Object.keys(saveTimers);
    if (pendingPaths.includes(DB_HEX_KEY)) await flushPendingDb();

    for (const filePath of pendingPaths) {
        if (filePath === DB_HEX_KEY || !saveTimers[filePath]) continue;
        const pendingTimer = saveTimers[filePath];
        clearTimeout(pendingTimer);
        if (!Object.prototype.hasOwnProperty.call(dbCache, filePath)) continue;
        const decodedKey = Buffer.from(filePath, 'hex').toString('utf-8');
        const data = encodeRisuSaveLegacyBuffer(dbCache[filePath]);
        try {
            kvSet(decodedKey, data);
        } catch (error) {
            if (error && typeof error === 'object') {
                try { error.attemptedSize = data.length; } catch {}
            }
            throw error;
        }
        if (saveTimers[filePath] === pendingTimer) delete saveTimers[filePath];
    }
}

let exclusiveStorageReason = null;
function rejectDuringExclusiveStorage(req, res, next) {
    if (!exclusiveStorageReason) return next();
    res.status(409).json({ error: `Storage is temporarily locked for ${exclusiveStorageReason}` });
}

function beginExclusiveStorage(reason) {
    if (exclusiveStorageReason) return false;
    exclusiveStorageReason = reason;
    // Backup imports, migrations and cleanups rewrite storage wholesale: an
    // import open now may no longer delete anything when it is cancelled.
    importAssetJournal.markUnsafe(reason);
    return true;
}

async function acquireExclusiveStorage(reason) {
    if (!beginExclusiveStorage(reason)) return false;
    try {
        // Reserving the flag first prevents new mutable queue admissions. The
        // barrier then waits for operations admitted earlier and persists every
        // accepted debounce before the exclusive caller touches SQLite/files.
        await queueStorageOperation(flushPendingStorageOperations);
        return true;
    } catch (error) {
        endExclusiveStorage(reason);
        throw error;
    }
}

function endExclusiveStorage(reason) {
    if (exclusiveStorageReason === reason) exclusiveStorageReason = null;
}

// ─── External asset providers ───────────────────────────────────────────────
// Provider credentials/config stay server-side and are intentionally excluded
// from backups. The portable backup entry contains only the small content
// manifest; a restored instance can point the same provider ID at a new root.
const EXTERNAL_ASSET_MANIFEST_KEY = 'external-assets/manifest.v1.json';
const EXTERNAL_ASSET_BACKUP_NAME = 'external_manifest.v1.json';
const externalAssetManifestStore = createSqliteManifestStore({
    db: sqliteDb,
    key: EXTERNAL_ASSET_MANIFEST_KEY,
});
const externalAssetStateDir = path.join(savePath, 'external-assets');
const externalAssetConfigPath = path.join(externalAssetStateDir, 'config.json');
const defaultExternalAssetTrashDir = 'save/external-assets/trash';
// Keep the built-in store under save/, which both portable updater paths
// preserve. A user may still configure another filesystem folder explicitly.
const defaultExternalAssetRoot = 'save/external-assets/store';
let externalAssetRuntime = null;
let externalAssetRuntimePromise = null;
let externalAssetConfigGeneration = 0;
let externalAssetMigrationInProgress = false;
const externalAssetMigrationJournal = createExternalAssetMigrationJournal({ db: sqliteDb });
const recoveredExternalAssetMigrations = externalAssetMigrationJournal.recoverInterrupted();
if (recoveredExternalAssetMigrations > 0) {
    logger.warn(`[ExternalAssets] Recovered ${recoveredExternalAssetMigrations} interrupted migration job(s)`);
}
const externalAssetPlanningWorkers = new Map();
const externalAssetPlanningProgress = new Map();
let externalAssetStageRunner = null;
let externalAssetStageJobId = null;
let externalAssetVerificationRunner = null;
let externalAssetVerificationJobId = null;
let externalAssetFinalizeWorker = null;

function refreshExternalAssetMigrationBusy() {
    externalAssetMigrationInProgress = externalAssetPlanningWorkers.size > 0
        || externalAssetStageRunner !== null
        || externalAssetVerificationJobId !== null
        || externalAssetFinalizeWorker !== null;
    // A migration copies and re-points assets: an open import may no longer
    // delete anything when it is cancelled.
    if (externalAssetMigrationInProgress) importAssetJournal.markUnsafe('external asset migration');
}

function defaultExternalAssetConfig() {
    return {
        version: 1,
        enabled: true,
        activeProvider: 'local',
        trashRoot: defaultExternalAssetTrashDir,
        cacheMaxBytes: 64 * 1024 * 1024,
        retryCount: 2,
        providers: {
            local: { type: 'filesystem', root: defaultExternalAssetRoot },
        },
    };
}

function normalizeExternalAssetConfig(input) {
    const source = input && typeof input === 'object' ? input : {};
    const defaults = defaultExternalAssetConfig();
    const providers = source.providers && typeof source.providers === 'object' && !Array.isArray(source.providers)
        ? source.providers
        : defaults.providers;
    const activeProvider = typeof source.activeProvider === 'string' && source.activeProvider
        ? source.activeProvider
        : defaults.activeProvider;
    const cacheMaxBytesRaw = Number(source.cacheMaxBytes);
    const retryCountRaw = Number(source.retryCount);
    const trashRoot = typeof source.trashRoot === 'string' && source.trashRoot.trim()
        ? source.trashRoot.trim()
        : defaults.trashRoot;
    return {
        version: 1,
        enabled: source.enabled !== false,
        activeProvider,
        trashRoot,
        cacheMaxBytes: Number.isFinite(cacheMaxBytesRaw)
            ? Math.min(2 * 1024 * 1024 * 1024, Math.max(0, Math.floor(cacheMaxBytesRaw)))
            : defaults.cacheMaxBytes,
        retryCount: Number.isFinite(retryCountRaw)
            ? Math.min(10, Math.max(0, Math.floor(retryCountRaw)))
            : defaults.retryCount,
        providers,
    };
}

async function readExternalAssetConfig() {
    try {
        return normalizeExternalAssetConfig(JSON.parse(await fs.readFile(externalAssetConfigPath, 'utf-8')));
    } catch (error) {
        if (error?.code !== 'ENOENT') logger.warn('[ExternalAssets] Invalid config; using safe defaults', error);
        return defaultExternalAssetConfig();
    }
}

async function writeExternalAssetConfig(input) {
    const current = await readExternalAssetConfig();
    const incomingProviders = input?.providers && typeof input.providers === 'object' && !Array.isArray(input.providers)
        ? input.providers
        : null;
    const mergedProviders = { ...current.providers };
    if (incomingProviders) {
        for (const [id, incoming] of Object.entries(incomingProviders)) {
            const previous = current.providers[id];
            const cleanIncoming = incoming && typeof incoming === 'object'
                ? Object.fromEntries(Object.entries(incoming).filter(([key]) => key !== 'hasCredentials'))
                : incoming;
            const sameType = previous && cleanIncoming && typeof cleanIncoming === 'object'
                && previous.type === cleanIncoming.type;
            const merged = sameType
                ? { ...previous, ...cleanIncoming }
                : cleanIncoming;
            // Status responses never expose credential values. Omitting the
            // field on update means "keep the server-side headers"; an
            // explicit {} still clears them.
            if (sameType && previous?.headers && incoming && typeof incoming === 'object'
                && !Object.prototype.hasOwnProperty.call(incoming, 'headers')) {
                merged.headers = previous.headers;
            }
            mergedProviders[id] = merged;
        }
    }
    const next = normalizeExternalAssetConfig({ ...current, ...input, providers: mergedProviders });
    if (!next.providers[next.activeProvider]) throw new Error('Active external asset provider is not configured');
    // Validate every provider before replacing the last known-good config.
    Object.entries(next.providers).forEach(([id, provider]) => {
        createConfiguredExternalProvider(id, provider, next.retryCount);
    });
    await fs.mkdir(externalAssetStateDir, { recursive: true });
    const tempPath = `${externalAssetConfigPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(next, null, 2), 'utf-8');
    let invalidatedJobs = 0;
    try {
        // Invalidate first. If this SQLite write fails, the new provider config
        // must not become visible while an old staged-verified receipt remains
        // publishable. A later rename failure merely causes a conservative
        // recheck against the unchanged provider, which is safe.
        invalidatedJobs = externalAssetMigrationJournal.invalidateStagedVerifications();
        await fs.rename(tempPath, externalAssetConfigPath);
    } catch (error) {
        await fs.unlink(tempPath).catch(() => {});
        throw error;
    }
    // Once the atomic rename commits, runtime invalidation is unconditional;
    // no later bookkeeping is allowed to leave the file and memory divergent.
    externalAssetConfigGeneration++;
    externalAssetRuntime = null;
    externalAssetRuntimePromise = null;
    if (invalidatedJobs > 0) {
        logger.warn(`[ExternalAssets] Provider configuration changed; invalidated ${invalidatedJobs} unpublished verification receipt set(s)`);
    }
    return next;
}

function publicExternalAssetConfig(config) {
    return {
        ...config,
        providers: Object.fromEntries(Object.entries(config.providers || {}).map(([id, provider]) => {
            if (!provider || typeof provider !== 'object') return [id, provider];
            const { headers, ...safeProvider } = provider;
            return [id, {
                ...safeProvider,
                hasCredentials: !!headers && Object.keys(headers).length > 0,
            }];
        })),
    };
}

function createConfiguredExternalProvider(id, provider, retryCount) {
    if (!provider || typeof provider !== 'object') throw new Error(`Invalid external asset provider: ${id}`);
    switch (provider.type) {
        case 'filesystem':
            return createFilesystemProvider({ id, rootDir: provider.root || defaultExternalAssetRoot });
        case 'http':
            if (provider.headers !== undefined) {
                if (!provider.headers || typeof provider.headers !== 'object' || Array.isArray(provider.headers)
                    || Object.values(provider.headers).some((value) => typeof value !== 'string')) {
                    throw new Error(`HTTP provider headers must be a string-to-string object: ${id}`);
                }
            }
            return createHttpProvider({
                id,
                baseUrl: provider.baseUrl,
                headers: provider.headers || {},
                allowPut: provider.readOnly !== true,
                publicRead: provider.publicRead === true,
                timeoutMs: provider.timeoutMs,
                retry: { attempts: retryCount + 1 },
            });
        case 'android-saf':
            return createAndroidSafProvider({ id });
        default:
            throw new Error(`Unsupported external asset provider type: ${String(provider.type)}`);
    }
}

async function getExternalAssetRuntime() {
    if (externalAssetRuntime) return externalAssetRuntime;
    if (externalAssetRuntimePromise) return externalAssetRuntimePromise;
    const generation = externalAssetConfigGeneration;
    const building = (async () => {
        const config = await readExternalAssetConfig();
        const providers = Object.entries(config.providers).map(([id, provider]) => (
            createConfiguredExternalProvider(id, provider, config.retryCount)
        ));
        const manifestStore = externalAssetManifestStore;
        const service = createExternalAssetService({
            providers,
            manifestStore,
            trashDir: config.trashRoot,
            readInternal: async (key) => kvGet(key),
            statInternal: async (key) => {
                const size = kvSize(key);
                return Number.isFinite(size) ? { size } : null;
            },
            cacheMaxBytes: config.cacheMaxBytes,
            retry: { attempts: config.retryCount + 1 },
        });
        const runtime = { config, providers, manifestStore, service };
        if (generation === externalAssetConfigGeneration) externalAssetRuntime = runtime;
        return runtime;
    })();
    externalAssetRuntimePromise = building;
    try {
        const runtime = await building;
        if (generation !== externalAssetConfigGeneration) return getExternalAssetRuntime();
        return runtime;
    } finally {
        if (externalAssetRuntimePromise === building) externalAssetRuntimePromise = null;
    }
}

async function externalAssetStatus() {
    const runtime = await getExternalAssetRuntime();
    const stats = await runtime.manifestStore.stats();
    const configuredProviderIds = new Set(runtime.providers.map((provider) => provider.id));
    const missingProviders = [...new Set(stats.providerIds
        .filter((id) => typeof id === 'string' && !configuredProviderIds.has(id)))];
    return {
        config: publicExternalAssetConfig(runtime.config),
        providerCapabilities: Object.fromEntries(runtime.providers.map((provider) => [provider.id, {
            ...provider.capabilities,
            type: provider.type,
            available: provider.capabilities?.unsupported !== true,
        }])),
        manifest: {
            count: stats.count,
            bytes: stats.bytes,
            verified: stats.verified,
            fallback: stats.fallback,
            migrations: stats.migrationIds.map((id) => ({ id })),
            missingProviders,
        },
        cache: {
            entries: runtime.service.cache.size,
            bytes: runtime.service.cache.sizeBytes,
            maxBytes: runtime.service.cache.maxBytes,
        },
    };
}

async function externalAssetReferenceHealth(dbObj) {
    const uris = [...new Set(collectExternalAssetReferences(dbObj).map((reference) => reference.value))];
    if (uris.length === 0) {
        return {
            references: 0,
            mapped: 0,
            missingManifest: 0,
            missingProviders: [],
            unavailableProviders: [],
            unavailableAssets: 0,
            availabilityChecked: 0,
            requiresConfiguration: false,
        };
    }
    const runtime = await getExternalAssetRuntime();
    const records = new Map((await runtime.manifestStore.getMany(uris)).map((entry) => [entry.uri, entry]));
    const missingManifestUris = uris.filter((uri) => !records.has(uri));
    const providers = new Map(runtime.providers.map((provider) => [provider.id, provider]));
    const configured = new Set(providers.keys());
    const missingProviders = [...new Set(uris
        .map((uri) => parseExternalAssetUri(uri).providerId)
        .filter((providerId) => !configured.has(providerId)))];

    // A fresh install always has a provider named `local`, so checking IDs
    // alone incorrectly reports a restored manifest as healthy even when none
    // of its content-addressed files were copied. Probe a bounded sample per
    // provider (all current providers support cheap HEAD/stat) and surface a
    // configuration warning before the UI reloads into broken images.
    const RESTORE_HEALTH_SAMPLE_PER_PROVIDER = 8;
    const candidatesByProvider = new Map();
    for (const uri of uris) {
        const record = records.get(uri);
        if (!record) continue;
        const parsed = parseExternalAssetUri(uri);
        if (!providers.has(parsed.providerId)) continue;
        if (!candidatesByProvider.has(parsed.providerId)) candidatesByProvider.set(parsed.providerId, []);
        const candidates = candidatesByProvider.get(parsed.providerId);
        if (candidates.length < RESTORE_HEALTH_SAMPLE_PER_PROVIDER) candidates.push({ parsed, record });
    }

    const unavailableProviders = new Set();
    const unavailableSamples = [];
    let availabilityChecked = 0;
    for (const [providerId, candidates] of candidatesByProvider) {
        const provider = providers.get(providerId);
        if (!provider?.capabilities || provider.capabilities.stat !== true || provider.capabilities.unsupported) {
            unavailableProviders.add(providerId);
            unavailableSamples.push({ uri: candidates[0]?.parsed.uri, error: 'Provider does not support availability checks' });
            continue;
        }
        for (const { parsed, record } of candidates) {
            availabilityChecked++;
            try {
                const info = await provider.stat(parsed.hash);
                if (Number.isInteger(record.size) && Number.isFinite(info?.size) && info.size !== record.size) {
                    throw new Error(`size mismatch: expected ${record.size}, received ${info.size}`);
                }
            } catch (error) {
                unavailableProviders.add(providerId);
                unavailableSamples.push({
                    uri: parsed.uri,
                    error: error?.message || String(error),
                });
                // One inaccessible object is enough to make this provider's
                // restore health uncertain; avoid more remote retries here.
                break;
            }
        }
    }
    return {
        references: uris.length,
        mapped: uris.length - missingManifestUris.length,
        missingManifest: missingManifestUris.length,
        missingManifestSamples: missingManifestUris.slice(0, 20),
        missingProviders,
        unavailableProviders: [...unavailableProviders],
        unavailableAssets: unavailableSamples.length,
        unavailableSamples: unavailableSamples.slice(0, 20),
        availabilityChecked,
        requiresConfiguration: missingProviders.length > 0 || unavailableProviders.size > 0,
    };
}

// ─── Read-only asset doctor ────────────────────────────────────────────────
// Jobs keep only references and small result records. Asset bytes are never
// accumulated: a bounded sample is loaded one object at a time for hash/decode
// verification, while every unique object receives a cheap KV size or
// provider stat/HEAD check.
const assetDoctorJobs = new Map();
let activeAssetDoctorJobId = null;
const ASSET_DOCTOR_MAX_PUBLIC_ISSUES = 200;
const ASSET_DOCTOR_MAX_JOBS = 6;

function publicAssetDoctorJob(job) {
    if (!job) return null;
    const result = job.result ? {
        summary: job.result.summary,
        samplePolicy: job.result.samplePolicy,
        issues: job.result.issues.slice(0, ASSET_DOCTOR_MAX_PUBLIC_ISSUES),
        issuesTruncated: (job.result.issuesOmitted || 0)
            + Math.max(0, job.result.issues.length - ASSET_DOCTOR_MAX_PUBLIC_ISSUES),
    } : null;
    return {
        id: job.id,
        status: job.status,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        progress: job.progress,
        result,
        error: job.error,
        repair: job.repair || null,
    };
}

function trimAssetDoctorJobs() {
    const completed = [...assetDoctorJobs.values()]
        .filter((job) => job.id !== activeAssetDoctorJobId && ['completed', 'failed'].includes(job.status))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    for (const job of completed.slice(ASSET_DOCTOR_MAX_JOBS)) assetDoctorJobs.delete(job.id);
}

async function captureAssetDoctorReferences(job) {
    // Flush accepted writes first, then let a worker thread decode and walk a
    // SQLite WAL snapshot. Large chats therefore cannot freeze the Node event
    // loop or prevent ordinary chat/API traffic while references are gathered.
    await queueStorageOperation(flushPendingDb);
    const result = await runExternalAssetWorker(
        'asset-doctor-reference-worker.cjs',
        { dbPath: path.join(savePath, 'risuai.db') },
        (progress) => {
            job.progress = {
                phase: progress.phase || 'collecting-references',
                current: Number(progress.current) || 0,
                total: Number(progress.total) || 1,
            };
            job.updatedAt = Date.now();
        },
    );
    job.progress = { phase: 'references-collected', current: 1, total: 1 };
    job.updatedAt = Date.now();
    return result.references;
}

async function runAssetDoctorJob(job, scanOptions) {
    try {
        job.status = 'running';
        job.updatedAt = Date.now();
        const references = await captureAssetDoctorReferences(job);
        const runtime = await getExternalAssetRuntime();
        const manifestEntries = await runtime.manifestStore.list();
        job.progress = { phase: 'checking', current: 0, total: new Set(references.map((ref) => ref.value)).size };
        job.result = await diagnoseAssetReferences({
            references,
            manifestEntries,
            providers: runtime.service.providers,
            service: runtime.service,
            statInternal: async (key) => {
                const size = kvSize(key);
                return Number.isFinite(size) ? { size } : null;
            },
            readInternal: async (key) => kvGet(key),
            // wasm-vips performs a real decode. The generated 320px buffer is
            // immediately discarded; only the bounded sample reaches here.
            decodeImage: async (data) => { await generateThumbnail(Buffer.from(data)); },
            sampleLimit: scanOptions.sampleLimit,
            maxSampleBytes: scanOptions.maxSampleBytes,
            concurrency: 4,
            onProgress: (progress) => {
                job.progress = progress;
                job.updatedAt = Date.now();
            },
        });
        job.status = 'completed';
        job.progress = {
            phase: 'completed',
            current: job.result.summary.uniqueAssets,
            total: job.result.summary.uniqueAssets,
        };
        job.updatedAt = Date.now();
    } catch (error) {
        logger.error('[AssetDoctor] Diagnosis failed', error);
        job.status = 'failed';
        job.error = error?.message || String(error);
        job.updatedAt = Date.now();
    } finally {
        if (activeAssetDoctorJobId === job.id) activeAssetDoctorJobId = null;
        trimAssetDoctorJobs();
    }
}

async function writeAssetDoctorJournal(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(value, null, 2), 'utf-8');
    await fs.rename(temp, file);
}

// Server-side backup directory (outside save/ to avoid bloating updater copies).
// Configurable at runtime via the kv key `config/server-backup-path`. When the
// user changes the path the old directory is left in place (existing backups
// stay where they were); only future backups land at the new path.
const DEFAULT_BACKUPS_DIR = path.join(process.cwd(), "backups");
const BACKUP_PATH_CONFIG_KEY = 'config/server-backup-path';
const MANAGED_BACKUP_PATH_ROOTS = new Set(['server', 'dist', 'scripts', 'bin', 'node_modules', '.update-tmp']);
// Plaintext marker the updater reads to preserve a custom in-tree backup dir
// during in-place updates. KV lives inside the SQLite DB so the updater (which
// runs without npm deps) can't read it; this marker bridges that gap.
const BACKUP_PATH_MARKER = path.join(savePath, '__backup_path');

function readBackupsDirConfig() {
    try {
        const raw = kvGet(BACKUP_PATH_CONFIG_KEY);
        if (!raw) return DEFAULT_BACKUPS_DIR;
        const text = Buffer.from(raw).toString('utf-8').trim();
        return text || DEFAULT_BACKUPS_DIR;
    } catch { return DEFAULT_BACKUPS_DIR; }
}

function writeBackupPathMarker(absPath) {
    try {
        require('fs').writeFileSync(BACKUP_PATH_MARKER, absPath, 'utf-8');
    } catch {
        // Best-effort; marker absence only means the updater falls back to the
        // hard-coded `backups` keep — same as before this feature existed.
    }
}

function isManagedBackupPath(absPath) {
    const rel = path.relative(process.cwd(), absPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
    if (!rel) return true;
    return MANAGED_BACKUP_PATH_ROOTS.has(rel.split(path.sep)[0]);
}

let backupsDir = readBackupsDirConfig();
if(!existsSync(backupsDir)){
    try { mkdirSync(backupsDir, { recursive: true }); }
    catch { backupsDir = DEFAULT_BACKUPS_DIR; mkdirSync(backupsDir, { recursive: true }); }
}
writeBackupPathMarker(backupsDir);
const BACKUP_FILENAME_REGEX = /^risu-backup-\d+\.bin$/;

// A server restart mid-save (the update popup lets a user start a backup and
// then update) leaves `risu-backup-<ts>.bin.tmp` behind: invisible in the
// backup list, never cleaned. Sweep only stale ones — a fresh .tmp may belong
// to a save still running in another instance.
function sweepStaleBackupTmp() {
    const STALE_MS = 60 * 60 * 1000;
    try {
        for (const name of readdirSync(backupsDir)) {
            if (!/^risu-backup-\d+\.bin\.tmp$/.test(name)) continue;
            const full = path.join(backupsDir, name);
            try {
                if (Date.now() - statSync(full).mtimeMs < STALE_MS) continue;
                unlinkSync(full);
                console.log(`[Server Backup] Removed stale temp file: ${name}`);
            } catch { /* in use or already gone */ }
        }
    } catch { /* directory unreadable: nothing to sweep */ }
}
sweepStaleBackupTmp();

// Top-level app-root entry holding a custom backup directory (null when the
// directory is the default, outside the app root, or inside managed files),
// so an in-app self-update preserves it exactly like scripts/updater.cjs does.
function customBackupKeepEntry(rootDir) {
    const rel = path.relative(rootDir, path.resolve(backupsDir));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const top = rel.split(path.sep)[0];
    if (!top || MANAGED_BACKUP_PATH_ROOTS.has(top)) return null;
    return top;
}

const passwordPath = path.join(process.cwd(), 'save', '__password')
if(existsSync(passwordPath)){
    password = readFileSync(passwordPath, 'utf-8')
}

// ── NodeOnly: server-side JWT (HMAC-SHA256) ─────────────────────────────────
// Upstream uses client-side ECDSA JWT via crypto.subtle, which requires
// Secure Context (HTTPS or localhost). NodeOnly needs HTTP remote access,
// so we moved JWT signing/verification to the server using HMAC-SHA256.
// If upstream changes its auth flow, this section needs manual sync.
// Related: createServerJwt(), checkAuth(), /api/login, /api/token/refresh
const jwtSecretPath = path.join(savePath, '__jwt_secret')
let jwtSecret
if (existsSync(jwtSecretPath)) {
    jwtSecret = readFileSync(jwtSecretPath, 'utf-8').trim()
} else {
    jwtSecret = nodeCrypto.randomBytes(64).toString('hex')
    writeFileSync(jwtSecretPath, jwtSecret, 'utf-8')
}

// ── Instance ID for anonymous usage analytics ────────────────────────────────
const instanceIdPath = path.join(savePath, '__instance_id')
let instanceId
if (existsSync(instanceIdPath)) {
    instanceId = readFileSync(instanceIdPath, 'utf-8').trim()
} else {
    instanceId = nodeCrypto.randomUUID()
    writeFileSync(instanceIdPath, instanceId, 'utf-8')
}

const authCodePath = path.join(process.cwd(), 'save', '__authcode')
const inlayDir = path.join(savePath, 'inlays')
const inlayMigrationMarker = path.join(inlayDir, '.migrated_to_fs')
const hexRegex = /^[0-9a-fA-F]+$/;
const BACKUP_IMPORT_MAX_BYTES = Number(process.env.RISU_BACKUP_IMPORT_MAX_BYTES ?? '0');
const BACKUP_ENTRY_NAME_MAX_BYTES = 1024;
// Minimum free disk space headroom multiplier: require 2× the backup size to be free
const BACKUP_DISK_HEADROOM = 2;
// Heartbeat interval for NDJSON import progress stream. 5 s by default —
// shorter than every common reverse-proxy response timeout (nginx 60 s, Cloudflare
// 100 s). Operators behind more aggressive proxies can tighten this. Clamped to
// 100 ms so a misconfiguration can't spam the socket.
const BACKUP_NDJSON_HEARTBEAT_MS = Math.max(
    100,
    Number(process.env.BACKUP_NDJSON_HEARTBEAT_MS ?? '5000') || 5000,
);
const BACKUP_UPLOAD_IDLE_TIMEOUT_MS = Math.max(
    30_000,
    Number(process.env.BACKUP_UPLOAD_IDLE_TIMEOUT_MS ?? '300000') || 300_000,
);

function installUploadIdleWatchdog(req) {
    let timer = null;
    const refresh = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            if (!req.complete && !req.destroyed) {
                req.destroy(new Error('Upload timed out while waiting for more data'));
            }
        }, BACKUP_UPLOAD_IDLE_TIMEOUT_MS);
    };
    const clear = () => {
        if (timer) clearTimeout(timer);
        timer = null;
    };
    req.once('end', clear);
    req.once('aborted', clear);
    req.once('close', clear);
    refresh();
    return { refresh, clear };
}

let importInProgress = false;

// ── Cloudflare Quick Tunnel ─────────────────────────────────────────────────
const TUNNEL_DISABLED = process.env.RISU_TUNNEL_DISABLED === 'true';
let tunnelProcess = null;
let tunnelUrl = null;
let tunnelStatus = 'off';   // 'off' | 'downloading' | 'starting' | 'running' | 'error'
let tunnelError = null;
let tunnelStartTimeout = null;

const CLOUDFLARED_ASSETS = {
    'darwin-arm64':  { url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz', type: 'tgz' },
    'darwin-x64':    { url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz', type: 'tgz' },
    'linux-x64':     { url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64', type: 'bin' },
    'linux-arm64':   { url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64', type: 'bin' },
    // Termux reports process.platform === 'android' but the linux-arm64
    // cloudflared binary (statically linked Go) runs cleanly on Bionic.
    'android-arm64': { url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64', type: 'bin' },
    'win32-x64':     { url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe', type: 'bin' },
};

function findCloudflaredBinary() {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const bundled = path.join(process.cwd(), 'bin', 'cloudflared' + ext);
    if (existsSync(bundled)) return bundled;
    try {
        execSync(process.platform === 'win32' ? 'where cloudflared' : 'which cloudflared', { stdio: 'pipe' });
        return 'cloudflared';
    } catch {
        return null;
    }
}

function followRedirects(url) {
    return new Promise((resolve, reject) => {
        const mod = url.startsWith('https') ? require('https') : require('http');
        mod.get(url, { headers: { 'User-Agent': 'pocketrisu' } }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                followRedirects(res.headers.location).then(resolve, reject);
            } else if (res.statusCode === 200) {
                resolve(res);
            } else {
                reject(new Error(`HTTP ${res.statusCode}`));
            }
        }).on('error', reject);
    });
}

async function downloadCloudflared() {
    const key = `${process.platform}-${process.arch}`;
    const asset = CLOUDFLARED_ASSETS[key];
    if (!asset) throw new Error(`Unsupported platform: ${key}`);

    const ext = process.platform === 'win32' ? '.exe' : '';
    const binDir = path.join(process.cwd(), 'bin');
    const dest = path.join(binDir, 'cloudflared' + ext);

    if (!existsSync(binDir)) require('fs').mkdirSync(binDir, { recursive: true });

    console.log(`[Tunnel] Downloading cloudflared for ${key}...`);
    const res = await followRedirects(asset.url);

    if (asset.type === 'tgz') {
        const tmpPath = path.join(binDir, '_cloudflared.tgz');
        const ws = require('fs').createWriteStream(tmpPath);
        await pipeline(res, ws);
        execFileSync('tar', ['-xzf', tmpPath, '-C', binDir], { stdio: 'pipe' });
        require('fs').unlinkSync(tmpPath);
    } else {
        const ws = require('fs').createWriteStream(dest);
        await pipeline(res, ws);
    }

    if (process.platform !== 'win32') require('fs').chmodSync(dest, 0o755);
    console.log('[Tunnel] cloudflared downloaded successfully.');
    return dest;
}

function stopTunnel() {
    if (tunnelStartTimeout) { clearTimeout(tunnelStartTimeout); tunnelStartTimeout = null; }
    if (tunnelProcess) {
        try { tunnelProcess.kill('SIGTERM'); } catch {}
        tunnelProcess = null;
    }
    tunnelUrl = null;
    tunnelStatus = 'off';
    tunnelError = null;
}

// ── Update check ─────────────────────────────────────────────────────────────
const UPDATE_CHECK_DISABLED = process.env.RISU_UPDATE_CHECK === 'false';
const UPDATE_CHECK_URL = process.env.RISU_UPDATE_URL || 'https://risu-update-worker.nodridan.workers.dev/check';
const PUBLIC_STATS_DISABLED = process.env.RISU_PUBLIC_STATS_CHECK === 'false';
const PUBLIC_STATS_URL = (process.env.RISU_UPDATE_URL || 'https://risu-update-worker.nodridan.workers.dev/check').replace(/\/check$/, '/api/public-stats');

// Re-read on each call so non-portable updates (docker/git pull) without a
// process restart don't keep reporting the old version to the update worker.
function getCurrentVersion() {
    try {
        const pkg = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf-8'));
        return pkg.version || '0.0.0';
    } catch { return '0.0.0'; }
}

// ── Deployment type & self-update helpers ─────────────────────────────────────
const GITHUB_REPO = 'PocketRisu/PocketRisu';

const deploymentType = (() => {
    // Only portable builds have the .portable marker (created by CI release workflow).
    // Self-update is gated on this — all other types are inferred for analytics only.
    // Wrapped in try/catch so unexpected filesystem errors can't crash server boot.
    try {
        if (existsSync(path.join(process.cwd(), '.portable'))) return 'portable';
        if (existsSync(path.join(process.cwd(), '.git'))) return 'git';
        if (existsSync('/.dockerenv')) return 'docker';
        try {
            const cgroup = readFileSync('/proc/1/cgroup', 'utf-8');
            if (cgroup.includes('docker') || cgroup.includes('containerd')) return 'docker';
        } catch {}
        if (process.platform === 'android') return 'termux';
    } catch {}
    return 'unknown';
})();

function getSelfUpdateAssetInfo(version) {
    const platformMap = { win32: 'win', linux: 'linux', darwin: 'macos' };
    const platformName = platformMap[process.platform];
    if (!platformName) return null;
    const arch = process.arch; // x64, arm64
    const ext = process.platform === 'win32' ? 'zip' : 'tar.gz';
    const filename = `PocketRisu-v${version}-${platformName}-${arch}.${ext}`;
    const url = `https://github.com/${GITHUB_REPO}/releases/download/v${version}/${filename}`;
    return { platformName, arch, ext, filename, url };
}

function isSafeInlayId(id) {
    return typeof id === 'string' &&
        id.length > 0 &&
        !id.includes('\0') &&
        !id.includes('/') &&
        !id.includes('\\') &&
        id !== '.' &&
        id !== '..';
}

function normalizeInlayExt(ext) {
    if (typeof ext !== 'string') return 'bin';
    const normalized = ext.trim().toLowerCase().replace(/^\.+/, '').replace(/[\/\\\0]/g, '');
    return normalized || 'bin';
}

const resolvedInlayDir = path.resolve(inlayDir) + path.sep;

function assertInsideInlayDir(filePath) {
    if (!path.resolve(filePath).startsWith(resolvedInlayDir)) {
        throw new Error(`Path escapes inlay directory: ${filePath}`);
    }
}

function getInlayFilePath(id, ext) {
    if (!isSafeInlayId(id)) throw new Error(`Invalid inlay id: ${id}`);
    const p = path.join(inlayDir, `${id}.${normalizeInlayExt(ext)}`);
    assertInsideInlayDir(p);
    return p;
}

function getInlaySidecarPath(id) {
    if (!isSafeInlayId(id)) throw new Error(`Invalid inlay id: ${id}`);
    const p = path.join(inlayDir, `${id}.meta.json`);
    assertInsideInlayDir(p);
    return p;
}

// Derived thumbnails live in a subfolder (inlay scans only look at files; the
// import swap replaces the whole inlay folder, cache included). A thumbnail is
// named after the exact source version it was built from, so a cache hit can
// never be stale; removing a source file removes its version's thumbnail.
const inlayThumbDir = path.join(inlayDir, '.thumbs')

function inlaySourceVersion(stat) {
    return `${Math.floor(stat.mtimeMs)}-${stat.size}`;
}

function getInlayThumbPath(id, version) {
    if (!isSafeInlayId(id)) throw new Error(`Invalid inlay id: ${id}`);
    const p = path.join(inlayThumbDir, `${id}.${version}.webp`);
    assertInsideInlayDir(p);
    return p;
}

async function ensureInlayDir() {
    await fs.mkdir(inlayDir, { recursive: true });
}

function ensureInlayDirSync() {
    if (!existsSync(inlayDir)) {
        mkdirSync(inlayDir, { recursive: true });
    }
}

function getMimeFromExt(ext, buffer) {
    return ASSET_EXT_MIME[normalizeInlayExt(ext)] || detectMime(buffer);
}

function decodeDataUri(dataUri) {
    if (typeof dataUri !== 'string' || !dataUri.startsWith('data:')) {
        throw new Error('Invalid data URI');
    }
    const commaIdx = dataUri.indexOf(',');
    if (commaIdx === -1) {
        throw new Error('Malformed data URI');
    }
    const meta = dataUri.substring(5, commaIdx);
    return {
        buffer: Buffer.from(dataUri.substring(commaIdx + 1), 'base64'),
        mime: meta.split(';')[0] || 'application/octet-stream',
    };
}

function encodeDataUri(buffer, mime) {
    return `data:${mime || 'application/octet-stream'};base64,${Buffer.from(buffer).toString('base64')}`;
}

async function readInlaySidecar(id) {
    try {
        const raw = await fs.readFile(getInlaySidecarPath(id), 'utf-8');
        const parsed = JSON.parse(raw);
        return {
            ext: normalizeInlayExt(parsed?.ext),
            name: typeof parsed?.name === 'string' ? parsed.name : id,
            type: typeof parsed?.type === 'string' ? parsed.type : 'image',
            height: typeof parsed?.height === 'number' ? parsed.height : undefined,
            width: typeof parsed?.width === 'number' ? parsed.width : undefined,
        };
    } catch {
        return null;
    }
}

async function resolveInlayFilePath(id) {
    if (!isSafeInlayId(id)) return null;
    const sidecar = await readInlaySidecar(id);
    if (sidecar) {
        const candidate = getInlayFilePath(id, sidecar.ext);
        try { await fs.access(candidate); return candidate; } catch {}
    }
    // Fallback: scan directory (covers pre-sidecar files or mismatched ext)
    try {
        const entries = await fs.readdir(inlayDir, { withFileTypes: true });
        const match = entries.find((entry) => (
            entry.isFile() &&
            entry.name.startsWith(`${id}.`) &&
            entry.name !== `${id}.meta.json`
        ));
        return match ? path.join(inlayDir, match.name) : null;
    } catch {
        return null;
    }
}

function resolveInlayFilePathSync(id) {
    if (!isSafeInlayId(id)) return null;
    try {
        const raw = readFileSync(getInlaySidecarPath(id), 'utf-8');
        const parsed = JSON.parse(raw);
        const ext = normalizeInlayExt(parsed?.ext);
        const candidate = getInlayFilePath(id, ext);
        if (existsSync(candidate)) return candidate;
    } catch {}
    // Fallback: scan directory
    try {
        const entries = readdirSync(inlayDir, { withFileTypes: true });
        const match = entries.find((entry) => (
            entry.isFile() &&
            entry.name.startsWith(`${id}.`) &&
            entry.name !== `${id}.meta.json`
        ));
        return match ? path.join(inlayDir, match.name) : null;
    } catch {
        return null;
    }
}

async function readInlayFile(id) {
    const filePath = await resolveInlayFilePath(id);
    if (!filePath) return null;
    const ext = normalizeInlayExt(path.extname(filePath).slice(1));
    const buffer = await fs.readFile(filePath);
    const stat = await fs.stat(filePath);
    return {
        buffer,
        ext,
        filePath,
        mtimeMs: stat.mtimeMs,
        mime: getMimeFromExt(ext, buffer),
    };
}

async function writeInlaySidecar(id, info) {
    await ensureInlayDir();
    const sidecar = {
        ext: normalizeInlayExt(info?.ext),
        name: typeof info?.name === 'string' ? info.name : id,
        type: typeof info?.type === 'string' ? info.type : 'image',
        height: typeof info?.height === 'number' ? info.height : undefined,
        width: typeof info?.width === 'number' ? info.width : undefined,
    };
    await fs.writeFile(getInlaySidecarPath(id), JSON.stringify(sidecar));
}

function writeInlaySidecarSync(id, info) {
    ensureInlayDirSync();
    const sidecar = {
        ext: normalizeInlayExt(info?.ext),
        name: typeof info?.name === 'string' ? info.name : id,
        type: typeof info?.type === 'string' ? info.type : 'image',
        height: typeof info?.height === 'number' ? info.height : undefined,
        width: typeof info?.width === 'number' ? info.width : undefined,
    };
    writeFileSync(getInlaySidecarPath(id), JSON.stringify(sidecar));
}

async function writeInlayFile(id, ext, buffer, info = null) {
    await ensureInlayDir();
    await deleteInlayRawFile(id);
    const normalizedExt = normalizeInlayExt(ext);
    await fs.writeFile(getInlayFilePath(id, normalizedExt), Buffer.from(buffer));
    await writeInlaySidecar(id, {
        ...(info || {}),
        ext: normalizedExt,
    });
}

function writeInlayFileSync(id, ext, buffer, info = null) {
    ensureInlayDirSync();
    deleteInlayRawFileSync(id);
    const normalizedExt = normalizeInlayExt(ext);
    writeFileSync(getInlayFilePath(id, normalizedExt), Buffer.from(buffer));
    writeInlaySidecarSync(id, {
        ...(info || {}),
        ext: normalizedExt,
    });
}

async function deleteInlayRawFile(id) {
    const filePath = await resolveInlayFilePath(id);
    if (!filePath) return;
    const stat = await fs.stat(filePath).catch(() => null);
    if (stat) await fs.unlink(getInlayThumbPath(id, inlaySourceVersion(stat))).catch(() => {});
    await fs.unlink(filePath).catch(() => {});
}

function deleteInlayRawFileSync(id) {
    const filePath = resolveInlayFilePathSync(id);
    if (!filePath) return;
    try {
        unlinkSync(getInlayThumbPath(id, inlaySourceVersion(statSync(filePath))));
    } catch {
        // ignore
    }
    try {
        unlinkSync(filePath);
    } catch {
        // ignore
    }
}

async function deleteInlayFile(id) {
    await deleteInlayRawFile(id);
    await fs.unlink(getInlaySidecarPath(id)).catch(() => {});
}

function deleteInlayFileSync(id) {
    deleteInlayRawFileSync(id);
    try {
        unlinkSync(getInlaySidecarPath(id));
    } catch {
        // ignore
    }
}

async function listInlayFiles() {
    await ensureInlayDir();
    const entries = await fs.readdir(inlayDir, { withFileTypes: true });
    return entries
        .filter((entry) => (
            entry.isFile() &&
            entry.name !== '.migrated_to_fs' &&
            !entry.name.endsWith('.meta.json')
        ))
        .map((entry) => {
            const ext = normalizeInlayExt(path.extname(entry.name).slice(1));
            const id = entry.name.slice(0, -(ext.length + 1));
            return { id, ext, filePath: path.join(inlayDir, entry.name) };
        })
        .filter((entry) => isSafeInlayId(entry.id));
}

async function readInlayLegacyInfo(id) {
    const value = kvGet(`inlay_info/${id}`);
    if (!value) return null;
    try {
        const parsed = JSON.parse(value.toString('utf-8'));
        return {
            ext: normalizeInlayExt(parsed?.ext),
            name: typeof parsed?.name === 'string' ? parsed.name : id,
            type: typeof parsed?.type === 'string' ? parsed.type : 'image',
            height: typeof parsed?.height === 'number' ? parsed.height : undefined,
            width: typeof parsed?.width === 'number' ? parsed.width : undefined,
        };
    } catch {
        return null;
    }
}

async function readInlayInfoPayload(id) {
    const sidecar = await readInlaySidecar(id);
    if (sidecar) return Buffer.from(JSON.stringify(sidecar));
    const legacy = await readInlayLegacyInfo(id);
    if (legacy) return Buffer.from(JSON.stringify(legacy));
    return kvGet(`inlay_info/${id}`);
}

async function readInlayAssetPayload(id) {
    const file = await readInlayFile(id);
    if (!file) return null;
    const sidecar = (await readInlaySidecar(id)) || (await readInlayLegacyInfo(id));
    const info = {
        ext: sidecar?.ext || file.ext,
        name: sidecar?.name || id,
        type: sidecar?.type || 'image',
        height: sidecar?.height,
        width: sidecar?.width,
    };
    const data = info.type === 'signature'
        ? file.buffer.toString('utf-8')
        : encodeDataUri(file.buffer, file.mime);
    return Buffer.from(JSON.stringify({
        ...info,
        data,
    }));
}

async function migrateInlaysToFilesystem() {
    await ensureInlayDir();
    if (existsSync(inlayMigrationMarker)) return;

    const keys = kvList('inlay/');
    for (const key of keys) {
        const id = key.slice('inlay/'.length);
        if (!isSafeInlayId(id)) continue;
        const fileAlreadyExists = await readInlayFile(id);
        if (fileAlreadyExists) {
            kvDel(key);
            kvDel(`inlay_thumb/${id}`);
            kvDel(`inlay_info/${id}`);
            continue;
        }
        const value = kvGet(key);
        if (!value) continue;
        try {
            const parsed = JSON.parse(value.toString('utf-8'));
            const type = typeof parsed?.type === 'string' ? parsed.type : 'image';
            const ext = normalizeInlayExt(parsed?.ext);
            let buffer;
            if (type === 'signature') {
                buffer = Buffer.from(typeof parsed?.data === 'string' ? parsed.data : '', 'utf-8');
            } else {
                buffer = decodeDataUri(parsed?.data).buffer;
            }
            const info = (await readInlayLegacyInfo(id)) || {
                ext,
                name: typeof parsed?.name === 'string' ? parsed.name : id,
                type,
                height: typeof parsed?.height === 'number' ? parsed.height : undefined,
                width: typeof parsed?.width === 'number' ? parsed.width : undefined,
            };
            await writeInlayFile(id, ext, buffer, info);
            kvDel(key);
            kvDel(`inlay_thumb/${id}`);
            kvDel(`inlay_info/${id}`);
        } catch (error) {
            logger.warn(`[InlayFS] Failed to migrate ${key}:`, error?.message || error);
        }
    }

    await fs.writeFile(inlayMigrationMarker, new Date().toISOString(), 'utf-8');
}

async function fetchLatestRelease(lang, { signal } = {}) {
    if (UPDATE_CHECK_DISABLED) return null;
    try {
        const currentVersion = getCurrentVersion();
        const params = new URLSearchParams({
            v: currentVersion,
            d: deploymentType,
            os: `${process.platform}-${process.arch}`,
            id: instanceId,
        });
        if (lang) params.set('l', String(lang).slice(0, 16));
        const url = `${UPDATE_CHECK_URL}?${params}`;
        const timeoutSignal = AbortSignal.timeout(20_000);
        const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
        const res = await fetch(url, { signal: requestSignal });
        if (!res.ok) return null;
        const data = await res.json();
        if (data.hasUpdate) {
            console.log(`[Update] New version available: v${data.latestVersion} (current: v${currentVersion}, ${data.severity})`);
        }
        return data;
    } catch (e) {
        logger.error('[Update] Failed to check for updates:', e.message);
        return null;
    }
}

// ── Session store for direct asset URL auth (F-0) ──────────────────────────
// <img src="/api/asset/..."> cannot send custom headers, so we use a session
// cookie issued after initial JWT auth. Single-user environment: Map is fine.
// Sessions are persisted to disk so they survive server restarts.
const SESSION_FILE = path.join(process.cwd(), 'save', '__sessions')
const sessions = new Map() // token → expiresAt (ms)

function loadSessions() {
    try {
        const raw = readFileSync(SESSION_FILE, 'utf-8')
        const now = Date.now()
        for (const [token, exp] of JSON.parse(raw)) {
            if (exp > now) sessions.set(token, exp)
        }
    } catch { /* file missing or corrupt – start fresh */ }
}

function saveSessions() {
    try { writeFileSync(SESSION_FILE, JSON.stringify([...sessions])) }
    catch { /* non-critical */ }
}

loadSessions()

// PocketRisu: the cookie is named after this save folder and port. A browser
// keeps cookies per host, not per port, so two servers on one host
// (localhost:6001 and :6014, or one tailnet name on :443 and :8443) replaced
// each other's `risu-session`, and every picture of the other tab got 401
// ("External asset unavailable") until it reloaded (2026-11-06).
const SESSION_COOKIE_NAME = `risu-session-${nodeCrypto.createHash('sha256')
    .update(`${instanceId}:${process.env.PORT || 6001}`).digest('hex').slice(0, 16)}`
const LEGACY_SESSION_COOKIE_NAME = 'risu-session'

function parseSessionCookie(req) {
    const cookieHeader = req.headers.cookie || ''
    // A tab that got its cookie before the rename keeps working until its
    // next boot replaces it; the old name may hold another server's token.
    let legacy = null
    for (const part of cookieHeader.split(';')) {
        const eq = part.indexOf('=')
        if (eq === -1) continue
        const name = part.slice(0, eq).trim()
        if (name === SESSION_COOKIE_NAME) return part.slice(eq + 1).trim()
        if (name === LEGACY_SESSION_COOKIE_NAME && legacy === null) legacy = part.slice(eq + 1).trim()
    }
    return legacy
}

function hasLiveSession(req) {
    const token = parseSessionCookie(req)
    return Boolean(token && (sessions.get(token) ?? 0) > Date.now())
}

function sessionAuthMiddleware(req, res, next) {
    if (hasLiveSession(req)) return next()
    res.status(401).end()
}

// Backup GETs are also opened as plain browser downloads (<a download>), which
// carry the session cookie (HttpOnly, SameSite=Strict) but no risu-auth header.
async function checkBackupDownloadAuth(req, res) {
    if (hasLiveSession(req)) return true
    return checkAuth(req, res)
}

// MIME detection by magic bytes (fallback when key has no extension)
function detectMime(buf) {
    if (!buf || buf.length < 12) return 'application/octet-stream'
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif'
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
        buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp'
    if (buf[0] === 0x1a && buf[1] === 0x45) return 'video/webm'
    if (buf.length >= 8 && buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
        // ISO-BMFF: AVIF shares the ftyp box with MP4 and differs by brand.
        const brand = buf.toString('latin1', 8, 12)
        if (brand === 'avif' || brand === 'avis') return 'image/avif'
        return 'video/mp4'
    }
    return 'application/octet-stream'
}
// The type a stored asset is served as. Risu names asset files .png whatever
// they hold, and the external manifest copies that, so a WebP went out as
// image/png. A signature detectMime knows wins; the stored type covers the
// rest (audio, SVG).
function servedAssetContentType(binary, storedType) {
    const sniffed = detectMime(binary)
    if (sniffed !== 'application/octet-stream') return sniffed
    return storedType || sniffed
}
const ASSET_EXT_MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp',
    mp4: 'video/mp4', webm: 'video/webm',
    mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
}

async function checkDiskSpace(requiredBytes) {
    try {
        const saveDir = path.join(process.cwd(), 'save');
        const stats = await fs.statfs(saveDir);
        const availableBytes = stats.bavail * stats.bsize;
        return { ok: availableBytes >= requiredBytes, available: availableBytes };
    } catch {
        // statfs unavailable on this platform — skip check
        return { ok: true, available: -1 };
    }
}

// ── Active writer session (single-writer lock) ────────────────────────────────
// Mirrors the BroadcastChannel-based tab lock on the server side so that the
// same protection extends across devices. Lock rules live in session-lock.cjs:
// page loads REGISTER but never steal the lock (an OS-restored phone tab must
// not kick a PC mid-session); ownership moves on the first WRITE from a
// freshly-booted session, and only stale sessions get 423.
const { createSessionLock } = require('./session-lock.cjs');
const sessionLock = createSessionLock();
const { createChatSessionLock } = require('./chat-session-lock.cjs');
const { evaluateChatVersion } = require('./chat-content-version.cjs');
const chatSessionLock = createChatSessionLock({
    ttlMs: Math.max(60_000, Number(process.env.CHAT_SESSION_LEASE_TTL_MS) || 3 * 60 * 1000),
});

function chatSessionKey(chaId, chatId) {
    return JSON.stringify([String(chaId || ''), String(chatId || '')]);
}

function findCatalogChat(chaId, chatId) {
    const database = dbCache[DB_HEX_KEY];
    const character = database?.characters?.find(candidate => candidate?.chaId === chaId);
    return character?.chats?.find(candidate => candidate?.id === chatId) ?? null;
}

function chatClientId(req) {
    const id = req.headers['x-chat-client-id'];
    return typeof id === 'string' ? id : '';
}

// `strict` is for a whole-database or whole-chat overwrite that carries no
// version check: only there does a stale session still get 423. Everything
// else from a stale session is saved (session-lock.cjs rules).
function checkActiveSession(req, res, { strict = false, allowDuringAccountImport = false } = {}) {
    // A started RisuAI account import will replace all data: nothing may
    // write until it ends. Its own routes work from any open import screen.
    if (risuAccountImport.isBlocking()) {
        if (allowDuringAccountImport) return true
        res.status(423).json({ error: 'A RisuAI account import is in progress', code: 'ACCOUNT_IMPORT_ACTIVE' })
        return false
    }
    const clientSessionId = req.headers['x-session-id']
    // The client attaches x-user-active only when a real user gesture happened
    // recently — automatic writes (boot housekeeping, flush-on-hide) carry no
    // gesture and must never move the lock (session-lock.cjs rules).
    const userActive = req.headers['x-user-active'] === '1'
    const result = sessionLock.checkWrite(
        typeof clientSessionId === 'string' ? clientSessionId : '',
        userActive,
        { allowStale: !strict },
    )
    if (result.reclaimed) {
        console.log('[Session] Write lock taken back by a session in use')
    } else if (result.tookOver) {
        console.log('[Session] Write lock taken over by a freshly-booted session')
    }
    if (result.ok) return true
    // A page loaded before an account import replaced the data: the client
    // stops saving and reloads, even with patch sync (globalApi.svelte.ts).
    res.status(423).json(result.revoked
        ? { error: 'The data was replaced by a RisuAI account import', code: 'ACCOUNT_IMPORT_REPLACED' }
        : { error: 'Session deactivated' })
    return false
}

// --- Proxy Stream Job constants ---
const PROXY_STREAM_DEFAULT_TIMEOUT_MS = 600000;
const PROXY_STREAM_MAX_TIMEOUT_MS = 3600000;
const PROXY_STREAM_DEFAULT_HEARTBEAT_SEC = 15;
const PROXY_STREAM_HEARTBEAT_MIN_SEC = 5;
const PROXY_STREAM_HEARTBEAT_MAX_SEC = 60;
const PROXY_STREAM_GC_INTERVAL_MS = 60000;
const PROXY_STREAM_DONE_GRACE_MS = 30000;
const PROXY_STREAM_MAX_ACTIVE_JOBS = 64;
const PROXY_STREAM_MAX_PENDING_EVENTS = 512;
const PROXY_STREAM_MAX_PENDING_BYTES = 2 * 1024 * 1024;
const PROXY_STREAM_MAX_BODY_BASE64_BYTES = 8 * 1024 * 1024;
const proxyStreamJobs = new Map();

const loginRouteLimiter = rateLimit({
    windowMs: 30 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait and try again later.' },
    validate: { xForwardedForHeader: false }
});

// Hex `file-path` headers are case-insensitive to decode but dbCache is keyed
// by the raw string, so an upper-case header would get its own cache entry
// and dodge every check that reads the canonical (lower-case) key.
function normalizeFilePathHeader(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

function isHex(str) {
    return hexRegex.test(str.toUpperCase().trim());
}

async function hashJSON(json){
    const hash = nodeCrypto.createHash('sha256');
    hash.update(JSON.stringify(json));
    return hash.digest('hex');
}

// NodeOnly: server-issued JWT (see jwt_secret comment above)
function createServerJwt() {
    const now = Math.floor(Date.now() / 1000)
    const header = { alg: 'HS256', typ: 'JWT' }
    const payload = { iat: now, exp: now + 5 * 60 }
    const headerB64 = Buffer.from(JSON.stringify(header)).toString('base64url')
    const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
    const sig = nodeCrypto.createHmac('sha256', jwtSecret)
        .update(`${headerB64}.${payloadB64}`)
        .digest('base64url')
    return `${headerB64}.${payloadB64}.${sig}`
}

function getRequestTimeoutMs(timeoutHeader) {
    const raw = Array.isArray(timeoutHeader) ? timeoutHeader[0] : timeoutHeader;
    if (!raw) {
        return null;
    }
    const timeoutMs = Number.parseInt(raw, 10);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return null;
    }
    return timeoutMs;
}

function createTimeoutController(timeoutMs) {
    if (!timeoutMs) {
        return {
            signal: undefined,
            cleanup: () => {}
        };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    return {
        signal: controller.signal,
        cleanup: () => clearTimeout(timer)
    };
}

// /proxy2 inactivity bound (issue #84). The total timeout above only exists
// when the client sends risu-timeout-ms (local-network requests do; plugin
// nativeFetch and image generation do not), so a half-open upstream or a
// middlebox that swallowed the connection used to leave the relay — and the
// browser reader behind it — waiting forever. This aborts the upstream fetch
// when nothing has arrived for PROXY_IDLE_TIMEOUT_MS: armed at request start
// (covers the pre-header silence) and re-armed on every body chunk. Generous
// on purpose — thinking models stay silent for minutes before the first byte.
const PROXY_IDLE_TIMEOUT_MS = 600000;

// The client hanging up (Stop, closed tab) must cancel the upstream request.
// Once the body streams, pipeline() tears the upstream down on its own; this
// covers the wait before the first byte, which can run for minutes.
function abortUpstreamOnClientClose(res, idle) {
    res.on('close', () => {
        if (!res.writableEnded) idle.abort();
    });
}

function createIdleWatchdog(idleMs, totalSignal) {
    const controller = new AbortController();
    let timer = null;
    let firedIdle = false;
    const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => { firedIdle = true; controller.abort(); }, idleMs);
    };
    const onTotal = () => controller.abort();
    totalSignal?.addEventListener('abort', onTotal, { once: true });
    arm();
    return {
        signal: controller.signal,
        idle: () => firedIdle,
        abort: () => controller.abort(),
        touch: arm,
        // Resets the idle timer on every chunk that flows through the relay.
        transform: () => new Transform({
            transform(chunk, _enc, cb) { arm(); cb(null, chunk); }
        }),
        cleanup: () => {
            clearTimeout(timer);
            totalSignal?.removeEventListener('abort', onTotal);
        }
    };
}

// --- Proxy Stream: auth helpers ---

function normalizeAuthHeader(authHeader) {
    if (Array.isArray(authHeader)) {
        return authHeader[0] || '';
    }
    return typeof authHeader === 'string' ? authHeader : '';
}

async function isAuthorizedProxyRequest(req) {
    return await checkAuth(req, null, true);
}

async function checkProxyAuth(req, res) {
    return await checkAuth(req, res);
}

// --- Proxy Stream: network helpers ---

function isPrivateIPv4Host(hostname) {
    const parts = hostname.split('.');
    if (parts.length !== 4) {
        return false;
    }
    const octets = parts.map((part) => Number.parseInt(part, 10));
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
        return false;
    }
    const [a, b] = octets;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
}

function isLocalNetworkHost(hostname) {
    if (typeof hostname !== 'string' || hostname.trim() === '') {
        return false;
    }
    const normalizedHost = hostname.toLowerCase().replace(/\.$/, '').split('%')[0];
    if (normalizedHost === 'localhost' || normalizedHost === '::1' || normalizedHost.endsWith('.local')) {
        return true;
    }
    // NodeOnly policy: keep server-side validation aligned with the client helper
    // for Node/self-hosted deployments where single-label LAN or Docker DNS names
    // like "litellm" / "ollama" are valid local targets. Upstream currently only
    // allows localhost/.local/IP here, but NodeOnly routes all local-network-mode
    // traffic through the Node server, so rejecting single-label hosts would make
    // the feature unusable for common self-hosted setups.
    if (/^[a-z0-9_-]+$/i.test(normalizedHost) && !normalizedHost.includes('.')) {
        return true;
    }
    if (net.isIP(normalizedHost) === 4) {
        return isPrivateIPv4Host(normalizedHost);
    }
    if (net.isIP(normalizedHost) === 6) {
        if (normalizedHost.startsWith('::ffff:')) {
            const mapped = normalizedHost.substring(7);
            return net.isIP(mapped) === 4 && isPrivateIPv4Host(mapped);
        }
        if (normalizedHost.startsWith('fc') || normalizedHost.startsWith('fd')) {
            return true;
        }
        if (/^fe[89ab]/.test(normalizedHost)) {
            return true;
        }
        return normalizedHost === '::1';
    }
    return false;
}

function sanitizeTargetUrl(raw) {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return null;
    }
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        if (!isLocalNetworkHost(parsed.hostname)) {
            return null;
        }
        parsed.username = '';
        parsed.password = '';
        return parsed.toString();
    } catch {
        return null;
    }
}

// --- Proxy Stream: request/response helpers ---
// normalizeForwardHeaders (the shared security strip-list) lives in utils.cjs.

function normalizeProxyResponseHeaders(headers) {
    const normalized = {};
    for (const [key, value] of Object.entries(headers || {})) {
        if (value === undefined) continue;
        normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    return normalized;
}

function normalizeProxyStreamTimeoutMs(timeoutMs) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return PROXY_STREAM_DEFAULT_TIMEOUT_MS;
    }
    const parsed = Math.max(1, Math.floor(timeoutMs));
    return Math.min(PROXY_STREAM_MAX_TIMEOUT_MS, parsed);
}

function normalizeHeartbeatSec(heartbeatSec) {
    if (!Number.isFinite(heartbeatSec)) {
        return PROXY_STREAM_DEFAULT_HEARTBEAT_SEC;
    }
    const parsed = Math.floor(heartbeatSec);
    return Math.min(PROXY_STREAM_HEARTBEAT_MAX_SEC, Math.max(PROXY_STREAM_HEARTBEAT_MIN_SEC, parsed));
}

// --- Proxy Stream: native HTTP request to local target ---

function requestLocalTargetStream(targetUrl, arg) {
    return new Promise((resolve, reject) => {
        const parsedUrl = new URL(targetUrl);
        const client = parsedUrl.protocol === 'https:' ? https : http;
        const headers = normalizeForwardHeaders(arg.headers);
        if (!headers['host']) {
            headers['host'] = parsedUrl.host;
        }
        if (arg.bodyBuffer && !headers['content-length']) {
            headers['content-length'] = String(arg.bodyBuffer.length);
        }

        let settled = false;
        let upstreamRes = null;
        let cleanupAbort = () => {};
        const finishReject = (error) => {
            if (settled) return;
            settled = true;
            cleanupAbort();
            reject(error);
        };

        const req = client.request(parsedUrl, {
            method: arg.method,
            headers
        }, (res) => {
            if (settled) {
                res.destroy();
                return;
            }
            settled = true;
            upstreamRes = res;
            // Keep the abort listener active through the response body lifetime
            // so cancelling a stream job stops reading from upstream.
            res.once('end', cleanupAbort);
            res.once('close', cleanupAbort);
            res.once('error', cleanupAbort);
            resolve({
                status: res.statusCode || 502,
                headers: normalizeProxyResponseHeaders(res.headers),
                body: res
            });
        });

        req.on('error', (error) => {
            finishReject(error);
        });

        req.setTimeout(arg.timeoutMs, () => {
            req.destroy(new Error(`Upstream request timed out after ${arg.timeoutMs}ms`));
        });

        if (arg.signal) {
            const onAbort = () => {
                const abortError = new Error('Proxy stream job aborted');
                abortError.name = 'AbortError';
                if (upstreamRes && !upstreamRes.destroyed) upstreamRes.destroy(abortError);
                req.destroy(abortError);
            };
            if (arg.signal.aborted) {
                onAbort();
                return;
            }
            arg.signal.addEventListener('abort', onAbort, { once: true });
            cleanupAbort = () => arg.signal.removeEventListener('abort', onAbort);
        }

        if (arg.bodyBuffer && arg.method !== 'GET' && arg.method !== 'HEAD') {
            req.write(arg.bodyBuffer);
        }
        req.end();
    });
}

// --- Proxy Stream: job lifecycle ---

function createProxyStreamJob(arg) {
    const jobId = nodeCrypto.randomUUID();
    const timeoutMs = normalizeProxyStreamTimeoutMs(Number(arg.timeoutMs));
    const heartbeatSec = normalizeHeartbeatSec(arg.heartbeatSec);
    const controller = new AbortController();
    const createdAt = Date.now();
    const job = {
        id: jobId,
        createdAt,
        updatedAt: createdAt,
        done: false,
        cleanupAt: 0,
        clients: new Set(),
        pendingEvents: [],
        pendingBytes: 0,
        abortController: controller,
        deadlineAt: createdAt + timeoutMs,
        heartbeatSec,
        timeoutMs
    };
    proxyStreamJobs.set(jobId, job);
    return job;
}

function pushJobEvent(job, event) {
    job.updatedAt = Date.now();
    const text = JSON.stringify(event);
    if (job.clients.size === 0) {
        job.pendingEvents.push(text);
        job.pendingBytes += Buffer.byteLength(text);
        while (
            job.pendingEvents.length > PROXY_STREAM_MAX_PENDING_EVENTS
            || job.pendingBytes > PROXY_STREAM_MAX_PENDING_BYTES
        ) {
            const removed = job.pendingEvents.shift();
            if (!removed) break;
            job.pendingBytes -= Buffer.byteLength(removed);
        }
        return;
    }
    for (const client of job.clients) {
        if (client.readyState === client.OPEN) {
            client.send(text);
        }
    }
}

function markJobDone(job) {
    if (job.done) return;
    job.done = true;
    job.cleanupAt = Date.now() + PROXY_STREAM_DONE_GRACE_MS;
}

function cleanupJob(jobId) {
    const job = proxyStreamJobs.get(jobId);
    if (!job) return;
    for (const client of job.clients) {
        try { client.close(); } catch { /* ignore */ }
    }
    proxyStreamJobs.delete(jobId);
}

async function runProxyStreamJob(job, arg) {
    const targetUrl = sanitizeTargetUrl(arg.targetUrl);
    if (!targetUrl) {
        pushJobEvent(job, { type: 'error', status: 400, message: 'Blocked non-local target URL' });
        markJobDone(job);
        return;
    }

    const headers = normalizeForwardHeaders(arg.headers);
    if (!headers['x-forwarded-for']) {
        headers['x-forwarded-for'] = arg.clientIp;
    }
    const bodyBuffer = arg.bodyBase64 ? Buffer.from(arg.bodyBase64, 'base64') : undefined;

    try {
        const upstreamResponse = await requestLocalTargetStream(targetUrl, {
            method: arg.method,
            headers,
            bodyBuffer,
            timeoutMs: job.timeoutMs,
            signal: job.abortController.signal
        });

        const filteredHeaders = {};
        for (const [key, value] of Object.entries(upstreamResponse.headers)) {
            if (key === 'content-security-policy' || key === 'content-security-policy-report-only' || key === 'clear-site-data') {
                continue;
            }
            filteredHeaders[key] = value;
        }

        pushJobEvent(job, { type: 'upstream_headers', status: upstreamResponse.status, headers: filteredHeaders });

        if (upstreamResponse.body) {
            for await (const value of upstreamResponse.body) {
                if (job.abortController.signal.aborted) break;
                if (value && value.length > 0) {
                    pushJobEvent(job, { type: 'chunk', dataBase64: Buffer.from(value).toString('base64') });
                }
            }
        }
        pushJobEvent(job, { type: 'done' });
        markJobDone(job);
    } catch (error) {
        const message = error?.name === 'AbortError' ? 'Proxy stream job aborted' : `${error}`;
        pushJobEvent(job, { type: 'error', status: 504, message });
        markJobDone(job);
    }
}

// --- Proxy Stream: WebSocket setup ---

function setupProxyStreamWebSocket(server) {
    const wsServer = new WebSocketServer({ noServer: true });
    server.on('upgrade', async (req, socket, head) => {
        try {
            const reqUrl = new URL(req.url, `http://${req.headers.host}`);
            if (!reqUrl.pathname.startsWith('/proxy-stream-jobs/') || !reqUrl.pathname.endsWith('/ws')) {
                socket.destroy();
                return;
            }

            const auth = reqUrl.searchParams.get('risu-auth') || normalizeAuthHeader(req.headers['risu-auth']);
            if (!await isAuthorizedProxyRequest({ headers: { 'risu-auth': auth } })) {
                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
                socket.destroy();
                return;
            }

            const pathParts = reqUrl.pathname.split('/').filter(Boolean);
            const jobId = pathParts.length >= 3 ? pathParts[1] : '';
            const job = proxyStreamJobs.get(jobId);
            if (!job) {
                socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
                socket.destroy();
                return;
            }

            wsServer.handleUpgrade(req, socket, head, (ws) => {
                wsServer.emit('connection', ws, req, jobId);
            });
        } catch {
            socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
            socket.destroy();
        }
    });

    wsServer.on('connection', (ws, _req, jobId) => {
        const job = proxyStreamJobs.get(jobId);
        if (!job) {
            ws.close();
            return;
        }

        job.clients.add(ws);
        ws.send(JSON.stringify({ type: 'job_accepted', jobId }));
        for (const event of job.pendingEvents) {
            ws.send(event);
        }
        job.pendingEvents = [];
        job.pendingBytes = 0;

        const pingTimer = setInterval(() => {
            if (ws.readyState !== ws.OPEN) return;
            ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }, job.heartbeatSec * 1000);

        ws.on('close', () => {
            clearInterval(pingTimer);
            const currentJob = proxyStreamJobs.get(jobId);
            if (!currentJob) return;
            currentJob.clients.delete(ws);
            if (currentJob.done && currentJob.clients.size === 0) {
                cleanupJob(jobId);
            }
        });

        ws.on('error', () => {
            clearInterval(pingTimer);
        });
    });
}

function encodeBackupEntry(name, data) {
    return Buffer.concat([encodeBackupEntryHeader(name, data.length), data]);
}

function encodeBackupEntryHeader(name, dataLength) {
    if (!Number.isSafeInteger(dataLength) || dataLength < 0 || dataLength > 0xffffffff) {
        throw new Error(`Backup entry exceeds the 4 GiB format limit: ${name}`);
    }
    const encodedName = Buffer.from(name, 'utf-8');
    const nameLength = Buffer.allocUnsafe(4);
    nameLength.writeUInt32LE(encodedName.length, 0);
    const dataLengthBuffer = Buffer.allocUnsafe(4);
    dataLengthBuffer.writeUInt32LE(dataLength, 0);
    return Buffer.concat([nameLength, encodedName, dataLengthBuffer]);
}

function isInvalidBackupPathSegment(name) {
    return (
        !name ||
        name.includes('\0') ||
        name.includes('\\') ||
        name.startsWith('/') ||
        name.includes('../') ||
        name.includes('/..') ||
        name === '.' ||
        name === '..'
    );
}

function parseInlayBackupName(name) {
    if (!name.startsWith('inlay/')) return null;
    const suffix = name.slice('inlay/'.length);
    if (!suffix || suffix.includes('/')) return null;
    const dotIdx = suffix.lastIndexOf('.');
    if (dotIdx <= 0) {
        return { id: suffix, ext: null };
    }
    return {
        id: suffix.slice(0, dotIdx),
        ext: suffix.slice(dotIdx + 1),
    };
}

function parseInlaySidecarBackupName(name) {
    if (!name.startsWith('inlay_sidecar/')) return null;
    const id = name.slice('inlay_sidecar/'.length);
    if (!isSafeInlayId(id)) return null;
    return { id };
}

// Upstream (#1484) writes cold storage backup entries as flat
// coldstorage_<uuid>.json names; older backups and the runtime KV use
// coldstorage/<uuid>. Match upstream's UUID pattern for the flat form so
// ordinary assets that merely start with "coldstorage_" are not captured.
const COLD_STORAGE_FLAT_NAME_RE = /^coldstorage_([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:\.json)?$/;

function normalizeColdStorageStorageKey(nameOrKey) {
    let key = nameOrKey;
    if (key.startsWith('coldstorage/')) {
        key = key.slice('coldstorage/'.length);
    } else {
        const flat = COLD_STORAGE_FLAT_NAME_RE.exec(key);
        if (flat) {
            key = flat[1];
        }
    }
    if (key.endsWith('.json')) {
        key = key.slice(0, -'.json'.length);
    }
    if (!key || key.includes('/') || isInvalidBackupPathSegment(key)) {
        throw new Error(`Invalid cold storage entry name: ${nameOrKey}`);
    }
    return `coldstorage/${key}`;
}

function toColdStorageBackupName(storageKey) {
    return `${normalizeColdStorageStorageKey(storageKey)}.json`;
}

function parseColdStorageJsonBuffer(buffer, sourceLabel, options = {}) {
    const { allowPlainJson = false } = options;
    try {
        const decompressed = zlib.gunzipSync(buffer);
        return {
            coldData: JSON.parse(decompressed.toString('utf-8')),
            format: 'gzip',
        };
    } catch (gzipError) {
        if (!allowPlainJson) {
            throw gzipError;
        }
        try {
            return {
                coldData: JSON.parse(buffer.toString('utf-8')),
                format: 'plain-json',
            };
        } catch (jsonError) {
            throw new Error(`[ColdStorage] failed to parse ${sourceLabel}: gzip=${gzipError.message}; json=${jsonError.message}`);
        }
    }
}

function encodeColdStorageCanonicalBuffer(coldData) {
    return Buffer.from(zlib.gzipSync(Buffer.from(JSON.stringify(coldData), 'utf-8')));
}

function readColdStorageJsonEntry(nameOrKey, options = {}) {
    const { migrateLegacy = false, allowPlainJsonFallback = false } = options;
    const canonicalKey = normalizeColdStorageStorageKey(nameOrKey);
    const legacyBackupKey = `${canonicalKey}.json`;

    let storageKey = canonicalKey;
    let value = kvGet(canonicalKey);
    if (!value) {
        storageKey = legacyBackupKey;
        value = kvGet(legacyBackupKey);
    }
    if (!value) {
        return null;
    }

    const parsed = parseColdStorageJsonBuffer(value, storageKey, {
        allowPlainJson: allowPlainJsonFallback || storageKey !== canonicalKey,
    });

    if (migrateLegacy && (storageKey !== canonicalKey || parsed.format !== 'gzip')) {
        kvSet(canonicalKey, encodeColdStorageCanonicalBuffer(parsed.coldData));
        if (storageKey !== canonicalKey) {
            kvDel(storageKey);
        }
    }

    return {
        coldData: parsed.coldData,
        storageKey,
        canonicalKey,
        format: parsed.format,
    };
}

function listColdStorageBackupEntries() {
    const canonicalKeys = Array.from(new Set(
        kvList('coldstorage/').map((key) => normalizeColdStorageStorageKey(key))
    )).sort((a, b) => a.localeCompare(b));

    return canonicalKeys.map((storageKey) => {
        const entry = readColdStorageJsonEntry(storageKey, {
            migrateLegacy: true,
            allowPlainJsonFallback: true,
        });
        if (!entry) {
            throw new Error(`[ColdStorage] missing cold storage entry while exporting: ${storageKey}`);
        }
        const plainJson = Buffer.from(JSON.stringify(entry.coldData), 'utf-8');
        return {
            kind: 'buffer',
            buffer: plainJson,
            backupName: toColdStorageBackupName(storageKey),
            sortKey: toColdStorageBackupName(storageKey),
            size: plainJson.length,
        };
    });
}

function resolveBackupStorageKey(name) {
    if (Buffer.byteLength(name, 'utf-8') > BACKUP_ENTRY_NAME_MAX_BYTES) {
        throw new Error(`Backup entry name too long: ${name.slice(0, 64)}`);
    }

    if (name === 'database.risudat') {
        return 'database/database.bin';
    }

    if (
        name.startsWith('inlay_thumb/') ||
        name.startsWith('inlay_meta/')
    ) {
        if (isInvalidBackupPathSegment(name)) {
            throw new Error(`Invalid backup entry name: ${name}`);
        }
        return name;
    }

    if (name === EXTERNAL_ASSET_BACKUP_NAME) {
        return EXTERNAL_ASSET_MANIFEST_KEY;
    }

    if (name.startsWith('inlay/')) {
        const parsed = parseInlayBackupName(name);
        if (!parsed || !isSafeInlayId(parsed.id)) {
            throw new Error(`Invalid inlay backup entry name: ${name}`);
        }
        return name;
    }

    if (name.startsWith('inlay_sidecar/')) {
        const parsed = parseInlaySidecarBackupName(name);
        if (!parsed) {
            throw new Error(`Invalid inlay sidecar backup entry name: ${name}`);
        }
        return name;
    }

    // Upstream backups transport cold storage as coldstorage/<uuid>.json
    // (pre-#1484) or flat coldstorage_<uuid>.json (#1484 onwards).
    // Normalize back to the runtime KV key: coldstorage/<uuid>.
    if (name.startsWith('coldstorage/') || COLD_STORAGE_FLAT_NAME_RE.test(name)) {
        return normalizeColdStorageStorageKey(name);
    }

    if (isInvalidBackupPathSegment(name) || name !== path.basename(name)) {
        throw new Error(`Invalid asset backup entry name: ${name}`);
    }

    return `assets/${name}`;
}

function parseBackupChunk(buffer, onEntry) {
    let offset = 0;
    while (offset + 4 <= buffer.length) {
        const nameLength = buffer.readUInt32LE(offset);
        if (offset + 4 + nameLength > buffer.length) {
            break;
        }
        const nameStart = offset + 4;
        const nameEnd = nameStart + nameLength;
        const name = buffer.subarray(nameStart, nameEnd).toString('utf-8');
        if (nameEnd + 4 > buffer.length) {
            break;
        }
        const dataLength = buffer.readUInt32LE(nameEnd);
        const dataStart = nameEnd + 4;
        const dataEnd = dataStart + dataLength;
        if (dataEnd > buffer.length) {
            break;
        }
        onEntry(name, buffer.subarray(dataStart, dataEnd));
        offset = dataEnd;
    }
    return buffer.subarray(offset);
}

// ─── Backup import guards ───────────────────────────────────────────────────

function backupImportError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

// Upstream RisuAI (web build, account sync) has encrypted database.risudat in
// its local backups since v2026.6.102 (kwaroran/RisuAI d0548267). The key is
// fetched from sv.risuai.xyz per backup and is not obtainable from here.
const BACKUP_ENCRYPTED_MESSAGE =
    'This backup was exported from the RisuAI web version (risuai.xyz), so its database is encrypted and can only be opened on risuai.xyz. ' +
    'Turn on "Save Data in Account" in RisuAI, then use "Import from RisuAI account" in Data Migration. Your existing database was not replaced.';

// decodeRisuSave has lenient fallbacks that can turn random bytes into a
// msgpack primitive instead of throwing, so the result must also be an object.
async function assertBackupDatabaseDecodable(raw) {
    let decoded;
    try {
        decoded = await decodeRisuSave(raw);
    } catch (error) {
        throw backupImportError(
            `Backup database could not be decoded (${error?.message || error}). The file may be corrupted or encrypted. Your existing database was not replaced.`,
            'BACKUP_DATABASE_UNREADABLE'
        );
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        throw backupImportError(
            'Backup database is not a RisuAI database. The file may be corrupted or encrypted. Your existing database was not replaced.',
            'BACKUP_DATABASE_UNREADABLE'
        );
    }
}

// ─── Shared backup import logic ─────────────────────────────────────────────
// Accepts any async iterable of Buffer chunks (HTTP request body, file stream, etc.)
async function importBackupFromSource(dataSource, options) {
    try {
        return await importBackupFromSourceUnguarded(dataSource, options);
    } finally {
        // However the import ended, the pre-import snapshot rotates normally again.
        preImportSnapshotKey = null;
    }
}

async function importBackupFromSourceUnguarded(dataSource, { maxBytes = 0, totalBytes = 0, onProgress = null, onChunk = null } = {}) {
    const BATCH_SIZE = 5000;
    // Defer Buffer.concat until enough bytes for the next entry are buffered.
    // Concatenating on every chunk arrival is O(n²) when a single entry (e.g.
    // database.risudat) far exceeds chunk size.
    let pendingChunks = [];
    let pendingTotal = 0;
    let nextEntryThreshold = 8;
    // database.risudat is held back and written only after the whole stream
    // was read and the payload proved decodable (see below the loop).
    let pendingDatabase = null;
    // Set when the upstream encryption marker is seen. The upload is then
    // only drained: replying while the client is still sending makes the
    // browser (and Node's fetch) report a connection reset instead of
    // delivering the error event, so the rejection waits for the stream end.
    let encryptedMarker = false;
    let assetsRestored = 0;
    let bytesReceived = 0;
    const seenEntryNames = new Set();
    const importedInlayIds = new Set();
    const importedSidecarIds = new Set();
    const explicitSidecarMap = new Map();
    const legacyInlayInfoMap = new Map();
    // Rows a backup replaces wholesale. They are deleted in the final
    // transaction, and only those the backup did not bring: entries are
    // committed in BATCH_SIZE batches, so a delete in the first batch survived
    // a rejection later in the stream (duplicate entry, the encryption marker
    // upstream writes after every asset, a truncated upload, an undecodable
    // database) and left the old database without its images and cold items.
    // Rows the import creates are removed again when it fails (createdKeys).
    // Incoming rows overwrite same-named old rows on the way in and stay;
    // asset names are content hashes and cold ids are UUIDs, so those carry
    // the same data.
    const REPLACED_PREFIXES = ['assets/', 'inlay/', 'inlay_thumb/', 'inlay_meta/', 'inlay_info/', 'coldstorage/', 'drafts/', 'remotes/'];
    const importedKeys = new Set();
    const createdKeys = new Set();
    let manifestImported = false;

    const stagingDir = path.join(savePath, 'inlays_import_staging');
    const backupInlayDir = path.join(savePath, 'inlays_import_backup');
    await fs.rm(stagingDir, { recursive: true, force: true });
    await fs.rm(backupInlayDir, { recursive: true, force: true });
    await fs.mkdir(stagingDir, { recursive: true });

    // Entry ids become file names here. Ids are validated before use, and
    // this check keeps a crafted name from writing outside the staging dir
    // even if a parser misses one (e.g. "\" separators on Windows).
    const resolvedStagingDir = path.resolve(stagingDir) + path.sep;
    function assertInsideStagingDir(filePath) {
        if (!path.resolve(filePath).startsWith(resolvedStagingDir)) {
            throw new Error(`Path escapes inlay import staging directory: ${filePath}`);
        }
        return filePath;
    }
    function stagingInlayFilePath(id, ext) {
        return assertInsideStagingDir(path.join(stagingDir, `${id}.${normalizeInlayExt(ext)}`));
    }
    function stagingSidecarPath(id) {
        return assertInsideStagingDir(path.join(stagingDir, `${id}.meta.json`));
    }
    function writeStagingInlayFileSync(id, ext, buffer, info) {
        const normalizedExt = normalizeInlayExt(ext);
        writeFileSync(stagingInlayFilePath(id, normalizedExt), Buffer.from(buffer));
        const sidecar = {
            ext: normalizedExt,
            name: typeof info?.name === 'string' ? info.name : id,
            type: typeof info?.type === 'string' ? info.type : 'image',
            height: typeof info?.height === 'number' ? info.height : undefined,
            width: typeof info?.width === 'number' ? info.width : undefined,
        };
        writeFileSync(stagingSidecarPath(id), JSON.stringify(sidecar));
    }
    function writeStagingSidecarSync(id, info) {
        const sidecar = {
            ext: normalizeInlayExt(info?.ext),
            name: typeof info?.name === 'string' ? info.name : id,
            type: typeof info?.type === 'string' ? info.type : 'image',
            height: typeof info?.height === 'number' ? info.height : undefined,
            width: typeof info?.width === 'number' ? info.width : undefined,
        };
        writeFileSync(stagingSidecarPath(id), JSON.stringify(sidecar));
    }

    await queueStorageOperation(flushPendingDb);
    // Always snapshot the live database right before it is replaced. The
    // default cooldown could skip this when an autosave snapshot landed
    // within the last few minutes, leaving no pre-import copy to restore.
    preImportSnapshotKey = createBackupAndRotate({ force: true })?.key ?? null;
    sqliteDb.pragma('synchronous = OFF');

    sqliteDb.exec('BEGIN');

    try {
        for await (const chunk of dataSource) {
            if (onChunk) onChunk(chunk);
            bytesReceived += chunk.length;
            if (maxBytes > 0 && bytesReceived > maxBytes) {
                throw new Error(`Backup exceeds max allowed size (${maxBytes} bytes)`);
            }
            if (onProgress) onProgress(bytesReceived, totalBytes);

            pendingChunks.push(Buffer.from(chunk));
            pendingTotal += chunk.length;
            if (pendingTotal < nextEntryThreshold) continue;

            const buffer = pendingChunks.length === 1
                ? pendingChunks[0]
                : Buffer.concat(pendingChunks, pendingTotal);
            pendingChunks = [];
            pendingTotal = 0;

            const remaining = parseBackupChunk(buffer, (name, data) => {
                if (encryptedMarker) return;
                if (seenEntryNames.has(name)) {
                    throw new Error(`Duplicate backup entry: ${name}`);
                }
                seenEntryNames.add(name);

                const inlayRaw = parseInlayBackupName(name);
                const inlaySidecar = parseInlaySidecarBackupName(name);

                if (inlayRaw) {
                    // parseInlayBackupName only rejects "/"; an id with "\"
                    // or ".." would escape the staging dir on Windows.
                    if (!isSafeInlayId(inlayRaw.id)) {
                        throw new Error(`Invalid inlay backup entry name: ${name}`);
                    }
                    importedInlayIds.add(inlayRaw.id);
                    if (inlayRaw.ext) {
                        writeStagingInlayFileSync(inlayRaw.id, inlayRaw.ext, data, legacyInlayInfoMap.get(inlayRaw.id) || { ext: inlayRaw.ext, name: inlayRaw.id, type: 'image' });
                    } else if (data.length > 0 && data[0] === 0x7b) {
                        const parsed = JSON.parse(data.toString('utf-8'));
                        const type = typeof parsed?.type === 'string' ? parsed.type : 'image';
                        const ext = normalizeInlayExt(parsed?.ext);
                        const buffer = type === 'signature'
                            ? Buffer.from(typeof parsed?.data === 'string' ? parsed.data : '', 'utf-8')
                            : decodeDataUri(parsed?.data).buffer;
                        writeStagingInlayFileSync(inlayRaw.id, ext, buffer, legacyInlayInfoMap.get(inlayRaw.id) || {
                            ext,
                            name: typeof parsed?.name === 'string' ? parsed.name : inlayRaw.id,
                            type,
                            height: typeof parsed?.height === 'number' ? parsed.height : undefined,
                            width: typeof parsed?.width === 'number' ? parsed.width : undefined,
                        });
                    } else {
                        writeStagingInlayFileSync(inlayRaw.id, 'bin', data, legacyInlayInfoMap.get(inlayRaw.id) || {
                            ext: 'bin',
                            name: inlayRaw.id,
                            type: 'image',
                        });
                    }
                    if (explicitSidecarMap.has(inlayRaw.id)) {
                        writeStagingSidecarSync(inlayRaw.id, explicitSidecarMap.get(inlayRaw.id));
                    } else if (!importedSidecarIds.has(inlayRaw.id)) {
                        const legacyInfo = legacyInlayInfoMap.get(inlayRaw.id);
                        if (legacyInfo) {
                            writeStagingSidecarSync(inlayRaw.id, legacyInfo);
                        }
                    }
                    assetsRestored += 1;
                } else if (inlaySidecar) {
                    const parsed = JSON.parse(data.toString('utf-8'));
                    explicitSidecarMap.set(inlaySidecar.id, parsed);
                    writeStagingSidecarSync(inlaySidecar.id, parsed);
                    importedSidecarIds.add(inlaySidecar.id);
                } else if (name.startsWith('inlay_info/')) {
                    const id = name.slice('inlay_info/'.length);
                    if (!isSafeInlayId(id)) {
                        throw new Error(`Invalid legacy inlay info entry name: ${name}`);
                    }
                    const parsed = JSON.parse(data.toString('utf-8'));
                    legacyInlayInfoMap.set(id, {
                        ext: normalizeInlayExt(parsed?.ext),
                        name: typeof parsed?.name === 'string' ? parsed.name : id,
                        type: typeof parsed?.type === 'string' ? parsed.type : 'image',
                        height: typeof parsed?.height === 'number' ? parsed.height : undefined,
                        width: typeof parsed?.width === 'number' ? parsed.width : undefined,
                    });
                    if (importedInlayIds.has(id) && !importedSidecarIds.has(id)) {
                        writeStagingSidecarSync(id, legacyInlayInfoMap.get(id));
                    }
                } else if (name.startsWith('inlay_thumb/')) {
                    // Skip deprecated thumbnail entries from legacy backups
                } else if (name === 'encryption.risudat') {
                    // Upstream RisuAI (web build, account sync) writes this
                    // marker when database.risudat is AES-GCM encrypted with
                    // a key only sv.risuai.xyz hands out. We cannot read it,
                    // and storing the ciphertext bricked the instance on the
                    // next boot, so nothing after this marker is stored and
                    // the import is rejected once the upload has been read.
                    let meta = null;
                    try { meta = JSON.parse(data.toString('utf-8')); } catch (_) {}
                    if (meta?.type === 'account') {
                        encryptedMarker = true;
                    }
                    // Unknown marker shape: upstream ignores it and loads the
                    // database as-is, so do the same — the decode check
                    // below the loop still guards against garbage.
                } else {
                    const storageKey = resolveBackupStorageKey(name);
                    if (storageKey === EXTERNAL_ASSET_MANIFEST_KEY) {
                        const importedManifest = validateExternalAssetManifestValue(data);
                        externalAssetManifestStore.replaceManifestSync(importedManifest);
                        manifestImported = true;
                        assetsRestored += 1;
                        return;
                    }
                    if (storageKey === 'database/database.bin') {
                        pendingDatabase = data;
                    } else {
                        const storageValue = storageKey.startsWith('coldstorage/')
                            ? encodeColdStorageCanonicalBuffer(
                                parseColdStorageJsonBuffer(data, name, { allowPlainJson: true }).coldData
                            )
                            : data;
                        if (kvGetUpdatedAt(storageKey) === null) createdKeys.add(storageKey);
                        kvSet(storageKey, storageValue);
                        importedKeys.add(storageKey);
                        assetsRestored += 1;
                    }
                }

                // Keep one transaction for the entire replacement. The disk
                // preflight reserves 2x headroom for SQLite's rollback/WAL
                // pages; committing every few thousand entries would make a
                // later malformed entry impossible to roll back atomically.
            });

            if (remaining.length === 0) {
                nextEntryThreshold = 8;
            } else {
                pendingChunks.push(remaining);
                pendingTotal = remaining.length;
                if (remaining.length < 4) {
                    nextEntryThreshold = 8;
                } else {
                    const nameLen = remaining.readUInt32LE(0);
                    const headerEnd = 4 + nameLen + 4;
                    if (remaining.length < headerEnd) {
                        nextEntryThreshold = headerEnd;
                    } else {
                        const dataLen = remaining.readUInt32LE(4 + nameLen);
                        nextEntryThreshold = headerEnd + dataLen;
                    }
                }
            }
        }

        if (encryptedMarker) {
            throw backupImportError(BACKUP_ENCRYPTED_MESSAGE, 'BACKUP_ENCRYPTED');
        }
        if (pendingTotal > 0) {
            throw new Error('Backup stream ended with incomplete entry');
        }
        if (!pendingDatabase) {
            throw new Error('Backup does not contain database.risudat');
        }
        // Prove the database decodes before it replaces the live blob. Up to
        // v1.11.2 the bytes were committed first and decoded only afterwards,
        // so an unreadable payload (encrypted upstream backup, corrupt file)
        // left /api/read failing with 500 on every boot — infinite loading
        // with no way back from the UI.
        await assertBackupDatabaseDecodable(pendingDatabase);
        kvSet('database/database.bin', pendingDatabase);
        for (const [id, info] of legacyInlayInfoMap.entries()) {
            if (importedInlayIds.has(id) && !importedSidecarIds.has(id)) {
                writeStagingSidecarSync(id, info);
            }
        }
        // Backup = full replace, same as assets/. The .bin carries plugin
        // storage inside database.risudat (export reassembles it there, never
        // as kv entries), so decodeDatabaseWithPersistentChatIds below
        // re-splits it. Cleared only in the FINAL transaction, after the
        // stream validated: entries are committed in BATCH_SIZE batches, so a
        // delete in the first batch would survive a later truncation failure
        // and leave the old database.bin with its plugin rows gone. Dropping
        // the marker with the prefix makes the re-split a first migration
        // (DB-wins), which is what a full replace means.
        kvDelPrefix(pluginStorage.PREFIX);
        // See REPLACED_PREFIXES. archive/ and archive-meta/ rows are
        // deliberately NOT wiped: the imported database is inlined and
        // references none of them, and the pre-import snapshot may still.
        // They become orphan rows for the dashboard purge. Composer drafts are
        // session/device-local and not carried in the backup, so stale ones
        // go and an old snapshot's chats don't resurrect later drafts. Stale
        // remote payloads go for the same reason as in clearExistingData
        // (save-folder import): .bin backups never carry REMOTE blocks today,
        // but keeping the two import paths consistent avoids a contamination
        // regression if that ever changes.
        for (const prefix of REPLACED_PREFIXES) {
            for (const key of kvList(prefix)) {
                if (!importedKeys.has(key)) kvDel(key);
            }
        }
        // The old external asset manifest goes like REPLACED_PREFIXES: a
        // backup without one leaves none behind.
        if (!manifestImported) {
            kvDel(EXTERNAL_ASSET_MANIFEST_KEY);
            externalAssetManifestStore.clearSync();
        }
        // Allow remote-block migration to re-evaluate against the new
        // database.bin — a fresh import is a clear "data changed" signal.
        kvDel(REMOTE_MIGRATION_MARKER_KEY);
        clearEntities();
        sqliteDb.exec('COMMIT');
    } catch (error) {
        try { sqliteDb.exec('ROLLBACK'); } catch (_) {}
        // Earlier batches are committed already: take back the rows they added.
        if (createdKeys.size > 0) {
            try {
                sqliteDb.transaction(() => {
                    for (const key of createdKeys) kvDel(key);
                })();
            } catch (cleanupError) {
                logger.error(`[Backup Import] Could not remove ${createdKeys.size} row(s) of the failed import:`, cleanupError);
            }
        }
        await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        await fs.rm(backupInlayDir, { recursive: true, force: true }).catch(() => {});
        throw error;
    } finally {
        sqliteDb.pragma('synchronous = NORMAL');
    }

    // The new database is committed: drop what describes the old one now. A
    // failure in the inlay swap below throws past the rest of this function,
    // and a store left behind would be flushed back over the import.
    invalidateDbCache();
    const discardedMigrationJobs = externalAssetMigrationJournal.resetForStorageReplacement();
    if (discardedMigrationJobs > 0) {
        logger.info(`[Backup Import] Discarded ${discardedMigrationJobs} external asset migration job(s) from the replaced storage generation`);
    }
    externalAssetConfigGeneration++;
    externalAssetRuntime = null;
    externalAssetRuntimePromise = null;

    await ensureInlayDir();
    try {
        if (existsSync(inlayDir)) {
            await fs.rename(inlayDir, backupInlayDir);
        }
        await fs.rename(stagingDir, inlayDir);
        await fs.writeFile(inlayMigrationMarker, new Date().toISOString(), 'utf-8');
        await fs.rm(backupInlayDir, { recursive: true, force: true }).catch(() => {});
    } catch (swapError) {
        if (existsSync(backupInlayDir)) {
            await fs.rm(inlayDir, { recursive: true, force: true }).catch(() => {});
            await fs.rename(backupInlayDir, inlayDir).catch(() => {});
        }
        await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        throw swapError;
    }

    // Trigger cold storage migration now so import result includes failure count.
    const dbRaw = kvGet('database/database.bin');
    let coldStorageFailed = 0;
    let restoredDbObj = null;
    let pluginStorageColdFailed = 0;
    if (dbRaw) {
        const migration = {};
        const dbObj = await decodeDatabaseWithPersistentChatIds(dbRaw, {
            createBackup: false,
            migrationResult: migration,
        });
        coldStorageFailed = migration.coldStorageFailed || 0;
        pluginStorageColdFailed = migration.pluginStorageColdFailed || 0;
        // Also fills reactivated characters' bodiless chats from their
        // archive rows; the health check below sees that same database.
        restoredDbObj = await initChatStoreFromDisk(dbObj);
    }
    let externalAssets = {
            references: 0,
            mapped: 0,
            missingManifest: 0,
            missingProviders: [],
            unavailableProviders: [],
            unavailableAssets: 0,
            availabilityChecked: 0,
            requiresConfiguration: false,
        };
    if (restoredDbObj) {
        try {
            externalAssets = await externalAssetReferenceHealth(restoredDbObj);
        } catch (healthError) {
            // The replacement transaction and inlay swap have already
            // succeeded. Provider diagnostics are best-effort and must never
            // turn a committed restore into a reported import failure.
            logger.warn('[Backup Import] External asset health check failed:', healthError?.message || healthError);
            const references = collectExternalAssetReferences(restoredDbObj).length;
            externalAssets = {
                ...externalAssets,
                references,
                unavailableAssets: references,
                requiresConfiguration: references > 0,
                healthCheckError: healthError?.message || String(healthError),
            };
        }
    }

    try {
        checkpointWal('TRUNCATE');
    } catch (checkpointError) {
        logger.warn('[Backup Import] WAL checkpoint after import failed:', checkpointError);
    }

    console.log(`[Backup Import] Complete: ${assetsRestored} assets restored, ${(bytesReceived / 1024 / 1024).toFixed(1)}MB processed`);
    if (coldStorageFailed > 0) {
        logger.error(`[Backup Import] ${coldStorageFailed} cold storage character(s) could not be restored`);
    }
    if (pluginStorageColdFailed > 0) {
        logger.error(`[Backup Import] ${pluginStorageColdFailed} plugin storage item(s) could not be restored from cold storage`);
    }
    return { assetsRestored, bytesReceived, coldStorageFailed, pluginStorageColdFailed, externalAssets };
}

async function serveIndex(req, res, next) {
    const clientIP = req.ip || 'Unknown IP';
    const timestamp = new Date().toISOString();
    console.log(`[Server] ${timestamp} | Connection from: ${clientIP}`);

    try {
        const mainIndex = await fs.readFile(path.join(process.cwd(), 'dist', 'index.html'))
        const root = htmlparser.parse(mainIndex)
        const head = root.querySelector('head')
        // Some mobile WebViews remove the Web Crypto object entirely on LAN
        // HTTP origins.  Give the plugin sandbox a per-page, server-generated
        // 256-bit seed so CSP nonces remain unpredictable even there.
        const pluginNonceSeed = nodeCrypto.randomBytes(32).toString('hex')
        head.innerHTML = `<script>globalThis.__NODE__ = true; globalThis.__PATCH_SYNC__ = ${enablePatchSync}; globalThis.__POCKETRISU_PLUGIN_NONCE_SEED__ = "${pluginNonceSeed}"</script>` + head.innerHTML

        res.send(root.toString())
    } catch (error) {
        console.log(error)
        next(error)
    }
}

app.get('/', serveIndex)
app.get('/share', serveIndex)

async function checkAuth(req, res, returnOnlyStatus = false, {allowExpired = false} = {}){
    try {
        const authHeader = req.headers['risu-auth'];

        if(typeof authHeader !== 'string' || !authHeader){
            console.log('No auth header')
            if(returnOnlyStatus){
                return false;
            }
            res.status(400).send({
                error:'No auth header'
            });
            return false
        }


        //jwt token
        const parts = authHeader.split('.');
        if (parts.length !== 3) {
            if (returnOnlyStatus) return false;
            res.status(400).send({ error: 'Invalid Signature' });
            return false;
        }
        const [
            jsonHeaderB64,
            jsonPayloadB64,
            signatureB64,
        ] = parts;

        //alg, typ & iat, exp
        let jsonHeader, jsonPayload;
        try {
            jsonHeader = JSON.parse(Buffer.from(jsonHeaderB64, 'base64url').toString('utf-8'));
            jsonPayload = JSON.parse(Buffer.from(jsonPayloadB64, 'base64url').toString('utf-8'));
        } catch {
            if (returnOnlyStatus) return false;
            res.status(400).send({ error: 'Invalid Signature' });
            return false;
        }

        //check signature (HMAC-SHA256) before trusting payload claims
        if (jsonHeader?.alg !== "HS256") {
            console.log('Unsupported algorithm')
            if (returnOnlyStatus) {
                return false;
            }
            res.status(400).send({
                error: 'Unsupported Algorithm'
            });
            return false
        }

        const expectedSig = nodeCrypto.createHmac('sha256', jwtSecret)
            .update(`${jsonHeaderB64}.${jsonPayloadB64}`)
            .digest()
        const actualSig = Buffer.from(signatureB64, 'base64url')

        if (expectedSig.length !== actualSig.length || !nodeCrypto.timingSafeEqual(expectedSig, actualSig)) {
            console.log('Invalid signature')
            if (returnOnlyStatus) {
                return false;
            }
            res.status(400).send({
                error: 'Invalid Signature'
            });
            return false
        }

        if (typeof jsonPayload?.exp !== 'number' || !Number.isFinite(jsonPayload.exp)) {
            if (returnOnlyStatus) return false;
            res.status(400).send({ error: 'Token Expired' });
            return false;
        }

        //check expiration
        if (!allowExpired && jsonPayload.exp < Math.floor(Date.now() / 1000)) {
            console.log('Token expired')
            if (returnOnlyStatus) {
                return false;
            }
            res.status(400).send({
                error: 'Token Expired'
            });
            return false
        }
        return true
    } catch (error) {
        console.log(error)
        if(returnOnlyStatus){
            return false;
        }
        res.status(500).send({
            error:'Internal Server Error'
        });
        return false
    }
}

const reverseProxyFunc = async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }

    let urlParam;
    try {
        urlParam = req.headers['risu-url'] ? decodeURIComponent(req.headers['risu-url']) : req.query.url;
    } catch {
        res.status(400).send({ error: 'Invalid URL header' });
        return;
    }

    if (!urlParam) {
        res.status(400).send({
            error:'URL has no param'
        });
        return;
    }
    const timeoutMs = getRequestTimeoutMs(req.headers['risu-timeout-ms']);
    const timeout = createTimeoutController(timeoutMs);
    // A client-configured total timeout longer than the default idle bound
    // (localNetworkTimeoutSec up to 3600s) must not be undercut by it.
    const idleMs = Math.max(PROXY_IDLE_TIMEOUT_MS, timeoutMs || 0);
    const idle = createIdleWatchdog(idleMs, timeout.signal);
    abortUpstreamOnClientClose(res, idle);
    let originalResponse;
    try {
    let rawHeader = req.headers;
    if (req.headers['risu-header']) {
        try {
            rawHeader = JSON.parse(decodeURIComponent(req.headers['risu-header']));
        } catch {
            res.status(400).send({ error: 'Invalid header JSON' });
            return;
        }
    }
    const header = normalizeForwardHeaders(rawHeader);
    // Strip the browser's session cookie only on the req.headers fallback;
    // explicit Cookie headers supplied in risu-header are kept intact.
    if (!req.headers['risu-header']) {
        for (const k of Object.keys(header)) {
            if (k.toLowerCase() === 'cookie') delete header[k];
        }
    }
    if (req.headers['x-risu-tk'] && !header['x-risu-tk']) {
        header['x-risu-tk'] = req.headers['x-risu-tk'];
    }
    if (req.headers['risu-location'] && !header['risu-location']) {
        header['risu-location'] = req.headers['risu-location'];
    }
    if(!header['x-forwarded-for']){
        header['x-forwarded-for'] = req.ip
    }

    if(req.headers['authorization']?.startsWith('X-SERVER-REGISTER')){
        if(!existsSync(authCodePath)){
            delete header['authorization']
        }
        else{
            const authCode = await fs.readFile(authCodePath, {
                encoding: 'utf-8'
            })
            header['authorization'] = `Bearer ${authCode}`
        }
    }
        let requestBody = undefined;
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            if (Buffer.isBuffer(req.body) || typeof req.body === 'string') {
                requestBody = req.body;
            }
            else if (req.body !== undefined) {
                requestBody = JSON.stringify(req.body);
            }
        }
        // make request to original server
        originalResponse = await fetch(urlParam, {
            method: req.method,
            headers: header,
            body: requestBody,
            signal: idle.signal
        });
        // get response body as stream
        const originalBody = originalResponse.body;
        // get response headers
        const head = new Headers(originalResponse.headers);
        head.delete('content-security-policy');
        head.delete('content-security-policy-report-only');
        head.delete('clear-site-data');
        // Targets picked by the risu-url header all share the /proxy(2) URL, so
        // no cache (browser or CDN) may store a relay response for reuse, and
        // upstream cache headers (Expires, CDN-only ones) must not override that.
        head.set('Cache-Control', 'private, no-store');
        head.delete('Expires');
        head.delete('CDN-Cache-Control');
        head.delete('Cloudflare-CDN-Cache-Control');
        head.delete('Surrogate-Control');
        head.delete('Edge-Control');
        head.delete('X-Accel-Expires');
        head.delete('Content-Encoding');
        // Node's fetch already decompressed the body, so the upstream
        // (compressed) Content-Length no longer matches and would truncate the
        // response. Drop it and let the body stream out chunked.
        head.delete('Content-Length');
        const headObj = {};
        for (let [k, v] of head) {
            headObj[k] = v;
        }
        // send response headers to client
        res.header(headObj);
        // send response status to client
        res.status(originalResponse.status);
        // fetch gives a null body for 204, 205 and 304; there is nothing to pipe
        if (!originalResponse.body) {
            res.end();
            return;
        }
        // send response body to client
        await pipeline(originalResponse.body, idle.transform(), res);


    }
    catch (err) {
        if (res.destroyed) return;
        if (err?.name === 'AbortError') {
            // The client left; there is no one to send an error to.
            if (res.destroyed) return;
            if (!res.headersSent) {
                res.status(504).send({
                    error: idle.idle()
                        ? `Proxy upstream sent nothing for ${idleMs}ms`
                        : timeoutMs
                            ? `Proxy request timed out after ${timeoutMs}ms`
                            : 'Proxy request aborted'
                });
            } else {
                res.end();
            }
            return;
        }
        // URL queries and userinfo may contain credentials. Native fetch errors
        // can also repeat the URL, so log only the error kind and cause code.
        let logUrl = '(invalid URL)';
        try {
            const parsed = new URL(urlParam);
            logUrl = parsed.origin + parsed.pathname;
        } catch {}
        logger.error(`[Proxy] ${req.method} ${logUrl} ${err?.name || 'Error'} ${err?.cause?.code || ''}`);
        if (err && typeof err === 'object') {
            try { Object.defineProperty(err, '__logged', { value: true, configurable: true }); } catch {}
        }
        next(err);
        return;
    } finally {
        idle.cleanup();
        timeout.cleanup();
    }
}

const reverseProxyFunc_get = async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }

    let urlParam;
    try {
        urlParam = req.headers['risu-url'] ? decodeURIComponent(req.headers['risu-url']) : req.query.url;
    } catch {
        res.status(400).send({ error: 'Invalid URL header' });
        return;
    }

    if (!urlParam) {
        res.status(400).send({
            error:'URL has no param'
        });
        return;
    }
    const timeoutMs = getRequestTimeoutMs(req.headers['risu-timeout-ms']);
    const timeout = createTimeoutController(timeoutMs);
    // A client-configured total timeout longer than the default idle bound
    // (localNetworkTimeoutSec up to 3600s) must not be undercut by it.
    const idleMs = Math.max(PROXY_IDLE_TIMEOUT_MS, timeoutMs || 0);
    const idle = createIdleWatchdog(idleMs, timeout.signal);
    abortUpstreamOnClientClose(res, idle);
    let originalResponse;
    try {
    let rawHeader = req.headers;
    if (req.headers['risu-header']) {
        try {
            rawHeader = JSON.parse(decodeURIComponent(req.headers['risu-header']));
        } catch {
            res.status(400).send({ error: 'Invalid header JSON' });
            return;
        }
    }
    const header = normalizeForwardHeaders(rawHeader);
    // Strip the browser's session cookie only on the req.headers fallback;
    // explicit Cookie headers supplied in risu-header are kept intact.
    if (!req.headers['risu-header']) {
        for (const k of Object.keys(header)) {
            if (k.toLowerCase() === 'cookie') delete header[k];
        }
    }
    if (req.headers['x-risu-tk'] && !header['x-risu-tk']) {
        header['x-risu-tk'] = req.headers['x-risu-tk'];
    }
    if (req.headers['risu-location'] && !header['risu-location']) {
        header['risu-location'] = req.headers['risu-location'];
    }
    if(!header['x-forwarded-for']){
        header['x-forwarded-for'] = req.ip
    }
        // make request to original server
        originalResponse = await fetch(urlParam, {
            method: 'GET',
            headers: header,
            signal: idle.signal
        });
        // get response body as stream
        const originalBody = originalResponse.body;
        // get response headers
        const head = new Headers(originalResponse.headers);
        head.delete('content-security-policy');
        head.delete('content-security-policy-report-only');
        head.delete('clear-site-data');
        // Targets picked by the risu-url header all share the /proxy(2) URL, so
        // no cache (browser or CDN) may store a relay response for reuse, and
        // upstream cache headers (Expires, CDN-only ones) must not override that.
        head.set('Cache-Control', 'private, no-store');
        head.delete('Expires');
        head.delete('CDN-Cache-Control');
        head.delete('Cloudflare-CDN-Cache-Control');
        head.delete('Surrogate-Control');
        head.delete('Edge-Control');
        head.delete('X-Accel-Expires');
        head.delete('Content-Encoding');
        // Node's fetch already decompressed the body, so the upstream
        // (compressed) Content-Length no longer matches and would truncate the
        // response. Drop it and let the body stream out chunked.
        head.delete('Content-Length');
        const headObj = {};
        for (let [k, v] of head) {
            headObj[k] = v;
        }
        // send response headers to client
        res.header(headObj);
        // send response status to client
        res.status(originalResponse.status);
        // fetch gives a null body for 204, 205 and 304; there is nothing to pipe
        if (!originalResponse.body) {
            res.end();
            return;
        }
        // send response body to client
        await pipeline(originalResponse.body, idle.transform(), res);
    }
    catch (err) {
        if (res.destroyed) return;
        if (err?.name === 'AbortError') {
            // The client left; there is no one to send an error to.
            if (res.destroyed) return;
            if (!res.headersSent) {
                res.status(504).send({
                    error: idle.idle()
                        ? `Proxy upstream sent nothing for ${idleMs}ms`
                        : timeoutMs
                            ? `Proxy request timed out after ${timeoutMs}ms`
                            : 'Proxy request aborted'
                });
            } else {
                res.end();
            }
            return;
        }
        next(err);
        return;
    } finally {
        idle.cleanup();
        timeout.cleanup();
    }
}

let accessTokenCache = {
    token: null,
    expiry: 0
}
async function getSionywAccessToken() {
    if(accessTokenCache.token && Date.now() < accessTokenCache.expiry){
        return accessTokenCache.token;
    }
    //Schema of the client data file
    // {
    //     refresh_token: string;
    //     client_id: string;
    //     client_secret: string;
    // }
    
    const clientDataPath = path.join(process.cwd(), 'save', '__sionyw_client_data.json');
    let refreshToken = ''
    let clientId = ''
    let clientSecret = ''
    if(!existsSync(clientDataPath)){
        throw new Error('No Sionyw client data found');
    }
    const clientDataRaw = readFileSync(clientDataPath, 'utf-8');
    const clientData = JSON.parse(clientDataRaw);
    refreshToken = clientData.refresh_token;
    clientId = clientData.client_id;
    clientSecret = clientData.client_secret;

    //Oauth Refresh Token Flow
    
    const tokenResponse = await fetch('account.sionyw.com/account/api/oauth/token', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: clientId,
            client_secret: clientSecret
        })
    })

    if(!tokenResponse.ok){
        throw new Error('Failed to refresh Sionyw access token');
    }

    const tokenData = await tokenResponse.json();

    //Update the refresh token in the client data file
    if(tokenData.refresh_token && tokenData.refresh_token !== refreshToken){
        clientData.refresh_token = tokenData.refresh_token;
        writeFileSync(clientDataPath, JSON.stringify(clientData), 'utf-8');
    }

    accessTokenCache.token = tokenData.access_token;
    accessTokenCache.expiry = Date.now() + (tokenData.expires_in * 1000) - (5 * 60 * 1000); //5 minutes early

    return tokenData.access_token;
}


async function hubProxyFunc(req, res) {
    const excludedHeaders = [
        'content-encoding',
        'content-length',
        'transfer-encoding'
    ];

    try {
        const hubOrigin = new URL(hubURL).origin;
        const pathAndQuery = req.originalUrl.replace(/^\/hub-proxy/, '');
        const externalURL = new URL(hubURL + pathAndQuery);
        if (externalURL.origin !== hubOrigin) {
            res.status(400).send({ error: 'Invalid hub path' });
            return;
        }

        const headersToSend = { ...req.headers };
        delete headersToSend.host;
        delete headersToSend.connection;
        delete headersToSend['content-length'];
        delete headersToSend['x-risu-node-path'];
        delete headersToSend['risu-auth'];
        delete headersToSend.cookie;

        headersToSend.origin = hubOrigin;

        //if Authorization header is "Server-Auth, set the token to be Server-Auth
        if(headersToSend['Authorization'] === 'X-Node-Server-Auth'){
            //this requires password auth
            if(!await checkAuth(req, res)){
                return;
            }

            headersToSend['Authorization'] = "Bearer " + await getSionywAccessToken();
            delete headersToSend['risu-auth'];
        }
        
        
        let requestBody = undefined;
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            if (Buffer.isBuffer(req.body) || typeof req.body === 'string') {
                requestBody = req.body;
            } else if (req._body && req.body !== undefined) {
                requestBody = JSON.stringify(req.body);
            }
        }

        const response = await fetch(externalURL, {
            method: req.method,
            headers: headersToSend,
            body: requestBody,
            redirect: 'manual',
            duplex: 'half'
        });

        let finalResponse = response;
        if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
            const redirectUrl = new URL(response.headers.get('location'), externalURL);
            response.body?.cancel().catch(() => {});
            if (redirectUrl.origin !== hubOrigin) {
                res.status(502).send({ error: 'Hub redirected to a different origin' });
                return;
            }
            const switchToGet = response.status === 303
                || ((response.status === 301 || response.status === 302) && req.method === 'POST');
            const newHeaders = { ...headersToSend };
            if (switchToGet) {
                for (const k of Object.keys(newHeaders)) {
                    const lower = k.toLowerCase();
                    if (lower === 'content-type' || lower === 'content-length') delete newHeaders[k];
                }
            }
            finalResponse = await fetch(redirectUrl, {
                method: switchToGet ? 'GET' : req.method,
                headers: newHeaders,
                body: switchToGet ? undefined : requestBody,
                redirect: 'manual',
                ...(switchToGet ? {} : { duplex: 'half' })
            });
        }

        for (const [key, value] of finalResponse.headers.entries()) {
            // Skip encoding-related headers to prevent double decoding
            if (excludedHeaders.includes(key.toLowerCase())) {
                continue;
            }
            res.setHeader(key, value);
        }
        res.status(finalResponse.status);

        if (finalResponse.body) {
            await pipeline(finalResponse.body, res);
        } else {
            res.end();
        }
        
    } catch (error) {
        logger.error("[Hub Proxy] Error:", error);
        if (!res.headersSent) {
            res.status(502).send({ error: 'Proxy request failed: ' + error.message });
        } else {
            res.end();
        }
    }
}

app.get('/proxy', reverseProxyFunc_get);
app.get('/proxy2', reverseProxyFunc_get);
app.get('/hub-proxy/*', hubProxyFunc);

app.post('/proxy', reverseProxyFunc);
app.post('/proxy2', reverseProxyFunc);
app.put('/proxy', reverseProxyFunc);
app.put('/proxy2', reverseProxyFunc);
app.patch('/proxy', reverseProxyFunc);
app.patch('/proxy2', reverseProxyFunc);
app.delete('/proxy', reverseProxyFunc);
app.delete('/proxy2', reverseProxyFunc);
app.post('/hub-proxy/*', hubProxyFunc);

// --- Proxy Stream Job endpoints ---
app.post('/proxy-stream-jobs', async (req, res, next) => {
    try {
        if (!await checkProxyAuth(req, res)) {
            return;
        }

        const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
        const encodedUrl = encodeURIComponent(rawUrl);
        const url = sanitizeTargetUrl(decodeURIComponent(encodedUrl));
        if (!url) {
            res.status(400).send({ error: 'Invalid target URL. Only local/private network http(s) endpoints are allowed.' });
            return;
        }

        const method = typeof req.body?.method === 'string' ? req.body.method.toUpperCase() : 'POST';
        if (!['POST', 'GET', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
            res.status(400).send({ error: 'Invalid method' });
            return;
        }

        const bodyBase64 = typeof req.body?.bodyBase64 === 'string' ? req.body.bodyBase64 : '';
        if (bodyBase64.length > PROXY_STREAM_MAX_BODY_BASE64_BYTES) {
            res.status(413).send({ error: 'Request body too large' });
            return;
        }
        if (proxyStreamJobs.size >= PROXY_STREAM_MAX_ACTIVE_JOBS) {
            res.status(429).send({ error: 'Too many active stream jobs. Retry shortly.' });
            return;
        }
        const headers = normalizeForwardHeaders(req.body?.headers);
        const heartbeatSec = normalizeHeartbeatSec(Number(req.body?.heartbeatSec));
        const job = createProxyStreamJob({
            heartbeatSec,
            timeoutMs: req.body?.timeoutMs
        });

        void runProxyStreamJob(job, {
            targetUrl: url,
            headers,
            method,
            bodyBase64,
            clientIp: req.ip
        });

        res.send({
            jobId: job.id,
            heartbeatSec: job.heartbeatSec
        });
    } catch (error) {
        if (error instanceof URIError) {
            res.status(400).send({ error: 'Invalid URL encoding' });
            return;
        }
        next(error);
    }
});

app.delete('/proxy-stream-jobs/:jobId', async (req, res, next) => {
    try {
        if (!await checkProxyAuth(req, res)) {
            return;
        }
        const job = proxyStreamJobs.get(req.params.jobId);
        if (!job) {
            res.send({ success: true });
            return;
        }
        job.abortController.abort();
        markJobDone(job);
        cleanupJob(job.id);
        res.send({ success: true });
    } catch (error) {
        next(error);
    }
});

// --- Model Job endpoints (durable server-side model-preset relay) ---
// Recorder pattern: the server makes the provider request, streams the bytes
// to the client unchanged, and journals the same bytes to disk so a client
// that disconnects mid-generation can recover the response. All logic lives
// in model-jobs.cjs; registers /api/model-jobs* with /proxy2-level auth.
//
// Server reply push (SERVER-REPLY-PUSH): when a main job finishes and no page
// is watching it, push-notifications.cjs sends a Web Push to every subscribed
// browser; /api/push/* manages the subscriptions (same auth).
const { createPushNotifications } = require('./push-notifications.cjs');
const pushNotifications = createPushNotifications({ saveDir: savePath, logger, resolveChatLabel: findChatLabelForPush });
const { createModelJobs } = require('./model-jobs.cjs');
const modelJobs = createModelJobs({
    saveDir: savePath,
    logger,
    onJobTerminal: (job, attachment) => pushNotifications.handleJobTerminal(job, attachment),
    onJobClaimed: (jobId, meta) => pushNotifications.noteJobClaimed(jobId, meta),
});
modelJobs.registerRoutes(app, { auth: checkProxyAuth });
pushNotifications.registerRoutes(app, { auth: checkProxyAuth });

// Names for a reply push, from the cached catalog (chat stubs keep `name`).
// A cold cache yields no label — a notification never decodes the database.
function findChatLabelForPush(chatId) {
    const database = dbCache[DB_HEX_KEY];
    for (const character of database?.characters ?? []) {
        const chat = character?.chats?.find(candidate => candidate?.id === chatId);
        if (chat) return { characterName: character.name, chatName: chat.name };
    }
    return null;
}

// --- Gemini PDF input (GEMINI-PDF-INPUT) ---
// POST /api/gemini/pdf-input renders the context of a native-Gemini request
// into one text-layer PDF (the client splices it into the request). Fonts and
// pdfkit load on first use; see gemini-pdf-input.cjs.
const { createGeminiPdfInput } = require('./gemini-pdf-input.cjs');
createGeminiPdfInput({ logger }).registerRoutes(app, { auth: checkProxyAuth });

// app.get('/api/password', async(req, res)=> {
//     if(password === ''){
//         res.send({status: 'unset'})
//     }
//     else if(req.body.password && req.body.password.trim() === password.trim()){
//         res.send({status:'correct'})
//     }
//     else{
//         res.send({status:'incorrect'})
//     }
// })

app.get('/api/test_auth', async(req, res) => {

    if(!password){
        res.send({status: 'unset'})
    }
    else if(!await checkAuth(req, res, true)){
        // JWT missing/invalid – fall back to session cookie (survives page refresh)
        const sessionToken = parseSessionCookie(req)
        if (sessionToken && (sessions.get(sessionToken) ?? 0) > Date.now()) {
            res.send({status: 'success', token: createServerJwt()})
        } else {
            res.send({status: 'incorrect'})
        }
    }
    else{
        res.send({status: 'success', token: createServerJwt()})
    }
})

app.post('/api/login', loginRouteLimiter, async (req, res, next) => {
    try {
        if (password === '') {
            res.status(400).send({ error: 'Password not set' });
            return;
        }
        if (typeof req.body?.password !== 'string' || !req.body.password.trim()) {
            res.status(400).send({ error: 'Password incorrect' });
            return;
        }
        const submittedHash = nodeCrypto.createHash('sha256').update(req.body.password.trim(), 'utf-8').digest();
        const storedHash = nodeCrypto.createHash('sha256').update(password.trim(), 'utf-8').digest();
        if (nodeCrypto.timingSafeEqual(submittedHash, storedHash)) {
            res.send({ status: 'success', token: createServerJwt() });
        } else {
            res.status(400).send({ error: 'Password incorrect' });
        }
    } catch (error) {
        next(error);
    }
})

// NodeOnly: token refresh endpoint (pairs with server-side JWT)
app.post('/api/token/refresh', async (req, res, next) => {
    try {
        if (!await checkAuth(req, res, false, {allowExpired: true})) return
        res.json({ token: createServerJwt() })
    } catch (error) {
        next(error);
    }
})

// Reload-on-return check: side-effect-free writer-lock state for this session.
// The client calls it when the tab regains visibility/focus and reloads ONLY
// on 'stale' — before the user has done anything, so nothing is lost.
app.get('/api/session/lock-status', async (req, res, next) => {
    try {
        if (!await checkAuth(req, res)) return
        const id = req.headers['x-session-id']
        // During an account import every open page reloads into the import screen.
        res.json({ state: risuAccountImport.isBlocking() ? 'stale' : sessionLock.peek(typeof id === 'string' ? id : '') })
    } catch (error) {
        next(error);
    }
})

// Claim the writer lock at the start of an explicit user action, before the
// client mutates a chat or starts a potentially long model request. Previously
// a stale tab was discovered only when the generated reply was finally saved;
// that produced "Failed to save 1 chat" after the user had already waited for
// the model. The claim carries a user gesture, so any session — fresh or one
// left open while another device wrote — takes the lock without writing data.
app.post('/api/session/claim', async (req, res, next) => {
    try {
        if (!await checkAuth(req, res)) return
        if (!checkActiveSession(req, res)) return
        res.json({ ok: true })
    } catch (error) {
        next(error);
    }
})

// Per-chat generation lease. Unlike the legacy global writer claim above,
// this blocks only the SAME chat and therefore permits PC + phone (or two
// browsers) to work in different conversations at once. The ETag precondition
// catches a chat that changed after this client hydrated it, before any model
// tokens or local chat mutations are spent.
app.post('/api/chat-session/:chaId/:chatId/claim', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return
    const clientId = chatClientId(req)
    if (!clientId) return res.status(400).json({ error: 'x-chat-client-id required' })
    try {
        await queueMutableStorageOperation(async () => {
            const chaId = req.params.chaId
            const chatId = req.params.chatId
            await ensureChatStore()
            const force = req.headers['x-chat-force'] === '1'
            const result = chatSessionLock.claim(
                chatSessionKey(chaId, chatId),
                clientId,
                typeof req.headers['x-session-id'] === 'string' ? req.headers['x-session-id'] : '',
                { force },
            )
            if (!result.ok) {
                return res.status(409).json({
                    error: 'This chat is already generating on another page or device',
                    code: 'CHAT_BUSY',
                    retryAfterMs: result.retryAfterMs,
                })
            }
            const hasCurrent = chatBodyStore.has(chaId, chatId)
            const catalogChat = findCatalogChat(chaId, chatId)
            let currentEtag = null
            if (hasCurrent) {
                if (!restoreColdStorageBody(chaId, chatId)) {
                    return res.status(500).json({ error: 'Cold storage restore failed' })
                }
                currentEtag = chatBodyStore.etag(chaId, chatId)
            }
            const expectedEtag = req.headers['x-chat-etag']
            // A heartbeat from the current owner may race its own successful
            // chat save and carry the immediately previous ETag. Ownership is
            // already exclusive, so only a NEW claimant needs the comparison.
            const version = evaluateChatVersion({
                expectedEtag: chatBodyStore.acceptsEtag(chaId, chatId, expectedEtag) ? currentEtag : expectedEtag,
                currentEtag,
                renewed: result.renewed,
                hasCurrentPayload: hasCurrent,
                hasCatalogStub: catalogChat?._stub === true,
            })
            if (!version.ok && force) {
                // Taken over although this page's copy is behind the server:
                // the send goes ahead, and no ETag is handed out, so the
                // page's next save still meets the conflict and keeps the
                // server copy as its own chat when the two diverged.
                return res.json({ ok: true, forced: true, versionConflict: version.reason, expiresInMs: result.expiresInMs })
            }
            if (!version.ok) {
                chatSessionLock.release(chatSessionKey(chaId, chatId), clientId)
                return res.status(409).json({
                    error: version.reason === 'missing'
                        ? 'Chat no longer exists on the server'
                        : 'Chat changed on another device',
                    code: 'CHAT_VERSION_CONFLICT',
                    currentEtag,
                })
            }
            res.json({
                ok: true,
                etag: currentEtag,
                repairMissingPayload: version.repairMissingPayload,
                expiresInMs: result.expiresInMs,
            })
        })
    } catch (error) { next(error) }
})

app.delete('/api/chat-session/:chaId/:chatId', async (req, res) => {
    if (!await checkAuth(req, res)) return
    const clientId = chatClientId(req)
    if (!clientId) return res.status(400).json({ error: 'x-chat-client-id required' })
    res.json(chatSessionLock.release(
        chatSessionKey(req.params.chaId, req.params.chatId),
        clientId,
    ))
})

// Why a page opened and on what (src/ts/bootReason.ts), for the log: the
// user's phone app reopened after a short time in the background
// (2026-10-13), and the log could not tell that device or cause apart.
function describeBoot(req) {
    const clean = (value, max) => String(value ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, max).trim()
    const reason = clean(req.headers['x-boot-reason'], 120)
    const ua = String(req.headers['user-agent'] ?? '')
    // In list order: an Android UA also says Linux; Edge and Samsung also say Chrome.
    const device = ['Android', 'iPhone', 'iPad', 'Windows', 'Macintosh', 'CrOS', 'Linux'].find((name) => ua.includes(name)) ?? '?'
    const browser = ['SamsungBrowser', 'EdgA', 'Edg', 'OPR', 'Firefox', 'CriOS', 'Chrome', 'Safari']
        .map((name) => new RegExp(`${name}/\\d+`).exec(ua)?.[0]).find(Boolean) ?? '?'
    const from = clean(req.headers['x-forwarded-for'], 60)
    return ` (${reason || 'no reason'}; ${device} ${browser}${from ? `; from ${from}` : ''})`
}

// ── Session cookie issuance (F-0) ──────────────────────────────────────────
// Called once after JWT auth succeeds. Issues a long-lived cookie so that
// <img src="/api/asset/..."> requests can be authenticated without JS.
app.post('/api/session', async (req, res, next) => {
    try {
        if (!await checkAuth(req, res)) return
        const clientSessionId = req.headers['x-session-id']
        if (typeof clientSessionId === 'string') {
            // Registers the boot; takes the lock only if nobody holds it.
            sessionLock.register(clientSessionId)
            console.log(`[Session] Session boot registered${describeBoot(req)}`)
        }
        const token = nodeCrypto.randomBytes(32).toString('hex')
        const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000
        sessions.set(token, expiresAt)
        // Prune stale sessions (bounded by single-user usage, safe to do inline)
        for (const [t, exp] of sessions) {
            if (exp < Date.now()) sessions.delete(t)
        }
        saveSessions()
        const maxAge = 7 * 24 * 60 * 60 // seconds
        res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}; Path=/`)
        res.json({ ok: true })
    } catch (error) {
        next(error);
    }
})

// ── Direct asset serving (F-1) ─────────────────────────────────────────────
// Serves KV-stored assets as proper HTTP responses with long-term caching.
// Key is hex-encoded to safely pass through URL. Auth via session cookie.
//
// Storage formats differ by key prefix:
//   assets/*        → raw binary (Uint8Array)
//   inlay/*         → JSON { data: "data:<mime>;base64,...", ext, type, ... }
//   inlay_thumb/*   → JSON { data: "data:<mime>;base64,...", ext, type, ... }

/**
 * Extract raw binary and content-type from a KV value.
 * Handles both raw binary (assets/) and JSON+base64 wrapped (inlay/) formats.
 */
function resolveAssetPayload(key, rawValue) {
    // inlay/ and inlay_thumb/ keys store JSON with base64 data URI
    if (key.startsWith('inlay/') || key.startsWith('inlay_thumb/')) {
        try {
            const json = JSON.parse(rawValue.toString('utf-8'))
            const dataUri = json.data
            if (typeof dataUri === 'string' && dataUri.startsWith('data:')) {
                // Parse "data:<mime>;base64,<payload>"
                const commaIdx = dataUri.indexOf(',')
                const meta = dataUri.substring(5, commaIdx) // after "data:"
                const mime = meta.split(';')[0]
                const binary = Buffer.from(dataUri.substring(commaIdx + 1), 'base64')
                return { binary, contentType: mime || 'application/octet-stream' }
            }
            // Fallback: ext field
            const ext = (json.ext || '').toLowerCase()
            const mime = ASSET_EXT_MIME[ext] || 'application/octet-stream'
            return { binary: rawValue, contentType: mime }
        } catch {
            // JSON parse failed — treat as raw binary
        }
    }

    // assets/* and others: raw binary
    const ext = key.split('.').pop()?.toLowerCase()
    const contentType = ASSET_EXT_MIME[ext] || detectMime(rawValue)
    return { binary: rawValue, contentType }
}

function validateExternalAssetManifestValue(rawValue) {
    let manifest;
    try {
        manifest = JSON.parse(Buffer.from(rawValue).toString('utf-8'));
    } catch (error) {
        throw new Error(`Invalid external asset manifest JSON: ${error?.message || error}`);
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
        || manifest.version !== 1 || !manifest.assets
        || typeof manifest.assets !== 'object' || Array.isArray(manifest.assets)) {
        throw new Error('Invalid or unsupported external asset manifest structure');
    }
    for (const [uri, entry] of Object.entries(manifest.assets)) {
        if (!isExternalAssetUri(uri) || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`Invalid external asset manifest entry: ${uri.slice(0, 160)}`);
        }
        const parsed = parseExternalAssetUri(uri);
        if (entry.uri !== parsed.uri) {
            throw new Error(`External asset manifest URI mismatch: ${uri}`);
        }
        if (entry.providerId !== parsed.providerId) {
            throw new Error(`External asset manifest provider mismatch: ${uri}`);
        }
        if (entry.hash !== parsed.hash) {
            throw new Error(`External asset manifest hash mismatch: ${uri}`);
        }
        if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
            throw new Error(`External asset manifest has invalid size: ${uri}`);
        }
    }
    return manifest;
}

async function readMigratedInternalAssetFallback(internalKey) {
    if (!internalKey.startsWith('assets/')) return null;
    const runtime = await getExternalAssetRuntime();
    const record = await runtime.manifestStore.findByInternalKey(internalKey);
    if (!record) return null;
    const result = await runtime.service.readWithMeta(record.uri);
    return {
        binary: result.data,
        contentType: servedAssetContentType(result.data, record.mimeType),
        source: result.source,
        hash: record.hash,
    };
}

const THUMB_MAX_SIDE = 320;
const THUMB_QUALITY = 75;
const THUMB_CACHE_VERSION = 1;
const THUMB_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp']);
// Asset keys are normally content hashes, but imports and legacy plugins can
// overwrite a stable key. Force cheap ETag revalidation so a year-long browser
// cache cannot preserve old/corrupt bytes after the server has been repaired.
const REVALIDATING_ASSET_CACHE_CONTROL = 'private, no-cache';

// wasm-vips runs synchronously on the event loop, so builds are serialized:
// other requests get served between them, and a request queued behind a build
// of the same thumbnail finds it cached instead of building it again.
let thumbnailQueue = Promise.resolve();

async function getInlayThumbnail(id, sourcePath, version) {
    const thumbPath = getInlayThumbPath(id, version);
    const readCached = () => fs.readFile(thumbPath).catch(() => null);
    const cached = await readCached();
    if (cached) return cached;
    const build = thumbnailQueue.then(async () => {
        const fresh = await readCached();
        if (fresh) return fresh;
        const thumb = await generateThumbnail(await fs.readFile(sourcePath));
        const tmpPath = `${thumbPath}.tmp`;
        try {
            await fs.mkdir(inlayThumbDir, { recursive: true });
            await fs.writeFile(tmpPath, thumb);
            await fs.rename(tmpPath, thumbPath);
        } finally {
            await fs.rm(tmpPath, { force: true });
        }
        return thumb;
    });
    thumbnailQueue = build.catch(() => {});
    return await build;
}

async function generateThumbnail(buffer) {
    const vips = await getVips()
    const img = vips.Image.thumbnailBuffer(buffer, THUMB_MAX_SIDE, {
        height: THUMB_MAX_SIDE,
        size: 'down',
    })
    try {
        const out = img.writeToBuffer('.webp', { Q: THUMB_QUALITY })
        return Buffer.from(out);
    } finally {
        img.delete()
    }
}

const configuredThumbnailCacheBytes = Number.parseInt(process.env.RISU_THUMBNAIL_CACHE_MAX_BYTES || '', 10);
const assetThumbnailCache = createThumbnailCache({
    rootDir: path.join(savePath, 'thumbnail-cache'),
    maxBytes: Number.isSafeInteger(configuredThumbnailCacheBytes) && configuredThumbnailCacheBytes > 0
        ? configuredThumbnailCacheBytes
        : 256 * 1024 * 1024,
    maxConcurrent: 2,
    generate: generateThumbnail,
    logger,
});
assetThumbnailCache.prune().catch((error) => logger.warn('[ThumbnailCache] startup prune failed', error));

function thumbnailRouteError(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function isThumbnailableImage(reference, contentType = '') {
    if (/^image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;|$)/i.test(contentType)) return true;
    const extension = String(reference).split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase();
    return THUMB_IMAGE_EXTS.has(extension);
}

async function describeAssetThumbnail(reference) {
    if (isExternalAssetUri(reference)) {
        const runtime = await getExternalAssetRuntime();
        const entry = await runtime.manifestStore.get(reference);
        if (!entry) throw thumbnailRouteError(404, 'External asset is missing from manifest');
        if (entry.mimeType && !isThumbnailableImage('', entry.mimeType)) {
            throw thumbnailRouteError(415, 'External asset is not a supported thumbnail image');
        }
        return {
            identity: `external:${entry.hash}:${THUMB_MAX_SIDE}:${THUMB_QUALITY}:v${THUMB_CACHE_VERSION}`,
            loadSource: async () => {
                const result = await runtime.service.readWithMeta(reference);
                const contentType = entry.mimeType || detectMime(result.data);
                if (!isThumbnailableImage('', contentType)) {
                    throw thumbnailRouteError(415, 'External asset is not a supported thumbnail image');
                }
                return result.data;
            },
        };
    }

    if (!reference.startsWith('assets/')) {
        throw thumbnailRouteError(400, 'Only ordinary or external assets can be thumbnailed');
    }
    if (!isThumbnailableImage(reference)) {
        throw thumbnailRouteError(415, 'Asset is not a supported thumbnail image');
    }

    const updatedAt = kvGetUpdatedAt(reference);
    if (updatedAt !== null) {
        return {
            identity: `internal:${reference}:${updatedAt}:${THUMB_MAX_SIDE}:${THUMB_QUALITY}:v${THUMB_CACHE_VERSION}`,
            loadSource: async () => {
                const data = kvGet(reference);
                if (!data) throw thumbnailRouteError(404, 'Asset not found');
                const { binary, contentType } = resolveAssetPayload(reference, data);
                if (!isThumbnailableImage(reference, contentType)) {
                    throw thumbnailRouteError(415, 'Asset is not a supported thumbnail image');
                }
                return binary;
            },
        };
    }

    // Pre-migration safety backups may still reference the former internal key.
    // This rare path reads through the verified external -> trash -> internal
    // fallback chain before consulting the derived thumbnail cache.
    const fallback = await readMigratedInternalAssetFallback(reference);
    if (!fallback) throw thumbnailRouteError(404, 'Asset not found');
    if (!isThumbnailableImage(reference, fallback.contentType)) {
        throw thumbnailRouteError(415, 'Asset is not a supported thumbnail image');
    }
    return {
        identity: `fallback:${fallback.hash || reference}:${THUMB_MAX_SIDE}:${THUMB_QUALITY}:v${THUMB_CACHE_VERSION}`,
        loadSource: async () => fallback.binary,
    };
}

// PocketRisu: only authenticated Realm searches may use the reader's relay.
app.get('/api/realm-relay/*', sessionAuthMiddleware, (req, res) => {
    return forwardRealmSearch(req, res, { hubOrigin: new URL(hubURL).origin, logger });
});

let activePluginAssetInspections = 0;
app.post('/api/assets/inspect', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try { validateInspectionBatch(req.body?.paths); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    if (activePluginAssetInspections >= 2) {
        return res.status(429).set('Retry-After', '1').json({ error: 'Asset inspection is busy' });
    }
    activePluginAssetInspections++;
    try {
        const results = await inspectAssetReferences(req.body.paths, {
            statInternal: (key) => kvSize(key),
            runtime: await getExternalAssetRuntime(),
        });
        res.set('Cache-Control', 'no-store').json({ results, metadataOnly: true });
    } catch (error) { next(error); }
    finally { activePluginAssetInspections--; }
});

app.get('/api/asset-thumbnail/:hexKey', sessionAuthMiddleware, async (req, res) => {
    try {
        const reference = Buffer.from(req.params.hexKey, 'hex').toString('utf-8');
        const descriptor = await describeAssetThumbnail(reference);
        const etag = `"thumb-${cacheFileName(descriptor.identity).slice(0, -5)}"`;
        if (req.headers['if-none-match'] === etag) {
            return res.status(304).set('Cache-Control', REVALIDATING_ASSET_CACHE_CONTROL).end();
        }

        const thumbnail = await assetThumbnailCache.get(descriptor.identity, descriptor.loadSource);
        res.set({
            'Content-Type': 'image/webp',
            'Content-Length': String(thumbnail.data.length),
            'Cache-Control': REVALIDATING_ASSET_CACHE_CONTROL,
            'ETag': etag,
            'X-PocketRisu-Thumbnail-Source': thumbnail.source,
        });
        res.send(thumbnail.data);
    } catch (error) {
        const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
        if (statusCode >= 500) logger.error('[AssetThumbnail] Failed to serve thumbnail:', error);
        res.status(statusCode).set('Cache-Control', 'no-store').json({
            error: error?.message || 'Thumbnail unavailable',
        });
    }
});

const ASSET_ROUTE_PREFIXES = ['assets/', 'inlay/', 'inlay_thumb/'];

app.get('/api/asset/:hexKey', sessionAuthMiddleware, async (req, res) => {
    try {
        if (!isHex(req.params.hexKey)) {
            return res.status(400).set('Cache-Control', 'no-store').end()
        }
        const key = Buffer.from(req.params.hexKey, 'hex').toString('utf-8')
        if (!ASSET_ROUTE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
            return res.status(403).set('Cache-Control', 'no-store').end()
        }

        if (key.startsWith('inlay/')) {
            const id = key.slice('inlay/'.length)
            const file = await readInlayFile(id)
            if (file) {
                const etag = `"${Math.floor(file.mtimeMs)}"`
                if (req.headers['if-none-match'] === etag) {
                    return res.status(304).set('Cache-Control', REVALIDATING_ASSET_CACHE_CONTROL).end()
                }
                res.set({
                    'Content-Type': file.mime,
                    'Cache-Control': REVALIDATING_ASSET_CACHE_CONTROL,
                    'ETag': etag,
                })
                return res.send(file.buffer)
            }
            return res.status(404).set('Cache-Control', 'no-store').end()
        }

        if (key.startsWith('inlay_thumb/')) {
            const id = key.slice('inlay_thumb/'.length)
            const sidecar = await readInlaySidecar(id);
            if (!sidecar || sidecar.type !== 'image' || !THUMB_IMAGE_EXTS.has(sidecar.ext)) {
                return res.status(404).end()
            }
            const filePath = await resolveInlayFilePath(id)
            if (!filePath) return res.status(404).set('Cache-Control', 'no-store').end()
            const stat = await fs.stat(filePath)
            const etag = `"thumb-${Math.floor(stat.mtimeMs)}"`
            if (req.headers['if-none-match'] === etag) {
                return res.status(304).set('Cache-Control', REVALIDATING_ASSET_CACHE_CONTROL).end()
            }
            const thumb = await getInlayThumbnail(id, filePath, inlaySourceVersion(stat))
            res.set({
                'Content-Type': 'image/webp',
                'Cache-Control': REVALIDATING_ASSET_CACHE_CONTROL,
                'ETag': etag,
            })
            return res.send(thumb)
        }

        // Fast-path 304: check updated_at BEFORE loading the blob.
        const updatedAt = kvGetUpdatedAt(key)
        if (updatedAt === null) {
            // A pre-migration safety DB (or an unknown embedded legacy
            // reference) may still request the old assets/... key after its KV
            // value moved to recoverable trash. Resolve it through the same
            // verified external -> trash -> internal fallback chain.
            const fallback = await readMigratedInternalAssetFallback(key)
            if (!fallback) return res.status(404).set('Cache-Control', 'no-store').end()
            const fallbackHeaders = {
                'Content-Type': fallback.contentType,
                'Cache-Control': 'private, no-store',
                'X-PocketRisu-Asset-Source': fallback.source,
            }
            if (fallback.hash) fallbackHeaders.ETag = `"external-${fallback.hash}"`
            res.set(fallbackHeaders)
            return res.send(fallback.binary)
        }

        const etag = `"${updatedAt}"`
        if (req.headers['if-none-match'] === etag) {
            return res.status(304).set('Cache-Control', REVALIDATING_ASSET_CACHE_CONTROL).end()
        }

        const data = kvGet(key)
        if (!data) return res.status(404).set('Cache-Control', 'no-store').end()

        const { binary, contentType } = resolveAssetPayload(key, data)
        res.set({
            'Content-Type': servedAssetContentType(binary, contentType),
            'Cache-Control': REVALIDATING_ASSET_CACHE_CONTROL,
            'ETag': etag,
        })
        res.send(binary)
    } catch (error) {
        logger.error('[Asset] Failed to serve asset:', error);
        res.status(500).end()
    }
})

// External asset URLs are authenticated like ordinary <img src> assets. A URL
// names the SHA-256 of its bytes and every read is checked against it
// (verifyContent in external-assets.cjs), so the bytes behind a URL never
// change and the hash is a strong ETag. `private, no-cache` lets the browser
// keep a copy in its own size-capped cache but ask before each reuse, through
// the session check, so an expired session cannot show it from cache; the
// answer is a 304 with no body. A message drawn again on the same page reuses
// the copy without asking: browsers reuse an image already validated for the
// page, which they never do for no-store. With no-store, a card battle that
// redraws its window every scene downloaded every picture again each time.
app.get('/api/external-assets/content/:hexUri', sessionAuthMiddleware, async (req, res) => {
    try {
        const uri = Buffer.from(req.params.hexUri, 'hex').toString('utf-8');
        if (!isExternalAssetUri(uri)) return res.status(400).json({ error: 'Invalid external asset URI' });
        const runtime = await getExternalAssetRuntime();
        const entry = await runtime.manifestStore.get(uri);
        if (!entry) return res.status(404).json({ error: 'External asset is missing from manifest' });
        res.set({
            'Cache-Control': REVALIDATING_ASSET_CACHE_CONTROL,
            'ETag': `"${entry.hash}"`,
        });
        // The ETag is known before any byte is read, so a match reads nothing.
        if (req.fresh) return res.status(304).end();
        const result = await runtime.service.readWithMeta(uri);
        res.set({
            'Content-Type': servedAssetContentType(result.data, entry.mimeType),
            'X-PocketRisu-Asset-Source': result.source,
        });
        res.send(result.data);
    } catch (error) {
        logger.error('[ExternalAssets] Content read failed', error);
        if (!res.headersSent) res.removeHeader('ETag');
        res.status(502).set('Cache-Control', 'no-store').json({
            error: error?.message || 'External asset unavailable',
            code: error?.code || 'EXTERNAL_ASSET_ERROR',
        });
    }
});

app.get('/api/external-assets/status', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try { res.json(await externalAssetStatus()); }
    catch (error) { next(error); }
});

app.post('/api/external-assets/doctor/scan', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    if (exclusiveStorageReason) {
        return res.status(409).json({ error: `Asset diagnosis is unavailable while storage is locked for ${exclusiveStorageReason}` });
    }
    if (externalAssetMigrationInProgress || importInProgress) {
        return res.status(409).json({ error: 'Asset diagnosis is unavailable during migration/import' });
    }
    if (activeAssetDoctorJobId) {
        return res.status(409).json({
            error: 'An asset diagnosis is already running',
            job: publicAssetDoctorJob(assetDoctorJobs.get(activeAssetDoctorJobId)),
        });
    }
    const sampleLimitRaw = Number(req.body?.sampleLimit);
    const maxSampleBytesRaw = Number(req.body?.maxSampleBytes);
    const scanOptions = {
        sampleLimit: Number.isSafeInteger(sampleLimitRaw) ? Math.max(0, Math.min(100, sampleLimitRaw)) : 12,
        maxSampleBytes: Number.isSafeInteger(maxSampleBytesRaw)
            ? Math.max(1, Math.min(32 * 1024 * 1024, maxSampleBytesRaw))
            : 16 * 1024 * 1024,
    };
    const now = Date.now();
    const job = {
        id: nodeCrypto.randomUUID(),
        status: 'queued',
        createdAt: now,
        updatedAt: now,
        progress: { phase: 'queued', current: 0, total: 0 },
        result: null,
        error: null,
        repair: null,
    };
    assetDoctorJobs.set(job.id, job);
    activeAssetDoctorJobId = job.id;
    void runAssetDoctorJob(job, scanOptions);
    res.status(202).json({ job: publicAssetDoctorJob(job) });
});

app.get('/api/external-assets/doctor/jobs', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    const jobs = [...assetDoctorJobs.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, ASSET_DOCTOR_MAX_JOBS)
        .map(publicAssetDoctorJob);
    res.json({ jobs });
});

app.get('/api/external-assets/doctor/jobs/:jobId', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    const job = assetDoctorJobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Asset diagnosis job not found' });
    res.json({ job: publicAssetDoctorJob(job) });
});

app.post('/api/external-assets/doctor/jobs/:jobId/repair', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    if (req.body?.confirmed !== true) {
        return res.status(400).json({ error: 'Explicit confirmation is required before asset repair' });
    }
    if (externalAssetMigrationInProgress || importInProgress) {
        return res.status(409).json({ error: 'Asset repair is unavailable during migration/import' });
    }
    const job = assetDoctorJobs.get(req.params.jobId);
    if (!job || job.status !== 'completed' || !job.result) {
        return res.status(409).json({ error: 'A completed diagnosis job is required before repair' });
    }
    const requestedIds = Array.isArray(req.body?.issueIds)
        ? new Set(req.body.issueIds.filter((value) => typeof value === 'string'))
        : null;
    const repairable = job.result.issues.filter((issue) => (
        issue.repairable && (!requestedIds || requestedIds.has(issue.id))
    ));
    // One reference may have both a corrupt-cache and provider issue. Prefer
    // exact-hash restore, which also refreshes the cache, and touch each object
    // at most once per confirmed batch.
    const selectedByReference = new Map();
    for (const issue of repairable) {
        const previous = selectedByReference.get(issue.reference);
        if (!previous || issue.repairAction === 'restore-exact-hash') {
            selectedByReference.set(issue.reference, issue);
        }
    }
    const selected = [...selectedByReference.values()];
    if (selected.length === 0) return res.status(400).json({ error: 'No selected issue has a safe automatic repair' });
    if (selected.length > 100) return res.status(400).json({ error: 'Repair batches are limited to 100 assets' });

    const storageReason = `asset doctor repair ${job.id}`;
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    const repairId = nodeCrypto.randomUUID();
    const manifestBackupKey = `external-assets/doctor-backups/${Date.now()}-${repairId}.json`;
    const journalFile = path.join(externalAssetStateDir, 'doctor-journals', `${repairId}.json`);
    const journal = {
        version: 1,
        id: repairId,
        jobId: job.id,
        status: 'running',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        manifestBackupKey: null,
        referencesChanged: 0,
        originalsDeleted: 0,
        requested: selected.map((issue) => ({
            issueId: issue.id,
            reference: issue.reference,
            action: issue.repairAction,
        })),
        results: [],
    };
    try {
        if (externalAssetManifestStore.statsSync().count > 0) {
            kvSet(manifestBackupKey, externalAssetManifestStore.exportBufferSync());
            journal.manifestBackupKey = manifestBackupKey;
        }
        await writeAssetDoctorJournal(journalFile, journal);
        const runtime = await getExternalAssetRuntime();
        for (const issue of selected) {
            try {
                let result;
                if (issue.repairAction === 'invalidate-cache') {
                    runtime.service.invalidateCache(issue.reference);
                    result = await runtime.service.verify(issue.reference);
                } else if (issue.repairAction === 'restore-exact-hash') {
                    result = await runtime.service.repairFromFallback(issue.reference);
                } else {
                    throw new Error(`Unsupported repair action: ${issue.repairAction}`);
                }
                journal.results.push({
                    issueId: issue.id,
                    reference: issue.reference,
                    action: issue.repairAction,
                    ok: true,
                    source: result.source || 'external',
                    size: result.size,
                });
            } catch (error) {
                journal.results.push({
                    issueId: issue.id,
                    reference: issue.reference,
                    action: issue.repairAction,
                    ok: false,
                    error: error?.message || String(error),
                    code: error?.code || null,
                });
            }
            journal.updatedAt = Date.now();
            await writeAssetDoctorJournal(journalFile, journal);
        }
        journal.status = journal.results.every((result) => result.ok) ? 'completed' : 'completed-with-errors';
        journal.updatedAt = Date.now();
        await writeAssetDoctorJournal(journalFile, journal);
        job.repair = {
            id: repairId,
            status: journal.status,
            manifestBackupKey: journal.manifestBackupKey,
            repaired: journal.results.filter((result) => result.ok).length,
            failed: journal.results.filter((result) => !result.ok).length,
            results: journal.results,
        };
        job.updatedAt = Date.now();
        res.json({ ok: job.repair.failed === 0, repair: job.repair });
    } catch (error) {
        journal.status = 'failed';
        journal.updatedAt = Date.now();
        journal.error = error?.message || String(error);
        await writeAssetDoctorJournal(journalFile, journal).catch(() => {});
        res.status(500).json({ error: journal.error, repairId });
    } finally {
        endExclusiveStorage(storageReason);
    }
});

// New Node-environment assets are born directly in the active external
// provider. If the provider is disabled or this request fails, nodeStorage
// deliberately falls back to the ordinary /api/write path so imports remain
// usable during an H: drive outage.
app.post('/api/external-assets/write', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    const filePath = normalizeFilePathHeader(req.headers['file-path']);
    if (!filePath || !isHex(filePath) || !req.body) {
        return res.status(400).json({ error: 'Asset path and body are required' });
    }
    const key = Buffer.from(filePath, 'hex').toString('utf-8');
    if (!key.startsWith('assets/') || key.includes('..')) {
        return res.status(400).json({ error: 'Only canonical assets/* paths may be externalized' });
    }
    const importId = readImportIdHeader(req, res);
    if (importId === false) return;
    try {
        const runtime = await getExternalAssetRuntime();
        if (!runtime.config.enabled) {
            return res.status(409).json({ error: 'External asset storage is disabled' });
        }
        const { binary, contentType } = resolveAssetPayload(key, Buffer.from(req.body));
        // One writer per object at a time, so the import journal sees whether
        // this write created it and who wrote it after (import-asset-journal.cjs).
        const uri = makeExternalAssetUri(runtime.config.activeProvider, sha256Hex(binary));
        const result = await importAssetJournal.withKeyLock(uri, async () => {
            const written = await runtime.service.writeDirect({
                providerId: runtime.config.activeProvider,
                data: binary,
                mimeType: contentType,
                assetName: path.basename(key),
            });
            importAssetJournal.recordWrite(written.uri, importId, written.created === true);
            return written;
        });
        res.json({ success: true, uri: result.uri, hash: result.hash, size: result.size });
    } catch (error) {
        next(error);
    }
});

app.put('/api/external-assets/config', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    if (externalAssetMigrationInProgress || importInProgress) {
        return res.status(409).json({ error: 'External asset configuration is locked during migration/import' });
    }
    const storageReason = 'external asset configuration';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    try {
        await writeExternalAssetConfig(req.body || {});
        res.json(await externalAssetStatus());
    } catch (error) {
        res.status(400).json({ error: error?.message || 'Invalid external asset configuration' });
    } finally {
        endExclusiveStorage(storageReason);
    }
});

function externalMigrationConflict(message) {
    return Object.assign(new Error(message), { statusCode: 409 });
}

function publicExternalMigrationJob(job) {
    if (!job) return null;
    const planning = externalAssetPlanningProgress.get(job.id);
    return planning ? { ...job, planning } : job;
}

function runExternalAssetWorker(scriptName, data, onProgress) {
    const worker = new Worker(path.join(__dirname, scriptName), { workerData: data });
    const promise = new Promise((resolve, reject) => {
        let settled = false;
        const finish = (callback, value) => {
            if (settled) return;
            settled = true;
            callback(value);
        };
        worker.on('message', (message) => {
            if (message?.type === 'progress') onProgress?.(message);
            else if (message?.type === 'done') finish(resolve, message.result ?? message);
            else if (message?.type === 'error') {
                const error = new Error(message.error || 'External asset worker failed');
                if (message.stack) error.stack = message.stack;
                finish(reject, error);
            }
        });
        worker.once('error', (error) => finish(reject, error));
        worker.once('exit', (code) => {
            if (!settled && code !== 0) finish(reject, new Error(`External asset worker exited with code ${code}`));
            else if (!settled) finish(reject, new Error('External asset worker exited without a result'));
        });
    });
    promise.worker = worker;
    return promise;
}

async function stageExternalAssetItem(runtime, job, item, data) {
    if (!data) throw new Error(`Internal asset is missing: ${item.internalKey}`);
    const { binary, contentType } = resolveAssetPayload(item.internalKey, data);
    if (binary.length !== item.size) {
        throw externalMigrationConflict(`Internal asset changed size before staging: ${item.internalKey}`);
    }
    const receipt = await runtime.service.stageDetached({
        providerId: job.providerId,
        data: binary,
        internalKey: item.internalKey,
        assetName: path.basename(item.internalKey),
        mimeType: contentType,
        migrationId: job.id,
    });
    externalAssetMigrationJournal.markItemStaged(job.id, item.ordinal, {
        uri: receipt.uri,
        hash: receipt.hash,
        size: receipt.size,
        trashPath: receipt.trashPath,
        mimeType: receipt.mimeType,
        assetName: receipt.assetName,
        stagedAt: receipt.timestamp,
    });
}

async function runExternalAssetStaging(jobId) {
    const runtime = await getExternalAssetRuntime();
    const initial = externalAssetMigrationJournal.getJob(jobId);
    if (!initial) throw new Error(`Migration job not found: ${jobId}`);
    if (!runtime.config.enabled) throw new Error('External asset storage is disabled');
    if (!runtime.config.providers[initial.providerId]) {
        throw new Error(`External asset provider is not configured: ${initial.providerId}`);
    }

    let current = initial;
    if (current.status === 'queued' || current.status === 'paused' || current.status === 'failed') {
        current = externalAssetMigrationJournal.resumeJob(jobId);
    }
    while (true) {
        current = externalAssetMigrationJournal.getJob(jobId);
        if (!current || current.status === 'paused' || current.status === 'canceled') return current;
        if (current.status !== 'running') throw new Error(`Migration staging stopped in ${current.status}`);

        const batch = externalAssetMigrationJournal.pendingBatch(jobId, { limit: 8, maxBytes: 64 * 1024 * 1024 });
        if (batch.length === 0) {
            current = externalAssetMigrationJournal.getJob(jobId);
            if (current.failedItems > 0) {
                return externalAssetMigrationJournal.updateJobStatus(jobId, 'failed', {
                    error: `${current.failedItems} asset(s) failed; resume retries only those items`,
                });
            }
            return externalAssetMigrationJournal.updateJobStatus(jobId, 'staged');
        }

        // Hold the ordinary storage queue only while copying a bounded batch
        // into memory. Network/disk provider I/O happens after the lock is
        // released, so chat saves continue throughout a multi-hour migration.
        const sources = await queueStorageOperation(() => batch.map((item) => kvGet(item.internalKey)));
        const concurrency = Math.min(4, batch.length);
        let cursor = 0;
        const workers = Array.from({ length: concurrency }, async () => {
            while (cursor < batch.length) {
                const index = cursor++;
                const item = batch[index];
                try {
                    await stageExternalAssetItem(runtime, current, item, sources[index]);
                } catch (error) {
                    logger.warn(`[ExternalAssets] Failed to stage ${item.internalKey}`, error);
                    externalAssetMigrationJournal.markItemFailed(jobId, item.ordinal, error);
                } finally {
                    sources[index] = null;
                }
            }
        });
        await Promise.all(workers);
    }
}

function startExternalAssetStaging(jobId) {
    if (externalAssetStageRunner) {
        if (externalAssetStageJobId === jobId) return externalAssetStageRunner;
        throw externalMigrationConflict(`Migration ${externalAssetStageJobId} is already copying assets`);
    }
    externalAssetStageJobId = jobId;
    externalAssetStageRunner = runExternalAssetStaging(jobId)
        .catch((error) => {
            logger.error(`[ExternalAssets] Background migration ${jobId} failed`, error);
            const current = externalAssetMigrationJournal.getJob(jobId);
            if (current && !['paused', 'canceled', 'published', 'verified', 'cleaned'].includes(current.status)) {
                externalAssetMigrationJournal.updateJobStatus(jobId, 'failed', { error: error?.message || String(error) });
            }
        })
        .finally(() => {
            externalAssetStageRunner = null;
            externalAssetStageJobId = null;
            refreshExternalAssetMigrationBusy();
        });
    refreshExternalAssetMigrationBusy();
    return externalAssetStageRunner;
}

async function runExternalAssetStagedVerification(jobId, context) {
    const runtime = context.runtime;
    const current = externalAssetMigrationJournal.getJob(jobId);
    if (!current) throw new Error(`Migration job not found: ${jobId}`);
    if (current.status !== 'verifying') {
        throw new Error(`Staged verification stopped in ${current.status}`);
    }
    if (!runtime.config.enabled) throw new Error('External asset storage is disabled');
    if (!runtime.config.providers[current.providerId]) {
        throw new Error(`External asset provider is not configured: ${current.providerId}`);
    }
    return verifyStagedMigration({
        journal: externalAssetMigrationJournal,
        service: runtime.service,
        jobId,
        providerFingerprint: context.providerFingerprint,
        assertContext: async (expectedFingerprint) => {
            if (context.configGeneration !== externalAssetConfigGeneration) {
                throw new Error('External asset provider configuration changed during staged verification');
            }
            // Also detect an operator editing config.json directly. The route
            // reservation blocks API changes, while this disk fingerprint
            // makes manual edits and restart/resume equally conservative.
            const diskConfig = await readExternalAssetConfig();
            const diskFingerprint = externalAssetProviderFingerprint(diskConfig, current.providerId);
            if (diskFingerprint !== expectedFingerprint) {
                throw new Error('External asset provider configuration changed during staged verification');
            }
        },
        contextCheckEveryItems: 256,
        // Sequential provider reads plus a byte-bounded query keep memory at
        // one asset, never the whole (potentially 47 GB) migration.
        batchLimit: 4,
        maxBatchBytes: 64 * 1024 * 1024,
    });
}

function startExternalAssetStagedVerification(jobId, context) {
    if (externalAssetVerificationRunner) {
        if (externalAssetVerificationJobId === jobId) return externalAssetVerificationRunner;
        throw externalMigrationConflict(`Migration ${externalAssetVerificationJobId} is already verifying staged copies`);
    }
    if (externalAssetVerificationJobId !== jobId) {
        throw externalMigrationConflict(`Migration ${externalAssetVerificationJobId} reserved staged verification`);
    }
    externalAssetVerificationRunner = runExternalAssetStagedVerification(jobId, context)
        .catch((error) => {
            logger.error(`[ExternalAssets] Pre-publish verification ${jobId} failed`, error);
            const current = externalAssetMigrationJournal.getJob(jobId);
            if (current?.status === 'verifying') {
                externalAssetMigrationJournal.updateJobStatus(jobId, 'verification-failed', {
                    error: error?.message || String(error),
                });
            }
        })
        .finally(() => {
            externalAssetVerificationRunner = null;
            externalAssetVerificationJobId = null;
            refreshExternalAssetMigrationBusy();
        });
    refreshExternalAssetMigrationBusy();
    return externalAssetVerificationRunner;
}

function startExternalAssetPlanning(jobId, { planOnly = false } = {}) {
    if (externalAssetPlanningWorkers.has(jobId)) return;
    const promise = runExternalAssetWorker(
        'external-asset-plan-worker.cjs',
        { dbPath: path.join(savePath, 'risuai.db'), jobId },
        (progress) => externalAssetPlanningProgress.set(jobId, {
            phase: progress.phase,
            current: progress.current,
            total: progress.total,
            databaseBytes: progress.databaseBytes,
            uniqueAssets: progress.uniqueAssets,
            items: progress.items,
            bytes: progress.bytes,
        }),
    );
    externalAssetPlanningWorkers.set(jobId, promise);
    refreshExternalAssetMigrationBusy();
    promise.then(() => {
        if (planOnly) externalAssetMigrationJournal.pauseJob(jobId);
        else startExternalAssetStaging(jobId);
    }).catch((error) => {
        logger.error(`[ExternalAssets] Migration planning ${jobId} failed`, error);
        externalAssetMigrationJournal.updateJobStatus(jobId, 'failed', { error: error?.message || String(error) });
    }).finally(() => {
        externalAssetPlanningWorkers.delete(jobId);
        externalAssetPlanningProgress.delete(jobId);
        refreshExternalAssetMigrationBusy();
    });
}

function createExternalAssetPlanningJob(providerId, options = {}) {
    const job = externalAssetMigrationJournal.createJob({
        providerId,
        initialStatus: 'planning',
        items: [],
    });
    startExternalAssetPlanning(job.id, options);
    return publicExternalMigrationJob(job);
}

app.post('/api/external-assets/migrate/scan', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        if (exclusiveStorageReason) {
            return res.status(409).json({ error: `External asset planning is unavailable while storage is locked for ${exclusiveStorageReason}` });
        }
        if (externalAssetMigrationInProgress || importInProgress) {
            return res.status(409).json({ error: 'External asset planning is locked during another migration/import' });
        }
        const runtime = await getExternalAssetRuntime();
        const providerId = typeof req.body?.providerId === 'string' && req.body.providerId
            ? req.body.providerId
            : runtime.config.activeProvider;
        if (!runtime.config.providers[providerId]) return res.status(400).json({ error: 'External asset provider not configured' });
        if (exclusiveStorageReason) {
            return res.status(409).json({ error: `External asset planning is unavailable while storage is locked for ${exclusiveStorageReason}` });
        }
        res.status(202).json({ job: createExternalAssetPlanningJob(providerId, { planOnly: true }) });
    } catch (error) { next(error); }
});

app.post('/api/external-assets/migrate/execute', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    if (exclusiveStorageReason) return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    if (externalAssetMigrationInProgress) return res.status(409).json({ error: 'External asset migration already in progress' });
    if (importInProgress) return res.status(409).json({ error: 'A backup import or restore is already in progress' });
    try {
        const runtime = await getExternalAssetRuntime();
        if (!runtime.config.enabled) return res.status(400).json({ error: 'External asset storage is disabled' });
        const providerId = typeof req.body?.providerId === 'string' && req.body.providerId
            ? req.body.providerId
            : runtime.config.activeProvider;
        if (!runtime.config.providers[providerId]) return res.status(400).json({ error: 'External asset provider not configured' });
        if (exclusiveStorageReason) {
            return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
        }

        const job = createExternalAssetPlanningJob(providerId);
        res.status(202).json({ ok: true, migrationId: job.id, job });
    } catch (error) {
        logger.error('[ExternalAssets] Migration could not start', error);
        res.status(error?.statusCode || 500).json({ error: error?.message || 'External asset migration failed' });
    }
});

app.get('/api/external-assets/migrate/jobs', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    const limit = Number(req.query.limit) || 20;
    res.json({ jobs: externalAssetMigrationJournal.listJobs(limit).map(publicExternalMigrationJob) });
});

app.get('/api/external-assets/migrate/jobs/:jobId', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    const job = publicExternalMigrationJob(externalAssetMigrationJournal.getJob(req.params.jobId));
    if (!job) return res.status(404).json({ error: 'Migration job not found' });
    res.json({ job });
});

app.post('/api/external-assets/migrate/jobs/:jobId/pause', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try { res.json({ job: externalAssetMigrationJournal.pauseJob(req.params.jobId) }); }
    catch (error) { res.status(409).json({ error: error?.message || 'Migration could not be paused' }); }
});

app.post('/api/external-assets/migrate/jobs/:jobId/resume', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    if (exclusiveStorageReason) return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    try {
        const current = externalAssetMigrationJournal.getJob(req.params.jobId);
        if (!current) return res.status(404).json({ error: 'Migration job not found' });
        if (current.status === 'planning') return res.status(409).json({ error: 'Migration plan is still being built' });
        const job = externalAssetMigrationJournal.resumeJob(req.params.jobId);
        startExternalAssetStaging(job.id);
        res.status(202).json({ job });
    } catch (error) { res.status(409).json({ error: error?.message || 'Migration could not resume' }); }
});

app.post('/api/external-assets/migrate/jobs/:jobId/cancel', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const workerPromise = externalAssetPlanningWorkers.get(req.params.jobId);
        if (workerPromise?.worker) await workerPromise.worker.terminate();
        res.json({ job: externalAssetMigrationJournal.cancelJob(req.params.jobId) });
    } catch (error) { res.status(409).json({ error: error?.message || 'Migration could not be canceled' }); }
});

app.post('/api/external-assets/migrate/jobs/:jobId/verify-staged', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const jobId = req.params.jobId;
    const current = externalAssetMigrationJournal.getJob(jobId);
    if (!current) return res.status(404).json({ error: 'Migration job not found' });
    if (externalAssetVerificationRunner && externalAssetVerificationJobId === jobId) {
        return res.status(202).json({ job: publicExternalMigrationJob(current) });
    }
    if (!['staged', 'verification-failed', 'staged-verified'].includes(current.status)) {
        return res.status(409).json({ error: `Staged copies cannot be verified from ${current.status}` });
    }
    if (externalAssetMigrationInProgress || importInProgress) {
        return res.status(409).json({ error: 'Another migration/import is already running' });
    }
    if (exclusiveStorageReason) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    // Reserve synchronously before the first await. Configuration updates use
    // externalAssetMigrationInProgress as their gate, so they cannot slip into
    // the gap between runtime lookup and verification-runner creation.
    externalAssetVerificationJobId = jobId;
    refreshExternalAssetMigrationBusy();
    let started = false;
    try {
        const runtime = await getExternalAssetRuntime();
        if (!runtime.config.enabled) return res.status(400).json({ error: 'External asset storage is disabled' });
        if (!runtime.config.providers[current.providerId]) {
            return res.status(400).json({ error: `External asset provider is not configured: ${current.providerId}` });
        }
        const providerFingerprint = externalAssetProviderFingerprint(runtime.config, current.providerId);
        const job = externalAssetMigrationJournal.beginStagedVerification(jobId, {
            // An explicit recheck after a completed pass starts from item zero;
            // failed/interrupted passes retain successful receipts and resume.
            restart: current.status === 'staged-verified',
            providerFingerprint,
        });
        startExternalAssetStagedVerification(jobId, {
            runtime,
            providerFingerprint,
            configGeneration: externalAssetConfigGeneration,
        });
        started = true;
        res.status(202).json({ job: publicExternalMigrationJob(job) });
    } catch (error) {
        res.status(error?.statusCode || 409).json({ error: error?.message || 'Staged verification could not start' });
    } finally {
        if (!started && externalAssetVerificationJobId === jobId && !externalAssetVerificationRunner) {
            externalAssetVerificationJobId = null;
            refreshExternalAssetMigrationBusy();
        }
    }
});

app.post('/api/external-assets/migrate/jobs/:jobId/finalize', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const jobId = req.params.jobId;
    const current = externalAssetMigrationJournal.getJob(jobId);
    if (!current) return res.status(404).json({ error: 'Migration job not found' });
    if (current.status !== 'staged-verified') {
        return res.status(409).json({ error: `Migration cannot finalize from ${current.status}; verify staged copies first` });
    }
    if (externalAssetMigrationInProgress || importInProgress) {
        return res.status(409).json({ error: 'Another migration/import is already running' });
    }
    const storageReason = `external asset finalization ${jobId}`;
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    try {
        const finalizeConfig = await readExternalAssetConfig();
        const providerFingerprint = externalAssetProviderFingerprint(finalizeConfig, current.providerId);
        externalAssetMigrationJournal.assertReadyForPublish(jobId, { providerFingerprint });
        externalAssetMigrationJournal.updateJobStatus(jobId, 'finalizing');
        externalAssetFinalizeWorker = runExternalAssetWorker(
            'external-asset-finalize-worker.cjs',
            {
                dbPath: path.join(savePath, 'risuai.db'),
                jobId,
                providerFingerprint,
                trashDir: path.resolve(finalizeConfig.trashRoot),
            },
            (progress) => externalAssetPlanningProgress.set(jobId, { phase: progress.phase, ...progress }),
        );
        refreshExternalAssetMigrationBusy();
        const result = await externalAssetFinalizeWorker;
        invalidateDbCache();
        const raw = kvGet('database/database.bin');
        if (raw) dbEtag = computeBufferEtag(raw);
        res.json({ ok: true, ...result, job: publicExternalMigrationJob(externalAssetMigrationJournal.getJob(jobId)) });
    } catch (error) {
        logger.error(`[ExternalAssets] Finalization ${jobId} failed`, error);
        externalAssetMigrationJournal.recoverFinalizeFailure(jobId, error);
        res.status(500).json({ error: error?.message || 'External asset finalization failed' });
    } finally {
        externalAssetFinalizeWorker = null;
        externalAssetPlanningProgress.delete(jobId);
        refreshExternalAssetMigrationBusy();
        endExclusiveStorage(storageReason);
    }
});

app.post('/api/external-assets/verify', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (externalAssetMigrationInProgress || importInProgress) return res.status(409).json({ error: 'Verification is locked during migration/import' });
    const storageReason = 'external asset verification';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    try {
        const runtime = await getExternalAssetRuntime();
        const entries = await runtime.manifestStore.list();
        const migrationId = typeof req.body?.migrationId === 'string' ? req.body.migrationId : null;
        const selectedForMigration = migrationId
            ? entries.filter((entry) => (entry.migrationIds || []).includes(migrationId))
            : entries;
        const onlyUnverified = req.body?.onlyUnverified !== false;
        const selected = onlyUnverified
            ? selectedForMigration.filter((entry) => entry.status !== 'verified' || !entry.lastVerifiedAt)
            : selectedForMigration;
        const verified = await runtime.service.verifyMany(selected.map((entry) => entry.uri));
        const results = verified.map((result) => result.ok
            ? { uri: result.uri, ok: true, size: result.size }
            : { uri: result.uri, ok: false, error: result.error?.message || String(result.error) });
        if (migrationId && results.length > 0 && results.every((result) => result.ok)) {
            const job = externalAssetMigrationJournal.getJob(migrationId);
            if (job?.status === 'published') externalAssetMigrationJournal.updateJobStatus(migrationId, 'verified');
        }
        const failures = results.filter((result) => !result.ok);
        res.json({
            ok: failures.length === 0,
            checked: results.length,
            verified: results.length - failures.length,
            failed: failures.length,
            failures: failures.slice(0, 100),
            failuresTruncated: failures.length > 100,
        });
    } catch (error) { next(error); }
    finally { endExclusiveStorage(storageReason); }
});

app.post('/api/external-assets/trash/purge', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    if (externalAssetMigrationInProgress || importInProgress) return res.status(409).json({ error: 'Trash purge is locked during migration/import' });
    if (req.body?.userVerified !== true) {
        return res.status(400).json({ error: 'Explicit user verification is required before permanent trash deletion' });
    }
    const storageReason = 'external asset trash purge';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    try {
        const runtime = await getExternalAssetRuntime();
        const entries = await runtime.manifestStore.list();
        const migrationId = typeof req.body?.migrationId === 'string' ? req.body.migrationId : null;
        const selected = migrationId
            ? entries.filter((entry) => (entry.migrationIds || []).includes(migrationId))
            : entries;
        // The service preflights every selected entry before unlinking any
        // file, then commits manifest cleanup in one batch.
        const result = await runtime.service.purgeTrashMany(
            selected.map((entry) => entry.uri),
            { userVerified: true },
        );
        if (migrationId) {
            const job = externalAssetMigrationJournal.getJob(migrationId);
            if (job?.status === 'verified') {
                const ordinals = externalAssetMigrationJournal.stagedItems(migrationId)
                    .filter((item) => item.status === 'published')
                    .map((item) => item.ordinal);
                externalAssetMigrationJournal.markCleaned(migrationId, ordinals);
            }
        }
        res.json({ ok: true, removed: result.files, bytes: result.bytes });
    } catch (error) {
        res.status(409).json({ error: error?.message || 'External asset trash purge rejected' });
    } finally {
        endExclusiveStorage(storageReason);
    }
});

app.post('/api/crypto', async (req, res) => {
    try {
        const hash = nodeCrypto.createHash('sha256')
        hash.update(Buffer.from(req.body.data, 'utf-8'))
        res.send(hash.digest('hex'))
    } catch (error) {
        res.status(500).send({ error: 'Crypto operation failed' });
    }
})

// Vertex / google-service-account access tokens. The browser cannot sign the
// RS256 JWT itself: crypto.subtle needs a Secure Context that HTTP remote
// access lacks, and node:crypto isn't in the client bundle. So the client
// forwards the SA JSON here and the server signs + exchanges it. Google's token
// response is forwarded verbatim so the client maps statuses unchanged.
// Never log the SA JSON / private key / assertion / OAuth body.
const GOOGLE_OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token'
app.post('/api/model-preset/google-service-account/token', async (req, res) => {
    if (!await checkAuth(req, res)) return
    try {
        const serviceAccountJson = req.body && req.body.serviceAccountJson
        const scope = (req.body && typeof req.body.scope === 'string' && req.body.scope.length > 0)
            ? req.body.scope
            : 'https://www.googleapis.com/auth/cloud-platform'
        if (typeof serviceAccountJson !== 'string' || serviceAccountJson.length === 0) {
            res.status(400).send({ error: 'serviceAccountJson required' })
            return
        }
        let sa
        try {
            sa = JSON.parse(serviceAccountJson)
        } catch {
            res.status(400).send({ error: 'invalid service account JSON' })
            return
        }
        const clientEmail = sa && sa.client_email
        const privateKey = sa && sa.private_key
        const kid = sa && sa.private_key_id
        const tokenUri = (sa && typeof sa.token_uri === 'string' && sa.token_uri.length > 0)
            ? sa.token_uri
            : GOOGLE_OAUTH_TOKEN_URI
        if (typeof clientEmail !== 'string' || typeof privateKey !== 'string') {
            res.status(400).send({ error: 'service account missing client_email / private_key' })
            return
        }
        // SSRF / signed-JWT exfiltration guard: only Google's documented endpoint.
        if (tokenUri !== GOOGLE_OAUTH_TOKEN_URI) {
            res.status(400).send({ error: 'unsupported token_uri' })
            return
        }
        const nowSec = Math.floor(Date.now() / 1000)
        const header = { alg: 'RS256', typ: 'JWT' }
        if (typeof kid === 'string' && kid.length > 0) header.kid = kid
        const payload = { iss: clientEmail, scope, aud: tokenUri, iat: nowSec, exp: nowSec + 3600 }
        const signingInput =
            `${Buffer.from(JSON.stringify(header)).toString('base64url')}.` +
            `${Buffer.from(JSON.stringify(payload)).toString('base64url')}`
        let signature
        try {
            const signer = nodeCrypto.createSign('RSA-SHA256')
            signer.update(signingInput)
            signer.end()
            signature = signer.sign(privateKey).toString('base64url')
        } catch {
            res.status(400).send({ error: 'failed to sign with the provided private key' })
            return
        }
        const assertion = `${signingInput}.${signature}`

        let googleRes
        try {
            googleRes = await fetch(tokenUri, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    Accept: 'application/json',
                },
                body: new URLSearchParams({
                    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                    assertion,
                }).toString(),
            })
        } catch {
            res.status(502).send({ error: 'OAuth token endpoint unreachable' })
            return
        }

        // Forward Google's status + body verbatim (client maps errors).
        const text = await googleRes.text().catch(() => '')
        const contentType = googleRes.headers.get('content-type')
        if (contentType) res.set('content-type', contentType)
        res.status(googleRes.status).send(text)
    } catch {
        res.status(500).send({ error: 'service account token exchange failed' })
    }
})


app.post('/api/set_password', async (req, res, next) => {
    try {
        if (password !== '') {
            res.status(400).send("already set")
            return;
        }
        if (typeof req.body?.password !== 'string' || req.body.password.trim().length === 0) {
            res.status(400).send({ error: 'Invalid password' })
            return;
        }
        password = req.body.password
        writeFileSync(passwordPath, password, 'utf-8')
        res.send({status: 'success'})
    } catch (error) {
        next(error);
    }
})

app.get('/api/read', async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }
    const filePath = normalizeFilePathHeader(req.headers['file-path']);
    if (!filePath) {
        console.log('no path')
        res.status(400).send({ error:'File path required' });
        return;
    }
    if(!isHex(filePath)){
        res.status(400).send({ error:'Invaild Path' });
        return;
    }
    try {
        const key = Buffer.from(filePath, 'hex').toString('utf-8');
        // The client view (chat stubs, asset manifest descriptors), streamed
        // from the boot planner; see sendDatabaseRead.
        if (key === 'database/database.bin') {
            await sendDatabaseRead(req, res);
            return;
        }
        let value = null;
        if (key.startsWith('inlay/')) {
            value = await readInlayAssetPayload(key.slice('inlay/'.length));
        } else if (key.startsWith('inlay_info/')) {
            value = await readInlayInfoPayload(key.slice('inlay_info/'.length));
        }
        if (value === null) {
            value = kvGet(key);
        }
        if (value === null) {
            res.send();
        } else {
            res.setHeader('Content-Type', 'application/octet-stream');
            res.send(value);
        }
    } catch (error) {
        if (error?.code === 'STORAGE_LOCKED') {
            return res.status(409).json({ error: error.message, code: error.code });
        }
        logger.error('[Read] Failed to read stored data', error);
        // A database stream that fails half-way: the client sees a cut
        // response and retries.
        if (res.headersSent) return res.destroy(error);
        next(error);
    }
});

// ── database.bin reads (/api/read) ──────────────────────────────────────────
// Whether there is a database to serve; loads the root when it is cold.
// A warm root is served as it is, without the storage queue: it holds every
// accepted write, persisted or not, and an armed save timer still persists
// it, so the read has nothing to flush (the flush it used to run cost a
// whole persist whenever a save was pending, 5-8 s on the real data). The
// blob check keeps the "no database yet" answer where it was: a root with
// neither a blob nor a pending save goes the cold way.
// The cold path is one storage-queue operation: the flush of pending saves,
// the "no database yet" answer and the cold load. The flush used to run
// outside the queue: a queued /api/write that landed while its no-root
// branch awaited the decode was then overwritten by the older root it
// wrote, and a stream of patches kept its persist re-reading the root.
// While an exclusive operation (import, backup) holds storage, its barrier
// has already flushed every accepted write and it may be replacing the
// blob, so the read neither flushes, cold-loads nor answers "no database":
// it serves the warm root or reports the lock.
// Returns the root to serve together with the change-feed cursor, taken in
// the same tick (patches install a root and publish it in one tick, so the
// feed from that cursor holds exactly what the root lacks), or null for "no
// database yet" (an empty /api/read answer).
async function ensureDatabaseForRead(timings, lap) {
    const current = () => ({ root: dbCache[DB_HEX_KEY], syncInstance: syncHub.instanceId, syncSeq: syncHub.seq });
    if (dbCache[DB_HEX_KEY] && (saveTimers[DB_HEX_KEY] || kvExists('database/database.bin'))) return current();
    return queueStorageOperation(async () => {
        timings.queueMs = lap();
        if (exclusiveStorageReason) {
            if (dbCache[DB_HEX_KEY]) return current();
            throw storageLockedError();
        }
        await flushPendingDb();
        timings.flushMs = lap();
        if (!kvExists('database/database.bin')) return null;
        await loadDbCacheIfMissing({ createBackup: true });
        timings.loadMs = lap();
        return dbCache[DB_HEX_KEY] ? current() : null;
    });
}

// prewarmDb (runtime flag): shortly after the server starts listening, do in
// the background what the first read of database.bin would do (the cold load
// of ensureDatabaseForRead, the payload plan with its self-test, the patch
// hash), so the first client read after a restart is a warm one. On the live
// machine the cold load alone took about 9 s. Queued like that cold load.
const PREWARM_DELAY_MS = 3000;
function schedulePrewarmDatabase() {
    if (runtimeFlags.get('prewarmDb') !== true) return;
    const timer = setTimeout(() => {
        const startedAt = performance.now();
        queueStorageOperation(async () => {
            if (dbCache[DB_HEX_KEY] || exclusiveStorageReason) return;
            await flushPendingDb();
            if (!kvExists('database/database.bin')) return;
            await loadDbCacheIfMissing({ createBackup: true });
        }).then(() => {
            const root = dbCache[DB_HEX_KEY];
            if (!root) return;
            bootPayload.tryPlan(root);
            databasePatchHashCache.hash(root);
            logger.debug(`[Prewarm] database/database.bin ready in ${Math.round(performance.now() - startedAt)} ms ${formatProcessMemory()}`);
        }).catch((error) => {
            logger.warn(`[Prewarm] database/database.bin was not preloaded: ${error?.message || error}`);
        });
    }, PREWARM_DELAY_MS);
    timer.unref?.();
}

// Everything a response states about the root ensureDatabaseForRead took:
// its plan (or, while the planner is disabled and `wholeEncode` allows it,
// its whole encode), its etag and its patch hash. Null when there is no
// plan and no whole encode was asked for.
function captureDatabasePayload({ root, syncInstance, syncSeq }, { wholeEncode = true } = {}) {
    const plan = bootPayload.tryPlan(root);
    if (!plan && !wholeEncode) return null;
    const bytes = plan ? null : encodeRisuSaveLegacyBuffer(root);
    const etag = plan ? plan.etag : computeBufferEtag(bytes);
    // A full write's precondition is checked against the current root's
    // etag only (a newer root may have been installed since it was taken).
    if (dbCache[DB_HEX_KEY] === root) dbEtag = etag;
    return {
        plan,
        bytes,
        etag,
        total: plan ? plan.total : bytes.length,
        dbHash: databasePatchHashCache.hash(root).toString(16),
        syncInstance,
        syncSeq,
    };
}

function setDatabasePayloadHeaders(res, payload) {
    res.setHeader('x-db-etag', payload.etag);
    // calculateHash of the view, the value patches are checked against, so a
    // client can compare the baseline it decodes with the server's.
    res.setHeader('x-db-hash', payload.dbHash);
    // Where the change feed stood when this copy was taken, so the reader's
    // first stream connection replays whatever lands while it is still
    // decoding a large database.
    res.setHeader('x-sync-instance', payload.syncInstance);
    res.setHeader('x-sync-seq', String(payload.syncSeq));
}

// GET /api/read of database.bin: exactly the bytes a whole encode of the
// view gives, streamed segment by segment from the plan (no view-sized
// buffer, no read of the blob). A browser on this machine gets them without
// compression, which took longer than sending them; every other request,
// Tailscale Serve included, is compressed as before.
async function sendDatabaseRead(req, res) {
    const startedAt = performance.now();
    const lap = createStageLap(startedAt);
    const timings = {};
    const taken = await ensureDatabaseForRead(timings, lap);
    if (!taken) {
        res.send();
        return;
    }
    const payload = captureDatabasePayload(taken);
    timings[payload.plan ? 'planMs' : 'encodeMs'] = lap();
    const logRead = (outcome = '') => logger.debug(`[Read] database/database.bin ${formatMegabytes(payload.total)}: `
        + `${formatStageTimings(timings)} total ${Math.round(performance.now() - startedAt)} ms${outcome} ${formatProcessMemory()}`);
    setDatabasePayloadHeaders(res, payload);
    // A strong validator: express then leaves the body alone (it would hash
    // it for a weak one), and a browser revalidating its cached copy gets a
    // 304 that still carries the headers above.
    res.setHeader('ETag', `"${payload.etag}"`);
    if (ifNoneMatchIncludes(req.headers['if-none-match'], payload.etag)) {
        res.status(304).end();
        logRead(' (304)');
        return;
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    if (isTrueLoopbackRequest(req)) {
        res.locals.skipCompression = true;
        res.setHeader('Content-Length', String(payload.total));
    }
    if (payload.bytes) {
        res.end(payload.bytes);
        logRead();
        return;
    }
    const streamed = await bootPayload.streamSegments(res, payload.plan, { head: payload.plan.prefix });
    timings.encodeMs = streamed.encodeMs;
    timings.streamMs = lap();
    logRead(streamed.completed ? '' : ' (closed early)');
}

// POST /api/db/boot, protocol 1: the database for a client that keeps the
// segments it has seen in its own (encrypted) cache. The body lists the
// 16-byte digests it holds; the answer is the manifest of the payload
// /api/read would send, the cache key (in the body, so no header log can
// capture it) and the bytes of every segment the client does not hold (see
// encodeBootHeader in boot-payload.cjs). The client assembles the /api/read
// bytes and checks every digest and the etag before decoding them. The
// held digests count only when the client's key id is the current one.
// 204: no database yet (an empty /api/read); 503 BOOT_DISABLED: the planner
// is disabled, read /api/read instead.
app.post('/api/db/boot', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (req.headers['x-boot-protocol'] !== BOOT_PROTOCOL) {
        return res.status(400).json({ error: 'Unsupported boot protocol', code: 'BOOT_PROTOCOL_UNSUPPORTED' });
    }
    let held;
    try {
        held = parseHaveList(req.body);
    } catch (error) {
        return res.status(error.status ?? 400).json({ error: error.message, code: error.code });
    }
    const answerDisabled = () => res.status(503).set('Cache-Control', 'no-store')
        .json({ error: 'The boot payload is disabled; read /api/read', code: 'BOOT_DISABLED' });
    if (bootPayload.disabled()) return answerDisabled();
    const startedAt = performance.now();
    const lap = createStageLap(startedAt);
    const timings = {};
    try {
        const taken = await ensureDatabaseForRead(timings, lap);
        if (!taken) {
            res.set('Cache-Control', 'no-store').status(204).end();
            return;
        }
        const payload = captureDatabasePayload(taken, { wholeEncode: false });
        timings.planMs = lap();
        if (!payload) return answerDisabled();
        const cacheKey = deriveBootCacheKey(jwtSecret);
        const reuse = req.headers['x-boot-cache-key-id'] === cacheKey.keyId ? held : null;
        const framed = encodeBootHeader(payload.plan, {
            omit: reuse,
            key: req.headers['x-boot-cache'] === '1' ? cacheKey : null,
        });
        res.setHeader('Content-Type', BOOT_CONTENT_TYPE);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('x-boot-protocol', BOOT_PROTOCOL);
        setDatabasePayloadHeaders(res, payload);
        // Bytes: the assembled payload, and the segment bytes in this body.
        res.setHeader('x-boot-total', String(payload.plan.total));
        res.setHeader('x-boot-included', String(framed.includedBytes));
        if (isTrueLoopbackRequest(req)) {
            res.locals.skipCompression = true;
            res.setHeader('Content-Length', String(framed.header.length + framed.includedBytes));
        }
        const streamed = await bootPayload.streamSegments(res, payload.plan, { head: framed.header, omit: reuse });
        timings.encodeMs = streamed.encodeMs;
        timings.streamMs = lap();
        logger.debug(`[Boot] database/database.bin ${formatMegabytes(payload.total)}, sent ${framed.includedSegments}`
            + `/${payload.plan.segments.length} segments ${formatMegabytes(framed.includedBytes)}: `
            + `${formatStageTimings(timings)} total ${Math.round(performance.now() - startedAt)} ms${streamed.completed ? '' : ' (closed early)'} ${formatProcessMemory()}`);
    } catch (error) {
        if (error?.code === 'STORAGE_LOCKED') {
            return res.status(409).json({ error: error.message, code: error.code });
        }
        logger.error('[Boot] Failed to send the database', error);
        // Cut the response: the client's digest checks fail and it falls back.
        if (res.headersSent) return res.destroy(error);
        if (['BOOT_DISABLED', 'BOOT_SEGMENT_MUTATED', 'BOOT_UNFRAMEABLE'].includes(error?.code)) return answerDisabled();
        next(error);
    }
});

// Names + sizes of every plugin-storage key, no values. Backs the client's
// synchronous keys()/length and the storage viewer. `migrated` is whether the
// DB→kv split has ever run on this instance (marker present).
app.get('/api/plugin-storage/index', async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }
    try {
        res.json({ entries: pluginStorage.list(), migrated: pluginStorage.isMigrated() });
    } catch (error) {
        next(error);
    }
});

// Every plugin-storage value, streamed as NDJSON lines `[key, json]` straight
// from kv so the set is never materialized as one object. Backs the V2
// preload: the V2 API is synchronous, so every key has to be in the client
// cache before a V2 plugin runs, and fetching N keys one GET at a time made
// plugin loading take minutes over a remote link (v1.11.0 report).
app.get('/api/plugin-storage/all', async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }
    try {
        res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
        let closed = false;
        res.once('close', () => { closed = true; });
        for (const entry of pluginStorage.entriesRaw()) {
            if (closed) return;
            const ok = res.write(JSON.stringify([entry.key, entry.text]) + '\n');
            // Wait for backpressure to clear, but stop if the client went away.
            // When compressed, the compression middleware forwards 'drain'
            // listeners to its zlib stream, so remove the listener from the
            // emitter res.on returned — res.off would leave one behind per
            // backpressure cycle.
            if (!ok) await new Promise((resolve) => {
                let drainEmitter;
                const done = () => { drainEmitter.off('drain', done); res.off('close', done); resolve(); };
                drainEmitter = res.on('drain', done);
                res.once('close', done);
            });
        }
        res.end();
    } catch (error) {
        if (res.headersSent) { res.destroy(error); return; }
        next(error);
    }
});

app.get('/api/remove', rejectDuringExclusiveStorage, async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }
    if (!checkActiveSession(req, res)) return;
    const filePath = normalizeFilePathHeader(req.headers['file-path']);
    if (!filePath) {
        res.status(400).send({ error:'File path required' });
        return;
    }
    if(!isHex(filePath)){
        res.status(400).send({ error:'Invaild Path' });
        return;
    }
    try {
        await queueMutableStorageOperation(async () => {
            const key = Buffer.from(filePath, 'hex').toString('utf-8');
            if (key.startsWith('assets/') || key.startsWith('remotes/')) {
                return res.status(409).send({ error: 'asset removal must go through server-side cleanup' });
            }
            if (key.startsWith('inlay/')) {
                const id = key.slice('inlay/'.length)
                await deleteInlayFile(id)
                kvDel(key);
                kvDel(`inlay_thumb/${id}`);
                kvDel(`inlay_info/${id}`);
                return res.send({ success: true });
            }
            if (key.startsWith('inlay_info/')) {
                await fs.unlink(getInlaySidecarPath(key.slice('inlay_info/'.length))).catch(() => {});
            }
            if (isSnapshotKey(key)) {
                deleteSnapshot(key);
                return res.send({ success: true });
            }
            kvDel(key);
            res.send({ success: true });
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/list', async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }
    try {
        const keyPrefix = req.headers['key-prefix'] || '';
        let data;
        if (keyPrefix === 'inlay/') {
            const fileKeys = (await listInlayFiles()).map((entry) => `inlay/${entry.id}`);
            data = [...new Set([
                ...fileKeys,
                ...kvList('inlay/'),
            ])];
        } else {
            data = kvList(keyPrefix || undefined);
        }
        res.send({ success: true, content: data });
    } catch (error) {
        next(error);
    }
});

// ─── /api/logs — client-side error/warning/info log persistence ───────────────
const LOGS_POST_MAX_ENTRIES = 1000;
app.post('/api/logs', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const body = req.body;
        const entries = Array.isArray(body) ? body : [body];
        if (entries.length === 0) {
            return res.send({ success: true, written: 0 });
        }
        if (entries.length > LOGS_POST_MAX_ENTRIES) {
            return res.status(413).send({ error: `too many entries (max ${LOGS_POST_MAX_ENTRIES})` });
        }
        const prepared = entries
            .filter(e => e && typeof e === 'object' && typeof e.message === 'string')
            .map(e => ({
                timestamp: typeof e.timestamp === 'number' ? e.timestamp : Date.now(),
                level: e.level,
                origin: 'client',
                message: e.message,
                description: e.description,
                source: e.source,
                count: e.count,
                platform: e.platform,
                clientId: e.clientId,
                userAgent: e.userAgent,
            }));
        const written = addLogBatch(prepared);
        res.send({ success: true, written });
    } catch (error) {
        next(error);
    }
});

app.get('/api/logs', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const parseCsv = (v) => typeof v === 'string' && v.length ? v.split(',').filter(Boolean) : undefined;
        const filterArgs = {
            level: typeof req.query.level === 'string' ? req.query.level : undefined,
            origin: typeof req.query.origin === 'string' ? req.query.origin : undefined,
            since: req.query.since ? Number(req.query.since) : undefined,
            excludeLevels: parseCsv(req.query.exclude_levels),
            excludeOrigins: parseCsv(req.query.exclude_origins),
            excludeBackground: req.query.exclude_background === '1',
        };
        const rows = queryLogs({
            ...filterArgs,
            beforeId: req.query.before_id ? Number(req.query.before_id) : undefined,
            limit: req.query.limit ? Number(req.query.limit) : undefined,
        });
        // total reflects rows matching the same filter — pagination math depends on it.
        res.send({ success: true, content: rows, total: countLogs(filterArgs) });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/logs', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        clearLogs();
        res.send({ success: true });
    } catch (error) {
        next(error);
    }
});

// ─── /api/request-logs — provider request log + token usage statistics ───────
// Own SQLite file (save/request-logs.db) with its own rotation policy; see
// server/node/request-logs.cjs. Registered with the same auth the /api/logs
// endpoints use.
const requestLogs = createRequestLogs({ saveDir: savePath });
requestLogs.registerRoutes(app, { auth: checkAuth, activeSession: checkActiveSession });
createGeminiRelayDefaults({ logger }).registerRoutes(app, { auth: checkAuth });

app.post('/api/write', rejectDuringExclusiveStorage, async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }
    const filePath = normalizeFilePathHeader(req.headers['file-path']);
    const fileContent = req.body;
    if (!filePath || !fileContent) {
        res.status(400).send({ error:'File path required' });
        return;
    }
    if(!isHex(filePath)){
        res.status(400).send({ error:'Invaild Path' });
        return;
    }
    const decodedWriteKey = Buffer.from(filePath, 'hex').toString('utf-8');
    const importId = decodedWriteKey.startsWith('assets/') ? readImportIdHeader(req, res) : null;
    if (importId === false) return;
    // database.bin carries an ETag precondition. Let stale browser sessions
    // reach that optimistic-concurrency check instead of rejecting them with
    // 423 first; a mismatched copy receives 409 and the client rebases its
    // tracked edits. An unversioned database.bin would overwrite the whole
    // database, so it keeps the strict lock; other keys are saved from any
    // session (session-lock.cjs).
    const conditionalDatabaseWrite = decodedWriteKey === 'database/database.bin'
        && typeof req.headers['x-if-match'] === 'string'
        && req.headers['x-if-match'].length > 0;
    if (!conditionalDatabaseWrite && !checkActiveSession(req, res, {
        strict: decodedWriteKey === 'database/database.bin',
    })) return;
    try {
        await queueMutableStorageOperation(async () => {
            const key = decodedWriteKey;

            // ETag conflict detection for database.bin
            if (key === 'database/database.bin') {
                const ifMatch = req.headers['x-if-match'];
                // dbEtag is null after a restart or cache invalidation until
                // a /api/read recomputes it; a stale client's full write must
                // not slip through that window, so derive it from the current
                // client view when the writer sent a precondition.
                if (ifMatch && !dbEtag && (await loadDbCacheIfMissing())) {
                    dbEtag = dbEtagFor(dbCache[DB_HEX_KEY]);
                }
                if (ifMatch && dbEtag && ifMatch !== dbEtag) {
                    res.status(409).send({
                        error: 'ETag mismatch - concurrent modification detected',
                        currentEtag: dbEtag
                    });
                    return;
                }
            }

            if (key.startsWith('inlay/')) {
                const id = key.slice('inlay/'.length)
                const parsed = JSON.parse(Buffer.from(fileContent).toString('utf-8'));
                const type = typeof parsed?.type === 'string' ? parsed.type : 'image';
                const ext = normalizeInlayExt(parsed?.ext);
                const buffer = type === 'signature'
                    ? Buffer.from(typeof parsed?.data === 'string' ? parsed.data : '', 'utf-8')
                    : decodeDataUri(parsed?.data).buffer;
                await writeInlayFile(id, ext, buffer, {
                    ext,
                    name: typeof parsed?.name === 'string' ? parsed.name : id,
                    type,
                    height: typeof parsed?.height === 'number' ? parsed.height : undefined,
                    width: typeof parsed?.width === 'number' ? parsed.width : undefined,
                });
                kvDel(key);
                kvDel(`inlay_thumb/${id}`);
                kvDel(`inlay_info/${id}`);
            } else if (key.startsWith('inlay_info/')) {
                const id = key.slice('inlay_info/'.length)
                const parsed = JSON.parse(Buffer.from(fileContent).toString('utf-8'));
                await writeInlaySidecar(id, parsed);
                kvDel(key);
            } else if (key === 'database/database.bin') {
                // Client sends stubs-only DB — merge full chats from server before persisting.
                // Order: every await happens before hydrate. From hydrate to
                // kvSet nothing awaits, so the chat store and cached root the
                // blob is built from cannot change underneath it. After kvSet
                // the blob is committed; see the catch below.
                let committed = false;
                try {
                    // eslint-disable-next-line no-var
                    var persistedEtag;
                    // eslint-disable-next-line no-var
                    var persistedHashes;
                    // eslint-disable-next-line no-var
                    var persistedView;
                    const incomingDb = await decodeRisuSave(fileContent);
                    // The guards below compare against the current client view;
                    // load it when the cache is cold (restart, or a writer that
                    // never called /api/read) so only a first-ever write is
                    // unguarded.
                    await loadDbCacheIfMissing({ createBackup: true });
                    const archiveConflict = findArchiveConflicts(dbCache[DB_HEX_KEY], incomingDb, null);
                    if (archiveConflict) {
                        logger.warn(`[Write] Rejected: ${archiveConflict}`);
                        res.status(409).send({
                            error: `Write rejected: ${archiveConflict}`,
                            code: 'ARCHIVE_GUARD_REJECTED',
                            currentEtag: dbEtag ?? undefined,
                        });
                        return;
                    }
                    await ensureChatStore();
                    // Same archive-row restore as persistDbCacheWithChats: a
                    // full write must not land a reactivated character's
                    // bodiless stubs on disk while its rows hold the bodies.
                    // The rows are decoded (async) here; they are filled in
                    // after hydrate.
                    let archivedBodies = null;
                    const chatsView = reassembleChatShapes(incomingDb);
                    if (findUnmergedArchivedChats(chatsView).length > 0) {
                        try {
                            archivedBodies = await loadArchivedChatBodies(chatsView);
                        } catch (error) {
                            const err = new Error(`write aborted: a deactivated character's archive row is unreadable — ${error?.message || error}`);
                            recordPersistFailure(err, '/api/write:archive-unreadable');
                            logger.error(`[Write] ${err.message}`);
                            res.status(500).json({ error: 'Write aborted: archive row unreadable' });
                            return;
                        }
                    }

                    // ── No await from here to kvSet. ──
                    const chatStoreToken = chatBodyStore.snapshotToken();
                    let fullDb = hydrateDatabaseForDisk(incomingDb);
                    if (archivedBodies) fullDb = applyArchivedChatsForDisk(fullDb, archivedBodies, '/api/write');

                    // Mirror the patch-persist guard (persistDbCacheWithChats):
                    // a malformed full-write payload could carry chats with
                    // neither `_stub` nor `message` (the v1.4.x metadata-only
                    // pattern). reassembleFullDb passes them through unchanged
                    // because there's no fullChat lookup to merge in, so they
                    // would land on disk and silently strip user messages.
                    // Normal clients are safe (RisuSaveEncoder runs chatToStub
                    // on every chat first), but external tools / future
                    // regressions could bypass that — keep the guard at the
                    // disk boundary for defense in depth.
                    const losses = findStubFlagLossChats(fullDb);
                    if (losses.length > 0) {
                        const sample = losses.slice(0, 3).map(l => `${l.chaId}/${l.chatId ?? l.chatIndex}`).join(', ');
                        const err = new Error(
                            `write aborted: ${losses.length} chat(s) lost _stub flag without upgrade — `
                            + `would silently strip messages on disk. sample=[${sample}]`
                        );
                        recordPersistFailure(err, '/api/write:stub-flag-loss');
                        logger.error(`[Write] ${err.message}`);
                        res.status(500).json({ error: 'Write aborted: chat data integrity check failed' });
                        return;
                    }

                    // Same boundary for lazy asset manifests (see
                    // findAssetManifestLossOwners). Compared against the
                    // stripped client view, loaded above when it was cold.
                    const manifestLosses = dbCache[DB_HEX_KEY]
                        ? findAssetManifestLossOwners(dbCache[DB_HEX_KEY], incomingDb)
                        : [];
                    if (manifestLosses.length > 0) {
                        const sample = manifestLosses.slice(0, 3).map(l => `${l.kind}:${l.ownerId}`).join(', ');
                        const err = new Error(
                            `write aborted: ${manifestLosses.length} owner(s) would lose their asset manifest `
                            + `without an inline asset list. sample=[${sample}]`
                        );
                        recordPersistFailure(err, '/api/write:asset-manifest-loss');
                        logger.error(`[Write] ${err.message}`);
                        res.status(500).json({ error: 'Write aborted: asset manifest integrity check failed' });
                        return;
                    }

                    // A client that still ships a populated pluginCustomStorage
                    // (older build, or one that never reloaded after the
                    // split) is the only writer of that data — split it into
                    // kv now, DB-wins, so the blob on disk never carries
                    // plugin data. Without this the next cold decode would
                    // re-migrate it over kv values written by newer clients.
                    // A throw here rolls the kv rows back and aborts the
                    // write below, leaving disk untouched.
                    const pluginMigration = pluginStorage.migrateFromDb(fullDb, {
                        createSnapshot: () => createBackupAndRotate({ force: true }),
                    });
                    if (pluginMigration.migrated) {
                        // fullDb is a fresh decode, not the dbCache root — no
                        // hash-cache aliasing concern; dbCache is dropped below.
                        fullDb.pluginCustomStorage = {};
                        logger.info(`[PluginStorage] Split ${pluginMigration.keys} key(s) from a full database.bin write into kv`);
                    }

                    const mergedContent = encodeRisuSaveLegacyBuffer(fullDb);
                    kvSet(key, mergedContent);
                    committed = true;
                    // Do not update the live store until persistence succeeds.
                    // fullDb is this request's own decode (merged chats are
                    // fresh objects too), so the hybrid and missing-id fixes
                    // are made on it and reach persistedView below.
                    chatBodyStore.acceptPersistedDatabase(fullDb, chatStoreToken, { fixInPlace: true });
                    // ETag of what the next /api/read will serve: the
                    // PERSISTED DB, stripped. Not the request bytes — the
                    // split above may have emptied pluginCustomStorage, so
                    // the client's copy and the served copy differ.
                    persistedView = normalizeJSON(stripDatabaseForClient(fullDb, { reconcileManifests: true }));
                    persistedEtag = dbEtagFor(persistedView);
                    // Hashes of that same view, so the client can tell at once
                    // whether the baseline it re-seeds from its own bytes matches
                    // what the server holds — a silent difference here is what
                    // turns every later save into a full write.
                    try {
                        // keyHashes first: hash() then composes from the cached
                        // per-key values instead of walking the view again.
                        const diagnostics = databaseHashDiagnostics(persistedView);
                        persistedHashes = {
                            serverHash: databasePatchHashCache.hash(persistedView).toString(16),
                            ...diagnostics,
                        };
                    } catch {
                        persistedHashes = undefined;
                    }

                    // Update ETag and backup after the write. Keep the cache
                    // warm with the view just persisted: it is the exact
                    // object the next /api/read or /api/patch would rebuild
                    // by cold-decoding the blob (stripped + normalized, and
                    // the patch hash cache is already keyed on it above).
                    // Dropping it cost one full decode after every full write.
                    discardDroppedPendingChats(dbCache[DB_HEX_KEY], persistedView);
                    dbCache[DB_HEX_KEY] = persistedView;
                    if (saveTimers[DB_HEX_KEY]) {
                        clearTimeout(saveTimers[DB_HEX_KEY]);
                        delete saveTimers[DB_HEX_KEY];
                    }
                    scheduleLayoutDiscovery('write');
                    dbEtag = persistedEtag;
                    createBackupAndRotate();
                } catch (e) {
                    if (committed) {
                        // The blob is on disk, but the cached root (and any
                        // armed save timer) still hold the view from before
                        // this write; that timer would write the older view
                        // over it. Drop root, timer and chat store: the next
                        // request cold-loads exactly what was written.
                        invalidateDbCache();
                        logger.error('[Write] database.bin was written, but updating the server state after it failed:', e);
                        res.status(500).json({ error: 'Database written, but the server state could not be updated' });
                        // Other devices must still learn that the database
                        // changed, or they keep editing the view from before
                        // this write until they happen to reload.
                        syncHub.publish({ type: 'db-stale', origin: chatClientId(req), reason: 'full-write' });
                        return;
                    }
                    logger.error('[Write] Failed to merge chats into database.bin:', e.message);
                    // Do NOT write stubs-only to disk — that would permanently
                    // destroy existing full chat data. Preserve disk as-is.
                    res.status(500).json({ error: 'Database merge failed' });
                    return;
                }
            } else if (key.startsWith('assets/')) {
                // The import journal needs to know whether this write created
                // the object (import-asset-journal.cjs).
                const created = importId ? !kvExists(key) : false;
                kvSet(key, fileContent);
                importAssetJournal.recordWrite(key, importId, created);
            } else {
                kvSet(key, fileContent);
            }

            res.send({
                success: true,
                etag: key === 'database/database.bin' ? dbEtag : undefined,
                ...(key === 'database/database.bin' && persistedHashes ? persistedHashes : {}),
            });
            if (key === 'database/database.bin') {
                syncHub.publish({ type: 'db-stale', origin: chatClientId(req), reason: 'full-write' });
            }
        });
    } catch (error) {
        next(error);
    }
});

// NOT session-locked: flush carries no data — it only asks the server to
// fsync what it already has. It fires automatically on tab-hide from EVERY
// device, so gating it on the write lock made a phone going to background
// steal (or trip over) the lock without any user action.
app.post('/api/db/flush', rejectDuringExclusiveStorage, sessionAuthMiddleware, async (req, res, next) => {
    try {
        await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            res.send({
                success: true,
                etag: dbEtag ?? undefined
            });
        });
    } catch (error) {
        next(error);
    }
});

// ─── Patch sync endpoint ──────────────────────────────────────────────────────
app.post('/api/patch', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!enablePatchSync) {
        res.status(404).send({ error: 'Patch sync is not enabled' });
        return;
    }
    if(!await checkAuth(req, res)){
        return;
    }
    const filePath = normalizeFilePathHeader(req.headers['file-path']);
    let patch = req.body.patch;
    const expectedHash = req.body.expectedHash;

    if (!filePath || !Array.isArray(patch) || !expectedHash) {
        res.status(400).send({ error: 'File path, patch, and expected hash required' });
        return;
    }
    if (!isHex(filePath)) {
        res.status(400).send({ error: 'Invaild Path' });
        return;
    }

    // Which step of the patch flow was running when the outer catch fired —
    // without it a bare error name (e.g. RangeError) is undiagnosable.
    let patchStage = 'load';
    // Stage timings for the client's save dashboard (see saveMetrics.ts).
    const patchStartedAt = performance.now();
    try {
        await queueMutableStorageOperation(async () => {
            const timings = { queueMs: Math.round(performance.now() - patchStartedAt) };
            const lap = createStageLap();
            const decodedKey = Buffer.from(filePath, 'hex').toString('utf-8');

            // Load database into memory if not already cached
            // For database.bin, cache holds the STRIPPED version (stubs only)
            if (!dbCache[filePath]) {
                if (decodedKey === 'database/database.bin') {
                    if (!(await loadDbCacheIfMissing())) dbCache[filePath] = {};
                } else {
                    const fileContent = kvGet(decodedKey);
                    dbCache[filePath] = fileContent
                        ? normalizeJSON(await decodeRisuSave(fileContent))
                        : {};
                }
            }

            // Reject patch ops that touch chat-internal fields. Lazy loading
            // strips chats to stubs in dbCache; the only legitimate chat ops
            // are stub metadata (id, name, _stub, lastDate, folderId, modules)
            // or whole-chat add/replace/remove. Field-level ops on chats —
            // particularly remove of message/hypaV3Data/scriptstate/etc —
            // strip the `_stub` flag and cause silent on-disk data loss when
            // reassembleFullDb later sees the metadata-only chat. Reject as
            // 409 so the client falls through to a full write and rebases its
            // patcher baseline. See findStubFlagLossChats for the disk-side
            // partner guard.
            const chatInternalOps = decodedKey === 'database/database.bin'
                ? findChatInternalFieldOps(patch)
                : [];
            if (chatInternalOps.length > 0) {
                const sample = chatInternalOps.slice(0, 5).map(v => `${v.op} ${v.path}`).join(', ');
                logger.warn(
                    `[Patch] Rejected ${chatInternalOps.length} chat-internal field op(s) `
                    + `(would corrupt lazy-loaded chats): ${sample}`
                );
                let currentEtag;
                try {
                    currentEtag = dbEtagFor(dbCache[filePath]);
                    dbEtag = currentEtag;
                } catch {}
                res.status(409).send({
                    error: 'Patch rejected: chat-internal field ops not allowed for lazy-loaded chats',
                    code: 'CHAT_GUARD_REJECTED',
                    chatGuardRejected: true,
                    currentEtag,
                });
                return;
            }

            // Plugin-storage ops (old clients): see partitionPluginStorageOps.
            let pluginKvOps = [];
            if (decodedKey === 'database/database.bin') {
                const partition = partitionPluginStorageOps(patch);
                if (partition.rejected.length > 0) {
                    const sample = partition.rejected.slice(0, 5).map(v => `${v.op} ${v.path}`).join(', ');
                    logger.warn(`[Patch] Rejected ${partition.rejected.length} plugin-storage op(s) (client must full-write): ${sample}`);
                    let currentEtag;
                    try {
                        currentEtag = dbEtagFor(dbCache[filePath]);
                        dbEtag = currentEtag;
                    } catch {}
                    res.status(409).send({
                        error: 'Patch rejected: unsupported op on pluginCustomStorage',
                        code: 'PLUGIN_STORAGE_OPS_REJECTED',
                        currentEtag,
                    });
                    return;
                }
                pluginKvOps = partition.kvOps;
                patch = partition.rest;
            }

            patchStage = 'hash';
            lap();
            const serverHash = decodedKey === 'database/database.bin'
                ? databasePatchHashCache.hash(dbCache[filePath]).toString(16)
                : calculateHash(dbCache[filePath]).toString(16);
            timings.hashMs = lap();

            if (expectedHash !== serverHash) {
                logger.warn(`[Patch] Hash mismatch for ${decodedKey}: expected=${expectedHash}, server=${serverHash}`);
                let currentEtag = undefined;
                // Per-key hashes let the client name the diverged root keys and
                // characters (see RisuSavePatcher.describeHashMismatch). Only
                // computed on this rare path; hashing cost is bounded by one
                // full-document hash.
                let keyHashes = undefined;
                let characterHashes = undefined;
                let duplicateCharIds = undefined;
                if (decodedKey === 'database/database.bin') {
                    // Encode failure must not upgrade this 409 into a 500.
                    try {
                        currentEtag = dbEtagFor(dbCache[filePath]);
                        dbEtag = currentEtag;
                    } catch {}
                    try {
                        ({ keyHashes, characterHashes, duplicateCharIds } = databaseHashDiagnostics(dbCache[filePath]));
                    } catch {
                        keyHashes = undefined;
                        characterHashes = undefined;
                        duplicateCharIds = undefined;
                    }
                }
                res.status(409).send({
                    error: 'Hash mismatch - data out of sync',
                    code: 'HASH_MISMATCH',
                    currentEtag,
                    serverHash,
                    keyHashes,
                    characterHashes,
                    duplicateCharIds,
                });
                return;
            }
            // The revision this patch builds on, for the other devices' check (db-patch prevEtag).
            const prevEtag = decodedKey === 'database/database.bin' ? dbEtag : undefined;

            // Ordering with the plugin kv ops (old clients): the DB patch is
            // cloned/applied/validated FIRST and the kv ops are written only
            // after it succeeded, so a patch whose DB part fails (bad op,
            // non-object root) leaves kv untouched. The kv writes are single
            // rows and not transactional with dbCache; a kv failure after the
            // DB patch landed is the remaining non-atomic window — it is
            // logged + recorded as a persist warning and the client's next
            // full write re-splits.
            const applyPluginKvOps = () => {
                if (pluginKvOps.length === 0) return;
                patchStage = 'plugin-storage';
                try {
                    for (const kvOp of pluginKvOps) {
                        if (kvOp.op === 'remove') pluginStorage.remove(kvOp.key);
                        else pluginStorage.set(kvOp.key, kvOp.value);
                    }
                } catch (kvErr) {
                    logger.error('[Patch] Plugin-storage op failed after the DB patch was applied:', kvErr);
                    recordPersistFailure(kvErr, 'patch:plugin-storage');
                    throw kvErr;
                }
            };

            // Nothing to apply: the client already matches the server. Skip the
            // clone/apply/persist work and hand back the current revision.
            // (Also the case when every op was a plugin-storage op — the DB
            // root is unchanged, so hash cache and etag stay valid.)
            if (Array.isArray(patch) && patch.length === 0) {
                applyPluginKvOps();
                if (pluginKvOps.length > 0 && decodedKey === 'database/database.bin') {
                    dbEtag = dbEtagFor(dbCache[filePath]);
                }
                const emptyPayload = {
                    success: true,
                    appliedOperations: pluginKvOps.length,
                    etag: decodedKey === 'database/database.bin' ? dbEtag : undefined,
                };
                const emptyWarning = currentPersistWarning();
                if (emptyWarning) emptyPayload.persistWarning = emptyWarning;
                res.send(emptyPayload);
                return;
            }

            // Apply patch to in-memory database (clone first to prevent partial
            // mutation on failure). structuredClone instead of a JSON round-trip:
            // stringifying the whole DB into one JS string hits V8's ~512MB
            // string ceiling on large databases (RangeError: Invalid string
            // length), which rejected every patch. The cache is normalized to
            // plain JSON values at load, so the clone semantics are identical.
            patchStage = 'clone';
            // Test hardening only: the audit applies its own copy of the ops.
            // applyPatch links op values into the document and a later op may
            // change them, so two applies must not share them.
            const auditPatch = TEST_FREEZE_CACHE && decodedKey === 'database/database.bin'
                ? structuredClone(patch)
                : null;
            // database.bin: applyPatchCopyOnWrite copies as the ops run.
            const snapshot = decodedKey === 'database/database.bin'
                ? null
                : structuredClone(dbCache[filePath]);
            patchStage = 'apply';
            // A failing op (even the 2nd of several) leaves dbCache[filePath]
            // untouched: the ops run on their own root, their own copy of
            // every top-level branch the patch names (the whole database for
            // a root op), and for characters/modules their own copy of every
            // element an op writes into, so there is nothing to invalidate.
            // Dropping the cache here made the armed save timer persist
            // nothing and lost every patch acknowledged since the last persist.
            let result;
            try {
                result = snapshot === null
                    ? applyPatchCopyOnWrite(dbCache[filePath], patch)
                    : applyValidatedPatch(snapshot, patch);
            } catch (applyError) {
                if (auditPatch) {
                    patchStage = 'audit';
                    auditFailedPatchForTests('patch', dbCache[filePath], auditPatch, applyError);
                    patchStage = 'apply';
                }
                throw compactPatchError(applyError);
            }
            // Root-level ops (path "") replace the document instead of mutating
            // the snapshot, so the applied result must be taken from newDocument.
            const next = result.newDocument;
            // A root op may hand back a primitive/null/array; that is never a
            // valid document and must not reach the cache or disk.
            const validRoot = next !== null && typeof next === 'object'
                && (decodedKey !== 'database/database.bin' || !Array.isArray(next));
            if (!validRoot) {
                res.status(400).send({ error: 'Patch must leave the document as an object' });
                return;
            }
            if (auditPatch) {
                patchStage = 'audit';
                auditPatchedRootForTests('patch', dbCache[filePath], auditPatch, next);
            }
            // Lazy asset manifest guard (partner of the chat guard above): an
            // owner that had a descriptor must still have it or an inline
            // array, otherwise hydrate would write it to disk without its
            // assets. 409 so the client rebases; a full write with the same
            // shape is stopped at /api/write.
            if (decodedKey === 'database/database.bin') {
                const manifestLosses = findAssetManifestLossOwners(dbCache[filePath], next);
                if (manifestLosses.length > 0) {
                    const sample = manifestLosses.slice(0, 5).map(l => `${l.kind}:${l.ownerId}`).join(', ');
                    logger.warn(`[Patch] Rejected: ${manifestLosses.length} owner(s) would lose their asset manifest: ${sample}`);
                    let currentEtag;
                    try {
                        currentEtag = dbEtagFor(dbCache[filePath]);
                        dbEtag = currentEtag;
                    } catch {}
                    res.status(409).send({
                        error: 'Patch rejected: owner would lose its asset manifest without an inline asset list',
                        code: 'ASSET_MANIFEST_GUARD_REJECTED',
                        assetManifestGuardRejected: true,
                        currentEtag,
                    });
                    return;
                }
            }
            // Deactivated-character guard: a chaId lives either in `characters`
            // or in `nodeOnlyArchivedCharacters`, never both; and a character
            // that returns from the archive must have had its chats registered
            // by /activate in this process, otherwise persist would write
            // bodiless `_stub` chats. 409 so the client re-activates/rebases.
            if (decodedKey === 'database/database.bin') {
                const archiveConflict = findArchiveConflicts(dbCache[filePath], next, patch);
                if (archiveConflict) {
                    logger.warn(`[Patch] Rejected: ${archiveConflict}`);
                    let currentEtag;
                    try {
                        currentEtag = dbEtagFor(dbCache[filePath]);
                        dbEtag = currentEtag;
                    } catch {}
                    res.status(409).send({
                        error: `Patch rejected: ${archiveConflict}`,
                        code: 'ARCHIVE_GUARD_REJECTED',
                        currentEtag,
                    });
                    return;
                }
            }
            if (decodedKey === 'database/database.bin') {
                const nextHash = databasePatchHashCache.update(dbCache[filePath], next, patch);
                if (auditPatch) auditPatchedHashForTests('patch', next, nextHash);
                discardDroppedPendingChats(dbCache[filePath], next);
            }
            dbCache[filePath] = next;
            // DB patch is in; now the kv half (see ordering note above).
            applyPluginKvOps();

            // Schedule save to KV (debounced) — merge full chats back for database.bin
            if (saveTimers[filePath]) {
                clearTimeout(saveTimers[filePath]);
            }
            const saveTimer = setTimeout(async () => {
                if (saveTimers[filePath] !== saveTimer) return;
                let admitted = false;
                let failed = false;
                try {
                    await queueMutableStorageOperation(async () => {
                        if (saveTimers[filePath] !== saveTimer) return;
                        admitted = true;
                    if (decodedKey === 'database/database.bin') {
                        await persistDbCacheWithChats(filePath, decodedKey);
                    } else {
                        const data = encodeRisuSaveLegacyBuffer(dbCache[filePath]);
                        try {
                            kvSet(decodedKey, data);
                        } catch (err) {
                            if (err && typeof err === 'object') {
                                try { err.attemptedSize = data.length; } catch {}
                            }
                            throw err;
                        }
                    }
                    // Persist succeeded — clear before backup so a backup-only
                    // failure isn't attributed to data loss.
                    clearPersistFailure();
                    if (decodedKey === 'database/database.bin') {
                        try {
                            createBackupAndRotate();
                        } catch (backupErr) {
                            logger.warn(`[Patch] Backup rotation failed for ${decodedKey}:`, backupErr);
                        }
                    }
                    });
                } catch (error) {
                    if (error?.code === 'STORAGE_LOCKED') return;
                    logger.error(`[Patch] Error saving ${decodedKey}:`, error);
                    recordPersistFailure(error, `patch:${decodedKey}`);
                    failed = true;
                } finally {
                    // Leave a failed accepted write pending so the next
                    // exclusive barrier retries it before replacing storage.
                    if (admitted && !currentPersistWarning() && saveTimers[filePath] === saveTimer) {
                        delete saveTimers[filePath];
                    }
                }
                if (failed && decodedKey === 'database/database.bin') retryDatabasePersistLater('patch', saveTimer);
            }, SAVE_INTERVAL);
            saveTimers[filePath] = saveTimer;

            timings.applyMs = lap();

            // Update ETag after successful patch (based on stripped version)
            patchStage = 'etag';
            if (decodedKey === 'database/database.bin') {
                dbEtag = dbEtagFor(dbCache[filePath]);
            }
            timings.etagMs = lap();
            timings.totalMs = Math.round(performance.now() - patchStartedAt);
            if (lastDbPersistMs !== null) timings.lastPersistMs = lastDbPersistMs;

            const responsePayload = {
                success: true,
                appliedOperations: result.length + pluginKvOps.length,
                etag: decodedKey === 'database/database.bin' ? dbEtag : undefined,
                timings,
            };
            const persistWarning = currentPersistWarning();
            if (persistWarning) {
                responsePayload.persistWarning = persistWarning;
            }
            res.send(responsePayload);

            // Other devices apply the same ops when their baseline sits at
            // expectedHash, which is exactly what the check above verified.
            if (decodedKey === 'database/database.bin' && Array.isArray(patch) && patch.length > 0) {
                try {
                    syncHub.publish({
                        type: 'db-patch',
                        origin: chatClientId(req),
                        prevHash: expectedHash,
                        nextHash: databasePatchHashCache.hash(dbCache[filePath]).toString(16),
                        etag: dbEtag,
                        prevEtag,
                        ops: patch,
                    });
                } catch (publishError) {
                    logger.warn('[Sync] Failed to publish db-patch:', publishError?.message ?? publishError);
                }
            }
        });
    } catch (error) {
        if (error?.code === 'STORAGE_LOCKED') {
            return res.status(409).send({ error: error.message, code: error.code });
        }
        const decodedKeyForLog = isHex(filePath) ? Buffer.from(filePath, 'hex').toString('utf-8') : filePath;
        logger.error(
            `[Patch] Error applying patch to ${decodedKeyForLog} (stage=${patchStage}, ops=${Array.isArray(patch) ? patch.length : '?'}): `
            + `${error?.name}: ${error?.message}`,
            error?.stack
        );
        res.status(500).send({
            error: 'Patch application failed: ' + (error && error.message ? error.message : error)
        });
    }
});

// ─── Asset manifest endpoints ─────────────────────────────────────────────────
// Large module/character asset-reference arrays live here instead of in the
// browser's reactive database. Binary assets remain untouched in assets/*.
app.get('/api/asset-manifests/stats', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        res.json({
            ...assetManifestStore.stats(),
            migration: assetManifestStore.listMigrationState(),
            runtime: dbCache[DB_HEX_KEY] ? assetManifestSummary(dbCache[DB_HEX_KEY]) : null,
        });
    } catch (error) { next(error); }
});

app.get('/api/asset-manifests/owner/:kind/:ownerId', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const descriptor = assetManifestStore.getLiveDescriptor(req.params.kind, req.params.ownerId);
        if (!descriptor) return res.status(404).json({ error: 'Asset manifest owner not found' });
        res.json({ ...descriptor, ownerKind: req.params.kind, ownerId: req.params.ownerId });
    } catch (error) { next(error); }
});

app.get('/api/asset-manifests/:manifestId', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const page = assetManifestStore.getPage(req.params.manifestId, {
            offset: req.query.offset,
            limit: req.query.limit,
            search: req.query.search,
        });
        if (!page) return res.status(404).set('Cache-Control', 'no-store').json({ error: 'Asset manifest not found' });
        // Manifest ids are content-addressed, so a page for a given id and
        // query never changes: let the browser keep it across reloads. The
        // client's in-memory manifest cache is cold on every page load, and
        // re-downloading every page over a remote link is what made chat
        // entry slow. The page JSON shape is part of the manifest format —
        // bump MANIFEST_FORMAT_VERSION (the client sends it as `v`) when
        // changing it, so stale cached pages are never read by newer code.
        // `private`: the route is auth-gated, so only the browser may keep it.
        res.set('Cache-Control', 'private, max-age=31536000, immutable');
        res.json(page);
    } catch (error) { next(error); }
});

app.post('/api/asset-manifests/resolve', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const owners = Array.isArray(req.body?.owners) ? req.body.owners : [];
        const names = Array.isArray(req.body?.names) ? req.body.names : [];
        if (owners.length > 200 || names.length > 1000) {
            return res.status(413).json({ error: 'Too many asset manifest owners or names' });
        }
        const fuzzy = new Set();
        const resolved = assetManifestStore.resolveNames(owners, names, {
            maxDistance: req.body?.maxDistance,
            fuzzyNamesOut: fuzzy,
        });
        res.json({ resolved, fuzzy: [...fuzzy] });
    } catch (error) { next(error); }
});

app.patch('/api/asset-manifests/owner/:kind/:ownerId', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const { enriched: descriptor, published } = await queueStorageOperation(async () => {
            const currentDb = await ensureDatabaseCache();
            // Validate that the owner exists in the canonical cache before the
            // SQLite live pointer advances. This keeps a malformed request from
            // creating a manifest revision the database cannot reference.
            const location = locateAssetManifestOwner(currentDb, req.params.kind, req.params.ownerId);
            // Other devices land this edit like any patch (db-patch below), so
            // they need the revision it builds on.
            const prevHash = location && location.index >= 0 ? databasePatchHashCache.hash(currentDb).toString(16) : '';
            const prevEtag = dbEtag;
            if (!location || location.index < 0) {
                const error = new Error(`Asset manifest owner not found: ${req.params.kind}/${req.params.ownerId}`);
                error.code = 'MANIFEST_VALIDATION';
                throw error;
            }
            const nextDescriptor = assetManifestStore.applyOperations(
                req.params.kind,
                req.params.ownerId,
                req.body?.expectedManifestId,
                req.body?.operations,
            );
            const enriched = {
                ...nextDescriptor,
                ownerKind: req.params.kind,
                ownerId: req.params.ownerId,
            };
            const { nextDatabase, collectionKey } = replaceCachedAssetManifestDescriptor(
                currentDb,
                req.params.kind,
                req.params.ownerId,
                enriched,
            );
            // The new collection shares every other owner object with the
            // previous one, so only the replaced owner is hashed again.
            const nextHash = databasePatchHashCache.update(currentDb, nextDatabase, [{
                op: 'replace',
                path: `/${collectionKey}`,
                value: nextDatabase[collectionKey],
            }]);
            if (TEST_FREEZE_CACHE) auditPatchedHashForTests('asset-manifest', nextDatabase, nextHash);
            dbCache[DB_HEX_KEY] = nextDatabase;
            // The client view changed, so a full write carrying the
            // pre-edit etag must conflict instead of reconciling its stale
            // inline asset list over this manifest revision.
            dbEtag = dbEtagFor(nextDatabase);
            scheduleDatabasePersist('asset-manifest');
            // The same change as ops on the previous database: the descriptor
            // added in place (add works whether the key existed or not), or
            // for a persona whose embedded module is missing, that module.
            const path = `/${collectionKey}/${location.index}`;
            const previousOwner = currentDb[collectionKey]?.[location.index];
            const embedded = previousOwner?.embeddedModule;
            const ops = !location.nested
                ? [{ op: 'add', path: `${path}/${location.descriptorKey}`, value: enriched }]
                : embedded && typeof embedded === 'object' && !Array.isArray(embedded)
                    ? [{ op: 'add', path: `${path}/embeddedModule/${location.descriptorKey}`, value: enriched }]
                    : [{ op: 'add', path: `${path}/embeddedModule`, value: nextDatabase[collectionKey][location.index].embeddedModule }];
            return { enriched, published: { prevHash, nextHash: nextHash.toString(16), etag: dbEtag, prevEtag, ops } };
        });
        // The page that made the edit adopts the new revision from these.
        res.setHeader('x-db-etag', published.etag);
        res.setHeader('x-db-hash', published.nextHash);
        res.json({ ...descriptor, ownerKind: req.params.kind, ownerId: req.params.ownerId });
        try {
            syncHub.publish({ type: 'db-patch', origin: chatClientId(req), ...published });
        } catch (publishError) {
            logger.warn('[Sync] Failed to publish asset-manifest db-patch:', publishError?.message ?? publishError);
        }
    } catch (error) {
        if (error?.code === 'MANIFEST_CONFLICT') {
            return res.status(409).json({
                error: error.message,
                current: error.current ? {
                    ...error.current,
                    ownerKind: req.params.kind,
                    ownerId: req.params.ownerId,
                } : null,
            });
        }
        if (error?.code === 'MANIFEST_VALIDATION') {
            return res.status(400).json({ error: error.message });
        }
        next(error);
    }
});

// ─── Bulk asset endpoints (3-2-B) ─────────────────────────────────────────────
const BULK_BATCH = 50;

app.post('/api/assets/bulk-read', async (req, res, next) => {
    if(!await checkAuth(req, res)){ return; }
    try {
        const keys = req.body; // string[] — decoded key strings
        if(!Array.isArray(keys)){
            res.status(400).send({ error: 'Body must be a JSON array of keys' });
            return;
        }

        const acceptsBinary = (req.headers['accept'] || '').includes('application/octet-stream');

        if (acceptsBinary) {
            // Binary protocol: [count(4)] then per entry: [keyLen(4)][key][valLen(4)][value]
            // Eliminates ~33% base64 overhead
            const entries = [];
            let totalSize = 4; // count header
            for (let i = 0; i < keys.length; i += BULK_BATCH) {
                const batch = keys.slice(i, i + BULK_BATCH);
                for (const key of batch) {
                    let value = null;
                    if (typeof key === 'string' && key.startsWith('inlay_info/')) {
                        value = await readInlayInfoPayload(key.slice('inlay_info/'.length));
                    }
                    if (value === null) {
                        value = kvGet(key);
                    }
                    if (value !== null) {
                        const keyBuf = Buffer.from(key, 'utf-8');
                        const valBuf = Buffer.from(value);
                        entries.push({ keyBuf, valBuf });
                        totalSize += 4 + keyBuf.length + 4 + valBuf.length;
                    }
                }
            }
            const out = Buffer.allocUnsafe(totalSize);
            let offset = 0;
            out.writeUInt32BE(entries.length, offset); offset += 4;
            for (const { keyBuf, valBuf } of entries) {
                out.writeUInt32BE(keyBuf.length, offset); offset += 4;
                keyBuf.copy(out, offset); offset += keyBuf.length;
                out.writeUInt32BE(valBuf.length, offset); offset += 4;
                valBuf.copy(out, offset); offset += valBuf.length;
            }
            res.set('Content-Type', 'application/octet-stream');
            res.send(out);
        } else {
            // Legacy JSON+base64 fallback
            const results = [];
            for (let i = 0; i < keys.length; i += BULK_BATCH) {
                const batch = keys.slice(i, i + BULK_BATCH);
                for (const key of batch) {
                    let value = null;
                    if (typeof key === 'string' && key.startsWith('inlay_info/')) {
                        value = await readInlayInfoPayload(key.slice('inlay_info/'.length));
                    }
                    if (value === null) {
                        value = kvGet(key);
                    }
                    if (value !== null) {
                        results.push({ key, value: Buffer.from(value).toString('base64') });
                    }
                }
            }
            res.json(results);
        }
    } catch(error){ next(error); }
});

app.post('/api/assets/bulk-write', rejectDuringExclusiveStorage, async (req, res, next) => {
    if(!await checkAuth(req, res)){ return; }
    if (!checkActiveSession(req, res)) return;
    try {
        const entries = req.body; // {key: string, value: base64}[]
        if(!Array.isArray(entries)){
            res.status(400).send({ error: 'Body must be a JSON array of {key, value}' });
            return;
        }
        // database.bin goes through /api/write. Written here it would skip
        // every guard and leave dbCache and the chat store describing the
        // old one, which the next flush writes back over it.
        if(entries.some((entry) => entry?.key === DB_BLOB_KEY)){
            res.status(400).send({ error: 'database/database.bin cannot be written through bulk-write' });
            return;
        }
        await queueMutableStorageOperation(async () => {
            for(let i = 0; i < entries.length; i += BULK_BATCH){
                const batch = entries.slice(i, i + BULK_BATCH);
                const writeBatch = sqliteDb.transaction(() => {
                    for(const { key, value } of batch){
                        kvSet(key, Buffer.from(value, 'base64'));
                        // An open import must not delete what this write now relies on.
                        if (typeof key === 'string' && key.startsWith('assets/')) importAssetJournal.recordWrite(key, null, false);
                    }
                });
                writeBatch();
            }
            res.json({ success: true, count: entries.length });
        });
    } catch(error){ next(error); }
});

// ── Settings-only export ────────────────────────────────────────────────────
//
// Multi-instance setups are a common PocketRisu pattern, and re-entering every
// setting by hand on each new instance is the pain this removes. A settings-only
// backup is the full backup minus characters, chats and inlay images: modules,
// plugins, prompt presets, personas, lorebooks, theme and API keys all travel.
//
// Restore stays the ordinary full-replace import — the target is a fresh
// instance, so there is no merge path involved.

/**
 * Trims a decoded database object down to settings only.
 *
 * Chats live inside `characters[].chats`, so dropping characters drops chats
 * with them. `characterOrder` has to go too, or the restored instance keeps
 * folders pointing at character ids that no longer exist.
 */
function stripToSettingsOnly(dbObj) {
    return {
        ...dbObj,
        characters: [],
        characterOrder: [],
        nodeOnlyArchivedCharacters: [],
    };
}

/**
 * Works out what a settings-only export would ship.
 *
 * Shared by the export endpoint and the estimate endpoint so the number shown
 * in the confirm dialog can't drift from the file the user actually gets.
 *
 * Module assets are reported separately because they dominate the size for
 * anyone using asset-pack modules — several GB against a handful of MB for
 * everything else — and that is the one call worth putting to the user.
 * Note the marginal cost is computed as (all − withoutModules), so an asset a
 * module shares with, say, a persona icon is never billed to the module and
 * never dropped when module assets are excluded.
 */
async function buildSettingsOnlyPlan({ includeModuleAssets = true } = {}) {
    const raw = kvGet('database/database.bin');
    if (!raw) return null;

    // Plain decodeRisuSave, not decodeDatabaseWithPersistentChatIds: that
    // variant runs chat-id and cold-storage migrations and can persist. Both
    // concern data we are about to drop anyway.
    const trimmed = stripToSettingsOnly(await decodeRisuSave(raw));
    // The modules ship, so stored ones go out whole.
    await moduleColdStore.inlineColdModules(trimmed);

    const withModules = buildUncleanableSet(trimmed);
    const withoutModules = buildUncleanableSet(trimmed, { includeModuleAssets: false });
    const keepNames = includeModuleAssets ? withModules : withoutModules;

    let baseCount = 0, baseBytes = 0, moduleCount = 0, moduleBytes = 0;
    for (const entry of kvIterateWithSizes('assets/')) {
        const name = path.basename(entry.key);
        if (withoutModules.has(name)) {
            baseCount++;
            baseBytes += entry.size;
        } else if (withModules.has(name)) {
            moduleCount++;
            moduleBytes += entry.size;
        }
    }

    const modulesWithAssets = (trimmed.modules ?? [])
        .filter((m) => Array.isArray(m?.assets) && m.assets.length > 0).length;

    // `moduleAssets=0` omits only the heavy byte payload. Keep the logical
    // references and external:// mappings so a later module import or asset
    // recovery can backfill the files without losing names and ownership.
    // The export keeps dbValue until the archive is written; the bytes are
    // owned (see computeDatabaseEtagFromObject), so later encodes leave them.
    const dbValue = encodeRisuSaveLegacyBuffer(trimmed, 'compression');

    return {
        trimmed,
        dbValue,
        keepNames,
        breakdown: {
            dbBytes: dbValue.length,
            baseAssets: { count: baseCount, bytes: baseBytes },
            moduleAssets: { count: moduleCount, bytes: moduleBytes, moduleCount: modulesWithAssets },
        },
    };
}

function externalBackupExtension(entry) {
    const original = Array.isArray(entry?.fallbacks)
        ? entry.fallbacks.find((fallback) => typeof fallback?.internalKey === 'string')?.internalKey
        : null;
    const originalExt = original ? path.extname(original).slice(1).toLowerCase() : '';
    if (/^[a-z0-9]{1,10}$/.test(originalExt)) return originalExt;
    const byMime = {
        'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
        'video/mp4': 'mp4', 'video/webm': 'webm',
        'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
        'application/json': 'json',
    };
    return byMime[entry?.mimeType] || 'bin';
}

// Upstream Risu does not understand external://. Its explicit-compatible
// export is the one path that needs original bytes: download each referenced
// object on demand, add it as an ordinary asset entry, and rewrite only the
// temporary exported DB. The live PocketRisu DB/manifest are untouched.
async function materializeExternalAssetsForUpstream(dbObj, occupiedBackupNames) {
    const references = collectExternalAssetReferences(dbObj);
    // Kept until the export is written: owned bytes, no copy needed.
    if (references.length === 0) return { dbValue: encodeRisuSaveLegacyBuffer(dbObj, 'compression'), entries: [] };

    const runtime = await getExternalAssetRuntime();
    const mapping = new Map();
    const entries = [];
    const occupied = new Set(occupiedBackupNames);
    const manifestEntries = new Map((await runtime.manifestStore.list()).map((entry) => [entry.uri, entry]));

    for (const uri of [...new Set(references.map((reference) => reference.value))]) {
        const manifestEntry = manifestEntries.get(uri);
        if (!manifestEntry) throw new Error(`Cannot export upstream: manifest entry missing for ${uri}`);
        const externalSize = Number(manifestEntry.size);
        if (!Number.isSafeInteger(externalSize) || externalSize < 0 || externalSize > 0xffffffff) {
            throw new Error(`Cannot export upstream: invalid or unsupported asset size for ${uri}`);
        }
        const ext = externalBackupExtension(manifestEntry);
        let backupName = `external-${manifestEntry.hash}.${ext}`;
        let suffix = 1;
        while (occupied.has(backupName)) backupName = `external-${manifestEntry.hash}-${suffix++}.${ext}`;
        occupied.add(backupName);
        mapping.set(uri, `assets/${backupName}`);
        entries.push({
            kind: 'external',
            uri,
            backupName,
            sortKey: `assets/${backupName}`,
            size: externalSize,
        });
    }

    const rewritten = rewriteExternalAssetReferences(dbObj, mapping);
    return {
        dbValue: encodeRisuSaveLegacyBuffer(rewritten, 'compression'),
        entries,
    };
}

/**
 * database.risudat bytes for a full export: the live blob with
 * pluginCustomStorage re-embedded from plugin-storage/ kv so the .bin decodes
 * to a complete DB in upstream RisuAI and in older NodeOnly builds.
 *
 * The blob is one msgpack document (encodeRisuSaveLegacy), not block-based,
 * so there is no "replace one block" path: this decodes and re-encodes the
 * whole DB and materializes every plugin value. Memory cost is roughly the
 * decoded DB plus plugin storage twice (object + encoded buffer). Skipped
 * entirely when kv holds no plugin keys, which keeps the raw-blob fast path
 * for everyone else. Blob values win over kv on overlap — same rule as the
 * migration, since a still-populated blob means a newer write.
 */
async function buildFullExportDbValue() {
    const raw = kvGet('database/database.bin');
    if (!raw) return null;
    const hasPluginRows = pluginStorage.list().length > 0;
    // Stubs count too: a database that still points at rows which are gone
    // must fail the export below instead of shipping the raw stub list
    // (which importers would silently drop).
    const hasArchive = kvList(ARCHIVE_META_PREFIX).length > 0 || kvList(ARCHIVE_PREFIX).length > 0
        || (dbCache[DB_HEX_KEY] ? archivedStubsOf(dbCache[DB_HEX_KEY]).length > 0 : false)
        || kvListExactPrefix(COLD_PREFIX).length > 0;
    // A copied upstream folder can still hold split chats before the first
    // PocketRisu save. Older readers need ordinary inline chats in the export.
    if (!hasPluginRows && !hasArchive && !hasSplitChatBlocks(raw)) return raw;
    const dbObj = await decodeRisuSave(raw);
    if (hasPluginRows) {
        const fromDb = dbObj.pluginCustomStorage;
        const merged = pluginStorage.readAll();
        if (fromDb && typeof fromDb === 'object') {
            for (const key of Object.keys(fromDb)) {
                Object.defineProperty(merged, key, {
                    value: Object.getOwnPropertyDescriptor(fromDb, key).value,
                    enumerable: true, writable: true, configurable: true,
                });
            }
        }
        dbObj.pluginCustomStorage = merged;
    }
    // Deactivated characters travel inline: a .bin must be a complete legacy
    // database for upstream RisuAI and older PocketRisu builds, which know
    // nothing about the archive. Throws when a payload is missing rather than
    // shipping a backup that would import as a lost character.
    await inlineArchivedCharacters(dbObj);
    // Stored modules go out whole for the same reason.
    await moduleColdStore.inlineColdModules(dbObj);
    // The caller streams this into the export after further awaits; the
    // bytes are owned, so encodes in between cannot overwrite them.
    return encodeRisuSaveLegacyBuffer(dbObj);
}

// Size breakdown for the settings-only confirm dialog. Kept separate from
// /api/db/stats because it has to decode and re-encode the DB, which that
// dashboard poll should not pay for on every load.
app.get('/api/backup/export/settings-estimate', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    try {
        const plan = await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            return await buildSettingsOnlyPlan({ includeModuleAssets: true });
        });
        if (!plan) {
            res.status(500).json({ error: 'database.bin missing' });
            return;
        }
        res.json(plan.breakdown);
    } catch (error) {
        next(error);
    }
});

app.get('/api/backup/export', async (req, res, next) => {
    if(!await checkBackupDownloadAuth(req, res)){ return; }
    if (externalAssetMigrationInProgress || importInProgress) {
        return res.status(409).json({ error: 'Backup export is unavailable during migration/import' });
    }
    const storageReason = 'backup export';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    let closed = req.destroyed || res.destroyed || res.writableEnded;
    res.once('close', () => { closed = true; });
    try {
        // ?target=upstream excludes NodeOnly-only inlay namespaces (inlay/,
        // inlay_sidecar/, inlay_meta/). Their entry names contain a slash,
        // which upstream RisuAI's import treats as a path under assets/ and
        // fails with ENOENT. The export becomes lossy on inlay images but
        // imports cleanly into upstream.
        const target = req.query.target === 'upstream' ? 'upstream' : 'nodeonly';
        // ?mode=settings drops characters, chats and inlay images — see
        // buildSettingsOnlyPlan above. &moduleAssets=0 additionally leaves out
        // asset-pack module images, which is where the bulk usually lives.
        const settingsOnly = req.query.mode === 'settings';
        const includeModuleAssets = req.query.moduleAssets !== '0';
        // Flush any pending patches to ensure export includes latest data
        await queueStorageOperation(flushPendingDb);

        // Settings-only re-encodes a trimmed DB up front: its byte length is
        // needed for content-length, and the trimmed object drives the asset
        // filter below. Safe to hold in memory — with characters gone this is
        // orders of magnitude smaller than the live blob.
        let settingsDbValue = null;
        let settingsAssetNames = null;
        let exportDbObject = null;
        if (settingsOnly) {
            const plan = await buildSettingsOnlyPlan({ includeModuleAssets });
            if (!plan) {
                res.status(500).json({ error: 'database.bin missing' });
                return;
            }
            settingsDbValue = plan.dbValue;
            settingsAssetNames = plan.keepNames;
            exportDbObject = plan.trimmed;
        }

        let upstreamExternalEntries = [];
        let exportDbValue = settingsOnly ? settingsDbValue : await buildFullExportDbValue();
        if (target === 'upstream') {
            if (!exportDbObject) {
                const raw = exportDbValue;
                if (!raw) throw new Error('database.bin missing');
                exportDbObject = normalizeJSON(await decodeRisuSave(raw));
            }
            const occupiedNames = kvListWithSizes('assets/').map((entry) => path.basename(entry.key));
            const upstreamPlan = await materializeExternalAssetsForUpstream(exportDbObject, occupiedNames);
            upstreamExternalEntries = upstreamPlan.entries;
            exportDbValue = upstreamPlan.dbValue;
        }

        // Inlay images only ever attach to chat messages, so a settings-only
        // export skips those namespaces for the same reason upstream does.
        const skipInlay = settingsOnly || target === 'upstream';
        const inlayFiles = skipInlay ? [] : await listInlayFiles();
        const inlayEntries = await Promise.all(inlayFiles.map(async (entry) => {
            const stat = await fs.stat(entry.filePath);
            return {
                kind: 'file',
                sourcePath: entry.filePath,
                backupName: `inlay/${entry.id}.${entry.ext}`,
                sortKey: `inlay/${entry.id}`,
                size: stat.size,
            };
        }));
        const sidecarEntries = await Promise.all(inlayFiles.map(async (entry) => {
            const sidecarPath = getInlaySidecarPath(entry.id);
            try {
                const stat = await fs.stat(sidecarPath);
                return {
                    kind: 'sidecar',
                    sourcePath: sidecarPath,
                    backupName: `inlay_sidecar/${entry.id}`,
                    sortKey: `inlay_sidecar/${entry.id}`,
                    size: stat.size,
                };
            } catch {
                return null;
            }
        }));
        const inlayMetaEntries = skipInlay ? [] : kvListWithSizes('inlay_meta/').map((entry) => ({
            kind: 'kv',
            key: entry.key,
            backupName: entry.key,
            sortKey: entry.key,
            size: entry.size,
        }));
        const externalManifestBuffer = target === 'nodeonly' && externalAssetManifestStore.statsSync().count > 0
            ? externalAssetManifestStore.exportBufferSync()
            : null;
        const namespacedEntries = [
            ...(externalManifestBuffer
                ? [{
                    kind: 'buffer',
                    buffer: externalManifestBuffer,
                    backupName: EXTERNAL_ASSET_BACKUP_NAME,
                    sortKey: EXTERNAL_ASSET_MANIFEST_KEY,
                    size: externalManifestBuffer.length,
                }]
                : []),
            ...upstreamExternalEntries,
            ...kvListWithSizes('assets/')
                // Settings-only keeps just the assets the trimmed DB still
                // points at — persona icons, theme background, notification
                // sounds, module assets. Character art falls out here, which is
                // what actually shrinks the file.
                .filter((entry) => !settingsAssetNames || settingsAssetNames.has(path.basename(entry.key)))
                .map((entry) => ({
                    kind: 'kv',
                    key: entry.key,
                    backupName: path.basename(entry.key),
                    sortKey: entry.key,
                    size: entry.size,
                })),
            // Cold storage holds character payloads only — nothing left to carry
            // once characters are stripped.
            ...(settingsOnly ? [] : listColdStorageBackupEntries()),
            ...inlayMetaEntries,
            ...inlayEntries,
            ...sidecarEntries.filter(Boolean),
        ].sort((a, b) => a.sortKey.localeCompare(b.sortKey));
        const dbSize = exportDbValue ? exportDbValue.length : 0;
        for (const entry of namespacedEntries) encodeBackupEntryHeader(entry.backupName, entry.size);
        if (dbSize) encodeBackupEntryHeader('database.risudat', dbSize);
        const totalBytes = namespacedEntries.reduce((sum, entry) => {
            return sum + 8 + Buffer.byteLength(entry.backupName, 'utf-8') + entry.size;
        }, 0) + (dbSize ? 8 + Buffer.byteLength('database.risudat', 'utf-8') + dbSize : 0);

        // Settings-only files get their own name — they are kept around and
        // reused across instances, so they have to be tellable apart from a full
        // backup months later.
        const filenameBase = settingsOnly ? 'risu-settings' : 'risu-backup';
        const filenameSuffix = settingsOnly ? '' : target === 'upstream' ? '-upstream' : '';
        res.setHeader('content-type', 'application/octet-stream');
        res.setHeader('content-disposition', `attachment; filename="${filenameBase}-${Date.now()}${filenameSuffix}.bin"`);
        res.setHeader('content-length', totalBytes);
        res.setHeader('x-risu-backup-assets', namespacedEntries.length);

        function waitForDrain() {
            if (closed || res.destroyed || res.writableEnded) return Promise.resolve();
            return new Promise(resolve => {
                let settled = false;
                const timeout = setTimeout(() => {
                    closed = true;
                    // Close without an error argument; removing the temporary
                    // error listener before destroy(error) emits asynchronously
                    // could otherwise surface an unhandled stream error.
                    res.destroy();
                    done();
                }, 30_000);
                function done() {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timeout);
                    res.removeListener('drain', done);
                    res.removeListener('close', done);
                    res.removeListener('error', done);
                    if (res.destroyed || res.writableEnded) closed = true;
                    resolve();
                }
                res.once('drain', done);
                res.once('close', done);
                res.once('error', done);
            });
        }

        async function writeResponseChunk(chunk) {
            if (closed) return false;
            const ok = res.write(chunk);
            if (!ok) await waitForDrain();
            return !closed;
        }

        async function writeResponseEntry(name, value) {
            if (!await writeResponseChunk(encodeBackupEntryHeader(name, value.length))) return false;
            return await writeResponseChunk(value);
        }

        for (const entry of namespacedEntries) {
            if (closed) break;
            let externalRuntime = null;
            const value = entry.kind === 'kv'
                ? kvGet(entry.key)
                : entry.kind === 'external'
                    ? await (async () => {
                        externalRuntime = await getExternalAssetRuntime();
                        return await externalRuntime.service.read(entry.uri);
                    })()
                    : entry.kind === 'buffer'
                        ? entry.buffer
                        : await fs.readFile(entry.sourcePath);
            if (!value) throw new Error(`Backup entry disappeared during export: ${entry.backupName}`);
            try {
                if (!await writeResponseEntry(entry.backupName, value)) break;
            } finally {
                // Export is intentionally streaming. Do not let sequential
                // downloads accumulate in the bounded render cache either.
                if (externalRuntime) externalRuntime.service.cache.delete(entry.uri);
            }
        }

        if (!closed && dbSize) {
            const dbValue = exportDbValue;
            if (dbValue) {
                await writeResponseEntry('database.risudat', dbValue);
            }
        }
        if (!closed) res.end();
    } catch (error) {
        next(error);
    } finally {
        endExclusiveStorage(storageReason);
    }
});

// ─── Proton Drive share links ───────────────────────────────────────────────
// Fetches and decrypts a public share server side so a pasted link imports
// without the user downloading anything. The module is a prebuilt ESM bundle
// (server/node/vendor/protonShare.mjs) because @protontech/crypto ships TS
// source only; see server/node/proton/build.md. Loaded lazily so its polyfill,
// which patches global prototypes, only lands if the feature is used.
let protonShareModule = null;
async function loadProtonShare() {
    if (!protonShareModule) {
        protonShareModule = await import('./vendor/protonShare.mjs');
    }
    return protonShareModule;
}

function protonErrorStatus(error) {
    // -1 = the link never looked like a share link, 2501 = Proton has no such
    // link, 2026 = the owner put a password on it. Anything else is upstream.
    if (error?.code === -1) return 400;
    if (error?.code === 2501) return 404;
    if (error?.code === 2026) return 401;
    return 502;
}

// A folder path is the chain of folder link ids from the shared folder down.
// Proton ids are base64url-ish; anything else never came from a listing.
function readProtonPath(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 32) return null;
    const out = [];
    for (const id of value) {
        if (typeof id !== 'string' || !/^[A-Za-z0-9_=-]{1,200}$/.test(id)) return null;
        out.push(id);
    }
    return out;
}

app.post('/api/import/proton/inspect', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    const folderPath = readProtonPath(req.body?.path);
    if (!folderPath) return res.status(400).json({ error: 'Invalid folder path' });
    try {
        const { inspectProtonShare } = await loadProtonShare();
        const info = await inspectProtonShare(String(req.body?.url ?? ''), String(req.body?.password ?? ''), folderPath);
        res.json(info);
    } catch (error) {
        if (error?.name === 'ProtonShareError') {
            logger.warn('[Proton] inspect failed:', error.message);
            return res.status(protonErrorStatus(error)).json({ error: error.message });
        }
        next(error);
    }
});

// PROTON-STREAM (2026-11-23): only random .part files created by this feature
// are cleaned at startup. The active server owns this directory exclusively.
const protonImportTmpDir = path.join(savePath, 'import-tmp');
mkdirSync(protonImportTmpDir, { recursive: true });
for (const name of readdirSync(protonImportTmpDir)) {
    if (/^[a-f0-9-]{36}\.part$/.test(name)) {
        try { unlinkSync(path.join(protonImportTmpDir, name)); } catch (error) {
            logger.warn('[Proton] temporary file cleanup failed:', error?.message ?? error);
        }
    }
}
const protonWholeFileError = '이 파일은 서버에서 나눠 처리할 수 없고 1GB를 넘어 브라우저로 보낼 수 없습니다.';
function protonImportTempPath() {
    return path.join(protonImportTmpDir, `${require('crypto').randomUUID()}.part`);
}
function protonAbortOnDisconnect(req, res) {
    const controller = new AbortController();
    const stop = () => { if (!res.writableFinished) controller.abort(new StagingStopped()); };
    res.on('close', stop);
    req.on('aborted', stop);
    return { signal: controller.signal, stopped: () => controller.signal.aborted,
        dispose: () => { res.off('close', stop); req.off('aborted', stop); } };
}
async function sendProtonFile(res, filePath, size) {
    const { pipeline } = require('stream/promises');
    res.locals.skipCompression = true;
    res.setHeader('content-type', 'application/octet-stream');
    res.setHeader('content-encoding', 'identity');
    res.setHeader('content-length', String(size));
    await pipeline(require('fs').createReadStream(filePath), res);
}

app.post('/api/import/proton/download', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    const filePath = protonImportTempPath();
    const client = protonAbortOnDisconnect(req, res);
    try {
        const { downloadProtonShareToFile } = await loadProtonShare();
        const folderPath = readProtonPath(req.body?.path);
        if (!folderPath) return res.status(400).json({ error: 'Invalid folder path' });
        const file = await downloadProtonShareToFile(String(req.body?.url ?? ''), {
            linkId: req.body?.linkId ? String(req.body.linkId) : undefined,
            path: folderPath,
            customPassword: String(req.body?.password ?? ''),
        }, filePath, { signal: client.signal });
        // The name comes from the share, so never let it steer a path or a
        // header; strip separators and send it percent-encoded.
        const safeName = path.basename(String(file.name)).replace(/[\r\n"\\]/g, '_');
        if (refuseWholeFile(file.size, null)) return res.status(413).json({ error: protonWholeFileError });
        res.setHeader('x-proton-filename', encodeURIComponent(safeName));
        await sendProtonFile(res, filePath, file.size);
    } catch (error) {
        if (client.stopped()) return;
        if (error?.name === 'ProtonShareError') {
            logger.warn('[Proton] download failed:', error.message);
            return res.status(protonErrorStatus(error)).json({ error: error.message });
        }
        next(error);
    } finally {
        client.dispose();
        await fs.unlink(filePath).catch(() => {});
    }
});

// One asset of a staged import, stored where the browser's saveAsset would
// have put it: the external store when it is on (as /api/external-assets/write),
// else, or when that write fails, the internal KV (as /api/write). Returns
// what saveAsset would have returned. Journaled under the client's import id,
// so a cancelled or failed import takes back what only it created.
async function writeStagedAsset(key, binary, importId) {
    const runtime = await getExternalAssetRuntime();
    if (runtime.config.enabled) {
        try {
            const { contentType } = resolveAssetPayload(key, binary);
            const uri = makeExternalAssetUri(runtime.config.activeProvider, sha256Hex(binary));
            const written = await importAssetJournal.withKeyLock(uri, async () => {
                const result = await runtime.service.writeDirect({
                    providerId: runtime.config.activeProvider,
                    data: binary,
                    mimeType: contentType,
                    assetName: path.basename(key),
                });
                importAssetJournal.recordWrite(result.uri, importId, result.created === true);
                return result;
            });
            return written.uri;
        } catch (error) {
            logger.warn('[ImportStaging] external write failed; storing internally:', error?.message ?? error);
        }
    }
    await queueMutableStorageOperation(async () => {
        const created = importId ? !kvExists(key) : false;
        kvSet(key, binary);
        importAssetJournal.recordWrite(key, importId, created);
    });
    return key;
}

// The download above, unpacked here (import-staging.cjs): the browser gets
// the file with every asset already stored and replaced by a stub, so a phone
// on mobile data receives the card, not the pictures. A file this cannot
// unpack, or storage that is locked, comes whole, exactly as from /download.
// The x-proton-staged header carries the stubs' nonce.
app.post('/api/import/proton/stage', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    // Nothing may write while an account import replaces the data.
    if (risuAccountImport.isBlocking()) {
        return res.status(423).json({ error: 'A RisuAI account import is in progress', code: 'ACCOUNT_IMPORT_ACTIVE' });
    }
    const folderPath = readProtonPath(req.body?.path);
    if (!folderPath) return res.status(400).json({ error: 'Invalid folder path' });
    const importId = readImportIdHeader(req, res);
    if (importId === false) return;
    const filePath = protonImportTempPath();
    const client = protonAbortOnDisconnect(req, res);
    try {
        const { downloadProtonShareToFile } = await loadProtonShare();
        const file = await downloadProtonShareToFile(String(req.body?.url ?? ''), {
            linkId: req.body?.linkId ? String(req.body.linkId) : undefined,
            path: folderPath,
            customPassword: String(req.body?.password ?? ''),
        }, filePath, { signal: client.signal });
        const safeName = path.basename(String(file.name)).replace(/[\r\n"\\]/g, '_');
        res.setHeader('x-proton-filename', encodeURIComponent(safeName));
        res.setHeader('x-proton-original-size', String(file.size));

        // The browser gave up (closed the page or its connection): stop storing.
        let staged = null;
        if (!exclusiveStorageReason && !externalAssetMigrationInProgress) {
            const nonce = newStagingNonce();
            try {
                staged = await stageImportFilePath(safeName, filePath, {
                    nonce,
                    writeAsset: (key, data) => writeStagedAsset(key, data, importId),
                    stopped: client.stopped,
                });
                if (staged) staged.nonce = nonce;
            } catch (error) {
                if (error instanceof StagingStopped) return;
                // The whole file still imports; what was stored is what that
                // import stores too (the same content, the same objects).
                logger.warn(`[ImportStaging] ${safeName} sent whole:`, error?.message ?? error);
                staged = null;
            }
        }
        if (client.stopped()) return;
        res.setHeader('content-type', 'application/octet-stream');
        if (staged) {
            logger.info(`[ImportStaging] ${safeName}:${staged.assets} assets (${staged.assetBytes} bytes) stored, ${staged.data.length} bytes sent`);
            // Card text compresses well; this response may be gzipped.
            res.setHeader('x-proton-staged', staged.nonce);
            res.setHeader('x-proton-staged-assets', String(staged.assets));
            return res.end(staged.data);
        }
        if (refuseWholeFile(file.size, staged)) return res.status(413).json({ error: protonWholeFileError });
        await sendProtonFile(res, filePath, file.size);
    } catch (error) {
        if (client.stopped()) return;
        if (error?.name === 'ProtonShareError') {
            logger.warn('[Proton] download failed:', error.message);
            return res.status(protonErrorStatus(error)).json({ error: error.message });
        }
        next(error);
    } finally {
        client.dispose();
        await fs.unlink(filePath).catch(() => {});
    }
});

// Previews for the folder browser. Best effort by design: a thumbnail that
// fails is left out, and a failed request answers with an empty list so the
// browser falls back to file-type icons instead of showing an error.
app.post('/api/import/proton/thumbnails', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    const folderPath = readProtonPath(req.body?.path);
    const linkIds = readProtonPath(req.body?.linkIds);
    if (!folderPath || !linkIds || linkIds.length === 0) {
        return res.status(400).json({ error: 'Invalid thumbnail request' });
    }
    try {
        const { fetchProtonThumbnails } = await loadProtonShare();
        const thumbnails = await fetchProtonThumbnails(String(req.body?.url ?? ''), {
            linkIds,
            path: folderPath,
            customPassword: String(req.body?.password ?? ''),
        });
        res.set('Cache-Control', 'no-store').json({
            thumbnails: thumbnails.map((thumbnail) => ({
                linkId: thumbnail.linkId,
                mediaType: thumbnail.mediaType,
                data: Buffer.from(thumbnail.bytes).toString('base64'),
            })),
        });
    } catch (error) {
        logger.warn('[Proton] thumbnails failed:', error?.message ?? error);
        res.set('Cache-Control', 'no-store').json({ thumbnails: [] });
    }
});

// ─── Download folder watch (auto-import) ────────────────────────────────────
app.get('/api/import/watch-downloads', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }

    const extList = (req.query.extensions || 'charx,png,json,risum,risup,lorebook').split(',');
    const extSet = new Set(extList.map(e => e.toLowerCase()));
    const downloadsDir = path.join(os.homedir(), 'Downloads');

    if (!existsSync(downloadsDir)) {
        return res.status(404).json({ error: 'Downloads folder not found' });
    }

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
    });
    res.write('data: {"status":"watching"}\n\n');

    const existing = new Set();
    try {
        for (const f of readdirSync(downloadsDir)) existing.add(f);
    } catch {}

    const pending = new Map();
    let closed = false;

    const poll = setInterval(() => {
        if (closed) return;
        let entries;
        try { entries = readdirSync(downloadsDir); } catch { return; }

        for (const filename of entries) {
            if (existing.has(filename)) continue;
            if (filename.endsWith('.crdownload') || filename.endsWith('.tmp') || filename.endsWith('.part')) continue;

            const dot = filename.lastIndexOf('.');
            if (dot < 0) continue;
            const ext = filename.slice(dot + 1).toLowerCase();
            if (!extSet.has(ext)) continue;

            const filePath = path.join(downloadsDir, filename);
            let size;
            try { size = statSync(filePath).size; } catch { continue; }
            if (size === 0) continue;

            const prev = pending.get(filename);
            if (!prev) {
                pending.set(filename, { size, stable: 0 });
            } else if (size === prev.size) {
                prev.stable++;
                if (prev.stable >= 2) {
                    try {
                        const buf = readFileSync(filePath);
                        const b64 = buf.toString('base64');
                        res.write(`data: ${JSON.stringify({ filename, data: b64 })}\n\n`);
                    } catch (e) {
                        logger.error('[WatchDownloads] read failed:', e.message);
                    }
                    existing.add(filename);
                    pending.delete(filename);
                }
            } else {
                prev.size = size;
                prev.stable = 0;
            }
        }
    }, 1000);

    const timeout = setTimeout(() => {
        cleanup();
        try { res.write('data: {"done":true}\n\n'); res.end(); } catch {}
    }, 300000);

    function cleanup() {
        closed = true;
        clearInterval(poll);
        clearTimeout(timeout);
    }

    req.on('close', cleanup);
});

// Pre-flight check: auth + size + disk space before client starts uploading
app.post('/api/backup/import/prepare', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    if (!checkActiveSession(req, res)) return;
    try {
        if (importInProgress) {
            res.status(409).json({ error: 'Another import is already in progress' });
            return;
        }

        const size = Number(req.body?.size ?? 0);
        if (BACKUP_IMPORT_MAX_BYTES > 0 && size > BACKUP_IMPORT_MAX_BYTES) {
            res.status(413).json({ error: `Backup exceeds max allowed size (${BACKUP_IMPORT_MAX_BYTES} bytes)` });
            return;
        }

        if (size > 0) {
            const disk = await checkDiskSpace(size * BACKUP_DISK_HEADROOM);
            if (!disk.ok) {
                res.status(507).json({
                    error: 'Insufficient disk space',
                    available: disk.available,
                    required: size * BACKUP_DISK_HEADROOM,
                });
                return;
            }
        }

        res.json({ ok: true });
    } catch (error) {
        next(error);
    }
});

app.post('/api/backup/import', async (req, res, next) => {
    if(!await checkAuth(req, res)){ return; }
    if (!checkActiveSession(req, res)) return;

    if (importInProgress) {
        res.status(409).json({ error: 'Another import is already in progress' });
        return;
    }
    if (!await acquireExclusiveStorage('backup import')) {
        res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
        return;
    }
    importInProgress = true;

    // Disable timeouts for large backup uploads. Keep the server reference:
    // when the upload is cut off (client abort, rejection mid-stream) the
    // finally block runs after req.socket was detached, and reading
    // req.socket.server there threw and took the whole process down.
    const httpServer = req.socket.server;
    const prevRequestTimeout = httpServer?.requestTimeout;
    req.socket.setTimeout(0);
    req.socket.setKeepAlive(true);
    if (httpServer) httpServer.requestTimeout = 0;

    // NDJSON streaming keeps the response socket alive during long
    // post-upload work (WAL checkpoint, cold-storage migration). Without it
    // a reverse proxy in front of the server can hit its response timeout
    // and bounce the request back to the client as 502 Bad Gateway.
    const wantsNdjson = String(req.headers['accept'] ?? '').includes('application/x-ndjson');
    let heartbeatTimer = null;
    const uploadIdleWatchdog = installUploadIdleWatchdog(req);

    try {
        const contentType = String(req.headers['content-type'] ?? '');
        if (contentType && !contentType.includes('application/x-risu-backup') && !contentType.includes('application/octet-stream')) {
            res.status(415).json({ error: 'Unsupported backup content-type' });
            return;
        }

        const contentLength = Number(req.headers['content-length'] ?? '0');
        if (BACKUP_IMPORT_MAX_BYTES > 0 && Number.isFinite(contentLength) && contentLength > BACKUP_IMPORT_MAX_BYTES) {
            res.status(413).json({ error: `Backup exceeds max allowed size (${BACKUP_IMPORT_MAX_BYTES} bytes)` });
            return;
        }

        if (wantsNdjson) {
            res.setHeader('content-type', 'application/x-ndjson');
            res.setHeader('cache-control', 'no-cache, no-transform');
            // Disable nginx response buffering so progress events flush immediately.
            res.setHeader('x-accel-buffering', 'no');
            res.flushHeaders();

            // Periodic keepalive — covers the post-stream phase (commit,
            // inlay dir swap, cold storage migration) where onProgress is silent.
            heartbeatTimer = setInterval(() => {
                if (!res.writableEnded) res.write('{"type":"heartbeat"}\n');
            }, BACKUP_NDJSON_HEARTBEAT_MS);

            let lastProgressWrite = 0;
            const totalBytes = Number.isFinite(contentLength) ? contentLength : 0;
            const result = await importBackupFromSource(req, {
                maxBytes: BACKUP_IMPORT_MAX_BYTES,
                totalBytes,
                onProgress: (received, total) => {
                    const now = Date.now();
                    if (now - lastProgressWrite < 200) return;
                    lastProgressWrite = now;
                    res.write(JSON.stringify({ type: 'progress', bytes: received, totalBytes: total }) + '\n');
                },
                onChunk: uploadIdleWatchdog.refresh,
            });
            res.write(JSON.stringify({
                type: 'done',
                ok: true,
                assetsRestored: result.assetsRestored,
                coldStorageFailed: result.coldStorageFailed,
                externalAssets: result.externalAssets,
                pluginStorageColdFailed: result.pluginStorageColdFailed,
            }) + '\n');
            res.end();
        } else {
            const result = await importBackupFromSource(req, {
                maxBytes: BACKUP_IMPORT_MAX_BYTES,
                onChunk: uploadIdleWatchdog.refresh,
            });
            res.json({
                ok: true,
                assetsRestored: result.assetsRestored,
                coldStorageFailed: result.coldStorageFailed,
                externalAssets: result.externalAssets,
                pluginStorageColdFailed: result.pluginStorageColdFailed,
            });
        }
    } catch (error) {
        if (wantsNdjson && res.headersSent) {
            try {
                res.write(JSON.stringify({ type: 'error', message: error?.message || 'backup import failed', code: error?.code }) + '\n');
                res.end();
            } catch (_) {}
        } else {
            next(error);
        }
    } finally {
        uploadIdleWatchdog.clear();
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        importInProgress = false;
        endExclusiveStorage('backup import');
        if (httpServer && prevRequestTimeout !== undefined) {
            httpServer.requestTimeout = prevRequestTimeout;
        }
    }
});

// ── RisuAI account import ───────────────────────────────────────────────────
// Downloads a risuai.xyz account (database, assets, cold storage) to a staging
// folder, then applies it through importBackupFromSource. Logic lives in
// risu-account-import.cjs; while an import is started, checkActiveSession
// refuses every data write. POCKETRISU_RISU_ACCOUNT_URL points tests at a fake
// account server and POCKETRISU_RISU_ACCOUNT_GAP_MS shortens the pause between
// account requests there.
const { createRisuAccountImport, AccountImportError } = require('./risu-account-import.cjs');
const accountRequestGapMs = Number(process.env.POCKETRISU_RISU_ACCOUNT_GAP_MS);
const risuAccountImport = createRisuAccountImport({
    baseUrl: process.env.POCKETRISU_RISU_ACCOUNT_URL || undefined,
    requestGapMs: process.env.POCKETRISU_RISU_ACCOUNT_GAP_MS && Number.isFinite(accountRequestGapMs) && accountRequestGapMs >= 0 ? accountRequestGapMs : undefined,
    stagingDir: path.join(savePath, 'account_import_staging'),
    logger,
    decodeRisuSave,
    encodeRisuSaveLegacy: encodeRisuSaveLegacyBuffer,
    checkDiskSpace,
    applyEntries: applyRisuAccountEntries,
});

async function applyRisuAccountEntries(entries, { totalBytes, onProgress }) {
    if (importInProgress) {
        throw new AccountImportError('Another import is already in progress', 'ACCOUNT_IMPORT_BUSY', 409);
    }
    // Writes accepted before the import started may still wait in the
    // storage queue; they run before the swap, not after it. New ones are
    // refused while the import blocks.
    const storageReason = 'RisuAI account import';
    if (!await acquireExclusiveStorage(storageReason)) {
        throw new AccountImportError(`Storage is already locked for ${exclusiveStorageReason}`, 'ACCOUNT_IMPORT_BUSY', 409);
    }
    importInProgress = true;
    try {
        const disk = await checkDiskSpace(totalBytes * BACKUP_DISK_HEADROOM);
        if (!disk.ok) {
            throw new AccountImportError('Not enough free disk space to apply the import', 'ACCOUNT_DISK_FULL', 507);
        }
        try {
            return await importBackupFromSource(entries, { totalBytes, onProgress });
        } finally {
            // Every page loaded before the swap holds the old data in memory.
            // Also after a failure, which may come after the new data was
            // committed (inlay folder swap).
            sessionLock.revokeAll();
        }
    } finally {
        importInProgress = false;
        endExclusiveStorage(storageReason);
    }
}

function sendAccountImportError(res, error, next) {
    if (error?.code && typeof error.status === 'number') {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
    }
    next(error);
}

app.get('/api/risu-account/config', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    res.json(risuAccountImport.config());
});

app.get('/api/risu-account/status', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    try {
        res.json(await risuAccountImport.status());
    } catch (error) {
        next(error);
    }
});

app.post('/api/risu-account/prepare', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    if (!checkActiveSession(req, res, { allowDuringAccountImport: true })) return;
    try {
        // Reads the account database in the background; the client polls
        // status for the summary (or the error).
        risuAccountImport.prepare({ token: req.body?.token, id: req.body?.id });
        res.json({ ok: true });
    } catch (error) {
        sendAccountImportError(res, error, next);
    }
});

// The first call starts the import: from then on PocketRisu is blocked until
// it is applied or cancelled.
app.post('/api/risu-account/download', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    if (!checkActiveSession(req, res, { allowDuringAccountImport: true })) return;
    try {
        res.json(risuAccountImport.startDownload());
    } catch (error) {
        sendAccountImportError(res, error, next);
    }
});

app.post('/api/risu-account/cancel', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    if (!checkActiveSession(req, res, { allowDuringAccountImport: true })) return;
    try {
        await risuAccountImport.cancel();
        res.json({ ok: true });
    } catch (error) {
        sendAccountImportError(res, error, next);
    }
});

// Applies a download with missing items once the user accepts them (one
// without missing items applies by itself). Runs in the background.
app.post('/api/risu-account/apply', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    if (!checkActiveSession(req, res, { allowDuringAccountImport: true })) return;
    try {
        res.json(risuAccountImport.startApply());
    } catch (error) {
        sendAccountImportError(res, error, next);
    }
});

// ── Server-side backup endpoints ────────────────────────────────────────────

// Save current data as a .bin backup file on the server
app.post('/api/backup/server/save', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    if (!checkActiveSession(req, res)) return;
    if (externalAssetMigrationInProgress || importInProgress) {
        return res.status(409).json({ error: 'Server backup is unavailable during migration/import' });
    }
    const storageReason = 'server backup';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    let closed = req.destroyed || res.destroyed || res.writableEnded;
    res.once('close', () => { closed = true; });
    try {
        await queueStorageOperation(flushPendingDb);

        // Pre-flight disk check — bail before streaming if the target dir
        // can't fit the backup. Avoids wasted minutes + half-written tmp files.
        try {
            const estimate = await estimateServerBackupSize();
            const required = Math.ceil(estimate * 1.05); // 5% safety margin
            const sf = await fs.statfs(backupsDir);
            const free = sf.bsize * sf.bavail;
            if (estimate > 0 && free < required) {
                return res.status(400).json({
                    error: `Insufficient disk space (need ~${(required / 1024 / 1024).toFixed(0)} MB, free ${(free / 1024 / 1024).toFixed(0)} MB)`,
                    code: 'insufficient_space',
                    required,
                    free,
                });
            }
        } catch (e) {
            // Non-fatal: log and proceed. statfs may be unavailable, in which
            // case the streaming fallback path below still fails gracefully.
            console.warn('[Backup] pre-flight disk check failed:', e?.message || e);
        }

        const inlayFiles = await listInlayFiles();
        const inlayEntries = await Promise.all(inlayFiles.map(async (entry) => {
            const stat = await fs.stat(entry.filePath);
            return { kind: 'file', sourcePath: entry.filePath, backupName: `inlay/${entry.id}.${entry.ext}`, size: stat.size };
        }));
        const sidecarEntries = (await Promise.all(inlayFiles.map(async (entry) => {
            const sidecarPath = getInlaySidecarPath(entry.id);
            try {
                const stat = await fs.stat(sidecarPath);
                return { kind: 'sidecar', sourcePath: sidecarPath, backupName: `inlay_sidecar/${entry.id}`, size: stat.size };
            } catch { return null; }
        }))).filter(Boolean);

        const externalManifestBuffer = externalAssetManifestStore.statsSync().count > 0
            ? externalAssetManifestStore.exportBufferSync()
            : null;
        const namespacedEntries = [
            ...(externalManifestBuffer
                ? [{ kind: 'buffer', buffer: externalManifestBuffer, backupName: EXTERNAL_ASSET_BACKUP_NAME, size: externalManifestBuffer.length }]
                : []),
            ...kvListWithSizes('assets/').map((e) => ({ kind: 'kv', key: e.key, backupName: path.basename(e.key), size: e.size })),
            ...listColdStorageBackupEntries(),
            ...kvListWithSizes('inlay_meta/').map((e) => ({ kind: 'kv', key: e.key, backupName: e.key, size: e.size })),
            ...inlayEntries,
            ...sidecarEntries,
        ];
        for (const entry of namespacedEntries) encodeBackupEntryHeader(entry.backupName, entry.size);
        const liveDbSize = kvSize('database/database.bin');
        if (liveDbSize) encodeBackupEntryHeader('database.risudat', liveDbSize);

        const totalEntries = namespacedEntries.length + 1; // +1 for database
        const totalBytes = namespacedEntries.reduce((sum, e) => sum + e.size, 0);

        // Stream progress as NDJSON
        res.setHeader('content-type', 'application/x-ndjson');
        res.flushHeaders();

        const filename = `risu-backup-${Date.now()}.bin`;
        const finalPath = path.join(backupsDir, filename);
        const tmpPath = finalPath + '.tmp';
        const { createWriteStream: createFsWriteStream } = require('fs');
        const writeStream = createFsWriteStream(tmpPath);

        let writeComplete = false;

        try {
            await new Promise((resolve, reject) => {
                writeStream.on('error', reject);

                (async () => {
                    let written = 0;
                    let bytesWritten = 0;
                    for (const entry of namespacedEntries) {
                        if (closed) break;
                        const value = entry.kind === 'kv'
                            ? kvGet(entry.key)
                            : entry.kind === 'buffer'
                                ? entry.buffer
                                : await fs.readFile(entry.sourcePath);
                        if (value) {
                            const ok = writeStream.write(encodeBackupEntry(entry.backupName, value));
                            if (!ok) await new Promise(r => writeStream.once('drain', r));
                            bytesWritten += value.length;
                        }
                        written++;
                        if (written % 50 === 0 || written === namespacedEntries.length) {
                            res.write(JSON.stringify({ type: 'progress', current: written, total: totalEntries, bytes: bytesWritten, totalBytes }) + '\n');
                        }
                    }
                    if (closed) throw new Error('Client disconnected during backup save');
                    // Same reassembly as /api/backup/export — plugin storage
                    // rides inside database.risudat, not as kv entries.
                    const dbValue = await buildFullExportDbValue();
                    if (dbValue) {
                        const ok = writeStream.write(encodeBackupEntry('database.risudat', dbValue));
                        if (!ok) await new Promise(r => writeStream.once('drain', r));
                        bytesWritten += dbValue.length;
                    }
                    res.write(JSON.stringify({ type: 'progress', current: totalEntries, total: totalEntries, bytes: bytesWritten, totalBytes }) + '\n');
                    writeStream.end(resolve);
                })().catch(reject);
            });

            // Atomic rename: only expose the file after successful write
            await fs.rename(tmpPath, finalPath);
            writeComplete = true;

            const stat = await fs.stat(finalPath);
            console.log(`[Server Backup] Saved: ${filename} (${(stat.size / 1024 / 1024).toFixed(1)} MB)`);
            res.write(JSON.stringify({ type: 'done', ok: true, filename, size: stat.size, dir: backupsDir }) + '\n');
            res.end();
        } catch (innerError) {
            // Clean up incomplete temp file
            if (!writeComplete) {
                await fs.unlink(tmpPath).catch(() => {});
            }
            throw innerError;
        }
    } catch (error) {
        if (!res.headersSent) {
            next(error);
        } else {
            res.write(JSON.stringify({ type: 'error', message: error.message }) + '\n');
            res.end();
        }
    } finally {
        endExclusiveStorage(storageReason);
    }
});

// List backup files on the server
app.get('/api/backup/server/list', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    try {
        let entries;
        try {
            entries = await fs.readdir(backupsDir, { withFileTypes: true });
        } catch {
            res.json({ backups: [] });
            return;
        }
        const backups = [];
        for (const entry of entries) {
            if (!entry.isFile() || !BACKUP_FILENAME_REGEX.test(entry.name)) continue;
            const stat = await fs.stat(path.join(backupsDir, entry.name));
            const tsMatch = entry.name.match(/^risu-backup-(\d+)\.bin$/);
            backups.push({
                filename: entry.name,
                size: stat.size,
                createdAt: tsMatch ? Number(tsMatch[1]) : stat.mtimeMs,
            });
        }
        backups.sort((a, b) => b.createdAt - a.createdAt);
        res.json({ backups });
    } catch (error) {
        next(error);
    }
});

// Restore from a server backup file
app.post('/api/backup/server/restore', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    if (!checkActiveSession(req, res)) return;

    if (importInProgress) {
        res.status(409).json({ error: 'Another import is already in progress' });
        return;
    }
    if (!await acquireExclusiveStorage('backup restore')) {
        res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
        return;
    }
    importInProgress = true;

    try {
        const filename = req.body?.filename;
        if (!filename || !BACKUP_FILENAME_REGEX.test(filename)) {
            res.status(400).json({ error: 'Invalid backup filename' });
            return;
        }
        const filePath = path.join(backupsDir, filename);
        let fileStat;
        try {
            fileStat = await fs.stat(filePath);
        } catch {
            res.status(404).json({ error: 'Backup file not found' });
            return;
        }

        const disk = await checkDiskSpace(fileStat.size * BACKUP_DISK_HEADROOM);
        if (!disk.ok) {
            res.status(507).json({
                error: 'Insufficient disk space',
                available: disk.available,
                required: fileStat.size * BACKUP_DISK_HEADROOM,
            });
            return;
        }

        res.setHeader('content-type', 'application/x-ndjson');
        res.flushHeaders();

        let lastProgressWrite = 0;
        const { createReadStream } = require('fs');
        const stream = createReadStream(filePath, { highWaterMark: 256 * 1024 });
        const result = await importBackupFromSource(stream, {
            totalBytes: fileStat.size,
            onProgress: (received, total) => {
                const now = Date.now();
                if (now - lastProgressWrite < 200) return;
                lastProgressWrite = now;
                res.write(JSON.stringify({ type: 'progress', bytes: received, totalBytes: total }) + '\n');
            },
        });
        res.write(JSON.stringify({
            type: 'done',
            ok: true,
            assetsRestored: result.assetsRestored,
            coldStorageFailed: result.coldStorageFailed,
            externalAssets: result.externalAssets,
            pluginStorageColdFailed: result.pluginStorageColdFailed,
        }) + '\n');
        res.end();
    } catch (error) {
        if (!res.headersSent) {
            next(error);
        } else {
            res.write(JSON.stringify({ type: 'error', message: error.message }) + '\n');
            res.end();
        }
    } finally {
        importInProgress = false;
        endExclusiveStorage('backup restore');
    }
});

// Delete a server backup file
app.delete('/api/backup/server/:filename', async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    if (!checkActiveSession(req, res)) return;
    try {
        const filename = req.params.filename;
        if (!BACKUP_FILENAME_REGEX.test(filename)) {
            res.status(400).json({ error: 'Invalid backup filename' });
            return;
        }
        const filePath = path.join(backupsDir, filename);
        try {
            await fs.unlink(filePath);
        } catch (err) {
            if (err.code === 'ENOENT') {
                res.status(404).json({ error: 'Backup file not found' });
                return;
            }
            throw err;
        }
        res.json({ ok: true });
    } catch (error) {
        next(error);
    }
});

// Download a server backup file
app.get('/api/backup/server/download/:filename', async (req, res, next) => {
    if (!await checkBackupDownloadAuth(req, res)) { return; }
    try {
        const filename = req.params.filename;
        if (!BACKUP_FILENAME_REGEX.test(filename)) {
            res.status(400).json({ error: 'Invalid backup filename' });
            return;
        }
        const filePath = path.join(backupsDir, filename);
        let stat;
        try {
            stat = await fs.stat(filePath);
        } catch {
            res.status(404).json({ error: 'Backup file not found' });
            return;
        }
        res.setHeader('content-type', 'application/octet-stream');
        res.setHeader('content-disposition', `attachment; filename="${filename}"`);
        res.setHeader('content-length', stat.size);
        const { createReadStream } = require('fs');
        createReadStream(filePath).pipe(res);
    } catch (error) {
        next(error);
    }
});

// ── Chat content endpoints (runtime lazy load) ─────────────────────────────

// Cold storage compatibility: restore data stored in coldstorage/ KV entries
const COLD_STORAGE_HEADER = '\uEF01COLDSTORAGE\uEF01';

function restoreColdStorageCharacter(character) {
    if (!character?.coldstorage) return true;
    const key = character.coldstorage;
    const entry = readColdStorageJsonEntry(key, {
        migrateLegacy: true,
    });
    if (!entry) {
        logger.error(`[ColdStorage] character data not found for key: ${key}`);
        return false;
    }
    try {
        const coldData = entry.coldData;
        if (coldData?.character) {
            Object.assign(character, coldData.character);
            delete character.coldstorage;
            delete character.coldStoragedChats;
        } else {
            logger.error(`[ColdStorage] unexpected character cold data format for key: ${key}`);
            return false;
        }
        return true;
    } catch (err) {
        logger.error(`[ColdStorage] character restore failed for key ${key}:`, err.message);
        return false;
    }
}

function promoteFailedColdStorageStub(char) {
    const coldKey = char.coldstorage;
    // Fill in missing fields with safe defaults matching createBlankChar() in src/ts/characters.ts.
    // SYNC: if createBlankChar() defaults change, update this object to match.
    const defaults = {
        firstMessage: '', desc: '', notes: '', chatFolders: [],
        emotionImages: [], bias: [], viewScreen: 'none', globalLore: [],
        sdData: [
            ['always', 'solo, 1girl'], ['negative', ''],
            ["|character's appearance", ''], ['current situation', ''],
            ["$character's pose", ''], ["$character's emotion", ''],
            ['current location', ''],
        ],
        utilityBot: false, customscript: [], exampleMessage: '',
        creatorNotes: '', systemPrompt: '', postHistoryInstructions: '',
        alternateGreetings: [], tags: [], creator: '', characterVersion: '',
        personality: '', scenario: '',
        firstMsgIndex: -1,
        replaceGlobalNote: '', additionalText: '',
        triggerscript: [
            { comment: '', type: 'manual', conditions: [], effect: [{ type: 'v2Header', code: '', indent: 0 }] },
            { comment: 'New Event', type: 'manual', conditions: [], effect: [] },
        ],
    };
    for (const [key, value] of Object.entries(defaults)) {
        if (char[key] === undefined || char[key] === null) {
            char[key] = value;
        }
    }
    // Force firstMsgIndex to -1 even if stub had 0 — prevents alternateGreetings[0] access on empty array
    char.firstMsgIndex = -1;
    // Ensure chats array is valid
    if (!Array.isArray(char.chats) || char.chats.length === 0) {
        char.chats = [{ message: [], note: '', name: 'Chat 1', localLore: [] }];
    }
    // Leave recovery breadcrumb and remove cold storage markers
    char.desc = `[Cold storage restore failed. Original key: ${coldKey}]\n\n${char.desc || ''}`.trim();
    delete char.coldstorage;
    delete char.coldStoragedChats;
}

function restoreColdStorageCharactersInDb(dbObj) {
    const result = { restored: 0, failed: 0, failedNames: [] };
    if (!Array.isArray(dbObj?.characters)) return result;
    for (let i = 0; i < dbObj.characters.length; i++) {
        const char = dbObj.characters[i];
        if (!char?.coldstorage) continue;
        if (restoreColdStorageCharacter(char)) {
            result.restored++;
        } else {
            result.failed++;
            result.failedNames.push(char.name || `(index ${i})`);
            promoteFailedColdStorageStub(char);
        }
    }
    return result;
}

// Upstream keeps v3 pluginStorage values in cold storage: cad8595a leaves a
// key -> cold id map in pluginCustomStorage._coldplugin, and 68b5d032c
// (v2026.10.210+) a _coldpluginIndex pointer to one index item. Fold both back
// into plain keys so pluginStorage.migrateFromDb moves them into kv (see
// upstream-plugin-storage.cjs). Cold storage KV entries are never deleted.
// What cannot be restored is recorded in nodeOnlyPluginStorageRecovery,
// outside the plugin key space, so a reserved key never reaches a plugin or
// an export to upstream, where it would be read as a live pointer.
const PLUGIN_STORAGE_RECOVERY_KEY = 'nodeOnlyPluginStorageRecovery';

function readColdPluginItem(coldId) {
    try {
        const entry = readColdStorageJsonEntry(coldId, { migrateLegacy: true });
        return entry ? entry.coldData : undefined;
    } catch (err) {
        logger.error(`[ColdStorage] plugin storage item ${coldId} could not be read:`, err.message);
        throw err;
    }
}

function appendPluginStorageRecovery(dbObj, record) {
    const existing = Array.isArray(dbObj[PLUGIN_STORAGE_RECOVERY_KEY]) ? dbObj[PLUGIN_STORAGE_RECOVERY_KEY] : [];
    dbObj[PLUGIN_STORAGE_RECOVERY_KEY] = [...existing, record];
}

function logPluginStorageRestore(action, result) {
    if (result.restored > 0) {
        logger.info(`[ColdStorage] ${action} ${result.restored} plugin storage key(s) from cold storage`);
    }
    if (result.failed > 0) {
        logger.error(`[ColdStorage] ${result.failed} plugin storage item(s) could not be restored; details are kept in ${PLUGIN_STORAGE_RECOVERY_KEY}. Cold storage KV data is preserved.`);
    }
}

function restoreColdPluginStorageInDb(dbObj) {
    const storage = dbObj?.pluginCustomStorage;
    if (!upstreamPluginStorage.hasReservedKeys(storage)) return null;
    const resolved = upstreamPluginStorage.resolveUpstreamPluginStorage(storage, {
        readCold: readColdPluginItem,
        isPresent: (key) => Object.prototype.hasOwnProperty.call(storage, key),
        source: 'database',
    });
    for (const key of upstreamPluginStorage.RESERVED_KEYS) delete storage[key];
    for (const [key, value] of resolved.assign) {
        // defineProperty keeps a "__proto__" key an own property.
        Object.defineProperty(storage, key, { value, enumerable: true, writable: true, configurable: true });
    }
    if (resolved.record) appendPluginStorageRecovery(dbObj, resolved.record);
    return resolved;
}

// Builds that did not know the index layout moved upstream's reserved keys
// into kv as ordinary plugin keys (the pointer string, and _coldplugin
// breadcrumbs). Resolve them the same way, once: the values already in kv are
// live and win over the cold copies.
function recoverLeakedPluginStorageKeys(dbObj) {
    const leaked = {};
    for (const key of upstreamPluginStorage.RESERVED_KEYS) {
        let value = null;
        try {
            value = pluginStorage.get(key);
        } catch (err) {
            logger.error(`[PluginStorage] Reserved key "${key}" in kv could not be read:`, err.message);
        }
        if (value !== null && value !== undefined) leaked[key] = value;
    }
    if (Object.keys(leaked).length === 0) return null;

    createBackupAndRotate({ force: true });
    const present = new Set(pluginStorage.list().map((entry) => entry.key));
    const resolved = upstreamPluginStorage.resolveUpstreamPluginStorage(leaked, {
        readCold: readColdPluginItem,
        isPresent: (key) => present.has(key),
        source: 'leaked-kv',
    });
    sqliteDb.transaction(() => {
        for (const [key, value] of resolved.assign) pluginStorage.set(key, value);
        for (const key of Object.keys(leaked)) pluginStorage.remove(key);
    })();
    if (resolved.record) appendPluginStorageRecovery(dbObj, resolved.record);
    return resolved;
}

function isColdStorageChat(chat) {
    return chat?.message?.[0]?.data?.startsWith(COLD_STORAGE_HEADER);
}

// restoreColdStorageChat mutates its argument. The store hands out private
// copies, so a successful restore is written back: the same in-memory effect
// as the old in-place restore of the stored object (no journal row, no
// persist scheduled; the restored body is simply not on disk yet).
function restoreColdStorageBody(chaId, chatId) {
    if (!chatBodyStore.isColdStorage(chaId, chatId)) return true;
    const chat = chatBodyStore.getChat(chaId, chatId);
    if (!restoreColdStorageChat(chat)) return false;
    chatBodyStore.setChat(chaId, chatId, chat);
    return true;
}

function restoreColdStorageChat(chat) {
    if (!isColdStorageChat(chat)) return true;
    const key = chat.message[0].data.slice(COLD_STORAGE_HEADER.length);
    const entry = readColdStorageJsonEntry(key, {
        migrateLegacy: true,
    });
    if (!entry) {
        logger.error(`[ColdStorage] data not found for key: ${key}`);
        return false;
    }
    try {
        const coldData = entry.coldData;
        if (Array.isArray(coldData)) {
            chat.message = coldData;
        } else if (coldData?.message) {
            chat.message = coldData.message;
            if (coldData.hypaV3Data) chat.hypaV3Data = coldData.hypaV3Data;
            if (coldData.scriptstate) chat.scriptstate = coldData.scriptstate;
            if (coldData.localLore) chat.localLore = coldData.localLore;
        }
        chat.lastDate = Date.now();
        return true;
    } catch (err) {
        logger.error(`[ColdStorage] restore failed for key ${key}:`, err.message);
        return false;
    }
}

// GET /api/chat-content/:chaId/:chatIndex — retrieve full chat from server
// ── Chat delta sync ─────────────────────────────────────────────────────────
// The client may say "I already hold the first N messages, whose prefix
// fingerprint is F" (x-chat-base-count / x-chat-base-fp). When the stored
// chat's first N messages fingerprint to the same F, only the rest crosses
// the wire: a GET returns the chat with message = messages[N:] (response
// header x-chat-delta-base: N), a POST body carries only messages[N:] and is
// spliced onto the stored prefix. Anything that does not verify falls back
// to a full transfer (GET) or a 409 the client answers with a full save
// (POST) — the delta path never guesses. See chatFingerprint.cjs.
function readChatDeltaBase(req) {
    const countHeader = req.headers['x-chat-base-count'];
    const fp = req.headers['x-chat-base-fp'];
    if (typeof countHeader !== 'string' || typeof fp !== 'string' || !fp) return null;
    const count = Number(countHeader);
    if (!Number.isInteger(count) || count < 1) return null;
    return { count, fp };
}

function chatPrefixMatches(chat, base) {
    const messages = Array.isArray(chat?.message) ? chat.message : null;
    if (!messages || base.count > messages.length) return false;
    return prefixFingerprint(messageFingerprints(messages.slice(0, base.count)), base.count) === base.fp;
}

function sendChatContent(req, res, chat) {
    // The body depends on the base headers, so a cached response must never
    // be reused for a request with different ones.
    res.setHeader('Vary', 'x-chat-base-count, x-chat-base-fp');
    res.setHeader('Content-Type', 'application/octet-stream');
    // x-chat-etag always names the whole stored chat, delta or not: it is the
    // x-if-match precondition of the client's next save of this chat.
    res.setHeader('x-chat-etag', computeChatEtag(chat));
    res.setHeader('Cache-Control', 'private, no-store');
    const base = readChatDeltaBase(req);
    // res.send may finish after other requests have encoded: owned bytes.
    let encoded;
    if (base && chatPrefixMatches(chat, base)) {
        res.setHeader('x-chat-delta-base', String(base.count));
        encoded = encodeRisuSaveLegacyBuffer({ ...chat, message: chat.message.slice(base.count) });
    } else {
        encoded = encodeRisuSaveLegacyBuffer(chat);
    }
    res.setHeader('ETag', computeBufferEtag(encoded));
    return res.send(encoded);
}

// sendChatContent for a body the store holds. Same headers and bytes; a
// full response is the stored bytes behind the legacy header (no encode),
// with both ETags cached per body. Only a delta response decodes.
function sendStoredChatContent(req, res, chaId, chatId) {
    res.setHeader('Vary', 'x-chat-base-count, x-chat-base-fp');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('x-chat-etag', chatBodyStore.etag(chaId, chatId));
    res.setHeader('Cache-Control', 'private, no-store');
    const base = readChatDeltaBase(req);
    if (base) {
        const chat = chatBodyStore.getChat(chaId, chatId);
        if (chatPrefixMatches(chat, base)) {
            res.setHeader('x-chat-delta-base', String(base.count));
            const encoded = encodeRisuSaveLegacyBuffer({ ...chat, message: chat.message.slice(base.count) });
            res.setHeader('ETag', computeBufferEtag(encoded));
            return res.send(encoded);
        }
    }
    res.setHeader('ETag', chatBodyStore.bufferEtag(chaId, chatId));
    return res.send(chatBodyStore.legacyEncoded(chaId, chatId));
}

app.get('/api/chat-content/:chaId/:chatIndex', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    try {
        await queueMutableStorageOperation(async () => {
        const chaId = req.params.chaId;
        const chatIndex = parseInt(req.params.chatIndex, 10);
        const expectedChatId = req.headers['x-chat-id'];

        await ensureChatStore();
        // First try the chat store (fast path)
        if (expectedChatId && chatBodyStore.has(chaId, expectedChatId)) {
            if (!restoreColdStorageBody(chaId, expectedChatId)) {
                return res.status(500).json({ error: 'Cold storage restore failed' });
            }
            return sendStoredChatContent(req, res, chaId, expectedChatId);
        }

        // Fallback: load from disk. Stable chat identity is authoritative when
        // supplied; array indices can shift before a new chat's metadata save.
        const raw = kvGet('database/database.bin');
        if (!raw) {
            return res.status(404).json({ error: 'Database not found' });
        }
        const dbObj = await decodeRisuSave(raw);
        const char = dbObj.characters?.find(c => c?.chaId === chaId);
        const chat = expectedChatId
            ? char?.chats?.find(candidate => candidate?.id === expectedChatId)
            : char?.chats?.[chatIndex];
        if (!chat || (chat._stub && !Array.isArray(chat.message))) {
            return res.status(404).json({ error: 'Chat not found' });
        }
        if (!restoreColdStorageChat(chat)) {
            return res.status(500).json({ error: 'Cold storage restore failed' });
        }
        sendChatContent(req, res, chat);
        });
    } catch (error) {
        next(error);
    }
});

// POST /api/chat-content/:chaId/:chatIndex — save chat content to server
// ─── Live change feed ───────────────────────────────────────────────────────
// Server-sent events of every accepted write, so a device showing a chat sees
// what another device just added without saving or reloading first. Clients
// pass the instance id and sequence from their last hello to resume; see
// sync-hub.cjs for replay and resync rules.
app.get('/api/sync/events', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    const since = Number.parseInt(String(req.query.since ?? ''), 10);
    const instance = typeof req.query.instance === 'string' ? req.query.instance : undefined;
    syncHub.subscribe(res, { since: Number.isInteger(since) && since >= 0 ? since : undefined, instance });
});

// What a device is doing in a chat right now, passed to the other devices
// (src/ts/sync/remoteActivity.svelte.ts): a reply being written, so they show
// it as busy instead of an idle chat that suddenly gains a reply (the user's
// report, 2026-10-21), and the message being typed. Nothing is stored.
const PRESENCE_PHASES = new Set(['connecting', 'thinking', 'responding', 'retrying', 'stalled', 'background']);
const PRESENCE_MAX_DRAFT = 64 * 1024;
app.post('/api/sync/presence', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const origin = chatClientId(req);
    const chatId = typeof body.chatId === 'string' ? body.chatId.slice(0, 200) : '';
    const count = (value) => Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
    if (!chatId) { res.status(400).send({ error: 'chatId is required' }); return; }
    if (body.kind === 'generation') {
        const end = body.state === 'end';
        syncHub.announce({
            kind: 'generation',
            origin,
            chatId,
            state: end ? 'end' : 'progress',
            outcome: end && ['done', 'failed', 'aborted'].includes(body.outcome) ? body.outcome : undefined,
            phase: PRESENCE_PHASES.has(body.phase) ? body.phase : 'connecting',
            label: typeof body.label === 'string' ? body.label.slice(0, 200) : '',
            startedAt: count(body.startedAt),
            thinkingTokens: count(body.thinkingTokens),
            responseTokens: count(body.responseTokens),
            chars: count(body.chars),
        }, { key: `${origin}|generation|${chatId}`, keep: true });
    } else if (body.kind === 'draft') {
        if (typeof body.text !== 'string' || body.text.length > PRESENCE_MAX_DRAFT) { res.status(400).send({ error: 'text' }); return; }
        syncHub.announce({ kind: 'draft', origin, chatId, text: body.text }, { key: `${origin}|draft|${chatId}` });
    } else {
        res.status(400).send({ error: 'kind' });
        return;
    }
    res.send({ ok: true });
});

// ─── MCP server ─────────────────────────────────────────────────────────────
// External MCP clients call the Risu Access tools of the open page with the
// token from save/__mcp_token (mcp-bridge.cjs); the settings page turns it on
// (src/lib/Setting/Pages/ExternalMcpSettings.svelte).
app.post('/mcp', (req, res, next) => {
    mcpBridge.handleHttp(req, res).catch(next);
});
app.all('/mcp', (req, res) => {
    res.status(405).set('Allow', 'POST').send({ error: 'POST JSON-RPC to this address' });
});
// With the relay script's place on this computer, for Claude Desktop's setup.
const mcpStatus = (page) => ({
    ...mcpBridge.status(typeof page === 'string' ? page : ''),
    stdioScript: path.join(__dirname, 'mcp-stdio.cjs'),
});
app.get('/api/mcp/status', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    res.send(mcpStatus(req.query.page));
});
app.post('/api/mcp/:action(enable|rotate|disable)', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    mcpBridge[req.params.action]();
    res.send(mcpStatus(req.body?.page));
});
app.get('/api/mcp/bridge', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    if (!mcpBridge.status('').enabled) { res.status(404).send({ error: 'off' }); return; }
    mcpBridge.attach(res, req.query.page);
});
app.post('/api/mcp/bridge/active', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    res.send({ ok: mcpBridge.markActive(req.body?.page) });
});
app.post('/api/mcp/bridge/result', async (req, res) => {
    if (!await checkAuth(req, res)) { return; }
    res.send({ ok: mcpBridge.settle(req.body?.page, req.body) });
});

app.post('/api/chat-content/:chaId/:chatIndex', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) { return; }
    try {
        await queueMutableStorageOperation(async () => {
            const chaId = req.params.chaId;
            const chatIndex = parseInt(req.params.chatIndex, 10);
            const expectedChatId = req.headers['x-chat-id'];
            let chatData;
            if (Buffer.isBuffer(req.body)) {
                // Binary msgpack body (application/octet-stream)
                try {
                    chatData = await decodeRisuSave(req.body);
                } catch (e) {
                    return res.status(400).json({ error: 'Invalid binary chat data' });
                }
            } else {
                // JSON body (legacy)
                chatData = req.body;
            }

            if (!chatData || typeof expectedChatId !== 'string' || chatData.id !== expectedChatId
                || !Array.isArray(chatData.message) || chatData._stub || chatData._placeholder) {
                return res.status(400).json({ error: 'A full chat with matching id and message array is required' });
            }

            await ensureChatStore();

            // Delta save: the body holds only the messages after a prefix the
            // client says the server already has. Splice it onto the stored
            // chat only when that prefix verifies; otherwise ask for a full
            // save (the client retries with the whole chat — never an error
            // the user sees, never a partial write). Done before every check
            // below so they all see the whole chat the client means to save.
            const deltaBase = readChatDeltaBase(req);
            if (deltaBase) {
                const stored = chatBodyStore.has(chaId, expectedChatId) && restoreColdStorageBody(chaId, expectedChatId)
                    ? chatBodyStore.getChat(chaId, expectedChatId)
                    : null;
                if (!stored || !Array.isArray(chatData.message) || !chatPrefixMatches(stored, deltaBase)) {
                    return res.status(409).json({ error: 'Chat delta base does not match', code: 'CHAT_DELTA_BASE_MISMATCH' });
                }
                chatData.message = stored.message.slice(0, deltaBase.count).concat(chatData.message);
            }

            const hasCurrent = chatBodyStore.has(chaId, expectedChatId);
            const catalogChat = findCatalogChat(chaId, expectedChatId);
            const createOnly = req.headers['if-none-match'] === '*';
            // chatData is not changed below: its ETag is computed once.
            const nextEtag = computeChatEtag(chatData);
            // Retrying an acknowledged POST after a lost response is safe when
            // the payload is identical. This never overwrites a peer's edit.
            if (hasCurrent && restoreColdStorageBody(chaId, expectedChatId)
                && chatBodyStore.etag(chaId, expectedChatId) === nextEtag) {
                res.setHeader('ETag', nextEtag);
                return res.json({ success: true, etag: nextEtag });
            }
            if (createOnly && hasCurrent) {
                if (!restoreColdStorageBody(chaId, expectedChatId)) {
                    return res.status(500).json({ error: 'Cold storage restore failed' });
                }
                return res.status(409).json({
                    error: 'A chat with this ID already exists on the server',
                    currentEtag: chatBodyStore.etag(chaId, expectedChatId),
                });
            }
            const chatLease = chatSessionLock.checkWrite(
                chatSessionKey(chaId, expectedChatId),
                chatClientId(req),
            );
            if (!chatLease.ok) {
                return res.status(409).json({
                    error: 'This chat is generating on another page or device',
                    code: 'CHAT_BUSY',
                });
            }
            const ifMatch = req.headers['x-if-match'];
            if (typeof ifMatch === 'string' && ifMatch.length > 0) {
                if (hasCurrent && !restoreColdStorageBody(chaId, expectedChatId)) {
                    return res.status(500).json({ error: 'Cold storage restore failed' });
                }
                const currentEtag = hasCurrent
                    ? chatBodyStore.etag(chaId, expectedChatId)
                    : null;
                const version = evaluateChatVersion({
                    expectedEtag: chatBodyStore.acceptsEtag(chaId, expectedChatId, ifMatch) ? currentEtag : ifMatch,
                    currentEtag,
                    hasCurrentPayload: hasCurrent,
                    hasCatalogStub: catalogChat?._stub === true,
                });
                if (!version.ok) {
                    return res.status(409).json({
                        error: version.reason === 'missing'
                            ? 'Chat no longer exists on the server'
                            : 'Chat changed on another device',
                        currentEtag,
                    });
                }
                if (version.repairMissingPayload) {
                    logger.warn(`[ChatStorage] Recovering missing payload from active client: ${chaId}/${expectedChatId}`);
                }
            } else if (hasCurrent && !checkActiveSession(req, res, { strict: true })) {
                // Legacy clients have no per-chat precondition, so preserve the
                // old single-writer protection. A brand-new chat id is safe to
                // create because there is nothing for it to overwrite.
                return;
            }

            // Encode before anything is staged or acknowledged: a body that
            // cannot be stored fails here (500) with nothing changed.
            const prepared = chatBodyStore.prepare(chatData, { etag: nextEtag });

            // Do not acknowledge a new/repaired payload that a flush or restart
            // could discard while its catalog registration is still in flight.
            if (!hasCurrent || pendingChatPayloads.has(chaId, expectedChatId)) {
                pendingChatPayloads.stage(chaId, expectedChatId, chatData);
            }

            // Update the chat store (cannot fail).
            chatBodyStore.commit(chaId, expectedChatId, prepared);

            // Schedule debounced persist (reuses existing timer mechanism)
            if (saveTimers[DB_HEX_KEY]) {
                clearTimeout(saveTimers[DB_HEX_KEY]);
            }
            const saveTimer = setTimeout(async () => {
                if (saveTimers[DB_HEX_KEY] !== saveTimer) return;
                let admitted = false;
                let failed = false;
                const cold = !dbCache[DB_HEX_KEY];
                try {
                    await queueMutableStorageOperation(async () => {
                        if (saveTimers[DB_HEX_KEY] !== saveTimer) return;
                        admitted = true;
                    // If dbCache has stripped DB, persist with merged chats
                    if (dbCache[DB_HEX_KEY]) {
                        await persistDbCacheWithChats(DB_HEX_KEY, 'database/database.bin');
                    } else {
                        // No stripped cache — load, merge, save
                        const raw = kvGet('database/database.bin');
                        if (raw) {
                            const dbObj = normalizeJSON(await decodeRisuSave(raw));
                            // No await from the token to acceptPersistedDatabase.
                            const token = chatBodyStore.snapshotToken();
                            const fullDb = hydrateDatabaseForDisk(stripDatabaseForClient(dbObj, { reconcileManifests: true }));
                            const encoded = encodeRisuSaveLegacyBuffer(fullDb);
                            try {
                                kvSet('database/database.bin', encoded);
                                // Fresh decode of the disk catalog: fix in
                                // place, prune nothing (see flushPendingDb).
                                chatBodyStore.acceptPersistedDatabase(fullDb, token, { fixInPlace: true, prune: false });
                            } catch (err) {
                                if (err && typeof err === 'object') {
                                    try { err.attemptedSize = encoded.length; } catch {}
                                }
                                throw err;
                            }
                        }
                    }
                    // Persist succeeded — clear before backup so a backup-only
                    // failure isn't attributed to data loss.
                    clearPersistFailure();
                    try {
                        createBackupAndRotate();
                    } catch (backupErr) {
                        logger.warn('[ChatContent] Backup rotation failed:', backupErr);
                    }
                    });
                } catch (error) {
                    if (error?.code === 'STORAGE_LOCKED') return;
                    logger.error('[ChatContent] Error persisting chat:', error);
                    recordPersistFailure(error, 'chat-content');
                    failed = true;
                } finally {
                    if (admitted && !currentPersistWarning() && saveTimers[DB_HEX_KEY] === saveTimer) {
                        delete saveTimers[DB_HEX_KEY];
                    }
                }
                if (failed && cold) retryColdPersistLater('chat-content', saveTimer);
                else if (failed) retryDatabasePersistLater('chat-content', saveTimer);
            }, SAVE_INTERVAL);
            saveTimers[DB_HEX_KEY] = saveTimer;

            res.setHeader('ETag', nextEtag);
            res.json({ success: true, etag: nextEtag });
            syncHub.publish({ type: 'chat', origin: chatClientId(req), chaId, chatId: expectedChatId, etag: nextEtag });
        });
    } catch (error) {
        next(error);
    }
});

// ── Save-folder migration endpoints ──────────────────────────────────────────
const migrationMarkerPath = path.join(savePath, '.migrated_to_sqlite');

function scanHexFilesInDir(dirPath) {
    let files;
    try {
        files = readdirSync(dirPath);
    } catch {
        return { hexFiles: [], count: 0, totalSize: 0, hasDatabase: false };
    }
    const hexFiles = files.filter(f => hexRegex.test(f));
    let totalSize = 0;
    let hasDatabase = false;
    for (const f of hexFiles) {
        try {
            const stat = require('fs').statSync(path.join(dirPath, f));
            totalSize += stat.size;
        } catch { /* skip unreadable files */ }
        try {
            if (Buffer.from(f, 'hex').toString('utf-8') === 'database/database.bin') hasDatabase = true;
        } catch { /* invalid hex */ }
    }
    return { hexFiles, count: hexFiles.length, totalSize, hasDatabase };
}

function clearExistingData() {
    kvDelPrefix('assets/');
    kvDel(EXTERNAL_ASSET_MANIFEST_KEY);
    externalAssetManifestStore.clearSync();
    kvDelPrefix('inlay/');
    kvDelPrefix('inlay_thumb/');
    kvDelPrefix('inlay_meta/');
    kvDelPrefix('inlay_info/');
    // Composer drafts aren't part of a save folder; clear stale ones on import.
    kvDelPrefix('drafts/');
    // Drop the previous user's remote payloads. The new save folder usually
    // brings its own remotes/<id>.local.bin files (INSERT OR REPLACE), but if
    // the imported character ids reuse names from the prior user without
    // shipping a matching payload, the migration's resolveRemote would silently
    // stitch in stale cross-user data. Wiping here ensures only payloads
    // that arrived in this import survive.
    kvDelPrefix('remotes/');
    // Cold-storage rows belong to the previous user's chats. The .bin import path
    // (importBackupFromSource) already clears these; the save-folder path did not,
    // leaving orphans that no dashboard or Optimize pass ever reclaims.
    kvDelPrefix('coldstorage/');
    // archive/ and archive-meta/ rows are deliberately NOT wiped: the imported
    // database is inlined and references none of them, and the pre-import
    // snapshot may still. They become orphan rows for the dashboard purge.
    // Plugin storage is a full replace too: the incoming save folder either
    // carries its own plugin-storage/ rows (INSERT OR REPLACE lands them
    // after this delete, inside the same transaction) or has the data inside
    // its database.bin, which the next cold decode re-splits. Runs inside the
    // importer's transaction, so a failed import rolls this back with the DB.
    kvDelPrefix(pluginStorage.PREFIX);
    // Clear remote-block migration marker — newly imported database.bin may
    // contain REMOTE blocks (it usually does, since save-folder imports
    // preserve upstream's split-character format) and we want the migration
    // to re-evaluate against the new contents on the next ensureChatStore.
    kvDel(REMOTE_MIGRATION_MARKER_KEY);
    clearEntities();
}

async function importHexFilesFromDir(dirPath) {
    const { hexFiles, hasDatabase } = scanHexFilesInDir(dirPath);
    if (hexFiles.length === 0) return { imported: 0 };
    if (!hasDatabase) throw new Error('Save folder does not contain database/database.bin');

    const decodedKeys = new Set();
    const sourceEntries = hexFiles.map((hexFile) => {
        const key = Buffer.from(hexFile, 'hex').toString('utf-8');
        if (decodedKeys.has(key)) throw new Error(`Duplicate imported key: ${key}`);
        decodedKeys.add(key);
        return { hexFile, key };
    });
    const databaseEntry = sourceEntries.find((entry) => entry.key === DB_BLOB_KEY);
    if (!databaseEntry) throw new Error('Save folder does not contain database/database.bin');
    const candidateDatabase = readFileSync(path.join(dirPath, databaseEntry.hexFile));
    const manifestSourceEntry = sourceEntries.find((entry) => entry.key === EXTERNAL_ASSET_MANIFEST_KEY);
    const importedManifest = manifestSourceEntry
        ? validateExternalAssetManifestValue(readFileSync(path.join(dirPath, manifestSourceEntry.hexFile)))
        : null;
    const candidateDbObject = normalizeJSON(await decodeRisuSave(candidateDatabase));
    if (!candidateDbObject || typeof candidateDbObject !== 'object' || Array.isArray(candidateDbObject)) {
        throw new Error('Save folder database.bin did not decode to a database object');
    }

    await queueStorageOperation(flushPendingDb);
    createBackupAndRotate();
    invalidateDbCache();

    const insert = sqliteDb.prepare(
        `INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, ?)`
    );
    const now = Date.now();

    const run = sqliteDb.transaction(() => {
        clearExistingData();
        for (const { hexFile, key } of sourceEntries) {
            if (key === EXTERNAL_ASSET_MANIFEST_KEY) {
                externalAssetManifestStore.replaceManifestSync(importedManifest);
                continue;
            }
            // Commit exactly the database bytes that passed decode validation;
            // do not re-read a concurrently replaced source file here.
            const value = key === DB_BLOB_KEY
                ? candidateDatabase
                : readFileSync(path.join(dirPath, hexFile));
            // Chunk the DB blob so an oversized database.bin imports instead of
            // failing the BLOB bind limit; other keys keep the bulk fast path.
            if (key === DB_BLOB_KEY) { kvSet(key, value); continue; }
            insert.run(key, value, now);
        }
    });
    run();

    externalAssetMigrationJournal.resetForStorageReplacement();

    writeFileSync(migrationMarkerPath, new Date().toISOString(), 'utf-8');
    return { imported: hexFiles.length };
}

async function importHexEntries(entries) {
    if (entries.length === 0) return { imported: 0 };
    const hasDb = entries.some(e => e.key === 'database/database.bin');
    if (!hasDb) throw new Error('Data does not contain database/database.bin');
    const decodedKeys = new Set();
    for (const entry of entries) {
        if (decodedKeys.has(entry.key)) throw new Error(`Duplicate imported key: ${entry.key}`);
        decodedKeys.add(entry.key);
    }
    const candidateDatabase = entries.find((entry) => entry.key === DB_BLOB_KEY)?.value;
    const manifestEntry = entries.find((entry) => entry.key === EXTERNAL_ASSET_MANIFEST_KEY);
    const importedManifest = manifestEntry
        ? validateExternalAssetManifestValue(manifestEntry.value)
        : null;
    const candidateDbObject = normalizeJSON(await decodeRisuSave(candidateDatabase));
    if (!candidateDbObject || typeof candidateDbObject !== 'object' || Array.isArray(candidateDbObject)) {
        throw new Error('Uploaded database.bin did not decode to a database object');
    }

    await queueStorageOperation(flushPendingDb);
    createBackupAndRotate();
    invalidateDbCache();

    const insert = sqliteDb.prepare(
        `INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, ?)`
    );
    const now = Date.now();

    const run = sqliteDb.transaction(() => {
        clearExistingData();
        for (const { key, value } of entries) {
            if (key === EXTERNAL_ASSET_MANIFEST_KEY) {
                externalAssetManifestStore.replaceManifestSync(importedManifest);
                continue;
            }
            // Chunk the DB blob so an oversized database.bin imports instead of
            // failing the BLOB bind limit; other keys keep the bulk fast path.
            if (key === DB_BLOB_KEY) { kvSet(key, value); continue; }
            insert.run(key, value, now);
        }
    });
    run();

    externalAssetMigrationJournal.resetForStorageReplacement();

    writeFileSync(migrationMarkerPath, new Date().toISOString(), 'utf-8');
    return { imported: entries.length };
}

app.post('/api/migrate/save-folder/scan', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const folderPath = req.body?.path || savePath;
        const resolved = path.resolve(folderPath);
        try {
            const stat = require('fs').statSync(resolved);
            if (!stat.isDirectory()) {
                res.status(400).json({ error: 'Path is not a directory' });
                return;
            }
        } catch {
            res.status(400).json({ error: 'Cannot access directory' });
            return;
        }
        const { count, totalSize, hasDatabase } = scanHexFilesInDir(resolved);
        res.json({ count, totalSize, hasDatabase });
    } catch (error) {
        next(error);
    }
});

app.post('/api/migrate/save-folder/execute', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    if (importInProgress) {
        res.status(409).json({ error: 'Another import is already in progress' });
        return;
    }
    const storageReason = 'save folder import';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    importInProgress = true;
    try {
        const folderPath = req.body?.path || savePath;
        const resolved = path.resolve(folderPath);
        try {
            const stat = require('fs').statSync(resolved);
            if (!stat.isDirectory()) {
                res.status(400).json({ error: 'Path is not a directory' });
                return;
            }
        } catch {
            res.status(400).json({ error: 'Cannot access directory' });
            return;
        }
        const result = await importHexFilesFromDir(resolved);
        res.json({ ok: true, imported: result.imported });
    } catch (error) {
        res.status(400).json({ error: error.message || 'Import failed' });
    } finally {
        importInProgress = false;
        endExclusiveStorage(storageReason);
    }
});

app.post('/api/migrate/save-folder/upload', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    if (importInProgress) {
        res.status(409).json({ error: 'Another import is already in progress' });
        return;
    }
    const storageReason = 'save folder upload import';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    importInProgress = true;

    req.socket.setTimeout(0);
    req.socket.setKeepAlive(true);
    // Same as /api/backup/import: req.socket can be detached by the finally block.
    const httpServer = req.socket.server;
    const prevRequestTimeout = httpServer?.requestTimeout;
    if (httpServer) httpServer.requestTimeout = 0;
    const uploadIdleWatchdog = installUploadIdleWatchdog(req);

    try {
        const chunks = [];
        let totalSize = 0;
        for await (const chunk of req) {
            uploadIdleWatchdog.refresh();
            totalSize += chunk.length;
            if (BACKUP_IMPORT_MAX_BYTES > 0 && totalSize > BACKUP_IMPORT_MAX_BYTES) {
                res.status(413).json({ error: 'Zip file exceeds max allowed size' });
                return;
            }
            chunks.push(chunk);
        }
        const zipBuffer = Buffer.concat(chunks);

        const fflate = require('fflate');
        let unzipped;
        try {
            unzipped = fflate.unzipSync(new Uint8Array(zipBuffer));
        } catch {
            res.status(400).json({ error: 'Invalid or corrupted zip file' });
            return;
        }

        const entries = [];
        for (const [entryPath, data] of Object.entries(unzipped)) {
            if (data.length === 0) continue;
            const basename = path.basename(entryPath);
            if (!hexRegex.test(basename)) continue;
            try {
                const key = Buffer.from(basename, 'hex').toString('utf-8');
                entries.push({ key, value: Buffer.from(data) });
            } catch { /* invalid hex filename */ }
        }

        if (entries.length === 0) {
            res.status(400).json({ error: 'No compatible hex files found in zip' });
            return;
        }

        const result = await importHexEntries(entries);
        res.json({ ok: true, imported: result.imported });
    } catch (error) {
        res.status(400).json({ error: error.message || 'Import failed' });
    } finally {
        uploadIdleWatchdog.clear();
        importInProgress = false;
        endExclusiveStorage(storageReason);
        if (httpServer && prevRequestTimeout !== undefined) {
            httpServer.requestTimeout = prevRequestTimeout;
        }
    }
});

app.post('/api/migrate/save-folder/cleanup/scan', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        if (!existsSync(migrationMarkerPath)) {
            res.status(400).json({ error: 'Migration has not been completed yet' });
            return;
        }
        const { count, totalSize } = scanHexFilesInDir(savePath);
        res.json({ count, totalSize });
    } catch (error) {
        next(error);
    }
});

app.post('/api/migrate/save-folder/cleanup/execute', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const storageReason = 'save folder cleanup';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    try {
        if (!existsSync(migrationMarkerPath)) {
            res.status(400).json({ error: 'Migration has not been completed yet' });
            return;
        }
        const { hexFiles } = scanHexFilesInDir(savePath);
        let removed = 0;
        let freedBytes = 0;
        for (const f of hexFiles) {
            try {
                const filePath = path.join(savePath, f);
                const stat = require('fs').statSync(filePath);
                unlinkSync(filePath);
                freedBytes += stat.size;
                removed++;
            } catch { /* skip unremovable files */ }
        }
        res.json({ ok: true, removed, freedBytes });
    } catch (error) {
        next(error);
    } finally {
        endExclusiveStorage(storageReason);
    }
});

// ── Character archive (user-facing: deactivate / activate) ─────────────────
// A deactivated character leaves `characters` for the small stub list
// `nodeOnlyArchivedCharacters`. Its full body — chats inline, asset arrays
// inline (manifest hydrated) — lives in kv `archive/<chaId>/<archivedAt>`
// (chunk-routed, see db.cjs) with a sidecar index
// `archive-meta/<chaId>/<archivedAt>` holding the asset references for the
// orphan sweep and sizes for the dashboard.
//
// Invariants:
// - Pointers never leave the server: every .bin export re-inlines archived
//   characters (inlineArchivedCharacters), so upstream RisuAI and older
//   PocketRisu builds only ever see a complete legacy database.
// - Rows are immutable and never deleted automatically. Each deactivation
//   writes a new `<archivedAt>` row and the stub names its own row, so a
//   restored database.bin snapshot resolves to the exact body it was taken
//   with — never to a newer deactivation, never to nothing. Rows no longer
//   referenced by the live database are "orphan" and reclaimed only by the
//   dashboard's explicit purge (same policy as assets/*). Backup import does
//   not touch them either: the imported database is inlined and references
//   no rows, and the pre-import snapshot may still.
// - The endpoints below only write/read rows. Moving the character between
//   `characters` and the stub list is done by the client through the normal
//   /api/patch path, so dbCache, hashes and etag stay in one flow.
const ARCHIVE_PREFIX = 'archive/';
const ARCHIVE_META_PREFIX = 'archive-meta/';
const ARCHIVE_FORMAT_VERSION = 1;

function isArchivableChaId(chaId) {
    return typeof chaId === 'string' && chaId.length > 0 && chaId.length <= 256
        && !chaId.includes('/') && chaId !== '§temp' && chaId !== '§playground';
}
function isValidArchivedAt(v) {
    return Number.isInteger(v) && v > 0;
}
function archiveRowId(chaId, archivedAt) { return `${chaId}/${archivedAt}`; }
function archiveKey(chaId, archivedAt) { return ARCHIVE_PREFIX + archiveRowId(chaId, archivedAt); }
function archiveMetaKey(chaId, archivedAt) { return ARCHIVE_META_PREFIX + archiveRowId(chaId, archivedAt); }

// `<prefix><chaId>/<archivedAt>` → { chaId, archivedAt } or null.
function parseArchiveRowKey(key, prefix) {
    if (typeof key !== 'string' || !key.startsWith(prefix)) return null;
    const rowId = key.slice(prefix.length);
    const slash = rowId.lastIndexOf('/');
    if (slash <= 0) return null;
    const chaId = rowId.slice(0, slash);
    const archivedAt = Number(rowId.slice(slash + 1));
    if (!isArchivableChaId(chaId) || !isValidArchivedAt(archivedAt)) return null;
    return { chaId, archivedAt, rowId };
}

function archivedStubsOf(dbObj) {
    const list = dbObj?.nodeOnlyArchivedCharacters;
    return Array.isArray(list)
        ? list.filter((s) => s && typeof s.chaId === 'string' && isValidArchivedAt(s.archivedAt))
        : [];
}

function hasArchivePayload(chaId, archivedAt) {
    return (kvSize(archiveKey(chaId, archivedAt)) || 0) > 0;
}
function listArchivePayloadKeysFor(chaId) {
    return kvList(ARCHIVE_PREFIX + chaId + '/');
}
// Runs per character with bodiless stubs on every persist: exact-prefix
// range scan, not listArchivePayloadKeysFor's LIKE scan of every kv row.
function hasAnyArchivePayload(chaId) {
    return kvListExactPrefix(ARCHIVE_PREFIX + chaId + '/').length > 0;
}

// Parsed archive-meta row, or null when absent. Throws on a malformed row.
function readArchiveMeta(chaId, archivedAt) {
    const raw = kvGet(archiveMetaKey(chaId, archivedAt));
    if (!raw) return null;
    const meta = JSON.parse(Buffer.from(raw).toString('utf-8'));
    if (!meta || typeof meta !== 'object' || meta.chaId !== chaId || meta.archivedAt !== archivedAt || !Array.isArray(meta.assetRefs)) {
        throw new Error(`archive index malformed: ${archiveRowId(chaId, archivedAt)}`);
    }
    return meta;
}

function listArchiveMetas() {
    const out = [];
    for (const key of kvList(ARCHIVE_META_PREFIX)) {
        const parsed = parseArchiveRowKey(key, ARCHIVE_META_PREFIX);
        if (!parsed) throw new Error(`archive index key malformed: ${key}`);
        const meta = readArchiveMeta(parsed.chaId, parsed.archivedAt);
        if (meta) out.push(meta);
    }
    return out;
}

// Decoded payload row, or null when absent. Throws when the row exists but is
// not a payload for this character/version.
async function decodeArchivePayload(chaId, archivedAt) {
    const raw = kvGet(archiveKey(chaId, archivedAt));
    if (!raw) return null;
    const payload = normalizeJSON(await decodeRisuSave(raw));
    const character = payload?.character;
    if (!character || typeof character !== 'object' || character.chaId !== chaId
        || payload.archivedAt !== archivedAt || !Array.isArray(character.chats)) {
        throw new Error(`archive payload malformed: ${archiveRowId(chaId, archivedAt)}`);
    }
    return { payload, bytes: raw.length };
}

function buildArchivedCharacterStub(character, { archivedAt, bytes }) {
    const chats = Array.isArray(character.chats) ? character.chats : [];
    const stub = {
        chaId: character.chaId,
        name: typeof character.name === 'string' ? character.name : '',
        image: typeof character.image === 'string' ? character.image : '',
        tags: Array.isArray(character.tags) ? character.tags.filter((t) => typeof t === 'string') : [],
        lastInteraction: typeof character.lastInteraction === 'number' ? character.lastInteraction : 0,
        archivedAt,
        bytes,
        chatCount: chats.length,
        chatIds: chats.map((c) => c?.id).filter((id) => typeof id === 'string'),
    };
    if (typeof character.nickname === 'string') stub.nickname = character.nickname;
    if (typeof character.creation_date === 'number') stub.creation_date = character.creation_date;
    return stub;
}

function referencedArchiveRowIds(dbObj) {
    return new Set(archivedStubsOf(dbObj).map((s) => archiveRowId(s.chaId, s.archivedAt)));
}

// Asset references of every archive row, added to `uncleanable`. Mirrors
// addLiveManifestRefs: an unreadable index row throws, and a stub the
// database still points at whose payload or index is gone throws too — a
// partial view must never turn into a purge. Orphan rows (no stub) still
// count: they are kept until explicitly purged, so their assets are kept.
function addArchivedCharacterRefs(uncleanable, dbObj) {
    const referenced = referencedArchiveRowIds(dbObj);
    const indexed = new Set();
    for (const meta of listArchiveMetas()) {
        const rowId = archiveRowId(meta.chaId, meta.archivedAt);
        indexed.add(rowId);
        if (referenced.has(rowId) && !hasArchivePayload(meta.chaId, meta.archivedAt)) {
            throw new Error(`deactivated character payload missing: ${meta.name || rowId}`);
        }
        for (const ref of meta.assetRefs) {
            const bn = statsBasename(ref);
            if (bn) uncleanable.add(bn);
        }
    }
    for (const rowId of referenced) {
        if (!indexed.has(rowId)) throw new Error(`deactivated character index missing: ${rowId}`);
    }
}

// Archive rows the live database no longer points at (re-activated, deleted,
// or replaced by a backup import). Sizes are logical (chunk-aware).
// A row just written is referenced by no stub until the client's save lands
// (a bulk run keeps rows in that state for a whole chunk). Rows this young are
// never orphans, so a purge in that window cannot delete them.
const ARCHIVE_ORPHAN_GRACE_MS = process.env.POCKETRISU_ARCHIVE_ORPHAN_GRACE_MS
    ? Number(process.env.POCKETRISU_ARCHIVE_ORPHAN_GRACE_MS)
    : 10 * 60 * 1000; // override for tests that purge rows they just wrote

function listOrphanArchiveRows(dbObj) {
    const referenced = referencedArchiveRowIds(dbObj);
    const payloads = [];
    const metas = [];
    let bytes = 0;
    const youngestOrphan = Date.now() - ARCHIVE_ORPHAN_GRACE_MS;
    for (const key of kvList(ARCHIVE_PREFIX)) {
        const parsed = parseArchiveRowKey(key, ARCHIVE_PREFIX);
        if (parsed && (referenced.has(parsed.rowId) || parsed.archivedAt > youngestOrphan)) continue;
        const size = kvSize(key) || 0;
        payloads.push({ key, size });
        bytes += size;
    }
    for (const key of kvList(ARCHIVE_META_PREFIX)) {
        const parsed = parseArchiveRowKey(key, ARCHIVE_META_PREFIX);
        if (parsed && (referenced.has(parsed.rowId) || parsed.archivedAt > youngestOrphan)) continue;
        metas.push(key);
    }
    // Stored-module rows no module names any more (put back, deleted, or
    // replaced by a backup import), with the same grace. A database without
    // a module list vouches for none of them, so none are orphans then.
    if (Array.isArray(dbObj?.modules)) {
        const cold = moduleColdStore.listOrphanRows(dbObj, ARCHIVE_ORPHAN_GRACE_MS);
        payloads.push(...cold.rows);
        bytes += cold.bytes;
    }
    return { payloads, metas, bytes };
}

function purgeOrphanArchiveRows(dbObj) {
    const orphan = listOrphanArchiveRows(dbObj);
    sqliteDb.transaction(() => {
        // kvDel routes through the chunk store so chunked payloads drop their
        // manifests too; the index rows are plain kv.
        for (const it of orphan.payloads) kvDel(it.key);
        for (const key of orphan.metas) kvDel(key);
    })();
    return { deleted: orphan.payloads.length, metas: orphan.metas.length, bytes: orphan.bytes };
}

// A chat the server holds no body for: a `_stub` with nothing in chatBodyStore.
// Bodies are never re-hydrated once lost, so this state is permanent.
function isBodilessChat(chat) {
    return !!chat && (chat._stub === true || !Array.isArray(chat.message));
}

// What a bodiless chat already shows the user: its metadata over no messages.
function emptyChatFrom(chat) {
    const { _stub, ...meta } = chat;
    return { note: '', localLore: [], ...meta, message: [] };
}

// Full legacy-shaped character for one dbCache entry: chats merged from
// chatBodyStore, asset arrays hydrated from the manifest store. A bodiless chat
// has nothing to archive; it is refused (its name reported) unless the caller
// accepts storing it as the empty chat it already is.
async function hydrateCharacterForArchive(character, { acceptLostChats = false } = {}) {
    await ensureChatStore();
    let full = hydrateDatabaseForDisk({ characters: [character] }).characters[0];
    // A character reactivated earlier may still have its bodies only in its
    // archive rows.
    if (full.chats?.some((c) => c && c._stub === true)) {
        full = (await restoreUnmergedArchivedChats({ characters: [full] })).db.characters[0];
    }
    const chats = Array.isArray(full.chats) ? full.chats : [];
    const lost = chats.filter(isBodilessChat);
    if (lost.length > 0 && !acceptLostChats) {
        const err = new Error(`${lost.length} chat(s) of "${character.name}" have no body on the server`);
        err.code = 'ARCHIVE_CHATS_UNAVAILABLE';
        err.chats = lost.map((c) => (typeof c.name === 'string' ? c.name : ''));
        throw err;
    }
    return normalizeJSON(lost.length > 0
        ? { ...full, chats: chats.map((c) => (isBodilessChat(c) ? emptyChatFrom(c) : c)) }
        : full);
}

// Re-inline deactivated characters into a decoded database (export path).
// Mutates and returns dbObj. Throws when any referenced row is missing.
async function inlineArchivedCharacters(dbObj) {
    const stubs = archivedStubsOf(dbObj);
    if (stubs.length > 0) {
        if (!Array.isArray(dbObj.characters)) dbObj.characters = [];
        const present = new Set(dbObj.characters.map((c) => c?.chaId).filter(Boolean));
        const missing = [];
        for (const stub of stubs) {
            if (present.has(stub.chaId)) continue;
            let decoded = null;
            try { decoded = await decodeArchivePayload(stub.chaId, stub.archivedAt); } catch { decoded = null; }
            if (!decoded) {
                missing.push(stub.name || stub.chaId);
                continue;
            }
            const inlined = decoded.payload.character;
            // A trashed stub travels as upstream's trash marker so any importer
            // (upstream RisuAI, older PocketRisu) files it under its own trash.
            if (isValidArchivedAt(stub.trashedAt)) inlined.trashTime = stub.trashedAt;
            else delete inlined.trashTime;
            dbObj.characters.push(inlined);
            present.add(stub.chaId);
        }
        if (missing.length > 0) {
            const err = new Error(`Deactivated character data missing: ${missing.join(', ')}`);
            err.code = 'ARCHIVE_PAYLOAD_MISSING';
            throw err;
        }
    }
    if ('nodeOnlyArchivedCharacters' in dbObj) delete dbObj.nodeOnlyArchivedCharacters;
    return dbObj;
}

function patchTouchesCharacterLists(patch) {
    if (!Array.isArray(patch)) return true;
    return patch.some((op) => typeof op?.path === 'string'
        && (op.path === '' || op.path.startsWith('/characters') || op.path.startsWith('/nodeOnlyArchivedCharacters')));
}

// Returns a human-readable conflict, or null. `prev` may be undefined (cold
// write). `patch` null means "assume the lists were touched".
function findArchiveConflicts(prev, next, patch) {
    if (!next || typeof next !== 'object') return null;
    // A stored module names the row that holds its body; only
    // /api/modules/cold writes one, so a new marker without its row is a
    // writer's mistake that would export the module empty.
    if (patchTouchesModules(patch)) {
        const dangling = findDanglingColdModules(prev, next, moduleColdStore.hasRow);
        if (dangling.length > 0) return `stored module ${dangling[0]} has no stored body`;
    }
    if (!patchTouchesCharacterLists(patch)) return null;
    const archived = new Set(archivedStubsOf(next).map((s) => s.chaId));
    const nextChars = Array.isArray(next.characters) ? next.characters : [];
    if (archived.size > 0) {
        for (const c of nextChars) {
            if (c?.chaId && archived.has(c.chaId)) return `character ${c.chaId} is both active and deactivated`;
        }
    }
    const prevIds = new Set((Array.isArray(prev?.characters) ? prev.characters : []).map((c) => c?.chaId).filter(Boolean));
    for (const c of nextChars) {
        if (!c?.chaId || prevIds.has(c.chaId)) continue;
        if (!hasAnyArchivePayload(c.chaId)) continue;
        const hasStubChat = Array.isArray(c.chats) && c.chats.some((ch) => ch && ch._stub === true);
        if (hasStubChat && !(chatBodyStore.loaded && chatBodyStore.hasCharacter(c.chaId))) {
            return `character ${c.chaId} returned from the archive without activation`;
        }
    }
    return null;
}

// Characters in a reassembled (disk-shaped) database that still carry `_stub`
// chats AND have an archive row — the activation-without-chats case.
function findUnmergedArchivedChats(fullDb) {
    const out = [];
    for (const c of Array.isArray(fullDb?.characters) ? fullDb.characters : []) {
        if (!c?.chaId || !Array.isArray(c.chats)) continue;
        if (!c.chats.some((ch) => ch && ch._stub === true)) continue;
        if (hasAnyArchivePayload(c.chaId)) out.push(c.chaId);
    }
    return out;
}

// Fill the bodiless `_stub` chats of live characters that have archive rows
// from those rows, matched by chat id, newest row first. Such a character
// came back from the archive without its chats registered in this process
// (a restart in between, a store rebuild, or a full write from a client).
// Only chats the server holds no body for are filled, so nothing newer can be
// overwritten. A chat no row holds has no body anywhere and stays a stub —
// refusing to persist over it would block every save of the whole database
// and recover nothing. Throws when a row cannot be read (fail closed).
// Returns a new database object; `fullDb`'s branches are never mutated.
async function restoreUnmergedArchivedChats(fullDb) {
    return applyArchivedChatBodies(fullDb, await loadArchivedChatBodies(fullDb));
}

// Only a stub with no message array lacks its body. A legacy hybrid
// (`_stub: true` and a real message array) carries the body itself and
// may be newer than any row; the chat store just drops its flag.
function lacksArchivedBody(ch) {
    return !!ch && ch._stub === true && !Array.isArray(ch.message);
}

// The async half of restoreUnmergedArchivedChats: decode the rows of every
// character with bodiless stubs, newest first, keeping the bodies those stubs
// want. Map<chaId, Map<chatId, chat>>; characters without rows get no entry.
// Writers that must not await between hydrate and kvSet call this first and
// applyArchivedChatBodies after hydrating.
async function loadArchivedChatBodies(fullDb) {
    const wantedByChaId = new Map();
    for (const c of Array.isArray(fullDb?.characters) ? fullDb.characters : []) {
        if (!c?.chaId || !Array.isArray(c.chats) || !c.chats.some(lacksArchivedBody)) continue;
        const wanted = wantedByChaId.get(c.chaId) ?? new Set();
        for (const ch of c.chats) if (lacksArchivedBody(ch) && ch.id) wanted.add(ch.id);
        wantedByChaId.set(c.chaId, wanted);
    }
    const bodies = new Map();
    for (const [chaId, wanted] of wantedByChaId) {
        const rows = listArchivePayloadKeysFor(chaId)
            .map((key) => parseArchiveRowKey(key, ARCHIVE_PREFIX))
            .filter((row) => row && row.chaId === chaId)
            .sort((a, b) => b.archivedAt - a.archivedAt);
        if (rows.length === 0) continue;
        const found = new Map();
        for (const row of rows) {
            if (found.size === wanted.size) break;
            const decoded = await decodeArchivePayload(chaId, row.archivedAt);
            for (const chat of decoded?.payload.character.chats || []) {
                if (chat?.id && wanted.has(chat.id) && !found.has(chat.id) && Array.isArray(chat.message)) {
                    found.set(chat.id, chat);
                }
            }
        }
        bodies.set(chaId, found);
    }
    return bodies;
}

// The synchronous half: fill `fullDb`'s bodiless stubs from `bodies`.
function applyArchivedChatBodies(fullDb, bodies) {
    const result = { db: fullDb, restored: [], unresolved: [] };
    const characters = Array.isArray(fullDb?.characters) ? fullDb.characters : null;
    if (!characters) return result;
    let nextCharacters = null;
    for (let i = 0; i < characters.length; i++) {
        const c = characters[i];
        if (!c?.chaId || !Array.isArray(c.chats) || !c.chats.some(lacksArchivedBody)) continue;
        const found = bodies.get(c.chaId);
        if (!found) continue;
        let restoredHere = 0;
        const chats = c.chats.map((ch) => {
            if (!lacksArchivedBody(ch)) return ch;
            const body = ch.id ? found.get(ch.id) : undefined;
            if (!body) {
                result.unresolved.push(`${c.chaId}/${ch.id || '?'}`);
                return ch;
            }
            result.restored.push(`${c.chaId}/${ch.id}`);
            restoredHere++;
            return mergeChatStubWithFullChat(ch, body);
        });
        if (restoredHere > 0) {
            nextCharacters ??= characters.slice();
            nextCharacters[i] = { ...c, chats };
        }
    }
    if (nextCharacters) result.db = { ...fullDb, characters: nextCharacters };
    return result;
}

// Chats already reported as missing from the rows: every later persist sees
// them again, so each is logged once per process.
const reportedUnresolvedArchiveChats = new Set();

// persistDbCacheWithChats / /api/write: restore what the archive rows hold
// and log what they do not. Throws only when a row is unreadable.
async function restoreArchivedChatsForDisk(fullDb, source) {
    return applyArchivedChatsForDisk(fullDb, await loadArchivedChatBodies(fullDb), source);
}

// Same, with the rows already loaded (loadArchivedChatBodies). Synchronous.
function applyArchivedChatsForDisk(fullDb, bodies, source) {
    const r = applyArchivedChatBodies(fullDb, bodies);
    if (r.restored.length > 0) {
        logger.info(`[Archive] ${source}: restored ${r.restored.length} chat body(s) from archive rows. sample=[${r.restored.slice(0, 3).join(', ')}]`);
    }
    const fresh = r.unresolved.filter((key) => !reportedUnresolvedArchiveChats.has(key));
    if (fresh.length > 0) {
        for (const key of fresh) reportedUnresolvedArchiveChats.add(key);
        logger.warn(`[Archive] ${source}: ${fresh.length} chat(s) of reactivated characters have no body on the server or in their archive rows; kept as-is. sample=[${fresh.slice(0, 3).join(', ')}]`);
    }
    return r.db;
}

function jsonLength(value) {
    try { return JSON.stringify(value).length; } catch { return 0; }
}

// `{{inlay::id}}` / `{{inlayed::id}}` / `{{inlayeddata::id}}` references in
// chat messages. Mirrors INLAY_REF_REGEX in src/ts/process/files/inlays.ts.
const INLAY_REF_RE = /\{\{(?:inlay|inlayed|inlayeddata)::(.+?)\}\}/g;

// Bump when addInlayRefCounts reads more fields: archive index rows counted
// by an older version are counted again from their payload.
const INLAY_REFS_VERSION = 2;

// Counts every place a chat keeps an inlay token: each message's text and its
// other swipes, and the chat's script variables (image-generation triggers
// store the token there). Mirrors scanLocalInlayReferences in inlays.ts.
function addInlayRefCounts(refCounts, chats) {
    let messages = 0;
    const scan = (text) => {
        if (typeof text !== 'string') return;
        INLAY_REF_RE.lastIndex = 0;
        let m;
        while ((m = INLAY_REF_RE.exec(text)) !== null) {
            refCounts[m[1]] = (refCounts[m[1]] ?? 0) + 1;
        }
    };
    for (const chat of Array.isArray(chats) ? chats : []) {
        if (chat?.scriptstate && typeof chat.scriptstate === 'object') {
            for (const value of Object.values(chat.scriptstate)) scan(value);
        }
        if (!Array.isArray(chat?.message)) continue;
        for (const msg of chat.message) {
            if (typeof msg?.data !== 'string') continue;
            messages++;
            scan(msg.data);
            if (Array.isArray(msg.swipes)) {
                for (const swipe of msg.swipes) scan(swipe);
            }
        }
    }
    return messages;
}

// Which inlay images are still referenced by a chat message. The client
// cannot answer this itself: lazy-loaded chats are placeholders with no
// messages in the browser, and deactivated characters' chats live only in
// their archive rows (their counts come from archive-meta, orphan rows
// included — kept rows keep their images). Fails closed: an unreadable index
// makes the whole request fail rather than under-count.
app.get('/api/inlays/references', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const result = await queueStorageOperation(async () => {
            await ensureChatStore();
            // Null-prototype map: an id such as "constructor" must still count.
            const refCounts = Object.create(null);
            // Decodes only the bodies whose bytes contain "{{inlay".
            const { chats, totalMessages } = chatBodyStore.scanInlayRefs(refCounts, addInlayRefCounts);
            let archived = 0;
            for (const meta of listArchiveMetas()) {
                archived++;
                let refs = meta.inlayRefs;
                // Fail closed: an index row without inlay counts cannot vouch
                // for its chats, and skipping it would under-count.
                if (!refs || typeof refs !== 'object') {
                    throw new Error(`archive index lacks inlay references: ${archiveRowId(meta.chaId, meta.archivedAt)}`);
                }
                if (meta.inlayRefsVersion !== INLAY_REFS_VERSION) {
                    // Counted by an older scanner that missed swipes and script
                    // variables: count again from the payload, once. An
                    // unreadable payload keeps its old counts, as before.
                    try {
                        const decoded = await decodeArchivePayload(meta.chaId, meta.archivedAt);
                        if (decoded) {
                            refs = Object.create(null);
                            addInlayRefCounts(refs, decoded.payload.character.chats);
                            kvSet(archiveMetaKey(meta.chaId, meta.archivedAt), Buffer.from(JSON.stringify({ ...meta, inlayRefs: refs, inlayRefsVersion: INLAY_REFS_VERSION }), 'utf-8'));
                        }
                    } catch (err) {
                        logger.warn(`[Inlay] archive ${archiveRowId(meta.chaId, meta.archivedAt)} kept its old inlay counts: ${err?.message || err}`);
                    }
                }
                for (const [id, count] of Object.entries(refs)) {
                    if (typeof count === 'number' && count > 0) refCounts[id] = (refCounts[id] ?? 0) + count;
                }
            }
            return { scannedAt: Date.now(), totalMessages, refCounts, sources: { chats, archived } };
        });
        res.json(result);
    } catch (err) {
        logger.warn(`[Inlay] reference scan failed: ${err?.message || err}`);
        res.status(500).json({ error: `Inlay reference scan failed: ${err?.message || err}` });
    }
});

const { rankInputWords } = require('./input-word-rank.cjs');

// A chat as the input word rank reads it: a cold-stored chat's messages come
// from cold storage, read only (no restore, no legacy migration).
function chatWithColdMessages(chat) {
    if (!isColdStorageChat(chat)) return chat;
    let entry = null;
    try { entry = readColdStorageJsonEntry(chat.message[0].data.slice(COLD_STORAGE_HEADER.length)); } catch { entry = null; }
    const cold = entry?.coldData;
    const message = Array.isArray(cold) ? cold : cold?.message;
    return Array.isArray(message) ? { ...chat, message } : null;
}

// Input word rank popup (server/node/input-word-rank.cjs): the user's own
// messages counted here, deactivated bots included on request (trashed ones
// are not). Only the lists are taken inside the storage queue; the bodies are
// read bot by bot after it, and a client that leaves stops the count.
app.post('/api/input-word-rank', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    let gone = false;
    res.on('close', () => { gone = !res.writableEnded; });
    try {
        const lists = await queueStorageOperation(async () => {
            await ensureChatStore();
            if (!(await loadDbCacheIfMissing())) return null;
            const db = dbCache[DB_HEX_KEY];
            return {
                characters: (Array.isArray(db.characters) ? db.characters : [])
                    .filter((c) => typeof c?.chaId === 'string')
                    .map((c) => ({ chaId: c.chaId, chats: (Array.isArray(c.chats) ? c.chats : []).map((chat) => ({ id: chat?.id })) })),
                archived: archivedStubsOf(db).filter((s) => !isValidArchivedAt(s.trashedAt)).map((s) => ({ chaId: s.chaId, archivedAt: s.archivedAt })),
            };
        });
        if (!lists) return res.status(404).json({ error: 'No database' });
        const result = await rankInputWords({
            ...lists,
            readChat: (chaId, chatId) => (chatBodyStore.has(chaId, chatId) ? chatWithColdMessages(chatBodyStore.getChat(chaId, chatId)) : null),
            readArchivedChats: async ({ chaId, archivedAt }) => (await decodeArchivePayload(chaId, archivedAt))?.payload.character.chats.map(chatWithColdMessages) ?? null,
            body: req.body,
            shouldStop: () => gone,
        });
        if (gone) return;
        if (!result) return res.status(404).json({ error: 'Chat not found', code: 'INPUT_WORD_RANK_NOT_FOUND' });
        res.json(result);
    } catch (err) {
        next(err);
    }
});

// Write the archive row (and index row) for one live character of `db`,
// verified by reading it back. The database itself is left alone: the client
// moves the character to its stub list and saves. Caller holds the storage
// queue and has flushed pending persists. Resolves to { ok: true, stub } or
// { ok: false, status, code, error, chats? }.
async function writeArchiveRow(db, chaId, { acceptLostChats = false } = {}) {
    const character = (Array.isArray(db.characters) ? db.characters : []).find((c) => c?.chaId === chaId);
    if (!character) {
        return { ok: false, status: 404, error: 'Character not found', code: 'ARCHIVE_CHARACTER_NOT_FOUND' };
    }
    if (archivedStubsOf(db).some((s) => s.chaId === chaId)) {
        return { ok: false, status: 409, error: 'Character is already deactivated', code: 'ARCHIVE_ALREADY' };
    }
    let full;
    try {
        full = await hydrateCharacterForArchive(character, { acceptLostChats });
    } catch (err) {
        if (err?.code === 'ARCHIVE_CHATS_UNAVAILABLE') {
            return { ok: false, status: 409, error: err.message, code: err.code, chats: err.chats };
        }
        throw err;
    }
    // The trash marker lives on the stub (`trashedAt`), never in the row:
    // a legacy-trashed character migrating into the archive must come
    // back clean when activated.
    delete full.trashTime;
    // New row per deactivation; never overwrite an existing version.
    let archivedAt = Date.now();
    while (kvSize(archiveKey(chaId, archivedAt)) || kvGet(archiveMetaKey(chaId, archivedAt))) archivedAt++;
    const payload = { v: ARCHIVE_FORMAT_VERSION, chaId, archivedAt, character: full };
    const encoded = encodeRisuSaveLegacyBuffer(payload);
    kvSet(archiveKey(chaId, archivedAt), encoded);
    // Read back before anything depends on it: the next step (the client
    // dropping the character from `characters`) is only safe if this
    // row decodes to exactly what we hydrated.
    try {
        const verified = await decodeArchivePayload(chaId, archivedAt);
        if (!verified || calculateHash(verified.payload.character) !== calculateHash(full)) {
            throw new Error('read-back does not match');
        }
    } catch (err) {
        kvDel(archiveKey(chaId, archivedAt));
        logger.error(`[Archive] verification failed for ${chaId}:`, err?.message || err);
        return { ok: false, status: 500, error: `Archive verification failed: ${err?.message || err}`, code: 'ARCHIVE_VERIFY_FAILED' };
    }
    const { chats: fullChats, ...card } = full;
    const meta = {
        v: ARCHIVE_FORMAT_VERSION,
        chaId,
        archivedAt,
        name: typeof full.name === 'string' ? full.name : '',
        image: typeof full.image === 'string' ? full.image : '',
        bytes: encoded.length,
        chatCount: Array.isArray(fullChats) ? fullChats.length : 0,
        chatIds: (Array.isArray(fullChats) ? fullChats : []).map((c) => c?.id).filter((id) => typeof id === 'string'),
        cardBytes: jsonLength(card),
        chatBytes: jsonLength(fullChats),
        // Same walker as the live sweep, so the two can never disagree
        // about which fields hold asset references.
        assetRefs: Array.from(buildUncleanableSet({ characters: [full] })),
        // Inlay references of the archived chats, for /api/inlays/references.
        inlayRefs: (() => { const counts = Object.create(null); addInlayRefCounts(counts, fullChats); return counts; })(),
        inlayRefsVersion: INLAY_REFS_VERSION,
    };
    kvSet(archiveMetaKey(chaId, archivedAt), Buffer.from(JSON.stringify(meta), 'utf-8'));
    logger.info(`[Archive] deactivated ${chaId}@${archivedAt} (${encoded.length} bytes, ${meta.chatCount} chats, ${meta.assetRefs.length} asset refs)`);
    return { ok: true, stub: buildArchivedCharacterStub(full, { archivedAt, bytes: encoded.length }) };
}

app.post('/api/characters/:chaId/archive', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const chaId = req.params.chaId;
    if (!isArchivableChaId(chaId)) {
        return res.status(400).json({ error: 'Invalid character id', code: 'ARCHIVE_BAD_ID' });
    }
    try {
        await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            if (!(await loadDbCacheIfMissing())) {
                return res.status(404).json({ error: 'No database', code: 'ARCHIVE_NO_DB' });
            }
            const result = await writeArchiveRow(dbCache[DB_HEX_KEY], chaId, {
                acceptLostChats: req.body?.acceptLostChats === true,
            });
            if (!result.ok) {
                const { ok: _ok, status, ...body } = result;
                return res.status(status).json(body);
            }
            res.json({ ok: true, stub: result.stub });
            syncHub.publish({ type: 'db-stale', origin: chatClientId(req), reason: 'archive' });
        });
    } catch (err) {
        if (err?.code === 'STORAGE_LOCKED') return res.status(409).json({ error: err.message });
        next(err);
    }
});

// Many characters in one request (bulk trash / deactivate from the character
// manager): pending persists are flushed once for the whole request instead
// of once per character — each flush rewrites all of database.bin — and each
// character gets its own result. The client applies the successes to its
// database and saves after every request, as for a single archive.
const ARCHIVE_BATCH_MAX = 100;
app.post('/api/characters/archive-batch', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const chaIds = req.body?.chaIds;
    if (!Array.isArray(chaIds) || chaIds.length === 0 || chaIds.length > ARCHIVE_BATCH_MAX
        || chaIds.some((id) => typeof id !== 'string') || new Set(chaIds).size !== chaIds.length) {
        return res.status(400).json({ error: `chaIds must be 1-${ARCHIVE_BATCH_MAX} distinct character ids`, code: 'ARCHIVE_BAD_BATCH' });
    }
    const acceptLostChats = req.body?.acceptLostChats === true;
    try {
        await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            if (!(await loadDbCacheIfMissing())) {
                return res.status(404).json({ error: 'No database', code: 'ARCHIVE_NO_DB' });
            }
            const db = dbCache[DB_HEX_KEY];
            const results = [];
            for (const chaId of chaIds) {
                if (!isArchivableChaId(chaId)) {
                    results.push({ chaId, ok: false, error: 'Invalid character id', code: 'ARCHIVE_BAD_ID' });
                    continue;
                }
                try {
                    const { status: _status, ...result } = await writeArchiveRow(db, chaId, { acceptLostChats });
                    results.push({ chaId, ...result });
                } catch (error) {
                    // One unreadable character must not cost the others their
                    // results: a row it may have left stays unreferenced (and
                    // young rows are never purged), the character stays active.
                    logger.error(`[Archive] batch: ${chaId} failed:`, error?.message || error);
                    results.push({ chaId, ok: false, code: 'ARCHIVE_FAILED', error: String(error?.message || error) });
                }
            }
            res.json({ ok: true, results });
            if (results.some((r) => r.ok)) {
                syncHub.publish({ type: 'db-stale', origin: chatClientId(req), reason: 'archive' });
            }
        });
    } catch (err) {
        if (err?.code === 'STORAGE_LOCKED') return res.status(409).json({ error: err.message });
        next(err);
    }
});

app.post('/api/characters/:chaId/activate', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const chaId = req.params.chaId;
    if (!isArchivableChaId(chaId)) {
        return res.status(400).json({ error: 'Invalid character id', code: 'ARCHIVE_BAD_ID' });
    }
    try {
        await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            if (!(await loadDbCacheIfMissing())) {
                return res.status(404).json({ error: 'No database', code: 'ARCHIVE_NO_DB' });
            }
            const db = dbCache[DB_HEX_KEY];
            if ((Array.isArray(db.characters) ? db.characters : []).some((c) => c?.chaId === chaId)) {
                return res.status(409).json({ error: 'Character is already active', code: 'ARCHIVE_ALREADY_ACTIVE' });
            }
            // Which version: the client's stub (its view of the database) or,
            // failing that, the stub in our own view.
            const requested = req.body && typeof req.body === 'object' ? req.body.archivedAt : undefined;
            const stub = archivedStubsOf(db).find((s) => s.chaId === chaId);
            const archivedAt = isValidArchivedAt(requested) ? requested : stub?.archivedAt;
            if (!isValidArchivedAt(archivedAt)) {
                return res.status(404).json({ error: 'Character is not deactivated', code: 'ARCHIVE_PAYLOAD_MISSING' });
            }
            let decoded;
            try {
                decoded = await decodeArchivePayload(chaId, archivedAt);
            } catch (err) {
                logger.error(`[Archive] payload unreadable for ${chaId}@${archivedAt}:`, err?.message || err);
                return res.status(400).json({ error: err?.message || 'Archive payload unreadable', code: 'ARCHIVE_PAYLOAD_INVALID' });
            }
            if (!decoded) {
                return res.status(404).json({ error: 'Deactivated character data is missing', code: 'ARCHIVE_PAYLOAD_MISSING' });
            }
            const full = decoded.payload.character;
            assignMissingChatIds({ characters: [full] });
            // The browser keeps every chaId and chat id unique across the
            // database and renames a returning chat whose id another chat took
            // meanwhile — away from its body. Rename here instead, where the
            // body moves with it (the row itself is left unchanged).
            const liveIds = new Set();
            for (const c of Array.isArray(db.characters) ? db.characters : []) {
                if (c?.chaId) liveIds.add(c.chaId);
                for (const ch of Array.isArray(c?.chats) ? c.chats : []) if (ch?.id) liveIds.add(ch.id);
            }
            const ownIds = new Set([chaId]);
            for (const chat of full.chats) {
                if (!chat || typeof chat !== 'object') continue;
                if (!chat.id || liveIds.has(chat.id) || ownIds.has(chat.id)) {
                    const next = nodeCrypto.randomUUID();
                    logger.warn(`[Archive] activate ${chaId}: chat id ${chat.id || '(none)'} is taken; renamed to ${next}`);
                    chat.id = next;
                }
                ownIds.add(chat.id);
            }
            await ensureChatStore();
            // Registers the character (even with no bodies) and holds its
            // bodies as not on disk until a persist writes them.
            chatBodyStore.replaceCharacter(chaId, full.chats, { archivedAt });
            const registeredChats = chatBodyStore.chatIds(chaId).length;
            // Client view: chats as stubs, asset array as a manifest descriptor.
            // `reconcile` reuses the live manifest when the content is unchanged.
            const clientView = stripDatabaseForClient({ characters: [full] }, { reconcileManifests: true }).characters[0];
            logger.info(`[Archive] activated ${chaId}@${archivedAt} (${registeredChats} chats registered); row retained`);
            res.json({ ok: true, character: normalizeJSON(clientView) });
            syncHub.publish({ type: 'db-stale', origin: chatClientId(req), reason: 'activate' });
        });
    } catch (err) {
        if (err?.code === 'STORAGE_LOCKED') return res.status(409).json({ error: err.message });
        next(err);
    }
});

// Every deactivated character as a full legacy-shaped object — for the
// client-assembled partial backup, which must carry them like the server
// export does. Missing rows fail the whole request (same rule as export).
app.get('/api/characters/archived/inline', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const result = await queueStorageOperation(async () => {
            await flushPendingDb();
            if (!(await loadDbCacheIfMissing())) return { characters: [] };
            const shell = { characters: [], nodeOnlyArchivedCharacters: archivedStubsOf(dbCache[DB_HEX_KEY]) };
            await inlineArchivedCharacters(shell);
            return { characters: shell.characters };
        });
        res.setHeader('Content-Type', 'application/octet-stream');
        // Owned bytes, safe to send asynchronously (no copy needed).
        res.send(encodeRisuSaveLegacyBuffer(result));
    } catch (err) {
        if (err?.code === 'ARCHIVE_PAYLOAD_MISSING') {
            return res.status(409).json({ error: err.message, code: err.code });
        }
        next(err);
    }
});

// Explicit reclaim of archive rows the live database no longer references.
// Refuses when the database cannot be loaded — without it every row would
// look orphaned.
app.post('/api/db/archive/purge-orphans', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const result = await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            if (!(await loadDbCacheIfMissing())) return { error: 'Database unavailable — refusing to purge' };
            const db = dbCache[DB_HEX_KEY];
            if (!db || !Array.isArray(db.characters)) return { error: 'Database decode failed — refusing to purge' };
            return { ok: true, ...purgeOrphanArchiveRows(db) };
        });
        if (result.error) return res.status(400).json(result);
        logger.info(`[Archive] purged ${result.deleted} orphan row(s), ${result.metas} index row(s), ${result.bytes} bytes`);
        res.json(result);
    } catch (err) {
        if (err?.code === 'STORAGE_LOCKED') return res.status(409).json({ error: err.message });
        next(err);
    }
});

// Permanent deletion of a deactivated (trashed) character: every archive row
// and index row of the chaId. The client drops the stub from its database
// itself; a chaId that is still active is refused so a stale trash view can
// never delete rows a live character may be re-deactivated against.
app.delete('/api/characters/:chaId/archive', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const chaId = req.params.chaId;
    if (!isArchivableChaId(chaId)) {
        return res.status(400).json({ error: 'Invalid character id', code: 'ARCHIVE_BAD_ID' });
    }
    try {
        const result = await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            if (!(await loadDbCacheIfMissing())) return { status: 404, error: 'No database', code: 'ARCHIVE_NO_DB' };
            const db = dbCache[DB_HEX_KEY];
            if ((Array.isArray(db.characters) ? db.characters : []).some((c) => c?.chaId === chaId)) {
                return { status: 409, error: 'Character is active', code: 'ARCHIVE_ALREADY_ACTIVE' };
            }
            const payloadKeys = listArchivePayloadKeysFor(chaId);
            const metaKeys = kvList(ARCHIVE_META_PREFIX + chaId + '/');
            let bytes = 0;
            for (const key of payloadKeys) bytes += kvSize(key) || 0;
            sqliteDb.transaction(() => {
                for (const key of payloadKeys) kvDel(key);
                for (const key of metaKeys) kvDel(key);
            })();
            return { ok: true, deleted: payloadKeys.length, metas: metaKeys.length, bytes };
        });
        if (result.error) return res.status(result.status).json({ error: result.error, code: result.code });
        logger.info(`[Archive] deleted ${chaId}: ${result.deleted} row(s), ${result.metas} index row(s), ${result.bytes} bytes`);
        res.json(result);
    } catch (err) {
        if (err?.code === 'STORAGE_LOCKED') return res.status(409).json({ error: err.message });
        next(err);
    }
});

// ── Stored modules (module-cold-store.cjs) ──────────────────────────────────

// `ops` on the live database, as if a page had sent them: the copy, hash,
// etag and persist of /api/patch, without its guards (the caller built the
// ops from this same copy). Caller holds the mutable storage queue. Returns
// the db-patch the other pages land.
function applyServerDatabaseOps(ops, source) {
    const current = dbCache[DB_HEX_KEY];
    const prevHash = databasePatchHashCache.hash(current).toString(16);
    const prevEtag = dbEtag;
    const next = applyPatchCopyOnWrite(current, ops).newDocument;
    const nextHash = databasePatchHashCache.update(current, next, ops);
    if (TEST_FREEZE_CACHE) auditPatchedHashForTests(source, next, nextHash);
    discardDroppedPendingChats(current, next);
    dbCache[DB_HEX_KEY] = next;
    dbEtag = dbEtagFor(next);
    scheduleDatabasePersist(source);
    return { prevHash, nextHash: nextHash.toString(16), etag: dbEtag, prevEtag, ops };
}

const MODULE_COLD_BATCH_MAX = 100;

// Store modules nothing uses: the rows are written, then the bodies leave the
// database in the same queue step. The asking page lands the returned
// db-patch (its own stream skips it: same origin); the others get it live.
app.post('/api/modules/cold', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MODULE_COLD_BATCH_MAX
        || ids.some((id) => typeof id !== 'string') || new Set(ids).size !== ids.length) {
        return res.status(400).json({ error: `ids must be 1-${MODULE_COLD_BATCH_MAX} distinct module ids`, code: 'MODULE_COLD_BAD_BATCH' });
    }
    try {
        const outcome = await queueMutableStorageOperation(async () => {
            const db = await ensureDatabaseCache();
            const { ops, results } = await moduleColdStore.planCold(db, ids);
            const published = ops.length > 0 ? applyServerDatabaseOps(ops, 'module-cold') : null;
            return { results, published };
        });
        const stored = outcome.results.filter((r) => r.ok).length;
        if (stored > 0) logger.info(`[ModuleCold] stored ${stored} of ${ids.length} module(s)`);
        res.json({ ok: true, results: outcome.results, published: outcome.published });
        if (outcome.published) {
            try {
                syncHub.publish({ type: 'db-patch', origin: chatClientId(req), ...outcome.published });
            } catch (publishError) {
                logger.warn('[Sync] Failed to publish module-cold db-patch:', publishError?.message ?? publishError);
            }
        }
    } catch (err) { next(err); }
});

// Bodies of stored modules, to show, edit, turn on or back up. Rows never
// change once written, so this reads them without the queue.
const MODULE_COLD_READ_MAX = 200;
app.post('/api/modules/cold-bodies', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    const refs = req.body?.refs;
    if (!Array.isArray(refs) || refs.length === 0 || refs.length > MODULE_COLD_READ_MAX
        || refs.some((r) => typeof r?.id !== 'string' || !Number.isInteger(r?.archivedAt))) {
        return res.status(400).json({ error: `refs must be 1-${MODULE_COLD_READ_MAX} { id, archivedAt }`, code: 'MODULE_COLD_BAD_REFS' });
    }
    try {
        const bodies = [];
        for (const { id, archivedAt } of refs) {
            let body = null;
            try {
                body = await moduleColdStore.readBody(id, archivedAt);
            } catch (error) {
                logger.warn(`[ModuleCold] unreadable row ${id}@${archivedAt}: ${error?.message || error}`);
            }
            bodies.push(body ? { id, archivedAt, body } : { id, archivedAt, missing: true });
        }
        res.json({ bodies });
    } catch (err) { next(err); }
});

// ── Storage dashboard endpoints ──────────────────────────────────────────────

const DB_BLOB_KEY = 'database/database.bin';
const DB_BACKUP_PREFIX = 'database/dbbackup-';
// createBackupAndRotate names snapshots `${DB_BACKUP_PREFIX}${digits}.bin`;
// the digits double as the plugin-storage snapshot id.
const DB_BACKUP_KEY_RE = /^database\/dbbackup-(\d+)\.bin$/;
const ASSET_PREFIXES = ['assets/', 'remotes/', 'inlay/', 'inlay_thumb/', 'inlay_meta/', 'inlay_info/', 'coldstorage/', 'archive/', 'archive-meta/', COLD_PREFIX];
// The summary endpoint runs during bootstrap as well as on the dashboard.  An
// exact orphan scan has to visit every asset key, so beyond this count it is an
// explicitly requested maintenance task rather than hidden startup work.  Zero
// disables summary scans; operators with fast storage may raise the limit.
const parsedStatsOrphanLimit = Number(process.env.POCKETRISU_STATS_ORPHAN_SCAN_LIMIT ?? 100000);
const STATS_ORPHAN_SCAN_LIMIT = Number.isFinite(parsedStatsOrphanLimit)
    ? Math.max(0, Math.floor(parsedStatsOrphanLimit))
    : 100000;
const AUTO_SWEEP_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

function statsBasename(s) {
    if (!s) return '';
    return String(s).replace(/\\/g, '/').split('/').pop();
}

// Pull "assets/..." path references out of an arbitrary value. Non-string
// values are serialized first so references nested inside plugin-stored JSON
// (objects, arrays) are found too. Mirrors globalApi's extractAssetRefs.
function extractAssetRefsFromText(value) {
    let text;
    if (typeof value === 'string') text = value;
    else {
        try { text = JSON.stringify(value) ?? ''; } catch { return []; }
    }
    return Array.from(text.matchAll(/assets[/\\][\w-]+\.\w+/g), (m) => m[0]);
}

// V3 plugin persistent storage lives in kv (cache/plugin-storage/*.json), not
// in the DB blob, and may hold saveAsset paths. Returns basenames so callers
// can union it with buildUncleanableSet before deciding what is orphaned.
function collectPluginStorageAssetRefs() {
    const set = new Set();
    // plugin-storage/ is the former db.pluginCustomStorage; the DB blob's
    // field is now always empty, so it must be scanned here instead.
    for (const key of [...kvList('cache/plugin-storage/'), ...kvList(pluginStorage.PREFIX)]) {
        try {
            const raw = kvGet(key);
            if (!raw) continue;
            const text = Buffer.isBuffer(raw) ? raw.toString('utf-8') : String(raw);
            for (const ref of extractAssetRefsFromText(text)) {
                const bn = statsBasename(ref);
                if (bn) set.add(bn);
            }
        } catch { /* unreadable entry — skip */ }
    }
    return set;
}

// The persisted blob is currently hydrated for upstream compatibility, but
// manifests are authoritative for the lazy client view and will remain so
// after a future slim-database cutover. Union the manifests of the owners
// `dbObj` still has, so a partial/stripped object (the warm dbCache always is)
// can never make referenced assets look orphaned. Live rows are never deleted
// when an owner goes away, so unioning every live row kept a deleted module's
// or character's assets referenced forever; an owner whose array is empty
// references nothing either. Per owner both the descriptor it carries and its
// current live pointer count (a stale descriptor must not under-count).
// Deactivated characters are covered by addArchivedCharacterRefs. Throws when
// a manifest fails to verify — callers must then refuse to purge / report the
// count as unavailable.
function addLiveManifestRefs(uncleanable, dbObj) {
    const manifestIds = new Set();
    const addOwner = (kind, ownerId, descriptor, inlineItems) => {
        const hasDescriptor = !!descriptor && typeof descriptor.id === 'string';
        if (!hasDescriptor && !(Array.isArray(inlineItems) && inlineItems.length > 0)) return;
        if (hasDescriptor) manifestIds.add(descriptor.id);
        const live = assetManifestStore.getLiveDescriptor(kind, ownerId);
        if (live) manifestIds.add(live.id);
    };
    (Array.isArray(dbObj?.modules) ? dbObj.modules : []).forEach((module, index) => {
        if (!module) return;
        addOwner('module', module.assetManifest?.ownerId || moduleOwnerId(module, index), module.assetManifest, module.assets);
    });
    (Array.isArray(dbObj?.characters) ? dbObj.characters : []).forEach((character, index) => {
        if (!character) return;
        addOwner('character', character.additionalAssetManifest?.ownerId || characterOwnerId(character, index),
            character.additionalAssetManifest, character.additionalAssets);
    });
    (Array.isArray(dbObj?.personas) ? dbObj.personas : []).forEach((persona, index) => {
        const embedded = persona?.embeddedModule;
        if (!embedded) return;
        addOwner('persona-module', embedded.assetManifest?.ownerId || personaOwnerId(persona, index),
            embedded.assetManifest, embedded.assets);
    });
    for (const id of manifestIds) {
        // One decode per manifest, outside the LRU. verifyManifest followed by
        // loadItems decoded each one twice and cached the second copy; this
        // scan walks every owner's manifest like a hydrate does, so caching
        // them only evicted what interactive lookups had cached.
        const verified = assetManifestStore.loadVerifiedItems(id);
        if (!verified.ok) {
            throw new Error(`Asset manifest verification failed: ${id} (${verified.error})`);
        }
        for (const item of verified.items) {
            const basename = statsBasename(item?.[1]);
            if (basename) uncleanable.add(basename);
        }
    }
}

// Every asset reference reachable from the DB. Mirrors
// src/ts/globalApi.svelte.ts:getUncleanables, plus the settings-level image-gen
// references that walker misses (NAIImgConfig, wavespeedImage).
//
// Two consumers: dashboard orphan stats, and picking which assets a
// settings-only backup carries. A miss here silently drops an asset from the
// seed backup, so err toward including a field.
//
// Deliberately absent: botPresets[].image and modules[].backgroundEmbedding.
// The former is an inline data URI (canvas.toDataURL), the latter is HTML —
// neither is a stored asset, so both ride along inside database.bin.
//
// `includeModuleAssets: false` omits modules[].assets (and the same array on a
// persona's embedded module). Asset-pack modules routinely carry thousands of
// images — several GB is normal — so a settings-only export offers to leave
// them behind. Module *icons* are not gated: they are tiny and part of the
// module's identity in the list UI.
function buildUncleanableSet(dbObj, { includeModuleAssets = true } = {}) {
    const set = new Set();
    const add = (v) => {
        const bn = statsBasename(v);
        if (bn) set.add(bn);
    };
    if (!dbObj) return set;
    add(dbObj.customBackground);
    add(dbObj.userIcon);
    // Notification sounds. Bundled-preset values (e.g. "bell") are not asset
    // paths and just add a basename that matches no stored asset.
    add(dbObj.messageSound);
    add(dbObj.translateSound);
    if (Array.isArray(dbObj.customSounds)) for (const s of dbObj.customSounds) add(s?.path);
    // Image-gen reference images hang off settings, not off a character.
    add(dbObj.NAIImgConfig?.character_image);
    add(dbObj.NAIImgConfig?.image);
    add(dbObj.wavespeedImage?.reference_image);
    if (Array.isArray(dbObj.characters)) {
        for (const cha of dbObj.characters) {
            if (!cha) continue;
            add(cha.image);
            if (Array.isArray(cha.emotionImages)) for (const em of cha.emotionImages) add(em?.[1]);
            if (Array.isArray(cha.additionalAssets)) for (const em of cha.additionalAssets) add(em?.[1]);
            if (cha.vits?.files) for (const k of Object.keys(cha.vits.files)) add(cha.vits.files[k]);
            if (Array.isArray(cha.ccAssets)) for (const a of cha.ccAssets) add(a?.uri);
            // GPT-SoVITS reference audio — assetId holds the full "assets/..." path.
            add(cha.gptSoVitsConfig?.ref_audio_data?.assetId);
        }
    }
    if (Array.isArray(dbObj.modules)) {
        for (const m of dbObj.modules) {
            if (includeModuleAssets && Array.isArray(m?.assets)) for (const a of m.assets) add(a?.[1]);
            add(m?.icon);
        }
    }
    if (Array.isArray(dbObj.personas)) {
        for (const p of dbObj.personas) {
            add(p?.icon);
            // Legacy `image` alongside `icon` on card-imported personas. Unread
            // by current code but still a live reference — see getUncleanables.
            add(p?.image);
            const embedded = p?.embeddedModule;
            if (includeModuleAssets && Array.isArray(embedded?.assets)) for (const a of embedded.assets) add(a?.[1]);
            add(embedded?.icon);
        }
    }
    if (Array.isArray(dbObj.characterOrder)) {
        for (const item of dbObj.characterOrder) {
            if (item && typeof item === 'object' && 'imgFile' in item) add(item.imgFile);
        }
    }
    // Plugins can persist asset paths (from risuai.saveAsset) anywhere inside
    // their storage — as plain strings or nested in JSON values — so scan the
    // serialized text for "assets/..." references instead of assuming a structure.
    if (dbObj.pluginCustomStorage && typeof dbObj.pluginCustomStorage === 'object') {
        for (const value of Object.values(dbObj.pluginCustomStorage)) {
            for (const ref of extractAssetRefsFromText(value)) add(ref);
        }
    }
    return set;
}

function decodeRemoteMetaLastUsed(raw) {
    try {
        if (!raw) return null;
        const text = Buffer.isBuffer(raw) ? raw.toString('utf-8') : String(raw);
        const parsed = JSON.parse(text);
        const lastUsed = Number(parsed?.lastUsed);
        return Number.isFinite(lastUsed) ? lastUsed : null;
    } catch {
        return null;
    }
}

// Remote caches (remotes/<chaId>.local.bin) of characters that no longer
// exist and were not used within the grace period, plus meta rows whose cache
// is gone. A cache without meta gets one, starting its grace period now.
function collectRemoteSweep(characterIds, now) {
    const remoteVictims = [];
    const remoteMetaCreates = [];
    let remotesScanned = 0;
    // updated_at is stored after the value BLOB, so reading it for every row
    // walks each cache's overflow pages (#102, upstream 1.15); it is read
    // only for the candidates below.
    const remoteRows = kvListWithSizes('remotes/');
    const remoteByKey = new Map(remoteRows.map((it) => [it.key, it]));
    for (const it of remoteRows) {
        if (it.key.endsWith('.meta')) continue;
        remotesScanned++;
        const base = statsBasename(it.key);
        if (!base.endsWith('.local.bin')) continue;
        const chaId = base.slice(0, -'.local.bin'.length);
        if (characterIds.has(chaId)) continue;

        const metaKey = `${it.key}.meta`;
        const meta = remoteByKey.get(metaKey);
        if (!meta) {
            remoteMetaCreates.push(metaKey);
            continue;
        }
        const lastUsed = decodeRemoteMetaLastUsed(kvGet(metaKey));
        const newestUse = Math.max(Number(kvGetUpdatedAt(it.key) || 0), lastUsed ?? 0);
        if (now - newestUse > AUTO_SWEEP_GRACE_MS) {
            remoteVictims.push(it);
            remoteVictims.push(meta);
        }
    }

    for (const it of remoteRows) {
        if (!it.key.endsWith('.meta')) continue;
        const remoteKey = it.key.slice(0, -'.meta'.length);
        if (!remoteByKey.has(remoteKey)) {
            remoteVictims.push(it);
        }
    }
    return { remoteVictims, remoteMetaCreates, remotesScanned };
}

function applySweep(victims, remoteMetaCreates, now, checkpointLabel) {
    sqliteDb.transaction(() => {
        for (const key of remoteMetaCreates) {
            kvSet(key, Buffer.from(JSON.stringify({ lastUsed: now })));
        }
        for (const it of victims) kvDel(it.key);
    })();
    if (victims.length > 0) {
        try { checkpointWal('TRUNCATE'); } catch (e) { logger.warn(`[${checkpointLabel}] checkpoint failed:`, e?.message || e); }
    }
    return victims.reduce((sum, it) => sum + it.size, 0);
}

// The persisted-database half of the reference scan the orphan purge trusts:
// basenames from the decoded blob's structured fields, live asset manifests
// and deactivated characters. Returns { error } rather than a partial set when
// a source cannot be read. Runs inside the storage queue.
async function collectPersistedAssetReferences() {
    await flushPendingDb();
    const raw = kvGet(DB_BLOB_KEY);
    if (!raw) return { error: 'No database blob' };
    const dbObj = await decodeRisuSave(raw);
    if (!dbObj || !Array.isArray(dbObj.characters)) return { error: 'Database decode failed', dbObj };

    const uncleanable = new Set(buildUncleanableSet(dbObj));
    try {
        addLiveManifestRefs(uncleanable, dbObj);
    } catch (error) {
        return { error: `Manifest reference scan failed — refusing to purge: ${error?.message || error}` };
    }
    try {
        addArchivedCharacterRefs(uncleanable, dbObj);
    } catch (error) {
        return { error: `Deactivated-character reference scan failed — refusing to purge: ${error?.message || error}` };
    }
    return { dbObj, uncleanable };
}

// A new install keeps the client's boot placeholder `{}` on disk until the
// first change is saved, so the database has no character list yet. That is
// not a bad decode, but it is only safe to treat as "nothing to do" while no
// row the sweep could delete exists: with any present, a missing character
// list still means we cannot tell what is referenced, so the sweep refuses.
function isNewSaveWithNothingToSweep(dbObj, { includeAssets, includeRemotes, assets }) {
    if (!dbObj || typeof dbObj !== 'object' || Array.isArray(dbObj) || 'characters' in dbObj) return false;
    if (includeAssets && assets.length > 0) return false;
    if (includeRemotes && kvList('remotes/').length > 0) return false;
    return true;
}

const EMPTY_ASSET_SWEEP = Object.freeze({ ok: true, deleted: 0, assetsDeleted: 0, remotesDeleted: 0, bytes: 0, scanned: 0 });

async function computeAssetSweep({ includeAssets, assetGraceMs = 0, includeRemotes = false, checkpointLabel = 'AssetSweep' } = {}) {
    let dbObj;
    // updated_at is stored after the value BLOB, so reading it walks the whole
    // value's overflow pages — for every asset that took minutes on a large
    // library (#102). Only unreferenced candidates need it; it is read below.
    const assets = includeAssets ? kvListWithSizes('assets/') : [];
    const uncleanable = new Set();
    if (includeAssets) {
        const references = await collectPersistedAssetReferences();
        if (isNewSaveWithNothingToSweep(references.dbObj, { includeAssets, includeRemotes, assets })) return { ...EMPTY_ASSET_SWEEP };
        if (references.error) return { error: references.error };
        dbObj = references.dbObj;
        for (const bn of references.uncleanable) uncleanable.add(bn);

        // A walker that returns nothing while assets exist means the decode
        // produced a shape we do not understand — every asset would look orphaned.
        // Refuse rather than delete the library. Checked before plugin-storage refs
        // are unioned in so those can't mask a bad walk.
        if (uncleanable.size === 0 && assets.length > 0) {
            return { error: 'Reference scan produced no references — refusing to purge' };
        }
        for (const bn of collectPluginStorageAssetRefs()) uncleanable.add(bn);
    } else {
        // Remote-only sweep (the boot auto-sweep with asset cleanup off): it
        // needs only the live and deactivated chaIds. The stripped dbCache
        // holds both and is at least as fresh as disk, so skip the flush,
        // the full blob decode and every asset reference scan — on a large
        // save those ran inside the storage queue and held up saves at boot.
        if (!(await loadDbCacheIfMissing())) return { error: 'No database blob' };
        dbObj = dbCache[DB_HEX_KEY];
        if (isNewSaveWithNothingToSweep(dbObj, { includeAssets, includeRemotes, assets })) return { ...EMPTY_ASSET_SWEEP };
        if (!dbObj || !Array.isArray(dbObj.characters)) return { error: 'Database decode failed' };
    }

    const now = Date.now();
    const assetVictims = includeAssets
        ? assets.filter((it) => {
            if (uncleanable.has(statsBasename(it.key))) return false;
            if (assetGraceMs > 0 && now - Number(kvGetUpdatedAt(it.key) || 0) <= assetGraceMs) return false;
            return true;
        })
        : [];

    let remote = { remoteVictims: [], remoteMetaCreates: [], remotesScanned: 0 };
    if (includeRemotes) {
        const characterIds = new Set(dbObj.characters.map((v) => v?.chaId).filter(Boolean));
        // A deactivated character still owns its remote cache.
        for (const stub of archivedStubsOf(dbObj)) characterIds.add(stub.chaId);
        remote = collectRemoteSweep(characterIds, now);
    }
    const { remoteVictims, remotesScanned } = remote;

    const bytes = applySweep([...assetVictims, ...remoteVictims], remote.remoteMetaCreates, now, checkpointLabel);

    return {
        ok: true,
        deleted: assetVictims.length,
        assetsDeleted: assetVictims.length,
        remotesDeleted: remoteVictims.length,
        bytes,
        scanned: assets.length + remotesScanned,
    };
}

function statSafe(p) {
    try { return require('fs').statSync(p); } catch { return null; }
}

async function diskFreeStat(dirPath) {
    try {
        const sf = await fs.statfs(dirPath);
        return { free: sf.bsize * sf.bavail, total: sf.bsize * sf.blocks };
    } catch { return { free: null, total: null }; }
}

// Sum the on-disk inlay payload (image files + sidecar JSONs in save/inlays).
// Returns 0 if the directory is missing. Used by both the backup-size
// estimator and the dashboard inlay total — kv inlay/* prefixes don't
// reflect filesystem bytes after the inlay→fs migration.
async function sumInlayFsBytes() {
    let total = 0;
    try {
        const inlayFiles = await listInlayFiles();
        await Promise.all(inlayFiles.map(async (entry) => {
            try {
                const st = await fs.stat(entry.filePath);
                total += st.size;
            } catch { /* missing — skip */ }
            try {
                const sst = await fs.stat(getInlaySidecarPath(entry.id));
                total += sst.size;
            } catch { /* sidecar may not exist */ }
        }));
    } catch { /* dir missing */ }
    return total;
}

// Estimated server-backup size — mirrors the enumeration in
// /api/backup/server/save without writing anything. Inlay files live on the
// filesystem (post-migration), so we have to fs.stat them rather than read
// kvSize. Cost: ~5-50 ms typical, ~200 ms for users with thousands of inlays.
async function estimateServerBackupSize({ inlayFsBytes = null, assetBytes = null, inlayMetaBytes = null } = {}) {
    let total = 0;
    total += kvSize(DB_BLOB_KEY) || 0;
    if (externalAssetManifestStore.statsSync().count > 0) {
        total += externalAssetManifestStore.exportBufferSync().length;
    }
    // Plugin storage is re-embedded into database.risudat on export.
    for (const it of pluginStorage.list()) total += it.size;
    total += assetBytes ?? kvPrefixStats('assets/').totalSize;
    total += inlayMetaBytes ?? kvPrefixStats('inlay_meta/').totalSize;
    for (const e of listColdStorageBackupEntries()) total += e.size;
    // Deactivated characters are inlined into database.risudat on export.
    // Counting every archive row (orphans included) over-estimates, which is
    // the safe direction for a free-space preflight.
    for (const k of kvList(ARCHIVE_PREFIX)) total += kvSize(k) || 0;
    total += inlayFsBytes ?? await sumInlayFsBytes();
    return total;
}

// Process memory and what the in-memory caches hold, for measuring the server
// on a small machine. Counts only: nothing here encodes, clones or walks a
// chat body, so asking does not move the numbers it reports.
app.get('/api/debug/memory', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const database = dbCache[DB_HEX_KEY];
        const characters = Array.isArray(database?.characters) ? database.characters : [];
        let chatStubs = 0;
        for (const character of characters) if (Array.isArray(character?.chats)) chatStubs += character.chats.length;
        const chatStore = chatBodyStore.stats();
        res.set('Cache-Control', 'no-store');
        res.json({
            pid: process.pid,
            uptimeSec: Math.round(process.uptime()),
            memoryUsage: process.memoryUsage(), // rss, heapTotal, heapUsed, external, arrayBuffers
            heap: v8.getHeapStatistics(),
            heapSpaces: v8.getHeapSpaceStatistics(),
            dbCache: {
                entries: Object.keys(dbCache).length,
                database: database ? {
                    rootKeys: Object.keys(database).length,
                    characters: characters.length,
                    chatStubs,
                    modules: Array.isArray(database.modules) ? database.modules.length : 0,
                } : null,
                testHardening: TEST_FREEZE_CACHE,
                cachedRootMutationReports,
            },
            // Kept under its old name for existing readers.
            fullChatStore: chatStore ? { characters: chatStore.characters, chats: chatStore.chats } : null,
            // bytes: stored body bytes (off the V8 heap); dirty: bodies not on disk yet.
            chatBodyStore: chatStore,
            pendingSaves: Object.keys(saveTimers).length,
            // How database.bin is written (db-persister.cjs) and what it did.
            persist: {
                mode: currentPersistMode(),
                verify: PERSIST_VERIFY,
                verifyFailures: persistVerifyFailures,
                recoveryPointSkips,
                lastPersistMs: lastDbPersistMs,
                persister: dbPersister.stats(),
            },
            // The database etag and read payload (boot-payload.cjs).
            bootPayload: bootPayload.stats(),
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/db/stats', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const saveDir = path.join(process.cwd(), 'save');
        const dbFilePath = path.join(saveDir, 'risuai.db');
        const walPath = dbFilePath + '-wal';
        const shmPath = dbFilePath + '-shm';

        const files = {
            db: statSafe(dbFilePath)?.size ?? 0,
            wal: statSafe(walPath)?.size ?? 0,
            shm: statSafe(shmPath)?.size ?? 0,
        };

        const disk = await diskFreeStat(saveDir);
        // Backup destination disk — same as save/ in the default config but
        // can diverge when the user points backupsDir at a different mount.
        // Surfaced separately so backup-side warnings target the right disk.
        // `sameAsSaveDir` is true when both paths land on the same filesystem
        // (compared by Stat.dev). Dashboard uses this to decide whether to
        // count file backups against the save/ disk in the storage chart.
        let backupDisk;
        if (backupsDir === DEFAULT_BACKUPS_DIR) {
            backupDisk = { ...disk, path: backupsDir, sameAsSaveDir: true };
        } else {
            const bDisk = await diskFreeStat(backupsDir);
            let sameAsSaveDir = false;
            try {
                const saveStat = require('fs').statSync(saveDir);
                const bStat = require('fs').statSync(backupsDir);
                sameAsSaveDir = saveStat.dev === bStat.dev;
            } catch { /* non-fatal */ }
            backupDisk = { ...bDisk, path: backupsDir, sameAsSaveDir };
        }

        const pageSize = sqliteDb.pragma('page_size', { simple: true });
        const pageCount = sqliteDb.pragma('page_count', { simple: true });
        const freelistCount = sqliteDb.pragma('freelist_count', { simple: true });
        const journalMode = sqliteDb.pragma('journal_mode', { simple: true });
        const autoVacuum = sqliteDb.pragma('auto_vacuum', { simple: true });
        const reclaimable = freelistCount * pageSize;

        const dbBlobSize = kvSize(DB_BLOB_KEY) || 0;

        // Physical storage of the chunked DB blob (and all snapshots, which share
        // chunks). This is where the blob bytes actually live post-chunking — kv
        // holds only a tiny marker, so the chart must count this table separately.
        const chunkStat = sqliteDb.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(data)), 0) AS b FROM chunks').get();
        // Bytes the next gc() would reclaim (true orphans + chunks pinned only by
        // stale/raw-overwritten manifests) — drives the Optimize button.
        const orphanChunkBytes = reclaimableChunkBytes();
        const liveChunked = isDbBlobChunked();

        // Prefix breakdown — split database/ into the live blob vs rotated backups.
        const prefixes = {};
        prefixes[DB_BLOB_KEY] = { totalSize: dbBlobSize, count: dbBlobSize > 0 ? 1 : 0 };
        const backupKeys = kvList(DB_BACKUP_PREFIX);
        let backupTotal = 0;
        let backupOldest = null, backupNewest = null;
        const pluginSize = snapshotPluginSizer();
        for (const k of backupKeys) {
            const sz = (kvSize(k) || 0) + (isSnapshotKey(k) ? pluginSize(k).bytes : 0);
            backupTotal += sz;
            const tsRaw = parseInt(k.slice(DB_BACKUP_PREFIX.length, -4), 10);
            if (Number.isFinite(tsRaw)) {
                const ts = tsRaw * 100;
                if (!backupOldest || ts < backupOldest) backupOldest = ts;
                if (!backupNewest || ts > backupNewest) backupNewest = ts;
            }
        }
        prefixes[DB_BACKUP_PREFIX] = { totalSize: backupTotal, count: backupKeys.length };
        // One bounded SQL result and one table pass replace seven JS arrays plus
        // separate full-KV and backup-estimate scans.
        const kvSummary = kvSummarizePrefixes(ASSET_PREFIXES);
        for (const p of ASSET_PREFIXES) {
            if (p === ARCHIVE_PREFIX) {
                // Chunk-routed rows hold only a marker in kv; report logical size.
                const keys = kvList(p);
                let total = 0;
                for (const k of keys) total += kvSize(k) || 0;
                prefixes[p] = { totalSize: total, count: keys.length };
                continue;
            }
            const summary = kvSummary.prefixes[p];
            prefixes[p] = { totalSize: summary.totalSize, count: summary.count };
        }

        const kvRows = kvSummary.all.count;
        const kvTotalBytes = kvSummary.all.totalSize;

        let fileBackups = { count: 0, totalSize: 0, oldest: null, newest: null };
        try {
            const entries = await fs.readdir(backupsDir, { withFileTypes: true });
            for (const e of entries) {
                if (!e.isFile() || !BACKUP_FILENAME_REGEX.test(e.name)) continue;
                const st = await fs.stat(path.join(backupsDir, e.name));
                fileBackups.count++;
                fileBackups.totalSize += st.size;
                const ts = st.mtimeMs;
                if (!fileBackups.oldest || ts < fileBackups.oldest) fileBackups.oldest = ts;
                if (!fileBackups.newest || ts > fileBackups.newest) fileBackups.newest = ts;
            }
        } catch { /* backups dir may not exist */ }

        // Quick estimates from in-memory cache only — never decode the BLOB just for stats.
        let trashed = { count: 0, expiredCount: 0, available: false };
        const assetCount = prefixes['assets/']?.count || 0;
        let orphan = {
            count: 0,
            totalSize: 0,
            available: false,
            totalCount: assetCount,
            scanLimit: STATS_ORPHAN_SCAN_LIMIT,
            reason: assetCount > STATS_ORPHAN_SCAN_LIMIT ? 'asset-count-limit' : 'database-unavailable',
        };
        let archiveOrphan = { count: 0, totalSize: 0, available: false };
        const stripped = dbCache[DB_HEX_KEY];
        if (stripped && Array.isArray(stripped.characters)) {
            try {
                const rows = listOrphanArchiveRows(stripped);
                archiveOrphan = { count: rows.payloads.length, totalSize: rows.bytes, available: true };
            } catch (error) {
                logger.warn(`[Stats] archive orphan scan skipped: ${error?.message || error}`);
            }
        }
        if (stripped?.characters) {
            const now = Date.now();
            const GRACE = 1000 * 60 * 60 * 24 * 3;
            for (const c of stripped.characters) {
                if (c?.trashTime) {
                    trashed.count++;
                    if (c.trashTime + GRACE < now) trashed.expiredCount++;
                }
            }
            for (const stub of archivedStubsOf(stripped)) {
                if (isValidArchivedAt(stub.trashedAt)) {
                    trashed.count++;
                    if (stub.trashedAt + GRACE < now) trashed.expiredCount++;
                }
            }
            trashed.available = true;
        }
        // `characters` must be an array: a decode failure parks `{}` in dbCache,
        // and walking that yields an empty reference set — which would report
        // every stored asset as an orphan.
        // dbCache holds the stripped (manifest-descriptor) shape, so the
        // walker alone misses every lazy character/module asset — union the
        // live manifests exactly like the purge path does, or the dashboard
        // reports the whole library as orphaned while purge deletes nothing.
        if (stripped && Array.isArray(stripped.characters) && assetCount <= STATS_ORPHAN_SCAN_LIMIT) {
            try {
                const uncleanable = buildUncleanableSet(stripped);
                addLiveManifestRefs(uncleanable, stripped);
                addArchivedCharacterRefs(uncleanable, stripped);
                for (const bn of collectPluginStorageAssetRefs()) uncleanable.add(bn);
                for (const it of kvIterateWithSizes('assets/')) {
                    if (!uncleanable.has(statsBasename(it.key))) {
                        orphan.count++;
                        orphan.totalSize += it.size;
                    }
                }
                orphan.available = true;
                orphan.reason = null;
            } catch (error) {
                logger.warn(`[Stats] orphan scan skipped: ${error?.message || error}`);
                orphan.available = false;
                orphan.reason = 'scan-error';
            }
        }

        // Inlay payload now lives on the filesystem (post-migration) rather
        // than in kv `inlay/*` prefixes. Surface explicitly so the dashboard
        // chart can include it in the inlay slice instead of underreporting.
        const inlayFsBytes = await sumInlayFsBytes();
        // Reuse the filesystem scan instead of walking the inlay directory a
        // second time inside the backup estimator.
        const estimatedBackupSize = await estimateServerBackupSize({
            inlayFsBytes,
            assetBytes: prefixes['assets/'].totalSize,
            inlayMetaBytes: prefixes['inlay_meta/'].totalSize,
        });

        res.json({
            files,
            disk,
            backupDisk,
            sqlite: { pageSize, pageCount, freelistCount, reclaimable, journalMode, autoVacuum },
            chunks: { count: chunkStat.c, bytes: chunkStat.b, orphanBytes: orphanChunkBytes, liveChunked },
            prefixes,
            kvRows,
            kvTotalBytes,
            estimatedBackupSize,
            inlayFsBytes,
            backups: {
                kv: { count: backupKeys.length, totalSize: backupTotal, oldest: backupOldest, newest: backupNewest },
                file: fileBackups,
            },
            trashed,
            orphan,
            archiveOrphan,
            etag: dbEtag,
        });
    } catch (err) { next(err); }
});

app.get('/api/db/stats/characters', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        await queueMutableStorageOperation(async () => {
        await ensureChatStore();
        const raw = kvGet(DB_BLOB_KEY);
        if (!raw) {
            res.json({ characters: [], orphan: { count: 0, totalSize: 0 }, chatBytesNote: 'estimate' });
            return;
        }
        const dbObj = await decodeRisuSave(raw);

        // remotes/<chaId>.local.bin (+ optional .meta sidecar) → bucket by chaId.
        const remoteSize = new Map();
        for (const it of kvIterateWithSizes('remotes/')) {
            const bn = statsBasename(it.key).replace(/\.meta$/, '');
            const chaId = bn.replace(/\.local\.bin$/, '');
            if (chaId) remoteSize.set(chaId, (remoteSize.get(chaId) || 0) + it.size);
        }

        const claimed = new Set();
        const characters = [];
        const list = Array.isArray(dbObj.characters) ? dbObj.characters : [];
        for (const cha of list) {
            if (!cha) continue;
            const refs = [];
            const collect = (v) => { if (v) refs.push(statsBasename(v)); };
            collect(cha.image);
            if (Array.isArray(cha.emotionImages)) for (const em of cha.emotionImages) collect(em?.[1]);
            if (Array.isArray(cha.additionalAssets)) for (const em of cha.additionalAssets) collect(em?.[1]);
            if (cha.vits?.files) for (const k of Object.keys(cha.vits.files)) collect(cha.vits.files[k]);
            if (Array.isArray(cha.ccAssets)) for (const a of cha.ccAssets) collect(a?.uri);

            // Same asset shared across characters is attributed to the first one we see — avoids double-counting.
            let imgBytes = 0;
            for (const bn of refs) {
                if (!bn || claimed.has(bn)) continue;
                const sz = kvStoredSize(`assets/${bn}`);
                if (sz != null) {
                    imgBytes += sz;
                    claimed.add(bn);
                }
            }
            const remoteBytes = remoteSize.get(cha.chaId) || 0;

            // JSON length of each stored body, cached per body (0 when it
            // cannot be serialized).
            let chatBytes = 0;
            for (const chatId of chatBodyStore.chatIds(cha.chaId)) chatBytes += chatBodyStore.jsonLength(cha.chaId, chatId);

            // Card body = the character row minus chats (which we count separately).
            // Asset URIs themselves are tiny strings — leaving them in card body is fine.
            let cardBytes = 0;
            try {
                const { chats: _drop, ...body } = cha;
                cardBytes = JSON.stringify(body).length;
            } catch { /* skip un-serializable */ }

            characters.push({
                chaId: cha.chaId || '',
                name: cha.name || '',
                image: cha.image || '',
                trashed: !!cha.trashTime,
                cardBytes,
                imgBytes: imgBytes + remoteBytes,
                chatBytes,
                totalBytes: cardBytes + imgBytes + remoteBytes + chatBytes,
            });
        }

        // Deactivated characters are not in dbObj.characters; list them from
        // their stubs so the dashboard shows where the bytes went and can
        // offer to re-activate. Sizes come from the archive-meta index.
        for (const stub of archivedStubsOf(dbObj)) {
            let meta = null;
            try { meta = readArchiveMeta(stub.chaId, stub.archivedAt); } catch { meta = null; }
            const refs = meta ? meta.assetRefs : [stub.image];
            let imgBytes = remoteSize.get(stub.chaId) || 0;
            for (const ref of refs) {
                const bn = statsBasename(ref);
                if (!bn || claimed.has(bn)) continue;
                const sz = kvStoredSize(`assets/${bn}`);
                if (sz != null) {
                    imgBytes += sz;
                    claimed.add(bn);
                }
            }
            const cardBytes = meta?.cardBytes ?? 0;
            const chatBytes = meta?.chatBytes ?? 0;
            characters.push({
                chaId: stub.chaId,
                name: stub.name || '',
                image: stub.image || '',
                trashed: isValidArchivedAt(stub.trashedAt),
                archived: true,
                archiveMissing: !meta || !hasArchivePayload(stub.chaId, stub.archivedAt),
                cardBytes,
                imgBytes,
                chatBytes,
                totalBytes: cardBytes + imgBytes + chatBytes,
            });
        }

        // Same fail-closed rule as /api/db/stats: an unreadable reference
        // source must not make the whole library look orphaned.
        let orphan = { count: 0, totalSize: 0, available: false };
        try {
            const uncleanable = buildUncleanableSet(dbObj);
            addLiveManifestRefs(uncleanable, dbObj);
            addArchivedCharacterRefs(uncleanable, dbObj);
            for (const bn of collectPluginStorageAssetRefs()) uncleanable.add(bn);
            let orphanCount = 0, orphanTotal = 0;
            for (const it of kvIterateWithSizes('assets/')) {
                if (!uncleanable.has(statsBasename(it.key))) {
                    orphanCount++;
                    orphanTotal += it.size;
                }
            }
            orphan = { count: orphanCount, totalSize: orphanTotal, available: true };
        } catch (error) {
            logger.warn(`[Stats] per-character orphan scan skipped: ${error?.message || error}`);
        }

        characters.sort((a, b) => b.totalBytes - a.totalBytes);
        res.json({
            characters,
            orphan,
            chatBytesNote: 'JSON.stringify estimate; on-disk msgpack ~0.6×',
            etag: dbEtag,
        });
        });
    } catch (err) { next(err); }
});

// Per-module breakdown — modules live inside database.bin (no separate kv keys
// for module bodies), so size = JSON.stringify of the module + sum of its
// referenced assets. Assets attribution is independent from /characters; an
// asset shared between a character and a module would be counted in both.
app.get('/api/db/stats/modules', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const raw = kvGet(DB_BLOB_KEY);
        if (!raw) {
            res.json({ modules: [] });
            return;
        }
        const dbObj = await decodeRisuSave(raw);
        const list = Array.isArray(dbObj.modules) ? dbObj.modules : [];

        const modules = [];
        for (const m of list) {
            if (!m) continue;

            let bodyBytes = 0;
            try {
                const { assets: _drop, ...body } = m;
                bodyBytes = JSON.stringify(body).length;
            } catch { /* skip un-serializable */ }

            let assetBytes = 0;
            const seen = new Set();
            if (Array.isArray(m.assets)) {
                for (const a of m.assets) {
                    const bn = statsBasename(a?.[1]);
                    if (!bn || seen.has(bn)) continue;
                    seen.add(bn);
                    const sz = kvStoredSize(`assets/${bn}`);
                    if (sz != null) assetBytes += sz;
                }
            }

            modules.push({
                id: m.id || m.namespace || m.name || '',
                name: m.name || m.namespace || '',
                bodyBytes,
                assetBytes,
                totalBytes: bodyBytes + assetBytes,
            });
        }

        modules.sort((a, b) => b.totalBytes - a.totalBytes);
        res.json({ modules, etag: dbEtag });
    } catch (err) { next(err); }
});

// Delete every assets/* row no reference in the database points at. The count
// shown by /api/db/stats comes from the in-memory stripped cache; this pass
// recomputes from the persisted blob instead, so the deletion is decided by the
// same bytes a backup would carry rather than by cache state.
app.post('/api/db/assets/purge-orphans', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const result = await queueMutableStorageOperation(async () => {
            const sweep = await computeAssetSweep({ includeAssets: true, checkpointLabel: 'PurgeOrphans' });
            if (sweep.error) return sweep;
            return { ok: true, deleted: sweep.deleted, bytes: sweep.bytes, scanned: sweep.scanned };
        });
        if (result.error) return res.status(400).json(result);
        logger.info(`[PurgeOrphans] removed ${result.deleted}/${result.scanned} assets (${result.bytes} bytes)`);
        res.json(result);
    } catch (err) { next(err); }
});

// ── Cancellable client imports (src/ts/importTransaction.ts) ────────────────
//
// A large CHARX install tags its asset writes with an import id. Cancelling it
// deletes the objects that import created and nothing else wrote since, after
// the orphan purge's reference scan plus an exact token scan of the whole
// database; everything else stays (import-asset-journal.cjs).

// The import id of a tagged asset write: null when untagged, false after
// answering a malformed or finished one.
function readImportIdHeader(req, res) {
    const value = req.headers['x-import-id'];
    if (value === undefined || value === '') return null;
    if (!isImportId(value)) {
        res.status(400).json({ error: 'Invalid import id' });
        return false;
    }
    if (importAssetJournal.isClosed(value)) {
        res.status(409).json({ error: 'This import was cancelled or already finished', code: 'IMPORT_CLOSED' });
        return false;
    }
    return value;
}

// isReferenced for a rollback, or null when the scan is incomplete (then the
// rollback deletes nothing).
async function importRollbackReferenceCheck() {
    const references = await collectPersistedAssetReferences();
    if (references.error) {
        logger.warn(`[ImportRollback] reference scan failed, keeping every asset: ${references.error}`);
        return null;
    }
    const { dbObj, uncleanable } = references;
    // Cold-storage bodies are not in the blob: their references are unknown.
    if (dbObj.characters.some((character) => character?.coldstorage)) {
        logger.warn('[ImportRollback] cold-stored characters present, keeping every asset');
        return null;
    }
    // A walk that finds nothing in a populated database read a shape it does
    // not understand (computeAssetSweep refuses the same way).
    if (uncleanable.size === 0 && (dbObj.characters.length > 0 || (dbObj.modules?.length ?? 0) > 0)) {
        logger.warn('[ImportRollback] reference scan found no references, keeping every asset');
        return null;
    }
    for (const bn of collectPluginStorageAssetRefs()) uncleanable.add(bn);
    // Exact assets/... and external://... tokens anywhere in the database
    // (HTML, CSS, scripts, chat text), beyond the structured fields.
    const embedded = collectEmbeddedAssetReferenceCounts(dbObj);
    return (key) => {
        if (embedded.has(key)) return true;
        const name = key.startsWith('assets/') ? statsBasename(key) : key.slice(key.lastIndexOf('/') + 1);
        return uncleanable.has(name);
    };
}

app.post('/api/import-journal/begin', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        importAssetJournal.begin(req.body?.id);
        // Opened while storage is being rewritten: never delete on cancel.
        if (exclusiveStorageReason || externalAssetMigrationInProgress || importInProgress) {
            importAssetJournal.markUnsafe(exclusiveStorageReason || 'storage operation in progress');
        }
        res.json({ ok: true });
    } catch (err) {
        if (err?.statusCode) return res.status(err.statusCode).json({ error: err.message });
        next(err);
    }
});

app.post('/api/import-journal/commit', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        importAssetJournal.commit(req.body?.id);
        res.json({ ok: true });
    } catch (err) {
        if (err?.statusCode) return res.status(err.statusCode).json({ error: err.message });
        next(err);
    }
});

app.post('/api/import-journal/rollback', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    const id = req.body?.id;
    if (!isImportId(id)) return res.status(400).json({ error: 'Invalid import id' });
    try {
        let runtime = null;
        // The reference scan and internal deletes run in the storage queue;
        // external objects are deleted after it, under their key locks.
        const result = await importAssetJournal.rollback(id, {
            storageQueue: queueMutableStorageOperation,
            referenceCheck: importRollbackReferenceCheck,
            removeInternal: (keys) => {
                sqliteDb.transaction(() => {
                    for (const key of keys) kvDel(key);
                })();
            },
            removeExternal: async (uri) => {
                runtime ??= await getExternalAssetRuntime();
                return (await runtime.service.discardImported(uri)).removed;
            },
        });
        logger.info(`[ImportRollback] ${id}: removed ${result.removed}, kept ${result.kept}${result.unknown ? ' (journal unknown)' : ''}`);
        res.json({ ok: true, ...result });
    } catch (err) { next(err); }
});

app.post('/api/db/assets/auto-sweep', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const includeAssets = req.body?.assets === true;
        const result = await queueMutableStorageOperation(async () => {
            return computeAssetSweep({
                includeAssets,
                assetGraceMs: AUTO_SWEEP_GRACE_MS,
                includeRemotes: true,
                checkpointLabel: 'AutoSweep',
            });
        });
        if (result.error) return res.status(400).json(result);
        logger.info(`[AutoSweep] removed assets=${result.assetsDeleted}, remotes=${result.remotesDeleted}, scanned=${result.scanned}, bytes=${result.bytes}`);
        res.json(result);
    } catch (err) { next(err); }
});

app.post('/api/db/optimize', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const saveDir = path.join(process.cwd(), 'save');
        const dbFilePath = path.join(saveDir, 'risuai.db');
        const preDbSize = statSafe(dbFilePath)?.size ?? 0;

        // VACUUM peaks at ~2x the DB size on disk: the transient copy it builds
        // (routed to the save dir via SQLITE_TMPDIR) plus the WAL inflating to
        // roughly the full DB while the copy is written back.
        const { free } = await diskFreeStat(saveDir);
        if (preDbSize > 0 && free != null && free < preDbSize * 2.2) {
            return res.status(400).json({
                error: 'Insufficient disk space for VACUUM',
                required: Math.ceil(preDbSize * 2.2),
                free,
            });
        }

        const result = await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            const t0 = Date.now();
            // Reclaim chunks orphaned by edits/snapshot rotation before VACUUM, so
            // their pages get compacted in the same pass. Serialized with saves by
            // the surrounding queueStorageOperation.
            let gcDeleted = 0;
            try { gcDeleted = gcChunks(); } catch (e) { logger.warn('[Optimize] chunk gc failed:', e?.message || e); }
            try { checkpointWal('TRUNCATE'); } catch (e) { logger.warn('[Optimize] checkpoint failed:', e?.message || e); }
            // VACUUM copies the entire DB into a transient database that honors
            // temp_store. With the session-wide temp_store=MEMORY that copy
            // lands in RAM and OOM-kills the process on multi-GB DBs, so spill
            // it to disk (SQLITE_TMPDIR = save dir) for the duration.
            sqliteDb.pragma('temp_store = FILE');
            try {
                sqliteDb.exec('VACUUM');
            } finally {
                sqliteDb.pragma('temp_store = MEMORY');
            }
            // VACUUM streams the whole DB through the WAL; without this checkpoint the
            // -wal file stays inflated until the next 5-min background TRUNCATE.
            try { checkpointWal('TRUNCATE'); } catch (e) { logger.warn('[Optimize] post-VACUUM checkpoint failed:', e?.message || e); }
            const elapsed = Date.now() - t0;
            const postDbSize = statSafe(dbFilePath)?.size ?? 0;
            return {
                ok: true,
                elapsedMs: elapsed,
                preDbSize,
                postDbSize,
                reclaimed: Math.max(0, preDbSize - postDbSize),
                chunksReclaimed: gcDeleted,
            };
        });
        res.json(result);
    } catch (err) { next(err); }
});

app.post('/api/db/wal-checkpoint', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const saveDir = path.join(process.cwd(), 'save');
        const walFilePath = path.join(saveDir, 'risuai.db-wal');
        const preWalSize = statSafe(walFilePath)?.size ?? 0;

        const result = await queueMutableStorageOperation(async () => {
            await flushPendingDb();
            const t0 = Date.now();
            checkpointWal('TRUNCATE');
            const elapsed = Date.now() - t0;
            const postWalSize = statSafe(walFilePath)?.size ?? 0;
            return {
                ok: true,
                elapsedMs: elapsed,
                preWalSize,
                postWalSize,
                reclaimed: Math.max(0, preWalSize - postWalSize),
            };
        });
        res.json(result);
    } catch (err) { next(err); }
});

// ── Snapshot list (database/dbbackup-* keys) ─────────────────────────────────

app.get('/api/db/snapshots/limits', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const { maxCount, maxBytes } = getSnapshotLimits();
        const intervalMs = getConfiguredSnapshotIntervalMs();
        const usage = snapshotUsage();
        res.json({
            maxCount,
            maxBytes,
            intervalMs,
            intervalOptions: SNAPSHOT_INTERVAL_OPTIONS_MS,
            currentCount: usage.count,
            currentBytes: usage.bytes,
            logicalBytes: usage.logicalBytes,
            bounds: {
                minCount: SNAPSHOT_LIMIT_MIN_COUNT,
                maxCount: SNAPSHOT_LIMIT_MAX_COUNT,
                minBytes: SNAPSHOT_LIMIT_MIN_BYTES,
                maxBytes: SNAPSHOT_LIMIT_MAX_BYTES,
            },
            defaults: {
                count: SNAPSHOT_LIMIT_DEFAULT_COUNT,
                bytes: SNAPSHOT_LIMIT_DEFAULT_BYTES,
                intervalMs: SNAPSHOT_INTERVAL_DEFAULT_MS,
            },
        });
    } catch (err) { next(err); }
});

app.put('/api/db/snapshots/limits', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const rawCount = Number(req.body?.maxCount);
        const rawBytes = Number(req.body?.maxBytes);
        const hasInterval = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'intervalMs');
        const rawInterval = hasInterval ? Number(req.body.intervalMs) : null;
        if (!Number.isFinite(rawCount) || rawCount < SNAPSHOT_LIMIT_MIN_COUNT || rawCount > SNAPSHOT_LIMIT_MAX_COUNT) {
            return res.status(400).json({ error: `maxCount out of range (${SNAPSHOT_LIMIT_MIN_COUNT}-${SNAPSHOT_LIMIT_MAX_COUNT})` });
        }
        if (!Number.isFinite(rawBytes) || rawBytes < SNAPSHOT_LIMIT_MIN_BYTES || rawBytes > SNAPSHOT_LIMIT_MAX_BYTES) {
            return res.status(400).json({ error: `maxBytes out of range` });
        }
        if (hasInterval && !isAllowedSnapshotInterval(rawInterval)) {
            return res.status(400).json({
                error: `intervalMs must be one of: ${SNAPSHOT_INTERVAL_OPTIONS_MS.join(', ')}`,
            });
        }
        const maxCount = Math.floor(rawCount);
        const maxBytes = Math.floor(rawBytes);
        await queueMutableStorageOperation(async () => {
            kvSet(SNAPSHOT_LIMIT_COUNT_KEY, Buffer.from(String(maxCount), 'utf-8'));
            kvSet(SNAPSHOT_LIMIT_BYTES_KEY, Buffer.from(String(maxBytes), 'utf-8'));
            if (hasInterval) {
                kvSet(SNAPSHOT_INTERVAL_KEY, Buffer.from(String(rawInterval), 'utf-8'));
            }
            const trim = trimSnapshotsToLimits();
            const usage = snapshotUsage();
            res.json({
                maxCount, maxBytes,
                intervalMs: getConfiguredSnapshotIntervalMs(),
                intervalOptions: SNAPSHOT_INTERVAL_OPTIONS_MS,
                currentCount: usage.count,
                currentBytes: usage.bytes,
                logicalBytes: usage.logicalBytes,
                removed: trim.removed,
            });
        });
    } catch (err) { next(err); }
});

app.get('/api/db/snapshots', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        const pluginSize = snapshotPluginSizer();
        const out = listSnapshotKeys().map((key) => {
            const tsRaw = parseInt(key.slice(DB_BACKUP_PREFIX.length, -4), 10);
            const ts = Number.isFinite(tsRaw) ? tsRaw * 100 : null;
            // Logical size — the full data this snapshot represents (the whole DB),
            // not its marginal on-disk cost. Users expect "this backup = my 53 MB
            // DB"; the dedup win is shown once, as the section's savings figure.
            // (kvSize reassembles via the manifest; the marker's 13 bytes are not
            // what a user wants to see for a full backup.) Trimming still sizes by
            // snapshotFootprints in db.cjs, so this display change can't over-trim.
            return { key, size: (kvSize(key) || 0) + pluginSize(key).bytes, timestamp: ts };
        }).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
        res.json({ snapshots: out });
    } catch (err) { next(err); }
});

app.delete('/api/db/snapshots', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const key = typeof req.query?.key === 'string' ? req.query.key : '';
        // Exact snapshot shape only — never let this endpoint touch other kv
        // keys, nor derive a plugin snapshot id from a malformed name.
        if (!isSnapshotKey(key)) {
            return res.status(400).json({ error: 'Invalid snapshot key' });
        }
        await queueMutableStorageOperation(async () => {
            deleteSnapshot(key);
            res.json({ ok: true });
        });
    } catch (err) { next(err); }
});

// Restore a snapshot atomically server-side: copy snapshot blob → live blob,
// invalidate caches, rebuild chat store. Client-side setDatabase + reload is
// racy because the patch-sync save loop is debounced and the reload can fire
// before the snapshot data lands on disk.
app.post('/api/db/snapshots/restore', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const key = typeof req.body?.key === 'string' ? req.body.key : '';
        if (!isSnapshotKey(key)) {
            return res.status(400).json({ error: 'Invalid snapshot key' });
        }
        // Fast preflight only (sizes, without reading the whole blob). The
        // authoritative check is repeated inside the storage queue below so a
        // queued delete cannot race this restore.
        if (kvSize(key) == null) return res.status(404).json({ error: 'Snapshot not found' });
        let snapshotMissing = false;
        await queueMutableStorageOperation(async () => {
            restoringSnapshotKey = key;
            try {
                // Drain any pending debounced persist first — same pattern as
                // /api/db/optimize. Without this, an in-flight save could land
                // after kvCopyValue and overwrite the restored snapshot.
                await flushPendingDb();
            } finally {
                restoringSnapshotKey = null;
            }
            // A delete may have run while this waited in the queue. Copying a
            // missing snapshot is a silent no-op that would still wipe the
            // live plugin storage below, so stop here instead.
            if (kvSize(key) == null) {
                snapshotMissing = true;
                return;
            }
            // Blob and plugin rows come back together: the live plugin set is
            // replaced by exactly the snapshot's (empty for a pre-split
            // snapshot, whose data the decode below re-splits from the blob).
            sqliteDb.transaction(() => {
                kvCopyValue(key, DB_BLOB_KEY);
                pluginStorage.restoreFrom(snapshotPluginId(key));
            })();
            invalidateDbCache();
            // Snapshot may pre-date the remote-block migration. Clear the marker
            // so migrateRemoteBlocksIfNeeded re-evaluates against the restored
            // bytes instead of skipping based on the prior post-migration state.
            kvDel(REMOTE_MIGRATION_MARKER_KEY);
            // Pre-warm chat store from the just-restored blob so subsequent
            // /api/read fetches and patch-sync baselines see the new data.
            // Use decodeDatabaseWithPersistentChatIds so it runs the migration
            // (now unmarked) and refreshes stale raw if the snapshot was a
            // REMOTE-block format.
            try {
                const raw = kvGet(DB_BLOB_KEY);
                if (raw) {
                    const dbObj = await decodeDatabaseWithPersistentChatIds(raw, {
                        createBackup: false,
                    });
                    await initChatStoreFromDisk(dbObj);
                    // Migration may have rewritten database.bin — etag must
                    // reflect the post-migration bytes the next /api/read sends.
                    const finalRaw = kvGet(DB_BLOB_KEY);
                    if (finalRaw) dbEtag = computeBufferEtag(Buffer.from(finalRaw));
                }
            } catch (e) {
                logger.warn('[Snapshot restore] post-restore decode failed:', e?.message || e);
            }
            // The flush above may have left one snapshot over the limits
            // while the restored one was protected. Trimmed only now, after
            // the cache is invalidated: a trim failure must not leave the old
            // dbCache in place over the restored blob.
            trimSnapshotsToLimits();
        });
        if (snapshotMissing) {
            return res.status(404).json({ error: 'Snapshot not found' });
        }
        res.json({ ok: true });
    } catch (err) { next(err); }
});

// ── Boot-time backup reminder ───────────────────────────────────────────────

const BOOT_REMINDER_KEY = 'config/boot-backup-reminder';

function readBootReminder() {
    try {
        const raw = kvGet(BOOT_REMINDER_KEY);
        if (!raw) return false;
        return Buffer.from(raw).toString('utf-8').trim() === '1';
    } catch { return false; }
}

app.get('/api/backup/boot-reminder', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        res.json({ enabled: readBootReminder() });
    } catch (err) { next(err); }
});

app.put('/api/backup/boot-reminder', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const enabled = !!req.body?.enabled;
        await queueMutableStorageOperation(async () => {
            kvSet(BOOT_REMINDER_KEY, Buffer.from(enabled ? '1' : '0', 'utf-8'));
            res.json({ enabled });
        });
    } catch (err) { next(err); }
});

// ── Backup directory configuration ──────────────────────────────────────────

app.get('/api/backup/server/path', async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    try {
        res.json({
            path: backupsDir,
            default: DEFAULT_BACKUPS_DIR,
            isDefault: backupsDir === DEFAULT_BACKUPS_DIR,
        });
    } catch (err) { next(err); }
});

app.put('/api/backup/server/path', rejectDuringExclusiveStorage, async (req, res, next) => {
    if (!await checkAuth(req, res)) return;
    if (!checkActiveSession(req, res)) return;
    try {
        const next = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
        if (!next) {
            return res.status(400).json({ error: 'Path required' });
        }
        const resolved = path.resolve(next);
        if (isManagedBackupPath(resolved)) {
            return res.status(400).json({
                error: 'Backup path cannot be inside PocketRisu app files. Choose a separate folder such as data/backups.',
            });
        }
        await queueMutableStorageOperation(async () => {
            // Ensure parent exists / target is writable. Create the dir if missing.
            try {
                if (!existsSync(resolved)) {
                    mkdirSync(resolved, { recursive: true });
                }
                const probe = path.join(resolved, `.risu-write-probe-${Date.now()}`);
                require('fs').writeFileSync(probe, '');
                require('fs').unlinkSync(probe);
            } catch (e) {
                return res.status(400).json({ error: 'Path is not writable: ' + (e?.message || String(e)) });
            }
            const previous = backupsDir;
            backupsDir = resolved;
            kvSet(BACKUP_PATH_CONFIG_KEY, Buffer.from(resolved, 'utf-8'));
            writeBackupPathMarker(resolved);
            res.json({
                path: backupsDir,
                previous,
                default: DEFAULT_BACKUPS_DIR,
                isDefault: backupsDir === DEFAULT_BACKUPS_DIR,
            });
        });
    } catch (err) { next(err); }
});

// ── Inlay bulk compression endpoint ──────────────────────────────────────────
const COMPRESS_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp']);

app.post('/api/inlays/compress', sessionAuthMiddleware, async (req, res) => {
    if (!checkActiveSession(req, res)) return;
    const quality = typeof req.body?.quality === 'number' ? req.body.quality : 85;
    const storageReason = 'inlay compression';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
    });

    const send = (data) => {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    try {
        const files = await listInlayFiles();
        const imageFiles = [];

        for (const entry of files) {
            if (!COMPRESS_IMAGE_EXTS.has(entry.ext)) continue;
            const sidecar = await readInlaySidecar(entry.id);
            if (sidecar && sidecar.type !== 'image') continue;
            imageFiles.push(entry);
        }

        const total = imageFiles.length;
        let compressed = 0;
        let skipped = 0;
        let totalSaved = 0;

        const vips = await getVips()

        for (let i = 0; i < imageFiles.length; i++) {
            const entry = imageFiles[i];
            try {
                const original = await fs.readFile(entry.filePath);
                const img = vips.Image.newFromBuffer(original)
                let webpBuf
                try {
                    const out = img.writeToBuffer('.webp', { Q: quality })
                    webpBuf = Buffer.from(out);
                } finally {
                    img.delete()
                }

                if (webpBuf.length < original.length) {
                    const sidecar = await readInlaySidecar(entry.id);
                    const info = sidecar || {};
                    await writeInlayFile(entry.id, 'webp', webpBuf, { ...info, ext: 'webp' });
                    // invalidate thumbnail cache
                    kvDel(`inlay_thumb/${entry.id}`);
                    const saved = original.length - webpBuf.length;
                    totalSaved += saved;
                    compressed++;
                } else {
                    skipped++;
                }
            } catch {
                skipped++;
            }

            send({ type: 'progress', current: i + 1, total, compressed, skipped, totalSaved });
        }

        send({ type: 'done', total, compressed, skipped, totalSaved });
    } catch (err) {
        send({ type: 'error', message: err?.message || 'Unknown error' });
    } finally {
        endExclusiveStorage(storageReason);
    }

    res.end();
});

// ── Public stats proxy ───────────────────────────────────────────────────────
app.get('/api/public-stats', async (req, res) => {
    if (PUBLIC_STATS_DISABLED) return res.json({ disabled: true });
    try {
        const r = await fetch(PUBLIC_STATS_URL);
        if (!r.ok) { res.status(r.status).json({ error: 'upstream error' }); return; }
        const data = await r.json();
        res.json(data);
    } catch {
        res.status(502).json({ error: 'fetch failed' });
    }
});

// ── Supporters proxy (Patreon list via update worker) ───────────────────────
const SUPPORTERS_URL = UPDATE_CHECK_URL.replace(/\/check$/, '/supporters');
const SUPPORTER_NAME_URL = UPDATE_CHECK_URL.replace(/\/check$/, '/patreon/name');
let supportersCache = { at: 0, data: null };
app.get('/api/supporters', async (req, res) => {
    if (UPDATE_CHECK_DISABLED) { res.json({ disabled: true, supporters: [], tiers: [] }); return; }
    if (supportersCache.data && Date.now() - supportersCache.at < 60_000) { res.json(supportersCache.data); return; }
    try {
        const r = await fetch(SUPPORTERS_URL);
        if (!r.ok) { res.status(r.status).json({ error: 'upstream error' }); return; }
        const data = await r.json();
        data.nameUrl = SUPPORTER_NAME_URL;
        supportersCache = { at: Date.now(), data };
        res.json(data);
    } catch {
        res.status(502).json({ error: 'fetch failed' });
    }
});

// ── The laptop's remote switch (laptop-switch.cjs) ───────────────────────────
// POCKETRISU_REMOTE_SWITCH_URL: tests point it at a stand-in switch.
const LAPTOP_SWITCH_URL = process.env.POCKETRISU_REMOTE_SWITCH_URL || DEFAULT_SWITCH_URL;

// When someone last used the app. Only for the switch on this machine.
app.get('/api/laptop/activity', (req, res) => {
    if (!isTrueLoopbackRequest(req)) return res.status(403).json({ error: 'localhost only' });
    res.set('Cache-Control', 'no-store').json(laptopUse.snapshot());
});

// "Someone is reading or typing" from the page (src/ts/laptopUseBeat.ts):
// the use tracker above counts it like any request, so the switch does not
// put the laptop to sleep under a phone that only reads (2026-10-14).
app.post('/api/laptop/use', (req, res) => {
    res.status(204).end();
});

// The sidebar's reload button: have the switch stop this server, pull, build
// if needed and start it again. 503 when there is no switch for this install;
// the page then just reloads.
app.post('/api/laptop/restart', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    const { status, body } = await requestLaptopRestart({ switchUrl: LAPTOP_SWITCH_URL });
    if (status === 202 || (status === 409 && body?.result === 'busy')) {
        // Where the page reads the launcher's progress while this server is
        // down: the switch itself on this machine, its Tailscale Serve path
        // (same origin) from anywhere else.
        const log = isTrueLoopbackRequest(req) ? LAPTOP_SWITCH_URL : '/pocketrisu-control';
        return res.status(202).json({ result: status === 202 ? 'started' : 'busy', log });
    }
    res.status(503).json({ result: 'unavailable', switchStatus: status, reason: body?.result ?? body?.error ?? null });
});

// ── Update check endpoint ────────────────────────────────────────────────────
app.get('/api/update-check', async (req, res) => {
    const currentVersion = getCurrentVersion();
    if (UPDATE_CHECK_DISABLED) {
        res.json({ currentVersion, hasUpdate: false, severity: 'none', disabled: true, deploymentType, canSelfUpdate: false });
        return;
    }
    const result = await fetchLatestRelease(req.query.lang);
    const response = result || { currentVersion, hasUpdate: false, severity: 'none' };
    response.deploymentType = deploymentType;
    response.canSelfUpdate = deploymentType === 'portable'
        && !!response.hasUpdate
        && !response.manualOnly
        && !!getSelfUpdateAssetInfo(response.latestVersion);
    res.json(response);
});

// ── Self-update endpoint (portable only) ─────────────────────────────────────
let selfUpdateInProgress = false;

app.post('/api/self-update', async (req, res) => {
    if (!await checkAuth(req, res)) return;

    if (deploymentType !== 'portable') {
        res.status(400).json({ error: 'Self-update is only available for portable deployments' });
        return;
    }
    if (importInProgress || risuAccountImport.isBlocking()) {
        res.status(409).json({ error: 'Cannot self-update while an import is in progress' });
        return;
    }
    if (selfUpdateInProgress) {
        res.status(409).json({ error: 'Update already in progress' });
        return;
    }
    const storageReason = 'self update';
    if (!await acquireExclusiveStorage(storageReason)) {
        return res.status(409).json({ error: `Storage is already locked for ${exclusiveStorageReason}` });
    }
    selfUpdateInProgress = true;
    const updateAbort = new AbortController();
    const updateTimeout = setTimeout(
        () => updateAbort.abort(new Error('Self update timed out')),
        Math.max(60_000, Number(process.env.RISU_SELF_UPDATE_TIMEOUT_MS) || 30 * 60 * 1000),
    );

    // Track client disconnect — used to abort download, but NOT to release the lock.
    // The lock stays held until the update fully completes or fails, preventing
    // a second request from touching the same install directory concurrently.
    let clientDisconnected = false;
    res.on('close', () => {
        clientDisconnected = true;
        updateAbort.abort(new Error('Client disconnected'));
        console.log('[Update] Client disconnected (update continues if past download stage).');
    });

    // NDJSON streaming response
    res.writeHead(200, {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache',
        'X-Accel-Buffering': 'no',
    });
    const send = (step, progress, message) => {
        try { res.write(JSON.stringify({ step, progress, message }) + '\n'); } catch {}
    };

    let tmpDir = null;
    try {
        // 1. Check update
        send('checking', 0, 'Checking for updates...');
        const updateInfo = await fetchLatestRelease(undefined, { signal: updateAbort.signal });
        if (!updateInfo?.hasUpdate) {
            send('done', 100, 'Already up to date.');
            res.end();
            selfUpdateInProgress = false;
            clearTimeout(updateTimeout);
            endExclusiveStorage(storageReason);
            return;
        }

        const targetVersion = updateInfo.latestVersion;
        if (typeof targetVersion !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(targetVersion)) {
            throw new Error(`Invalid release version string: ${String(targetVersion)}`);
        }
        const assetInfo = getSelfUpdateAssetInfo(targetVersion);
        if (!assetInfo) {
            throw new Error(`No release asset for ${process.platform}-${process.arch}`);
        }

        // 2. Download
        tmpDir = path.join(os.tmpdir(), `risu-update-${Date.now()}`);
        await fs.mkdir(tmpDir, { recursive: true });
        const archivePath = path.join(tmpDir, assetInfo.filename);

        send('downloading', 0, 'Starting download...');
        const dlRes = await fetch(assetInfo.url, { redirect: 'follow', signal: updateAbort.signal });
        if (!dlRes.ok) throw new Error(`Download failed: ${dlRes.status} ${dlRes.statusText}`);

        const totalSize = parseInt(dlRes.headers.get('content-length'), 10) || 0;
        const fileStream = require('fs').createWriteStream(archivePath);
        let downloaded = 0;
        let lastPct = -1;

        const progress = new Transform({
            transform(chunk, _enc, cb) {
                if (clientDisconnected) { cb(new Error('Client disconnected')); return; }
                downloaded += chunk.length;
                if (totalSize > 0) {
                    const pct = Math.round((downloaded / totalSize) * 100);
                    if (pct >= lastPct + 5) {
                        lastPct = pct;
                        const dlMB = (downloaded / 1048576).toFixed(0);
                        const totalMB = (totalSize / 1048576).toFixed(0);
                        send('downloading', pct, `Downloading... ${pct}% (${dlMB}/${totalMB} MB)`);
                    }
                }
                cb(null, chunk);
            },
        });
        await pipeline(Readable.fromWeb(dlRes.body), progress, fileStream);
        send('downloading', 100, 'Download complete.');

        // 3. Extract
        send('extracting', null, 'Extracting...');
        const extractDir = path.join(tmpDir, 'extracted');
        await fs.mkdir(extractDir, { recursive: true });

        if (process.platform === 'win32') {
            try {
                // Windows 10 1803+ has tar.exe built-in, handles zip, much faster than PowerShell
                execFileSync('tar', ['-xf', archivePath, '-C', extractDir], { timeout: 300000 });
            } catch {
                execFileSync(
                    'powershell',
                    ['-NoProfile', '-Command', 'Expand-Archive -Force -LiteralPath $env:PR_ZIP -DestinationPath $env:PR_DEST'],
                    { timeout: 300000, env: { ...process.env, PR_ZIP: archivePath, PR_DEST: extractDir } },
                );
            }
        } else {
            execFileSync('tar', ['-xzf', archivePath, '-C', extractDir], { timeout: 300000 });
        }

        // Resolve possibly nested root directory (same as updater.cjs resolveExtractedRoot)
        const entries = await fs.readdir(extractDir);
        let sourceDir = extractDir;
        if (entries.length === 1) {
            const candidate = path.join(extractDir, entries[0]);
            if ((await fs.stat(candidate)).isDirectory()) sourceDir = candidate;
        }

        // 4. Validate extracted package (mirrors updater.cjs validateExtractedRoot)
        const REQUIRED_ENTRIES = ['dist', 'server', 'package.json'];
        const REQUIRED_DIST_FILES = ['index.html'];
        for (const entry of REQUIRED_ENTRIES) {
            try { await fs.access(path.join(sourceDir, entry)); }
            catch { throw new Error(`Downloaded package is missing required entry: ${entry}`); }
        }
        for (const file of REQUIRED_DIST_FILES) {
            try { await fs.access(path.join(sourceDir, 'dist', file)); }
            catch { throw new Error(`Downloaded package is missing dist/${file}`); }
        }
        if (process.platform === 'win32') {
            try { await fs.access(path.join(sourceDir, 'bin')); }
            catch { throw new Error('Downloaded Windows package is missing bin/'); }
        }

        // 5. Replace files (follows updater.cjs Phase 1-4 pattern)
        // Stop tunnel before replacing files to avoid file lock issues
        stopTunnel();
        send('replacing', null, 'Replacing files...');
        const appDir = process.cwd();
        const isWin = process.platform === 'win32';
        const updateTmp = path.join(appDir, '.update-tmp');

        // Restore from a previous interrupted update only when its in-progress
        // marker is still there. A leftover backup/ alone is not proof of an
        // interrupted update: on Windows the running launcher exe keeps
        // backup/PocketRisu.exe locked, so the restart script's rmdir leaves
        // the folder behind after a SUCCESSFUL update — restoring from it
        // would roll the app back to the previous version.
        const prevBackup = path.join(updateTmp, 'backup');
        const inProgressMarker = path.join(updateTmp, 'in-progress');
        if (existsSync(inProgressMarker) && existsSync(prevBackup)) {
            console.log('[Update] Restoring files from previous interrupted update...');
            await restoreBackup(prevBackup, appDir);
        }
        await fs.rm(updateTmp, { recursive: true, force: true }).catch(() => {});
        await fs.mkdir(updateTmp, { recursive: true });

        // Carry over SSL certificates into new package before swap
        const sslSrc = path.join(appDir, 'server', 'node', 'ssl', 'certificate');
        try {
            await fs.access(sslSrc);
            const sslDst = path.join(sourceDir, 'server', 'node', 'ssl', 'certificate');
            await fs.mkdir(path.dirname(sslDst), { recursive: true });
            await fs.cp(sslSrc, sslDst, { recursive: true });
        } catch { /* no user certs */ }

        // Keep set — matches updater.cjs + user data/config that must survive updates
        const keep = new Set(['save', 'backups', 'external-assets', '.installed-version', '.installed-manifest', '.update-tmp', 'scripts', '.env', '.npmrc', '.portable']);
        if (isWin) keep.add('bin');
        const customBackupKeep = customBackupKeepEntry(appDir);
        if (customBackupKeep && !keep.has(customBackupKeep)) {
            console.log(`[Self-Update] Preserving custom backup directory: ${customBackupKeep}/`);
            keep.add(customBackupKeep);
        }

        // Managed set — only entries the app shipped (new package contents ∪
        // previously recorded manifest) may be removed. Anything else in the
        // app root is a user file and must survive the update untouched.
        const manifestPath = path.join(appDir, '.installed-manifest');
        let oldManifest = [];
        let hasOldManifest = false;
        try {
            oldManifest = (await fs.readFile(manifestPath, 'utf-8'))
                .split('\n').map(s => s.trim()).filter(Boolean);
            hasOldManifest = true;
        } catch { /* pre-manifest install */ }
        const newEntries = await fs.readdir(sourceDir);
        const managed = new Set([...newEntries, ...oldManifest]);

        // A user file whose name collides with an entry the new release
        // introduces would be overwritten in Phase 2 — evacuate it to backups/
        // instead of losing it. Only decidable when a previous manifest exists.
        const isConflict = (e) => hasOldManifest
            && !oldManifest.includes(e) && newEntries.includes(e);
        const conflictDir = path.join(appDir, 'backups', `update-conflict-v${targetVersion}`);
        // A retried update may have evacuated the same name before — never overwrite
        const conflictDest = (e) => {
            let dest = path.join(conflictDir, e);
            for (let n = 1; existsSync(dest); n++) dest = path.join(conflictDir, `${e}.${n}`);
            return dest;
        };

        // Phase 1: move old files to backup — rollback immediately on any failure
        const backupDir = path.join(updateTmp, 'backup');
        await fs.mkdir(backupDir, { recursive: true });
        // Marks "app files are mid-replacement": present from the first move
        // until the new files are verified in place. Only then does a leftover
        // backup/ mean an interrupted update (see the restore check above).
        await fs.writeFile(inProgressMarker, `v${targetVersion}`);

        const preserved = [];
        const oldEntries = await fs.readdir(appDir);
        for (const e of oldEntries) {
            if (keep.has(e)) continue;
            if (!managed.has(e)) { preserved.push(e); continue; }
            try {
                if (isConflict(e)) {
                    console.log(`[Update] User file "${e}" collides with a new app file — moving it to backups/update-conflict-v${targetVersion}/`);
                    await fs.mkdir(conflictDir, { recursive: true });
                    await moveAcrossVolumes(path.join(appDir, e), conflictDest(e));
                    continue;
                }
                await fs.rename(path.join(appDir, e), path.join(backupDir, e));
            } catch (backupErr) {
                logger.error(`[Update] Failed to back up ${e}: ${backupErr.message}`);
                console.log('[Update] Restoring files already moved to backup...');
                await restoreBackup(backupDir, appDir);
                throw new Error(isWin
                    ? 'Update failed: some files are in use. Close RisuAI first, then try again.'
                    : 'Update failed: some files are in use. Stop the server first, then try again.');
            }
        }
        if (preserved.length) {
            console.log(`[Update] Preserving user files: ${preserved.join(', ')}`);
        }

        // Phase 2: move new files from extracted to app root
        const skipMove = new Set(['save', 'scripts', 'external-assets']);
        if (isWin) skipMove.add('bin');
        const moved = [];
        try {
            for (const e of newEntries) {
                if (skipMove.has(e)) continue;
                const dest = path.join(appDir, e);
                // Phase 1 left the keep entries in place, so the rm below would
                // delete them: an older release shipped an empty backups/ (left by
                // the build's boot test) and replaced the user's server backups.
                if (keep.has(e) && existsSync(dest)) continue;
                await fs.rm(dest, { recursive: true, force: true }).catch(() => {});
                await moveAcrossVolumes(path.join(sourceDir, e), dest);
                moved.push(e);
            }
            // Post-move validation
            for (const entry of REQUIRED_ENTRIES) {
                if (!moved.includes(entry) && !existsSync(path.join(appDir, entry))) {
                    throw new Error(`Required entry was not installed: ${entry}`);
                }
            }
            for (const file of REQUIRED_DIST_FILES) {
                if (!existsSync(path.join(appDir, 'dist', file))) {
                    throw new Error(`Required file was not installed: dist/${file}`);
                }
            }
        } catch (moveErr) {
            logger.error(`[Update] Move failed: ${moveErr.message}`);
            console.log('[Update] Restoring from backup...');
            await restoreBackup(backupDir, appDir);
            throw new Error('Update failed, previous version restored. Please try again.');
        }

        // Phase 3: update scripts/ from new release
        const newScripts = path.join(sourceDir, 'scripts');
        try {
            await fs.access(newScripts);
            await fs.mkdir(path.join(appDir, 'scripts'), { recursive: true });
            for (const f of await fs.readdir(newScripts)) {
                await fs.copyFile(path.join(newScripts, f), path.join(appDir, 'scripts', f));
            }
        } catch { /* no scripts in release */ }

        // Record what this release shipped, so the next update knows which
        // entries are app-managed and leaves everything else alone.
        await fs.writeFile(manifestPath, newEntries.join('\n') + '\n').catch(() => {});

        // App files are complete and verified: a leftover backup/ from here on
        // must never be restored over them.
        await fs.rm(inProgressMarker, { force: true }).catch(() => {});

        // Phase 4 (Windows): stage bin/ for restart script to apply after exit
        if (isWin) {
            const newBin = path.join(sourceDir, 'bin');
            const stagedBin = path.join(updateTmp, 'new-bin');
            await fs.rm(stagedBin, { recursive: true, force: true }).catch(() => {});
            await fs.cp(newBin, stagedBin, { recursive: true });
            // Version marker — finalized after bin/ is applied
            await fs.writeFile(path.join(updateTmp, 'latest-version'), `v${targetVersion}`);
        } else {
            await fs.writeFile(path.join(appDir, '.installed-version'), `v${targetVersion}`);
        }

        // Cleanup temp download (not .update-tmp — that stays on Windows for bin/ post-step)
        fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        tmpDir = null;
        if (!isWin) {
            fs.rm(updateTmp, { recursive: true, force: true }).catch(() => {});
        }

        send('restarting', 100, 'Update complete. Restarting...');
        clearTimeout(updateTimeout);
        res.end();

        // 6. Flush DB and restart
        setTimeout(async () => {
            try {
            console.log(`[Update] Self-update to v${targetVersion} complete. Restarting...`);
            try { await queueStorageOperation(flushPendingDb); } catch {}
            try { checkpointWal('TRUNCATE'); } catch {}

            const port = process.env.PORT || 6001;

            if (isWin) {
                // Windows: use a .bat script to apply bin/, finalize version, and restart.
                // A bat script can replace bin/node.exe after the Node process exits,
                // avoiding file-lock issues that a Node child process would hit.
                //
                // cmd.exe parses .bat files in the OEM code page (e.g. CP949 on Korean
                // Windows), not UTF-8, so any non-ASCII path (Korean user name, "바탕 화면")
                // written literally into the script would be mangled and every command
                // would fail. Keep the script pure ASCII and pass paths through environment
                // variables, which reach cmd.exe as UTF-16 via CreateProcessW.
                const batScript = path.join(os.tmpdir(), `risu-restart-${Date.now()}.bat`);
                const utmp = path.join(appDir, '.update-tmp');
                const batLines = [
                    '@echo off',
                    // Wait ~3s for the Node process to exit before touching
                    // bin/. Not `timeout`: with stdio ignored, stdin is NUL
                    // and timeout exits at once ("input redirection is not
                    // supported"); ping does not read stdin.
                    'ping -n 4 127.0.0.1 >nul',
                    // Apply staged bin/: backup current → copy new → on failure restore backup
                    'if exist "%RISU_UTMP%\\new-bin\\" (',
                    '  if exist "%RISU_APP_DIR%\\bin\\" (',
                    '    xcopy /E /I /Y "%RISU_APP_DIR%\\bin\\*" "%RISU_UTMP%\\old-bin\\" >nul',
                    '  )',
                    '  xcopy /E /I /Y "%RISU_UTMP%\\new-bin\\*" "%RISU_APP_DIR%\\bin\\" >nul',
                    '  if errorlevel 1 (',
                    '    echo [Update] bin/ copy failed, restoring backup...',
                    '    if exist "%RISU_UTMP%\\old-bin\\" (',
                    '      xcopy /E /I /Y "%RISU_UTMP%\\old-bin\\*" "%RISU_APP_DIR%\\bin\\" >nul',
                    '    )',
                    '    echo [Update] bin/ restored. Staged files kept for retry.',
                    '    goto start',
                    '  )',
                    ')',
                    // Finalize version marker only after successful bin/ copy
                    'if exist "%RISU_UTMP%\\latest-version" (',
                    '  copy /Y "%RISU_UTMP%\\latest-version" "%RISU_APP_DIR%\\.installed-version" >nul',
                    ')',
                    // Cleanup .update-tmp (includes old-bin backup)
                    'rmdir /s /q "%RISU_UTMP%" 2>nul',
                    ':start',
                    // Start server with correct working directory
                    'cd /d "%RISU_APP_DIR%"',
                    'start "" "%RISU_APP_DIR%\\bin\\node.exe" "%RISU_APP_DIR%\\server\\node\\server.cjs"',
                    'exit /b 0',
                ];
                writeFileSync(batScript, batLines.join('\r\n'), 'ascii');
                spawn('cmd.exe', ['/c', batScript], {
                    detached: true,
                    stdio: 'ignore',
                    env: Object.assign({}, process.env, { RISU_APP_DIR: appDir, RISU_UTMP: utmp }),
                }).unref();
            } else {
                // Unix: Node restart helper with port-check to avoid clashing with process managers
                const restartScript = path.join(os.tmpdir(), `risu-restart-${Date.now()}.cjs`);
                writeFileSync(restartScript, [
                    `const net = require('net');`,
                    `const { spawn } = require('child_process');`,
                    `setTimeout(() => {`,
                    `  const s = net.createServer();`,
                    `  s.once('error', () => process.exit(0));`,
                    `  s.once('listening', () => {`,
                    `    s.close();`,
                    `    spawn(${JSON.stringify(process.execPath)}, ['server/node/server.cjs'], {`,
                    `      cwd: ${JSON.stringify(appDir)},`,
                    `      detached: true,`,
                    `      stdio: 'inherit',`,
                    `      env: Object.assign({}, process.env),`,
                    `    }).unref();`,
                    `    setTimeout(() => process.exit(0), 500);`,
                    `  });`,
                    `  s.listen(${Number(port)});`,
                    `}, 3000);`,
                ].join('\n'));
                spawn(process.execPath, [restartScript], { detached: true, stdio: 'ignore' }).unref();
            }
            process.exit(0);
            } catch (restartErr) {
                logger.error('[Update] Restart failed:', restartErr);
                selfUpdateInProgress = false;
                clearTimeout(updateTimeout);
                endExclusiveStorage(storageReason);
            }
        }, 500);

    } catch (e) {
        logger.error('[Update] Self-update failed:', e);
        send('error', null, `Update failed: ${e.message}`);
        res.end();
        selfUpdateInProgress = false;
        clearTimeout(updateTimeout);
        endExclusiveStorage(storageReason);
        if (tmpDir) fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
});

// Helper: rename, falling back to copy+remove when src and dest are on
// different volumes (Windows EXDEV — e.g. app on D:, os.tmpdir() on C:)
async function moveAcrossVolumes(src, dest) {
    try {
        await fs.rename(src, dest);
    } catch (err) {
        if (err && err.code === 'EXDEV') {
            await fs.cp(src, dest, { recursive: true, force: true });
            await fs.rm(src, { recursive: true, force: true });
            return;
        }
        throw err;
    }
}

// Helper: restore files from backup directory into app root (mirrors updater.cjs restoreBackupIntoRoot)
async function restoreBackup(backupDir, rootDir) {
    try { await fs.access(backupDir); } catch { return; }
    for (const entry of await fs.readdir(backupDir)) {
        const src = path.join(backupDir, entry);
        const dest = path.join(rootDir, entry);
        try {
            await fs.rm(dest, { recursive: true, force: true }).catch(() => {});
            await moveAcrossVolumes(src, dest);
        } catch { /* best effort */ }
    }
}

// ── Cloudflare Quick Tunnel API ──────────────────────────────────────────────

app.get('/api/tunnel/status', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    res.json({
        disabled: TUNNEL_DISABLED,
        status: tunnelStatus,
        url: tunnelUrl,
        error: tunnelError,
        platform: process.platform,
    });
});

app.post('/api/tunnel/start', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    if (TUNNEL_DISABLED) return res.status(403).json({ error: 'Tunnel is disabled via RISU_TUNNEL_DISABLED' });
    if (tunnelStatus === 'running' || tunnelStatus === 'starting' || tunnelStatus === 'downloading') {
        return res.status(409).json({ error: 'Tunnel is already ' + tunnelStatus });
    }

    let cfPath = findCloudflaredBinary();

    // Auto-download if not found
    if (!cfPath) {
        tunnelStatus = 'downloading';
        tunnelError = null;
        res.json({ status: 'downloading' });

        try {
            cfPath = await downloadCloudflared();
        } catch (e) {
            logger.error('[Tunnel] Download failed:', e.message);
            tunnelStatus = 'error';
            tunnelError = `Failed to download cloudflared: ${e.message}`;
            return;
        }
        // After download, start the tunnel (response already sent)
        startTunnelProcess(cfPath);
        return;
    }

    tunnelStatus = 'starting';
    tunnelError = null;
    tunnelUrl = null;
    startTunnelProcess(cfPath);
    res.json({ status: 'starting' });
});

function startTunnelProcess(cfPath) {
    const port = process.env.PORT || 6001;
    tunnelStatus = 'starting';
    tunnelError = null;
    tunnelUrl = null;

    try {
        tunnelProcess = spawn(cfPath, ['tunnel', '--url', 'http://localhost:' + port], {
            stdio: ['ignore', 'pipe', 'pipe']
        });

        tunnelProcess.stderr.on('data', (chunk) => {
            const text = chunk.toString();
            const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
            if (match && tunnelStatus === 'starting') {
                tunnelUrl = match[0];
                tunnelStatus = 'running';
                if (tunnelStartTimeout) { clearTimeout(tunnelStartTimeout); tunnelStartTimeout = null; }
                console.log(`[Tunnel] Quick tunnel URL: ${tunnelUrl}`);
            }
        });

        tunnelProcess.on('error', (err) => {
            logger.error('[Tunnel] Process error:', err.message);
            tunnelStatus = 'error';
            tunnelError = err.message;
            tunnelProcess = null;
            if (tunnelStartTimeout) { clearTimeout(tunnelStartTimeout); tunnelStartTimeout = null; }
        });

        tunnelProcess.on('exit', (code) => {
            if (tunnelStatus === 'running' || tunnelStatus === 'starting') {
                console.log(`[Tunnel] Process exited with code ${code}`);
                tunnelStatus = 'error';
                tunnelError = `cloudflared exited unexpectedly (code ${code})`;
            }
            tunnelProcess = null;
            tunnelUrl = null;
            if (tunnelStartTimeout) { clearTimeout(tunnelStartTimeout); tunnelStartTimeout = null; }
        });

        tunnelStartTimeout = setTimeout(() => {
            if (tunnelStatus === 'starting') {
                tunnelStatus = 'error';
                tunnelError = 'Tunnel failed to start within 30 seconds';
                if (tunnelProcess) { try { tunnelProcess.kill('SIGTERM'); } catch {} tunnelProcess = null; }
            }
            tunnelStartTimeout = null;
        }, 30000);
    } catch (e) {
        tunnelStatus = 'error';
        tunnelError = e.message;
        tunnelProcess = null;
    }
}

app.post('/api/tunnel/stop', async (req, res) => {
    if (!await checkAuth(req, res)) return;
    stopTunnel();
    res.json({ status: 'off' });
});

// ─── Express error middleware — must be registered after all routes ─────────
app.use(expressErrorMiddleware);
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    // Body parsers reject an oversized body with type 'entity.too.large'; keep
    // its 413 so the client can show the size message instead of a generic one.
    const status = err?.type === 'entity.too.large' ? 413 : 500;
    res.status(status).json({ error: err?.message || 'internal server error' });
});

// ─────────────────────────────────────────────────────────────────────────────

async function getHttpsOptions() {

    const keyPath = path.join(sslPath, 'server.key');
    const certPath = path.join(sslPath, 'server.crt');

    try {
 
        await fs.access(keyPath);
        await fs.access(certPath);

        const [key, cert] = await Promise.all([
            fs.readFile(keyPath),
            fs.readFile(certPath)
        ]);
       
        return { key, cert };

    } catch (error) {
        if (error.code === 'ENOENT') {
            logger.info('[Server] No SSL certificate found, starting with HTTP');
        } else {
            logger.error('[Server] SSL setup errors:', error.message);
            console.log('[Server] Start the server with HTTP instead of HTTPS...');
        }
        return null;
    }
}

async function startServer() {
    try {
        await migrateInlaysToFilesystem();
        await migrateRemoteBlocksIfNeeded();
        const port = process.env.PORT || 6001;
        // POCKETRISU_HOST=127.0.0.1 takes connections from this machine only
        // (the laptop launcher sets it: Tailscale Serve reaches the server on
        // 127.0.0.1, and the same Wi-Fi no longer can, 2026-10-19). Unset, it
        // listens on every interface as before.
        const host = process.env.POCKETRISU_HOST || undefined;
        const httpsOptions = await getHttpsOptions();
        let server;

        if (httpsOptions) {
            // HTTPS
            server = https.createServer(httpsOptions, app);
            setupProxyStreamWebSocket(server);
            server.listen(port, host, () => {
                console.log("[Server] HTTPS server is running." + (host ? ` (only on ${host})` : ''));
                console.log(`[Server] https://localhost:${port}/`);
                schedulePrewarmDatabase();
            });
        } else {
            // HTTP
            server = http.createServer(app);
            setupProxyStreamWebSocket(server);
            server.listen(port, host, () => {
                console.log("[Server] HTTP server is running." + (host ? ` (only on ${host})` : ''));
                console.log(`[Server] http://localhost:${port}/`);
                schedulePrewarmDatabase();
            });
        }
    } catch (error) {
        logger.error('[Server] Failed to start server :', error);
        process.exit(1);
    }
}

// Graceful shutdown: flush pending patches and checkpoint WAL before exit.
// SIGHUP comes when the window or terminal closes (Windows console, Termux
// session); without a listener Node dies on it at once, even under nohup.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(sig, async () => {
        console.log(`[Server] Received ${sig}, flushing pending data...`);
        stopTunnel();
        // How long the stop took, so a slow one can be told apart (the
        // launcher waits for the process to exit; 2026-10-17 it took over a minute).
        const stopStartedAt = Date.now();
        try { await queueStorageOperation(flushPendingDb); } catch (e) { logger.error('[Server] Flush error:', e); }
        const flushedAt = Date.now();
        try { checkpointWal('TRUNCATE'); } catch { /* non-fatal */ }
        console.log(`[Server] Stopped: flush ${flushedAt - stopStartedAt} ms, checkpoint ${Date.now() - flushedAt} ms`);
        process.exit(0);
    });
}

(async () => {
    // Proxy stream job garbage collection
    setInterval(() => {
        const now = Date.now();
        for (const [jobId, job] of proxyStreamJobs.entries()) {
            if (!job.done && now >= job.deadlineAt && !job.abortController.signal.aborted) {
                job.abortController.abort();
            }
            if (job.done && job.clients.size === 0 && job.cleanupAt > 0 && now >= job.cleanupAt) {
                cleanupJob(jobId);
                continue;
            }
            if (!job.done && now - job.updatedAt > Math.max(PROXY_STREAM_DEFAULT_TIMEOUT_MS, job.timeoutMs * 2)) {
                cleanupJob(jobId);
            }
        }
    }, PROXY_STREAM_GC_INTERVAL_MS);

    await startServer();

    // Periodically checkpoint WAL to reclaim disk space.
    // TRUNCATE (vs RESTART) shrinks the -wal file on disk, not just the writer
    // pointer — required for journal_size_limit to actually take effect.
    setInterval(() => {
        queueMutableStorageOperation(() => checkpointWal('TRUNCATE')).catch(() => {
            // Busy imports/migrations deliberately skip this maintenance pass.
        });
    }, 5 * 60 * 1000); // every 5 minutes

})();
