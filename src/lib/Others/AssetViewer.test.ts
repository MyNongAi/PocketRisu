import { afterEach, expect, test, vi } from 'vitest'
import { mount, tick, unmount } from 'svelte'
import { assetViewerStore, closeAssetViewer, openAssetViewer } from 'src/ts/assetViewer.svelte'
import { getFileSrc, getFileThumbnailSrc } from 'src/ts/globalApi.svelte'
import AssetViewer from './AssetViewer.svelte'

vi.mock('src/ts/globalApi.svelte', () => ({
    getFileSrc: vi.fn(async (path: string) => '/' + path),
    getFileThumbnailSrc: vi.fn(async (path: string) => '/thumb/' + path),
}))
let viewer: ReturnType<typeof mount>
afterEach(async () => {
    if (viewer) await unmount(viewer)
    closeAssetViewer()
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

test('a large library only resolves visible thumbnails, but search reaches the last image', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    openAssetViewer('gallery', Array.from({ length: 1000 }, (_, i) => ['Image ' + i, i + '.png', 'png']))
    viewer = mount(AssetViewer, { target: document.body })
    await tick()
    expect(getFileThumbnailSrc).toHaveBeenCalled()
    expect(vi.mocked(getFileThumbnailSrc).mock.calls.length).toBeLessThan(200)
    expect(getFileSrc).not.toHaveBeenCalled()
    const search = document.querySelector('input')!
    search.value = 'Image 999'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    await tick()
    expect(document.querySelectorAll('img')).toHaveLength(1)
    expect(document.querySelector('img')?.getAttribute('src')).toBe('/thumb/999.png')
    document.querySelector('img')!.click()
    await tick()
    await tick()
    expect(document.querySelector('[role="region"] img')?.getAttribute('src')).toBe('/999.png')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await tick()
    expect(assetViewerStore.open).toBe(true)
    expect(document.querySelector('[role="region"]')).toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(assetViewerStore.open).toBe(false)
})

test('zoom mounts only the current original while navigating a large library', async () => {
    openAssetViewer('gallery', Array.from({ length: 1000 }, (_, i) => ['Image ' + i, i + '.png', 'png']))
    viewer = mount(AssetViewer, { target: document.body })
    await tick()
    document.querySelector<HTMLButtonElement>('button[aria-label="Image 0"]')!.click()
    await tick()
    expect(getFileSrc).toHaveBeenCalledTimes(1)
    expect(getFileSrc).toHaveBeenCalledWith('0.png')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    await tick()
    await tick()
    expect(getFileSrc).toHaveBeenCalledTimes(2)
    expect(document.querySelectorAll('[role="region"] [data-lazy-asset-preview]')).toHaveLength(1)
    expect(document.querySelector('[role="region"] img')?.getAttribute('src')).toBe('/1.png')
})
