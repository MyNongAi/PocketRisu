// LINK-DROP-IMPORT (2026-12-15): inspect one candidate at a time, in reading order.
// The Proton paste helper deliberately rejects a whole message with two shares.
import { findProtonLink } from './proton/protonLink'
import { parseRealmReference } from './realmLink'
import { unwrapRedirectLink } from './redirectLink'

/** A bot's picture dragged off a Realm page: its hash, and the bot's name from alt. */
export type RealmPicture = { hash: string, name: string }
/** What a drop names: an address, or the Realm bot a picture belongs to. */
export type DroppedLink = string | RealmPicture

const REALM_PICTURE = /^https:\/\/sv\.risuai\.(?:xyz|net)\/resource\/([0-9a-f]{64})$/

/**
 * Realm lays a bot's picture over the card's link, so dragging the picture
 * brings its own address and the <img> tag but not the bot's address.
 */
export function findRealmPicture(uriList: string, html: string): RealmPicture | null {
    const url = uriList.split('\n').map((line) => line.trim()).find((line) => line && !line.startsWith('#')) ?? ''
    const hash = REALM_PICTURE.exec(url)?.[1]
    if (!hash) return null
    const images = new DOMParser().parseFromString(html, 'text/html').querySelectorAll('img')
    const image = Array.from(images).find((img) => img.getAttribute('src') === url)
    return { hash, name: image?.getAttribute('alt')?.trim() ?? '' }
}

export function findDroppedLink(text: string): string | null {
    const candidates = /(?:https?:\/\/|\b(?:realm\.)?risuai\.(?:net|xyz)\/|\bdrive\.proton\.me\/urls\/)[^\s<>"'`“”‘’。，！？]+/gi
    // A comma can separate adjacent links even without a space.
    for (const [match] of text.replace(/[,;](?=https?:\/\/)/gi, ' ').matchAll(candidates)) {
        const link = unwrapRedirectLink(match.replace(/[)\]},.;!?]+$/, ''))
        const share = findProtonLink(/^drive\.proton\.me\//i.test(link) ? `https://${link}` : link)
        if (share) return share
        if (parseRealmReference(link, 'uuid')) return link
    }
    return null
}

export async function readInternetShortcut(file: File): Promise<string | null> {
    try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8'
        let shortcut = false
        for (const line of new TextDecoder(encoding).decode(bytes).split(/\r?\n/)) {
            if (line.trimStart().startsWith('[')) shortcut = line.trim().toLowerCase() === '[internetshortcut]'
            const url = shortcut && /^\s*URL\s*=\s*(.+)$/i.exec(line)
            if (url) return findDroppedLink(url[1])
        }
    } catch {
        // An unreadable shortcut follows the same warning path as an unsupported text drop.
    }
    return null
}
