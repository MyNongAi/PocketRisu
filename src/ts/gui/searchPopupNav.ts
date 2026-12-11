// Keyboard navigation for the chat search popup.
export function nextSearchIndex(current: number, count: number, direction: -1 | 1): number {
    if (count <= 0) return -1
    if (current < 0 || current >= count) return direction === 1 ? 0 : count - 1
    return (current + direction + count) % count
}

export function searchEnterIndex(current: number, count: number): number {
    if (count <= 0) return -1
    return current >= 0 && current < count ? current : 0
}

export function searchHitMessageIndex(
    messages: readonly ({ chatId?: string } | null | undefined)[],
    hit: { messageId?: string; index: number },
): number {
    const index = hit.messageId
        ? messages.findIndex(message => message?.chatId === hit.messageId)
        : hit.index
    return index >= 0 && index < messages.length && messages[index] ? index : -1
}
