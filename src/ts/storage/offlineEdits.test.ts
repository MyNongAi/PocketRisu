import { describe, expect, test } from 'vitest'
import type { Chat } from './database.svelte'
import { offlineChatKey, planOfflineRestore, type OfflineChatEntry, type OfflineChatStore } from './offlineEdits'

const chat = (id: string, data = 'local'): Chat => ({ id, name: 'Chat', message: [{ role: 'user', data }] } as Chat)
const entry = (chatId: string, created = false, seq = 1): OfflineChatEntry => ({
    key: offlineChatKey('char', chatId), chaId: 'char', chatId, chat: chat(chatId),
    baseEtag: 'old-etag', created, editSeq: seq, savedAt: 1,
})

function memoryStore(): OfflineChatStore {
    const entries = new Map<string, OfflineChatEntry>()
    return {
        async put(value) {
            if ((entries.get(value.key)?.editSeq ?? -1) <= value.editSeq) entries.set(value.key, structuredClone(value))
        },
        async list() { return [...entries.values()].map((value) => structuredClone(value)) },
        async drop(key) { entries.delete(key) },
        async dropIfSaved(key, seq) { if ((entries.get(key)?.editSeq ?? Infinity) <= seq) entries.delete(key) },
    }
}

describe('OFFLINE-EDITS-KEPT restore planner', () => {
    test('drops an identical loaded body and replaces a changed body', () => {
        const saved = entry('same')
        const changed = entry('changed')
        const plans = planOfflineRestore([saved, changed], [{ chaId: 'char', chats: [chat('same'), chat('changed', 'server')] }], () => 'new', (name) => `${name} offline`)
        expect(plans.map((plan) => plan.kind)).toEqual(['drop', 'replace'])
    })

    test('replaces a placeholder even when its catalog fields look the same', () => {
        const placeholder = { ...chat('waiting'), _placeholder: true } as Chat
        const plan = planOfflineRestore([entry('waiting')], [{ chaId: 'char', chats: [placeholder] }], () => 'new', (name) => name)[0]
        expect(plan.kind).toBe('replace')
    })

    test('appends an unacknowledged create under its original id', () => {
        const plan = planOfflineRestore([entry('fresh', true)], [{ chaId: 'char', chats: [] }], () => 'new', (name) => `${name} offline`)[0]
        expect(plan.kind).toBe('append')
        if (plan.kind === 'append') expect(plan.chat.id).toBe('fresh')
    })

    test('appends a remotely deleted chat as a named new copy', () => {
        const plan = planOfflineRestore([entry('deleted')], [{ chaId: 'char', chats: [] }], () => 'new', (name) => `${name} offline`)[0]
        expect(plan.kind).toBe('append')
        if (plan.kind === 'append') expect([plan.chat.id, plan.chat.name]).toEqual(['new', 'Chat offline'])
    })

    test('keeps an orphan when its character is gone', () => {
        expect(planOfflineRestore([entry('lost')], [], () => 'new', (name) => name)[0].kind).toBe('orphan')
    })
})

describe('offline chat store contract', () => {
    test('round trips, drops by key, and retains orphans', async () => {
        const store = memoryStore()
        await store.put(entry('one'))
        await store.put(entry('orphan'))
        expect((await store.list()).map((item) => item.chatId)).toEqual(['one', 'orphan'])
        await store.drop(offlineChatKey('char', 'one'))
        const remaining = await store.list()
        expect(planOfflineRestore(remaining, [], () => 'new', (name) => name)[0].kind).toBe('orphan')
        expect(remaining).toHaveLength(1)
    })

    test('a save cannot clear a newer stash', async () => {
        const store = memoryStore()
        await store.put(entry('one', false, 4))
        await store.dropIfSaved(offlineChatKey('char', 'one'), 3)
        expect(await store.list()).toHaveLength(1)
        await store.dropIfSaved(offlineChatKey('char', 'one'), 4)
        expect(await store.list()).toHaveLength(0)
    })
})
