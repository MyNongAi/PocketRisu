// Finding again, after a question the user can leave open (a tucked-away
// dialog, ALERT-QUESTION-TUCK), what was clicked before it. The list can
// change meanwhile (a new or deleted chat, a reply, the other split pane
// choosing another chat), so an index kept from the click named a neighbour:
// a delete removed the wrong message or chat (2026-10-22 split review).
// QUESTION-TARGET-AFTER-TUCK (2026-11-25) sweeps the remaining tucked-question targets.

type MessageLike = { chatId?: string, swipeId?: number, swipes?: string[] }
type ChatLike = { id?: string, message?: MessageLike[] }

/** Where `target` is now in `list`: the same object, else the first item with the same key (when `keyOf` gives one); -1 when gone. */
export function itemIndexAfterConfirm<T>(list: readonly (T | null | undefined)[] | null | undefined, target: T, keyOf?: (item: T) => string | number | null | undefined): number {
    if (!list) return -1
    const at = list.indexOf(target)
    if (at >= 0) return at
    const key = keyOf?.(target)
    return key === '' || key === null || key === undefined ? -1 : list.findIndex(item => item != null && keyOf!(item) === key)
}

/**
 * Where `target`, a message of `ownerChat` when the click happened, is now in
 * `now` (the chat on screen); -1 when that is another chat or the message is
 * gone.
 */
export function messageIndexAfterConfirm(now: ChatLike | null | undefined, ownerChat: ChatLike, target: MessageLike): number {
    if (!now || (ownerChat.id ? now.id !== ownerChat.id : now !== ownerChat)) return -1
    const messages = now.message ?? []
    if (target.chatId) return messages.findIndex((message) => message?.chatId === target.chatId)
    return messages.indexOf(target)
}

/** The clicked reply still shows the same swipe after a tucked-away question. */
export function swipeIndexAfterConfirm(now: ChatLike | null | undefined, ownerChat: ChatLike, target: MessageLike, page: number, pageData: string): number {
    const at = messageIndexAfterConfirm(now, ownerChat, target)
    const current = now?.message?.[at]
    return at >= 0 && (current?.swipeId ?? 0) === page && current?.swipes?.[page] === pageData ? at : -1
}

/** Where `target` is now among `chats` (the same object, else its id); -1 when gone. */
export function chatIndexAfterConfirm(chats: readonly (ChatLike | null | undefined)[], target: ChatLike): number {
    const at = chats.indexOf(target)
    if (at >= 0) return at
    return target.id ? chats.findIndex((chat) => chat?.id === target.id) : -1
}
