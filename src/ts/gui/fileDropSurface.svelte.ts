// A region that takes files dragged in from outside the app: the module
// catalog imports them as modules, the persona page as personas. While such
// a drag is over the region it shows a dashed frame (FileDropIndicator).
// Files dropped anywhere else fall through to App.svelte's <main> handler,
// which imports them as characters. A region given onLink takes links too;
// <main> takes the rest (linkDropImport.ts).
import { RISU_APP_INTERNAL_DRAG_TYPE, RISU_CHAT_ROOM_DRAG_TYPE, RISU_SIDEBAR_DRAG_TYPE } from '../dragTypes'
import { findDroppedLink, findRealmPicture, readInternetShortcut, type DroppedLink } from '../droppedLink'

/** Files from outside the app, not an in-app drag the browser reports as Files. */
export function isExternalFileDrag(event: DragEvent): boolean {
    const types = Array.from(event.dataTransfer?.types ?? [])
    return types.includes('Files')
        && !types.includes(RISU_APP_INTERNAL_DRAG_TYPE)
        && !types.includes(RISU_SIDEBAR_DRAG_TYPE)
}

/**
 * Over a text box. Text or a link dragged in from outside goes into the box,
 * the browser's own drop, rather than being imported.
 */
export function isOverTextBox(event: DragEvent): boolean {
    const target = event.target
    return target instanceof Element
        && !!target.closest('textarea, input, [contenteditable]:not([contenteditable="false"])')
}

function isExternalText(event: DragEvent): boolean {
    const types = Array.from(event.dataTransfer?.types ?? [])
    return (types.includes('text/uri-list') || types.includes('text/plain'))
        && !types.includes('Files')
        && !types.includes(RISU_APP_INTERNAL_DRAG_TYPE)
        && !types.includes(RISU_SIDEBAR_DRAG_TYPE)
        && !types.includes(RISU_CHAT_ROOM_DRAG_TYPE)
}

export function isExternalTextIntoTextBox(event: DragEvent): boolean {
    return isExternalText(event) && isOverTextBox(event)
}

export function isExternalLinkDrag(event: DragEvent): boolean {
    // File names become available on drop. During dragover Files already gets copy.
    const files = event.dataTransfer?.files
    const shortcut = files?.length === 1 && /\.url$/i.test(files[0].name) && isExternalFileDrag(event)
    return (isExternalText(event) || shortcut) && !isOverTextBox(event)
}

function uriListLink(transfer: DataTransfer): DroppedLink | null {
    const list = transfer.getData('text/uri-list').split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
    return findRealmPicture(list, transfer.getData('text/html')) ?? findDroppedLink(list)
}

/**
 * The link of a picture dragged out of a web page. The browser hands over the
 * picture's file as well, which was read as a bot card and refused (the
 * user's report, 2026-12-23: "올바른 파일이 아니거나 데이터가 손상"). Null
 * for a picture with neither link, such as a PNG card, and for a file from
 * the computer, which has no address: those import as files.
 */
export function droppedPictureLink(event: DragEvent): DroppedLink | null {
    if (!event.dataTransfer || !isExternalFileDrag(event)) return null
    return uriListLink(event.dataTransfer)
}

/** Read all DataTransfer values synchronously before the browser clears them. */
export async function droppedLink(event: DragEvent): Promise<DroppedLink | null> {
    const transfer = event.dataTransfer
    if (!transfer) return null
    const link = uriListLink(transfer) ?? findDroppedLink(transfer.getData('text/plain'))
    if (link) return link
    const file = transfer.files[0]
    return file && /\.url$/i.test(file.name) ? readInternetShortcut(file) : null
}

/** Whether every dragged item is an image; MIME types are readable while dragging. */
export function draggedItemsAreImages(event: DragEvent): boolean {
    const items = Array.from(event.dataTransfer?.items ?? [])
    return items.length > 0 && items.every((item) => item.kind === 'file' && item.type.startsWith('image/'))
}

export class FileDropSurface {
    active = $state(false)
    #accepts: (event: DragEvent) => boolean
    #onDrop: (files: File[]) => unknown
    #onLink?: (link: DroppedLink | null) => unknown

    constructor(options: {
        /** Restricts ordinary files. Links are routed independently by onLink. */
        accepts?: (event: DragEvent) => boolean
        onDrop: (files: File[]) => unknown
        /** A link dragged in from outside (isExternalLinkDrag); without it, links fall through. */
        onLink?: (link: DroppedLink | null) => unknown
    }) {
        this.#accepts = options.accepts ?? (() => true)
        this.#onDrop = options.onDrop
        this.#onLink = options.onLink
    }

    #takes(event: DragEvent): boolean {
        if (isExternalLinkDrag(event)) return !!this.#onLink
        return isExternalFileDrag(event) && this.#accepts(event)
    }

    /** dragenter and dragover. */
    over = (event: DragEvent) => {
        if (!this.#takes(event)) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
        this.active = true
    }

    leave = (event: DragEvent) => {
        if (!this.active) return
        // dragleave also fires when moving between the region's own children.
        const next = event.relatedTarget
        if (next instanceof Node && (event.currentTarget as Node).contains(next)) return
        this.active = false
    }

    drop = async (event: DragEvent) => {
        this.active = false
        if (!event.dataTransfer) return
        const picture = this.#onLink ? droppedPictureLink(event) : null
        if (!picture && !this.#takes(event)) return
        const link = !!picture || isExternalLinkDrag(event)
        if (!link && !event.dataTransfer.files.length) return
        // Stop bubbling before awaiting a shortcut read, including invalid links.
        event.preventDefault()
        event.stopPropagation()
        if (link) await this.#onLink?.(picture ?? await droppedLink(event))
        else void this.#onDrop(Array.from(event.dataTransfer.files))
    }

    /**
     * Ends the preview on any drop in the window, including one that never
     * reaches the region: a child target that stops it, or App.svelte's
     * capture-phase RISUM import. Returns the cleanup, for $effect.
     */
    attachWindowReset(): () => void {
        const reset = () => { this.active = false }
        window.addEventListener('drop', reset, true)
        window.addEventListener('dragend', reset, true)
        return () => {
            window.removeEventListener('drop', reset, true)
            window.removeEventListener('dragend', reset, true)
        }
    }
}
