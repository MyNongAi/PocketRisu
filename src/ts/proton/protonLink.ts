// Finds exactly one public share link (https://drive.proton.me/urls/<token>#<password>) in pasted text.
export function findProtonLink(text: string): string | null {
    const links = new Set<string>()
    for (const candidate of text.match(/https:\/\/[^\s<>"'`]+/gi) ?? []) {
        try {
            const url = new URL(candidate.replace(/[)\]},.;!?]+$/, ''))
            if (url.protocol !== 'https:' || !['drive.proton.me', 'drive.proton.ch'].includes(url.hostname)
                || url.port || url.username || url.password || !/^\/urls\/[a-z0-9_-]+\/?$/i.test(url.pathname)
                || !/^#[a-z0-9_-]+$/i.test(url.hash)) continue
            // Tracking parameters and a trailing slash do not identify a different share.
            url.search = ''
            url.pathname = url.pathname.replace(/\/$/, '')
            links.add(url.href)
        } catch { /* Not a usable public share URL. */ }
    }
    return links.size === 1 ? [...links][0] : null
}
