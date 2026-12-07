import { forageStorage } from "../globalApi.svelte"
import { type Chat, type ChatStub, type ChatOrStub, isChatStub } from "./database.svelte"
import { tick } from "svelte"
import { writable } from "svelte/store"
import { createChatDeltaSync, indexedDbChatCopies } from "./chatDeltaSync"
import type { ChatSaveIntent } from './chatSaveIntent'
import type { ChatSaveOptions } from './nodeStorage'

// ── Stub ↔ Placeholder conversion ───────────────────────────────────────────

/**
 * Convert a ChatStub to a placeholder Chat with safe empty defaults.
 * The placeholder passes all Chat type checks so existing code works unchanged.
 * `_placeholder: true` marks it for hydration and dirty-tracking suppression.
 *
 * Key presence is preserved (mirroring chatToStub) so an explicit null from
 * the server — meaning "user cleared this field" — survives the placeholder
 * round-trip. Otherwise the next chatToStub call would emit a "remove" patch
 * op and the server merge would fall back to a stale fullChat value.
 */
export function stubToPlaceholder(stub: ChatStub): Chat {
    const placeholder: Chat = {
        message: [],
        note: '',
        name: stub.name,
        localLore: [],
        id: stub.id,
        fmIndex: -1,
        _placeholder: true,
    }
    if ('lastDate' in stub) placeholder.lastDate = stub.lastDate
    if ('folderId' in stub) placeholder.folderId = stub.folderId
    if ('modules' in stub) placeholder.modules = stub.modules
    return placeholder
}

/**
 * Convert a Chat (or placeholder) to a ChatStub for database.bin encoding.
 *
 * Key presence is preserved even when the value is null/undefined so the
 * stub round-trip distinguishes "user cleared" from "field absent". The
 * server merge layer relies on `in` semantics — see mergeChatStubWithFullChat.
 */
export function chatToStub(chat: Chat | ChatStub): ChatStub {
    if (isChatStub(chat)) return chat
    const stub: ChatStub = {
        id: chat.id ?? '',
        name: chat.name ?? '',
        _stub: true,
    }
    if ('lastDate' in chat) stub.lastDate = chat.lastDate
    if ('folderId' in chat) stub.folderId = chat.folderId
    if ('modules' in chat) stub.modules = chat.modules
    return stub
}

/**
 * Replace all ChatStubs in a character's chats array with placeholder Chats.
 * Call this once after decoding database.bin so runtime code only sees Chat objects.
 *
 * Self-healing for hybrid corruption: if a chat carries the `_stub: true`
 * flag *and* a real message array (legacy v1.4.x disk corruption), strip the
 * flag and keep the Chat as-is. Converting it to a placeholder would call
 * stubToPlaceholder, which resets `message` to `[]` — the corruption would
 * become real data loss the moment the user sees the chat list.
 */
export function convertStubsToPlaceholders(chats: ChatOrStub[]): Chat[] {
    return chats.map(c => {
        if (!c) return c as Chat
        if ((c as any)._stub === true && Array.isArray((c as any).message)) {
            const { _stub: _drop, ...rest } = c as any
            return rest as Chat
        }
        return isChatStub(c) ? stubToPlaceholder(c) : (c as Chat)
    })
}

// Classify a chat slot by shape. Used by the chat-data guard's diagnostic
// dump to surface hybrid corruption (the `_stub: true` + message pattern that
// caused widespread chat data loss in v1.4.x).
export type ChatShape = 'stub' | 'placeholder' | 'hybrid' | 'full' | 'empty' | 'neither'

export function classifyChat(c: any): ChatShape {
    if (!c) return 'empty'
    const isStub = c._stub === true
    const isPh = c._placeholder === true
    const hasMessage = Array.isArray(c.message)
    if (isStub && hasMessage) return 'hybrid'
    if (isStub) return 'stub'
    if (isPh) return 'placeholder'
    if (hasMessage) return 'full'
    return 'neither'
}

// ── Hydration state ──────────────────────────────────────────────────────────

function chatKey(chaId: string, chatId: string): string {
    return `${chaId}/${chatId}`
}

/** Hydration in progress — suppress dirty tracking */
export const hydrationInFlight = new Set<string>()

/** Hydration just applied to memory — suppress until next tick */
export const hydrationJustApplied = new Set<string>()

/** Track in-flight hydration promises to avoid duplicate fetches */
const hydrationPromises = new Map<string, Promise<Chat | null>>()

// Only server-hydrated chats enter this LRU. Boot placeholders remain tiny,
// while the active/recent working set stays instant. Eviction runs only after
// a successful save cycle, so replacing an inactive full chat with its stub
// can never discard unsaved content.
const MAX_HYDRATED_CHAT_CACHE = 12
let hydrationAccessSerial = 0
const hydratedChatCache = new Map<string, {
    chaId: string
    chatId: string
    chats: Chat[]
    access: number
    dirty: boolean
    /** Counts edits, so a save clears only the edits it sent. */
    dirtySeq: number
}>()

// Chats this page is using besides the one just loaded: on screen in either
// split pane, or with a reply on its way (globalApi.svelte.ts sets it). The
// LRU stamp moves only when a chat loads, so the open chat was folded back
// after a few bot hovers, and a reply that had not started streaming went
// into the placeholder and was never saved (2026-10-22 split review).
let evictionGuard: (chaId: string, chatId: string) => boolean = () => false

export function setHydratedChatEvictionGuard(guard: (chaId: string, chatId: string) => boolean) {
    evictionGuard = guard
}

function inUse(chaId: string, chatId: string): boolean {
    try {
        return evictionGuard(chaId, chatId)
    } catch {
        return true
    }
}

function recordHydratedChat(chaId: string, chatId: string, chats: Chat[]) {
    hydratedChatCache.set(chatKey(chaId, chatId), {
        chaId,
        chatId,
        chats,
        access: ++hydrationAccessSerial,
        dirty: false,
        dirtySeq: 0,
    })
}

export function markHydratedChatDirty(chaId: string, chatId: string) {
    const entry = hydratedChatCache.get(chatKey(chaId, chatId))
    if (!entry) return
    entry.dirty = true
    entry.dirtySeq++
}

/** Edits counted so far; pass it to markHydratedChatPersisted for what a save sent. */
export function hydratedChatDirtySeq(chaId: string, chatId: string): number {
    return hydratedChatCache.get(chatKey(chaId, chatId))?.dirtySeq ?? 0
}

/** With `sentSeq`, an edit made while the save was uploading keeps the chat dirty. */
export function markHydratedChatPersisted(chaId: string, chatId: string, sentSeq?: number) {
    const entry = hydratedChatCache.get(chatKey(chaId, chatId))
    if (!entry) return
    if (sentSeq === undefined || entry.dirtySeq === sentSeq) entry.dirty = false
}

export function touchHydratedChat(chaId: string, chatId: string | undefined) {
    if (!chatId) return
    const entry = hydratedChatCache.get(chatKey(chaId, chatId))
    if (entry) entry.access = ++hydrationAccessSerial
}

export async function evictHydratedChatCache(
    protectedChats?: { chaId?: string, chatId?: string } | Array<{ chaId?: string, chatId?: string }>,
    maxEntries = MAX_HYDRATED_CHAT_CACHE,
): Promise<number> {
    // The open chat, and the one the other split pane shows (chatPanes.svelte.ts).
    const protectedKeys = new Set((Array.isArray(protectedChats) ? protectedChats : [protectedChats])
        .filter((chat): chat is { chaId: string, chatId: string } => !!chat?.chaId && !!chat.chatId)
        .map((chat) => chatKey(chat.chaId, chat.chatId)))
    const entries = [...hydratedChatCache.entries()].sort((a, b) => a[1].access - b[1].access)
    let evicted = 0
    const evictedKeys: string[] = []
    for (const [key, entry] of entries) {
        if (hydratedChatCache.size <= Math.max(0, maxEntries)) break
        if (protectedKeys.has(key) || hydrationInFlight.has(key) || entry.dirty || inUse(entry.chaId, entry.chatId)) continue
        const index = entry.chats.findIndex((chat) => chat?.id === entry.chatId)
        const chat = index >= 0 ? entry.chats[index] : null
        if (!chat || chat._placeholder) {
            hydratedChatCache.delete(key)
            continue
        }
        if (chat.isStreaming || chat.activeStreamingDisplayOptimizationMode) continue
        hydrationJustApplied.add(key)
        entry.chats[index] = stubToPlaceholder(chatToStub(chat))
        hydratedChatCache.delete(key)
        evictedKeys.push(key)
        evicted++
    }
    if (evicted > 0) {
        await tick()
        for (const key of evictedKeys) hydrationJustApplied.delete(key)
    }
    return evicted
}

/** Whether a loaded chat holds edits not saved yet; 'unknown' for one the cache does not track. */
export function hydratedChatState(chaId: string, chatId: string): 'dirty' | 'clean' | 'unknown' {
    const entry = hydratedChatCache.get(chatKey(chaId, chatId))
    return entry ? (entry.dirty ? 'dirty' : 'clean') : 'unknown'
}

/** A hydrated chat with edits this page has not saved yet. */
export function isHydratedChatDirty(chaId: string, chatId: string): boolean {
    return hydratedChatCache.get(chatKey(chaId, chatId))?.dirty === true
}

export function hasDirtyHydratedChats(): boolean {
    for (const entry of hydratedChatCache.values()) {
        if (entry.dirty) return true
    }
    return false
}

// Catalog fields live in database.bin and change through database patches;
// the body carries copies of them that must not overrule the catalog.
const CATALOG_FIELDS = ['name', 'lastDate', 'folderId', 'modules'] as const

/**
 * Swap in a newer body another device saved, without it reading as a local
 * edit. The catalog fields stay as they are: they follow the database, and a
 * body that disagreed with the catalog would make the next save send a patch
 * that fights the other device's.
 */
export async function replaceChatBody(chats: Chat[], chaId: string, chatId: string, full: Chat, fromServer = true): Promise<boolean> {
    const index = chats.findIndex((chat) => chat?.id === chatId)
    const current = index >= 0 ? chats[index] : null
    if (!current || (current._placeholder && fromServer)) return false
    for (const field of CATALOG_FIELDS) {
        if (field in current) (full as any)[field] = (current as any)[field]
        else delete (full as any)[field]
    }
    full.isStreaming = false
    full.activeStreamingDisplayOptimizationMode = undefined

    const key = chatKey(chaId, chatId)
    hydrationJustApplied.add(key)
    chats[index] = full
    // The server holds this already: the next save need not send it back.
    // OFFLINE-EDITS-KEPT: restored bodies still need a full conditional upload.
    if (fromServer) chatDeltaSync.rememberServerBody(chaId, chatId, full)
    else chatDeltaSync.forgetServerBody(chaId, chatId)
    const entry = hydratedChatCache.get(key)
    if (entry) {
        entry.chats = chats
        entry.access = ++hydrationAccessSerial
    } else {
        recordHydratedChat(chaId, chatId, chats)
    }
    await tick()
    hydrationJustApplied.delete(key)
    return true
}

/**
 * After a database patch replaced characters or chat arrays, point each
 * cached body at the array that now holds it (and forget the ones that are
 * gone), so eviction keeps working on what the UI actually shows.
 */
export function rehomeHydratedChats(characters: readonly { chaId?: string, chats?: Chat[] }[]): void {
    const byId = new Map<string, Chat[]>()
    for (const character of characters) {
        if (character?.chaId && Array.isArray(character.chats)) byId.set(character.chaId, character.chats)
    }
    for (const [key, entry] of [...hydratedChatCache.entries()]) {
        const chats = byId.get(entry.chaId)
        const chat = chats?.find((candidate) => candidate?.id === entry.chatId)
        if (!chats || !chat || chat._placeholder) {
            hydratedChatCache.delete(key)
            continue
        }
        entry.chats = chats
    }
}

/**
 * Suppress dirty tracking for these chats until the next tick — the window in
 * which a remote database patch lands in the live state.
 */
export function suppressChatTracking(keys: Iterable<{ chaId: string, chatId: string }>): () => void {
    const added: string[] = []
    for (const { chaId, chatId } of keys) {
        const key = chatKey(chaId, chatId)
        if (!hydrationJustApplied.has(key)) {
            hydrationJustApplied.add(key)
            added.push(key)
        }
    }
    return () => {
        for (const key of added) hydrationJustApplied.delete(key)
    }
}

export function hydratedChatCacheSize(): number {
    return hydratedChatCache.size
}

export function resetHydratedChatCache() {
    hydratedChatCache.clear()
    hydrationAccessSerial = 0
}

// ── Server fetch/save ───────────────────────────────────────────────────────

export async function fetchChatFromServer(chaId: string, chatIndex: number, chatId: string): Promise<Chat | null> {
    const storage = forageStorage.realStorage
    return storage.fetchChatContent(chaId, chatIndex, chatId)
}

// Opening and saving go through delta sync (chatDeltaSync.ts): only what
// changed crosses the wire for long chats. Exports and backups keep using
// fetchChatFromServer above, which always transfers the whole chat.
//
// A save's options travel keyed by the chat object: chatDeltaSync hands that
// same object back for the full save it falls back to, and only a full save
// acts on a conflict (NodeStorage.saveChatContentDelta turns a conflicting
// delta into 'base-mismatch', which makes chatDeltaSync send the whole chat).
const chatSaveOptions = new WeakMap<Chat, ChatSaveOptions>()

const chatDeltaSync = createChatDeltaSync({
    fetchChatContentDelta: (chaId, chatIndex, chatId, base) => forageStorage.realStorage.fetchChatContentDelta(chaId, chatIndex, chatId, base),
    saveChatContentDelta: (chaId, chatIndex, chatId, chat, base) => forageStorage.realStorage.saveChatContentDelta(chaId, chatIndex, chatId, chat, base, 'update', chatSaveOptions.get(chat) ?? {}),
    rememberChatBase: (chaId, chatId, messages) => forageStorage.realStorage?.rememberChatBase?.(chaId, chatId, messages),
}, indexedDbChatCopies, { copiedFields: CATALOG_FIELDS })

export async function saveChatToServer(
    chaId: string,
    chatIndex: number,
    chatId: string,
    chat: Chat,
    intent: ChatSaveIntent = 'update',
    options: ChatSaveOptions = {},
): Promise<void> {
    // A create has no server copy a delta could build on.
    if (intent === 'create') {
        await forageStorage.realStorage.saveChatContent(chaId, chatIndex, chatId, chat, intent, options)
        return
    }
    chatSaveOptions.set(chat, options)
    try {
        await chatDeltaSync.saveChat(chaId, chatIndex, chatId, chat)
    } finally {
        if (chatSaveOptions.get(chat) === options) chatSaveOptions.delete(chat)
    }
}

/** This chat holds exactly what this page last saved of it or took from the server (chatDeltaSync.savedBodyMatches). */
export function isChatSavedAsIs(chaId: string, chatId: string, chat: Chat): boolean {
    return chatDeltaSync.savedBodyMatches(chaId, chatId, chat)
}

// ── Hydration ───────────────────────────────────────────────────────────────

/**
 * Check if a specific chat is currently being hydrated (for dirty tracking suppression).
 */
export function isHydrating(chaId: string, chatId: string): boolean {
    const key = chatKey(chaId, chatId)
    return hydrationInFlight.has(key) || hydrationJustApplied.has(key)
}

/**
 * Chats whose last hydration failed, keyed `chaId/chatId`: 'missing' when the
 * server holds no body (404), 'error' for any other failure. The chat screen
 * shows this instead of "loading" forever. A missing body is left as a
 * placeholder, never replaced by an empty chat: an empty save could overwrite
 * messages another device or a backup still holds.
 */
export type ChatLoadFailure = 'missing' | 'error'
export const chatLoadFailures = writable<ReadonlyMap<string, ChatLoadFailure>>(new Map())

function setChatLoadFailure(key: string, failure: ChatLoadFailure | null): void {
    chatLoadFailures.update(failures => {
        if ((failures.get(key) ?? null) === failure) return failures
        const next = new Map(failures)
        if (failure) next.set(key, failure)
        else next.delete(key)
        return next
    })
}

/**
 * Hydrate a placeholder Chat in-place on the character's chats array.
 * If the slot is already a real Chat (not placeholder), returns it as-is.
 * Returns the hydrated Chat, or null if fetch failed.
 */
export async function ensureChatHydrated(
    chats: Chat[],
    index: number,
    chaId: string,
): Promise<Chat | null> {
    const slot = chats[index]
    if (!slot) return null
    if (!slot._placeholder) {
        touchHydratedChat(chaId, slot.id)
        return slot
    }

    const chatId = slot.id
    if (!chatId) return null
    const key = chatKey(chaId, chatId)

    // Deduplicate concurrent hydration for the same chat
    const existing = hydrationPromises.get(key)
    if (existing) return existing

    const promise = (async () => {
        hydrationInFlight.add(key)
        setChatLoadFailure(key, null)
        try {
            let full: Chat | null
            try {
                full = await chatDeltaSync.fetchChat(chaId, index, chatId)
            } catch (error) {
                setChatLoadFailure(key, 'error')
                throw error
            }
            if (!full) {
                console.error(`[chatStorage] hydrate failed: chat not found on server (${key})`)
                setChatLoadFailure(key, 'missing')
                return null
            }

            // Clear stale streaming flags: if the app died mid-stream after a
            // save, the server copy can carry isStreaming=true forever.
            // (setDatabase does the same for chats present at boot.)
            full.isStreaming = false
            full.activeStreamingDisplayOptimizationMode = undefined

            const currentIndex = chats.findIndex(chat => chat?.id === chatId)
            if (currentIndex === -1) {
                console.warn(`[chatStorage] hydrate skipped: chat removed before apply (${key})`)
                return null
            }

            const currentSlot = chats[currentIndex]
            if (!currentSlot?._placeholder) {
                return currentSlot
            }

            // Yield one frame so loading overlay dismissal paints before heavy DOM work
            await new Promise<void>(r => requestAnimationFrame(() => r()))

            // A rebase may have reordered this same array meanwhile
            // (applyRebasedDb.ts), and a hidden page holds the frame for
            // long: find the slot by id again.
            const slotIndex = chats.findIndex(chat => chat?.id === chatId)
            if (slotIndex === -1) {
                console.warn(`[chatStorage] hydrate skipped: chat removed before apply (${key})`)
                return null
            }
            if (!chats[slotIndex]?._placeholder) {
                return chats[slotIndex]
            }

            // The catalog fields are the placeholder's, as in replaceChatBody: a
            // rename landed from another device during the fetch must not be
            // put back by the body's older copy.
            const slot = chats[slotIndex] as Chat
            for (const field of CATALOG_FIELDS) {
                if (field in slot) (full as any)[field] = (slot as any)[field]
                else delete (full as any)[field]
            }

            // Apply to memory — mark JustApplied to suppress the reactive write-back
            hydrationJustApplied.add(key)
            chats[slotIndex] = full
            recordHydratedChat(chaId, chatId, chats)

            // Wait one tick so Svelte reactivity settles before allowing dirty tracking
            await tick()
            hydrationJustApplied.delete(key)

            // Browsing many bots without editing does not start a save cycle,
            // so enforce the clean-chat bound immediately as well. Dirty chats
            // are pinned until saveChatToServer succeeds.
            await evictHydratedChatCache({ chaId, chatId })

            return full
        } finally {
            hydrationInFlight.delete(key)
            hydrationPromises.delete(key)
        }
    })()

    hydrationPromises.set(key, promise)
    return promise
}

/**
 * Convenience: ensure the current active chat for a character is hydrated.
 */
export async function ensureCurrentChatReady(
    chats: Chat[],
    chatPage: number,
    chaId: string,
): Promise<Chat | null> {
    return ensureChatHydrated(chats, chatPage, chaId)
}
