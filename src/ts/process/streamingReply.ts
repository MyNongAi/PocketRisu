import type { Chat } from '../storage/database.svelte'

export function findStreamingReplyIndex(chat: Chat, replyId: string | undefined): number {
    if (!replyId) return -1
    return chat.message.findIndex((message) => message.chatId === replyId)
}

export function writeStreamingReply(chat: Chat, replyId: string | undefined, data: string): boolean {
    const index = findStreamingReplyIndex(chat, replyId)
    if (index === -1) return false
    chat.message[index].data = data
    return true
}
