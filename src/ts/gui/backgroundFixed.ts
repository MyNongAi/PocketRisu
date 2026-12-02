/**
 * BOT-BACKGROUND-CHAT-AREA (2026-12-02): a bot background's screen-fixed parts
 * stay over the chat area.
 *
 * The chat layer is `isolate` (ChatScreen.svelte, upstream 2026-08-31) so bot
 * HTML cannot paint over the app's menus. A `position: fixed` element in the
 * background is still sized to the whole window, and the isolated layer paints
 * above the docked left panel, so at PC width a bot's full-screen backdrop
 * (a fixed map with z-index -1) covered the bot and chat lists; on a phone the
 * panel is a drawer above it (the user's report, 2026-12-02). Official RisuAI
 * has no isolated layer, so there the panel paints over such a backdrop.
 *
 * Confining the whole background (contain, clip-path) makes it one layer under
 * the chat, and its floating panels (a z-index above the chat) went under the
 * chat with it. So only each fixed element whose box would be the window is
 * made absolute: the background box (BackgroundDom.svelte) is the chat area,
 * and the element keeps its z-index and its place in the paint order. A fixed
 * element always made its own stacking context; `isolation: isolate` keeps
 * that when its z-index is auto. Read from computed styles, so a <style> rule
 * counts as much as an inline one. A fixed element under a positioned or
 * transformed one is left alone: absolute would take that one as its box.
 */

export const BACKGROUND_PINNED_ATTR = 'data-pr-bg-pinned'

type Saved = { position: string, positionPriority: string, isolation: string, isolationPriority: string }
const saved = new WeakMap<HTMLElement, Saved>()

/** An ancestor that would be the box of an absolute element, or already holds a fixed one. */
function boxesDescendants(style: CSSStyleDeclaration): boolean {
    if (style.position && style.position !== 'static') return true
    if (style.transform && style.transform !== 'none') return true
    if (style.filter && style.filter !== 'none') return true
    if (style.perspective && style.perspective !== 'none') return true
    const backdrop = style.getPropertyValue('backdrop-filter')
    if (backdrop && backdrop !== 'none') return true
    if (/layout|paint|strict|content/.test(style.getPropertyValue('contain'))) return true
    if (/transform|filter|perspective/.test(style.getPropertyValue('will-change'))) return true
    return false
}

function windowIsItsBox(el: HTMLElement, box: HTMLElement, win: Window): boolean {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        if (parent === box) return true
        if (boxesDescendants(win.getComputedStyle(parent))) return false
    }
    return false
}

function unpin(el: HTMLElement) {
    const was = saved.get(el)
    if (was) {
        if (was.position) el.style.setProperty('position', was.position, was.positionPriority)
        else el.style.removeProperty('position')
        if (was.isolation) el.style.setProperty('isolation', was.isolation, was.isolationPriority)
        else el.style.removeProperty('isolation')
        saved.delete(el)
    }
    el.removeAttribute(BACKGROUND_PINNED_ATTR)
}

/** Undo every pin in the background box. */
export function unpinBackgroundFixed(box: HTMLElement) {
    for (const el of box.querySelectorAll<HTMLElement>(`[${BACKGROUND_PINNED_ATTR}]`)) unpin(el)
}

/**
 * Pin the background's window-fixed elements to the background box, after
 * undoing the last pins (a resize can change what the bot's CSS makes fixed).
 * Returns how many were pinned.
 */
export function pinBackgroundFixed(box: HTMLElement): number {
    const win = box.ownerDocument.defaultView
    if (!win) return 0
    unpinBackgroundFixed(box)
    let pinned = 0
    for (const el of box.querySelectorAll<HTMLElement>('*')) {
        if (!el.style) continue
        const style = win.getComputedStyle(el)
        if (style.position !== 'fixed' || !windowIsItsBox(el, box, win)) continue
        saved.set(el, {
            position: el.style.getPropertyValue('position'),
            positionPriority: el.style.getPropertyPriority('position'),
            isolation: el.style.getPropertyValue('isolation'),
            isolationPriority: el.style.getPropertyPriority('isolation'),
        })
        const ownLayer = !style.zIndex || style.zIndex === 'auto'
        el.style.setProperty('position', 'absolute', 'important')
        if (ownLayer) el.style.setProperty('isolation', 'isolate')
        el.setAttribute(BACKGROUND_PINNED_ATTR, '')
        pinned++
    }
    return pinned
}

/** Pin again after window resizes (one per frame). Returns the cleanup. */
export function repinBackgroundOnResize(box: HTMLElement): () => void {
    const win = box.ownerDocument.defaultView
    if (!win) return () => {}
    let frame = 0
    const onResize = () => {
        if (frame) return
        frame = win.requestAnimationFrame(() => {
            frame = 0
            if (box.isConnected) pinBackgroundFixed(box)
        })
    }
    win.addEventListener('resize', onResize)
    return () => {
        win.removeEventListener('resize', onResize)
        if (frame) win.cancelAnimationFrame(frame)
    }
}
