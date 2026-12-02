import { drawableNode, ignoreUndrawableImage } from './gui/pictureDrawOptions'

const PORTABLE_STYLE_PROPERTIES = [
    'display', 'visibility', 'box-sizing',
    'position', 'top', 'right', 'bottom', 'left', 'z-index',
    'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height', 'aspect-ratio',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'overflow', 'overflow-x', 'overflow-y',
    'color', 'background-color', 'background-image', 'background-size',
    'background-position', 'background-repeat', 'background-clip',
    'border-top', 'border-right', 'border-bottom', 'border-left',
    'border-radius', 'border-collapse', 'border-spacing', 'table-layout', 'box-shadow', 'outline',
    'font-family', 'font-size', 'font-style', 'font-weight', 'line-height',
    'letter-spacing', 'text-align', 'text-decoration', 'text-shadow',
    'white-space', 'word-break', 'overflow-wrap',
    'object-fit', 'object-position', 'opacity', 'filter', 'clip-path',
    'flex', 'flex-basis', 'flex-direction', 'flex-grow', 'flex-shrink',
    'flex-wrap', 'align-content', 'align-items', 'align-self',
    'justify-content', 'justify-items', 'justify-self', 'gap',
    'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row',
    'transform', 'transform-origin', 'transform-style', 'perspective', 'perspective-origin', 'backface-visibility', 'vertical-align',
    'fill', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
    'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity',
] as const

// Writing every property above on every element made a copy about 2 KB of
// style per element, so a long reply ran to megabytes and a board refused the
// post ("request entity too large", the user's report, 2026-10-28). Now a
// property goes out only where it changes something:
// - those a child takes from its parent (CSS inheritance) only where they
//   differ from the parent's value (the copied root writes them all);
// - the rest only where they differ from the browser's default for the tag;
// - ALWAYS_STYLE_PROPERTIES on every element, since a board's own stylesheet
//   (Arca's editor view sets paragraph margins, size and line height) would
//   otherwise take their place.
const INHERITED_STYLE_PROPERTIES = new Set<string>([
    'visibility', 'color', 'font-family', 'font-size', 'font-style', 'font-weight', 'line-height',
    'letter-spacing', 'text-align', 'text-shadow', 'white-space', 'word-break', 'overflow-wrap',
    'border-collapse', 'border-spacing',
    'fill', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
])
const ALWAYS_STYLE_PROPERTIES = new Set<string>([
    'display', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'color', 'font-size', 'line-height', 'font-weight', 'text-align',
])

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/** Call directly in the click handler, before awaiting downloads. ClipboardItem
 * accepts a promised Blob, so the browser can authorize the write while the
 * click still has focus/user activation. Never silently downgrade image logs
 * to text or retry writeText after a focus failure. */
export function writeChatClipboard(text: string | Promise<string>, html: Promise<string>): Promise<void> {
    const content = html.then(value => new Blob([value], { type: 'text/html' }))
    // The text log's plain text comes with its HTML, after the click (logCaptureState.svelte.ts).
    const plain = typeof text === 'string' ? new Blob([text], { type: 'text/plain' }) : text.then(value => new Blob([value], { type: 'text/plain' }))
    // The browser may reject before it ever consumes the promised HTML.
    void content.catch(() => {})
    if (plain instanceof Promise) void plain.catch(() => {})
    if (!document.hasFocus()) {
        return Promise.reject(new Error('리스 창으로 돌아온 뒤 복사 버튼을 다시 눌러 주세요. 클립보드에는 아직 복사되지 않았습니다.'))
    }
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        return Promise.reject(new Error('이 브라우저에서는 이미지가 포함된 HTML 복사를 사용할 수 없습니다. localhost 또는 HTTPS에서 열어 주세요.'))
    }
    try {
        return navigator.clipboard.write([new ClipboardItem({
            'text/plain': plain,
            'text/html': content,
        })])
    } catch (error) {
        return Promise.reject(error)
    }
}

export function chatClipboardErrorMessage(error: unknown): string {
    if (!(error instanceof Error) && typeof Event !== 'undefined' && error instanceof Event) {
        return '채팅을 복사하지 못했습니다: 그림 하나를 읽지 못했습니다.'
    }
    const message = error instanceof Error ? error.message : String(error)
    if (/not focused|notallowed|denied|not allowed/i.test(message)
        || (error instanceof DOMException && error.name === 'NotAllowedError')) {
        return '복사 권한 또는 창 포커스가 없어 복사하지 못했습니다. 리스 창으로 돌아와 복사 버튼을 다시 눌러 주세요.'
    }
    return `채팅을 복사하지 못했습니다: ${message}`
}

export function extractCssUrls(value: string): string[] {
    const urls: string[] = []
    const pattern = /url\(\s*(?:(['"])(.*?)\1|([^)]*))\s*\)/gi
    for (const match of value.matchAll(pattern)) {
        const url = (match[2] ?? match[3] ?? '').trim()
        if (url) urls.push(url)
    }
    return urls
}

// Images go into a copy no larger than they are shown (twice that, for
// sharp screens; CLIPBOARD_IMAGE_MAX_EDGE on the long side at most) and as
// WebP. A board keeps the pasted images inline in the post it sends, and
// full-size originals (a portrait drawn at 80 px, a large background on every
// box that uses it) made a single reply too large for Arca: "413 request
// entity too large" (the user's report, 2026-10-17).
export const CLIPBOARD_IMAGE_MAX_EDGE = 1600
const CLIPBOARD_IMAGE_DENSITY = 2
const CLIPBOARD_WEBP_QUALITY = 0.85
// Arca uploads only these types; a pasted AVIF was removed within 15 s (2026-11-14).
const BOARD_UPLOADED_IMAGE_TYPES = /^(?:jpe?g|png|gif|webp)$/i

/**
 * The max-width an image of a copy carries: no wider than it was shown.
 * Arca drops a pasted image's width (style and attribute) and shows it at
 * its pixel width, twice the shown size here, but keeps max-width, min()
 * included (tested on a post, 2026-10-26). The user wants a log to look as
 * it does in the app.
 */
export function boardMaxWidth(shownWidth: number): string {
    return `min(100%, ${Math.round(shownWidth)}px)`
}

export type CopyWidth = 'card' | 'shown'
export type CopyUnboardable = 'unfold' | 'image'

/**
 * 2026-11-14: keep the user's width choice identical in both copy paths.
 * 'shown' gives the reply `shownWidth` (its body as laid out in the app) inside
 * the card, so the card adds its own side padding (16px each).
 */
export function boardCopyWrapper(content: string, textColor: string, backgroundColor: string, width: CopyWidth = 'card', shownWidth = 0): string {
    const maxWidth = width === 'shown' && shownWidth > 0 ? boardMaxWidth(shownWidth + 32) : '600px'
    return `<div style="font-family: 'Segoe UI', Roboto, Arial, sans-serif; color: ${textColor}; line-height: 1.6; max-width: ${maxWidth}; margin: 0.5rem auto; background: ${backgroundColor}; border-radius: 8px; overflow: hidden;">
<div style="padding: 12px 16px;">
${content}
</div>
</div>`
}

export interface BoardBlockDecision {
    isRoot?: boolean
    width: number
    height: number
    hasVisibleContent?: boolean
    overlappingAbsolute?: boolean
    lonePositionedChild?: boolean
    backgroundImage?: string
    pictureOnlyBackground?: boolean
    opacity?: string
    filter?: string
    backdropFilter?: string
    mixBlendMode?: string
    clipPath?: string
    maskImage?: string
    writingMode?: string
    transform?: string
    overflowX?: string
    scrollWidth?: number
    clientWidth?: number
}

function nonTranslationTransform(value: string): boolean {
    if (!value || value === 'none') return false
    const matrix = /^matrix\(([^)]+)\)$/.exec(value)
    if (matrix) {
        const values = matrix[1].split(',').map(Number)
        return values.length !== 6 || values.some((number, index) => !Number.isFinite(number) || index < 4 && Math.abs(number - (index === 0 || index === 3 ? 1 : 0)) > 0.0001)
    }
    const matrix3d = /^matrix3d\(([^)]+)\)$/.exec(value)
    if (matrix3d) {
        const values = matrix3d[1].split(',').map(Number)
        return values.length !== 16 || values.some((number, index) => !Number.isFinite(number) || ![12, 13, 14].includes(index) && Math.abs(number - ([0, 5, 10, 15].includes(index) ? 1 : 0)) > 0.0001)
    }
    return !/^(?:translate(?:3d|X|Y|Z)?\([^)]*\)\s*)+$/i.test(value)
}

/** 2026-11-14: decide which effects from the 2026-11-13 probe need a picture. */
export function shouldRasterizeBoardBlock(input: BoardBlockDecision): boolean {
    if (input.isRoot || input.width <= 0 || input.height <= 0 || input.height > 4000) return false
    if (input.overlappingAbsolute && !input.lonePositionedChild) return true
    if (input.backgroundImage && input.backgroundImage !== 'none' && !input.pictureOnlyBackground && input.hasVisibleContent) return true
    if (input.hasVisibleContent && (
        Number(input.opacity ?? '1') < 1 ||
        !!input.filter && input.filter !== 'none' ||
        !!input.backdropFilter && input.backdropFilter !== 'none' ||
        !!input.mixBlendMode && input.mixBlendMode !== 'normal' ||
        !!input.clipPath && input.clipPath !== 'none' ||
        !!input.maskImage && input.maskImage !== 'none'
    )) return true
    if (/^(?:vertical-rl|vertical-lr|sideways(?:-rl|-lr)?)$/i.test(input.writingMode ?? '')) return true
    if (nonTranslationTransform(input.transform ?? 'none')) return true
    return /^(?:auto|scroll|hidden)$/.test(input.overflowX ?? '') && (input.scrollWidth ?? 0) > (input.clientWidth ?? 0) + 1
}

/** Pixel size an image of `naturalWidth`×`naturalHeight` goes into a copy at, shown in a box of `boxWidth`×`boxHeight` CSS px (unknown: only the edge cap). */
export function clipboardImageSize(naturalWidth: number, naturalHeight: number, boxWidth = 0, boxHeight = 0): { width: number; height: number } {
    let scale = 1
    // Enough to cover the box at twice its size whatever the fit (cover, contain, fill).
    if (boxWidth > 0 && boxHeight > 0) scale = Math.min(1, Math.max(boxWidth * CLIPBOARD_IMAGE_DENSITY / naturalWidth, boxHeight * CLIPBOARD_IMAGE_DENSITY / naturalHeight))
    scale = Math.min(scale, CLIPBOARD_IMAGE_MAX_EDGE / Math.max(naturalWidth, naturalHeight))
    return { width: Math.max(1, Math.round(naturalWidth * scale)), height: Math.max(1, Math.round(naturalHeight * scale)) }
}

/** An animated PNG (acTL) or WebP (ANIM) would lose its motion when redrawn. */
export function isAnimatedImageDataUrl(dataUrl: string): boolean {
    const match = /^data:image\/(png|webp);base64,/i.exec(dataUrl)
    if (!match) return false
    try {
        // 8192 base64 characters (a multiple of 4) decode on their own.
        const head = atob(dataUrl.slice(match[0].length, match[0].length + 8192))
        return match[1].toLowerCase() === 'png' ? head.includes('acTL') : head.includes('ANIM')
    } catch {
        return false
    }
}

/** A canvas as WebP, or PNG where the browser does not write WebP (it keeps transparency either way). */
function encodeClipboardCanvas(canvas: HTMLCanvasElement): string {
    const webp = canvas.toDataURL('image/webp', CLIPBOARD_WEBP_QUALITY)
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png')
}

/**
 * The embedded image `dataUrl` redrawn at clipboardImageSize as WebP. PNG,
 * JPEG and WebP change only when smaller; other redrawable types always
 * change. GIF, SVG and animated PNG/WebP stay as they are. If
 * createImageBitmap cannot decode a type that must change, try an <img>;
 * if both decoders fail, leave the original image as it is.
 */
export async function shrinkClipboardImage(dataUrl: string, boxWidth = 0, boxHeight = 0): Promise<string> {
    const match = /^data:image\/(png|jpe?g|webp|bmp|avif)[;,]/i.exec(dataUrl)
    if (!match || isAnimatedImageDataUrl(dataUrl)) return dataUrl
    const mustConvert = !BOARD_UPLOADED_IMAGE_TYPES.test(match[1])
    let bitmap: ImageBitmap | undefined
    try {
        if (typeof createImageBitmap === 'function') {
            try { bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob()) }
            catch { if (!mustConvert) return dataUrl }
        }
        if (!bitmap && !mustConvert) return dataUrl
        const fallback = bitmap ? null : await loadClipboardImage(dataUrl)
        const image = bitmap ?? fallback!
        const { width, height } = clipboardImageSize(bitmap?.width ?? fallback!.naturalWidth, bitmap?.height ?? fallback!.naturalHeight, boxWidth, boxHeight)
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d')
        if (!context) return dataUrl
        context.imageSmoothingEnabled = true
        context.imageSmoothingQuality = 'high'
        context.drawImage(image, 0, 0, width, height)
        const encoded = encodeClipboardCanvas(canvas)
        return mustConvert || encoded.length < dataUrl.length ? encoded : dataUrl
    } catch {
        return dataUrl
    } finally {
        bitmap?.close()
    }
}

/** A copy's size for the "copied" notice: KB under 1 MB, else MB with one decimal. */
/**
 * The post budget a copy is held to, and how much of it counts. Arca refuses
 * a post past its request limit with "request entity too large": measured
 * 2026-10-28 on a private channel with synthetic text, 512 KB of editor HTML
 * posted and 768 KB, 1 MB and 4 MB did not. A pasted data-URI <img> is
 * uploaded and replaced by an Arca address (about 150 bytes), and a CSS
 * background data URI is dropped at posting, so their bytes do not count.
 */
export const BOARD_POST_SAFE_BYTES = 450 * 1024
const BOARD_IMAGE_URL_BYTES = 150

/** Bytes of `html` that count toward a board's post size (images as their board address). */
export function boardPostBytes(html: string): number {
    const counted = html.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, 'x'.repeat(BOARD_IMAGE_URL_BYTES))
    return new Blob([counted]).size
}

export function clipboardSizeLabel(bytes: number): string {
    return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(reader.error ?? new Error('Failed to encode clipboard asset'))
        reader.readAsDataURL(blob)
    })
}

export async function fetchClipboardDataUrl(url: string, fetchFn: FetchLike = fetch): Promise<string> {
    if (!url || url.startsWith('data:')) return url
    const response = await fetchFn(url, { credentials: 'include' })
    if (!response.ok) throw new Error(`Clipboard asset fetch failed: ${response.status}`)
    return blobToDataUrl(await response.blob())
}

export async function inlineCssUrls(
    value: string,
    toDataUrl: (url: string) => Promise<string>,
): Promise<string> {
    let output = value
    const urls = [...new Set(extractCssUrls(value))]
    for (const url of urls) {
        if (url.startsWith('data:')) continue
        try {
            const embedded = await toDataUrl(url)
            if (!embedded) continue
            output = output.split(url).join(embedded)
        } catch {
            // Keep the original URL as a last-resort link instead of deleting
            // the author's background or failing the whole clipboard copy.
        }
    }
    return output
}

/**
 * Whether two computed values draw the same. A border, outline or text
 * decoration that is not drawn (style none, or zero width as the app's
 * stylesheet leaves every border) still names a style and a color, which
 * differ from the browser default.
 */
function sameStyleValue(property: string, value: string, baseline: string): boolean {
    if (value === baseline) return true
    if (!/^(border-(top|right|bottom|left)|outline|text-decoration)$/.test(property)) return false
    const undrawn = (text: string) => /\bnone\b/.test(text) || /(^|\s)0px(\s|$)/.test(text)
    return undrawn(value) && undrawn(baseline)
}

/**
 * The style an element carries into the copy. `parent` is its parent's
 * computed style (null for the copied root) and `defaults` the browser's
 * default for its tag; without them every property goes out (pseudo-elements).
 */
export function portableStyle(style: CSSStyleDeclaration, parent?: CSSStyleDeclaration | null, defaults?: CSSStyleDeclaration | null): string {
    const result: string[] = []
    for (const property of PORTABLE_STYLE_PROPERTIES) {
        const value = style.getPropertyValue(property)
        if (!value) continue
        const important = style.getPropertyPriority(property)
        if (!important && !ALWAYS_STYLE_PROPERTIES.has(property)) {
            const baseline = INHERITED_STYLE_PROPERTIES.has(property) ? parent : defaults
            if (baseline && sameStyleValue(property, value, baseline.getPropertyValue(property))) continue
            // An origin is the element's own box in pixels and only matters
            // with a transform or perspective to apply it to.
            if (baseline && property === 'transform-origin' && style.getPropertyValue('transform') === 'none') continue
            if (baseline && property === 'perspective-origin' && style.getPropertyValue('perspective') === 'none') continue
            // Box sizing does nothing to a run of text.
            if (baseline && property === 'box-sizing' && style.getPropertyValue('display') === 'inline') continue
        }
        result.push(`${property}:${value}${important ? ' !important' : ''}`)
    }
    return result.join(';')
}

/**
 * Whether an element shows in the reply: displayed, not fixed to the screen,
 * and visible (a hidden box with something visible inside still counts).
 */
function shownInCopy(element: Element, computed: CSSStyleDeclaration): boolean {
    if (computed.display === 'none' || computed.position === 'fixed') return false
    if (computed.visibility === 'hidden' || computed.visibility === 'collapse') {
        return Array.from(element.querySelectorAll('*')).some((inner) => getComputedStyle(inner).visibility === 'visible')
    }
    return true
}

function boxesOverlap(a: DOMRect, b: DOMRect): boolean {
    return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0
        && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

function overlayBlocks(root: HTMLElement, visible: Set<Element>, styleOf: (element: Element) => CSSStyleDeclaration): Set<HTMLElement> {
    const blocks = new Set<HTMLElement>()
    for (const element of visible) {
        if (!(element instanceof HTMLElement) || styleOf(element).position !== 'absolute') continue
        let container = element.parentElement
        while (container && container !== root && (!styleOf(container).position || styleOf(container).position === 'static')) container = container.parentElement
        if (!container || container === root || !visible.has(container)) continue
        const box = element.getBoundingClientRect()
        let overlaps = false
        for (const other of visible) {
            if (other === element || !container.contains(other) || element.contains(other) || other.contains(element)) continue
            if (boxesOverlap(box, other.getBoundingClientRect())) { overlaps = true; break }
        }
        if (!overlaps) {
            // Text in the containing block has no sibling element box of its own.
            const text = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT)
            for (let node = text.nextNode(); node; node = text.nextNode()) {
                if (element.contains(node) || !node.textContent?.trim() || !node.parentElement || !visible.has(node.parentElement)) continue
                try {
                    const range = container.ownerDocument.createRange()
                    range.selectNodeContents(node)
                    if (boxesOverlap(box, range.getBoundingClientRect())) { overlaps = true; break }
                } catch { /* A DOM adapter may not lay out text ranges. */ }
            }
        }
        if (overlaps) blocks.add(container)
    }
    return blocks
}

async function waitForClipboardBlockImages(block: HTMLElement): Promise<void> {
    const images = block instanceof HTMLImageElement ? [block, ...Array.from(block.querySelectorAll('img'))] : Array.from(block.querySelectorAll('img'))
    for (const image of images) {
        if (image.loading === 'lazy') image.loading = 'eager'
        if (image.complete) continue
        await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => { cleanup(); reject(new Error('Clipboard block image timed out')) }, 20000)
            const cleanup = () => {
                clearTimeout(timeout)
                image.removeEventListener('load', loaded)
                image.removeEventListener('error', failed)
            }
            const loaded = () => { cleanup(); resolve() }
            const failed = () => { cleanup(); reject(new Error('Clipboard block image failed')) }
            image.addEventListener('load', loaded, { once: true })
            image.addEventListener('error', failed, { once: true })
            if (image.complete) loaded()
        })
    }
}

function startsFormattingContext(style: CSSStyleDeclaration): boolean {
    return !!style.overflow && style.overflow !== 'visible' && style.overflow !== 'clip'
        || /^(?:flow-root|flex|inline-flex|grid|inline-grid|inline-block|table|inline-table|table-cell)$/.test(style.display)
        || !!style.float && style.float !== 'none'
        || /^(?:absolute|fixed)$/.test(style.position)
}

/**
 * The top margin a block's first children push out through its top edge
 * (CSS margin collapsing). In the chat a picture or paragraph inside a box
 * carries the reading style's 2em margin, which sits above the box; drawn on
 * its own, the box would hold that margin inside and show its content that
 * much lower, cut at the bottom (seen on the test server, 2026-11-14).
 */
export function marginThroughTop(block: Element, styleOf: (element: Element) => CSSStyleDeclaration = getComputedStyle): number {
    let margin = 0
    let parent = block
    for (let depth = 0; depth < 32; depth++) {
        const style = styleOf(parent)
        if (parseFloat(style.borderTopWidth) > 0 || parseFloat(style.paddingTop) > 0 || startsFormattingContext(style)) break
        let child: Element | null = null
        for (const node of Array.from(parent.childNodes)) {
            if (node.nodeType === Node.TEXT_NODE) {
                if (node.textContent?.trim()) break
                continue
            }
            if (!(node instanceof Element)) continue
            const childStyle = styleOf(node)
            if (childStyle.display === 'none' || /^(?:absolute|fixed)$/.test(childStyle.position) || childStyle.float && childStyle.float !== 'none') continue
            child = node
            break
        }
        if (!child) break
        const childStyle = styleOf(child)
        if (!/^(?:block|list-item|table|flex|grid|flow-root)$/.test(childStyle.display)) break
        margin = Math.max(margin, parseFloat(childStyle.marginTop) || 0)
        parent = child
    }
    return margin
}

async function drawClipboardBlock(block: HTMLElement, width: number, height: number): Promise<string> {
    await waitForClipboardBlockImages(block)
    const htmlToImage = await import('html-to-image')
    // Keep children's collapsed top margin out of the picture: an equal
    // negative top margin on the drawn box collapses with it to zero, so the box
    // and everything placed against it (an overlaid badge) start at the top as
    // in the chat; the bottom margin falls below the canvas.
    const pushed = /^(?:block|list-item)$/.test(getComputedStyle(block).display) ? marginThroughTop(block) : 0
    const canvas = await htmlToImage.toCanvas(block, {
        filter: drawableNode,
        onImageErrorHandler: ignoreUndrawableImage,
        width, height, canvasWidth: width, canvasHeight: height,
        pixelRatio: CLIPBOARD_IMAGE_DENSITY, skipAutoScale: true,
        style: pushed > 0 ? { margin: '0', marginTop: `${-pushed}px` } : { margin: '0' },
    })
    return encodeClipboardCanvas(canvas)
}

/**
 * The browser's own style for each tag, read in a blank frame so the app's
 * stylesheets (which reset margins, borders and box sizing) do not count as
 * defaults. Null where no frame can be made; then nothing is left out.
 */
function createDefaultStyles(doc: Document): { of: (element: Element) => CSSStyleDeclaration | null, dispose: () => void } {
    const none = { of: () => null, dispose: () => {} }
    const body = doc.body ?? doc.documentElement
    if (!body) return none
    let frame: HTMLIFrameElement
    try {
        frame = doc.createElement('iframe')
        frame.setAttribute('aria-hidden', 'true')
        frame.tabIndex = -1
        frame.style.cssText = 'position:absolute;left:-10000px;top:0;width:600px;height:200px;border:0;visibility:hidden;pointer-events:none'
        body.appendChild(frame)
    } catch {
        return none
    }
    const blank = frame.contentDocument
    const view = frame.contentWindow
    if (!blank || !view || !blank.body) {
        frame.remove()
        return none
    }
    const byTag = new Map<string, CSSStyleDeclaration | null>()
    return {
        of(element) {
            const key = `${element.namespaceURI ?? ''} ${element.localName}`
            if (byTag.has(key)) return byTag.get(key) ?? null
            let style: CSSStyleDeclaration | null = null
            try {
                const probe = element.namespaceURI ? blank.createElementNS(element.namespaceURI, element.localName) : blank.createElement(element.localName)
                const host = element.namespaceURI === 'http://www.w3.org/2000/svg' && element.localName !== 'svg'
                    ? blank.body.appendChild(blank.createElementNS('http://www.w3.org/2000/svg', 'svg'))
                    : blank.body
                host.appendChild(probe)
                style = view.getComputedStyle(probe)
                // An empty answer (no layout here) would leave everything out.
                if (!style.getPropertyValue('display')) style = null
            } catch {
                style = null
            }
            byTag.set(key, style)
            return style
        },
        dispose() { frame.remove() },
    }
}

/**
 * COPY-AUTO-MARGIN (2026-12-03): side margins a class rule set to auto.
 * getComputedStyle gives their used pixels, and those are 0 when the box fills
 * or overflows its parent: a bot's 32em frame in the text log's narrower box,
 * or its 100% width on a phone. The copy then pinned it to the left of the
 * wider post (the user's report: "야스파티봇 이미지 액자는 좌측 정렬").
 * Typed OM's computed value keeps the keyword; a browser without it falls
 * back to the pixel inference below.
 */
function authoredAutoMargins(source: Element): boolean {
    try {
        const map = (source as Element & { computedStyleMap?: () => { get(property: string): unknown } }).computedStyleMap?.()
        return !!map && String(map.get('margin-left')) === 'auto' && String(map.get('margin-right')) === 'auto'
    } catch {
        return false
    }
}

function preservePortableLayout(source: HTMLElement, clone: HTMLElement, computed: CSSStyleDeclaration, hasText: boolean, hasPseudo: boolean): void {
    const isMedia = /^(IMG|VIDEO|CANVAS|SVG)$/.test(source.tagName)
    const isOutOfFlow = computed.position === 'absolute' || computed.position === 'fixed'
    const mediaFrame = !hasText && (hasPseudo || !!source.querySelector('img,video,canvas,svg') || !!computed.backgroundImage && computed.backgroundImage !== 'none')
    const childStyles = Array.from(source.children).filter(child => !/^(STYLE|SCRIPT|LINK)$/.test(child.tagName))
        .map(child => getComputedStyle(child)).filter(style => style.display !== 'none')
    const positionedChildren = childStyles.filter(style => style.position === 'absolute' || style.position === 'fixed')
    const directText = Array.from(source.childNodes).some(child => child.nodeType === Node.TEXT_NODE && !!child.textContent?.trim())
    // A notebook cover/canvas may consist entirely of absolutely positioned
    // panels. Its measured height is the ONLY thing keeping it in the flow.
    const positionedCanvas = !directText && positionedChildren.length > 0 && positionedChildren.length === childStyles.length
    // A table cell's computed height includes its image. Keeping that old
    // pixel height while the destination narrows the image creates an empty
    // strip inside the author's frame.
    if (/^(TABLE|THEAD|TBODY|TFOOT|TR|TD|TH)$/.test(source.tagName) && !positionedCanvas) {
        clone.style.height = 'auto'
        clone.style.minHeight = '0'
    }
    // getComputedStyle resolves auto heights/widths to the CURRENT pixel box.
    // Freezing those pixels makes details opening overlap following paragraphs,
    // and forces short labels to wrap letter-by-letter in a narrower editor.
    // A run of text (display: inline) takes no size of its own and wraps as
    // its block does, so it needs none of this (and the copy stays smaller).
    if (!isMedia && !isOutOfFlow && !mediaFrame && !positionedCanvas && computed.display !== 'inline') {
        // A fixed text panel lost its height and width when the copy froze or erased its used pixels.
        // Its height goes out as a floor (min-height): Arca drops overflow and position, so what the
        // app clipped or laid over the panel flows inside it there, and a fixed height let that run
        // over the next paragraph (a badge over a picture, 2026-11-13 harness).
        const fixedHeight = source.style.height && source.style.height !== 'auto' && !source.style.height.endsWith('%') ? source.style.height : ''
        clone.style.height = 'auto'
        if (hasText || source instanceof HTMLDetailsElement) {
            const box = source.getBoundingClientRect()
            const parentBox = source.parentElement?.getBoundingClientRect()
            // A class-sized card also needs its shown width after Arca removes the class.
            clone.style.width = source.style.width || (parentBox && box.width > 0 && box.width < parentBox.width - 2 ? computed.width : 'auto')
            clone.style.minWidth = '0'
            clone.style.minHeight = '0'
            clone.style.maxHeight = 'none'
            clone.style.wordBreak = 'normal'
            clone.style.overflowWrap = 'break-word'
        }
        if (fixedHeight) clone.style.minHeight = fixedHeight
    }
    if (computed.display === 'flex' || computed.display === 'inline-flex') {
        // An authored no-wrap row changed shape when the clipboard forced wrapping.
        clone.style.flexWrap = source.style.flexWrap === 'nowrap' ? 'nowrap' : 'wrap'
    }
    // The article clips fixed boxes at its edge; preserve their size until they meet that edge.
    if (clone.style.width !== 'auto' && clone.style.width && computed.display !== 'inline') clone.style.maxWidth = '100%'
    if (source.style.width && source.style.height && source.style.height !== 'auto' && !positionedCanvas && !isMedia) {
        const box = source.getBoundingClientRect()
        if (box.width > 0 && box.height > 0) {
            // A capped width with the old fixed height stretched the copied frame.
            clone.style.aspectRatio = `${box.width} / ${box.height}`
            clone.style.height = 'auto'
            // Grows past the ratio only when its content needs it, instead of running over what follows.
            clone.style.minHeight = 'auto'
        }
    }
    // Computed auto margins are used pixels. Keep the centering rule across article widths.
    if (computed.position !== 'absolute' && computed.position !== 'fixed' && computed.display !== 'inline') {
        const left = source.style.marginLeft
        const right = source.style.marginRight
        const explicitAuto = left === 'auto' && right === 'auto' || authoredAutoMargins(source)
        const sourceBox = source.getBoundingClientRect()
        const parentBox = source.parentElement?.getBoundingClientRect()
        const parentStyle = source.parentElement ? getComputedStyle(source.parentElement) : null
        const parentContentWidth = parentBox && parentStyle ? parentBox.width
            - parseFloat(parentStyle.borderLeftWidth || '0') - parseFloat(parentStyle.borderRightWidth || '0')
            - parseFloat(parentStyle.paddingLeft || '0') - parseFloat(parentStyle.paddingRight || '0') : 0
        const usedLeft = parseFloat(computed.marginLeft)
        const usedRight = parseFloat(computed.marginRight)
        const inferredAuto = parentContentWidth > 0 && sourceBox.width > 0 && parentContentWidth > sourceBox.width + 2
            && usedLeft > 0 && Math.abs(usedLeft - usedRight) < 1
            && Math.abs(parentContentWidth - sourceBox.width - usedLeft - usedRight) < 3
        if (explicitAuto || inferredAuto) {
            clone.style.marginLeft = 'auto'
            clone.style.marginRight = 'auto'
        }
    }
    if (computed.display === 'grid') {
        // Resolved pixel tracks describe the old chat width, not the narrower
        // article width. Preserve their proportions without freezing pixels.
        const tracks = computed.gridTemplateColumns.trim().split(/\s+/)
        if (tracks.length > 1 && tracks.every(track => /^\d+(?:\.\d+)?px$/.test(track))) {
            clone.style.gridTemplateColumns = tracks.map(track => `minmax(0, ${parseFloat(track)}fr)`).join(' ')
        }
        clone.style.gridTemplateRows = 'auto'
    }
    if (source instanceof HTMLDetailsElement || !positionedCanvas && source.querySelector('details')) {
        clone.style.height = 'auto'
        clone.style.maxHeight = 'none'
        clone.style.overflow = 'visible'
    }
    if (isMedia || mediaFrame) {
        clone.style.maxWidth = '100%'
    }
    // Inline dimensions and aspect-ratio retain the collapsed image even if a
    // paste target overrides a plain height declaration with its own img rule.
    if (source instanceof HTMLImageElement && computed.aspectRatio && computed.aspectRatio !== 'auto') {
        clone.style.setProperty('aspect-ratio', computed.aspectRatio, 'important')
        clone.style.setProperty('height', 'auto', 'important')
        clone.style.setProperty('object-fit', computed.objectFit, 'important')
        clone.style.setProperty('object-position', computed.objectPosition, 'important')
    }
}

function preservePositionedChild(source: HTMLElement, clone: HTMLElement, computed: CSSStyleDeclaration): void {
    if (computed.position !== 'absolute' || !source.parentElement || !clone.parentElement) return
    const parent = source.parentElement
    if (Array.from(parent.childNodes).some(node => node.nodeType === Node.TEXT_NODE && !!node.textContent?.trim())) return
    const siblings = Array.from(parent.children).filter(child => getComputedStyle(child).display !== 'none')
    // A badge over an image needs a paint layer: Arca positions images above ordinary text.
    if (siblings.some(child => child !== source && child.tagName === 'IMG')) return
    if (siblings.indexOf(source) !== 0) return
    const box = source.getBoundingClientRect()
    const frame = parent.getBoundingClientRect()
    if (!box.width || !frame.width) return
    const parentStyle = getComputedStyle(parent)
    const insetLeft = parseFloat(parentStyle.borderLeftWidth || '0') + parseFloat(parentStyle.paddingLeft || '0')
    const insetTop = parseFloat(parentStyle.borderTopWidth || '0') + parseFloat(parentStyle.paddingTop || '0')
    const innerWidth = frame.width - insetLeft - parseFloat(parentStyle.borderRightWidth || '0') - parseFloat(parentStyle.paddingRight || '0')
    const innerHeight = frame.height - insetTop - parseFloat(parentStyle.borderBottomWidth || '0') - parseFloat(parentStyle.paddingBottom || '0')
    const x = box.left - frame.left - insetLeft
    const y = box.top - frame.top - insetTop
    const centeredX = Math.abs(x - (innerWidth - box.width) / 2) < 2
    const centeredY = Math.abs(y - (innerHeight - box.height) / 2) < 2
    if (centeredX && centeredY && siblings.length === 1) {
        // Inset-zero/auto-margin centering survives as a flex box with one child.
        (clone.parentElement as HTMLElement).style.display = 'flex'
        clone.style.margin = 'auto'
    } else {
        // Arca drops offsets and transforms; margins carry a first child's shown placement.
        clone.style.marginLeft = centeredX ? 'auto' : `${Math.round(x)}px`
        clone.style.marginRight = centeredX ? 'auto' : '0px'
        clone.style.marginTop = `${Math.round(y)}px`
    }
    // The margins now place it; a board that keeps position would otherwise move it twice.
    for (const property of ['position', 'top', 'right', 'bottom', 'left', 'inset', 'transform', 'z-index']) clone.style.removeProperty(property)
    clone.style.maxWidth = '100%'
}

function objectPositionFraction(token: string, axis: 'x' | 'y'): number {
    if (token === 'center') return 0.5
    if (token === 'left' || token === 'top') return 0
    if (token === 'right' || token === 'bottom') return 1
    if (token.endsWith('%')) {
        const value = Number.parseFloat(token)
        if (Number.isFinite(value)) return value / 100
    }
    return axis === 'x' ? 0.5 : 0.5
}

export function coverImagePlacement(sourceWidth: number, sourceHeight: number, boxWidth: number, boxHeight: number, objectPosition: string, fit: 'cover' | 'contain' = 'cover'): { x: number; y: number; width: number; height: number } {
    const scale = (fit === 'cover' ? Math.max : Math.min)(boxWidth / sourceWidth, boxHeight / sourceHeight)
    const width = sourceWidth * scale
    const height = sourceHeight * scale
    const tokens = objectPosition.trim().toLowerCase().split(/\s+/)
    const verticalFirst = tokens[0] === 'top' || tokens[0] === 'bottom'
    const horizontal = verticalFirst ? tokens[1] || 'center' : tokens[0] || 'center'
    const vertical = verticalFirst ? tokens[0] : tokens[1] || (horizontal === 'top' || horizontal === 'bottom' ? horizontal : 'center')
    return {
        x: (boxWidth - width) * objectPositionFraction(horizontal, 'x') || 0,
        y: (boxHeight - height) * objectPositionFraction(vertical, 'y') || 0,
        width,
        height,
    }
}

type ImageRectangle = { x: number; y: number; width: number; height: number }
type ImageClip = { rect: ImageRectangle; x: boolean; y: boolean; radius?: number; contentX?: number; contentY?: number }
export type VisibleImageInput = {
    imageBox: ImageRectangle
    insets: { left: number; right: number; top: number; bottom: number }
    naturalWidth: number
    naturalHeight: number
    objectFit: string
    objectPosition: string
    clips: ImageClip[] // nearest ancestor first
}
export type VisibleImagePlan = { visible: ImageRectangle | null; target: ImageRectangle; content: ImageRectangle; clipRadius: number; clipped: boolean; clipOrigin?: { x: number; y: number }; shape?: ImageRectangle & { radius: number } }

/** CLIPBOARD-FRAME-CROP (2026-11-25): decide what pixels survive ancestor clipping before any asset awaits. */
export function visibleImagePlan(input: VisibleImageInput): VisibleImagePlan {
    const box = input.imageBox
    let left = box.x, top = box.y, right = box.x + box.width, bottom = box.y + box.height
    let nearest: ImageClip | undefined
    for (const clip of input.clips) {
        if (!nearest) nearest = clip
        if (clip.x) { left = Math.max(left, clip.rect.x); right = Math.min(right, clip.rect.x + clip.rect.width) }
        if (clip.y) { top = Math.max(top, clip.rect.y); bottom = Math.min(bottom, clip.rect.y + clip.rect.height) }
    }
    const visible = right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null
    const clipped = !!visible && (Math.abs(left - box.x) > 1 || Math.abs(top - box.y) > 1 || Math.abs(right - box.x - box.width) > 1 || Math.abs(bottom - box.y - box.height) > 1)
    const contentWidth = Math.max(0, box.width - input.insets.left - input.insets.right)
    const contentHeight = Math.max(0, box.height - input.insets.top - input.insets.bottom)
    const fit = input.objectFit || 'fill'
    let placement: ImageRectangle
    if (fit === 'fill' || !input.naturalWidth || !input.naturalHeight) placement = { x: 0, y: 0, width: contentWidth, height: contentHeight }
    else if (fit === 'none') {
        const tokens = input.objectPosition.trim().toLowerCase().split(/\s+/)
        const horizontal = tokens[0] === 'top' || tokens[0] === 'bottom' ? tokens[1] || 'center' : tokens[0] || 'center'
        const vertical = tokens[0] === 'top' || tokens[0] === 'bottom' ? tokens[0] : tokens[1] || 'center'
        placement = { x: (contentWidth - input.naturalWidth) * objectPositionFraction(horizontal, 'x'), y: (contentHeight - input.naturalHeight) * objectPositionFraction(vertical, 'y'), width: input.naturalWidth, height: input.naturalHeight }
    } else {
        const resolved = fit === 'scale-down' ? (input.naturalWidth <= contentWidth && input.naturalHeight <= contentHeight ? 'none' : 'contain') : fit
        if (resolved === 'none') return visibleImagePlan({ ...input, objectFit: 'none' })
        placement = coverImagePlacement(input.naturalWidth, input.naturalHeight, contentWidth, contentHeight, input.objectPosition, resolved === 'cover' ? 'cover' : 'contain')
    }
    const target = { x: box.x + input.insets.left + placement.x - (visible?.x ?? box.x), y: box.y + input.insets.top + placement.y - (visible?.y ?? box.y), width: placement.width, height: placement.height }
    const content = { x: box.x + input.insets.left - (visible?.x ?? box.x), y: box.y + input.insets.top - (visible?.y ?? box.y), width: contentWidth, height: contentHeight }
    const clipRadius = visible && nearest && Math.abs(visible.x - nearest.rect.x) <= 1 && Math.abs(visible.y - nearest.rect.y) <= 1 && Math.abs(visible.width - nearest.rect.width) <= 1 && Math.abs(visible.height - nearest.rect.height) <= 1 ? nearest.radius ?? 0 : 0
    // A rounded frame (a round avatar) is cut into the picture itself: Arca keeps no overflow to round it.
    const shape = visible && nearest && (nearest.radius ?? 0) > 0
        ? { x: nearest.rect.x - visible.x, y: nearest.rect.y - visible.y, width: nearest.rect.width, height: nearest.rect.height, radius: Math.min(nearest.radius!, nearest.rect.width / 2, nearest.rect.height / 2) }
        : undefined
    return { visible, target, content, clipRadius, clipped, clipOrigin: nearest ? { x: nearest.contentX ?? nearest.rect.x, y: nearest.contentY ?? nearest.rect.y } : undefined, shape }
}

function loadClipboardImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error('Clipboard image could not be decoded'))
        image.src = url
    })
}

function clipboardCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const canvas = document.createElement('canvas')
    const scale = Math.min(2, 2048 / Math.max(width, height))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Clipboard canvas is unavailable')
    context.scale(canvas.width / width, canvas.height / height)
    return [canvas, context]
}

export async function rasterizeCoverImage(url: string, width: number, height: number, position: string): Promise<string> {
    const image = await loadClipboardImage(url)
    const [canvas, context] = clipboardCanvas(width, height)
    const placement = coverImagePlacement(image.naturalWidth, image.naturalHeight, width, height, position)
    context.drawImage(image, placement.x, placement.y, placement.width, placement.height)
    return encodeClipboardCanvas(canvas)
}

export async function rasterizeVisiblePart(url: string, plan: VisibleImagePlan): Promise<string> {
    if (!plan.visible) throw new Error('Image has no visible area')
    const image = await loadClipboardImage(url)
    // Twice the shown size, like the cover crop (clipboardCanvas).
    const [canvas, context] = clipboardCanvas(plan.visible.width, plan.visible.height)
    if (plan.shape && typeof context.roundRect === 'function') {
        context.beginPath()
        context.roundRect(plan.shape.x, plan.shape.y, plan.shape.width, plan.shape.height, plan.shape.radius)
        context.clip()
    }
    context.beginPath()
    context.rect(plan.content.x, plan.content.y, plan.content.width, plan.content.height)
    context.clip()
    context.drawImage(image, plan.target.x, plan.target.y, plan.target.width, plan.target.height)
    return encodeClipboardCanvas(canvas)
}

async function rasterizeBackgroundPicture(url: string, width: number, height: number, fit: 'cover' | 'contain', position: string): Promise<string> {
    const image = await loadClipboardImage(url)
    const [canvas, context] = clipboardCanvas(width, height)
    const placement = coverImagePlacement(image.naturalWidth, image.naturalHeight, width, height, position, fit)
    context.drawImage(image, placement.x, placement.y, placement.width, placement.height)
    return encodeClipboardCanvas(canvas)
}

// A board like Arca drops CSS background images when a post is saved, while
// it keeps an <img> and uploads it on paste. A reply's scene pictures drawn
// as the cover background of an empty box were gone from the post, the
// portrait (an <img>) was not (the user's Arca test, 2026-10-24). Such a box
// goes out as an <img> of the picture as it is shown: one url() layer, sized
// cover (or contain without repeat), on a box with no text or children.
const BACKGROUND_STYLE_PROPERTIES = [
    'background-image', 'background-size', 'background-position', 'background-repeat', 'background-clip',
] as const

export function backgroundPictureOf(source: Element, computed: CSSStyleDeclaration, hasText: boolean, hasPseudo: boolean): { url: string; fit: 'cover' | 'contain'; position: string } | null {
    if (hasText || hasPseudo || Array.from(source.children).some(child => child.tagName !== 'BR')) return null
    const urls = extractCssUrls(computed.backgroundImage)
    if (urls.length !== 1 || !/^\s*url\([^)]*\)\s*$/i.test(computed.backgroundImage)) return null
    const size = computed.backgroundSize.trim()
    if (size !== 'cover' && !(size === 'contain' && computed.backgroundRepeat.trim() === 'no-repeat')) return null
    return { url: urls[0], fit: size, position: computed.backgroundPosition || 'center' }
}

function cssLayers(value: string): string[] {
    const layers: string[] = []
    let depth = 0, quote = '', start = 0
    for (let index = 0; index < value.length; index++) {
        const char = value[index]
        if (quote) { if (char === quote && value[index - 1] !== '\\') quote = '' }
        else if (char === '"' || char === "'") quote = char
        else if (char === '(') depth++
        else if (char === ')') depth = Math.max(0, depth - 1)
        else if (char === ',' && depth === 0) { layers.push(value.slice(start, index).trim()); start = index + 1 }
    }
    layers.push(value.slice(start).trim())
    return layers
}

function hasPaintedColor(value: string): boolean {
    return !!value && value !== 'transparent' && !/rgba?\([^)]*,\s*0(?:\.0+)?\s*\)/i.test(value)
}

async function averagePictureColor(url: string): Promise<string> {
    const image = await loadClipboardImage(url)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Clipboard canvas is unavailable')
    context.drawImage(image, 0, 0, 1, 1)
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
    return `rgba(${r}, ${g}, ${b}, ${a / 255})`
}

async function rasterizeSvg(svg: SVGSVGElement, width: number, height: number): Promise<string> {
    const snapshot = svg.cloneNode(true) as SVGSVGElement
    snapshot.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    snapshot.setAttribute('width', String(width))
    snapshot.setAttribute('height', String(height))
    const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(snapshot))}`
    const image = await loadClipboardImage(source)
    const [canvas, context] = clipboardCanvas(width, height)
    context.drawImage(image, 0, 0, width, height)
    return encodeClipboardCanvas(canvas)
}

/** Decode resolved quoted CSS content only; never interpret it as HTML. */
export function decodeClipboardCssContent(content: string): string | null {
    const tokens = content.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)
    if (!tokens?.length) return null
    // Counters, attr(), URLs and alternative text need their own semantics.
    // Do not accidentally copy their arguments as visible strings.
    if (content.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '').trim()) return null
    return tokens.map(token => token.slice(1, -1).replace(/\\([0-9a-f]{1,6})(?:\r\n|\s)?|\\(?:\r\n|\n|\r)|\\(.)/gi,
        (_match, hex: string | undefined, escaped: string | undefined) => {
            if (!hex) return escaped ?? ''
            const code = parseInt(hex, 16)
            return code === 0 || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff ? '\uFFFD' : String.fromCodePoint(code)
        })).join('')
}

function snapshotPseudoElement(style: CSSStyleDeclaration): HTMLElement | null {
    if (!style.content || style.content === 'none' || style.content === 'normal' || style.display === 'none') return null
    const text = decodeClipboardCssContent(style.content)
    const contentUrls = extractCssUrls(style.content)
    if (text === null && contentUrls.length !== 1) return null
    const element = document.createElement(contentUrls.length ? 'img' : 'span')
    element.setAttribute('style', portableStyle(style))
    if (element instanceof HTMLImageElement) {
        element.src = contentUrls[0]
        element.alt = ''
    } else {
        element.textContent = text
    }
    return element
}

async function embedElementAssets(
    source: Element,
    clone: Element,
    toDataUrl: (url: string) => Promise<string>,
): Promise<void> {
    if (source instanceof HTMLImageElement && clone instanceof HTMLImageElement) {
        const sourceUrl = source.currentSrc || source.getAttribute('src') || ''
        if (sourceUrl) {
            try {
                clone.src = await toDataUrl(sourceUrl)
                clone.removeAttribute('srcset')
                clone.removeAttribute('loading')
            } catch {
                clone.src = sourceUrl
            }
        }
    }

    if (source instanceof HTMLVideoElement && clone instanceof HTMLVideoElement && source.poster) {
        try { clone.poster = await toDataUrl(source.poster) } catch { clone.poster = source.poster }
    }

    if (source instanceof HTMLCanvasElement && clone instanceof HTMLCanvasElement) {
        try {
            const image = document.createElement('img')
            image.src = source.toDataURL('image/png')
            image.alt = source.getAttribute('aria-label') || 'canvas'
            image.setAttribute('style', clone.getAttribute('style') ?? '')
            clone.replaceWith(image)
        } catch { /* a tainted canvas remains as an empty canvas */ }
    }
}

/**
 * Post editors drop form controls on paste, so the buttons a character card
 * draws (risu-btn menus, status-window tabs) vanished from pasted logs. Each
 * becomes a span with the same snapshot style and its visible text.
 */
export function replaceFormControls(root: HTMLElement): void {
    for (const control of Array.from(root.querySelectorAll<HTMLElement>('button, input, select, textarea'))) {
        if (control instanceof HTMLInputElement && /^(hidden|checkbox|radio|file|range|color)$/i.test(control.type)) {
            if (control.type.toLowerCase() === 'hidden') control.remove()
            continue
        }
        const span = control.ownerDocument.createElement('span')
        span.setAttribute('style', control.getAttribute('style') ?? '')
        if (!span.style.display || span.style.display === 'inline') span.style.display = 'inline-block'
        if (control instanceof HTMLButtonElement) {
            while (control.firstChild) span.appendChild(control.firstChild)
        } else if (control instanceof HTMLSelectElement) {
            span.textContent = control.selectedOptions[0]?.textContent ?? ''
        } else if (control instanceof HTMLTextAreaElement) {
            span.textContent = control.value
            span.style.whiteSpace = 'pre-wrap'
        } else if (control instanceof HTMLInputElement) {
            span.textContent = control.value || control.placeholder || ''
        }
        control.replaceWith(span)
    }
}

/**
 * Flatten the currently rendered chat DOM into portable clipboard HTML.
 * Risu-only class rules and local/blob asset URLs cannot survive on another
 * origin, so computed styles and bytes are embedded while the source DOM is
 * left untouched.
 */
export async function buildPortableChatFragment(
    sourceRoot: HTMLElement,
    options: {
        fetchFn?: FetchLike
        getPseudoStyle?: (element: Element, pseudo: '::before' | '::after') => CSSStyleDeclaration
        rasterizeSvg?: (svg: SVGSVGElement, width: number, height: number) => Promise<string>
        rasterizeCover?: (url: string, width: number, height: number, position: string) => Promise<string>
        rasterizeVisible?: (url: string, plan: VisibleImagePlan) => Promise<string>
        rasterizeBackground?: (url: string, width: number, height: number, fit: 'cover' | 'contain', position: string) => Promise<string>
        shrinkImage?: (dataUrl: string, boxWidth: number, boxHeight: number) => Promise<string>
        unboardable?: CopyUnboardable
        drawUnboardable?: (block: HTMLElement, width: number, height: number) => Promise<string>
        /** Shared across the bodies of one text log. */
        drawnBlocks?: Map<string, Promise<string>>
        /** The browser's default style for an element's tag (createDefaultStyles). */
        getDefaultStyle?: (element: Element) => CSSStyleDeclaration | null
    } = {},
): Promise<string> {
    const cloneRoot = sourceRoot.cloneNode(true) as HTMLElement
    const sources = [sourceRoot, ...Array.from(sourceRoot.querySelectorAll('*'))]
    const clones = [cloneRoot, ...Array.from(cloneRoot.querySelectorAll('*'))]
    const fetchFn = options.fetchFn ?? fetch
    const cache = new Map<string, Promise<string>>()
    const toDataUrl = (url: string) => {
        let pending = cache.get(url)
        if (!pending) {
            pending = fetchClipboardDataUrl(url, fetchFn)
            cache.set(url, pending)
        }
        return pending
    }
    // One shrunk copy per image and shown size (to 8 px), shared by every
    // element that draws it at that size.
    const shrink = options.shrinkImage ?? shrinkClipboardImage
    const shrunk = new Map<string, Promise<string>>()
    const toShownDataUrl = (url: string, width: number, height: number) => {
        const key = `${url}\u0000${Math.ceil(width / 8)}x${Math.ceil(height / 8)}`
        let pending = shrunk.get(key)
        if (!pending) {
            pending = toDataUrl(url).then((embedded) => shrink(embedded, width, height))
            shrunk.set(key, pending)
        }
        return pending
    }

    const assetTasks: Array<() => Promise<void>> = []
    const readPseudo = options.getPseudoStyle ?? ((element: Element, pseudo: string) => getComputedStyle(element, pseudo))
    const textContentFlags = new Map<Node, boolean>()
    // Bottom-up flags avoid cloning/scanning every descendant subtree. Style
    // rules are not visible text and must not turn an image frame into a label.
    for (let index = sources.length - 1; index >= 0; index--) {
        const element = sources[index]
        textContentFlags.set(element, !/^(STYLE|SCRIPT)$/.test(element.tagName) && Array.from(element.childNodes).some(
            child => child.nodeType === Node.TEXT_NODE ? !!child.textContent?.trim() : !!textContentFlags.get(child),
        ))
    }
    // Snapshot all styles in one synchronous pass. Awaiting an image midway
    // used to capture different hover/layout states within the same message.
    const defaultStyles = options.getDefaultStyle ? { of: options.getDefaultStyle, dispose: () => {} } : createDefaultStyles(sourceRoot.ownerDocument)
    const computedOf = new Map<Element, CSSStyleDeclaration>()
    const styleOf = (element: Element) => {
        let style = computedOf.get(element)
        if (!style) {
            style = getComputedStyle(element)
            computedOf.set(element, style)
        }
        return style
    }
    // Only what the reply shows goes into the copy (the user's report,
    // 2026-10-28): a bot's closed button panels and its fixed 도감 popup and
    // launcher came into the log broken, since a board drops display:none and
    // position. Left out: what is not displayed or not visible, the body of a
    // content-visibility: hidden box, and anything fixed to the screen
    // (floating launchers and overlays, open or not, are not part of the reply).
    // A closed <details> keeps its body: a board keeps the fold and drops only
    // `open`, so it opens there as in the app (FOLD-COPY-BODY, 2026-12-03).
    const hidden = new Set<Element>()
    const hiddenClones: Element[] = []
    const visible = new Set<Element>()
    const pseudoContent = new Set<Element>()
    const replacements = new Map<Element, HTMLElement>()
    const rectOf = (box: DOMRect): ImageRectangle => ({ x: box.left ?? box.x ?? 0, y: box.top ?? box.y ?? 0, width: box.width, height: box.height })
    const pixel = (value: string) => Number.parseFloat(value) || 0
    const imagePlan = (source: HTMLElement, computed: CSSStyleDeclaration, box: DOMRect, naturalWidth: number, naturalHeight: number): VisibleImagePlan => {
        const clips: ImageClip[] = []
        for (let ancestor = source.parentElement; ancestor; ancestor = ancestor.parentElement) {
            const style = styleOf(ancestor)
            const overflowX = style.overflowX || style.overflow
            const overflowY = style.overflowY || style.overflow
            const x = !!overflowX && overflowX !== 'visible'
            const y = !!overflowY && overflowY !== 'visible'
            if (x || y) {
                const frame = rectOf(ancestor.getBoundingClientRect())
                const left = pixel(style.borderLeftWidth), right = pixel(style.borderRightWidth)
                const top = pixel(style.borderTopWidth), bottom = pixel(style.borderBottomWidth)
                const rect = { x: frame.x + left, y: frame.y + top, width: Math.max(0, frame.width - left - right), height: Math.max(0, frame.height - top - bottom) }
                const rawRadius = style.borderTopLeftRadius || style.borderRadius
                const radius = rawRadius?.includes('%') ? Math.min(rect.width, rect.height) * pixel(rawRadius) / 100 : pixel(rawRadius)
                clips.push({ rect, x, y, radius: Math.max(0, radius - Math.max(left, top)), contentX: rect.x + pixel(style.paddingLeft), contentY: rect.y + pixel(style.paddingTop) })
            }
            if (ancestor === sourceRoot) break
        }
        return visibleImagePlan({ imageBox: rectOf(box), insets: {
            left: pixel(computed.borderLeftWidth) + pixel(computed.paddingLeft), right: pixel(computed.borderRightWidth) + pixel(computed.paddingRight),
            top: pixel(computed.borderTopWidth) + pixel(computed.paddingTop), bottom: pixel(computed.borderBottomWidth) + pixel(computed.paddingBottom),
        }, naturalWidth, naturalHeight, objectFit: computed.objectFit, objectPosition: computed.objectPosition, clips })
    }
    for (let index = 0; index < Math.min(sources.length, clones.length); index++) {
        const source = sources[index]
        const clone = clones[index]
        if (!(source instanceof HTMLElement || source instanceof SVGElement) || !(clone instanceof HTMLElement || clone instanceof SVGElement)) continue

        if (index > 0 && (hidden.has(source) || (!!source.parentElement && hidden.has(source.parentElement)))) {
            hidden.add(source)
            hiddenClones.push(clone)
            continue
        }
        const computed = styleOf(source)
        if (index > 0 && !shownInCopy(source, computed)) {
            hidden.add(source)
            hiddenClones.push(clone)
            continue
        }
        visible.add(source)
        if (options.unboardable !== 'image' && source instanceof HTMLElement && source !== sourceRoot && source.parentElement && source.parentElement.firstElementChild === source
            && computed.position === 'absolute' && !textContentFlags.get(source) && source.parentElement.children.length > 1
            // A picture backdrop (<img>, video, canvas, svg) stays a picture: folding it into a colour would lose it.
            && !/^(IMG|VIDEO|CANVAS|SVG)$/i.test(source.tagName) && !source.querySelector('img,video,canvas,svg')) {
            const parent = source.parentElement
            const frame = parent.getBoundingClientRect(), layer = source.getBoundingClientRect()
            const parentStyle = styleOf(parent)
            const innerWidth = frame.width - pixel(parentStyle.borderLeftWidth) - pixel(parentStyle.borderRightWidth)
            const innerHeight = frame.height - pixel(parentStyle.borderTopWidth) - pixel(parentStyle.borderBottomWidth)
            if (innerWidth > 0 && innerHeight > 0 && layer.width >= innerWidth * .9 && layer.height >= innerHeight * .9
                && (!computed.zIndex || computed.zIndex === 'auto' || (Number(computed.zIndex) || 0) <= (Number(styleOf(parent.lastElementChild!).zIndex) || 0))) {
                const parentClone = clones[sources.indexOf(parent)] as HTMLElement
                if (!hasPaintedColor(parentStyle.backgroundColor) && (!parentStyle.backgroundImage || parentStyle.backgroundImage === 'none')) {
                    if (hasPaintedColor(computed.backgroundColor)) parentClone.style.backgroundColor = computed.backgroundColor
                    const gradients = cssLayers(computed.backgroundImage || '').filter(layer => /^(?:repeating-)?(?:linear|radial)-gradient\(/i.test(layer))
                    if (gradients.length) parentClone.style.backgroundImage = gradients.join(', ')
                    else if (!hasPaintedColor(computed.backgroundColor)) {
                        const url = extractCssUrls(computed.backgroundImage || '')[0]
                        if (url) assetTasks.push(async () => { try { parentClone.style.backgroundColor = await averagePictureColor(await toDataUrl(url)) } catch { /* no fallback color */ } })
                    }
                }
                if (!pixel(parentStyle.borderTopLeftRadius || parentStyle.borderRadius)) parentClone.style.borderRadius = computed.borderRadius
                if (!parentStyle.boxShadow || parentStyle.boxShadow === 'none') parentClone.style.boxShadow = computed.boxShadow
                hidden.add(source); hiddenClones.push(clone)
                continue
            }
        }
        // FOLD-COPY-BODY (2026-12-03): a closed <details> is no longer emptied to its
        // summary. Arca's fold then opened on nothing (the user's report: "아카의
        // 접기기능 눌러도 아래 ... 내용물이 없더라").
        if (computed.getPropertyValue('content-visibility') === 'hidden') {
            for (const child of Array.from(source.children)) hidden.add(child)
            for (const node of Array.from(clone.childNodes)) if (node.nodeType === Node.TEXT_NODE) node.remove()
        }
        const parent = index > 0 && source.parentElement ? styleOf(source.parentElement) : null
        const flattened = portableStyle(computed, parent, defaultStyles.of(source))
        if (flattened) clone.setAttribute('style', flattened)

        let hasPseudo = false
        if (source instanceof HTMLElement && !/^(IMG|INPUT|BR|HR|META|LINK|SCRIPT|STYLE|VIDEO|CANVAS)$/.test(source.tagName)) {
            for (const pseudo of ['::before', '::after'] as const) {
                try {
                    const style = readPseudo(source, pseudo)
                    const decoration = snapshotPseudoElement(style)
                    if (!decoration) continue
                    hasPseudo = true
                    pseudoContent.add(source)
                    if (pseudo === '::before') clone.prepend(decoration)
                    else clone.append(decoration)
                    const pseudoBackground = style.backgroundImage
                    const pseudoSource = decoration.getAttribute('src')
                    assetTasks.push(async () => {
                        if (pseudoBackground && pseudoBackground !== 'none') decoration.style.backgroundImage = await inlineCssUrls(pseudoBackground, (url) => toShownDataUrl(url, 0, 0))
                        if (pseudoSource && decoration instanceof HTMLImageElement) {
                            try { decoration.src = await toShownDataUrl(pseudoSource, 0, 0) } catch { /* keep link */ }
                        }
                    })
                } catch { /* DOM adapters or older engines may not expose pseudo styles. */ }
            }
        }
        if (source instanceof HTMLElement && clone instanceof HTMLElement) {
            preservePortableLayout(source, clone, computed, !!textContentFlags.get(source), hasPseudo)
            preservePositionedChild(source, clone, computed)
        }

        const background = computed.backgroundImage
        if (background && background !== 'none') {
            const box = source.getBoundingClientRect()
            const picture = clone !== cloneRoot && clone instanceof HTMLElement && box.width > 0 && box.height > 0
                ? backgroundPictureOf(source, computed, !!textContentFlags.get(source), hasPseudo)
                : null
            assetTasks.push(async () => {
                if (picture) {
                    try {
                        const embedded = await toDataUrl(picture.url)
                        if (!/^data:image\/(?:gif|svg\+xml)/i.test(embedded) && !isAnimatedImageDataUrl(embedded)) {
                            const image = clone.ownerDocument.createElement('img')
                            image.src = await (options.rasterizeBackground ?? rasterizeBackgroundPicture)(embedded, box.width, box.height, picture.fit, picture.position)
                            image.setAttribute('style', clone.getAttribute('style') ?? '')
                            for (const property of BACKGROUND_STYLE_PROPERTIES) image.style.removeProperty(property)
                            image.style.width = `${box.width}px`
                            image.style.maxWidth = boardMaxWidth(box.width)
                            image.style.setProperty('height', 'auto', 'important')
                            image.style.setProperty('aspect-ratio', `${box.width} / ${box.height}`, 'important')
                            // The box's overflow: visible would let the picture spill past its rounded corners.
                            image.style.overflow = 'hidden'
                            // A centered box's auto margins resolve to the old chat width's pixels.
                            if (computed.marginLeft === computed.marginRight && parseFloat(computed.marginLeft) > 0) {
                                image.style.marginLeft = 'auto'
                                image.style.marginRight = 'auto'
                            }
                            clone.replaceWith(image)
                            replacements.set(clone, image)
                            return
                        }
                    } catch { /* falls back to the background below */ }
                }
                clone.style.backgroundImage = await inlineCssUrls(background, (url) => toShownDataUrl(url, box.width, box.height))
            })
        }

        if (source instanceof HTMLDetailsElement && clone instanceof HTMLDetailsElement) {
            clone.open = source.open
        }

        // Capture the URL before a concurrent viewport update can release it.
        const imageUrl = source instanceof HTMLImageElement ? source.currentSrc || source.getAttribute('src') : null
        const imageBox = source instanceof HTMLImageElement ? source.getBoundingClientRect() : null
        const plan = source instanceof HTMLImageElement && imageBox && imageBox.width > 0 && imageBox.height > 0
            ? imagePlan(source, computed, imageBox, source.naturalWidth, source.naturalHeight) : null
        // An asset name no module has (an empty src) or a picture that failed
        // to load: nothing in the chat, and on a board a broken link back to
        // this app.
        const brokenImage = source instanceof HTMLImageElement && source.complete && source.naturalWidth === 0 && source.naturalHeight === 0
            && !/\.svg(?:[?#]|$)|^data:image\/svg/i.test(imageUrl ?? '')
        assetTasks.push(async () => {
            if (brokenImage) {
                clone.remove()
                return
            }
            if (plan && !plan.visible) { clone.remove(); return }
            if (imageUrl && clone instanceof HTMLImageElement) {
                let usedVisible = false
                try {
                    const embedded = await toDataUrl(imageUrl)
                    clone.src = embedded
                    const redrawable = !/^data:image\/(?:gif|svg\+xml)/i.test(embedded) && !isAnimatedImageDataUrl(embedded)
                    if (plan?.visible && redrawable && !nonTranslationTransform(computed.transform) && (plan.clipped || !!plan.shape || !/^(?:fill|cover)$/i.test(computed.objectFit || 'fill'))) {
                        try {
                            clone.src = await (options.rasterizeVisible ?? rasterizeVisiblePart)(embedded, plan)
                            usedVisible = true
                            const { visible } = plan
                            clone.style.width = `${visible.width}px`
                            clone.style.maxWidth = boardMaxWidth(visible.width)
                            clone.style.setProperty('height', 'auto', 'important')
                            clone.style.setProperty('aspect-ratio', `${visible.width} / ${visible.height}`, 'important')
                            if (!pixel(computed.borderTopLeftRadius || computed.borderRadius) && plan.clipRadius) clone.style.borderRadius = `${plan.clipRadius}px`
                            for (const property of ['object-fit', 'object-position', 'position', 'top', 'right', 'bottom', 'left', 'inset', 'transform', 'z-index']) clone.style.removeProperty(property)
                            if (plan.clipOrigin && (/^(absolute|fixed)$/.test(computed.position) || pixel(computed.marginLeft) < 0 || pixel(computed.marginTop) < 0 || /translate/i.test(computed.transform))) {
                                clone.style.marginLeft = `${visible.x - plan.clipOrigin.x}px`
                                clone.style.marginTop = `${visible.y - plan.clipOrigin.y}px`
                                clone.style.marginRight = '0px'; clone.style.marginBottom = '0px'
                            }
                        } catch { clone.src = await toShownDataUrl(imageUrl, imageBox?.width ?? 0, imageBox?.height ?? 0) }
                    } else if (computed.objectFit === 'cover' && imageBox && imageBox.width > 0 && imageBox.height > 0 && redrawable) {
                        try {
                            clone.src = await (options.rasterizeCover ?? rasterizeCoverImage)(embedded, imageBox.width, imageBox.height, computed.objectPosition)
                            clone.style.setProperty('aspect-ratio', 'auto', 'important')
                            clone.style.setProperty('height', 'auto', 'important')
                            clone.style.setProperty('width', '100%', 'important')
                            clone.style.setProperty('object-fit', 'fill', 'important')
                        } catch { clone.src = await toShownDataUrl(imageUrl, imageBox.width, imageBox.height) }
                    } else {
                        clone.src = await toShownDataUrl(imageUrl, imageBox?.width ?? 0, imageBox?.height ?? 0)
                    }
                } catch { clone.src = imageUrl }
                if (imageBox && imageBox.width > 0 && !usedVisible) clone.style.maxWidth = boardMaxWidth(imageBox.width)
                clone.removeAttribute('srcset')
                clone.removeAttribute('loading')
            } else {
                await embedElementAssets(source, clone, toDataUrl)
            }
        })
    }
    // Every style is read; the default probes are no longer needed.
    defaultStyles.dispose()
    for (const clone of hiddenClones) clone.remove()

    const selectedBlocks: Array<{ source: HTMLElement, clone: HTMLElement, width: number, height: number }> = []
    if (options.unboardable === 'image') {
        const overlays = overlayBlocks(sourceRoot, visible, styleOf)
        const candidates = new Set<HTMLElement>()
        for (const source of sources) {
            if (source === sourceRoot || !(source instanceof HTMLElement) || !visible.has(source)) continue
            const computed = styleOf(source)
            const box = source.getBoundingClientRect()
            const pictureOnly = !!computed.backgroundImage && computed.backgroundImage !== 'none'
                && !!backgroundPictureOf(source, computed, !!textContentFlags.get(source), pseudoContent.has(source))
            const hasContent = /^(IMG|VIDEO|CANVAS|SVG)$/.test(source.tagName) || !!textContentFlags.get(source) || !!source.children.length || pseudoContent.has(source)
                || !!computed.backgroundColor && computed.backgroundColor !== 'transparent' && !/rgba?\([^)]*,\s*0\)/.test(computed.backgroundColor)
            if (shouldRasterizeBoardBlock({
                width: box.width, height: box.height, hasVisibleContent: hasContent,
                overlappingAbsolute: overlays.has(source),
                backgroundImage: computed.backgroundImage, pictureOnlyBackground: pictureOnly,
                opacity: computed.opacity, filter: computed.filter,
                backdropFilter: computed.getPropertyValue('backdrop-filter'),
                mixBlendMode: computed.mixBlendMode, clipPath: computed.clipPath,
                maskImage: computed.getPropertyValue('mask-image'), writingMode: computed.writingMode,
                transform: computed.transform, overflowX: computed.overflowX,
                scrollWidth: source.scrollWidth, clientWidth: source.clientWidth,
            })) candidates.add(source)
        }
        for (let index = 1; index < sources.length; index++) {
            const source = sources[index]
            const clone = clones[index]
            if (!(source instanceof HTMLElement) || !(clone instanceof HTMLElement) || !candidates.has(source)) continue
            let parent = source.parentElement
            while (parent && parent !== sourceRoot && !candidates.has(parent)) parent = parent.parentElement
            if (parent && candidates.has(parent)) continue
            const box = source.getBoundingClientRect()
            selectedBlocks.push({ source, clone, width: box.width, height: box.height })
        }
    }

    for (const task of assetTasks) await task()
    // Rich status widgets often draw their icons as inline SVG. Third-party
    // editors sanitize SVG markup, so paste a bitmap of each visible icon.
    for (let index = 0; index < sources.length; index++) {
        const source = sources[index]
        const clone = clones[index]
        if (!(source instanceof SVGSVGElement) || !(clone instanceof SVGSVGElement) || !cloneRoot.contains(clone)) continue
        const box = source.getBoundingClientRect()
        if (box.width <= 0 || box.height <= 0) continue
        try {
            const url = await (options.rasterizeSvg ?? rasterizeSvg)(clone, box.width, box.height)
            const image = document.createElement('img')
            image.src = url
            image.alt = source.getAttribute('aria-label') || ''
            image.style.cssText = clone.getAttribute('style') ?? ''
            image.style.width = `${box.width}px`
            image.style.height = `${box.height}px`
            image.style.maxWidth = boardMaxWidth(box.width)
            clone.replaceWith(image)
        } catch { /* preserve SVG markup if the browser cannot rasterize it */ }
    }
    // 2026-11-14: draw only effects a stored Arca post cannot express. A failed
    // draw leaves the ordinary portable subtree in place, including its text.
    const drawnBlocks = options.drawnBlocks ?? new Map<string, Promise<string>>()
    for (const { source, clone, width, height } of selectedBlocks) {
        const target = replacements.get(clone) ?? clone
        if (!cloneRoot.contains(target)) continue
        const key = `${source.outerHTML}\u0000${width}x${height}`
        let pending = drawnBlocks.get(key)
        if (!pending) {
            pending = (options.drawUnboardable ?? drawClipboardBlock)(source, width, height)
            drawnBlocks.set(key, pending)
        }
        try {
            const dataUrl = await pending
            if (!/^data:image\/(?:webp|png);base64,/i.test(dataUrl)) throw new Error('Clipboard block image was empty')
            const image = target.ownerDocument.createElement('img')
            image.src = dataUrl
            image.alt = (source.innerText || source.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 300)
            const style = styleOf(source)
            image.style.display = style.display.startsWith('inline') ? style.display : 'block'
            for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
                image.style[`margin${side}`] = target.style[`margin${side}`] || style[`margin${side}`]
            }
            image.style.width = `${width}px`
            image.style.maxWidth = boardMaxWidth(width)
            image.style.height = 'auto'
            image.style.borderRadius = style.borderRadius
            target.replaceWith(image)
        } catch { /* keep the unfolded block */ }
    }
    cloneRoot.querySelectorAll('script, style, link, [data-risu-copy-ignore]').forEach((node) => node.remove())
    replaceFormControls(cloneRoot)
    for (const element of [cloneRoot, ...cloneRoot.querySelectorAll('*')]) {
        // Retained class rules on the destination must not re-enable hover or
        // override the snapshot. The portable copy needs no executable hooks.
        element.removeAttribute('class')
        // SVG clip-path/use references may depend on IDs inside the fragment.
        if (!(element instanceof SVGElement)) element.removeAttribute('id')
        for (const attr of Array.from(element.attributes)) {
            if (/^on/i.test(attr.name)) element.removeAttribute(attr.name)
        }
    }
    // Keep the chat body's own box as well. Many character cards attach the
    // visible frame/background to this top-level element rather than one of
    // its children, so returning only innerHTML silently dropped the frame.
    const holder = cloneRoot.ownerDocument.createElement('div')
    holder.append(cloneRoot)
    boardSafeTags(holder)
    boardSafeStyles(holder)
    boardDroppedStyles(holder)
    return holder.innerHTML
}

// Tags a board like Arca keeps: every tag found in 45 of its stored chat-log
// posts (2026-10-10). Any other tag is unwrapped there and its style goes
// with it: a dialogue quote (<mark risu-mark="quote2">) lost its color and
// showed in the paragraph's white. Such an element goes out as a span or a
// div carrying the same inline style.
const BOARD_SAFE_TAGS = new Set([
    'A', 'B', 'BR', 'DETAILS', 'DIV', 'EM', 'I', 'U', 'S', 'STRIKE', 'DEL', 'INS', 'SUB', 'SUP', 'TIME', 'FIGCAPTION', 'FIGURE',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'IFRAME', 'IMG', 'LI', 'OL', 'P', 'PRE',
    'SPAN', 'STRONG', 'SUMMARY', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TD', 'TH', 'TR', 'UL',
    'VIDEO', 'SOURCE',
])
const BLOCK_TAGS = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|CENTER|DD|DL|DT|FIELDSET|FOOTER|FORM|HEADER|MAIN|NAV|SECTION)$/
const BOARD_STRIPS_TAG_STYLE = new Set(['EM', 'I', 'U', 'S', 'STRIKE', 'DEL', 'INS', 'SUB', 'SUP', 'TIME', 'LI', 'PRE', 'BLOCKQUOTE'])

/**
 * Renames, inside `root`, every element a board would unwrap (see
 * BOARD_SAFE_TAGS) to a span, or a div when it lays out as a block, keeping
 * its inline style and children. SVG is left alone (rasterized elsewhere).
 */
export function boardSafeTags(root: Element): void {
    for (const element of Array.from(root.querySelectorAll('*'))) {
        if (element instanceof HTMLDetailsElement && element.open) {
            // Arca removes open, so show the summary and body as an ordinary block.
            const block = element.ownerDocument.createElement('div')
            for (const attr of Array.from(element.attributes)) if (attr.name !== 'open') block.setAttribute(attr.name, attr.value)
            for (const child of Array.from(element.childNodes)) {
                if (child instanceof HTMLElement && child.tagName === 'SUMMARY') {
                    const line = element.ownerDocument.createElement('div')
                    for (const attr of Array.from(child.attributes)) line.setAttribute(attr.name, attr.value)
                    line.append(...Array.from(child.childNodes))
                    block.append(line)
                } else block.append(child)
            }
            element.replaceWith(block)
            continue
        }
        if (BOARD_STRIPS_TAG_STYLE.has(element.tagName) && element.hasAttribute('style')) {
            // Arca keeps these semantic tags but strips their color and spacing.
            const inner = element.ownerDocument.createElement(/^(LI|PRE|BLOCKQUOTE)$/.test(element.tagName) ? 'div' : 'span')
            inner.setAttribute('style', element.getAttribute('style') ?? '')
            // The outer list/subscript tag already supplies its marker or baseline.
            if (element.tagName === 'LI' && inner.style.display === 'list-item') inner.style.removeProperty('display')
            if (/^(SUB|SUP)$/.test(element.tagName) && /^(sub|super)$/.test(inner.style.verticalAlign)) inner.style.removeProperty('vertical-align')
            inner.append(...Array.from(element.childNodes))
            element.append(inner)
            element.removeAttribute('style')
        }
        if (BOARD_SAFE_TAGS.has(element.tagName) || element.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
        const display = (element as HTMLElement).style?.display ?? ''
        const block = display ? /^(block|flex|grid|list-item|table|flow-root)/.test(display) : BLOCK_TAGS.test(element.tagName)
        const replacement = element.ownerDocument.createElement(block ? 'div' : 'span')
        const style = element.getAttribute('style')
        if (style) replacement.setAttribute('style', style)
        replacement.append(...Array.from(element.childNodes))
        element.replaceWith(replacement)
    }
}

// Arca keeps an inline declaration only when its property is on a list:
// flex-direction, flex-wrap, justify-content, align-items, align-content,
// align-self, order and gap stay, but the shorthands the CSSOM writes them
// as (flex-flow, place-content, place-items, place-self) are dropped whole
// (probed on a post, 2026-10-27). A column of assets then pasted as one row
// that does not wrap, and the pictures ran over each other (the user's
// report). So the copy carries the longhands.
const BOARD_PLACE_LONGHANDS: Record<string, readonly [string, string]> = {
    'place-content': ['align-content', 'justify-content'],
    'place-items': ['align-items', 'justify-items'],
    'place-self': ['align-self', 'justify-self'],
}

/** The longhands of a flex or alignment shorthand a board drops, or null for any other property. */
export function boardLonghands(property: string, value: string): Array<[string, string]> | null {
    const important = /!important\s*$/i.test(value) ? ' !important' : ''
    const tokens = value.replace(/\s*!important\s*$/i, '').trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return null
    const wide = tokens.length === 1 && /^(inherit|initial|unset|revert|revert-layer)$/i.test(tokens[0]) ? tokens[0] : ''
    if (property === 'flex-flow') {
        const direction = wide || tokens.find((token) => /^(row|row-reverse|column|column-reverse)$/i.test(token)) || 'row'
        const wrap = wide || tokens.find((token) => /^(nowrap|wrap|wrap-reverse)$/i.test(token)) || 'nowrap'
        return [['flex-direction', direction + important], ['flex-wrap', wrap + important]]
    }
    const pair = BOARD_PLACE_LONGHANDS[property]
    if (!pair) return null
    // A keyword prefix belongs to its value: "safe center", "first baseline".
    const values: string[] = []
    for (let index = 0; index < tokens.length; index++) {
        const prefixed = /^(safe|unsafe|first|last|legacy)$/i.test(tokens[index]) && index + 1 < tokens.length
        values.push(prefixed ? `${tokens[index]} ${tokens[++index]}` : tokens[index])
    }
    return [[pair[0], values[0] + important], [pair[1], (values[1] ?? values[0]) + important]]
}

/** Declarations of a style attribute, split on the semicolons outside url(), quotes and brackets. */
function styleDeclarations(text: string): string[] {
    const declarations: string[] = []
    let depth = 0
    let quote = ''
    let start = 0
    for (let index = 0; index < text.length; index++) {
        const char = text[index]
        if (quote) {
            if (char === quote && text[index - 1] !== '\\') quote = ''
        } else if (char === '"' || char === "'") {
            quote = char
        } else if (char === '(') {
            depth++
        } else if (char === ')') {
            depth = Math.max(0, depth - 1)
        } else if (char === ';' && depth === 0) {
            declarations.push(text.slice(start, index))
            start = index + 1
        }
    }
    declarations.push(text.slice(start))
    return declarations.map((declaration) => declaration.trim()).filter(Boolean)
}

/**
 * Rewrites, inside `root`, each style attribute in the declarations a board
 * keeps: the flex and alignment shorthands as their longhands, and
 * text-align start/end as left/right (Arca drops "start", and the element
 * then took its parent's center). Run it last: any later write through
 * element.style folds the longhands back into shorthands.
 */
export function boardSafeStyles(root: Element): void {
    for (const element of [root, ...Array.from(root.querySelectorAll('[style]'))]) {
        const text = element.getAttribute('style')
        if (!text) continue
        let changed = false
        const declarations: string[] = []
        for (const declaration of styleDeclarations(text)) {
            const colon = declaration.indexOf(':')
            const property = colon > 0 ? declaration.slice(0, colon).trim().toLowerCase() : ''
            const value = declaration.slice(colon + 1).trim()
            const longhands = boardLonghands(property, value)
            if (longhands) {
                changed = true
                for (const [longhand, longhandValue] of longhands) declarations.push(`${longhand}:${longhandValue}`)
                continue
            }
            if (property === 'text-align') {
                const mapped = value.replace(/^(start|end)\b/i, (side) => side.toLowerCase() === 'start' ? 'left' : 'right')
                if (mapped !== value) {
                    changed = true
                    declarations.push(`text-align:${mapped}`)
                    continue
                }
            }
            declarations.push(declaration)
        }
        if (changed) element.setAttribute('style', declarations.join(';'))
    }
}

// Dropped by the posted Arca probe on 2026-11-13; unknown declarations remain untouched.
const BOARD_DROPPED_PROPERTIES = new Set(`position top right bottom left inset z-index transform transform-origin perspective backface-visibility
    overflow overflow-x overflow-y white-space opacity filter backdrop-filter clip-path mask-image mix-blend-mode isolation
    object-fit object-position visibility writing-mode direction place-items justify-items justify-self grid-area grid-row
    grid-column flex-flow overflow-wrap -webkit-text-fill-color -webkit-line-clamp cursor pointer-events user-select
    transition animation animation-delay outline outline-offset appearance will-change table-layout scrollbar-width`.split(/\s+/).filter(Boolean))

export function boardDroppedStyles(root: Element): void {
    for (const element of [root, ...Array.from(root.querySelectorAll('[style]'))]) {
        const original = element.getAttribute('style')
        if (!original) continue
        const declarations = styleDeclarations(original).filter((declaration) => {
            const colon = declaration.indexOf(':')
            if (colon < 0) return true
            const property = declaration.slice(0, colon).trim().toLowerCase()
            const value = declaration.slice(colon + 1).trim().replace(/\s*!important\s*$/i, '').trim()
            if (BOARD_DROPPED_PROPERTIES.has(property)) return false
            if (property === 'display' && /^(contents|flow-root)$/i.test(value)) return false
            if (property === 'text-align' && /^(justify|start|end)$/i.test(value)) return false
            return !(property === 'background' || property === 'background-image') || !/url\s*\(/i.test(value)
        })
        if (declarations.join(';') !== styleDeclarations(original).join(';')) {
            if (declarations.length) element.setAttribute('style', declarations.join(';'))
            else element.removeAttribute('style')
        }
    }
}

/**
 * Opaque rgb() colors as #rrggbb, the form stock copies carry and boards like
 * Arca are known to keep (the CSSOM writes every color it sets as rgb()).
 */
export function hexColors(html: string): string {
    const hex = (n: string) => Math.min(255, Number(n)).toString(16).padStart(2, '0')
    // Inside style attributes only: the message text itself stays as written.
    return html.replace(/style="[^"]*"/g, (attribute) => attribute.replace(
        /rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/g,
        (_, r, g, b) => `#${hex(r)}${hex(g)}${hex(b)}`,
    ))
}

/** Embed ordinary parsed HTML when no live chat body is mounted. */
export async function embedParsedChatAssets(
    root: HTMLElement,
    options: { fetchFn?: FetchLike } = {},
): Promise<void> {
    const fetchFn = options.fetchFn ?? fetch
    const cache = new Map<string, Promise<string>>()
    const toDataUrl = (url: string) => {
        let pending = cache.get(url)
        if (!pending) {
            pending = fetchClipboardDataUrl(url, fetchFn)
            cache.set(url, pending)
        }
        return pending
    }

    // Not laid out: only the edge cap applies (see shrinkClipboardImage).
    const shrunk = new Map<string, Promise<string>>()
    const toSmallDataUrl = (url: string) => {
        let pending = shrunk.get(url)
        if (!pending) {
            pending = toDataUrl(url).then((embedded) => shrinkClipboardImage(embedded))
            shrunk.set(url, pending)
        }
        return pending
    }
    for (const image of Array.from(root.querySelectorAll('img'))) {
        const url = image.getAttribute('src') ?? ''
        if (!url) continue
        try {
            image.src = await toSmallDataUrl(url)
            image.removeAttribute('srcset')
        } catch { /* preserve source URL */ }
    }
    for (const element of Array.from(root.querySelectorAll<HTMLElement>('[style*="background"]'))) {
        if (!element.style.backgroundImage) continue
        element.style.backgroundImage = await inlineCssUrls(element.style.backgroundImage, toSmallDataUrl)
    }
}
