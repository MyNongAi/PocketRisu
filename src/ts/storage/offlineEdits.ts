// OFFLINE-EDITS-KEPT: a second, device-local copy of unsaved chat bodies.
import type { Chat } from './database.svelte'
import { chatBodySignature } from './chatDeltaSync'

export interface OfflineChatEntry {
    key: string
    chaId: string
    chatId: string
    chat: Chat
    baseEtag: string | null
    created: boolean
    editSeq: number
    savedAt: number
}

export interface OfflineChatStore {
    put(entry: OfflineChatEntry): Promise<void>
    list(): Promise<OfflineChatEntry[]>
    drop(key: string): Promise<void>
    dropIfSaved(key: string, sentEditSeq: number): Promise<void>
}

export const offlineChatKey = (chaId: string, chatId: string) => `${chaId}|${chatId}`

export function planOfflineRestore(
    entries: readonly OfflineChatEntry[],
    characters: readonly { chaId: string, chats?: readonly Chat[] }[],
    newId: () => string,
    copyName: (name: string) => string,
    isSameBody: (loaded: Chat, stored: Chat) => boolean = (a, b) => {
        const copied = ['name', 'lastDate', 'folderId', 'modules']
        return chatBodySignature(a, undefined, copied) === chatBodySignature(b, undefined, copied)
    },
) {
    return entries.map((entry) => {
        const character = characters.find((item) => item?.chaId === entry.chaId)
        if (!character) return { kind: 'orphan' as const, entry }
        const loaded = character.chats?.find((chat) => chat?.id === entry.chatId)
        if (loaded) {
            if (!loaded._placeholder && !(loaded as Chat & { _stub?: boolean })._stub && isSameBody(loaded, entry.chat)) {
                return { kind: 'drop' as const, entry }
            }
            return { kind: 'replace' as const, entry }
        }
        const chat = entry.created ? entry.chat : { ...entry.chat, id: newId(), name: copyName(entry.chat.name ?? '') }
        return { kind: 'append' as const, entry, chat }
    })
}

const DB_NAME = 'pocketrisu-offline-edits'
const STORE = 'chats'
let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise
    dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'))
        const request = indexedDB.open(DB_NAME, 1)
        request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'key' })
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
    void dbPromise.catch(() => { dbPromise = null })
    return dbPromise
}

function transaction<T>(mode: IDBTransactionMode, task: (store: IDBObjectStore, resolve: (value: T) => void, reject: (error: unknown) => void) => void): Promise<T> {
    return openDb().then((db) => new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode)
        let value: T
        tx.oncomplete = () => resolve(value)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
        task(tx.objectStore(STORE), (result) => { value = result }, reject)
    }))
}

export const indexedDbOfflineChats: OfflineChatStore = {
    put(entry) {
        return transaction<void>('readwrite', (store, resolve, reject) => {
            const request = store.get(entry.key)
            request.onsuccess = () => {
                const previous = request.result as OfflineChatEntry | undefined
                if (!previous || previous.editSeq <= entry.editSeq) store.put(entry)
                resolve()
            }
            request.onerror = () => reject(request.error)
        })
    },
    list() {
        return transaction<OfflineChatEntry[]>('readonly', (store, resolve, reject) => {
            const request = store.getAll()
            request.onsuccess = () => resolve(request.result as OfflineChatEntry[])
            request.onerror = () => reject(request.error)
        })
    },
    drop(key) {
        return transaction<void>('readwrite', (store, resolve) => { store.delete(key); resolve() })
    },
    dropIfSaved(key, sentEditSeq) {
        return transaction<void>('readwrite', (store, resolve, reject) => {
            const request = store.get(key)
            request.onsuccess = () => {
                const entry = request.result as OfflineChatEntry | undefined
                if (entry && entry.editSeq <= sentEditSeq) store.delete(key)
                resolve()
            }
            request.onerror = () => reject(request.error)
        })
    },
}
