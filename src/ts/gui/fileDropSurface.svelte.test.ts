import { describe, expect, test, vi } from 'vitest'
import { FileDropSurface, draggedItemsAreImages, droppedLink, droppedPictureLink, isExternalFileDrag, isExternalLinkDrag, isExternalTextIntoTextBox } from './fileDropSurface.svelte'
import { RISU_APP_INTERNAL_DRAG_TYPE, RISU_SIDEBAR_DRAG_TYPE } from '../dragTypes'

type FakeItem = { kind: string, type: string }

function dragEvent(opts: {
    types?: string[]
    items?: FakeItem[]
    files?: File[]
    data?: Record<string, string>
    target?: EventTarget | null
    currentTarget?: Node
    relatedTarget?: Node | null
} = {}) {
    const files = opts.files ?? []
    const dataTransfer = {
        types: opts.types ?? ['Files'],
        items: opts.items ?? files.map((f) => ({ kind: 'file', type: f.type })),
        files,
        dropEffect: 'none',
        getData: (type: string) => opts.data?.[type] ?? '',
    }
    return {
        dataTransfer,
        target: opts.target ?? document.body,
        currentTarget: opts.currentTarget ?? null,
        relatedTarget: opts.relatedTarget ?? null,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
    } as unknown as DragEvent & { preventDefault: ReturnType<typeof vi.fn>, stopPropagation: ReturnType<typeof vi.fn> }
}

const risum = new File([new Uint8Array([111, 0])], 'a.risum')
const png = new File([new Uint8Array([137, 80])], 'b.png', { type: 'image/png' })

describe('isExternalFileDrag', () => {
    test('files from outside the app', () => {
        expect(isExternalFileDrag(dragEvent())).toBe(true)
    })
    test('not in-app drags the browser also reports as Files', () => {
        expect(isExternalFileDrag(dragEvent({ types: ['Files', RISU_APP_INTERNAL_DRAG_TYPE] }))).toBe(false)
        expect(isExternalFileDrag(dragEvent({ types: ['Files', RISU_SIDEBAR_DRAG_TYPE] }))).toBe(false)
        expect(isExternalFileDrag(dragEvent({ types: ['text/plain'] }))).toBe(false)
    })
})

const LINK_TYPES = ['text/uri-list', 'text/plain', 'text/html']
const shareLink = 'https://drive.proton.me/urls/ABC123#key456'

function linkDrag(opts: { types?: string[], target?: EventTarget | null, list?: string } = {}) {
    return dragEvent({
        types: opts.types ?? LINK_TYPES,
        target: opts.target,
        data: { 'text/uri-list': opts.list ?? shareLink, 'text/plain': opts.list ?? shareLink },
    })
}

describe('link drags', () => {
    test('a link from another page or app', () => {
        expect(isExternalLinkDrag(linkDrag())).toBe(true)
        expect(isExternalLinkDrag(linkDrag({ types: ['text/plain'] }))).toBe(true)
        expect(isExternalLinkDrag(linkDrag({ types: ['text/plain', RISU_APP_INTERNAL_DRAG_TYPE] }))).toBe(false)
        expect(isExternalLinkDrag(linkDrag({ types: ['text/plain', RISU_SIDEBAR_DRAG_TYPE] }))).toBe(false)
        expect(isExternalLinkDrag(linkDrag({ types: [...LINK_TYPES, 'Files'] }))).toBe(false)
        expect(isExternalLinkDrag(linkDrag({ types: [...LINK_TYPES, RISU_APP_INTERNAL_DRAG_TYPE] }))).toBe(false)
        expect(isExternalLinkDrag(linkDrag({ types: [...LINK_TYPES, RISU_SIDEBAR_DRAG_TYPE] }))).toBe(false)
    })

    test('over a text box the text goes into the box, not to an import', () => {
        const box = document.createElement('textarea')
        const inBox = document.createElement('div')
        inBox.setAttribute('contenteditable', 'true')
        const child = document.createElement('span')
        inBox.appendChild(child)
        expect(isExternalLinkDrag(linkDrag({ target: box }))).toBe(false)
        expect(isExternalTextIntoTextBox(linkDrag({ target: box }))).toBe(true)
        expect(isExternalTextIntoTextBox(linkDrag({ target: child, types: ['text/plain'] }))).toBe(true)
        expect(isExternalTextIntoTextBox(linkDrag())).toBe(false)
        expect(isExternalTextIntoTextBox(dragEvent({ target: box }))).toBe(false)
        expect(isExternalTextIntoTextBox(linkDrag({ target: box, types: [...LINK_TYPES, RISU_APP_INTERNAL_DRAG_TYPE] }))).toBe(false)
    })

    test('uses the first supported URI, skipping comments, then falls back to plain text', async () => {
        const realm = 'https://realm.risuai.net/character/abc'
        const data = { 'text/uri-list': `# ${realm}\r\nhttps://example.com/\r\n${shareLink}\r\n${realm}`, 'text/plain': realm }
        expect(await droppedLink(dragEvent({ types: LINK_TYPES, data }))).toBe(shareLink)
        data['text/uri-list'] = 'https://example.com/'
        expect(await droppedLink(dragEvent({ types: LINK_TYPES, data }))).toBe(realm)
        expect(await droppedLink(linkDrag({ list: '' }))).toBeNull()
    })

    test('reads a single Windows shortcut but preserves mixed and image file drops', async () => {
        const file = new File([`[Other]\r\nURL=https://example.com\r\n[InternetShortcut]\r\nURL=${shareLink}\r\n`], 'share.URL')
        const event = dragEvent({ files: [file] })
        expect(isExternalLinkDrag(event)).toBe(true)
        expect(await droppedLink(event)).toBe(shareLink)
        expect(isExternalLinkDrag(dragEvent({ files: [file, png] }))).toBe(false)
        expect(isExternalLinkDrag(dragEvent({ files: [png], types: ['Files', ...LINK_TYPES] }))).toBe(false)
        expect(isExternalLinkDrag(dragEvent({ files: [file], types: ['Files', RISU_APP_INTERNAL_DRAG_TYPE] }))).toBe(false)
        const broken = new File(['[InternetShortcut]\nIconFile=' + shareLink], 'broken.url')
        expect(await droppedLink(dragEvent({ files: [broken] }))).toBeNull()
    })
})

// What Chrome hands over for a picture dragged from another tab (measured 2026-12-23).
const hash = '014e93dafd0bc9ea52d58280598834129a33b4eb5dd85b492ddb93b0be35c95a'
const picture = `https://sv.risuai.xyz/resource/${hash}`
const webp = new File([new Uint8Array([82, 73])], 'image.webp', { type: 'image/webp' })

function pictureDrag(uri: string, html = `<img src="${uri}" alt="Bot">`, file = webp) {
    return dragEvent({ types: ['text/uri-list', 'text/html', 'Files'], files: [file], data: { 'text/uri-list': uri, 'text/html': html } })
}

describe('pictures dragged from a web page', () => {
    test('a picture inside a link brings the link, a Realm card picture its bot', () => {
        expect(droppedPictureLink(pictureDrag(shareLink, '<img src="https://example.com/a.webp">'))).toBe(shareLink)
        expect(droppedPictureLink(pictureDrag(picture))).toEqual({ hash, name: 'Bot' })
    })

    test('other pictures, files from the computer and in-app drags stay files', () => {
        expect(droppedPictureLink(pictureDrag('https://example.com/card.png', undefined, png))).toBeNull()
        expect(droppedPictureLink(dragEvent({ files: [png] }))).toBeNull()
        const internal = dragEvent({ types: ['text/uri-list', 'Files', RISU_APP_INTERNAL_DRAG_TYPE], files: [webp], data: { 'text/uri-list': shareLink } })
        expect(droppedPictureLink(internal)).toBeNull()
    })

    test('the module page takes the link in its list and its editor, and other pictures as before', async () => {
        for (const accepts of [true, false]) {
            const onDrop = vi.fn()
            const onLink = vi.fn()
            const surface = new FileDropSurface({ accepts: () => accepts, onDrop, onLink })
            const event = pictureDrag(picture)
            await surface.drop(event)
            expect(onLink).toHaveBeenCalledExactlyOnceWith({ hash, name: 'Bot' })
            expect(onDrop).not.toHaveBeenCalled()
            expect(event.stopPropagation).toHaveBeenCalled()
            await surface.drop(pictureDrag('https://example.com/card.png', undefined, png))
            expect(onLink).toHaveBeenCalledTimes(1)
            expect(onDrop).toHaveBeenCalledTimes(accepts ? 1 : 0)
        }
    })

    test('a place for pictures only (a persona icon) still gets the picture', async () => {
        const onDrop = vi.fn()
        await new FileDropSurface({ accepts: draggedItemsAreImages, onDrop }).drop(pictureDrag(shareLink))
        expect(onDrop).toHaveBeenCalledExactlyOnceWith([webp])
    })
})

describe('draggedItemsAreImages', () => {
    test('every item must be an image file', () => {
        expect(draggedItemsAreImages(dragEvent({ items: [{ kind: 'file', type: 'image/png' }, { kind: 'file', type: 'image/webp' }] }))).toBe(true)
        expect(draggedItemsAreImages(dragEvent({ items: [{ kind: 'file', type: 'image/png' }, { kind: 'file', type: '' }] }))).toBe(false)
        expect(draggedItemsAreImages(dragEvent({ items: [] }))).toBe(false)
    })
})

describe('FileDropSurface', () => {
    test('shows the frame and asks for a copy while outside files are over it', () => {
        const surface = new FileDropSurface({ onDrop: () => {} })
        const event = dragEvent()
        surface.over(event)
        expect(surface.active).toBe(true)
        expect(event.preventDefault).toHaveBeenCalled()
        expect(event.dataTransfer!.dropEffect).toBe('copy')
    })

    test('ignores drags it does not accept, which then fall through to the app', () => {
        const surface = new FileDropSurface({ accepts: draggedItemsAreImages, onDrop: () => {} })
        const event = dragEvent({ files: [risum] })
        surface.over(event)
        expect(surface.active).toBe(false)
        expect(event.preventDefault).not.toHaveBeenCalled()

        const internal = dragEvent({ types: ['Files', RISU_APP_INTERNAL_DRAG_TYPE] })
        surface.over(internal)
        expect(surface.active).toBe(false)
    })

    test('stays on while the pointer moves between its own children', () => {
        const surface = new FileDropSurface({ onDrop: () => {} })
        const region = document.createElement('div')
        const child = document.createElement('span')
        region.appendChild(child)
        surface.over(dragEvent())
        surface.leave(dragEvent({ currentTarget: region, relatedTarget: child }))
        expect(surface.active).toBe(true)
        surface.leave(dragEvent({ currentTarget: region, relatedTarget: document.body }))
        expect(surface.active).toBe(false)
    })

    test('a drop hands the files over and keeps them from the app-wide import', () => {
        const onDrop = vi.fn()
        const surface = new FileDropSurface({ onDrop })
        surface.over(dragEvent())
        const event = dragEvent({ files: [risum, png] })
        surface.drop(event)
        expect(onDrop).toHaveBeenCalledWith([risum, png])
        expect(event.preventDefault).toHaveBeenCalled()
        expect(event.stopPropagation).toHaveBeenCalled()
        expect(surface.active).toBe(false)
    })

    test('a drop it does not accept is left alone', () => {
        const onDrop = vi.fn()
        const surface = new FileDropSurface({ accepts: draggedItemsAreImages, onDrop })
        const event = dragEvent({ files: [risum] })
        surface.drop(event)
        expect(onDrop).not.toHaveBeenCalled()
        expect(event.stopPropagation).not.toHaveBeenCalled()
    })

    test('a link goes to onLink, and without onLink it falls through to the app', async () => {
        const onDrop = vi.fn()
        const onLink = vi.fn()
        const surface = new FileDropSurface({ onDrop, onLink })
        const over = linkDrag()
        surface.over(over)
        expect(surface.active).toBe(true)
        expect(over.dataTransfer!.dropEffect).toBe('copy')
        const event = linkDrag()
        await surface.drop(event)
        expect(onLink).toHaveBeenCalledWith(shareLink)
        expect(onDrop).not.toHaveBeenCalled()
        expect(event.stopPropagation).toHaveBeenCalled()

        const filesOnly = new FileDropSurface({ onDrop })
        const passing = linkDrag()
        filesOnly.over(passing)
        filesOnly.drop(passing)
        expect(filesOnly.active).toBe(false)
        expect(passing.preventDefault).not.toHaveBeenCalled()
        expect(passing.stopPropagation).not.toHaveBeenCalled()
    })

    test('module editing still captures text and shortcuts even when file import is disabled', async () => {
        const onDrop = vi.fn()
        const onLink = vi.fn()
        const editor = new FileDropSurface({ accepts: () => false, onDrop, onLink })
        const text = dragEvent({ types: ['text/plain'], data: { 'text/plain': '본문 ' + shareLink } })
        editor.over(text)
        expect(text.dataTransfer!.dropEffect).toBe('copy')
        await editor.drop(text)
        expect(onLink).toHaveBeenCalledWith(shareLink)
        const file = new File(['[InternetShortcut]\nURL=' + shareLink], 'test.url')
        const shortcut = dragEvent({ files: [file] })
        const pending = editor.drop(shortcut)
        expect(shortcut.stopPropagation).toHaveBeenCalled()
        await pending
        expect(onLink).toHaveBeenCalledTimes(2)
        const unsupported = linkDrag({ list: 'unrelated' })
        await editor.drop(unsupported)
        expect(unsupported.stopPropagation).toHaveBeenCalled()
        expect(onLink).toHaveBeenLastCalledWith(null)
        const image = dragEvent({ files: [png] })
        await editor.drop(image)
        expect(image.stopPropagation).not.toHaveBeenCalled()
        expect(onDrop).not.toHaveBeenCalled()
    })

    test('any drop in the window ends the preview, and the listener can be removed', () => {
        const surface = new FileDropSurface({ onDrop: () => {} })
        const detach = surface.attachWindowReset()
        surface.over(dragEvent())
        window.dispatchEvent(new Event('drop'))
        expect(surface.active).toBe(false)

        detach()
        surface.over(dragEvent())
        window.dispatchEvent(new Event('drop'))
        expect(surface.active).toBe(true)
    })
})
