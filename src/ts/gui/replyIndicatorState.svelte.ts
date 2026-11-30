import { fromStore } from 'svelte/store'
import type { Chat } from '../storage/database.svelte'
import { chatGenKey, generationStates } from '../process/generationState'
import { requestStatuses, STALL_THRESHOLD_MS } from '../status/requestStatus'
import { pluginReplyPhases } from '../plugins/pluginReplyPhase'
import { remoteGenerations } from '../sync/remoteActivity'
import { replyIndicator } from './replyIndicator'

// CHAT-REPLY-STATUS (2026-11-30): one chat's list and composer share the same reply phase.
export function createReplyIndicator(source: () => { chatId: string | undefined, chat: Chat | undefined }) {
    const generations = fromStore(generationStates)
    const requests = fromStore(requestStatuses)
    const pluginPhases = fromStore(pluginReplyPhases)
    const remote = fromStore(remoteGenerations)

    const generation = $derived.by(() => {
        const { chatId } = source()
        return chatId ? generations.current.get(chatGenKey(chatId)) : undefined
    })
    let classicReceiving = $state(false)
    $effect(() => {
        // Only a request in flight reads the chat's last message, so idle rows track nothing.
        if (generation?.stage !== 3) {
            classicReceiving = false
            return
        }
        const last = source().chat?.message?.at(-1)
        const text = last?.role === 'char' &&
            last.generationInfo?.generationId === generation.generationId ? last.data : ''
        classicReceiving = !!text
        if (!text) return
        const timer = setTimeout(() => { classicReceiving = false }, STALL_THRESHOLD_MS)
        return () => clearTimeout(timer)
    })
    const mainPhase = $derived.by(() => {
        const { chatId } = source()
        if (!chatId || !generation) return undefined
        const entries = [...requests.current.values()].filter(entry =>
            entry.chatId === chatId && entry.kind === 'main' && !entry.remote && entry.id === generation.generationId)
        const phase = entries.at(-1)?.phase
        if (phase) return phase
        const pluginPhase = pluginPhases.current.get(generation.generationId)
        if (pluginPhase) return pluginPhase
        // Classic streaming has no request card. Its own reply text is the chunk signal.
        return classicReceiving ? 'responding' : undefined
    })
    const indicator = $derived.by(() => {
        const { chatId } = source()
        return replyIndicator(generation, mainPhase, chatId ? remote.current.get(chatId)?.phase : undefined)
    })

    return {
        get generation() { return generation },
        get indicator() { return indicator },
    }
}
