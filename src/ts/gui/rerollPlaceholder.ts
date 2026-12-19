// While a reply is rerolled, the old one stays on screen until the new one
// shows text (the user's request, 2026-10-09): pressing reroll used to blank
// the end of the chat for the whole wait. The chat itself already holds the
// messages without it (the prompt is built from them, unchanged). The copy
// holds the pages for browsing, editing and saving until the reroll ends.
//
// A held copy (the user's request, 2026-10-19) stays for the whole reroll,
// and the reply shown when reroll was pressed stays shown after it, while the
// chat is open: the new reply is the next page, seen by stepping to it. Once
// it has text the copy counts it as one more page (before, the arrows' count
// stays as it was); stepping onto that page lets it show.
import { get, writable } from 'svelte/store'
import { deleteShownSwipe, recordReplyEdit, seeShownSwipe, shiftErrorMarkAfterDelete, shiftNewMarkAfterDelete, showSwipe, stepSwipe, swipeCount, type SwipeMessage } from '../chatSwipes'
import { copyScriptstateCheckpoint, mergeRerollCheckpoint, removeSwipeCheckpoint, type CheckpointMessage } from '../chatScriptstateCheckpoint'
import { closeMessageEdit, readMessageEdit, type MessageEditIdentity } from './openMessageEdits'

export type RerollPlaceholder<M extends SwipeMessage = SwipeMessage> = {
    /** Owner of the edit, even if the pane switches chats. */
    chaId?: string
    /** The chat being rerolled. */
    chatId: string
    /** Where the new reply goes: the old one's place. */
    index: number
    /** A copy of the old reply; browsing its swipes changes only the copy. */
    message: M
    /** Stays until the reroll ends, and the page it shows stays shown after. */
    hold?: boolean
    /**
     * A held copy stepped onto the new reply's page (its last): the reply being
     * written shows there, with ← back to the old pages, and stays shown after.
     */
    showingNew?: boolean
    /** The undo entry that hid this reply. Keep the trailing messages for saves. */
    deletedBy?: number
    /** Comments and disabled messages after the old reply, out with it. */
    trailing?: M[]
}

export const rerollPlaceholders = writable<ReadonlyMap<string, RerollPlaceholder<any>>>(new Map())

export function setRerollPlaceholder<M extends SwipeMessage>(placeholder: RerollPlaceholder<M>): void {
    rerollPlaceholders.update((current) => new Map(current).set(placeholder.chatId, placeholder))
}

export function clearRerollPlaceholder(chatId: string): void {
    const copy = get(rerollPlaceholders).get(chatId)
    if (!copy) return
    const identity = rerollEditIdentity(copy)
    if (identity) closeMessageEdit(identity)
    rerollPlaceholders.update((current) => {
        const next = new Map(current)
        next.delete(chatId)
        return next
    })
}

// The user's report, 2026-12-19: "수정 복사 버리기 햄버거 다 안눌리더라".
// The slot can already contain the incoming reply. Only change the held copy,
// and reject a confirmation left open past a page change or the end of a reroll.
export function showingOldReply(copy: RerollPlaceholder | undefined): boolean {
    return !!copy?.hold && !copy.showingNew && copy.deletedBy === undefined
}

export function currentOldReply(copy: RerollPlaceholder): boolean {
    return showingOldReply(copy) && get(rerollPlaceholders).get(copy.chatId) === copy
}

export function rerollEditIdentity(copy: RerollPlaceholder<SwipeMessage & { chatId?: string }>): MessageEditIdentity | null {
    if (!showingOldReply(copy) || !copy.chaId || !copy.message.chatId) return null
    return {
        chaId: copy.chaId, chatId: copy.chatId, chatIndex: -1, role: 'char',
        messageKey: `reroll:${copy.message.chatId}:${copy.message.swipeId ?? 0}`,
    }
}

export function editRerollPlaceholder(copy: RerollPlaceholder, text: string): boolean {
    if (!currentOldReply(copy)) return false
    const message = { ...copy.message, swipes: copy.message.swipes?.slice() }
    if (message.swipes?.length) message.swipeId ??= 0
    if (!recordReplyEdit(message, text)) return false
    setRerollPlaceholder({ ...copy, message })
    return true
}

/** Save and close the editor before leaving its page, even across a remount. */
export function flushRerollEdit(chatId: string): boolean {
    const copy = get(rerollPlaceholders).get(chatId)
    const identity = copy && rerollEditIdentity(copy)
    if (!identity) return false
    const draft = readMessageEdit(identity)
    if (draft === undefined) return false
    closeMessageEdit(identity)
    editRerollPlaceholder(copy, draft)
    return true
}

export function deleteRerollSwipe(copy: RerollPlaceholder): boolean {
    if (!currentOldReply(copy)) return false
    const message = { ...copy.message, swipes: copy.message.swipes?.slice() }
    const removed = deleteShownSwipe(message)
    if (!removed) return false
    removeSwipeCheckpoint(message, removed.removedIndex, removed.previousCount)
    shiftErrorMarkAfterDelete(message, removed.removedIndex)
    shiftNewMarkAfterDelete(message, removed.removedIndex)
    seeShownSwipe(message)
    const identity = rerollEditIdentity(copy)
    if (identity) closeMessageEdit(identity)
    setRerollPlaceholder({ ...copy, message })
    return true
}

export function deleteRerollPlaceholder(copy: RerollPlaceholder, undoId: number): boolean {
    if (!currentOldReply(copy)) return false
    setRerollPlaceholder({ ...copy, deletedBy: undoId })
    return true
}

export function undoRerollDeletion(chatId: string, undoId: number): boolean {
    const copy = get(rerollPlaceholders).get(chatId)
    if (!copy || copy.deletedBy !== undoId) return false
    setRerollPlaceholder({ ...copy, deletedBy: undefined })
    return true
}

type OldReply = Pick<RerollPlaceholder<SwipeMessage & CheckpointMessage>, 'message' | 'deletedBy'>

export function rerollSwipes(copy: OldReply | null): string[] {
    if (!copy || copy.deletedBy !== undefined) return []
    return copy.message.swipes?.length ? [...copy.message.swipes] : [copy.message.data]
}

/** Keep the pages and their variable snapshots from the same instant. */
export function mergedRerollPages(copy: OldReply | null, generated: SwipeMessage & CheckpointMessage, restoredBaseline: boolean) {
    const swipes = rerollSwipes(copy)
    const previous = copy && restoredBaseline && swipes.length ? copyScriptstateCheckpoint(copy.message) : undefined
    const incoming = generated.swipes?.length ? generated.swipes : [generated.data]
    const checkpoint = mergeRerollCheckpoint(previous, swipes.length, copyScriptstateCheckpoint(generated), incoming.length)
    const swipeId = swipes.length + (generated.swipes?.length ? generated.swipeId ?? 0 : 0)
    return { swipes: [...swipes, ...incoming], swipeId, checkpoint }
}

/** Replace just the original reply, even when generation popped more than one message. */
export function failedRerollMessages<M extends SwipeMessage>(original: M[], index: number, copy?: RerollPlaceholder<M>): M[] {
    if (!copy?.hold) return original
    const restored = original.slice()
    if (copy.deletedBy !== undefined) restored.splice(index, 1)
    else restored[index] = copy.message
    return restored
}

/**
 * The copy's page and page count. A held copy counts the new reply as one
 * more (its last page) once that reply has text (`newHasText`): before any
 * output the count stays what it was (the user's request, 2026-10-22).
 */
export function rerollPlaceholderPages(placeholder: Pick<RerollPlaceholder, 'message' | 'hold' | 'showingNew'>, newHasText: boolean): { current: number, total: number } {
    const withNew = !!placeholder.hold && newHasText
    const total = Math.max(1, swipeCount(placeholder.message)) + (withNew ? 1 : 0)
    return {
        current: withNew && placeholder.showingNew ? total : (placeholder.message.swipeId ?? 0) + 1,
        total,
    }
}

/** The page a held copy shows (to stay shown after the reroll), or null: none, or the new reply's. */
export function heldRerollSwipe(chatId: string): number | null {
    const placeholder = get(rerollPlaceholders).get(chatId)
    return showingOldReply(placeholder) ? (placeholder.message.swipeId ?? 0) : null
}

/**
 * Show the copy's previous (-1) or next (+1) swipe. False when it has none.
 * The new reply's page is there only once it has text (`newHasText`).
 */
export function stepRerollPlaceholderSwipe(chatId: string, step: -1 | 1, newHasText: boolean): boolean {
    const placeholder = get(rerollPlaceholders).get(chatId)
    if (!placeholder || placeholder.deletedBy !== undefined) return false
    if (placeholder.hold && newHasText) {
        const count = Math.max(1, swipeCount(placeholder.message))
        if (placeholder.showingNew) {
            // Off the new reply's page: back to the old reply's last page, or
            // round to its first, with that page's text.
            const message = { ...placeholder.message, swipes: placeholder.message.swipes ? [...placeholder.message.swipes] : undefined }
            showSwipe(message, step === -1 ? count - 1 : 0)
            setRerollPlaceholder({ ...placeholder, showingNew: false, message })
            return true
        }
        // Past either end is the new reply's page. The copy stays held: that
        // page shows the reply being written, and ← still comes back (the
        // user's report, 2026-10-21: stepping there dropped the copy's page,
        // so it showed the old reply as 1/1 with no arrows until the end).
        const { current, total } = rerollPlaceholderPages(placeholder, true)
        if ((step === 1 && current === total - 1) || (step === -1 && current === 1)) {
            setRerollPlaceholder({ ...placeholder, showingNew: true })
            return true
        }
    }
    const message = { ...placeholder.message, swipes: placeholder.message.swipes ? [...placeholder.message.swipes] : undefined }
    if (!stepSwipe(message, step)) return false
    setRerollPlaceholder({ ...placeholder, message })
    return true
}

/**
 * Whether the old reply still stands in for the new one: held, nothing at its
 * place yet, or only the empty start a stream puts there before its first text.
 */
export function rerollPlaceholderShows(
    messages: readonly (SwipeMessage | null | undefined)[],
    placeholder: Pick<RerollPlaceholder, 'index' | 'hold' | 'showingNew' | 'deletedBy'> | null | undefined,
): boolean {
    if (!placeholder || placeholder.deletedBy !== undefined) return false
    if ((placeholder.hold && !placeholder.showingNew) || placeholder.index >= messages.length) return true
    const at = messages[placeholder.index]
    return !!at && at.role === 'char' && !at.data
}
