import { get } from 'svelte/store'
import { writeShownSwipe } from '../chatSwipes'
import { requestImmediateSave, trackChatForSave } from '../globalApi.svelte'
import type { Message } from '../storage/database.svelte'
import { DBState, selectedCharID } from '../stores.svelte'

export type SendTarget = { chaId?: string, chatId?: string }

function findTargetChat({ chaId, chatId }: SendTarget) {
    if (!chaId || !chatId) return undefined
    return DBState.db.characters.find((c) => c?.chaId === chaId)?.chats?.find((c) => c?.id === chatId)
}

export type ContinuedReply = { message: Message, page: number | undefined }

/** The reply a continue extends (the last message of the send's chat) and the swipe page it shows. */
export function getContinuedReply(target: SendTarget): ContinuedReply | null {
    const message = findTargetChat(target)?.message?.at(-1)
    return message ? { message, page: message.swipeId } : null
}

/**
 * Continue writes the reply's text but not the swipe page it is on, and the
 * swipe arrows show the page (chatSwipes.ts): moving off it and back dropped
 * what the continue added. Once the send ends, stopped or not, the page takes
 * the text, as a script's edit does (writeShownSwipe). Swipes can be browsed
 * while a reply is written (2026-10-09): a reply that shows another page by
 * then is left as it is, so that page keeps its own text.
 */
export function keepContinuedPage(target: SendTarget, continued: ContinuedReply) {
    const chat = findTargetChat(target)
    if (!chat || chat._placeholder || !Array.isArray(chat.message)) return
    const reply = continued.message
    const message = chat.message.find((m) => m === reply)
        ?? (reply.chatId ? chat.message.find((m) => m?.chatId === reply.chatId) : undefined)
    if (!message || message.swipeId !== continued.page || typeof message.data !== 'string') return
    writeShownSwipe(message, message.data)
}

/** The chat a send writes to: the one on screen when it starts. */
export function getSendTarget(): SendTarget {
    const char = DBState.db.characters[get(selectedCharID)]
    return { chaId: char?.chaId, chatId: char?.chats?.[char.chatPage]?.id }
}

/**
 * Only the chat on screen is saved on its own. If the user moved to another
 * chat while the reply came in, queue the send's chat, or the reply is lost
 * on reload (its server job is already claimed).
 */
export function saveSendTargetIfHidden({ chaId, chatId }: SendTarget) {
    if (!chaId || !chatId) return
    const target = findTargetChat({ chaId, chatId })
    // Gone, or reloaded as an unloaded placeholder: nothing to save.
    if (!target || target._placeholder) return
    const shown = DBState.db.characters[get(selectedCharID)]
    if (shown?.chaId === chaId && shown?.chats?.[shown.chatPage]?.id === chatId) return
    trackChatForSave(chaId, chatId)
    void requestImmediateSave()
}
