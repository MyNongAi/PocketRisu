// LINK-DROP-IMPORT (2026-12-15): inspect one candidate at a time, in reading order.
// The Proton paste helper deliberately rejects a whole message with two shares.
import { findProtonLink } from './proton/protonLink'
import { parseRealmReference } from './realmLink'
import { unwrapRedirectLink } from './redirectLink'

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
