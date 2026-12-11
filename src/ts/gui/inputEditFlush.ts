import type { PaneId } from '../chatPanes.svelte'

type InputEditFlush = {
    pane: PaneId
    chatId: string
    messageKey: string
    flush: () => void
}

const inputEditFlushes = new Set<InputEditFlush>()

export function registerInputEditFlush(entry: InputEditFlush): () => void {
    inputEditFlushes.add(entry)
    return () => inputEditFlushes.delete(entry)
}

export function flushInputEdits(pane: PaneId, chatId: string, messageKey: string): boolean {
    const matching = [...inputEditFlushes].filter((entry) =>
        entry.pane === pane && entry.chatId === chatId && entry.messageKey === messageKey)
    for (const entry of matching) entry.flush()
    return matching.length > 0
}
