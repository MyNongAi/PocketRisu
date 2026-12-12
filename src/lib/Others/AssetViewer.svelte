<script lang="ts">
  import { ChevronLeft, ChevronRight, X } from '@lucide/svelte'
  import ShSearchInput from '../UI/GUI/ShSearchInput.svelte'
  import ShButton from '../UI/GUI/ShButton.svelte'
  import { language } from 'src/lang'
  import { assetViewerStore, closeAssetViewer, type AssetViewerItem } from 'src/ts/assetViewer.svelte'
  import LazyAssetPreview from './LazyAssetPreview.svelte'
  import VirtualGrid from 'src/lib/UI/Virtual/VirtualGrid.svelte'

  let search = $state('')
  let zoomIndex = $state(-1) // index into the filtered list; -1 means grid view
  let swipeStartX: number | null = null
  let focusedPreview = $state.raw<AssetViewerItem | null>(null)

  const query = $derived(search.trim().toLowerCase())
  const filtered = $derived(query
    ? assetViewerStore.items.filter(item => item.name?.toLowerCase().includes(query))
    : assetViewerStore.items)

  const current = $derived(zoomIndex >= 0 ? (filtered[zoomIndex] ?? null) : null)
  const canPrev = $derived(zoomIndex > 0)
  const canNext = $derived(zoomIndex >= 0 && zoomIndex < filtered.length - 1)

  function go(offset: -1 | 1) {
    const next = zoomIndex + offset
    if (next >= 0 && next < filtered.length) zoomIndex = next
  }

  function finishSwipe(event: PointerEvent) {
    if (swipeStartX === null || event.pointerType !== 'touch') return
    const delta = event.clientX - swipeStartX
    swipeStartX = null
    if (Math.abs(delta) < 48) return
    if (delta < 0 && canNext) go(1)
    else if (delta > 0 && canPrev) go(-1)
  }

  // Arrows navigate the zoom view; Escape closes the zoom, then the whole viewer.
  $effect(() => {
    if (!assetViewerStore.open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (zoomIndex >= 0) zoomIndex = -1
        else closeAssetViewer()
      } else if (zoomIndex >= 0 && e.key === 'ArrowLeft' && canPrev) go(-1)
      else if (zoomIndex >= 0 && e.key === 'ArrowRight' && canNext) go(1)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })
</script>

<div class="fixed inset-0 z-50 flex flex-col bg-bgcolor text-textcolor" role="dialog"
  aria-label={assetViewerStore.title || language.viewInAssetViewer} aria-modal="true" data-state="open" inert={zoomIndex >= 0}>
  <div class="shrink-0 flex flex-wrap items-center gap-3 px-4 py-3 border-b border-darkborderc">
    <span class="flex-1 min-w-0 font-semibold truncate">{assetViewerStore.title}</span>
    <span class="text-textcolor2 text-sm tabular-nums">{filtered.length} / {assetViewerStore.items.length}</span>
    <ShSearchInput bind:value={search} className="order-last w-full sm:order-none sm:w-56" />
    <ShButton variant="ghost" size="icon" onclick={closeAssetViewer} aria-label={language.close}>
      <X />
    </ShButton>
  </div>

  <!-- Thumbnail grid -->
  <div class="flex-1 min-h-0 p-4">
    {#if filtered.length === 0}
      <div class="h-full flex items-center justify-center text-textcolor2 text-sm">{query ? language.searchNoResults : language.noData}</div>
    {:else}
      {#key filtered}
        <VirtualGrid items={filtered} minItemWidth={112} gap={12} className="h-full overscroll-contain">
          {#snippet children(item, i)}
            <button
              class="relative group w-full h-full rounded-lg overflow-hidden bg-darkbg border border-darkborderc hover:border-borderc/70 transition-colors"
              aria-label={item.name}
              onclick={() => (zoomIndex = i)}
              onfocus={() => (focusedPreview = item)}
              onblur={() => { if (focusedPreview === item) focusedPreview = null }}
            >
              <LazyAssetPreview
                path={item.path}
                kind="image"
                alt={item.name}
                draggableOriginal
                dragFileName={item.name}
                originalIntentActive={focusedPreview === item}
                wrapperClass="w-full h-full"
                mediaClass="w-full h-full object-cover"
              />
              <div class="absolute inset-x-0 bottom-0 pt-6 pb-1.5 px-2 bg-gradient-to-t from-black/80 to-transparent [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-150">
                <p class="text-white text-[11px] truncate leading-tight">{item.name}</p>
              </div>
            </button>
          {/snippet}
        </VirtualGrid>
      {/key}
    {/if}
  </div>
</div>

<!-- Fullscreen zoom -->
{#if zoomIndex >= 0}
  <div class="fixed inset-0 z-[60] bg-black" role="dialog" aria-label={current?.name} aria-modal="true" data-state="open">
    <!-- Toolbar -->
    <div class="absolute top-0 inset-x-0 z-10 flex items-center gap-3 px-4 py-3 bg-gradient-to-b from-black/70 to-transparent pointer-events-none">
      <div class="flex-1 min-w-0">
        <p class="text-white text-sm font-semibold truncate">{current?.name}</p>
        <p class="text-white/40 text-xs">{zoomIndex + 1} / {filtered.length}</p>
      </div>
      <button
        class="w-9 h-9 rounded-full border border-white/20 bg-black/50 hover:bg-black/70 flex items-center justify-center text-white transition-colors shrink-0 pointer-events-auto"
        onclick={() => (zoomIndex = -1)}
        title={language.goback}
      >
        <X size={16} />
      </button>
    </div>

    {#if canPrev}
      <button
        class="absolute left-3 top-1/2 -translate-y-1/2 z-10 w-11 h-11 rounded-full border border-white/20 bg-black/50 hover:bg-black/70 flex items-center justify-center text-white transition-colors"
        aria-label={filtered[zoomIndex - 1]?.name}
        onclick={() => go(-1)}
      >
        <ChevronLeft size={22} />
      </button>
    {/if}

    <!-- A single full-size original is mounted. Touch swipes change the index;
         unlike the old scroll-snap track this never creates one blank slide DOM
         node per asset in a 100k-image module. -->
    <div
      role="region"
      aria-label={current?.name || assetViewerStore.title}
      class="w-full h-full flex items-center justify-center px-0 py-2 sm:px-16 sm:py-14 touch-pan-y"
      onpointerdown={(event) => { if (event.pointerType === 'touch') swipeStartX = event.clientX }}
      onpointerup={finishSwipe}
      onpointercancel={() => { swipeStartX = null }}
    >
      {#if current}
        <LazyAssetPreview
          path={current.path}
          kind="image"
          alt={current.name}
          eager
          thumbnail={false}
          draggableOriginal
          dragFileName={current.name}
          wrapperClass="w-full h-full flex items-center justify-center"
          mediaClass="max-w-full max-h-full object-contain shadow-2xl sm:rounded select-none"
        />
      {/if}
    </div>

    {#if canNext}
      <button
        class="absolute right-3 top-1/2 -translate-y-1/2 z-10 w-11 h-11 rounded-full border border-white/20 bg-black/50 hover:bg-black/70 flex items-center justify-center text-white transition-colors"
        aria-label={filtered[zoomIndex + 1]?.name}
        onclick={() => go(1)}
      >
        <ChevronRight size={22} />
      </button>
    {/if}
  </div>
{/if}
