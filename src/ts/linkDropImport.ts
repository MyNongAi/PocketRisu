// A link dragged in from another page or app imports the way the Proton box
// imports a pasted link (the user's request, 2026-10-31): a Realm address
// brings the bot, a Proton Drive share link its files. Dropped on the module
// page they come in as modules, as that page's Proton box takes them.
// The box's last resort, opening the link and picking the downloaded files,
// needs a click, so a link neither can import says so instead.
import { language } from 'src/lang'
import { alertTOS, notifyLoading, notifyWarning } from './alert'
import type { DroppedLink, RealmPicture } from './droppedLink'

/** A common name fills pages; the bot was 28th of 30 for one checked. */
const PICTURE_SEARCH_PAGES = 3

/** The bot whose picture this is: found by name, taken only when the picture's hash is the same. */
async function realmPictureLink({ hash, name }: RealmPicture): Promise<string | null> {
    if (!name) return null
    const { getRisuHub } = await import('./characterCards')
    const done = notifyLoading(language.linkDropPictureSearching)
    try {
        for (let page = 0; page < PICTURE_SEARCH_PAGES; page++) {
            const cards = await getRisuHub({ search: name, page, nsfw: true, sort: '' })
            const card = cards.find((card) => card.img === hash)
            if (card) return `https://realm.risuai.net/character/${card.id}`
            if (cards.length === 0) break
        }
        return null
    } finally {
        done()
    }
}

export async function importDroppedLink(dropped: DroppedLink | null, destination: 'character' | 'module'): Promise<boolean> {
    let url = typeof dropped === 'string' ? dropped : null
    if (dropped && typeof dropped !== 'string') {
        if (!(await alertTOS())) return false
        url = await realmPictureLink(dropped)
        if (!url) {
            notifyWarning(language.linkDropPictureNotFound)
            return false
        }
    }
    if (!url) {
        notifyWarning(language.linkDropUnsupported)
        return false
    }
    const characters = destination === 'character' ? await import('./characters') : null
    const before = characters?.characterIdsNow()
    const imported = characters
        ? await characters.importCharacterLink(url)
        : await (await import('./process/moduleImport')).importModuleLink(url)
    if (!imported) notifyWarning(language.linkDropUnsupported)
    // The bot it brought opens only when "go to the character on import" is on.
    else if (characters && before) characters.openImportedCharacter(before)
    return imported
}
