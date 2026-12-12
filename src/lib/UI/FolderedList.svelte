<script lang="ts">
    // Management list with collapsible folders. Items and folders are both
    // reorderable via Sortable (same pattern as SideChatList's chat folders:
    // one Sortable container per folder sharing a group, plus one for the
    // folder wrappers). Every drag action also has a menu equivalent so touch
    // users are never stuck.
    //
    // The parent owns the data. After any drag/menu action this component
    // reports the full new item order + folder membership via `onItemsChange`
    // and the folder array via `onFoldersChange`.
    import type { Snippet } from "svelte";
    import { ChevronDownIcon, ChevronRightIcon, EllipsisVerticalIcon, FolderIcon, FolderInputIcon, FolderOutputIcon, FolderPlusIcon, PaletteIcon, StarIcon } from "@lucide/svelte";
    import { menuTriggerClick, menuTriggerProps, sortableFilter } from "src/ts/gui/holdDrag";
    import { isStrayTouch, touchPressMove, touchPressStart } from "src/ts/gui/touchTap";
    import type { MoveEvent, SortableEvent } from "sortablejs";
    import { v4 as uuidv4 } from "uuid";
    import { language } from "src/lang";
    import { matchesCatalogText } from "src/ts/gui/catalogSearch";
    import { alertConfirm, alertInput, alertSelect } from "src/ts/alert";
    import { folderDepth, folderTree, foldersMatchingByName, groupByFolder, isFolderCollapsed, shownInside } from "src/ts/folders";
    import { interleaveModuleCatalogGroups } from "src/ts/process/moduleSort";
    import type { PromptPresetFolder } from "src/ts/storage/database.svelte";
    import ShSearchInput from "./GUI/ShSearchInput.svelte";
    import ShSortableList from "./GUI/ShSortableList.svelte";
    import ShButton from "./GUI/ShButton.svelte";
    import ShDropdownMenu from "./GUI/ShDropdownMenu.svelte";
    import ShDropdownMenuTrigger from "./GUI/ShDropdownMenuTrigger.svelte";
    import ShDropdownMenuContent from "./GUI/ShDropdownMenuContent.svelte";
    import ShDropdownMenuItem from "./GUI/ShDropdownMenuItem.svelte";
    import ShDropdownMenuSeparator from "./GUI/ShDropdownMenuSeparator.svelte";
    import ShContextMenu from "./GUI/ShContextMenu.svelte";

    export interface FolderedItemPlacement {
        /** Index into the parent's current item array. */
        index: number
        folderId: string | undefined
    }

    interface Props {
        folders: PromptPresetFolder[];
        /** One entry per item, parallel to the parent's item array. */
        itemFolderIds: (string | undefined)[];
        /** Text used for the search filter, parallel to the item array. */
        itemSearchTexts: string[];
        selectedIndex?: number;
        searchPlaceholder?: string;
        /** Optional bindable search state. Parents that temporarily unmount the
         *  list (for example while an editor is open) can keep the query alive. */
        searchQuery?: string;
        /** localStorage key for remembering collapsed folders on this device. */
        storageKey?: string;
        /** Opt-in: saved IDs are expanded exceptions instead of collapsed ones. */
        defaultCollapsed?: boolean;
        newFoldersFirst?: boolean;
        /** How many folders deep the user can nest folders (1: folders in
         *  top-level folders only). The module list goes deeper, as the bot
         *  list does (the user's request, 2026-10-17). */
        maxFolderDepth?: number;
        /** Render items without a folder as ordinary root rows instead of a
         *  synthetic "Uncategorized" folder card. The root remains a drop
         *  target so items can still be dragged out of real folders. */
        rootItemsStandalone?: boolean;
        /** Render the root drop zone before real folders. Useful for a recent
         *  sort where the newest standalone item must be the absolute first row. */
        rootItemsFirst?: boolean;
        /** Keep standalone rows and folders in their item-recency order. */
        interleaveItems?: boolean;
        /** Promote one concrete top-level entry without moving every item of
         *  the same kind as a block. These are display-only indexes/IDs. */
        promotedItemIndex?: number;
        promotedFolderId?: string;
        /** Items outside folders that hold the top with the favorite folders (interleaveItems). */
        favoriteItemIndexes?: ReadonlySet<number>;
        /** Items on now: they, or the folder they are in, come right under the favorites (interleaveItems). */
        activeItemIndexes?: ReadonlySet<number>;
        /** Disable drag reordering while the parent is showing a derived sort. */
        reorderDisabled?: boolean;
        folderTitleColor?: (folder: PromptPresetFolder, indexes: number[]) => string | undefined;
        onFolderColor?: (folder: PromptPresetFolder) => void;
        onFolderFavorite?: (folder: PromptPresetFolder) => void;
        showFolderDelete?: boolean;
        showMenuCancel?: boolean;
        folderRenameLabel?: string;
        onSelect: (index: number) => void;
        /** `fromDrop`: the placements are the rows as a drop left them on screen, top to bottom. */
        onItemsChange: (placements: FolderedItemPlacement[], fromDrop?: boolean) => void;
        onFoldersChange: (folders: PromptPresetFolder[]) => void;
        /** Optional per-item menu actions. Rendered only when provided. */
        onDuplicate?: (index: number) => void;
        onExport?: (index: number) => void;
        onDelete?: (index: number) => void;
        itemContent: Snippet<[number]>;
        /** Optional inline panel rendered under items for which `isExpanded` returns true.
         *  Unlike itemContent it sits outside the click/hover header, so it can hold inputs. */
        itemPanel?: Snippet<[number]>;
        isExpanded?: (index: number) => boolean;
        /** Extra menu entries per item, rendered before the destructive ones. */
        itemMenu?: Snippet<[number]>;
        /** Toolbar content shown top-left, opposite the "new folder" button. */
        actions?: Snippet;
        /** Optional toolbar controls immediately after the new-folder button. */
        folderToolbarActions?: Snippet;
        /** Optional controls beside the search field; wrap when space is limited. */
        searchActions?: Snippet;
        /** Optional secondary toolbar row, kept separate from create/import actions. */
        subActions?: Snippet;
        /** Show filtered and total item counts inside the search field. */
        showItemCount?: boolean;
        /** Optional controls rendered in a folder header before its count/menu. */
        folderActions?: Snippet<[PromptPresetFolder, number[], number[]]>;
        /** Replaces a folder header's item count, given the shown rows at every depth. */
        folderCount?: Snippet<[PromptPresetFolder, number[]]>;
        /** Optional status rendered before the folder title. */
        folderLeadingActions?: Snippet<[PromptPresetFolder, number[]]>;
        /** Extra entries in a folder's ⋮ menu, given the folder's item indexes. */
        folderMenuItems?: Snippet<[PromptPresetFolder, number[]]>;
        /** A right-click (long press on touch) on a row opens its ⋮ menu's entries there. */
        rowContextMenu?: boolean;
        /** False: holding a row (touch long press, left-button hold) opens no menu; right-click still does. */
        rowHoldMenu?: boolean;
    }

    let {
        folders,
        itemFolderIds,
        itemSearchTexts,
        selectedIndex = -1,
        searchPlaceholder = language.search,
        searchQuery = $bindable(''),
        storageKey,
        defaultCollapsed = false,
        newFoldersFirst = false,
        rootItemsStandalone = false,
        rootItemsFirst = false,
        interleaveItems = false,
        promotedItemIndex = -1,
        promotedFolderId = '',
        favoriteItemIndexes = new Set<number>(),
        activeItemIndexes = new Set<number>(),
        reorderDisabled = false,
        folderTitleColor = () => undefined,
        onFolderColor,
        onFolderFavorite,
        showFolderDelete = true,
        showMenuCancel = false,
        folderRenameLabel = language.renameFolder,
        onSelect,
        onItemsChange,
        onFoldersChange,
        onDuplicate,
        onExport,
        onDelete,
        itemContent,
        itemPanel,
        isExpanded = () => false,
        itemMenu,
        actions,
        folderToolbarActions,
        searchActions,
        subActions,
        showItemCount = false,
        folderActions,
        folderCount,
        folderLeadingActions,
        folderMenuItems,
        rowContextMenu = false,
        rowHoldMenu = true,
        maxFolderDepth = 1,
    }: Props = $props();

    let rootEl: HTMLDivElement = $state();
    let collapsed = $state<Set<string>>(loadCollapsed());

    const groups = $derived(groupByFolder(itemFolderIds, folders));
    const query = $derived(searchQuery.trim());
    // Dragging while a search filter hides rows would reorder against an
    // incomplete DOM, so drag is disabled during search (menus still work).
    const dragDisabled = $derived(query.length > 0 || reorderDisabled);

    function matches(index: number) {
        return matchesCatalogText(itemSearchTexts[index], query);
    }

    // A folder whose name matches shows everything in it, with the folders
    // shown inside it (the user's request, 2026-11-08: searching 히로인 on the
    // module list found nothing though a folder has that name).
    const folderNameMatchIds = $derived(query ? foldersMatchingByName(folders, query) : new Set<string>());

    // Filtering only the item rows left unrelated folder headers on screen and
    // also mounted every hidden result. Build a display-only view instead;
    // `groups` remains the complete source of truth for drag/menu operations.
    const filteredGroups = $derived(groups.map((group) => ({
        ...group,
        indexes: query && !(group.folder && folderNameMatchIds.has(group.folder.id)) ? group.indexes.filter(matches) : group.indexes,
    })));
    // A folder may be shown inside another (nodeOnlyParentFolderId, display
    // only, as on the bot list; as deep as maxFolderDepth lets the user nest):
    // it renders under its parent, after the parent's own items, and never at
    // the top level.
    function parentOf(folder: PromptPresetFolder | undefined): string | undefined {
        return shownInside(folder, folders);
    }
    const childGroupsByParent = $derived.by(() => {
        const byParent = new Map<string, typeof filteredGroups>();
        for (const group of filteredGroups) {
            const parentId = parentOf(group.folder);
            if (!parentId) continue;
            byParent.set(parentId, [...(byParent.get(parentId) ?? []), group]);
        }
        return byParent;
    });
    // A search keeps a folder while it or a folder inside it (any depth) has a match.
    function groupHasMatches(group: (typeof filteredGroups)[number], seen = new Set<string>()): boolean {
        if (group.indexes.length > 0) return true;
        const id = group.folder?.id;
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return (childGroupsByParent.get(id) ?? []).some((child) => groupHasMatches(child, seen));
    }
    /** The items in the folders shown inside `group`, at any depth (they place it in the interleaved list). */
    function nestedIndexesOf(group: (typeof filteredGroups)[number], seen = new Set<string>()): number[] {
        const id = group.folder?.id;
        if (!id || seen.has(id)) return [];
        seen.add(id);
        return (childGroupsByParent.get(id) ?? []).flatMap((child) => [...child.indexes, ...nestedIndexesOf(child, seen)]);
    }
    /** Items in a folder and in the folders inside it, at any depth. */
    function groupItemCount(group: (typeof filteredGroups)[number], seen = new Set<string>()): number {
        const id = group.folder?.id;
        if (!id || seen.has(id)) return group.indexes.length;
        seen.add(id);
        return group.indexes.length + (childGroupsByParent.get(id) ?? []).reduce((count, child) => count + groupItemCount(child, seen), 0);
    }
    const displayGroups = $derived(filteredGroups.filter((group) => !parentOf(group.folder)
        && (!query || groupHasMatches(group))));
    const rootIndexes = $derived(displayGroups.find((group) => !group.folder)?.indexes ?? []);
    const promotedRootIndex = $derived(rootIndexes.includes(promotedItemIndex) ? promotedItemIndex : -1);
    const promotedFolderGroup = $derived(displayGroups.find((group) => group.folder?.id === promotedFolderId));
    const remainingRootIndexes = $derived(rootIndexes.filter((index) => index !== promotedRootIndex));
    const remainingFolderGroups = $derived(displayGroups.filter((group) => group.folder?.id !== promotedFolderGroup?.folder?.id && !!group.folder));
    const interleavedBlocks = $derived(interleaveItems
        ? interleaveModuleCatalogGroups(displayGroups.map((group) => group.folder ? { ...group, nestedIndexes: nestedIndexesOf(group) } : group), promotedRootIndex, promotedFolderId, favoriteItemIndexes, activeItemIndexes)
        : []);
    const displayItemCount = $derived(filteredGroups.reduce((count, group) => count + group.indexes.length, 0));

    function loadCollapsed(): Set<string> {
        if (!storageKey) return new Set();
        try {
            const raw = localStorage.getItem(storageKey);
            const value: unknown = raw ? JSON.parse(raw) : [];
            return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);
        } catch {
            return new Set();
        }
    }

    function toggleCollapsed(folderId: string) {
        if (query) return;
        const next = new Set(collapsed);
        if (next.has(folderId)) next.delete(folderId);
        else next.add(folderId);
        collapsed = next;
        if (storageKey) {
            try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch {}
        }
    }

    /** Current placements as rendered in the DOM (source of truth right after a drop). */
    function placementsFromDom(): FolderedItemPlacement[] {
        // Every item once, in page order, in the folder nearest to it. A folder
        // dragged over single items can land inside their list (the item lists
        // take it), and reading container by container then counted its items
        // twice, so the drop was not saved (the user's report, 2026-11-07).
        return Array.from(rootEl.querySelectorAll<HTMLElement>('[data-folder-container] [data-sortable-key]')).map(item => ({
            index: Number(item.dataset.sortableKey),
            folderId: item.closest<HTMLElement>('[data-folder-container]')?.dataset.folderContainer || undefined,
        }));
    }

    /** Current placements from data (for menu-driven edits). */
    function placementsFromData(): FolderedItemPlacement[] {
        return groups.flatMap(group => group.indexes.map(index => ({ index, folderId: group.folder?.id })));
    }

    function onItemDrop(_orderedKeys: string[], _event: SortableEvent) {
        onItemsChange(placementsFromDom(), true);
    }

    // NESTED-FOLDER-DRAG (2026-11-23): while a folder is dragged, the folders it
    // may go into (and its own parent) take it; only those show an empty drop
    // box under their rows, which otherwise takes no room under every folder.
    let dropParents = $state<Set<string> | null>(null);
    function startFolderDrag(key: string) {
        const moved = folders.find(folder => folder.id === key);
        if (!moved) return;
        const parentId = parentOf(moved);
        dropParents = new Set([...nestTargets(moved).map(folder => folder.id), ...(parentId ? [parentId] : [])]);
    }
    function endFolderDrag() {
        dropParents = null;
    }
    function folderDropAllowed(event: MoveEvent) {
        if (event.related?.className?.includes?.('no-sort')) return false;
        const parentId = (event.to as HTMLElement).dataset.sortableContainerKey;
        return !parentId || !dropParents || dropParents.has(parentId);
    }

    function onFolderDrop(orderedIds: string[], event: SortableEvent) {
        // NESTED-FOLDER-DRAG (2026-11-23): each child list shares the folder
        // group, but only a valid destination may change its parent or order.
        const movedId = (event.item as HTMLElement).dataset.folderKey;
        const moved = folders.find(folder => folder.id === movedId);
        const destination = event.to as HTMLElement;
        const destinationParentId = destination.dataset.sortableContainerKey || undefined;
        if (moved && (parentOf(moved) || destinationParentId)) {
            const sourceParentId = parentOf(moved);
            if (moved.nodeOnlyLinkFolder || moved.nodeOnlyPresetFolder || moved.nodeOnlyFavoritesFolder || inLinkFolder(moved)) return;
            if (destinationParentId && sourceParentId !== destinationParentId
                && !nestTargets(moved).some(folder => folder.id === destinationParentId)) return;
            const parent = destinationParentId ? folders.find(folder => folder.id === destinationParentId) : undefined;
            if (destinationParentId && !parent) return;
            const changed = destinationParentId === sourceParentId ? moved : destinationParentId
                ? { ...moved, nodeOnlyParentFolderId: destinationParentId } : withoutParent(moved);
            const next = folders.filter(folder => folder.id !== moved.id);
            const siblingIds = Array.from(destination.children).filter((child): child is HTMLElement => child instanceof HTMLElement)
                .map(child => child.dataset.folderKey).filter((id): id is string => !!id && id !== moved.id);
            const nextElement = (event.item as HTMLElement).nextElementSibling as HTMLElement | null;
            const nextId = nextElement?.dataset.folderKey;
            const before = nextId && siblingIds.includes(nextId) ? next.findIndex(folder => folder.id === nextId) : -1;
            const last = siblingIds.length ? next.findIndex(folder => folder.id === siblingIds[siblingIds.length - 1]) : -1;
            const at = before >= 0 ? before : last >= 0 ? last + 1 : parent ? next.findIndex(folder => folder.id === parent.id) + 1 : next.length;
            next.splice(at, 0, changed);
            const placed = interleaveItems ? placementsFromDom() : null;
            onFoldersChange(next);
            if (placed) onItemsChange(placed, true);
            return;
        }
        // In the interleaved list a folder is placed among single items too:
        // read where it landed before the folder change re-renders the list.
        const placed = interleaveItems ? placementsFromDom() : null;
        // There the folders' order is the page's too: one dropped among single
        // items is not in the folder list's own order.
        const shownIds = interleaveItems
            ? Array.from(rootEl.querySelectorAll<HTMLElement>('[data-folder-key]:not([data-nested-folder])')).map(element => element.dataset.folderKey ?? '')
            : orderedIds;
        const byId = new Map(folders.map(folder => [folder.id, folder]));
        const ordered = shownIds.map(id => byId.get(id)).filter((folder): folder is PromptPresetFolder => !!folder);
        // Folders shown inside another are not in the dragged list: keep them.
        const rest = folders.filter(folder => !shownIds.includes(folder.id));
        onFoldersChange([...ordered, ...rest]);
        if (placed) onItemsChange(placed, true);
    }

    async function createFolder() {
        const name = (await alertInput(language.folderNameInput))?.trim();
        if (!name) return;
        const id = uuidv4();
        onFoldersChange(newFoldersFirst ? [{ id, name }, ...folders] : [...folders, { id, name }]);
    }

    async function renameFolder(folder: PromptPresetFolder) {
        const name = (await alertInput(language.folderNameInput, [], folder.name))?.trim();
        if (!name || name === folder.name) return;
        onFoldersChange(folders.map(f => f.id === folder.id ? { ...f, name } : f));
    }

    function withoutParent(folder: PromptPresetFolder): PromptPresetFolder {
        const { nodeOnlyParentFolderId: _parent, ...rest } = folder;
        return rest;
    }

    async function deleteFolder(folder: PromptPresetFolder) {
        if (!await alertConfirm(language.folderDeleteKeepItems)) return;
        onItemsChange(placementsFromData().map(p => p.folderId === folder.id ? { ...p, folderId: undefined } : p));
        // The folders shown inside it take its place (in its parent, or at the top).
        const parentId = parentOf(folder);
        onFoldersChange(folders.filter(f => f.id !== folder.id).map(f => f.nodeOnlyParentFolderId !== folder.id ? f
            : parentId ? { ...f, nodeOnlyParentFolderId: parentId } : withoutParent(f)));
    }

    // Up/down move a folder among the folders shown beside it (the top level,
    // or the same parent); in `folders` the two trade places.
    function folderSiblings(folder: PromptPresetFolder) {
        const parentId = parentOf(folder);
        return folders.filter(f => parentOf(f) === parentId);
    }

    function moveFolder(folder: PromptPresetFolder, delta: -1 | 1) {
        if (!canMoveFolder(folder, delta)) return;
        const siblings = folderSiblings(folder);
        const neighbor = siblings[siblings.findIndex(f => f.id === folder.id) + delta];
        const from = folders.findIndex(f => f.id === folder.id);
        const to = folders.findIndex(f => f.id === neighbor.id);
        const next = [...folders];
        next[from] = neighbor;
        next[to] = folder;
        onFoldersChange(next);
    }

    function canMoveFolder(folder: PromptPresetFolder, delta: -1 | 1) {
        const siblings = folderSiblings(folder);
        const from = siblings.findIndex(f => f.id === folder.id);
        const neighbor = siblings[from + delta];
        return from >= 0 && !!neighbor && (!onFolderFavorite || !!folder.favorite === !!neighbor.favorite);
    }

    // Folders in folders (the user's request, 2026-10-09), maxFolderDepth deep.
    // [링크] gathers its folders itself, so it takes none from the user and
    // the ones in it stay there. The ★ folder of modules holds modules only.
    function inLinkFolder(folder: PromptPresetFolder) {
        const parentId = parentOf(folder);
        return !!parentId && !!folders.find(f => f.id === parentId)?.nodeOnlyLinkFolder;
    }

    function canHoldFolders(folder: PromptPresetFolder) {
        return !folder.nodeOnlyLinkFolder && !folder.nodeOnlyFavoritesFolder && folderDepth(folder, folders) < maxFolderDepth;
    }

    /** The folders shown inside `folder`, at any depth. */
    function descendantsOf(folder: PromptPresetFolder): Set<string> {
        const found = new Set<string>();
        const stack = [folder.id];
        while (stack.length > 0) {
            const id = stack.pop()!;
            for (const f of folders) {
                if (!found.has(f.id) && parentOf(f) === id) { found.add(f.id); stack.push(f.id); }
            }
        }
        return found;
    }

    /** How many levels of folders `folder` holds below it (0: none). */
    function heightOf(folder: PromptPresetFolder): number {
        const below = descendantsOf(folder);
        const base = folderDepth(folder, folders);
        let height = 0;
        for (const f of folders) if (below.has(f.id)) height = Math.max(height, folderDepth(f, folders) - base);
        return height;
    }

    /** Folders `folder` can be moved inside: not itself or its own, and within maxFolderDepth with what it holds. */
    function nestTargets(folder: PromptPresetFolder) {
        if (folder.nodeOnlyLinkFolder || folder.nodeOnlyFavoritesFolder || inLinkFolder(folder)) return [];
        const parentId = parentOf(folder);
        const below = descendantsOf(folder);
        const height = heightOf(folder);
        return folders.filter(f => f.id !== folder.id && f.id !== parentId && !below.has(f.id)
            && canHoldFolders(f) && folderDepth(f, folders) + 1 + height <= maxFolderDepth);
    }

    async function createSubfolder(parent: PromptPresetFolder) {
        const name = (await alertInput(language.folderNameInput))?.trim();
        if (!name) return;
        // After the parent's last folder (its first with newFoldersFirst).
        const below = descendantsOf(parent);
        const family = folders.map((f, i) => (f.id === parent.id || below.has(f.id) ? i : -1)).filter(i => i >= 0);
        const at = (newFoldersFirst ? family[0] : family[family.length - 1]) + 1;
        const next = [...folders];
        next.splice(at, 0, { id: uuidv4(), name, nodeOnlyParentFolderId: parent.id });
        onFoldersChange(next);
        if (isFolderCollapsed(parent.id, collapsed, defaultCollapsed)) toggleCollapsed(parent.id);
    }

    async function moveFolderInto(folder: PromptPresetFolder) {
        const targets = nestTargets(folder);
        if (targets.length === 0) return;
        const sel = parseInt(await alertSelect([...targets.map(f => f.name), language.cancel]));
        if (Number.isNaN(sel) || sel < 0 || sel >= targets.length) return;
        const parentId = targets[sel].id;
        onFoldersChange(folders.map(f => f.id === folder.id ? { ...f, nodeOnlyParentFolderId: parentId } : f));
    }

    /** One level up: into the parent's parent, or to the top. */
    function moveFolderOut(folder: PromptPresetFolder) {
        const parentId = parentOf(folder);
        const grandParentId = parentId ? parentOf(folders.find(f => f.id === parentId)) : undefined;
        onFoldersChange(folders.map(f => f.id !== folder.id ? f
            : grandParentId ? { ...f, nodeOnlyParentFolderId: grandParentId } : withoutParent(f)));
    }

    async function moveItemToFolder(index: number) {
        // QUESTION-TARGET-AFTER-TUCK (2026-11-25): rows carry no id here. The
        // index stands when the list did not change while the question waited;
        // after a change only a row whose text is unique is found again.
        const before = itemSearchTexts.slice();
        const targetText = before[index];
        if (targetText === undefined) return;
        // Uncategorized first, then the folders (the user's request, 2026-10-05),
        // each followed by the ones shown inside it.
        const tree = folderTree(folders);
        const options = [language.folderUncategorized, ...tree.map(({ folder, depth }) => depth ? `${'\u3000'.repeat(depth - 1)}└ ${folder.name}` : folder.name), language.cancel];
        const sel = parseInt(await alertSelect(options));
        if (Number.isNaN(sel) || sel >= options.length - 1) return;
        const folderId = sel === 0 ? undefined : tree[sel - 1].folder.id;
        const unchanged = itemSearchTexts.length === before.length && itemSearchTexts.every((text, at) => text === before[at]);
        const currentIndex = unchanged ? index : itemSearchTexts.indexOf(targetText);
        if (currentIndex < 0 || !unchanged && itemSearchTexts.lastIndexOf(targetText) !== currentIndex) return;
        if (folderId && !folders.some(folder => folder.id === folderId)) return;
        const placements = placementsFromData().filter(p => p.index !== currentIndex);
        // Append at the end of the chosen group.
        const lastInGroup = placements.map(p => p.folderId).lastIndexOf(folderId);
        placements.splice(lastInGroup + 1, 0, { index: currentIndex, folderId });
        onItemsChange(placements);
    }

    function moveItem(index: number, delta: -1 | 1) {
        const placements = placementsFromData();
        const from = placements.findIndex(p => p.index === index);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= placements.length) return;
        if (placements[to].folderId !== placements[from].folderId) return;
        const [moved] = placements.splice(from, 1);
        placements.splice(to, 0, moved);
        onItemsChange(placements);
    }
</script>

<!-- @container/folders: a narrow list (a phone's side panel) packs its folder rows tighter, below.
     The capture handlers note each touch, so a folder or a row opens only on a tap (touchTap.ts). -->
<div class="@container/folders flex flex-col gap-2" bind:this={rootEl}
    onpointerdowncapture={touchPressStart}
    onpointermovecapture={touchPressMove}>
    <!-- flex-wrap: with 3+ actions the toolbar overflowed 360px phones -->
    <div class="flex flex-wrap items-center gap-2">
        {@render actions?.()}
        <div class="grow"></div>
        <ShButton size="sm" variant="outline" onclick={createFolder}><FolderPlusIcon />{language.folderNew}</ShButton>
        {#if folderToolbarActions}
            <!-- Pushed to the right end of the line 새 폴더 sits on. -->
            <div class="ml-auto">{@render folderToolbarActions()}</div>
        {/if}
    </div>
    {#if subActions}
        <div class="flex flex-wrap items-center gap-2">
            {@render subActions()}
        </div>
    {/if}
    <div class="flex flex-wrap items-center gap-2">
        <!-- Keep 140px for search; extra controls wrap before squeezing it further. -->
        <ShSearchInput bind:value={searchQuery} placeholder={searchPlaceholder} className="grow basis-[140px] max-w-full">
            {#snippet trailing()}
                {#if showItemCount}
                    <!-- Compact counts leave typing room beside the sort controls on phones. -->
                    <span class="shrink-0 whitespace-nowrap text-xs text-textcolor2" title={language.storageShowingOf(displayItemCount, itemSearchTexts.length)}>
                        <span class="@[32rem]/folders:hidden" aria-label={language.storageShowingOf(displayItemCount, itemSearchTexts.length)}>{displayItemCount}/{itemSearchTexts.length}</span>
                        <span class="hidden @[32rem]/folders:inline">{language.storageShowingOf(displayItemCount, itemSearchTexts.length)}</span>
                    </span>
                {/if}
            {/snippet}
        </ShSearchInput>
        {@render searchActions?.()}
    </div>
    {#if query && !displayItemCount}
        <p role="status" class="text-center text-sm text-textcolor2 py-6">{language.searchNoResults}</p>
    {/if}

    <ShSortableList
        className="flex flex-col gap-2"
        disabled={dragDisabled}
        draggable="[data-folder-key]"
        dataAttribute="data-folder-key"
        options={{ group: 'foldered-list-folders', onMove: folderDropAllowed, filter: (event: Event) => !!(event.target as Element)?.closest?.('[data-nested-folder]') || !(event.target as Element)?.closest?.('[data-folder-header]') || sortableFilter(event) }}
        onReorder={onFolderDrop}
        onDragStart={startFolderDrag}
        onDragEnd={endFolderDrag}
    >
        {#if interleaveItems}
            {#each interleavedBlocks as block (block.kind === 'folder' ? `folder:${block.folderId}` : `root:${block.indexes[0]}`)}
                {#if block.kind === 'folder'}
                    {@const group = displayGroups.find((entry) => entry.folder?.id === block.folderId)}
                    {#if group}{@render folderGroup(group)}{/if}
                {:else}
                    {@render rootGroup(block.indexes)}
                {/if}
            {/each}
            {#if rootIndexes.length === 0}{@render rootGroup([])}{/if}
        {:else if promotedRootIndex !== -1}
            {@render rootGroup([promotedRootIndex])}
            {#each remainingFolderGroups as group (group.folder?.id)}
                {@render folderGroup(group)}
            {/each}
            {#if remainingRootIndexes.length > 0}
                {@render rootGroup(remainingRootIndexes)}
            {/if}
        {:else if promotedFolderGroup?.folder}
            {@render folderGroup(promotedFolderGroup)}
            {@render rootGroup(rootIndexes)}
            {#each remainingFolderGroups as group (group.folder?.id)}
                {@render folderGroup(group)}
            {/each}
        {:else}
            {#if rootItemsFirst}
                {@render rootGroup(rootIndexes)}
            {/if}
            {#each remainingFolderGroups as group (group.folder?.id)}
                {@render folderGroup(group)}
            {/each}
            {#if !rootItemsFirst}
                {@render rootGroup(rootIndexes)}
            {/if}
        {/if}
    </ShSortableList>
</div>

{#snippet folderGroup(group, nested = false)}
    {@const folder = group.folder}
    {#if folder}
        {@const isCollapsed = !query && isFolderCollapsed(folder.id, collapsed, defaultCollapsed)}
        {@const children = (childGroupsByParent.get(folder.id) ?? []).filter((child) => !query || groupHasMatches(child))}
        {@const shownIndexes = [...new Set([...group.indexes, ...nestedIndexesOf(group)])]}
        <!-- NESTED-FOLDER-DRAG (2026-11-23): the child has its own drag key; the outer list filters its press. -->
        <div data-folder-key={folder.id} data-nested-folder={nested ? folder.id : undefined} class="rounded-md border border-darkborderc bg-darkbg">
            <!-- In a list under 20rem the row icons, gaps and the name took ~155px,
                 which left a folder inside another about 10px of name ("붕." for
                 붕괴; the user's report, 2026-10-28). There the folder icon goes
                 (the chevron and the box show it is a folder), the gaps halve, and
                 a long name takes a second line instead of an ellipsis. -->
            <div data-folder-header class="flex items-center gap-2 px-2 py-2 text-textcolor cursor-pointer select-none @max-xs/folders:gap-1 @max-xs/folders:px-1"
                role="button" tabindex={query ? -1 : 0} aria-expanded={!isCollapsed} aria-disabled={!!query}
                onclick={(e) => { if (!isStrayTouch(e)) toggleCollapsed(folder.id) }}
                onkeydown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCollapsed(folder.id) } }}>
                {#if query}<span class="w-4 @max-xs/folders:hidden"></span>{:else if isCollapsed}<ChevronRightIcon size={16} class="shrink-0 text-textcolor2"/>{:else}<ChevronDownIcon size={16} class="shrink-0 text-textcolor2"/>{/if}
                <FolderIcon size={16} class="shrink-0 text-textcolor2 @max-xs/folders:hidden"/>
                {#if folder.favorite}<StarIcon size={14} class="shrink-0 text-amber-400"/>{/if}
                {@render folderLeadingActions?.(folder, group.indexes)}
                <span class="truncate grow @max-xs/folders:line-clamp-2 @max-xs/folders:whitespace-normal @max-xs/folders:break-keep @max-xs/folders:[overflow-wrap:anywhere]" style:color={folderTitleColor(folder, group.indexes)}>{folder.name}</span>
                <!-- The folder globe covers shown rows at every depth (the user's request, 2026-11-20). -->
                {@render folderActions?.(folder, group.indexes, shownIndexes)}
                {#if folderCount}{@render folderCount(folder, shownIndexes)}{:else}<span class="text-xs text-textcolor2">{groupItemCount(group)}</span>{/if}
                {@render folderMenu(folder, group.indexes)}
            </div>
            <div data-folder-container={folder.id} class:hidden={isCollapsed}>
                <!-- Touch uses a DOM fallback preview rather than the mouse's native drag image.
                     Keep it outside nested lists and CSS containing blocks while crossing folders. -->
                <ShSortableList
                    className="flex flex-col px-2 pb-2 gap-0.5 min-h-8 @max-xs/folders:px-0.5"
                    disabled={dragDisabled}
                    options={{ group: { name: 'foldered-list-items', pull: true, put: true }, emptyInsertThreshold: 32, fallbackOnBody: true }}
                    onReorder={onItemDrop}
                >
                    {#each group.indexes as index (index)}
                        {@render row(index)}
                    {:else}
                        {#if children.length === 0}<div class="no-sort text-xs text-textcolor2 text-center py-1">{language.none}</div>{/if}
                    {/each}
                </ShSortableList>
            </div>
            {#if canHoldFolders(folder) || children.length > 0}
                <!-- Outside the item container, including when empty, so child folders can be dropped here.
                     Empty, it has no height until a folder that may go in is dragged (NESTED-FOLDER-DRAG (2026-11-23)). -->
                <div class:hidden={isCollapsed}>
                    <ShSortableList
                        className={children.length > 0
                            ? 'flex flex-col gap-2 pl-4 pr-2 pb-2 @max-xs/folders:pl-1.5 @max-xs/folders:pr-1'
                            : dropParents?.has(folder.id)
                                ? 'flex flex-col min-h-8 ml-4 mr-2 mb-2 rounded-md border border-dashed border-darkborderc @max-xs/folders:ml-1.5 @max-xs/folders:mr-1'
                                : 'flex flex-col'}
                        disabled={dragDisabled || isCollapsed}
                        draggable="[data-folder-key]"
                        dataAttribute="data-folder-key"
                        containerKey={folder.id}
                        options={{ group: 'foldered-list-folders', fallbackOnBody: true, onMove: folderDropAllowed, filter: (event: Event) => {
                            const header = (event.target as Element)?.closest?.('[data-folder-header]');
                            return header?.parentElement?.parentElement?.dataset.sortableContainerKey !== folder.id || sortableFilter(event);
                        } }}
                        onReorder={onFolderDrop}
                        onDragStart={startFolderDrag}
                        onDragEnd={endFolderDrag}
                    >
                        {#each children as child (child.folder?.id)}
                            {@render folderGroup(child, true)}
                        {/each}
                    </ShSortableList>
                </div>
            {/if}
        </div>
    {/if}
{/snippet}

{#snippet rootGroup(indexes: number[])}
    {#if rootItemsStandalone && (!query || indexes.length)}
        <div data-folder-container="" aria-label="폴더 밖 항목">
            <ShSortableList
                className="flex min-h-8 flex-col gap-0.5"
                disabled={dragDisabled}
                options={{ group: { name: 'foldered-list-items', pull: true, put: true }, emptyInsertThreshold: 32, fallbackOnBody: true }}
                onReorder={onItemDrop}
            >
                {#each indexes as index (index)}
                    {@render row(index)}
                {/each}
            </ShSortableList>
        </div>
    {:else if !query || indexes.length}
        {@const isCollapsed = !query && isFolderCollapsed('', collapsed, defaultCollapsed)}
        <div class="rounded-md border border-darkborderc bg-darkbg">
            <!-- Always shown (even with no folders) so users discover that folders exist. -->
            <div class="flex items-center gap-2 px-2 py-2 text-textcolor2 cursor-pointer select-none"
                role="button" tabindex={query ? -1 : 0} aria-expanded={!isCollapsed} aria-disabled={!!query}
                onclick={(e) => { if (!isStrayTouch(e)) toggleCollapsed('') }}
                onkeydown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCollapsed('') } }}>
                {#if query}<span class="w-4 @max-xs/folders:hidden"></span>{:else if isCollapsed}<ChevronRightIcon size={16} class="shrink-0"/>{:else}<ChevronDownIcon size={16} class="shrink-0"/>{/if}
                <FolderIcon size={16} class="shrink-0"/>
                <span class="truncate grow">{language.folderUncategorized}</span>
                <span class="text-xs">{indexes.length}</span>
                <span class="shrink-0 p-1 w-6 h-6" aria-hidden="true"></span>
            </div>
            <div data-folder-container="" class:hidden={isCollapsed}>
                <ShSortableList
                    className="flex flex-col px-2 pb-2 gap-0.5 min-h-8 @max-xs/folders:px-0.5"
                    disabled={dragDisabled}
                    options={{ group: { name: 'foldered-list-items', pull: true, put: true }, emptyInsertThreshold: 32, fallbackOnBody: true }}
                    onReorder={onItemDrop}
                >
                    {#each indexes as index (index)}
                        {@render row(index)}
                    {/each}
                </ShSortableList>
            </div>
        </div>
    {/if}
{/snippet}

{#snippet row(index)}
    <div data-sortable-key={String(index)} data-sortable-no-scale>
    {#if rowContextMenu}
        <ShContextMenu holdOpens={rowHoldMenu}>
            {#snippet trigger(props)}{@render rowHeader(index, props)}{/snippet}
            {#snippet items()}{@render rowMenuItems(index)}{/snippet}
        </ShContextMenu>
    {:else}
        {@render rowHeader(index, {})}
    {/if}
    {#if itemPanel && isExpanded(index)}
        <div class="no-sort px-2 pb-2 cursor-default">
            {@render itemPanel(index)}
        </div>
    {/if}
    </div>
{/snippet}

<!-- The entries of a row's ⋮ menu (and of its right-click menu). -->
{#snippet rowMenuItems(index)}
    {@render itemMenu?.(index)}
    <ShDropdownMenuItem onSelect={() => moveItemToFolder(index)}><FolderIcon /><span>{language.folderMoveTo}</span></ShDropdownMenuItem>
    <ShDropdownMenuItem onSelect={() => moveItem(index, -1)}><span>{language.moveUp}</span></ShDropdownMenuItem>
    <ShDropdownMenuItem onSelect={() => moveItem(index, 1)}><span>{language.moveDown}</span></ShDropdownMenuItem>
    {#if onDuplicate || onExport || onDelete}
        <ShDropdownMenuSeparator />
        {#if onDuplicate}<ShDropdownMenuItem onSelect={() => onDuplicate(index)}><span>{language.personaDuplicate}</span></ShDropdownMenuItem>{/if}
        {#if onExport}<ShDropdownMenuItem onSelect={() => onExport(index)}><span>{language.export}</span></ShDropdownMenuItem>{/if}
        {#if onDelete}<ShDropdownMenuItem variant="destructive" onSelect={() => onDelete(index)}><span>{language.remove}</span></ShDropdownMenuItem>{/if}
    {/if}
    {#if showMenuCancel}<ShDropdownMenuItem><span>{language.cancel}</span></ShDropdownMenuItem>{/if}
{/snippet}

{#snippet rowHeader(index, triggerProps: Record<string, unknown>)}
    <!-- Header line is the only click/hover target; an expanded panel below it is inert. -->
    <div
        {...triggerProps}
        class="flex items-center gap-2 rounded-md px-2 min-h-11 py-1 text-textcolor cursor-pointer {index === selectedIndex ? 'bg-selected' : 'risu-interactive-surface'}"
        role="button" tabindex="0"
        onclick={(e) => { if (!isStrayTouch(e)) onSelect(index) }}
        onkeydown={(e) => {
            // Only the header itself — inputs rendered inside itemContent must keep their Space/Enter.
            if (e.target !== e.currentTarget) return
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(index) }
        }}>
        {@render itemContent(index)}
        <ShDropdownMenu>
            <ShDropdownMenuTrigger>
                {#snippet child({ props })}
                    <button {...menuTriggerProps(props)} data-hold-drag class="no-sort shrink-0 p-1 rounded text-textcolor2 risu-interactive-accent" aria-label="menu"
                        onclick={(e) => menuTriggerClick(props, e)}>
                        <EllipsisVerticalIcon size={16}/>
                    </button>
                {/snippet}
            </ShDropdownMenuTrigger>
            <ShDropdownMenuContent align="end" class="min-w-40">
                {@render rowMenuItems(index)}
            </ShDropdownMenuContent>
        </ShDropdownMenu>
    </div>
{/snippet}

{#snippet folderMenu(folder, indexes)}
    <ShDropdownMenu>
        <ShDropdownMenuTrigger>
            {#snippet child({ props })}
                <button {...menuTriggerProps(props)} data-hold-drag class="no-sort shrink-0 p-1 rounded text-textcolor2 risu-interactive-accent" aria-label="menu"
                    onclick={(e) => menuTriggerClick(props, e)}>
                    <EllipsisVerticalIcon size={16}/>
                </button>
            {/snippet}
        </ShDropdownMenuTrigger>
        <ShDropdownMenuContent align="end" class="min-w-40">
            <ShDropdownMenuItem onSelect={() => renameFolder(folder)}><span>{folderRenameLabel}</span></ShDropdownMenuItem>
            <ShDropdownMenuItem disabled={!canMoveFolder(folder, -1)} onSelect={() => moveFolder(folder, -1)}><span>{language.moveUp}</span></ShDropdownMenuItem>
            <ShDropdownMenuItem disabled={!canMoveFolder(folder, 1)} onSelect={() => moveFolder(folder, 1)}><span>{language.moveDown}</span></ShDropdownMenuItem>
            {#if onFolderColor}<ShDropdownMenuItem onSelect={() => onFolderColor(folder)}><PaletteIcon /><span>색변경</span></ShDropdownMenuItem>{/if}
            {#if onFolderFavorite && !folder.nodeOnlyFavoritesFolder}<ShDropdownMenuItem onSelect={() => onFolderFavorite(folder)}><StarIcon /><span>{folder.favorite ? '즐겨찾기 해제' : '즐겨찾기 (맨위로)'}</span></ShDropdownMenuItem>{/if}
            {#if canHoldFolders(folder)}<ShDropdownMenuItem onSelect={() => createSubfolder(folder)}><FolderPlusIcon /><span>하위 폴더 만들기</span></ShDropdownMenuItem>{/if}
            {#if nestTargets(folder).length > 0}<ShDropdownMenuItem onSelect={() => moveFolderInto(folder)}><FolderInputIcon /><span>다른 폴더 안으로</span></ShDropdownMenuItem>{/if}
            {#if parentOf(folder) && !inLinkFolder(folder)}<ShDropdownMenuItem onSelect={() => moveFolderOut(folder)}><FolderOutputIcon /><span>폴더 밖으로 꺼내기</span></ShDropdownMenuItem>{/if}
            {@render folderMenuItems?.(folder, indexes)}
            {#if showFolderDelete}
                <ShDropdownMenuSeparator />
                <ShDropdownMenuItem variant="destructive" onSelect={() => deleteFolder(folder)}><span>{language.remove}</span></ShDropdownMenuItem>
            {/if}
            {#if showMenuCancel}<ShDropdownMenuItem><span>{language.cancel}</span></ShDropdownMenuItem>{/if}
        </ShDropdownMenuContent>
    </ShDropdownMenu>
{/snippet}
