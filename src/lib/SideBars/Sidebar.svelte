<script lang="ts">
    import { matchesCatalogText } from "src/ts/gui/catalogSearch";
    import { openFolderFrameStyle } from "src/ts/gui/folderAccent";
    import {
    CharEmotion,
    DynamicGUI,
    MobileGUI,
    botMakerMode,
    selectedCharID,
    settingsOpen,
    sideBarClosing,
    sideBarStore,
    OpenRealmStore,
    PlaygroundStore,

    QuickSettings,

    additionalHamburgerMenu,

    leftBarCollapsed


  } from "../../ts/stores.svelte";
    import { setDatabase, folderDisplayMode, type folder, type ArchivedCharacterStub, type FolderDisplayMode } from "../../ts/storage/database.svelte";
    import { isPendingArchive, pendingArchiveIds } from "../../ts/characterArchiveQueue.svelte";
    import { archiveCharacter, findArchivedStub, promptActivateCharacter, trashDeactivatedCharacter } from "../../ts/characterArchive";
    import { DEACTIVATED_FOLDER_PAGE_SIZE, deactivatedCharacterIds, railFolderView, type DeactivatedFolderDays } from "../../ts/deactivatedCharacterFolders";
    import { ArchiveIcon } from "@lucide/svelte";
    import { DBState, folderSettingsTarget, openCharacterManager } from 'src/ts/stores.svelte';
    import { folderChildren, folderParents, interleaveFolderSlots, railRecencySnapshot, setFolderParent } from 'src/ts/folderNesting';
    import { characterRecency, folderFaces, type FaceCandidate } from 'src/ts/folderFace';
    import { tooltipRight } from "src/ts/gui/tooltip";
    import { folderIconComponent } from "../CharacterManager/folderIcons";
    import { syncFavoritesWithFolderMoves } from "src/ts/favoritesFolder";
    import { characterModuleLink as characterModuleLinkState } from "src/ts/gui/pairedModules";
    import { botHasModules, findModulesOfBot } from "src/ts/gui/pairFinder";
    import { convertBotToModule, liftedBot, moduleDropBot } from "src/ts/gui/botToModule";
    import { get } from "svelte/store";
    import BarIcon from "./BarIcon.svelte";
    import SidebarIndicator from "./SidebarIndicator.svelte";
    import {
    Columns2,
    PanelRightCloseIcon,
    Settings,
    ListIcon,
    LayoutGridIcon,
    FolderIcon,
    FolderOpenIcon,
    Link2Icon,
    SearchIcon,
    XIcon,
    HomeIcon,
    RotateCwIcon,
    WrenchIcon,
    User2Icon,
    ArrowRight,
    ArrowLeft,
    ChevronUpIcon,
    ChevronDownIcon,
  } from "@lucide/svelte";
    import { isEmbeddedRisuPane, paneOverlayRailRem, pressSplitButton, splitChatOpen } from 'src/ts/chatSplitPane';
    // The split's open button closes it again (the user's request, 2026-10-17;
    // the pane's own X in its top-right corner is gone).
    const SPLIT_OPEN_LABEL = '분할 채팅 열기'
    const SPLIT_CLOSE_LABEL = '분할 채팅 닫기 (채팅 데이터는 삭제하지 않음)'
    // The right pane is only ever shown as part of an open split.
    const splitShownOpen = $derived(isEmbeddedRisuPane || $splitChatOpen)
    import {
  addCharacter,
    cancelCharacterChatPrefetch,
    changeChar,
    deselectCharacter,
    getCharThumbnail,
    prefetchCharacterChat,
    recordCurrentCharacterDeparture,
    removeChar,
    scheduleCharacterChatPrefetch,
    warmRecentCharacterChats,
  } from "../../ts/characters";
    import { language } from "../../lang";
    import isEqual from "lodash/isEqual";
    import SidebarAvatar from "./SidebarAvatar.svelte";
    import BaseRoundedButton from "../UI/BaseRoundedButton.svelte";
    import { getCharacterIndexObject, makeAgoText } from "src/ts/util";
    import { v4 } from "uuid";
    import { onMount, untrack } from "svelte";
    import { checkCharOrder } from "src/ts/globalApi.svelte";
    import { getPaneView, paneState, paneView, setPaneContext, type PaneId } from "src/ts/chatPanes.svelte";
    import { activatePane, sendActivePaneHome } from "src/ts/paneActivation";
    import { closePaneOverlay, closePanePanel, paneWord, splitLayout, type PanelTab } from "src/ts/splitLayout.svelte";
    import { hasNewMark, newMarks } from "src/ts/newMarks.svelte";
    import NewMark from "src/lib/UI/NewMark.svelte";
    import { alertConfirm, alertSelect, type AlertAction } from "src/ts/alert";
    import { setSidebarCatalogSplit, sidebarCatalog } from "src/ts/gui/sidebarCatalogLayout.svelte";
    import { railBotListShown, setRailBotListShown } from "src/ts/gui/railBotList.svelte";
    import { removeBotWithModules } from "src/ts/gui/botModuleRemoval";
    import { characterMenuInfo } from "src/ts/gui/sidebarMenuInfo";
    import { openItemInfo } from "src/ts/gui/itemInfo";
    import { shownMissingAssetCount } from "src/ts/gui/titleColors";
    import { isRealmAssetRecoveryAvailable, listTitleColor } from "src/ts/gui/titleColors";
    import { localOriginOf, resolveCharacterSourceBadge } from "src/ts/gui/characterSourceBadge";
    import { copyProtonLink, protonLinkOf } from "src/ts/protonSource";
    import { promoteRecentlyViewedCharacter } from "src/ts/characterRecentOrder";
    import MeasuredVirtualList from "../UI/Virtual/MeasuredVirtualList.svelte";
    import { initSupport } from "src/ts/support";

  import { sideBarSize } from "src/ts/gui/guisize";
  import LazyComponent from "../Others/LazyComponent.svelte";
    import { loadCharConfig, loadDevTool, loadQuickSettings, loadSideChatList, preloadCharacterSidebarPanel, preloadChatSidebarPanel } from "./sidebarPanelLoaders";
    import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
    import { reloadApp } from "src/ts/reloadApp";
    import { reloadThroughLaptop } from "src/ts/laptopRestart.svelte";
  const isTouchDevice = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  const touchDragEnabled = $derived(isTouchDevice && !DBState.db.disableMobileDragDrop);
    import { RISU_SIDEBAR_DRAG_TYPE } from "src/ts/dragTypes";
    import {
      applySidebarItemDrop,
      moveSidebarItem,
      type SidebarDragItem,
      type SidebarInsertTarget,
      type SidebarItemTarget,
    } from './sidebarDrag';
    import { scrollWithinContainer } from "../ChatScreens/scrollWithin";

  let sideBarMode = $state(0);
  // SPLIT-PANE-ISOLATION (2026-11-25): character lookup stays in this sidebar.
  let railRoot: HTMLDivElement | undefined = $state()
  let hasEditableCharacter = $derived.by(() =>
    view.characterIndex >= 0
      && view.character?.chaId !== '§playground'
  )
  // The panel's tab: the app's (botMakerMode, QuickSettings) while its pane
  // holds the selection, the one its pane kept otherwise (paneActivation.ts).
  let panelTab = $derived.by((): PanelTab => view.active
    ? (QuickSettings.open ? 'module' : $botMakerMode ? 'character' : 'chat')
    : splitLayout.tab[view.pane])
  let quickSettingsVisible = $derived.by(() =>
    panelTab === 'module'
      && sideBarMode === 0
  )
  let editMode = $state(false);
  let menuMode = $state(0);
  let devTool = $state(false)

  function reseter() {
    // Opening Settings/Character Manager/sidebar tools is also leaving the
    // active card. Previously only character-to-character and Home routes
    // committed recency, so those navigation paths appeared not to move a
    // recently opened card to the top.
    recordCurrentCharacterDeparture()
    menuMode = 0;
    sideBarMode = 0;
    editMode = false;
    QuickSettings.open = false;
    settingsOpen.set(false);
    CharEmotion.set({});
  }

  // Switching bots keeps the sidebar tab the user is on (chat, character or
  // module; the user's request, 2026-10-05). Everything else reseter does
  // still happens; leaving for settings or home still resets the tab.
  function botSwitchReseter() {
    const moduleTabOpen = QuickSettings.open
    reseter()
    QuickSettings.open = moduleTabOpen
  }

  function openChatTab() {
    void preloadChatSidebarPanel()
    QuickSettings.open = false;
    devTool = false;
    botMakerMode.set(false);
  }

  function openCharacterTab() {
    void preloadCharacterSidebarPanel()
    QuickSettings.open = false;
    devTool = false;
    if (!hasEditableCharacter) {
      openCharacterManager.set(true);
      return;
    }
    botMakerMode.set(true);
  }

  function openModuleTab() {
    devTool = false;
    QuickSettings.open = true;
    QuickSettings.index = 2;
  }

  type DragData = SidebarDragItem
  type sortTypeNormal = { type:'normal',id:string,img: string, index: number, name:string, favorite?:boolean, folderIndex?:number, sourceBadge:string, sourceRecorded:boolean }
  // Deactivated characters are rendered in place but remain non-draggable
  // because their full records no longer live in DBState.db.characters.
  type sortTypeArchived = { type:'archived',img:string,chaId:string,name:string,folderIndex?:number,sourceBadge:string,sourceRecorded:boolean }
  type sortTypeEntry = sortTypeNormal | sortTypeArchived
  // `system`: one of the idle-age folders of deactivated characters (days).
  // checkCharOrder maintains them, so the rail offers no drag, drop or menu.
  type sortTypeFolder = {type:'folder',folder:sortTypeEntry[],id:string,name:string,color:string,favorite?:boolean,link?:boolean,img?:string,icon?:string,display:FolderDisplayMode,system?:DeactivatedFolderDays}
  type sortType = sortTypeEntry | sortTypeFolder
  // Deactivated characters and the idle-age folders never move by drag;
  // checkCharOrder places them.
  function railDraggable(item: sortType): item is sortTypeNormal | sortTypeFolder {
    return item.type === 'normal' || (item.type === 'folder' && item.system === undefined)
  }
  // An idle-age folder opens by itself while a search shows its matching
  // members, and mounts its (up to ~1,000) members a page at a time.
  let systemFolderShown = $state<Record<string, number>>({})
  function railFolderOpen(item: sortTypeFolder): boolean {
    return openFolders.includes(item.id) || (!!catalogQuery && item.system !== undefined && item.folder.length > 0)
  }
  function railFolderMembers(item: sortTypeFolder): sortTypeEntry[] {
    return item.system === undefined ? item.folder : item.folder.slice(0, systemFolderShown[item.id] ?? DEACTIVATED_FOLDER_PAGE_SIZE)
  }
  function showMoreRailFolderMembers(item: sortTypeFolder) {
    systemFolderShown[item.id] = (systemFolderShown[item.id] ?? DEACTIVATED_FOLDER_PAGE_SIZE) + DEACTIVATED_FOLDER_PAGE_SIZE
  }
  function sidebarDragItem(item: sortTypeNormal | sortTypeFolder): SidebarDragItem {
    return item.type === 'normal'
      ? { kind: 'character', id: item.id }
      : { kind: 'folder', id: item.id }
  }
  type sidebarCatalogBlock =
    | { type: 'control', position: 'top' | 'bottom' }
    | { type: 'character', char: sortType, index: number }
  let charImages: sortType[] = $state([]);
  let catalogSearch = $state('')
  let catalogQuery = $derived(catalogSearch.trim().toLocaleLowerCase())
  // Folders shown inside another folder (src/ts/folderNesting.ts). Display
  // only: each stays a top-level characterOrder entry with its own members.
  // A nesting counts while both folders are drawn here; a search shows every
  // folder flat, so no match hides inside a closed parent.
  let railFolderById = $derived(new Map(charImages
    .filter((item): item is sortTypeFolder => item.type === 'folder' && item.system === undefined)
    .map((item) => [item.id, item] as const)))
  let railFolderParents = $derived.by(() => {
    const parents = new Map<string, string>()
    if (catalogQuery) return parents
    for (const [child, parent] of folderParents(DBState.db.characterOrder)) {
      if (railFolderById.has(child) && railFolderById.has(parent)) parents.set(child, parent)
    }
    return parents
  })
  let railFolderChildren = $derived.by(() => {
    const children = new Map<string, sortTypeFolder[]>()
    for (const item of charImages) {
      if (item.type !== 'folder') continue
      const parent = railFolderParents.get(item.id)
      if (!parent) continue
      const list = children.get(parent)
      if (list) list.push(item)
      else children.set(parent, [item])
    }
    return children
  })
  // Inside an open folder its bots and the folders shown in it mix by recency,
  // as on the top level (interleaveFolderSlots); the folders used to sit
  // above every bot. Refreshed when a bot is opened, not when the other
  // split pane is touched, which moves nothing in the list.
  let railRecency = $state<Map<string, number>>(new Map())
  let railRecencyPane: string | undefined
  $effect(() => {
    void $selectedCharID
    // And when a bot is received, which counts as recent (FOLDER-FACE-RECENT).
    void DBState.db.characters.length
    const pane = paneState.active
    untrack(() => {
      const paneTouched = railRecencyPane !== undefined && railRecencyPane !== pane
      railRecencyPane = pane
      if (paneTouched && railRecency.size > 0) return
      railRecency = railRecencySnapshot([...DBState.db.characters, ...(DBState.db.nodeOnlyArchivedCharacters ?? [])])
    })
  })
  const railMemberRecency = (member: sortTypeEntry) => railRecency.get(member.type === 'normal' ? member.id : member.chaId) ?? 0
  let railFolderSlots = $derived.by(() => {
    const recencyOf = (item: sortTypeFolder, seen: Set<string>): number => {
      seen.add(item.id)
      let newest = 0
      for (const member of item.folder) newest = Math.max(newest, railMemberRecency(member))
      for (const child of railFolderChildren.get(item.id) ?? []) {
        if (!seen.has(child.id)) newest = Math.max(newest, recencyOf(child, seen))
      }
      return newest
    }
    const slots = new Map<string, sortTypeFolder[][]>()
    for (const [parentId, children] of railFolderChildren) {
      const parent = railFolderById.get(parentId)
      if (!parent) continue
      slots.set(parentId, interleaveFolderSlots(
        parent.folder.map(railMemberRecency),
        children.map((child) => ({ item: child, recency: recencyOf(child, new Set([parentId])) })),
      ))
    }
    return slots
  })
  // A folder with a bot received and not opened yet inside it (or in a folder
  // within it) shows NEW too, since imports often land in a folder (newMarks.svelte.ts).
  function railFolderHasNew(item: sortTypeFolder, seen = new Set<string>()): boolean {
    if (newMarks.characters.size === 0 || seen.has(item.id)) return false
    seen.add(item.id)
    if (item.folder.some((member) => member.type === 'normal' && newMarks.characters.has(member.id))) return true
    return (railFolderChildren.get(item.id) ?? []).some((child) => railFolderHasNew(child, seen))
  }
  // Bots a folder holds, shown on its thumbnail (the user's request, 2026-10-08):
  // its own plus those of the folders shown inside it, i.e. what opening it lists.
  let railFolderCounts = $derived.by(() => {
    const counts = new Map<string, number>()
    const countOf = (item: sortTypeFolder, seen: Set<string>): number => {
      const known = counts.get(item.id)
      if (known !== undefined) return known
      seen.add(item.id)
      let total = item.folder.length
      for (const child of railFolderChildren.get(item.id) ?? []) {
        if (!seen.has(child.id)) total += countOf(child, seen)
      }
      counts.set(item.id, total)
      return total
    }
    for (const item of charImages) if (item.type === 'folder') countOf(item, new Set())
    return counts
  })
  // The 80px bar leaves the input little room, so the row has one button in
  // front of it: the magnifier (focuses the input) while it is empty, the
  // clear button once it has text.
  let catalogSearchInput: HTMLInputElement | undefined = $state()
  // A tap on the row's buttons leaves the focus (and a phone keyboard) where it is.
  function keepCatalogSearchFocus(event: Event) {
    if (catalogSearchInput && document.activeElement === catalogSearchInput) event.preventDefault()
  }
  // One column or two: shared with the split divider's menu (sidebarCatalogLayout).
  const splitCatalogMode = $derived(sidebarCatalog.split)
  type splitCatalogCharacter = {
    type: 'character'
    char: sortTypeEntry
    drag?: DragData
    sourceOrder: number
  }
  type splitCatalogBlock = { type: 'control', position: 'top' | 'bottom' } | splitCatalogCharacter
  // A bot matches by its name or its creator's (the user's request, 2026-10-05).
  function botMatchesCatalog(entry: { type: string, name: string, index?: number }): boolean {
    if (matchesCatalogText(entry.name, catalogQuery)) return true
    const creator = entry.type === 'normal' && entry.index !== undefined ? DBState.db.characters[entry.index]?.creator : ''
    return !!creator && matchesCatalogText(creator, catalogQuery)
  }
  let filteredCatalogItems = $derived.by(() => charImages
    .map((char, sourceOrder) => {
      if (!catalogQuery) return char.type === 'folder' && railFolderParents.has(char.id) ? null : { char, sourceOrder }
      if (char.type === 'normal' || char.type === 'archived') {
        return botMatchesCatalog(char) ? { char, sourceOrder } : null
      }
      // An idle-age folder never matches by its name (short, common keystrokes
      // like "비", "일" or digits); only its members do.
      const folderMatches = char.system === undefined && matchesCatalogText(char.name, catalogQuery)
      const matchingMembers = folderMatches
        ? char.folder
        : char.folder.filter((member) => botMatchesCatalog(member))
      return folderMatches || matchingMembers.length > 0
        ? { char: { ...char, folder: matchingMembers }, sourceOrder }
        : null
    })
    .filter((item): item is { char: sortType, sourceOrder: number } => !!item))
  let sidebarCatalogBlocks = $derived<sidebarCatalogBlock[]>([
    { type: 'control', position: 'top' },
    ...filteredCatalogItems.map(({ char, sourceOrder }) => ({ type: 'character' as const, char, index: sourceOrder })),
    { type: 'control', position: 'bottom' },
  ])
  let splitFolderItems = $derived(filteredCatalogItems
    .filter((item): item is { char: Extract<sortType, { type: 'folder' }>, sourceOrder: number } => item.char.type === 'folder'))
  let splitCharacterBlocks = $derived.by<splitCatalogBlock[]>(() => {
    const blocks: splitCatalogBlock[] = [{ type: 'control', position: 'top' }]
    filteredCatalogItems.forEach(({ char, sourceOrder }) => {
      if(char.type === 'normal' || char.type === 'archived') blocks.push({
        type: 'character',
        char,
        drag: char.type === 'normal' ? { kind: 'character', id: char.id } : undefined,
        sourceOrder,
      })
    })
    blocks.push({ type: 'control', position: 'bottom' })
    return blocks
  })
  let sidebarScrollIndex = $state<number | null>(null)
  let sidebarScrollRequest = $state(0)
  // Recently interacted characters for the home sidebar. Character-level
  // `lastInteraction` is already in memory (no chat hydration needed), so this
  // sort is cheap; the $derived is only read while on the home screen.
  let recentChars = $derived(
    DBState.db.characters
      .map((c, index) => {
        const source = resolveCharacterSourceBadge(c.sourceInfo?.label, localOriginOf(c))
        return { index, chaId: c.chaId, name: c.name, image: c.image, favorite: !!c.favorite, lastInteraction: c.lastInteraction ?? 0, sourceBadge: source.label, sourceRecorded: source.recorded }
      })
      .filter((c) => c.lastInteraction > 0 && !isPendingArchive(c.chaId))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.lastInteraction - a.lastInteraction)
  );
  // Progressive reveal: render `recentVisible` items, "Load more" adds 10.
  // Avoids mounting hundreds of avatar components at once (no list virtualization).
  let recentVisible = $state(10);
  let IconRounded = $state(false)
  let openFolders:string[] = $state([])
  let currentDrag: DragData | null = $state(null)
  // A bot dragged onto the Module tab becomes a module (botToModule.ts):
  // the tab is outlined while a bot is lifted and lit while one is over it.
  // A bot lifted in another piece of the sidebar (the PC split's bot list)
  // arms this one's tab too (liftedBot).
  let touchBotDrag = $state(false)
  let moduleDropHover = $state(false)
  let moduleDropArmed = $derived(currentDrag?.kind === 'character' || touchBotDrag || !!$liftedBot)
  let moduleDropLit = $derived(moduleDropHover || !!$liftedBot?.over)
  // characterOrder index of each rendered top-level entry. The sidebar skips
  // hidden, trashed and (optionally) deactivated entries, so a rendered
  // position is not a characterOrder index; root drops translate through it.
  // (Folder members carry their own folderIndex; drag sources are ids.)
  let renderedOrder: number[] = []
  interface Props {
    hidden?: boolean;
    openLegacyGrid?: () => void;
    /**
     * The docked split (SplitWorkspace) places the two halves itself: the
     * open pane's character panel ('panel') with its bot list ('rail') beside it.
     */
    part?: 'all' | 'rail' | 'panel';
    /** The pane a 'panel' or a docked split's 'rail' belongs to. */
    pane?: PaneId;
    /**
     * A narrow window's split: the whole sidebar of `pane`, laid over that
     * pane's chat (SplitWorkspace), closed from itself.
     */
    overlay?: boolean;
  }

  let { hidden = false, openLegacyGrid = () => {}, part = 'all', pane, overlay = false }: Props = $props();
  const railPane = $derived(pane ?? 'main')
  const botListShown = $derived(railBotListShown[railPane])
  // svelte-ignore state_referenced_locally
  const view = pane ? paneView(pane) : getPaneView()
  // svelte-ignore state_referenced_locally
  if (pane) setPaneContext(view)
  // The bot this sidebar's pane shows: a split pane's own sidebar marks its
  // pane's bot, not the selection the last touched pane holds (the user's
  // report, 2026-10-26).
  const shownCharIndex = $derived(pane ? view.characterIndex : $selectedCharID)
  // Touching a pane's panel hands that pane the selection before the touch acts.
  const takePaneSelection = () => { if (pane) activatePane(pane) }
  // A pane's panel slides shut on its own (splitLayout.svelte.ts), as the app's sidebar does.
  const closePane = (): boolean => {
    if (!pane) return false
    if (overlay) closePaneOverlay(pane)
    else closePanePanel(pane)
    return true
  }
  // A pane's overlay coming out of its right edge lies mirrored: the strip
  // that closes it is on the left, its button beside the panel.
  const overlayFromEnd = $derived(overlay && !!pane && splitLayout.panelEdge[pane] === 'end')

  onMount(() => {
    initSupport()
    let active = true
    const timer = setTimeout(() => {
      const recentIndices = recentChars.slice(0, recentVisible).map((recent) => recent.index)
      void warmRecentCharacterChats(recentIndices, () => active)
    }, 900)
    return () => {
      active = false
      clearTimeout(timer)
    }
  })

  sideBarClosing.set(false)

  $effect(() => {
    let newCharImages: sortType[] = [];
    const newRenderedOrder: number[] = []
    const faceCandidates = new Map<string, FaceCandidate[]>()
    const borrowedFaces: { entry: sortTypeFolder, folder: folder }[] = []
    const idObject = getCharacterIndexObject()
    // Deactivated characters keep their slot in characterOrder; resolve those
    // ids against the stub list (unless the user chose to hide them).
    const archivedById = new Map<string, ArchivedCharacterStub>()
    if (!DBState.db.nodeOnlyHideArchivedCharacters) {
      for (const stub of DBState.db.nodeOnlyArchivedCharacters ?? []) {
        if (stub?.chaId && !stub.trashedAt) archivedById.set(stub.chaId, stub)
      }
    }
    const deactivatedIds = deactivatedCharacterIds(DBState.db.nodeOnlyArchivedCharacters)
    // Sidebar-hidden characters (display only; the character manager still lists them).
    const hiddenSet = new Set(DBState.db.nodeOnlyHiddenCharacterIds ?? [])
    for (const id of pendingArchiveIds()) hiddenSet.add(id)
    const archivedEntry = (id: string): sortTypeArchived | null => {
      const stub = archivedById.get(id)
      if(!stub) return null
      const source = resolveCharacterSourceBadge(stub.sourceInfo?.label, localOriginOf(stub))
      return { type: 'archived', img: stub.image ?? '', chaId: stub.chaId, name: stub.name ?? '', sourceBadge: source.label, sourceRecorded: source.recorded }
    }
    for (const [orderIndex, id] of DBState.db.characterOrder.entries()) {
      if(typeof(id) === 'string'){
        if (hiddenSet.has(id)) continue
        const index = idObject[id] ?? -1
        if(index !== -1){
          const cha = DBState.db.characters[index]
          const source = resolveCharacterSourceBadge(cha.sourceInfo?.label, localOriginOf(cha))
          newCharImages.push({
            id: cha.chaId,
            img:cha.image ?? "",
            index:index,
            type: "normal",
            name: cha.name,
            favorite: !!cha.favorite,
            sourceBadge: source.label,
            sourceRecorded: source.recorded,
          });
          newRenderedOrder.push(orderIndex)
        } else {
          const archived = archivedEntry(id)
          if (archived) {
            newCharImages.push(archived)
            newRenderedOrder.push(orderIndex)
          }
        }
      }
      else{
        const folder = id
        // Hiding deactivated characters also hides the idle-age folders and
        // folders holding only deactivated characters; the data keeps them.
        const railFolder = railFolderView(folder, !!DBState.db.nodeOnlyHideArchivedCharacters, (chaId) => deactivatedIds.has(chaId))
        if (!railFolder) continue
        let folderCharImages: sortTypeEntry[] = []
        const faceMembers: FaceCandidate[] = []
        for(const [folderIndex, id] of folder.data.entries()){
          if (hiddenSet.has(id)) continue
          const index = idObject[id] ?? -1
          if(index !== -1){
            const cha = DBState.db.characters[index]
            const source = resolveCharacterSourceBadge(cha.sourceInfo?.label, localOriginOf(cha))
            folderCharImages.push({
              id: cha.chaId,
              img:cha.image ?? "",
              index:index,
              type: "normal",
              name: cha.name,
              favorite: !!cha.favorite,
              folderIndex,
              sourceBadge: source.label,
              sourceRecorded: source.recorded,
            });
            faceMembers.push({ img: cha.image ?? '', recency: characterRecency(cha) })
          } else {
            const archived = archivedEntry(id)
            if (archived) {
              folderCharImages.push({ ...archived, folderIndex })
              faceMembers.push({ img: archived.img, recency: characterRecency(archivedById.get(id)) })
            }
          }
        }
        newRenderedOrder.push(orderIndex)
        if (railFolder.days !== undefined) {
          newCharImages.push({
            folder: folderCharImages,
            type: "folder",
            id: folder.id,
            name: language.deactivatedFolderName(railFolder.days),
            color: folder.color,
            favorite: false,
            img: '',
            display: 'icon',
            system: railFolder.days,
          });
          continue
        }
        const folderEntry: sortTypeFolder = {
          folder: folderCharImages,
          type: "folder",
          id: folder.id,
          name: folder.name,
          color: folder.color,
          favorite: !!folder.favorite,
          // The [링크] folder (linkedBotFolder.ts): the green chain of a linked bot, on the folder.
          link: !!folder.nodeOnlyLinkFolder,
          // A folder without a custom cover borrows a member's thumbnail, set
          // below once every folder is known. SidebarAvatar clips it into a
          // folder silhouette so it remains visibly distinct from a bot card.
          img: folder.imgFile || '',
          icon: folder.nodeOnlyIcon,
          display: folder.nodeOnlyDisplay ? folderDisplayMode(folder) : (folder.imgFile ? 'image' : 'icon'),
        }
        newCharImages.push(folderEntry)
        faceCandidates.set(folder.id, faceMembers)
        if (!folder.imgFile) borrowedFaces.push({ entry: folderEntry, folder })
      }
    }
    // The face of the bot used or received last, folders inside included
    // (FOLDER-FACE-RECENT, folderFace.ts); it used to be the first bot listed.
    if (borrowedFaces.length > 0) {
      const faces = folderFaces(faceCandidates, folderChildren(DBState.db.characterOrder))
      for (const { entry, folder } of borrowedFaces) {
        entry.img = faces.get(folder.id)?.img ?? ''
        if (!folder.nodeOnlyDisplay) entry.display = entry.img ? 'image' : 'icon'
      }
    }
    renderedOrder = newRenderedOrder
    if (!isEqual(charImages, newCharImages)) {
      charImages = newCharImages;
    }
    if(IconRounded !== DBState.db.roundIcons){
      IconRounded = DBState.db.roundIcons
    }
  })


  function commitSidebarOrder(nextOrder: Array<string | folder> | null) {
    if(!nextOrder || isEqual(nextOrder, DBState.db.characterOrder)) return
    // A drag into or out of the ★ folder sets or clears the favorite.
    syncFavoritesWithFolderMoves(DBState.db.characterOrder, nextOrder, DBState.db.characters)
    DBState.db.characterOrder = nextOrder
    checkCharOrder()
  }

  // A root drop slot: before the rendered entry at `index`, or after the last one.
  const rootSlotOrderIndex = (index:number) => {
    if (index < renderedOrder.length) return renderedOrder[index]
    return renderedOrder.length ? renderedOrder[renderedOrder.length - 1] + 1 : 0
  }

  const inserter = (source:DragData, target:SidebarInsertTarget) => {
    if (source.kind === 'folder' && target.kind === 'folder') {
      // A folder dropped in another folder's gap is shown inside it.
      commitSidebarOrder(setFolderParent(DBState.db.characterOrder, source.id, target.folderId))
      return
    }
    const orderTarget: SidebarInsertTarget = target.kind === 'root'
      ? { kind: 'root', index: rootSlotOrderIndex(target.index) }
      : target
    let next = moveSidebarItem(DBState.db.characterOrder, source, orderTarget)
    // A folder dropped between top-level entries comes out to the top level.
    if (next && source.kind === 'folder') next = setFolderParent(next, source.id, null) ?? next
    commitSidebarOrder(next)
  }

  let botListPressTimer: ReturnType<typeof setTimeout> | undefined
  let botListTouchStart: { x: number, y: number } | undefined
  let suppressBotListClickUntil = 0
  let lastBotListTouchAt = 0
  let botListMenuOpen = false

  function clearBotListPress() {
    clearTimeout(botListPressTimer)
    botListPressTimer = undefined
    botListTouchStart = undefined
  }

  async function showBotListMenu() {
    if (botListMenuOpen) return
    botListMenuOpen = true
    try {
      const selected = await alertSelect([
        { label: language.splitRailTwoColumns, variant: sidebarCatalog.split ? 'primary' : 'outline' },
        language.cancel,
      ], '봇 목록')
      if (selected === '0') setSidebarCatalogSplit(!sidebarCatalog.split)
    } finally {
      botListMenuOpen = false
    }
  }

  function botListPointerDown(e: PointerEvent) {
    if (e.pointerType !== 'touch') return
    lastBotListTouchAt = Date.now()
    clearBotListPress()
    botListTouchStart = { x: e.clientX, y: e.clientY }
    botListPressTimer = setTimeout(() => {
      suppressBotListClickUntil = Date.now() + 1000
      clearBotListPress()
      void showBotListMenu()
    }, 500)
  }

  function botListPointerMove(e: PointerEvent) {
    if (botListTouchStart && Math.hypot(e.clientX - botListTouchStart.x, e.clientY - botListTouchStart.y) > 10) clearBotListPress()
  }

  function botListContextMenu(e: MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    clearBotListPress()
    if (Date.now() - lastBotListTouchAt < 1000) suppressBotListClickUntil = Date.now() + 1000
    void showBotListMenu()
  }

  // Module ids that exist, for the chain mark on bots with a module of their
  // own (character.modules, e.g. a Realm companion module).
  let existingModuleIds = $derived(new Set((DBState.db.modules ?? []).map((module) => module?.id).filter(Boolean)))
  function characterModuleLink(character: { modules?: string[] } | undefined) {
    return characterModuleLinkState(character, existingModuleIds)
  }

  function favoriteCharacterIds(): Set<string> {
    return new Set(DBState.db.characters
      .filter((character) => character.favorite && !character.trashTime)
      .map((character) => character.chaId))
  }

  function toggleSidebarCharacterFavorite(characterIndex:number) {
    const character = DBState.db.characters[characterIndex]
    if(!character) return
    character.favorite = !character.favorite
    DBState.db.characters[characterIndex] = character
    DBState.db.characterOrder = promoteRecentlyViewedCharacter(
      DBState.db.characterOrder,
      character.chaId,
      favoriteCharacterIds(),
    )
    checkCharOrder()
  }

  // Right-click on a folder opens the folder settings dialog, as upstream
  // PocketRisu does (FolderSettingsDialog: name, color, look, the favorite
  // pin, its bots and import dates, and the folder it is shown inside). It
  // replaced the list menu this rail kept from the original RisuAI.
  function toggleRailFolder(id: string) {
    if (openFolders.includes(id)) openFolders.splice(openFolders.indexOf(id), 1)
    else openFolders.push(id)
    openFolders = openFolders
  }

  function railFolderTint(color: string): string {
    return color === 'red' ? 'bg-red-700/20'
      : color === 'yellow' ? 'bg-yellow-700/20'
      : color === 'green' ? 'bg-green-700/20'
      : color === 'blue' ? 'bg-blue-700/20'
      : color === 'indigo' ? 'bg-indigo-700/20'
      : color === 'purple' ? 'bg-purple-700/20'
      : color === 'pink' ? 'bg-pink-700/20'
      // RAIL-FOLDER-TINT (2026-11-23): darkbg/20 over the rail's bgcolor was one or
      // two shades off, invisible; a veil of the text colour shows in any theme.
      : 'bg-textcolor/5'
  }

  function openSidebarFolderSettings(folderId: string, e: MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    folderSettingsTarget.set(folderId)
  }

  // In the split: open a bot in either pane (the user's request, 2026-10-21),
  // the two side by side on one line (2026-10-22). The pane takes the
  // selection first, so the bot opens there.
  const PANE_ROW = 'open-in-pane'
  const DELETE_ROW = 'delete'
  function openInPaneActions(open: () => unknown): Array<[string, () => unknown, string?]> {
    if (!$splitChatOpen || isEmbeddedRisuPane || $MobileGUI) return []
    return (['main', 'side'] as const).map((target) => [
      language.splitOpenInPane(paneWord(target)),
      () => { activatePane(target); return open() },
      PANE_ROW,
    ])
  }

  // A bot menu's lines for alertSelect: the deletes red, the panes on one line.
  function botMenuOptions(actions: Array<[string, () => unknown, string?]>): (string | AlertAction)[] {
    return [
      ...actions.map(([label, , row]) => label === language.remove || label === language.removeWithModules
        ? { label, variant: 'destructive' as const, row }
        : row ? { label, row } : label),
      language.cancel,
    ]
  }

  async function editSidebarCharacter(characterIndex:number, e:MouseEvent){
    e.preventDefault()
    e.stopPropagation()
    const character = DBState.db.characters[characterIndex]
    if(!character) return
    // The menu stays open while the list can change (a bot deactivated in the
    // background, a tucked-away question): act on this bot wherever it is now.
    const chaId = character.chaId
    const atNow = (act: (index: number) => unknown) => () => {
      const index = DBState.db.characters.findIndex((candidate) => candidate?.chaId === chaId)
      return index < 0 ? undefined : act(index)
    }
    // The Proton link the card was downloaded from, to fetch it again if it breaks.
    const protonLink = protonLinkOf(character)
    // A bot with linked modules: its two deletes halve one line (the user's
    // request, 2026-10-28) instead of stacking.
    const hasModules = botHasModules(character.chaId)
    const deleteRow = hasModules ? DELETE_ROW : undefined
    const actions: Array<[string, () => unknown, string?]> = [
      ...openInPaneActions(atNow((index) => changeChar(index, { reseter: botSwitchReseter }))),
      ['봇 설정 수정', atNow((index) => {
        changeChar(index, { reseter })
        botMakerMode.set(true)
      })],
      ['정보 (색·표시)', () => openItemInfo('character', character.chaId)],
      [character.favorite ? '즐겨찾기 해제' : DBState.db.nodeOnlyFavoritesFolder !== false ? '즐겨찾기 (★ 폴더로)' : '즐겨찾기 (맨위로)',
        atNow((index) => toggleSidebarCharacterFavorite(index))],
      ...(protonLink ? [[language.protonLinkCopy, () => copyProtonLink(protonLink)] as [string, () => unknown]] : []),
      ...(hasModules ? [[language.pairFindModule, () => findModulesOfBot(character.chaId)] as [string, () => unknown]] : []),
      // Turned off and on from the same menu, whatever its state (the user's request, 2026-10-21).
      [language.deactivateCharacter, atNow((index) => archiveCharacter(index))],
      [language.remove, () => removeChar(character.chaId, character.name), deleteRow],
      // With the modules only it uses (gui/botModuleRemoval.ts; the user's request, 2026-10-22).
      ...(hasModules ? [[language.removeWithModules, () => removeBotWithModules(character.chaId), deleteRow] as [string, () => unknown, string?]] : []),
    ]
    // The delete is red, as in the other menus.
    const selected = parseInt(await alertSelect(
      botMenuOptions(actions),
      characterMenuInfo(character, makeAgoText),
      { image: character.image ? getCharThumbnail(character.image, "plain") : undefined },
    ))
    await actions[selected]?.[1]()
  }

  // A deactivated bot's menu (the user's request, 2026-10-21): open it, or
  // move it to the trash like any other bot, without activating it first.
  async function editArchivedSidebarCharacter(chaId: string, e: MouseEvent){
    e.preventDefault()
    e.stopPropagation()
    const stub = findArchivedStub(chaId)
    if(!stub) return
    const actions: Array<[string, () => unknown, string?]> = [
      ...openInPaneActions(() => promptActivateCharacter(chaId, { reseter: botSwitchReseter })),
      [language.deactivatedMenuOpen, () => promptActivateCharacter(chaId, { reseter: botSwitchReseter })],
      [language.remove, async () => {
        if(await alertConfirm(language.moveToTrashConfirm + (stub.name || 'Unnamed'))) trashDeactivatedCharacter(chaId)
      }],
    ]
    const selected = parseInt(await alertSelect(
      botMenuOptions(actions),
      characterMenuInfo(stub, makeAgoText),
      { image: stub.image ? getCharThumbnail(stub.image, "plain") : undefined },
    ))
    await actions[selected]?.[1]()
  }

  function scrollToActiveCharacter() {
    const selectedId = $selectedCharID
    if (selectedId === -1) return
    
    const characterId = DBState.db.characters[selectedId]?.chaId
    if (!characterId) return
    
    let targetFolderId: string | null = null
    let targetTopLevelIndex = -1
    
    for (let index = 0; index < charImages.length; index++) {
      const item = charImages[index]
      if (item.type === 'normal' && DBState.db.characters[item.index]?.chaId === characterId) {
        targetTopLevelIndex = index
        break
      }
      if (item.type === 'folder') {
        const foundChar = item.folder.find(c => 
          c.type === 'normal' && DBState.db.characters[c.index]?.chaId === characterId
        )
        if (foundChar) {
          targetFolderId = item.id
          targetTopLevelIndex = index
          break
        }
      }
    }
    
    if (targetFolderId) {
      // A folder shown inside others opens with them; the list scrolls to the
      // outermost one, the entry it draws.
      for (let id: string | undefined = targetFolderId; id; id = railFolderParents.get(id)) {
        if (!openFolders.includes(id)) openFolders.push(id)
        const drawnAt = charImages.findIndex((item) => item.type === 'folder' && item.id === id)
        if (drawnAt >= 0) targetTopLevelIndex = drawnAt
      }
      openFolders = openFolders
    }

    const blockIndex = filteredCatalogItems.findIndex((item) => item.sourceOrder === targetTopLevelIndex)
    if (targetTopLevelIndex >= 0 && blockIndex >= 0) {
      // +1 accounts for the virtual catalog's top add-character control.
      sidebarScrollIndex = blockIndex + 1
      sidebarScrollRequest += 1
    }
    setTimeout(() => {
      const activeElement = railRoot?.querySelector(`[data-char-id="${CSS.escape(characterId)}"]`) as HTMLElement | null
      const list = activeElement?.closest('.character-list') as HTMLElement | null
      // Scroll the list only — scrollIntoView also scrolls an inflated root.
      // Like block 'nearest': move only when the card is outside the list.
      if (activeElement && list) {
        const cardRect = activeElement.getBoundingClientRect()
        const listRect = list.getBoundingClientRect()
        if (cardRect.top < listRect.top) scrollWithinContainer(activeElement, list, { block: 'start', behavior: 'smooth' })
        else if (cardRect.bottom > listRect.bottom) scrollWithinContainer(activeElement, list, { block: 'end', behavior: 'smooth' })
      }
    }, 160)
  }

  $effect(() => {
    if (typeof window === 'undefined') return
    
    const handler = () => {
      scrollToActiveCharacter()
    }
    
    window.addEventListener('scrollToActiveCharacter', handler)
    
    return () => {
      window.removeEventListener('scrollToActiveCharacter', handler)
    }
  })


  const createFolder = (source:DragData, target:SidebarItemTarget) => {
    // A folder dropped on a folder is shown inside it (folderNesting.ts).
    if (source.kind === 'folder') {
      if (target.kind === 'folder') commitSidebarOrder(setFolderParent(DBState.db.characterOrder, source.id, target.id))
      return
    }
    commitSidebarOrder(applySidebarItemDrop(
      DBState.db.characterOrder,
      source,
      target,
      () => ({ name: 'New Folder', color: '', id: v4() }),
    ))
  }

  type DragEv = DragEvent & {
    currentTarget: EventTarget & HTMLDivElement;
  }
  const avatarDragStart = (ind:DragData, e:DragEv) => {
    e.dataTransfer.setData('text/plain', '');
    e.dataTransfer.setData(RISU_SIDEBAR_DRAG_TYPE, 'true');
    currentDrag = ind
    if (ind.kind === 'character') liftedBot.set({ id: ind.id, over: false })
    const avatar = e.currentTarget.querySelector('.avatar')
    if(avatar){
      e.dataTransfer.setDragImage(avatar, 10, 10);
    }
  }

  const clearCurrentDrag = () => {
    currentDrag = null
    moduleDropHover = false
    if (get(liftedBot)) liftedBot.set(null)
  }

  $effect(() => {
    if (typeof window === 'undefined') return

    window.addEventListener('dragend', clearCurrentDrag)
    window.addEventListener('drop', clearCurrentDrag)
    window.addEventListener('blur', clearCurrentDrag)

    return () => {
      window.removeEventListener('dragend', clearCurrentDrag)
      window.removeEventListener('drop', clearCurrentDrag)
      window.removeEventListener('blur', clearCurrentDrag)
    }
  })

  const getCurrentSidebarDrag = (e:DragEvent) => {
    if(!currentDrag || !e.dataTransfer?.types.includes(RISU_SIDEBAR_DRAG_TYPE)){
      return null
    }
    return currentDrag
  }

  const avatarDragOver = (e:DragEv) => {
    if(!getCurrentSidebarDrag(e)){
      return
    }
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
  }

  const avatarDrop = (target:SidebarItemTarget, e:DragEv) => {
    const drag = getCurrentSidebarDrag(e)
    if(!drag){
      return
    }
    e.preventDefault()
    e.stopPropagation()
    try {
      createFolder(drag,target)
    } catch (error) {
      console.error('avatarDrop error:', error)
    } finally {
      clearCurrentDrag()
    }
  }

  const moduleDropTarget = (el: Element | null | undefined) => !!el?.closest('[data-module-drop]')

  const draggedBotForModule = (e:DragEvent) => moduleDropBot(
    getCurrentSidebarDrag(e),
    get(liftedBot),
    !!e.dataTransfer?.types.includes(RISU_SIDEBAR_DRAG_TYPE),
  )

  const moduleTabDragOver = (e:DragEvent) => {
    if(!draggedBotForModule(e)){
      return
    }
    e.preventDefault()
    e.stopPropagation()
    if(e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    moduleDropHover = true
  }

  const moduleTabDrop = (e:DragEvent) => {
    const id = draggedBotForModule(e)
    if(!id){
      return
    }
    e.preventDefault()
    e.stopPropagation()
    clearCurrentDrag()
    void convertBotToModule(id)
  }

  const preventAll = (e:DragEvent) => {
    if(!getCurrentSidebarDrag(e)){
      return
    }
    e.preventDefault()
    e.stopPropagation()
    return false
  }

  function sidebarItemTargetFromElement(element: HTMLElement): SidebarItemTarget | null {
    const kind = element.dataset.dragKind
    const id = element.dataset.dragId
    if(!id || (kind !== 'character' && kind !== 'folder')) return null
    return { kind, id }
  }

  function sidebarInsertTargetFromElement(element: HTMLElement): SidebarInsertTarget | null {
    const index = Number.parseInt(element.dataset.spacerIndex ?? '', 10)
    if(!Number.isInteger(index) || index < 0) return null
    const folderId = element.dataset.spacerFolder
    return folderId
      ? { kind: 'folder', folderId, index }
      : { kind: 'root', index }
  }

  // Touch long-press drag for mobile devices
  let touchDragState: {
    data: DragData
    element: HTMLElement
    ghost: HTMLElement | null
    highlighted: HTMLElement | null
  } | null = null
  let touchDragTimer = 0
  let touchStartPos = { x: 0, y: 0 }
  let suppressNextClick = false
  // The phone's own long press opened the bot's menu at about 500ms, over a
  // drag lifted at 400ms (the user's report, 2026-10-30: "홀드와 드래그 겹치니
  // 불편"). As on the module list (ShContextMenu), the menu now waits: a
  // lifted bot let go where it was opens it, a move drags.
  let touchPressTarget: EventTarget | null = null
  let touchDragMoved = false
  let touchMenuPass = false

  function onTouchDragStart(data: DragData, e: TouchEvent & { currentTarget: HTMLElement }) {
    const touch = e.touches[0]
    touchStartPos = { x: touch.clientX, y: touch.clientY }
    touchPressTarget = e.target
    touchDragMoved = false
    const el = e.currentTarget

    if (touchDragTimer) clearTimeout(touchDragTimer)
    touchDragTimer = window.setTimeout(() => {
      touchDragState = { data, element: el, ghost: null, highlighted: null }
      touchBotDrag = data.kind === 'character'
      if (touchBotDrag) liftedBot.set({ id: data.id, over: false })
      el.style.opacity = '0.4'
      try { navigator.vibrate?.(30) } catch {}

      const rect = el.getBoundingClientRect()
      const ghost = el.cloneNode(true) as HTMLElement
      ghost.style.cssText = `position:fixed;pointer-events:none;z-index:9999;opacity:0.7;width:${rect.width}px;left:${touch.clientX - rect.width / 2}px;top:${touch.clientY - rect.height / 2}px;`
      document.body.appendChild(ghost)
      touchDragState.ghost = ghost
    }, 400)
  }

  function onTouchDragMove(e: TouchEvent) {
    const touch = e.touches[0]

    if (!touchDragState) {
      const dx = Math.abs(touch.clientX - touchStartPos.x)
      const dy = Math.abs(touch.clientY - touchStartPos.y)
      if (dx > 8 || dy > 8) {
        if (touchDragTimer) { clearTimeout(touchDragTimer); touchDragTimer = 0 }
      }
      return
    }

    e.preventDefault()
    if (Math.abs(touch.clientX - touchStartPos.x) > 8 || Math.abs(touch.clientY - touchStartPos.y) > 8) touchDragMoved = true

    if (touchDragState.ghost) {
      const rect = touchDragState.element.getBoundingClientRect()
      touchDragState.ghost.style.left = `${touch.clientX - rect.width / 2}px`
      touchDragState.ghost.style.top = `${touch.clientY - rect.height / 2}px`
    }

    // Find drop target under finger
    if (touchDragState.ghost) touchDragState.ghost.style.display = 'none'
    const el = document.elementFromPoint(touch.clientX, touch.clientY)
    if (touchDragState.ghost) touchDragState.ghost.style.display = ''

    if (touchDragState.highlighted) {
      touchDragState.highlighted.classList.remove('bg-green-500', 'ring-2', 'ring-green-400')
      touchDragState.highlighted = null
    }

    moduleDropHover = touchBotDrag && moduleDropTarget(el)
    // The tab under the finger may be another piece's (liftedBot).
    const lifted = get(liftedBot)
    if (touchBotDrag && lifted && lifted.over !== moduleDropHover) liftedBot.set({ ...lifted, over: moduleDropHover })
    if (!el || moduleDropHover) return
    const spacer = el.closest('[data-spacer-index]') as HTMLElement | null
    const item = el.closest('[data-drag-id]') as HTMLElement | null

    if (spacer) {
      spacer.classList.add('bg-green-500')
      touchDragState.highlighted = spacer
    } else if (item && item !== touchDragState.element) {
      item.classList.add('ring-2', 'ring-green-400')
      touchDragState.highlighted = item
    }
  }

  function cleanupTouchDrag() {
    if (touchDragTimer) { clearTimeout(touchDragTimer); touchDragTimer = 0 }
    if (touchBotDrag) liftedBot.set(null)
    touchBotDrag = false
    moduleDropHover = false
    if (!touchDragState) return false
    touchDragState.element.style.opacity = ''
    if (touchDragState.highlighted) {
      touchDragState.highlighted.classList.remove('bg-green-500', 'ring-2', 'ring-green-400')
    }
    if (touchDragState.ghost) touchDragState.ghost.remove()
    touchDragState = null
    return true
  }

  function onTouchDragEnd(e: TouchEvent) {
    if (touchDragTimer) { clearTimeout(touchDragTimer); touchDragTimer = 0 }
    if (!touchDragState) return

    const touch = e.changedTouches[0]

    if (!touchDragMoved) {
      cleanupTouchDrag()
      touchMenuPass = true
      try {
        touchPressTarget?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: touch.clientX, clientY: touch.clientY }))
      } finally {
        touchMenuPass = false
      }
      suppressNextClick = true
      requestAnimationFrame(() => { suppressNextClick = false })
      return
    }

    if (touchDragState.ghost) touchDragState.ghost.style.display = 'none'
    const el = document.elementFromPoint(touch.clientX, touch.clientY)

    const spacer = el?.closest('[data-spacer-index]') as HTMLElement | null
    const item = el?.closest('[data-drag-id]') as HTMLElement | null

    if (touchDragState.data.kind === 'character' && moduleDropTarget(el)) {
      void convertBotToModule(touchDragState.data.id)
    } else if (spacer) {
      const target = sidebarInsertTargetFromElement(spacer)
      if(target) inserter(touchDragState.data, target)
    } else if (item && item !== touchDragState.element) {
      const target = sidebarItemTargetFromElement(item)
      if(target) createFolder(touchDragState.data, target)
    }

    cleanupTouchDrag()
    suppressNextClick = true
    requestAnimationFrame(() => { suppressNextClick = false })
  }

  function onTouchDragCancel() {
    cleanupTouchDrag()
  }

  // The phone's own long-press menu, while the press may still turn into a drag.
  function holdBackTouchMenu(e: Event) {
    if (touchMenuPass || (!touchDragTimer && !touchDragState)) return
    e.preventDefault()
    e.stopPropagation()
  }

  function touchDragContainer(node: HTMLElement) {
    node.addEventListener('touchmove', onTouchDragMove, { passive: false })
    node.addEventListener('touchend', onTouchDragEnd)
    node.addEventListener('touchcancel', onTouchDragCancel)
    node.addEventListener('contextmenu', holdBackTouchMenu, true)
    return {
      destroy() {
        node.removeEventListener('touchmove', onTouchDragMove)
        node.removeEventListener('touchend', onTouchDragEnd)
        node.removeEventListener('touchcancel', onTouchDragCancel)
        node.removeEventListener('contextmenu', holdBackTouchMenu, true)
      }
    }
  }

  // The installed phone app has no browser reload button, and reloading is
  // also how the page picks up a new build. reloadApp saves first; on the
  // laptop server the reload first has the laptop stop, update and start the
  // server, like the desktop's PocketRisu button (laptopRestart.svelte.ts).
  let reloading = $state(false)
  async function reloadFromMenu() {
    if (reloading) return
    reloading = true
    try {
      if (!(await reloadApp({ reload: () => { void reloadThroughLaptop().finally(() => { reloading = false }) } }))) reloading = false
    } catch {
      reloading = false
    }
  }
</script>

{#snippet reloadMenuButton()}
  <div class="mt-2"></div>
  <BarIcon
    ariaLabel={language.reloadApp}
    title={language.reloadApp}
    onClick={reloadFromMenu}
  ><RotateCwIcon class={reloading ? 'animate-spin' : ''} /></BarIcon>
{/snippet}

{#snippet deactivatedFolderGlyph(days: DeactivatedFolderDays)}
  <div class="flex h-full w-full flex-col items-center justify-center leading-none text-textcolor2" data-deactivated-folder={days}>
    <ArchiveIcon size={18} />
    <span class="mt-1 text-[10px] font-bold">{language.deactivatedFolderShort(days)}</span>
  </div>
{/snippet}

{#snippet railFolderMoreButton(item: sortTypeFolder)}
  <button
    type="button"
    class="relative z-10 my-1 w-14 rounded-md border border-selected bg-darkbg px-1 py-1 text-[10px] leading-tight text-textcolor2 hover:text-textcolor"
    data-deactivated-folder-more={item.id}
    onclick={() => showMoreRailFolderMembers(item)}
  >{language.loadMore}<br/>+{item.folder.length - railFolderMembers(item).length}</button>
{/snippet}

{#snippet addCharacterButton(position: 'top' | 'bottom')}
  <div class="flex flex-col items-center gap-2 px-2" data-add-character-button={position}>
    <BaseRoundedButton
      onClick={async () => {
        addCharacter({ reseter })
      }}
      ><svg viewBox="0 0 24 24" width="1.2em" height="1.2em"
        ><path
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          d="M12 6v6m0 0v6m0-6h6m-6 0H6"
        /></svg
      ></BaseRoundedButton
    >
  </div>
{/snippet}

{#snippet railNestedMember(member: sortTypeEntry)}
  <div
    class="sidebar-folder-character group relative z-10 flex items-center px-2"
    role="listitem"
    data-drag-kind={member.type === 'normal' ? 'character' : undefined}
    data-drag-id={member.type === 'normal' ? member.id : undefined}
    draggable={!isTouchDevice && member.type === 'normal' ? "true" : undefined}
    ondragstart={!isTouchDevice && member.type === 'normal' ? (e) => avatarDragStart({ kind: 'character', id: member.id }, e) : undefined}
    ondragend={!isTouchDevice && member.type === 'normal' ? clearCurrentDrag : undefined}
    ontouchstart={touchDragEnabled && member.type === 'normal' ? (e) => onTouchDragStart({ kind: 'character', id: member.id }, e) : undefined}
  >
    <SidebarIndicator isActive={member.type === 'normal' && shownCharIndex === member.index && sideBarMode !== 1}/>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      role="button"
      tabindex="0"
      onpointerenter={() => member.type === 'normal' && scheduleCharacterChatPrefetch(member.index)}
      onpointerleave={() => member.type === 'normal' && cancelCharacterChatPrefetch(member.index)}
      onpointerdown={() => member.type === 'normal' && void prefetchCharacterChat(member.index)}
      onclick={() => {
        if(suppressNextClick) return
        if(member.type === 'normal') changeChar(member.index, { reseter: botSwitchReseter })
        else void promptActivateCharacter(member.chaId, { reseter: botSwitchReseter })
      }}
      onkeydown={(e) => {
        if(e.key !== 'Enter') return
        if(member.type === 'normal') changeChar(member.index, { reseter: botSwitchReseter })
        else void promptActivateCharacter(member.chaId, { reseter: botSwitchReseter })
      }}
    >
      {#if member.type === 'archived'}
        <div class="relative grayscale opacity-60 archived-character-muted">
          <SidebarAvatar
            src={member.img ? () => getCharThumbnail(member.img, "plain") : ""}
            size="56"
            rounded={IconRounded}
            name={`${member.name} (${language.deactivatedBadge})`}
            chaId={member.chaId}
            sourceBadge={member.sourceBadge}
            sourceRecorded={member.sourceRecorded}
            oncontextmenu={(e) => { void editArchivedSidebarCharacter(member.chaId, e) }}
          />
          <div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55" class:rounded-md={!IconRounded} class:rounded-full={IconRounded}>
            <ArchiveIcon size={20} class="text-white/90" />
          </div>
        </div>
      {:else}
        <SidebarAvatar
          src={member.img ? () => getCharThumbnail(member.img, "plain") : ""}
          size="56"
          rounded={IconRounded}
          name={member.name}
          favorite={member.favorite}
          titleColor={listTitleColor(DBState.db.characters[member.index]?.titleColor, shownMissingAssetCount(DBState.db.characters[member.index]?.sourceInfo) > 0)}
          missingAssets={shownMissingAssetCount(DBState.db.characters[member.index]?.sourceInfo) > 0}
          missingAssetCount={shownMissingAssetCount(DBState.db.characters[member.index]?.sourceInfo) || 0}
          moduleLink={characterModuleLink(DBState.db.characters[member.index])}
          realmRecoveryAvailable={isRealmAssetRecoveryAvailable(DBState.db.characters[member.index])}
          chaId={DBState.db.characters[member.index]?.chaId}
          sourceBadge={member.sourceBadge}
          sourceRecorded={member.sourceRecorded}
          oncontextmenu={(e) => { void editSidebarCharacter(member.index, e) }}
        />
      {/if}
    </div>
  </div>
{/snippet}

<!-- Folders shown inside the folder `parentId` (folderNesting.ts), drawn in
     the same slot as a top-level folder (px-2, the 16px gap under it, the same
     open panel: the user's note of 2026-10-08, "a folder in a folder is not
     the same shape"). `split` picks the split column's panel. Each opens in
     place: its own child folders first, then its bots, each bot followed by
     the 16px drop spacer a top-level folder's bots have. Drop a bot on it to
     add the bot, a folder to nest that folder; a spacer inserts at its place. -->
{#snippet railNestedDropSpacer(folderId: string, index: number, cls: string)}
  <div
    class="h-4 min-h-4 {cls}"
    role="listitem"
    data-spacer-index={index}
    data-spacer-folder={folderId}
    ondragover={(e) => {
      if(!getCurrentSidebarDrag(e)) return
      e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
      e.currentTarget.classList.add('bg-green-500')
    }}
    ondragleave={(e) => e.currentTarget.classList.remove('bg-green-500')}
    ondrop={(e) => {
      const drag = getCurrentSidebarDrag(e)
      if(!drag) return
      e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('bg-green-500')
      try { inserter(drag, { kind: 'folder', folderId, index }) } finally { clearCurrentDrag() }
    }}
    ondragenter={preventAll}
  ></div>
{/snippet}

{#snippet railNestedFolders(parentId: string, split = false, slot = 0)}
  <!-- The folders shown in `parentId` that go just before its member `slot` (railFolderSlots). -->
  {@const slotFolders = railFolderSlots.get(parentId)?.[slot] ?? []}
  {#if slotFolders.length > 0}
    {#if split}
      {#each slotFolders as child (child.id)}{@render railNestedFolder(child, true)}{/each}
    {:else}
      <div class="relative z-10 flex w-full flex-col items-center">
        {#each slotFolders as child (child.id)}{@render railNestedFolder(child, false)}{/each}
      </div>
    {/if}
  {/if}
{/snippet}

{#snippet railNestedFolder(child: sortTypeFolder, split: boolean)}
    {@const CustomIcon = folderIconComponent(child.icon)}
    <div class="flex w-full flex-col items-center">
      <div
        class="group relative flex items-center px-2"
        role="listitem"
        data-drag-kind="folder"
        data-drag-id={child.id}
        draggable={!isTouchDevice ? "true" : undefined}
        ondragstart={!isTouchDevice ? (e) => avatarDragStart({ kind: 'folder', id: child.id }, e) : undefined}
        ondragend={!isTouchDevice ? clearCurrentDrag : undefined}
        ondragover={!isTouchDevice ? avatarDragOver : undefined}
        ondrop={!isTouchDevice ? (e) => avatarDrop({ kind: 'folder', id: child.id }, e) : undefined}
        ondragenter={!isTouchDevice ? preventAll : undefined}
        ontouchstart={touchDragEnabled ? (e) => onTouchDragStart({ kind: 'folder', id: child.id }, e) : undefined}
      >
        <SidebarAvatar
          src="slot"
          size="56"
          rounded={IconRounded}
          folderShape
          folderOpen={openFolders.includes(child.id)}
          newInside={railFolderHasNew(child)}
          name={child.name}
          color={child.color}
          favorite={child.favorite}
          moduleLink={child.link ? 'linked' : null}
          count={railFolderCounts.get(child.id) ?? child.folder.length}
          backgroundimg={child.display === 'image' && child.img ? () => getCharThumbnail(child.img, "plain") : ""}
          oncontextmenu={(e) => openSidebarFolderSettings(child.id, e)}
          onClick={() => {
            if(suppressNextClick) return
            toggleRailFolder(child.id)
          }}
        >
          {#if child.display === 'name'}
            <div class="flex h-full w-full items-center justify-center">
              {#if child.link}<Link2Icon size={12} strokeWidth={2.5} class="mr-0.5 shrink-0 text-emerald-400" />{/if}<span class="hyphens-auto truncate font-bold">{child.name}</span>
            </div>
          {:else if child.display === 'icon' && CustomIcon}
            <CustomIcon />
          {:else if openFolders.includes(child.id)}
            <FolderOpenIcon />
          {:else}
            <FolderIcon />
          {/if}
        </SidebarAvatar>
      </div>
      {#if openFolders.includes(child.id)}
        {#if split}
          <!-- RAIL-FOLDER-TINT (2026-11-23): the two-column list's open folders get the folder-colour
               tint the one-column rail draws, not a bare border (the user: "그냥 폴더도 뒤에 배경색이
               깔리는게 구분을 보기 쉽더라", about the left bot list). -->
          <div class="relative mt-1 flex w-full flex-col items-center rounded-lg border border-selected py-1 {railFolderTint(child.color)}" style={openFolderFrameStyle(child.color)}>
            {@render railNestedDropSpacer(child.id, 0, 'w-full')}
            {#each child.folder as member, memberIndex (member.type === 'normal' ? member.id : member.chaId)}
              {@render railNestedFolders(child.id, true, memberIndex)}
              {@render railNestedMember(member)}
              {@render railNestedDropSpacer(child.id, (member.folderIndex ?? memberIndex) + 1, 'w-full')}
            {/each}
            {@render railNestedFolders(child.id, true, child.folder.length)}
          </div>
        {:else}
          <div class="p-1 flex flex-col items-center py-1 mt-1 rounded-lg relative">
            <div class="absolute top-0 left-1 border border-selected w-full h-full rounded-lg z-0 {railFolderTint(child.color)}" style={openFolderFrameStyle(child.color)}></div>
            {@render railNestedDropSpacer(child.id, 0, 'w-14 relative z-10')}
            {#each child.folder as member, memberIndex (member.type === 'normal' ? member.id : member.chaId)}
              {@render railNestedFolders(child.id, false, memberIndex)}
              {@render railNestedMember(member)}
              {@render railNestedDropSpacer(child.id, (member.folderIndex ?? memberIndex) + 1, 'w-14 relative z-20')}
            {/each}
            {@render railNestedFolders(child.id, false, child.folder.length)}
          </div>
        {/if}
      {/if}
      <!-- The gap every top-level entry has under it. -->
      <div class="h-4 min-h-4 w-14" aria-hidden="true"></div>
    </div>
{/snippet}

{#snippet splitFolderColumn()}
  <div class="h-full w-20 min-w-20 overflow-y-auto overflow-x-hidden border-r border-selected" aria-label="캐릭터 폴더">
    <div class="h-4 min-h-4 w-full" role="listitem" data-spacer-index="0" ondragover={(e) => {
      if(!getCurrentSidebarDrag(e)) return
      e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
      e.currentTarget.classList.add('bg-green-500')
    }} ondragleave={(e) => e.currentTarget.classList.remove('bg-green-500')} ondrop={(e) => {
      const drag = getCurrentSidebarDrag(e)
      if(!drag) return
      e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('bg-green-500')
      try { inserter(drag, { kind: 'root', index: 0 }) } finally { clearCurrentDrag() }
    }}></div>
    {#each splitFolderItems as item (item.char.id)}
      <div class="flex w-full flex-col items-center">
        <div
          class="group relative flex items-center px-2"
          role="listitem"
          data-drag-kind={item.char.system === undefined ? "folder" : undefined}
          data-drag-id={item.char.system === undefined ? item.char.id : undefined}
          draggable={!isTouchDevice && item.char.system === undefined ? "true" : undefined}
          ondragstart={!isTouchDevice && item.char.system === undefined ? (e) => avatarDragStart({ kind: 'folder', id: item.char.id }, e) : undefined}
          ondragend={!isTouchDevice && item.char.system === undefined ? clearCurrentDrag : undefined}
          ondragover={!isTouchDevice && item.char.system === undefined ? avatarDragOver : undefined}
          ondrop={!isTouchDevice && item.char.system === undefined ? (e) => {
            const drag = getCurrentSidebarDrag(e)
            if(!drag) return
            e.preventDefault(); e.stopPropagation()
            try { createFolder(drag, { kind: 'folder', id: item.char.id }) } finally { clearCurrentDrag() }
          } : undefined}
          ontouchstart={touchDragEnabled && item.char.system === undefined ? (e) => onTouchDragStart({ kind: 'folder', id: item.char.id }, e) : undefined}
        >
          <SidebarAvatar
            src="slot"
            size="56"
            rounded={IconRounded}
            folderShape
            folderOpen={railFolderOpen(item.char)}
            newInside={railFolderHasNew(item.char)}
            name={item.char.name}
            color={item.char.color}
            favorite={item.char.favorite}
            moduleLink={item.char.link ? 'linked' : null}
            count={railFolderCounts.get(item.char.id) ?? item.char.folder.length}
            backgroundimg={item.char.display === 'image' && item.char.img ? () => getCharThumbnail(item.char.img, "plain") : ""}
            oncontextmenu={item.char.system !== undefined ? undefined : (e) => openSidebarFolderSettings(item.char.id, e)}
            onClick={() => {
              if(suppressNextClick) return
              if(openFolders.includes(item.char.id)) openFolders.splice(openFolders.indexOf(item.char.id), 1)
              else openFolders.push(item.char.id)
              openFolders = openFolders
            }}
          >
            {@const CustomIcon = folderIconComponent(item.char.icon)}
            {#if item.char.system !== undefined}
              {@render deactivatedFolderGlyph(item.char.system)}
            {:else if item.char.display === 'name'}
              <div class="flex h-full w-full items-center justify-center">
                {#if item.char.link}<Link2Icon size={12} strokeWidth={2.5} class="mr-0.5 shrink-0 text-emerald-400" />{/if}<span class="truncate font-bold">{item.char.name}</span>
              </div>
            {:else if item.char.display === 'icon' && CustomIcon}
              <CustomIcon />
            {:else if openFolders.includes(item.char.id)}
              <FolderOpenIcon />
            {:else}
              <FolderIcon />
            {/if}
          </SidebarAvatar>
        </div>
        {#if railFolderOpen(item.char)}
          <div class="relative mt-1 flex w-full flex-col items-center rounded-lg border border-selected py-1 {railFolderTint(item.char.color)}" style={openFolderFrameStyle(item.char.color)}>
            <div
              class="h-4 min-h-4 w-full"
              role="listitem"
              data-spacer-index={item.char.system === undefined ? "0" : undefined}
              data-spacer-folder={item.char.system === undefined ? item.char.id : undefined}
              ondragover={(e) => {
                if(item.char.system !== undefined || !getCurrentSidebarDrag(e)) return
                e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
                e.currentTarget.classList.add('bg-green-500')
              }}
              ondragleave={(e) => e.currentTarget.classList.remove('bg-green-500')}
              ondrop={(e) => {
                const drag = getCurrentSidebarDrag(e)
                if(!drag) return
                e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('bg-green-500')
                try { inserter(drag, { kind: 'folder', folderId: item.char.id, index: 0 }) } finally { clearCurrentDrag() }
              }}
            ></div>
            {#each railFolderMembers(item.char) as folderChar, folderIndex}
              {@const sourceFolderIndex = folderChar.folderIndex ?? folderIndex}
              {@render railNestedFolders(item.char.id, true, folderIndex)}
              <div
                class="sidebar-folder-character group relative flex items-center px-2"
                role="listitem"
                data-drag-kind={folderChar.type === 'normal' ? 'character' : undefined}
                data-drag-id={folderChar.type === 'normal' ? folderChar.id : undefined}
                draggable={!isTouchDevice && folderChar.type === 'normal' ? "true" : undefined}
                ondragstart={!isTouchDevice && folderChar.type === 'normal' ? (e) => avatarDragStart({ kind: 'character', id: folderChar.id }, e) : undefined}
                ondragend={!isTouchDevice && folderChar.type === 'normal' ? clearCurrentDrag : undefined}
                ondragover={!isTouchDevice && folderChar.type === 'normal' ? avatarDragOver : undefined}
                ontouchstart={touchDragEnabled && folderChar.type === 'normal' ? (e) => onTouchDragStart({ kind: 'character', id: folderChar.id }, e) : undefined}
              >
                <SidebarIndicator isActive={folderChar.type === 'normal' && shownCharIndex === folderChar.index && sideBarMode !== 1}/>
                <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                <div
                  role="button"
                  tabindex="0"
                  onpointerenter={() => folderChar.type === 'normal' && scheduleCharacterChatPrefetch(folderChar.index)}
                  onpointerleave={() => folderChar.type === 'normal' && cancelCharacterChatPrefetch(folderChar.index)}
                  onpointerdown={() => folderChar.type === 'normal' && void prefetchCharacterChat(folderChar.index)}
                  onclick={() => {
                    if(suppressNextClick) return
                    if(folderChar.type === 'normal') changeChar(folderChar.index, { reseter: botSwitchReseter })
                    else void promptActivateCharacter(folderChar.chaId, { reseter: botSwitchReseter })
                  }}
                  onkeydown={(e) => {
                    if(e.key !== 'Enter') return
                    if(folderChar.type === 'normal') changeChar(folderChar.index, { reseter: botSwitchReseter })
                    else void promptActivateCharacter(folderChar.chaId, { reseter: botSwitchReseter })
                  }}
                >
                  {#if folderChar.type === 'archived'}
                    <div class="relative grayscale opacity-60 archived-character-muted">
                      <SidebarAvatar
                        src={folderChar.img ? () => getCharThumbnail(folderChar.img, "plain") : ""}
                        size="56"
                        rounded={IconRounded}
                        name={`${folderChar.name} (${language.deactivatedBadge})`}
                        chaId={folderChar.chaId}
                        sourceBadge={folderChar.sourceBadge}
                        sourceRecorded={folderChar.sourceRecorded}
                        oncontextmenu={(e) => { void editArchivedSidebarCharacter(folderChar.chaId, e) }}
                      />
                      <div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55" class:rounded-md={!IconRounded} class:rounded-full={IconRounded}>
                        <ArchiveIcon size={20} class="text-white/90" />
                      </div>
                    </div>
                  {:else}
                    <SidebarAvatar
                      src={folderChar.img ? () => getCharThumbnail(folderChar.img, "plain") : ""}
                      size="56"
                      rounded={IconRounded}
                      name={folderChar.name}
                      favorite={folderChar.favorite}
                      titleColor={listTitleColor(DBState.db.characters[folderChar.index]?.titleColor, shownMissingAssetCount(DBState.db.characters[folderChar.index]?.sourceInfo) > 0)}
                      missingAssets={shownMissingAssetCount(DBState.db.characters[folderChar.index]?.sourceInfo) > 0}
                      missingAssetCount={shownMissingAssetCount(DBState.db.characters[folderChar.index]?.sourceInfo) || 0}
                      moduleLink={characterModuleLink(DBState.db.characters[folderChar.index])}
                      realmRecoveryAvailable={isRealmAssetRecoveryAvailable(DBState.db.characters[folderChar.index])}
                      chaId={DBState.db.characters[folderChar.index]?.chaId}
                      sourceBadge={folderChar.sourceBadge}
                      sourceRecorded={folderChar.sourceRecorded}
                      oncontextmenu={(e) => { void editSidebarCharacter(folderChar.index, e) }}
                    />
                  {/if}
                </div>
              </div>
              <div
                class="h-4 min-h-4 w-full"
                role="listitem"
                data-spacer-index={item.char.system === undefined ? sourceFolderIndex + 1 : undefined}
                data-spacer-folder={item.char.system === undefined ? item.char.id : undefined}
                ondragover={(e) => {
                  if(item.char.system !== undefined || !getCurrentSidebarDrag(e)) return
                  e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
                  e.currentTarget.classList.add('bg-green-500')
                }}
                ondragleave={(e) => e.currentTarget.classList.remove('bg-green-500')}
                ondrop={(e) => {
                  const drag = getCurrentSidebarDrag(e)
                  if(!drag) return
                  e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('bg-green-500')
                  try { inserter(drag, { kind: 'folder', folderId: item.char.id, index: sourceFolderIndex + 1 }) } finally { clearCurrentDrag() }
                }}
              ></div>
            {/each}
            {@render railNestedFolders(item.char.id, true, item.char.folder.length)}
            {#if railFolderMembers(item.char).length < item.char.folder.length}
              {@render railFolderMoreButton(item.char)}
            {/if}
          </div>
        {/if}
        <div class="h-4 min-h-4 w-full" role="listitem" data-spacer-index={item.sourceOrder + 1} ondragover={(e) => {
          if(!getCurrentSidebarDrag(e)) return
          e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
          e.currentTarget.classList.add('bg-green-500')
        }} ondragleave={(e) => e.currentTarget.classList.remove('bg-green-500')} ondrop={(e) => {
          const drag = getCurrentSidebarDrag(e)
          if(!drag) return
          e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('bg-green-500')
          try { inserter(drag, { kind: 'root', index: item.sourceOrder + 1 }) } finally { clearCurrentDrag() }
        }}></div>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet splitCharacterRow(block: splitCatalogBlock)}
  {#if block.type === 'control'}
    <div class="flex w-full flex-col items-center">
      {#if block.position === 'top'}
        <div
          class="h-4 min-h-4 w-full"
          role="listitem"
          data-spacer-index="0"
          ondragover={(e) => {
            if(!getCurrentSidebarDrag(e)) return
            e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
            e.currentTarget.classList.add('bg-green-500')
          }}
          ondragleave={(e) => e.currentTarget.classList.remove('bg-green-500')}
          ondrop={(e) => {
            const drag = getCurrentSidebarDrag(e)
            if(!drag) return
            e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('bg-green-500')
            try { inserter(drag, { kind: 'root', index: 0 }) } finally { clearCurrentDrag() }
          }}
        ></div>
      {:else}
        {@render addCharacterButton('bottom')}
      {/if}
    </div>
  {:else}
    <div class="flex w-full flex-col items-center">
      <div
        class="group relative flex items-center px-2"
        role="listitem"
        data-drag-kind={block.char.type === 'normal' ? 'character' : undefined}
        data-drag-id={block.char.type === 'normal' ? block.char.id : undefined}
        draggable={!isTouchDevice && block.char.type === 'normal' ? "true" : undefined}
        ondragstart={!isTouchDevice && block.drag ? (e) => avatarDragStart(block.drag!, e) : undefined}
        ondragend={!isTouchDevice && block.char.type === 'normal' ? clearCurrentDrag : undefined}
        ondragover={!isTouchDevice && block.char.type === 'normal' ? avatarDragOver : undefined}
        ondrop={!isTouchDevice && block.drag ? (e) => avatarDrop(block.drag!, e) : undefined}
        ontouchstart={touchDragEnabled && block.drag ? (e) => onTouchDragStart(block.drag!, e) : undefined}
      >
        <SidebarIndicator isActive={block.char.type === 'normal' && shownCharIndex === block.char.index && sideBarMode !== 1}/>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div
          role="button"
          tabindex="0"
          onpointerenter={() => block.char.type === 'normal' && scheduleCharacterChatPrefetch(block.char.index)}
          onpointerleave={() => block.char.type === 'normal' && cancelCharacterChatPrefetch(block.char.index)}
          onpointerdown={() => block.char.type === 'normal' && void prefetchCharacterChat(block.char.index)}
          onclick={() => {
            if(suppressNextClick) return
            if(block.char.type === 'normal') changeChar(block.char.index, { reseter: botSwitchReseter })
            else void promptActivateCharacter(block.char.chaId, { reseter: botSwitchReseter })
          }}
          onkeydown={(e) => {
            if(e.key !== 'Enter') return
            if(block.char.type === 'normal') changeChar(block.char.index, { reseter: botSwitchReseter })
            else void promptActivateCharacter(block.char.chaId, { reseter: botSwitchReseter })
          }}
        >
          {#if block.char.type === 'archived'}
            <div class="relative grayscale opacity-60 archived-character-muted">
              <SidebarAvatar
                src={block.char.img ? () => getCharThumbnail(block.char.img, "plain") : ""}
                size="56"
                rounded={IconRounded}
                name={`${block.char.name} (${language.deactivatedBadge})`}
                chaId={block.char.chaId}
                sourceBadge={block.char.sourceBadge}
                sourceRecorded={block.char.sourceRecorded}
                oncontextmenu={(e) => { void editArchivedSidebarCharacter((block.char as sortTypeArchived).chaId, e) }}
              />
              <div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55" class:rounded-md={!IconRounded} class:rounded-full={IconRounded}>
                <ArchiveIcon size={20} class="text-white/90" />
              </div>
            </div>
          {:else}
            {@const normalChar = block.char as sortTypeNormal}
            <SidebarAvatar
              src={normalChar.img ? () => getCharThumbnail(normalChar.img, "plain") : ""}
              size="56"
              rounded={IconRounded}
              name={normalChar.name}
              favorite={normalChar.favorite}
              titleColor={listTitleColor(DBState.db.characters[normalChar.index]?.titleColor, shownMissingAssetCount(DBState.db.characters[normalChar.index]?.sourceInfo) > 0)}
              missingAssets={shownMissingAssetCount(DBState.db.characters[normalChar.index]?.sourceInfo) > 0}
              missingAssetCount={shownMissingAssetCount(DBState.db.characters[normalChar.index]?.sourceInfo) || 0}
              moduleLink={characterModuleLink(DBState.db.characters[normalChar.index])}
              realmRecoveryAvailable={isRealmAssetRecoveryAvailable(DBState.db.characters[normalChar.index])}
              chaId={DBState.db.characters[normalChar.index]?.chaId}
              sourceBadge={normalChar.sourceBadge}
              sourceRecorded={normalChar.sourceRecorded}
              oncontextmenu={(e) => { void editSidebarCharacter(normalChar.index, e) }}
            />
          {/if}
        </div>
      </div>
      <div
        class="h-4 min-h-4 w-full"
        role="listitem"
        data-spacer-index={block.sourceOrder + 1}
        ondragover={(e) => {
          if(!getCurrentSidebarDrag(e)) return
          e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
          e.currentTarget.classList.add('bg-green-500')
        }}
        ondragleave={(e) => e.currentTarget.classList.remove('bg-green-500')}
        ondrop={(e) => {
          const drag = getCurrentSidebarDrag(e)
          if(!drag) return
          e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('bg-green-500')
          try { inserter(drag, { kind: 'root', index: block.sourceOrder + 1 }) } finally { clearCurrentDrag() }
        }}
      ></div>
    </div>
  {/if}
{/snippet}

{#if part !== 'panel'}
{#if DBState.db.menuSideBar}
<div
  bind:this={railRoot}
  data-pane-rail={pane}
  onpointerdowncapture={takePaneSelection}
  onfocusincapture={takePaneSelection}
  class="h-full w-20 min-w-20 flex-col items-center bg-bgcolor text-textcolor shadow-lg relative rs-sidebar"
  class:editMode
  class:risu-sub-sidebar={$sideBarClosing && !pane}
  class:risu-sub-sidebar-close={$sideBarClosing && !pane}
  class:hidden={hidden}
  class:flex={!hidden}
>
<button
  class="flex items-center justify-center py-2 flex-col gap-1 w-full mt-4"
  class:text-textcolor2={!(
    $selectedCharID < 0 &&
    $PlaygroundStore === 0 &&
    !$settingsOpen
  )}
  onclick={() => {
    reseter();
    deselectCharacter()
    sendActivePaneHome()
    PlaygroundStore.set(0)
    OpenRealmStore.set(false)
  }}
>
  <HomeIcon />
  <span class="text-xs">{language.home}</span>
</button>
<button
  class="flex items-center justify-center py-2 flex-col gap-1 w-full"
  class:text-textcolor2={!$settingsOpen}
  onclick={() => {
    if ($settingsOpen) {
      reseter();
      settingsOpen.set(false);
    } else {
      reseter();
      settingsOpen.set(true);
    }
  }}
>
  <Settings />
  <span class="text-xs">{language.settings}</span>
</button>
<button
  class="flex items-center justify-center py-2 flex-col gap-1 w-full"
  class:text-textcolor2={!(
    $selectedCharID >= 0
  )}
  onclick={() => {
    reseter();
    openCharacterManager.set(true);
  }}
>
  <User2Icon />
  <span class="text-xs">{language.character}</span>
</button>
<button
  class="flex items-center justify-center py-2 flex-col gap-1 w-full"
  class:text-textcolor2={!splitShownOpen}
  class:text-primary={splitShownOpen}
  aria-pressed={splitShownOpen}
  aria-label={splitShownOpen ? SPLIT_CLOSE_LABEL : SPLIT_OPEN_LABEL}
  title={splitShownOpen ? SPLIT_CLOSE_LABEL : SPLIT_OPEN_LABEL}
  onclick={pressSplitButton}
>
  {#if splitShownOpen}<PanelRightCloseIcon />{:else}<Columns2 />{/if}
  <span class="text-xs">{splitShownOpen ? '분할 닫기' : '분할'}</span>
</button>
</div>
{:else}
<!-- A pane's overlay (narrow split) lies outside its chat screen: touching
     its bot list hands that pane the selection, so a bot opens there. -->
<div
  bind:this={railRoot}
  data-pane-rail={pane}
  onpointerdowncapture={takePaneSelection}
  onfocusincapture={takePaneSelection}
  class="h-full flex-col items-center bg-bgcolor text-textcolor shadow-lg relative rs-sidebar"
  class:w-40={splitCatalogMode && botListShown}
  class:min-w-40={splitCatalogMode && botListShown}
  class:w-20={!splitCatalogMode || !botListShown}
  class:min-w-20={!splitCatalogMode || !botListShown}
  class:max-xs:hidden={$leftBarCollapsed}
  class:editMode
  class:risu-sub-sidebar={$sideBarClosing && !pane}
  class:risu-sub-sidebar-close={$sideBarClosing && !pane}
  class:hidden={hidden}
  class:flex={!hidden}
>
  {#if !DBState.db.hamburgerButtonBottom}
  <button
    class="flex h-8 min-h-8 w-14 min-w-14 cursor-pointer text-white mt-2 items-center justify-center rounded-md bg-textcolor2 transition-colors hover:bg-primary"
    class:max-xs:hidden={$leftBarCollapsed}
    aria-label="사이드바 메뉴"
    onclick={() => {
      menuMode = 1 - menuMode;
    }}><ListIcon />
  </button>
  <!-- PocketRisu: no "<<" collapse button on narrow screens (the user found it
       unneeded, 2026-10-01); the expand button below stays for a collapsed bar. -->
  <div class="mt-2 border-b border-b-selected w-full relative text-white" class:max-xs:hidden={$leftBarCollapsed}>
    {#if menuMode === 1}
      <div class="absolute w-20 min-w-20 flex border-b-selected border-b bg-bgcolor flex-col items-center pt-2 rounded-b-md z-30 pb-2 max-h-[calc(100dvh-4rem)] overflow-x-hidden overflow-y-auto hamburger-menu">
        <BarIcon
        onClick={() => {
          if ($settingsOpen) {
            reseter();
            settingsOpen.set(false);
          } else {
            reseter();
            settingsOpen.set(true);
          }
        }}><Settings /></BarIcon
      >
      {@render reloadMenuButton()}
      <div class="mt-2"></div>
      <BarIcon
        onClick={() => {
          reseter();
          deselectCharacter()
          sendActivePaneHome()
          PlaygroundStore.set(0)
          OpenRealmStore.set(false)
        }}><HomeIcon /></BarIcon>
      <div class="mt-2"></div>
      <BarIcon
        ariaLabel={splitShownOpen ? SPLIT_CLOSE_LABEL : SPLIT_OPEN_LABEL}
        title={splitShownOpen ? SPLIT_CLOSE_LABEL : SPLIT_OPEN_LABEL}
        pressed={splitShownOpen}
        onClick={pressSplitButton}
      >{#if splitShownOpen}<PanelRightCloseIcon />{:else}<Columns2 />{/if}</BarIcon>
      <div class="mt-2"></div>
      <BarIcon
        onClick={() => {
          reseter();
          openLegacyGrid();
        }}><LayoutGridIcon /></BarIcon
      >
      {#if additionalHamburgerMenu.length > 0}
        <div class="mt-2 h-px w-10 bg-selected shrink-0"></div>
        {#each additionalHamburgerMenu as menu}
          <div class="mt-2"></div>
          <BarIcon
            onClick={() => {
              reseter();
              menu.callback();
            }}>
              <PluginDefinedIcon ico={menu} />
            </BarIcon
          >
        {/each}
      {/if}
    </div>
    {/if}
  </div>
  {/if}
  <div class="mx-1 mb-1 flex w-[calc(100%_-_0.5rem)] shrink-0 items-center gap-1 rounded-md border border-selected bg-darkbg px-1.5"
    class:max-xs:hidden={$leftBarCollapsed}>
    {#if catalogSearch}
      <button
        type="button"
        class="-ml-0.5 shrink-0 rounded p-0.5 text-textcolor2 transition-colors hover:bg-red-500/15 hover:text-red-500 active:bg-red-500/25 active:text-red-500 focus-visible:text-red-500"
        aria-label="검색어 지우기"
        title="검색어 지우기"
        onmousedown={keepCatalogSearchFocus}
        onclick={() => { catalogSearch = '' }}
      ><XIcon size={13}/></button>
    {:else}
      <button
        type="button"
        class="-ml-0.5 shrink-0 rounded p-0.5 text-textcolor2 risu-interactive-accent"
        aria-label="캐릭터 검색"
        title="캐릭터 검색"
        onmousedown={keepCatalogSearchFocus}
        onclick={() => catalogSearchInput?.focus()}
      ><SearchIcon size={13}/></button>
    {/if}
    <input
      bind:this={catalogSearchInput}
      bind:value={catalogSearch}
      aria-label="캐릭터 검색"
      placeholder={splitCatalogMode ? language.search : ''}
      class="min-w-0 grow bg-transparent py-1 text-xs text-textcolor outline-none"
    />
    <button
      type="button"
      class="shrink-0 rounded p-0.5 text-textcolor2 risu-interactive-accent"
      aria-label={language.characterManager}
      title={language.characterManager}
      onclick={() => {
        reseter()
        openCharacterManager.set(true)
      }}
    ><LayoutGridIcon size={14}/></button>
  </div>
  <!-- These controls stay above the scrolling bot list on phones and in both split rails. -->
  <div class="flex w-20 shrink-0 flex-col items-center py-1" class:max-xs:hidden={$leftBarCollapsed}>
    {@render addCharacterButton('top')}
    <button
      type="button"
      class="mt-2 flex h-8 min-h-8 w-14 min-w-14 cursor-pointer items-center justify-center rounded-md border border-borderc text-textcolor transition-colors hover:border-primary hover:text-primary"
      aria-label={botListShown ? '봇 목록 접기' : '봇 목록 펼치기'}
      title={botListShown ? '봇 목록 접기' : '봇 목록 펼치기'}
      aria-expanded={botListShown}
      onpointerdown={botListPointerDown}
      onpointermove={botListPointerMove}
      onpointerleave={clearBotListPress}
      onpointerup={clearBotListPress}
      onpointercancel={clearBotListPress}
      oncontextmenu={botListContextMenu}
      onclick={() => {
        if (Date.now() < suppressBotListClickUntil) { suppressBotListClickUntil = 0; return }
        setRailBotListShown(railPane, !botListShown)
      }}
    >{#if botListShown}<ChevronUpIcon size={18} />{:else}<ChevronDownIcon size={18} />{/if}</button>
  </div>
  <!-- Keep the virtual scroller mounted and measured so reopening restores its position. -->
  <div class="flex grow min-h-0 w-full" class:max-xs:hidden={$leftBarCollapsed} class:invisible={!botListShown} class:pointer-events-none={!botListShown} class:overflow-hidden={!botListShown} aria-hidden={!botListShown} use:touchDragContainer>
  {#if splitCatalogMode}
    {@render splitFolderColumn()}
    <MeasuredVirtualList
      items={splitCharacterBlocks}
      estimatedItemHeight={76}
      overscan={5}
      smallListThreshold={36}
      className="character-list h-full w-20 min-w-20 pr-0"
      ariaLabel="폴더 밖 개별 캐릭터"
      key={(block) => block.type === 'control'
        ? `split-control-${block.position}`
        : block.char.type === 'normal'
          ? `split-character-root-${DBState.db.characters[block.char.index]?.chaId ?? block.sourceOrder}`
          : `split-archived-root-${block.char.chaId}`}
    >
      {#snippet children(block)}
        {@render splitCharacterRow(block)}
      {/snippet}
    </MeasuredVirtualList>
  {:else}
  <MeasuredVirtualList
    items={sidebarCatalogBlocks}
    estimatedItemHeight={76}
    overscan={5}
    smallListThreshold={36}
    className="character-list h-full w-full pr-0"
    ariaLabel="Characters"
    scrollToIndex={sidebarScrollIndex}
    scrollRequestKey={sidebarScrollRequest}
      key={(block) => block.type === 'control'
        ? `control-${block.position}`
        : block.char.type === 'folder'
          ? `folder-${block.char.id}`
          : block.char.type === 'normal'
            ? `character-${DBState.db.characters[block.char.index]?.chaId ?? block.index}`
            : `archived-${block.char.chaId}`}
  >
    {#snippet children(block)}
    {#if block.type === 'control'}
      <div class="flex w-full flex-col items-center">
      {#if block.position === 'top'}
    <div class="h-4 min-h-4 w-14" role="listitem" data-spacer-index="0" ondragover={(e) => {
      if(!getCurrentSidebarDrag(e)){ return }
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      e.currentTarget.classList.add('bg-green-500')
    }} ondragleave={(e) => {
      e.currentTarget.classList.remove('bg-green-500')
    }} ondrop={(e) => {
      const drag = getCurrentSidebarDrag(e)
      if(!drag){ return }
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.classList.remove('bg-green-500')
      try {
        inserter(drag,{kind:'root',index:0})
      } finally {
        clearCurrentDrag()
      }
    }} ondragenter={preventAll}></div>
      {:else}
        {@render addCharacterButton('bottom')}
      {/if}
      </div>
    {:else}
      {@const char = block.char}
      {@const ind = block.index}
      <div class="flex w-full flex-col items-center">
      <div class="group relative flex items-center px-2"
        role="listitem"
        data-drag-kind={char.type === 'normal' ? 'character' : char.type === 'folder' && !char.system ? 'folder' : undefined}
        data-drag-id={char.type === 'normal' || (char.type === 'folder' && !char.system) ? char.id : undefined}
        draggable={!isTouchDevice && railDraggable(char) ? "true" : undefined}
        ondragstart={!isTouchDevice && railDraggable(char) ? (e) => {avatarDragStart(sidebarDragItem(char), e)} : undefined}
        ondragend={!isTouchDevice && railDraggable(char) ? clearCurrentDrag : undefined}
        ondragover={!isTouchDevice && railDraggable(char) ? avatarDragOver : undefined}
        ondrop={!isTouchDevice && railDraggable(char) ? (e) => {avatarDrop(sidebarDragItem(char), e)} : undefined}
        ondragenter={!isTouchDevice && railDraggable(char) ? preventAll : undefined}
        ontouchstart={touchDragEnabled && railDraggable(char) ? (e) => {onTouchDragStart(sidebarDragItem(char), e)} : undefined}
      >
        <SidebarIndicator
          isActive={char.type === 'normal' && shownCharIndex === char.index && sideBarMode !== 1}
        />
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div
            role="button" tabindex="0"
            onpointerenter={() => char.type === "normal" && scheduleCharacterChatPrefetch(char.index)}
            onpointerleave={() => char.type === "normal" && cancelCharacterChatPrefetch(char.index)}
            onpointerdown={() => char.type === "normal" && void prefetchCharacterChat(char.index)}
            onfocus={() => char.type === "normal" && scheduleCharacterChatPrefetch(char.index)}
            onblur={() => char.type === "normal" && cancelCharacterChatPrefetch(char.index)}
            onclick={() => {
              if(suppressNextClick) return
              if(char.type === "normal"){
                changeChar(char.index, { reseter: botSwitchReseter });
              } else if(char.type === "archived"){
                void promptActivateCharacter(char.chaId, { reseter: botSwitchReseter });
              }
            }}
            onkeydown={(e) => {
              if (e.key === "Enter") {
                if(char.type === "normal"){
                  changeChar(char.index, { reseter: botSwitchReseter });
                } else if(char.type === "archived"){
                  void promptActivateCharacter(char.chaId, { reseter: botSwitchReseter });
                }
              }
            }}
          >
          {#if char.type === 'normal'}
            <SidebarAvatar 
              src={char.img ? () => getCharThumbnail(char.img, "plain") : ""}
              size="56" 
              rounded={IconRounded} 
              name={char.name}
              favorite={char.favorite}
              titleColor={listTitleColor(DBState.db.characters[char.index]?.titleColor, shownMissingAssetCount(DBState.db.characters[char.index]?.sourceInfo) > 0)}
              missingAssets={shownMissingAssetCount(DBState.db.characters[char.index]?.sourceInfo) > 0}
              missingAssetCount={shownMissingAssetCount(DBState.db.characters[char.index]?.sourceInfo) || 0}
              moduleLink={characterModuleLink(DBState.db.characters[char.index])}
              realmRecoveryAvailable={isRealmAssetRecoveryAvailable(DBState.db.characters[char.index])}
              chaId={DBState.db.characters[char.index]?.chaId}
              sourceBadge={char.sourceBadge}
              sourceRecorded={char.sourceRecorded}
              oncontextmenu={(e) => { void editSidebarCharacter(char.index, e) }}
            />
          {:else if char.type === 'archived'}
            <div class="relative grayscale opacity-60 archived-character-muted">
              <SidebarAvatar
                src={char.img ? () => getCharThumbnail(char.img, "plain") : ""}
                size="56"
                rounded={IconRounded}
                name={`${char.name} (${language.deactivatedBadge})`}
                chaId={char.chaId}
                sourceBadge={char.sourceBadge}
                sourceRecorded={char.sourceRecorded}
                oncontextmenu={(e) => { void editArchivedSidebarCharacter(char.chaId, e) }}
              />
              <div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55" class:rounded-md={!IconRounded} class:rounded-full={IconRounded}>
                <ArchiveIcon size={20} class="text-white/90" />
              </div>
            </div>
          {:else if char.type === "folder"}
            {#key char.color}
            {#key char.name}
              <SidebarAvatar src="slot" size="56" rounded={IconRounded} folderShape folderOpen={railFolderOpen(char)} newInside={railFolderHasNew(char)} name={char.name} color={char.color} favorite={char.favorite} moduleLink={char.link ? 'linked' : null} count={railFolderCounts.get(char.id) ?? char.folder.length} backgroundimg={char.display === 'image' && char.img ? () => getCharThumbnail(char.img, "plain") : ""}
              oncontextmenu={char.system ? undefined : (e) => openSidebarFolderSettings(char.id, e)}
              onClick={() => {
                if(suppressNextClick) return
                if(char.type !== 'folder'){
                  return
                }
                if(openFolders.includes(char.id)){
                  openFolders.splice(openFolders.indexOf(char.id), 1)
                }
                else{
                  openFolders.push(char.id)
                }
                openFolders = openFolders
              }}>
                {@const CustomIcon = folderIconComponent(char.icon)}
                {#if char.system !== undefined}
                  {@render deactivatedFolderGlyph(char.system)}
                {:else if char.display === 'name'}
                  <div class="h-full w-full flex justify-center items-center">
                    {#if char.link}<Link2Icon size={12} strokeWidth={2.5} class="mr-0.5 shrink-0 text-emerald-400" />{/if}<span class="hyphens-auto truncate font-bold">{char.name}</span>
                  </div>
                {:else if char.display === 'icon' && CustomIcon}
                  <CustomIcon />
                {:else if openFolders.includes(char.id)}
                  <FolderOpenIcon />
                {:else}
                  <FolderIcon />
                {/if}
              </SidebarAvatar>
            {/key}
            {/key}
          {/if}
        </div>
      </div>
      {#if char.type === 'folder' && railFolderOpen(char)}
        {#key char.color}
        <div class="p-1 flex flex-col items-center py-1 mt-1 rounded-lg relative">
          <div class="absolute top-0 left-1 border border-selected w-full h-full rounded-lg z-0 {
            char.color === 'red' ? 'bg-red-700/20' :
            char.color === 'yellow' ? 'bg-yellow-700/20' :
            char.color === 'green' ? 'bg-green-700/20' :
            char.color === 'blue' ? 'bg-blue-700/20' :
            char.color === 'indigo' ? 'bg-indigo-700/20' :
            char.color === 'purple' ? 'bg-purple-700/20' :
            char.color === 'pink' ? 'bg-pink-700/20' :
            'bg-textcolor/5'
          }" style={openFolderFrameStyle(char.color)}></div>
          <div class="h-4 min-h-4 w-14 relative z-10" role="listitem" data-spacer-index={char.system === undefined ? "0" : undefined} data-spacer-folder={char.system === undefined ? char.id : undefined} ondragover={(e) => {
            if(char.type === 'folder' && char.system !== undefined){ return }
            if(!getCurrentSidebarDrag(e)){ return }
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = 'move'
            e.currentTarget.classList.add('bg-green-500')
          }} ondragleave={(e) => {
            e.currentTarget.classList.remove('bg-green-500')
          }} ondrop={(e) => {
            const drag = getCurrentSidebarDrag(e)
            if(!drag){ return }
            e.preventDefault()
            e.stopPropagation()
            e.currentTarget.classList.remove('bg-green-500')
            try {
              if(char.type === 'folder'){
                inserter(drag,{kind:'folder',folderId:char.id,index:0})
              }
            } finally {
              clearCurrentDrag()
            }
          }} ondragenter={preventAll}></div>
          {#each railFolderMembers(char) as char2, ind}
              {@const sourceFolderIndex = char2.folderIndex ?? ind}
              {@render railNestedFolders(char.id, false, ind)}
              <div class="sidebar-folder-character group relative flex items-center px-2 z-10"
              role="listitem"
              data-drag-kind={char2.type === 'normal' ? 'character' : undefined}
              data-drag-id={char2.type === 'normal' ? char2.id : undefined}
              draggable={!isTouchDevice && char2.type === 'normal' ? "true" : undefined}
              ondragstart={!isTouchDevice && char2.type === 'normal' ? (e) => {avatarDragStart({kind:'character', id:char2.id}, e)} : undefined}
              ondragend={!isTouchDevice && char2.type === 'normal' ? clearCurrentDrag : undefined}
              ondragover={!isTouchDevice && char2.type === 'normal' ? avatarDragOver : undefined}
              ondrop={!isTouchDevice && char2.type === 'normal' ? (e) => {avatarDrop({kind:'character', id:char2.id}, e)} : undefined}
              ondragenter={!isTouchDevice && char2.type === 'normal' ? preventAll : undefined}
              ontouchstart={touchDragEnabled && char2.type === 'normal' ? (e) => {onTouchDragStart({kind:'character', id:char2.id}, e)} : undefined}
            >
              <SidebarIndicator
                isActive={char2.type === 'normal' && shownCharIndex === char2.index && sideBarMode !== 1}
              />
              <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
              <div
                  role="button" tabindex="0"
                  onpointerenter={() => char2.type === "normal" && scheduleCharacterChatPrefetch(char2.index)}
                  onpointerleave={() => char2.type === "normal" && cancelCharacterChatPrefetch(char2.index)}
                  onpointerdown={() => char2.type === "normal" && void prefetchCharacterChat(char2.index)}
                  onfocus={() => char2.type === "normal" && scheduleCharacterChatPrefetch(char2.index)}
                  onblur={() => char2.type === "normal" && cancelCharacterChatPrefetch(char2.index)}
                  onclick={() => {
                    if(suppressNextClick) return
                    if(char2.type === "normal"){
                      changeChar(char2.index, { reseter: botSwitchReseter });
                    } else if(char2.type === "archived"){
                      void promptActivateCharacter(char2.chaId, { reseter: botSwitchReseter });
                    }
                  }}
                  onkeydown={(e) => {
                    if (e.key === "Enter") {
                      if(char2.type === "normal"){
                        changeChar(char2.index, { reseter: botSwitchReseter });
                      } else if(char2.type === "archived"){
                        void promptActivateCharacter(char2.chaId, { reseter: botSwitchReseter });
                      }
                    }
                  }}
                >
                {#if char2.type === 'archived'}
                  <div class="relative grayscale opacity-60 archived-character-muted">
                    <SidebarAvatar
                      src={char2.img ? () => getCharThumbnail(char2.img, "plain") : ""}
                      size="56"
                      rounded={IconRounded}
                      name={`${char2.name} (${language.deactivatedBadge})`}
                      chaId={char2.chaId}
                      sourceBadge={char2.sourceBadge}
                      sourceRecorded={char2.sourceRecorded}
                      oncontextmenu={(e) => { void editArchivedSidebarCharacter(char2.chaId, e) }}
                    />
                    <div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55" class:rounded-md={!IconRounded} class:rounded-full={IconRounded}>
                      <ArchiveIcon size={20} class="text-white/90" />
                    </div>
                  </div>
                {:else}
                  <SidebarAvatar
                    src={char2.img ? () => getCharThumbnail(char2.img, "plain") : ""}
                    size="56"
                    rounded={IconRounded}
                    name={char2.name}
                    favorite={char2.favorite}
                    titleColor={listTitleColor(DBState.db.characters[char2.index]?.titleColor, shownMissingAssetCount(DBState.db.characters[char2.index]?.sourceInfo) > 0)}
                    missingAssets={shownMissingAssetCount(DBState.db.characters[char2.index]?.sourceInfo) > 0}
                    missingAssetCount={shownMissingAssetCount(DBState.db.characters[char2.index]?.sourceInfo) || 0}
                    moduleLink={characterModuleLink(DBState.db.characters[char2.index])}
                    realmRecoveryAvailable={isRealmAssetRecoveryAvailable(DBState.db.characters[char2.index])}
                    chaId={DBState.db.characters[char2.index]?.chaId}
                    sourceBadge={char2.sourceBadge}
                    sourceRecorded={char2.sourceRecorded}
                    oncontextmenu={(e) => { void editSidebarCharacter(char2.index, e) }}
                  />
                {/if}
              </div>
            </div>
            <div class="h-4 min-h-4 w-14 relative z-20" role="listitem" data-spacer-index={char.system === undefined ? sourceFolderIndex+1 : undefined} data-spacer-folder={char.system === undefined ? char.id : undefined} ondragover={(e) => {
              if(char.type === 'folder' && char.system !== undefined){ return }
              if(!getCurrentSidebarDrag(e)){ return }
              e.preventDefault()
              e.stopPropagation()
              e.dataTransfer.dropEffect = 'move'
              e.currentTarget.classList.add('bg-green-500')
            }} ondragleave={(e) => {
              e.currentTarget.classList.remove('bg-green-500')
            }} ondrop={(e) => {
              const drag = getCurrentSidebarDrag(e)
              if(!drag){ return }
              e.preventDefault()
              e.stopPropagation()
              e.currentTarget.classList.remove('bg-green-500')
              try {
                if(char.type === 'folder'){
                  inserter(drag,{kind:'folder',folderId:char.id,index:sourceFolderIndex+1})
                }
              } finally {
                clearCurrentDrag()
              }
            }} ondragenter={preventAll}></div>
          {/each}
          {@render railNestedFolders(char.id, false, char.folder.length)}
          {#if railFolderMembers(char).length < char.folder.length}
            {@render railFolderMoreButton(char)}
          {/if}
        </div>
        {/key}
      {/if}
      <div class="h-4 min-h-4 w-14" role="listitem" data-spacer-index={ind+1} ondragover={((e) => {
        if(!getCurrentSidebarDrag(e)){ return }
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        e.currentTarget.classList.add('bg-green-500')
      })} ondragleave={(e) => {
        e.currentTarget.classList.remove('bg-green-500')
      }} ondrop={(e) => {
        const drag = getCurrentSidebarDrag(e)
        if(!drag){ return }
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.classList.remove('bg-green-500')
        try {
          inserter(drag,{kind:'root',index:ind+1})
        } finally {
          clearCurrentDrag()
        }
      }} ondragenter={preventAll}></div>
      </div>
    {/if}
    {/snippet}
  </MeasuredVirtualList>
  {/if}
  </div>
  {#if DBState.db.hamburgerButtonBottom}
  <div class="border-t border-t-selected w-full relative text-white" class:max-xs:hidden={$leftBarCollapsed}>
    {#if menuMode === 1}
      <div class="absolute bottom-full w-20 min-w-20 flex border-t-selected border-t bg-bgcolor flex-col items-center pt-2 rounded-t-md z-30 pb-2 max-h-[calc(100dvh-4rem)] overflow-x-hidden overflow-y-auto hamburger-menu">
        <BarIcon
        onClick={() => {
          if ($settingsOpen) {
            reseter();
            settingsOpen.set(false);
          } else {
            reseter();
            settingsOpen.set(true);
          }
        }}><Settings /></BarIcon
      >
      {@render reloadMenuButton()}
      <div class="mt-2"></div>
      <BarIcon
        onClick={() => {
          reseter();
          deselectCharacter()
          sendActivePaneHome()
          PlaygroundStore.set(0)
          OpenRealmStore.set(false)
        }}><HomeIcon /></BarIcon>
      <div class="mt-2"></div>
      <BarIcon
        ariaLabel={splitShownOpen ? SPLIT_CLOSE_LABEL : SPLIT_OPEN_LABEL}
        title={splitShownOpen ? SPLIT_CLOSE_LABEL : SPLIT_OPEN_LABEL}
        pressed={splitShownOpen}
        onClick={pressSplitButton}
      >{#if splitShownOpen}<PanelRightCloseIcon />{:else}<Columns2 />{/if}</BarIcon>
      <div class="mt-2"></div>
      <BarIcon
        onClick={() => {
          reseter();
          openLegacyGrid();
        }}><LayoutGridIcon /></BarIcon
      >
      {#if additionalHamburgerMenu.length > 0}
        <div class="mt-2 h-px w-10 bg-selected shrink-0"></div>
        {#each additionalHamburgerMenu as menu}
          <div class="mt-2"></div>
          <BarIcon
            onClick={() => {
              reseter();
              menu.callback();
            }}>
              <PluginDefinedIcon ico={menu} />
            </BarIcon
          >
        {/each}
      {/if}
    </div>
    {/if}
  </div>
  <!-- PocketRisu: no "<<" collapse button here either (see the top variant). -->
  <button
    class="flex h-8 min-h-8 w-14 min-w-14 cursor-pointer text-white mb-2 mt-2 items-center justify-center rounded-md bg-textcolor2 transition-colors hover:bg-primary"
    class:max-xs:hidden={$leftBarCollapsed}
    aria-label="사이드바 메뉴"
    onclick={() => {
      menuMode = 1 - menuMode;
    }}><ListIcon />
  </button>
  {/if}
</div>
{/if}
{/if}
{#if part !== 'rail'}
<div
  data-pane-panel={pane}
  onpointerdowncapture={takePaneSelection}
  onfocusincapture={takePaneSelection}
  class="setting-area h-full max-xs:relative flex-col overflow-x-hidden bg-darkbg py-6 text-textcolor max-h-full"
  class:overflow-y-auto={!quickSettingsVisible}
  class:overflow-y-hidden={quickSettingsVisible}
  class:risu-sidebar={!$sideBarClosing && !pane}
  class:w-96={!pane && $sideBarSize === 0}
  class:w-110={!pane && $sideBarSize === 1}
  class:w-124={!pane && $sideBarSize === 2}
  class:w-138={!pane && $sideBarSize === 3}
  class:risu-sidebar-close={$sideBarClosing && !pane}
  class:min-w-96={!pane && !$DynamicGUI && $sideBarSize === 0}
  class:min-w-110={!pane && !$DynamicGUI && $sideBarSize === 1}
  class:min-w-124={!pane && !$DynamicGUI && $sideBarSize === 2}
  class:min-w-138={!pane && !$DynamicGUI && $sideBarSize === 3}
  class:w-80={!!pane && !overlay}
  class:min-w-80={!!pane && !overlay}
  class:pane-overlay-panel={overlay}
  style:--pane-overlay-rail={overlay ? `${paneOverlayRailRem(splitCatalogMode, !!DBState.db.menuSideBar, botListShown)}rem` : undefined}
  class:px-2={$DynamicGUI}
  class:px-4={!$DynamicGUI}
  class:dynamic-sidebar={$DynamicGUI}
  class:hidden={hidden}
  class:flex={!hidden}
  onanimationend={() => {
    if($sideBarClosing){
      $sideBarClosing = false
      sideBarStore.set(false)
    }
  }}
>
  <button
    class="flex w-full justify-end text-textcolor"
    onclick={async () => {
      if($sideBarClosing){
        return
      }
      if (closePane()) return
      $sideBarClosing = true;
    }}
  >
    <!-- <button class="border-none bg-transparent p-0 text-textcolor"><X /></button> -->
  </button>
  {#if $leftBarCollapsed}
    <button
      class="hidden max-xs:flex absolute top-3 left-0 h-12 w-12 border-r border-b border-t border-borderc rounded-r-md bg-darkbg hover:border-neutral-200 transition-colors items-center justify-center text-textcolor opacity-50 hover:opacity-90 z-20"
      aria-label="Expand sidebar"
      onclick={() => leftBarCollapsed.set(false)}
    >
      <ArrowRight />
    </button>
  {/if}
  {#if sideBarMode === 0}
    <!-- Keep the primary sidebar destinations stable on the recent-chat home,
         selected-character views, and the module panel alike. Previously the
         home hid this row until Modules was opened, which made navigation
         appear as a one-off module-only control. -->
    <div class="w-full h-8 min-h-8 border-l border-b border-r border-selected relative bottom-6 rounded-b-md flex">
      <button
        type="button"
        onclick={openChatTab}
        class="grow border-r border-r-selected rounded-bl-md"
        class:text-textcolor2={panelTab === 'module' || panelTab === 'character' || devTool}
        aria-pressed={panelTab === 'chat' && !devTool}
      >{language.Chat}</button>
      <button
        type="button"
        onclick={openCharacterTab}
        class="grow border-r border-r-selected"
        class:text-textcolor2={panelTab !== 'character' || devTool}
        aria-pressed={panelTab === 'character' && !devTool}
      >{language.character}</button>
      <button
        type="button"
        onclick={openModuleTab}
        data-module-drop
        title={moduleDropArmed ? language.botToModuleDrop : undefined}
        ondragenter={moduleTabDragOver}
        ondragover={moduleTabDragOver}
        ondragleave={() => { moduleDropHover = false }}
        ondrop={moduleTabDrop}
        class={"grow rounded-br-md transition-colors" + (moduleDropLit ? " bg-green-500/30 ring-2 ring-inset ring-green-400" : moduleDropArmed ? " ring-1 ring-inset ring-green-400/60" : "")}
        class:text-textcolor2={panelTab !== 'module' || (hasEditableCharacter && QuickSettings.index !== 2)}
        aria-pressed={panelTab === 'module' && (!hasEditableCharacter || QuickSettings.index === 2)}
      >{language.module}</button>
      {#if DBState.db.enableDevTools}
        <button
          type="button"
          onclick={() => {
            QuickSettings.open = false
            devTool = true
          }}
          class="border-l border-l-selected rounded-br-md px-1"
          class:text-textcolor2={!devTool || panelTab === 'module'}
          aria-label="Developer tools"
          aria-pressed={devTool && panelTab !== 'module'}
        >
          <WrenchIcon size={18} />
        </button>
      {/if}
    </div>
    {#if panelTab === 'module'}
      <LazyComponent loader={loadQuickSettings} />
    {:else if view.characterIndex < 0 || ($settingsOpen && !pane)}
      <span class="block text-base font-semibold text-textcolor mt-2">{language.recentChatsTitle}</span>
      {#if DBState.db.nodeOnlyHideRecentChats}
        <!-- list hidden by user preference -->
      {:else if recentChars.length === 0}
        <span class="block text-sm text-textcolor2 mt-2">{language.noRecentChatsDesc}</span>
      {:else}
        <div class="flex flex-col gap-1.5 mt-2">
          {#each recentChars.slice(0, recentVisible) as rc (rc.index)}
            <button
              type="button"
              class="group flex items-center gap-2.5 rounded-md border border-borderc/10 bg-darkbg p-2 text-left transition-colors hover:border-borderc/30 hover:bg-selected/50"
              onpointerenter={() => scheduleCharacterChatPrefetch(rc.index)}
              onpointerleave={() => cancelCharacterChatPrefetch(rc.index)}
              onpointerdown={() => void prefetchCharacterChat(rc.index)}
              onfocus={() => scheduleCharacterChatPrefetch(rc.index)}
              onblur={() => cancelCharacterChatPrefetch(rc.index)}
              onclick={() => changeChar(rc.index, { reseter: botSwitchReseter })}
            >
              <div class="shrink-0">
                <SidebarAvatar
                  src={rc.image ? () => getCharThumbnail(rc.image, "plain") : ""}
                  size="36"
                  rounded={IconRounded}
                  name={rc.name}
                  favorite={rc.favorite}
                  titleColor={listTitleColor(DBState.db.characters[rc.index]?.titleColor, shownMissingAssetCount(DBState.db.characters[rc.index]?.sourceInfo) > 0)}
                  missingAssets={shownMissingAssetCount(DBState.db.characters[rc.index]?.sourceInfo) > 0}
                  missingAssetCount={shownMissingAssetCount(DBState.db.characters[rc.index]?.sourceInfo) || 0}
                  moduleLink={characterModuleLink(DBState.db.characters[rc.index])}
                  realmRecoveryAvailable={isRealmAssetRecoveryAvailable(DBState.db.characters[rc.index])}
                  chaId={DBState.db.characters[rc.index]?.chaId}
                  sourceBadge={rc.sourceBadge}
                  sourceRecorded={rc.sourceRecorded}
                />
              </div>
              <div class="flex-1 min-w-0">
                <div class="text-sm font-semibold text-textcolor leading-tight truncate" style:color={listTitleColor(DBState.db.characters[rc.index]?.titleColor, shownMissingAssetCount(DBState.db.characters[rc.index]?.sourceInfo) > 0)}>{#if hasNewMark(DBState.db.characters[rc.index])}<NewMark class="mr-1" />{/if}{rc.name || "Unnamed"}</div>
                <div class="text-xs text-textcolor2 leading-tight truncate">{makeAgoText(rc.lastInteraction)}</div>
              </div>
            </button>
          {/each}
          {#if recentVisible < recentChars.length}
            <button
              type="button"
              class="w-full rounded-md border border-borderc/10 bg-darkbg p-2 text-center text-sm text-textcolor2 transition-colors hover:border-borderc/30 hover:bg-selected/50 hover:text-textcolor"
              onclick={() => recentVisible += 10}
            >
              {language.loadMore}
            </button>
          {/if}
        </div>
      {/if}
    {:else if view.character?.chaId === '§playground'}
      <LazyComponent loader={loadSideChatList} props={{ chara: view.character }} />
    {:else}
      {#if devTool}
        <LazyComponent loader={loadDevTool} />
      {:else if panelTab === 'character'}
        <LazyComponent loader={loadCharConfig} />
      {:else}
        <LazyComponent loader={loadSideChatList} props={{ chara: view.character }} />
      {/if}
    {/if}
  {/if}
</div>
{/if}

{#if part === 'all' && $DynamicGUI}
    <div role="button" tabindex="0" class="grow h-full min-w-12"
      data-pane-overlay-strip={overlay ? '' : undefined}
      class:max-xs:!min-w-8={!$leftBarCollapsed}
      class:max-xs:!min-w-6={$leftBarCollapsed}
      class:hidden={hidden} onclick={() => {
      if (closePane()) return
      if($sideBarClosing){
        return
      }
      $sideBarClosing = true;
    }}
      onkeydown={(e)=>{
        if(e.key === 'Enter'){
            e.currentTarget.click()
        }
      }}
      class:sidebar-dark-animation={!$sideBarClosing || !!pane}
      class:sidebar-dark-close-animation={$sideBarClosing && !pane}>
      {#if isEmbeddedRisuPane || $splitChatOpen}
        <!-- Narrow panes of a split (the right one always; both on a phone
             such as an unfolded Fold) overlay their sidebar on the chat;
             they get the same ← close button as a docked sidebar (the
             user's request, 2026-10-17). -->
        <button type="button" aria-label={language.close ?? 'Close'} title={language.close ?? 'Close'}
          class="mt-3 h-12 w-12 border-b border-t border-transparent bg-darkbg hover:border-neutral-200 transition-colors flex items-center justify-center text-textcolor"
          class:border-r={!overlayFromEnd}
          class:rounded-r-md={!overlayFromEnd}
          class:border-l={overlayFromEnd}
          class:rounded-l-md={overlayFromEnd}
          class:ml-auto={overlayFromEnd}
          onclick={(event) => {
            event.stopPropagation()
            if (closePane()) return
            if (!$sideBarClosing) $sideBarClosing = true
          }}>{#if overlayFromEnd}<ArrowRight />{:else}<ArrowLeft />{/if}</button>
      {/if}
    </div>

{/if}

<style>
  .editMode {
    min-width: 6rem;
  }
  /* Over a narrow pane: as wide as the app's sidebar when the pane has room,
     else what is left beside the bot list (5rem, two columns 10rem) and the
     strip that closes it (3rem); it gives way before the strip does. */
  .pane-overlay-panel {
    width: min(24rem, calc(100% - var(--pane-overlay-rail, 5rem) - 3rem));
    min-width: 0;
    flex-shrink: 1;
  }
  @keyframes sidebar-transition {
    from {
      width: 0rem;
    }
    to {
      width: var(--sidebar-size);
    }
  }
  @keyframes sidebar-transition-close {
    from {
      width: var(--sidebar-size);
      right:0rem;
    }
    to {
      width: 0rem;
      right: 10rem;
    }
  }
  @keyframes sidebar-transition-non-dynamic {
    from {
      width: 0rem;
      min-width: 0rem;
    }
    to {
      width: var(--sidebar-size);
      min-width: var(--sidebar-size);
    }
  }
  @keyframes sidebar-transition-close-non-dynamic {
    from {
      width: var(--sidebar-size);
      min-width: var(--sidebar-size);
      right:0rem;
    }
    to {
      width: 0rem;
      min-width: 0rem;
      right:3rem;
    }
  }
  @keyframes sub-sidebar-transition {
    from {
      width: 0rem;
      min-width: 0rem;
    }
    to {
      width: 5rem;
      min-width: 5rem;
    }
  }
  @keyframes sub-sidebar-transition-close {
    from {
      width: 5rem;
      min-width: 5rem;
      max-width: 5rem;
      right:0rem;

    }
    to {
      width: 0rem;
      min-width: 0rem;
      max-width: 0rem;
      right: 10rem;
    }
  }
  @keyframes sidebar-dark-animation{
    from {
      background-color: rgba(0,0,0,0) !important;
    }
    to {
      background-color: rgba(0,0,0,0.5) !important;
    }
  }
  @keyframes sidebar-dark-closing-animation{
    from {
      background-color: rgba(0,0,0,0.5) !important;
    }
    to {
      background-color: rgba(0,0,0,0) !important;
    }
  }

  .risu-sidebar:not(.dynamic-sidebar) {
    animation-name: sidebar-transition-non-dynamic;
    animation-duration: var(--risu-animation-speed);
  }
  .risu-sidebar-close:not(.dynamic-sidebar) {
    animation-name: sidebar-transition-close-non-dynamic;
    animation-duration: var(--risu-animation-speed);
    position: relative;
  }
  .risu-sidebar.dynamic-sidebar {
    animation-name: sidebar-transition;
    animation-duration: var(--risu-animation-speed);
  }
  .risu-sidebar-close.dynamic-sidebar {
    animation-name: sidebar-transition-close;
    animation-duration: var(--risu-animation-speed);
    position: relative;
    right: 3rem;
  }


  .risu-sub-sidebar {
    animation-name: sub-sidebar-transition;
    animation-duration: var(--risu-animation-speed);
  }
  .risu-sub-sidebar-close {
    animation-name: sub-sidebar-transition-close;
    animation-duration: var(--risu-animation-speed);
    position: relative;
  }
  .sidebar-dark-animation{
    animation-name: sidebar-dark-transition;
    animation-duration: var(--risu-animation-speed);
    background-color: rgba(0,0,0,0.5)
  }
  .sidebar-dark-close-animation{
    animation-name: sidebar-dark-closing-transition;
    animation-duration: var(--risu-animation-speed);
    background-color: rgba(0,0,0,0)
  }
  .hamburger-menu {
    scrollbar-width: none;
    overscroll-behavior: none;
  }
  .hamburger-menu::-webkit-scrollbar {
    display: none;
  }
  :global(.character-list) {
    scrollbar-width: none;
  }
  :global(.character-list::-webkit-scrollbar) {
    display: none;
  }
  .sidebar-folder-character {
    content-visibility: auto;
    contain-intrinsic-size: 56px 56px;
  }
</style>
