<script lang="ts">
  import { Link2Icon } from "@lucide/svelte";
  import { tooltipRight } from "src/ts/gui/tooltip";
  import { newMarks } from "src/ts/newMarks.svelte";
  import NewMark from "src/lib/UI/NewMark.svelte";
  import CharacterRingMark from "./CharacterRingMark.svelte";
  import { language } from "src/lang";
  import { folderAccent } from "src/ts/gui/folderAccent";

  type ResolvedImage = string | null | undefined;
  type DeferredImage = ResolvedImage | Promise<ResolvedImage> | (() => ResolvedImage | Promise<ResolvedImage>);

  interface Props {
    rounded: boolean;
    src: DeferredImage;
    name: string;
    size?: string;
    onClick?: any;
    bordered?: boolean;
    folderShape?: boolean;
    /** An open folder: its tab turns yellow (the user's request, 2026-10-21). */
    folderOpen?: boolean;
    /** A folder holding a bot received and not opened yet (newMarks.svelte.ts). */
    newInside?: boolean;
    color?: string;
    titleColor?: string;
    favorite?: boolean;
    missingAssets?: boolean;
    /** Recorded missing-asset count, shown next to the ❗ / ! mark. */
    missingAssetCount?: number;
    /** The bot's own modules (character.modules): a green chain, red once one of them is gone. */
    moduleLink?: 'linked' | 'broken' | null;
    /** A folder's bot count, in its bottom-left corner. */
    count?: number | null;
    realmRecoveryAvailable?: boolean;
    sourceBadge?: string;
    sourceRecorded?: boolean;
    backgroundimg?: DeferredImage;
    children?: import('svelte').Snippet;
    oncontextmenu?: (event: MouseEvent & {
        currentTarget: EventTarget & HTMLDivElement;
    }) => any
    chaId?: string;
  }

  let {
    rounded,
    src,
    name,
    size = "22",
    onClick = () => {},
    bordered = false,
    folderShape = false,
    folderOpen = false,
    newInside = false,
    color = '',
    titleColor,
    favorite = false,
    missingAssets = false,
    missingAssetCount = 0,
    moduleLink = null,
    count = null,
    realmRecoveryAvailable = false,
    sourceBadge = '',
    sourceRecorded = true,
    backgroundimg = '',
    children,
    oncontextmenu,
    chaId
  }: Props = $props();

  // A bot received and not opened yet (newMarks.svelte.ts).
  let isNew = $derived(newInside || (!!chaId && newMarks.characters.has(chaId)));
  // FOLDER-OPEN-ACCENT (2026-12-08): the open tab and glow use the folder's colour.
  let accent = $derived(folderAccent(color));

  function handleContextMenu(e: MouseEvent & {
    currentTarget: EventTarget & HTMLDivElement;
  }) {
    e.preventDefault();
    oncontextmenu?.(e);
  }

  // What stands in for a missing or broken image: the name, or "?" for a card
  // without one (an empty box looked like a transparent thumbnail).
  let fallbackText = $derived(name?.trim() ? name : "?");
  // 1,234 → "1.2k": the mark sits on a 22–48px avatar.
  let missingCountText = $derived(
    missingAssetCount <= 0 ? "" :
    missingAssetCount < 1000 ? String(missingAssetCount) :
    missingAssetCount < 10000 ? `${(missingAssetCount / 1000).toFixed(1).replace(/\.0$/, "")}k` :
    `${Math.round(missingAssetCount / 1000)}k`
  );
  // An image whose file is gone fails to load and used to leave a transparent
  // square; the source that failed falls back to the name instead.
  let failedSrc: string | null = $state(null);

  let observerTarget: HTMLSpanElement = $state();
  let shouldResolve = $state(false);
  let resolvedSrc = $derived.by(() => {
    if (typeof src === "function") {
      return shouldResolve ? src() : "";
    }
    return src;
  });
  let resolvedBackground = $derived.by(() => {
    if (typeof backgroundimg === "function") {
      return shouldResolve ? backgroundimg() : "";
    }
    return backgroundimg;
  });

  // Watches for the slot to come into view once there is an image to load,
  // also when one arrives after the first draw: a folder that gets its first
  // pictured bot shows its face (FOLDER-FACE-RECENT, 2026-12-09). Before, a
  // slot drawn without an image never loaded one until it was drawn again.
  let deferred = $derived(typeof src === "function" || typeof backgroundimg === "function");
  $effect(() => {
    if (!deferred || shouldResolve || !observerTarget) return;
    if (typeof IntersectionObserver === "undefined") {
      shouldResolve = true;
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        shouldResolve = true;
        observer.disconnect();
      }
    }, { rootMargin: "240px 0px" });
    observer.observe(observerTarget);
    return () => observer.disconnect();
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<span bind:this={observerTarget} class="relative flex shrink-0 items-center justify-center avatar sidebar-touch-target"
      class:border = {bordered}
      class:border-selected={bordered}
      class:rounded-md={bordered}
      oncontextmenu={handleContextMenu}
      onclick={onClick} use:tooltipRight={name}
      role="button"
      tabindex="0"
      data-char-id={chaId}
>
  <CharacterRingMark {chaId} {rounded} />
  {#if isNew}
    <!-- Received and not opened yet (newMarks.svelte.ts): the top-left corner, free of the other marks. -->
    <NewMark class="pointer-events-none absolute -left-1 -top-1 z-20 shadow" />
  {/if}
  {#if favorite || missingAssets}
    <span class="pointer-events-none absolute -right-1 -top-1 z-20 flex items-start gap-0.5">
      {#if favorite}
        <span class="text-base font-black leading-none text-amber-400 drop-shadow-[0_1px_1px_rgba(0,0,0,0.85)]" aria-label="즐겨찾기" title="즐겨찾기">★</span>
      {/if}
      {#if missingAssets}
        {#if realmRecoveryAvailable}
          <span class="rounded-full bg-darkbg px-1 text-sm font-black leading-none text-emerald-400 drop-shadow" aria-label="Realm 에셋 복구 가능" title="Realm 에셋 복구 가능">!</span>
        {:else}
          <span class="text-sm leading-none drop-shadow" aria-label="에셋 누락" title="확인된 Realm 복구 원본 없음">❗</span>
        {/if}
      {/if}
    </span>
  {/if}
  {#if count !== null && count !== undefined}
    <!-- The bottom-left corner, which a folder never needs for a source badge. -->
    <span class="pointer-events-none absolute bottom-0.5 left-0.5 z-20 rounded bg-darkbg/90 px-1 text-[10px] font-bold leading-tight text-textcolor"
      aria-label={`봇 ${count.toLocaleString()}개`} title={`봇 ${count.toLocaleString()}개`}>{count.toLocaleString()}</span>
  {/if}
  {#if (missingAssets && missingCountText) || moduleLink}
    <!-- Inside the bottom-right corner (next to the mark, which is pinned past
         the avatar's edge, the count was cut off by the list): the missing
         count, then the chain of a bot with a module of its own. -->
    <span class="pointer-events-none absolute bottom-0.5 right-0.5 z-20 flex items-center gap-0.5">
      {#if missingAssets && missingCountText}
        <span class="rounded bg-darkbg/90 px-0.5 text-[9px] font-bold leading-tight text-red-400" title={`깨진 에셋 ${missingAssetCount.toLocaleString()}개`}>{missingCountText}</span>
      {/if}
      {#if moduleLink}
        <span class="flex items-center justify-center rounded bg-darkbg/90 p-px {moduleLink === 'linked' ? 'text-emerald-400' : 'text-red-400'}"
          aria-label={moduleLink === 'linked' ? '전용 모듈 연결됨' : '전용 모듈 연결 끊김'}
          title={moduleLink === 'linked' ? '전용 모듈이 연결된 봇' : '전용 모듈 연결 끊김 (모듈이 삭제됨)'}><Link2Icon size={11} strokeWidth={2.5} /></span>
      {/if}
    </span>
  {/if}
  {#if sourceBadge}
    <span
      class="pointer-events-none absolute -bottom-1 -left-1 z-10 rounded border border-darkborderc bg-darkbg/95 px-0.5 text-[8px] font-semibold leading-tight"
      class:text-sky-300={sourceBadge === '로컬'}
      class:text-violet-300={sourceBadge === '웹'}
      class:text-emerald-300={sourceBadge === '모바일'}
      class:text-amber-300={sourceBadge === '포켓'}
      class:border-dashed={!sourceRecorded}
      title={sourceRecorded ? `기록된 출처: ${sourceBadge}` : '출처 기록 없음 · 기존 웹리스 기준'}
    >[{sourceBadge}]</span>
  {/if}
  {#if src}
    {#if src === "slot"}
      {#await resolvedBackground}
        <div
        class="bg-skin-border sidebar-avatar sidebar-touch-target rounded-md bg-top flex items-center justify-center {
          color === 'red' ? 'bg-red-700/50' :
          color === 'yellow' ? 'bg-yellow-700/50' :
          color === 'green' ? 'bg-green-700/50' :
          color === 'blue' ? 'bg-blue-700/50' :
          color === 'indigo' ? 'bg-indigo-700/50' :
          color === 'purple' ? 'bg-purple-700/50' :
          color === 'pink' ? 'bg-pink-700/50' :
          'bg-darkbg/50'
        }"
        style:width={size + "px"}
        style:height={size + "px"}
        style:min-width={size + "px"}
        style:min-height={size + "px"}
        style:--folder-accent={folderShape ? accent.fill : undefined}
        style:--folder-accent-edge={folderShape ? accent.edge : undefined}
        class:rounded-md={!rounded} class:rounded-full={rounded}
        class:sidebar-folder-shape={folderShape}
        class:sidebar-folder-open={folderShape && folderOpen}
      ></div>
      {:then resolvedBgImg}
      <div
        class="bg-skin-border sidebar-avatar sidebar-touch-target rounded-md bg-top flex items-center justify-center {
          color === 'red' ? 'bg-red-700/50' :
          color === 'yellow' ? 'bg-yellow-700/50' :
          color === 'green' ? 'bg-green-700/50' :
          color === 'blue' ? 'bg-blue-700/50' :
          color === 'indigo' ? 'bg-indigo-700/50' :
          color === 'purple' ? 'bg-purple-700/50' :
          color === 'pink' ? 'bg-pink-700/50' :
          'bg-darkbg/50'
        }"
        style:width={size + "px"}
        style:height={size + "px"}
        style:min-width={size + "px"}
        style:min-height={size + "px"}
        style:background-image={resolvedBgImg ? `url('${resolvedBgImg}')` : undefined}
        style:background-size={resolvedBgImg ? "cover" : undefined}
        style:background-position={resolvedBgImg ? "center" : undefined}
        style:--folder-accent={folderShape ? accent.fill : undefined}
        style:--folder-accent-edge={folderShape ? accent.edge : undefined}
        class:rounded-md={!rounded} class:rounded-full={rounded}
        class:sidebar-folder-shape={folderShape}
        class:sidebar-folder-open={folderShape && folderOpen}
      >
      {#if !resolvedBgImg}
        {@render children?.()}
      {/if}
        </div>
    {/await}
    {:else}
      {#await resolvedSrc}
        <div
          class="bg-skin-border sidebar-avatar rounded-md bg-top"
          style:width={size + "px"}
          style:height={size + "px"}
          style:min-width={size + "px"}
          style:min-height={size + "px"}
          class:rounded-md={!rounded} class:rounded-full={rounded} 
></div>
      {:then img}
        {#if img && img !== failedSrc}
        <img
          src={img}
          onerror={() => { failedSrc = img; }}
          loading="lazy"
          class="bg-skin-border sidebar-avatar sidebar-touch-target rounded-md object-cover object-top"
          style:width={size + "px"}
          style:height={size + "px"}
          style:min-width={size + "px"}
          style:min-height={size + "px"}
          class:rounded-md={!rounded} class:rounded-full={rounded} 
          alt="avatar"
        />
        {:else}
        <div
          class="bg-skin-border sidebar-avatar flex items-center justify-center rounded-md bg-top p-1 text-center text-[9px] font-semibold leading-tight text-textcolor"
          style:width={size + "px"}
          style:height={size + "px"}
          style:min-width={size + "px"}
          style:min-height={size + "px"}
          class:rounded-md={!rounded} class:rounded-full={rounded}
        ><span class="line-clamp-3 wrap-break-word" style:color={titleColor}>{fallbackText}</span></div>
        {/if}
      {/await}
    {/if}
  {:else}
    <div
      class="bg-skin-border sidebar-avatar sidebar-touch-target flex items-center justify-center rounded-md bg-top p-1 text-center text-[9px] font-semibold leading-tight text-textcolor"
      style:width={size + "px"}
      style:height={size + "px"}
      style:min-width={size + "px"}
      style:min-height={size + "px"}
      class:rounded-md={!rounded} class:rounded-full={rounded} 
    ><span class="line-clamp-3 wrap-break-word" style:color={titleColor}>{fallbackText}</span></div>
  {/if}
</span>

<style>
  .sidebar-touch-target {
    -webkit-touch-callout: none;
    -webkit-user-drag: none;
    user-select: none;
  }

  .sidebar-folder-shape {
    position: relative;
    isolation: isolate;
    overflow: visible;
    border-radius: 0.35rem !important;
    box-shadow: 0 1px 2px color-mix(in srgb, var(--risu-theme-textcolor) 35%, transparent);
  }

  .sidebar-folder-shape::before {
    position: absolute;
    z-index: -1;
    top: -0.4rem;
    right: 0.28rem;
    width: 1.45rem;
    height: 0.65rem;
    border: 2px solid color-mix(in srgb, var(--risu-theme-textcolor) 35%, transparent);
    border-bottom: 0;
    border-radius: 0.32rem 0.32rem 0 0;
    background: color-mix(in srgb, var(--risu-theme-bgcolor) 86%, var(--risu-theme-textcolor));
    content: "";
    pointer-events: none;
  }

  /* FOLDER-OPEN-ACCENT: an open folder's tab takes the folder's colour (yellow
     without one; folderAccent.ts), and its border glows in that colour. */
  .sidebar-folder-open {
    box-shadow: 0 0 6px 1px var(--folder-accent, rgb(250 204 21)),
      0 0 14px 3px color-mix(in srgb, var(--folder-accent, rgb(250 204 21)) 45%, transparent);
  }

  .sidebar-folder-open::before {
    border-color: var(--folder-accent-edge, rgb(161 98 7));
    background: var(--folder-accent, rgb(250 204 21));
  }

  .sidebar-folder-shape::after {
    position: absolute;
    inset: 0;
    content: "";
    pointer-events: none;
    border-radius: inherit;
    box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--risu-theme-textcolor) 35%, transparent);
  }

  /* After the rule above, which it overrides at the same specificity. */
  .sidebar-folder-open::after {
    box-shadow: inset 0 0 0 2px var(--folder-accent, rgb(250 204 21));
  }
</style>
