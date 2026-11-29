import { get } from 'svelte/store'
import { tick } from 'svelte'
import type { character } from '../storage/database.svelte'
import { DBState } from '../stores.svelte'
import { ensureChatHydrated } from '../storage/chatStorage'
import { forageStorage, requestImmediateSave } from '../globalApi.svelte'
import { captureGenerationTarget } from './generationTarget'
import { chatGenKey, endGeneration, generationStates, registerAbort } from './generationState'
import { remoteGenerations } from '../sync/remoteActivity'
import { clearFinishedReply, markFinishedReply, recordReplyOutcome } from '../gui/chatReplyStatus'
import { sendChat } from './index.svelte'
import { pressedInput, recordSentRequestInput, type SentInput } from '../inputVersions'
import { findLastReplyIndex, markErrorLikeReply } from '../chatSwipes'
import { previousInputIndex } from '../gui/inputEcho'
import { ageManualChatTitle } from '../chatTitleState'

// REPLY-STATUS-OUTCOME (2026-11-29): resend a failed user turn by chat identity.
export type ChatListResendResult = 'sent' | 'busy' | 'unavailable' | 'open'
const preparing = new Set<string>()

export async function resendFromChatList(owner: character, chatId: string): Promise<ChatListResendResult> {
    const key = chatGenKey(chatId)
    if (!chatId || preparing.has(key) || get(generationStates).has(key) || get(remoteGenerations).has(chatId)) return 'busy'
    preparing.add(key)
    let lease: { chaId: string, chatId: string } | null = null
    try {
        let char = DBState.db.characters.find(item => item.chaId === owner.chaId)
        let index = char?.chats.findIndex(chat => chat.id === chatId) ?? -1
        if (!char || index < 0) return 'unavailable'
        if (char.chats[index]._placeholder && !await ensureChatHydrated(char.chats, index, char.chaId)) return 'unavailable'
        char = DBState.db.characters.find(item => item.chaId === owner.chaId)
        index = char?.chats.findIndex(chat => chat.id === chatId) ?? -1
        const chat = index >= 0 ? char?.chats[index] : undefined
        if (!char || !chat || chat._placeholder) return 'unavailable'
        if (get(generationStates).has(key) || get(remoteGenerations).has(chatId)) return 'busy'
        const last = chat.message?.[chat.message.length - 1]
        if (!last) return 'unavailable'
        // The screen's reroll also manages swipes, scriptstate and trailing comments.
        if (last.role !== 'user') return 'open'

        let claim = await forageStorage.claimChatWriterSession(char.chaId, chatId)
        if (claim.ok === false && (claim.reason === 'busy' || claim.reason === 'conflict')) {
            claim = await forageStorage.claimChatWriterSession(char.chaId, chatId, { force: true })
        }
        if (claim.ok === false) return 'unavailable'
        lease = { chaId: char.chaId, chatId }
        char = DBState.db.characters.find(item => item.chaId === owner.chaId)
        const active = char?.chats.find(item => item.id === chatId)
        if (!char || !active || active._placeholder || active.message?.[active.message.length - 1]?.role !== 'user') return 'unavailable'
        if (get(generationStates).has(key) || get(remoteGenerations).has(chatId)) return 'busy'
        const generationTarget = captureGenerationTarget(char, active)
        const abortController = new AbortController()
        const requestInput = pressedInput(active.message)
        const startedAt = Date.now()
        let sentInput: SentInput | undefined
        registerAbort(key, abortController)
        clearFinishedReply(chatId)
        let failed = false
        try {
            const generated = await sendChat(-1, {
                signal: abortController.signal, generationTarget, requestInput,
                onRequestInput: (inputId, text) => { sentInput = { chatId: inputId, text } },
            })
            if (generated) {
                const current = DBState.db.characters.find(item => item.chaId === owner.chaId)
                const repliedChat = current?.chats.find(item => item.id === chatId)
                const messages = repliedChat?.message
                const replyIndex = messages ? findLastReplyIndex(messages) : -1
                if (current && repliedChat && messages && replyIndex >= 0) {
                    markErrorLikeReply(messages[replyIndex], Date.now() - startedAt)
                    const inputIndex = previousInputIndex(messages, replyIndex)
                    if (inputIndex >= 0) recordSentRequestInput(messages[replyIndex], messages[inputIndex], sentInput)
                    ageManualChatTitle(current, chatId)
                }
            } else if (!abortController.signal.aborted) {
                failed = true
                recordReplyOutcome(chatId, 'failed')
            }
        } catch (error) {
            console.error(error)
            if (!abortController.signal.aborted) {
                failed = true
                recordReplyOutcome(chatId, 'failed')
            }
        } finally {
            endGeneration(key, { controller: abortController })
            if (failed && !get(generationStates).has(key)) markFinishedReply(chatId, 'failed')
        }
        return 'sent'
    } catch (error) {
        console.error(error)
        return 'unavailable'
    } finally {
        if (lease) {
            try { await tick(); await requestImmediateSave() }
            catch (error) { console.error('[ChatLease] final save failed:', error) }
            try { await forageStorage.releaseChatWriterSession(lease.chaId, lease.chatId) }
            catch (error) { console.error('[ChatLease] release failed:', error) }
        }
        preparing.delete(key)
    }
}
