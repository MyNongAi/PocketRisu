// KO-VIEW (2026-12-15): session-only selection shared by individual fields and lists.
import { SvelteSet } from 'svelte/reactivity'
import { hasKoText, koFields, type KoOwner } from './koView'

type ViewOwner = KoOwner & { chaId?: string, id?: string }
type LoreOwner = ViewOwner & { mode?: string }
type BotOwner = ViewOwner & { alternateGreetings?: string[], globalLore?: LoreOwner[] }

export const koFieldViews = new SvelteSet<string>()
const anonymousKoIds = new WeakMap<object, number>()
let nextAnonymousKoId = 0

// KO-VIEW-AGENT (2026-11-23): old personas can lack an id; object identity is stable during this session.
function koOwnerId(owner: object & { chaId?: string, id?: string }): string {
    if (owner.chaId || owner.id) return owner.chaId || owner.id || ''
    if (!anonymousKoIds.has(owner)) anonymousKoIds.set(owner, ++nextAnonymousKoId)
    return `anonymous-${anonymousKoIds.get(owner)}`
}

export function koViewKey(owner: ViewOwner, key: string): string {
    return `${koOwnerId(owner)}:${key}`
}

export function loreKoKeys(entries: LoreOwner[] = []): string[] {
    // Folders and local activation references don't have content editors.
    return entries.filter(entry => entry.mode !== 'folder' && entry.mode !== 'child' && hasKoText(entry.nodeOnlyKo?.content))
        .map(entry => koViewKey(entry, 'content'))
}

export function botKoKeys(bot: BotOwner): string[] {
    const fields = [...koFields, ...(bot.alternateGreetings ?? []).map((_, i) => `alternateGreetings.${i}`)]
    return fields.filter(key => hasKoText(bot.nodeOnlyKo?.[key]))
        .map(key => koViewKey(bot, key))
        .concat(loreKoKeys(bot.globalLore))
}

export function setKoViews(keys: string[], korean: boolean): void {
    for (const key of keys) {
        if (korean) koFieldViews.add(key)
        else koFieldViews.delete(key)
    }
}
