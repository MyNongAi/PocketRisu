<script lang="ts">
    // Character manager: the management surface for the sidebar rail.
    // Desktop: overlay above the chat (z-40, chat stays mounted). Mobile:
    // mounted inline in the characters tab (`inline`, search from the header).
    // See .agent/notes/character-manager-plan.md.
    import { onDestroy, onMount } from "svelte";
    import { v4 } from "uuid";
    import {
        ArchiveIcon, ArchiveRestoreIcon, DownloadIcon, EyeIcon, EyeOffIcon, FolderIcon, FolderPlusIcon,
        ArrowUpDownIcon, PackageSearchIcon, PlusIcon, SettingsIcon, SquareArrowOutUpRightIcon, TrashIcon, Undo2Icon, XIcon,
    } from "@lucide/svelte";
    import ShSearchInput from "src/lib/UI/GUI/ShSearchInput.svelte";
    import ShButton from "src/lib/UI/GUI/ShButton.svelte";
    import ShToggle from "src/lib/UI/GUI/ShToggle.svelte";
    import ShSwitch from "src/lib/UI/GUI/ShSwitch.svelte";
    import ShSelect from "src/lib/UI/GUI/ShSelect.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SettingTabs from "src/lib/UI/GUI/SettingTabs.svelte";
    import ShDropdownMenuItem from "src/lib/UI/GUI/ShDropdownMenuItem.svelte";
    import ShDropdownMenuSeparator from "src/lib/UI/GUI/ShDropdownMenuSeparator.svelte";
    import CharacterRow from "./CharacterRow.svelte";
    import CharacterRingMark from "../SideBars/CharacterRingMark.svelte";
    import CharacterOrderList from "./CharacterOrderList.svelte";
    import { createIncrementalList } from "src/lib/UI/incrementalList.svelte";
    import {
        DBState, openCharacterManager, folderSettingsTarget, selectedCharID, settingsOpen,
        SettingsMenuIndex, AccessibilitySubmenuIndex, MobileGUI, MobileGUIStack,
    } from "src/ts/stores.svelte";
    import { addCharacter, changeChar, getCharImage, removeChar } from "src/ts/characters";
    import { exportChar } from "src/ts/characterCards";
    import { cancelPendingArchive, pendingArchiveState } from "src/ts/characterArchiveQueue.svelte";
    import { activateCharacter, archiveCharacter, archiveCharacters, deleteTrashedCharacter, promptActivateCharacter, restoreTrashedCharacter, trashDeactivatedCharacter, type BulkArchiveOutcome } from "src/ts/characterArchive";
    import { checkCharOrder } from "src/ts/globalApi.svelte";
    import { alertConfirm, alertError, alertInput, alertSelect, notifySuccess, type AlertAction } from "src/ts/alert";
    import { botHasModules, findModulesOfBot } from "src/ts/gui/pairFinder";
    import { findCharacterIndexbyId } from "src/ts/util";
    import {
        buildGridSections, buildManagerEntries, folderNameMatchIds, gridDropTarget, matchesFilter, matchesSearch, sortEntries,
        type ManagerEntry, type ManagerFilter, type ManagerSort,
    } from "src/ts/characterManager";
    import {
        createFolder, isFolderEntry, moveCharacterToFolder,
        moveTopLevelEntry, rebuildOrder, removeFolderKeepItems, setHidden, type OrderLayoutItem,
    } from "src/ts/characterOrder";
    import ShSortableList from "src/lib/UI/GUI/ShSortableList.svelte";
    import { moveSidebarItem } from "src/lib/SideBars/sidebarDrag";
    import type { SortableEvent } from "sortablejs";
    import { syncFavoritesWithFolderMoves } from 'src/ts/favoritesFolder';
    import { folderDisplayMode, type folder } from "src/ts/storage/database.svelte";
    import { FOLDER_COLOR_CLASS, folderIconComponent } from "./folderIcons";
    import {
        canMoveOrderEntry, deactivatedCharacterIds, isDeactivatedGroupingEnabled, isDeactivatedSystemFolder,
    } from "src/ts/deactivatedCharacterFolders";
    import { language } from "src/lang";
    import { buildCharacterNameSimilarityCounts, buildExactCharacterDuplicateCounts, buildTrashNameSimilarityCounts, TRASH_SIMILARITY_TITLE } from "src/ts/gui/characterCatalogMetrics";
    import { isRedListTitle, listTitleColor } from "src/ts/gui/titleColors";

    interface Props {
        inline?: boolean;
        /** Mobile header search; when given the manager hides its own search box. */
        externalSearch?: string;
    }

    let { inline = false, externalSearch }: Props = $props();

    let tab = $state(0); // 0 list, 1 trash, 2 grid
    let searchLocal = $state('');
    let sort = $state<ManagerSort>('order');
    let sortReversed = $state(loadSortReversed());
    let filter = $state<ManagerFilter>('all');
    let selectMode = $state(false);
    let gridCompact = $state(loadGridCompact());
    let selectedIds = $state<Set<string>>(new Set());
    let duplicateCounts = $state<Map<string, number> | null>(null);
    let duplicateScanGeneration = 0;
    // A bulk trash / deactivation is running: its buttons stay disabled.
    let bulkBusy = $state(false);

    let search = $derived(externalSearch ?? searchLocal);
    let entries = $derived(buildManagerEntries(DBState.db, pendingArchiveState.byId));
    let liveEntries = $derived([...entries.values()].filter((e) => !e.trashed));
    let similarityCounts = $derived(buildCharacterNameSimilarityCounts(DBState.db.characters, DBState.db.nodeOnlyArchivedCharacters ?? []));
    let allTrashEntries = $derived([...entries.values()].filter((e) => e.trashed));
    let trashSimilarityCounts = $derived(tab === 1 ? buildTrashNameSimilarityCounts(DBState.db.characters, DBState.db.nodeOnlyArchivedCharacters ?? []) : new Map<string, number>());
    let trashEntries = $derived(allTrashEntries.filter((e) => matchesSearch(e.name, search)));
    let redTrashEntries = $derived(allTrashEntries.filter((e) => isRedListTitle(e.titleColor, e.missingAssetCount > 0)));
    // A folder whose name matches the search shows all of its characters (the filter still applies).
    let folderMatchIds = $derived(folderNameMatchIds(DBState.db.characterOrder, search));
    let visible = $derived((e: ManagerEntry) => (matchesSearch(e.name, search) || folderMatchIds.has(e.chaId)) && matchesFilter(e, filter));
    let visibleLiveCount = $derived(liveEntries.filter(visible).length);
    let baseFlatList = $derived(sortEntries(liveEntries.filter(visible), sort));
    let flatList = $derived(sortReversed ? [...baseFlatList].reverse() : baseFlatList);
    // Grid tab: 'order' shows the rail as folder sections (empty folders only
    // while nothing narrows the view, so a new folder shows up right away);
    // other sorts have no sections and reuse flatList. Reversed, the rail
    // runs backwards: the folders, and the characters in each.
    let gridOrder = $derived(sortReversed
        ? DBState.db.characterOrder.map((entry) => isFolderEntry(entry) ? { ...entry, data: [...entry.data].reverse() } : entry).reverse()
        : DBState.db.characterOrder);
    let gridSections = $derived(sort === 'order'
        ? buildGridSections(gridOrder, entries, visible, search.length === 0 && filter === 'all')
        : []);
    let gridList = $derived(sort === 'order' ? gridSections.flatMap((s) => s.items) : flatList);
    let dragDisabled = $derived(search.length > 0 || filter !== 'all' || selectMode || sortReversed);
    let gridClass = $derived(`grid ${gridCompact ? 'gap-1.5 grid-cols-[repeat(auto-fill,minmax(3.5rem,1fr))]' : 'gap-3 grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))]'}`);
    let activeChaId = $derived(DBState.db.characters[$selectedCharID]?.chaId);
    // Move targets: the idle-age folders are filled automatically. (A
    // deactivated character may still move into a regular folder; it stays.)
    let folders = $derived(DBState.db.characterOrder.filter(isFolderEntry).filter((entry) => !isDeactivatedSystemFolder(entry)));
    let deactivatedIds = $derived(deactivatedCharacterIds(DBState.db.nodeOnlyArchivedCharacters));
    // Up/down stops where checkCharOrder would undo it: inside an idle-age
    // folder, and into or within the fully deactivated tail of the list.
    function canMove(key: string, delta: -1 | 1): boolean {
        return canMoveOrderEntry(DBState.db.characterOrder, key, delta, (id) => deactivatedIds.has(id), isDeactivatedGroupingEnabled(DBState.db));
    }

    function loadGridCompact(): boolean {
        try { return localStorage.getItem('risu-character-manager-grid-compact') === '1'; } catch { return false; }
    }
    function setGridCompact(v: boolean) {
        gridCompact = v;
        try { localStorage.setItem('risu-character-manager-grid-compact', v ? '1' : '0'); } catch {}
    }
    function loadSortReversed(): boolean {
        try { return localStorage.getItem('risu-character-manager-sort-reversed') === '1'; } catch { return false; }
    }
    function toggleSortDirection() {
        sortReversed = !sortReversed;
        try { localStorage.setItem('risu-character-manager-sort-reversed', sortReversed ? '1' : '0'); } catch {}
    }

    const incremental = createIncrementalList({ pageSize: 60 });
    let gridShown = $derived(incremental.slice(gridList).length);

    function duplicateCount(chaId: string): number | null {
        return duplicateCounts === null ? null : (duplicateCounts.get(chaId) ?? 0);
    }

    async function refreshDuplicateCounts() {
        const generation = ++duplicateScanGeneration;
        duplicateCounts = null;
        const result = await buildExactCharacterDuplicateCounts(
            DBState.db.characters,
            DBState.db.nodeOnlyArchivedCharacters ?? [],
            { shouldContinue: () => generation === duplicateScanGeneration },
        );
        if (generation === duplicateScanGeneration) duplicateCounts = result;
    }

    onMount(() => { void refreshDuplicateCounts(); });
    $effect(() => {
        // Only a view/query change starts incremental rendering from the top.
        // Tracking flatList/gridList here also reset the rendered page after a
        // delete. The scroll container then retained its old scrollTop against
        // just 60 rows and appeared to jump to the very bottom.
        void tab; void sort; void sortReversed; void filter; void search;
        incremental.reset();
    });

    onDestroy(() => {
        // Leaving the manager never keeps a stale selection around.
        duplicateScanGeneration++;
        selectedIds = new Set();
    });

    function close() {
        if (!inline) openCharacterManager.set(false);
    }

    function commitOrder(next: typeof DBState.db.characterOrder) {
        // A move into or out of the ★ folder sets or clears the favorite.
        syncFavoritesWithFolderMoves(DBState.db.characterOrder, next, DBState.db.characters);
        DBState.db.characterOrder = next;
        checkCharOrder();
    }

    async function open(entry: ManagerEntry) {
        if (entry.archived) {
            if (await promptActivateCharacter(entry.chaId)) close();
            return;
        }
        if (entry.index < 0) return;
        changeChar(entry.index);
        close();
    }

    function toggleSelect(entry: ManagerEntry) {
        const next = new Set(selectedIds);
        if (next.has(entry.chaId)) next.delete(entry.chaId);
        else next.add(entry.chaId);
        selectedIds = next;
    }

    function setHiddenFor(chaIds: string[], value: boolean) {
        DBState.db.nodeOnlyHiddenCharacterIds = setHidden(DBState.db.nodeOnlyHiddenCharacterIds ?? [], chaIds, value);
    }

    async function moveToFolderPrompt(chaIds: string[]) {
        // "No folder" first, then the folders (the user's request, 2026-10-05).
        const options = [language.noFolder, ...folders.map((f) => f.name), language.cancel];
        const sel = parseInt(await alertSelect(options));
        if (Number.isNaN(sel) || sel >= options.length - 1) return;
        const folderId = sel === 0 ? undefined : folders[sel - 1].id;
        let next = DBState.db.characterOrder;
        // Out of a folder, each lands right after it; going backwards keeps
        // the selection's order there.
        for (const id of folderId === undefined ? [...chaIds].reverse() : chaIds) next = moveCharacterToFolder(next, id, folderId);
        commitOrder(next);
    }

    // Grid tab, sidebar order: a thumbnail dragged to another place, in its
    // section, another folder's or a run of loose ones (the user's request,
    // 2026-10-23; it replaced the menus' 위로/아래로). Sortable has moved the
    // tile already; its neighbours there say where it goes in the rail.
    function onGridDrop(_keys: string[], event: SortableEvent) {
        const id = event.item.getAttribute('data-sortable-key');
        const containerKey = (event.to as HTMLElement).dataset.sortableContainerKey ?? '';
        const neighbour = (step: 'previousElementSibling' | 'nextElementSibling') => {
            for (let el = event.item[step]; el; el = el[step]) {
                const key = el.getAttribute('data-sortable-key');
                if (key) return key;
            }
            return undefined;
        };
        const target = gridDropTarget(
            DBState.db.characterOrder,
            containerKey.startsWith('folder:') ? containerKey.slice('folder:'.length) : undefined,
            neighbour('previousElementSibling'),
            neighbour('nextElementSibling'),
        );
        if (!id || !target) return;
        const next = moveSidebarItem(DBState.db.characterOrder, { kind: 'character', id }, target);
        if (next) commitOrder(next);
    }

    async function deactivate(entry: ManagerEntry) {
        if (entry.index < 0) return;
        await archiveCharacter(entry.index);
    }

    async function activate(entry: ManagerEntry) {
        try {
            await activateCharacter(entry.chaId);
        } catch (error) {
            alertError(language.activateCharacterFailed + (error instanceof Error ? error.message : String(error)));
        }
    }

    async function exportEntry(entry: ManagerEntry) {
        if (entry.index < 0) return;
        await exportChar(entry.index);
    }

    // Trash = deactivated + marker. A deactivated character just gets the
    // marker; an active one goes through removeChar (deactivate + marker).
    async function trash(entry: ManagerEntry) {
        if (entry.archived) {
            if (!await alertConfirm(language.moveToTrashConfirm + entry.name)) return;
            trashDeactivatedCharacter(entry.chaId);
            return;
        }
        await removeChar(entry.chaId, entry.name);
    }

    // Legacy trash (live character with trashTime) and the new shape both restore.
    function restore(entry: ManagerEntry) {
        if (entry.archived) {
            restoreTrashedCharacter(entry.chaId);
            return;
        }
        const idx = findCharacterIndexbyId(entry.chaId);
        if (idx === -1) return;
        DBState.db.characters[idx].trashTime = undefined;
        checkCharOrder();
    }

    async function deleteArchivedRows(entry: ManagerEntry) {
        try {
            await deleteTrashedCharacter(entry.chaId);
        } catch (error) {
            alertError(language.deleteCharacterFailed + (error instanceof Error ? error.message : String(error)));
        }
    }

    async function deletePermanently(entry: ManagerEntry) {
        if (!entry.archived) {
            await removeChar(entry.chaId, entry.name, 'permanent');
            return;
        }
        if (!await alertConfirm(language.removeConfirm + entry.name)) return;
        if (!await alertConfirm(language.removeConfirm2 + entry.name)) return;
        await deleteArchivedRows(entry);
    }

    async function deleteTrashEntries(targets: ManagerEntry[]) {
        for (const e of targets) {
            if (e.archived) await deleteArchivedRows(e);
            else await removeChar(e.chaId, e.name, 'permanentForce');
        }
    }

    async function emptyTrash() {
        const targets = [...entries.values()].filter((e) => e.trashed);
        if (targets.length === 0) return;
        if (!await alertConfirm(language.emptyTrashConfirm(targets.length))) return;
        await deleteTrashEntries(targets);
    }

    // PocketRisu: only the red-titled ones, whatever the search shows (the user's request, 2026-10-23).
    async function emptyRedTrash() {
        const targets = redTrashEntries;
        if (targets.length === 0) return;
        if (!await alertConfirm(language.emptyRedTrashConfirm(targets.length))) return;
        await deleteTrashEntries(targets);
    }

    async function newFolder() {
        const name = (await alertInput(language.folderNameInput))?.trim();
        if (!name) return;
        commitOrder(createFolder(DBState.db.characterOrder, v4(), name));
    }

    async function deleteFolder(f: folder) {
        if (!await alertConfirm(language.folderDeleteKeepItems)) return;
        commitOrder(removeFolderKeepItems(DBState.db.characterOrder, f.id));
    }

    function onLayoutChange(layout: OrderLayoutItem[]) {
        commitOrder(rebuildOrder(DBState.db.characterOrder, layout));
    }

    // The add menu opens over the manager, which stays unless the menu takes
    // the user elsewhere (the user's request, 2026-10-25).
    async function addNew() {
        await addCharacter({ stay: { onLeave: close } });
    }

    function openListSettings() {
        close();
        SettingsMenuIndex.set(11);
        AccessibilitySubmenuIndex.set(4);
        if ($MobileGUI) MobileGUIStack.set(2);
        else settingsOpen.set(true);
    }

    // Bulk actions on the current selection (live characters only).
    function selectedEntries(): ManagerEntry[] {
        return [...selectedIds].map((id) => entries.get(id)).filter((e): e is ManagerEntry => !!e && !e.trashed);
    }

    function clearSelection() {
        selectedIds = new Set();
    }

    function bulkHidden(value: boolean) {
        setHiddenFor(selectedEntries().map((e) => e.chaId), value);
        clearSelection();
    }

    async function bulkMove() {
        await moveToFolderPrompt(selectedEntries().map((e) => e.chaId));
        clearSelection();
    }

    function bulkList(items: { name: string }[], max = 8): string {
        const lines = items.slice(0, max).map((it) => `• ${it.name}`);
        if (items.length > max) lines.push(`• … +${items.length - max}`);
        return lines.join('\n');
    }

    // One summary for the whole run: a toast when everything went through,
    // otherwise an alert naming what was left behind.
    function reportBulk(outcome: BulkArchiveOutcome, trash: boolean, extraDone = 0) {
        const done = outcome.done + extraDone;
        const failed = [...outcome.failed, ...outcome.lost.map((l) => ({ ...l, reason: '' }))];
        const queued = outcome.queued ? language.bulkArchiveQueued(outcome.queued, trash) : '';
        if (failed.length > 0) {
            alertError([language.bulkArchiveFailed(done, failed.length, bulkList(failed)), queued].filter(Boolean).join('\n'));
        } else if (outcome.stopped && !queued) {
            alertError(language.bulkArchiveStopped);
        } else if (done || queued) {
            notifySuccess([done ? language.bulkArchiveDone(done, trash) : '', queued].filter(Boolean).join(' '));
        }
    }

    let archiveTargets = $derived(selectedEntries().filter((entry) => !entry.pending));

    async function bulkDeactivate() {
        if (bulkBusy) return;
        const targets = archiveTargets.filter((e) => !e.archived);
        if (targets.length === 0) return;
        if (!await alertConfirm(language.deactivateSelectedConfirm(targets.length))) return;
        bulkBusy = true;
        try {
            const first = await archiveCharacters(targets.map((e) => e.chaId));
            let outcome = first;
            // Characters with chats that have no content anywhere: one question
            // for all of them, then one more run that keeps those as empty chats.
            if (!first.stopped && first.lost.length > 0
                && await alertConfirm(language.bulkDeactivateLostChats(first.lost.length, bulkList(first.lost)))) {
                const second = await archiveCharacters(first.lost.map((l) => l.chaId), { acceptLostChats: true });
                outcome = { done: first.done + second.done, queued: first.queued + second.queued, failed: [...first.failed, ...second.failed], lost: second.lost, stopped: second.stopped };
            }
            reportBulk(outcome, false);
        } catch (error) {
            alertError(language.deactivateCharacterFailed + (error instanceof Error ? error.message : String(error)));
        } finally {
            bulkBusy = false;
            clearSelection();
        }
    }

    async function bulkTrash() {
        if (bulkBusy) return;
        const targets = archiveTargets;
        if (targets.length === 0) return;
        if (!await alertConfirm(language.trashSelectedConfirm(targets.length))) return;
        bulkBusy = true;
        try {
            // Already deactivated: the trash is only a marker on the stub.
            let marked = 0;
            for (const e of targets) {
                if (e.archived && trashDeactivatedCharacter(e.chaId)) marked++;
            }
            const live = targets.filter((e) => !e.archived).map((e) => e.chaId);
            const outcome = live.length > 0
                ? await archiveCharacters(live, { trash: true })
                : { done: 0, queued: 0, failed: [], lost: [], stopped: false };
            reportBulk(outcome, true, marked);
        } catch (error) {
            alertError(language.deactivateCharacterFailed + (error instanceof Error ? error.message : String(error)));
        } finally {
            bulkBusy = false;
            clearSelection();
        }
    }

    async function openGridContextMenu(entry: ManagerEntry, event: MouseEvent) {
        event.preventDefault();
        event.stopPropagation();
        const labels: (string | AlertAction)[] = [];
        const actions: Array<() => void | Promise<void>> = [];
        const add = (label: string, action: () => void | Promise<void>, variant?: 'destructive') => {
            labels.push(variant ? { label, variant } : label);
            actions.push(action);
        };

        add(language.openCharacter, () => open(entry));
        add(entry.hidden ? language.showInSidebar : language.hideFromSidebar,
            () => setHiddenFor([entry.chaId], !entry.hidden));
        add(language.folderMoveTo, () => moveToFolderPrompt([entry.chaId]));
        if (entry.archived) {
            add(language.activateCharacter, () => activate(entry));
        } else {
            if (entry.pending) add(language.cancelPendingArchive, () => cancelPendingArchive(entry.chaId));
            else add(language.deactivateCharacter, () => deactivate(entry));
            add(language.exportCharacter, () => exportEntry(entry));
            if (botHasModules(entry.chaId)) add(language.pairFindModule, () => { close(); void findModulesOfBot(entry.chaId) });
        }
        if (!entry.pending) add(language.moveToTrash, () => trash(entry), 'destructive');
        const selected = Number.parseInt(await alertSelect([...labels, language.cancel]));
        if (!Number.isInteger(selected) || selected < 0 || selected >= actions.length) return;
        await actions[selected]();
    }
</script>

{#snippet rowMenu(entry: ManagerEntry)}
    <ShDropdownMenuItem onSelect={() => open(entry)}><SquareArrowOutUpRightIcon /><span>{language.openCharacter}</span></ShDropdownMenuItem>
    {#if entry.hidden}
        <ShDropdownMenuItem onSelect={() => setHiddenFor([entry.chaId], false)}><EyeIcon /><span>{language.showInSidebar}</span></ShDropdownMenuItem>
    {:else}
        <ShDropdownMenuItem onSelect={() => setHiddenFor([entry.chaId], true)}><EyeOffIcon /><span>{language.hideFromSidebar}</span></ShDropdownMenuItem>
    {/if}
    <ShDropdownMenuItem onSelect={() => moveToFolderPrompt([entry.chaId])}><FolderIcon /><span>{language.folderMoveTo}</span></ShDropdownMenuItem>
    <ShDropdownMenuSeparator />
    {#if entry.archived}
        <ShDropdownMenuItem onSelect={() => activate(entry)}><ArchiveRestoreIcon /><span>{language.activateCharacter}</span></ShDropdownMenuItem>
        <ShDropdownMenuItem variant="destructive" onSelect={() => trash(entry)}><TrashIcon /><span>{language.moveToTrash}</span></ShDropdownMenuItem>
    {:else}
        {#if entry.pending}
            <ShDropdownMenuItem onSelect={() => cancelPendingArchive(entry.chaId)}><Undo2Icon /><span>{language.cancelPendingArchive}</span></ShDropdownMenuItem>
        {:else}
            <ShDropdownMenuItem onSelect={() => deactivate(entry)}><ArchiveIcon /><span>{language.deactivateCharacter}</span></ShDropdownMenuItem>
        {/if}
        <ShDropdownMenuItem onSelect={() => exportEntry(entry)}><DownloadIcon /><span>{language.exportCharacter}</span></ShDropdownMenuItem>
        {#if botHasModules(entry.chaId)}
            <ShDropdownMenuItem onSelect={() => { close(); void findModulesOfBot(entry.chaId) }}><PackageSearchIcon /><span>{language.pairFindModule}</span></ShDropdownMenuItem>
        {/if}
        {#if !entry.pending}
            <ShDropdownMenuItem variant="destructive" onSelect={() => trash(entry)}><TrashIcon /><span>{language.moveToTrash}</span></ShDropdownMenuItem>
        {/if}
    {/if}
{/snippet}

{#snippet trashMenu(entry: ManagerEntry)}
    <ShDropdownMenuItem onSelect={() => restore(entry)}><Undo2Icon /><span>{language.restore}</span></ShDropdownMenuItem>
    <ShDropdownMenuSeparator />
    <ShDropdownMenuItem variant="destructive" onSelect={() => deletePermanently(entry)}><TrashIcon /><span>{language.deletePermanently}</span></ShDropdownMenuItem>
{/snippet}

{#snippet folderMenu(f: folder)}
    <ShDropdownMenuItem onSelect={() => folderSettingsTarget.set(f.id)}><SettingsIcon /><span>{language.folderSettings}</span></ShDropdownMenuItem>
    {#if canMove(f.id, -1)}<ShDropdownMenuItem onSelect={() => commitOrder(moveTopLevelEntry(DBState.db.characterOrder, f.id, -1))}><span>{language.moveUp}</span></ShDropdownMenuItem>{/if}
    {#if canMove(f.id, 1)}<ShDropdownMenuItem onSelect={() => commitOrder(moveTopLevelEntry(DBState.db.characterOrder, f.id, 1))}><span>{language.moveDown}</span></ShDropdownMenuItem>{/if}
    <ShDropdownMenuSeparator />
    <ShDropdownMenuItem variant="destructive" onSelect={() => deleteFolder(f)}><TrashIcon /><span>{language.remove}</span></ShDropdownMenuItem>
{/snippet}

<!-- A section of the sidebar-order grid takes and gives thumbnails by drag;
     the idle-age folders are filled by checkCharOrder, never by hand. -->
{#snippet gridSection(items: ManagerEntry[], containerKey: string, fixed: boolean)}
    <!-- An empty folder keeps some height to be dropped into. -->
    <ShSortableList
        className={items.length > 0 ? gridClass : `${gridClass} min-h-12`}
        {containerKey}
        disabled={dragDisabled || fixed}
        options={{ group: 'character-manager-grid' }}
        onReorder={onGridDrop}
    >
        {@render gridTileItems(items)}
    </ShSortableList>
{/snippet}

{#snippet gridTiles(items: ManagerEntry[])}
    <div class={gridClass}>
        {@render gridTileItems(items)}
    </div>
{/snippet}

{#snippet gridTileItems(items: ManagerEntry[])}
        {#each items as entry (entry.chaId)}
            {@const entryDuplicateCount = duplicateCount(entry.chaId)}
            {@const entrySimilarityCount = similarityCounts.get(entry.chaId) ?? 0}
            <div class="flex" data-sortable-key={entry.chaId}>
            <button
                type="button"
                class="flex w-full flex-col items-center gap-1 rounded-md text-textcolor transition-colors {gridCompact ? 'p-0.5' : 'p-1.5'} {activeChaId === entry.chaId ? 'bg-selected' : 'risu-interactive-surface'}"
                class:opacity-60={entry.archived}
                title={`${entry.name} · 출처 ${entry.sourceBadge}${entry.missingAssetCount > 0 ? ` · 에셋 ${entry.missingAssetCount}개 누락` : ''}`}
                onclick={() => open(entry)}
                oncontextmenu={(event) => { void openGridContextMenu(entry, event) }}
            >
                <div class="relative" class:grayscale={entry.archived}>
                    {#await getCharImage(entry.image, 'plain')}
                        <div class="{gridCompact ? 'h-14 w-14' : 'h-16 w-16'} bg-skin-border" class:rounded-md={!DBState.db.roundIcons} class:rounded-full={DBState.db.roundIcons}></div>
                    {:then src}
                        <img src={src || '/none.webp'} alt="" class="{gridCompact ? 'h-14 w-14' : 'h-16 w-16'} object-cover object-top bg-skin-border" class:rounded-md={!DBState.db.roundIcons} class:rounded-full={DBState.db.roundIcons} />
                    {/await}
                    <CharacterRingMark chaId={entry.chaId} rounded={DBState.db.roundIcons} />
                    {#if entry.archived}
                        <div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50" class:rounded-md={!DBState.db.roundIcons} class:rounded-full={DBState.db.roundIcons}>
                            <ArchiveIcon size={18} class="text-white/90" />
                        </div>
                    {:else if entry.hidden}
                        <div class="pointer-events-none absolute -right-1 -bottom-1 rounded-full bg-darkbg border border-darkborderc p-0.5 text-textcolor2">
                            <EyeOffIcon size={11} />
                        </div>
                    {/if}
                    <span
                        class="pointer-events-none absolute -bottom-1 -left-1 z-10 rounded border border-darkborderc bg-darkbg/95 px-0.5 text-[8px] font-semibold leading-tight"
                        class:text-sky-300={entry.sourceBadge === '로컬'}
                        class:text-violet-300={entry.sourceBadge === '웹'}
                        class:text-emerald-300={entry.sourceBadge === '모바일'}
                        class:text-amber-300={entry.sourceBadge === '포켓'}
                        class:border-dashed={!entry.sourceRecorded}
                        title={entry.sourceRecorded ? `기록된 출처: ${entry.sourceBadge}` : '출처 기록 없음 · 기존 웹리스 기준'}
                    >[{entry.sourceBadge}]</span>
                    {#if entry.missingAssetCount > 0}
                        {#if entry.realmRecoveryAvailable}
                            <span class="pointer-events-none absolute -right-1 -top-1 z-10 rounded-full bg-darkbg px-1 text-sm font-black leading-none text-emerald-400 drop-shadow" title={`에셋 ${entry.missingAssetCount}개 누락 · Realm 복구 가능`}>!</span>
                        {:else}
                            <span class="pointer-events-none absolute -right-1 -top-1 z-10 text-sm leading-none drop-shadow" title={`에셋 ${entry.missingAssetCount}개 누락 · 확인된 Realm 복구 원본 없음`}>❗</span>
                        {/if}
                    {/if}
                </div>
                {#if entry.pending}
                    <span class="max-w-full rounded border border-darkborderc px-1 text-center text-[10px] leading-tight text-textcolor2">
                        {entry.pending === 'trash' ? language.pendingTrashBadge : language.pendingDeactivateBadge}
                    </span>
                {/if}
                {#if !gridCompact}
                    <span class="w-full text-center text-xs leading-tight line-clamp-2 break-all" style:color={listTitleColor(entry.titleColor, entry.missingAssetCount > 0)}>{entry.name}</span>
                    <span class="w-full truncate text-center text-[9px] leading-tight text-textcolor2">
                        {language.characterAssetCountLabel(entry.assetCount)}
                        {#if entry.missingAssetCount > 0}<span class="text-red-400"> · 누락 {entry.missingAssetCount.toLocaleString()}개</span>{/if}
                        {#if entrySimilarityCount > 0}<span title="이름 유사도 90% 이상 후보"> · {language.characterSimilarityCountLabel(entrySimilarityCount)}</span>{/if}
                        {#if entryDuplicateCount !== null && entryDuplicateCount > 0} · {language.characterDuplicateCountLabel(entryDuplicateCount)}{/if}
                    </span>
                {/if}
            </button>
            </div>
        {/each}
{/snippet}

{#snippet body()}
    <div class="flex items-center gap-2 px-4 pt-4 pb-2 text-textcolor">
        <h2 class="m-0 text-base font-semibold grow truncate">{language.characterManager}</h2>
        <button class="p-1.5 rounded-md text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors" title={language.characterListSettings} aria-label={language.characterListSettings} onclick={openListSettings}>
            <SettingsIcon size={20} />
        </button>
        {#if !inline}
            <button class="p-1.5 rounded-md text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors" aria-label={language.close} onclick={close}>
                <XIcon size={22} />
            </button>
        {/if}
    </div>

    <div class="px-4">
        <SettingTabs tabs={[{ label: language.character, value: 0 }, { label: language.grid, value: 2 }, { label: language.trash, value: 1 }]} bind:selected={tab} />
    </div>

    {#if tab === 0 || tab === 2}
        <div class="mx-4 mb-3 rounded-md border border-darkborderc bg-bgcolor px-3 py-2 text-xs text-textcolor2">{language.characterManagerHint}</div>
        <div class="flex flex-col gap-2 px-4 pb-3">
            <div class="flex flex-wrap items-center gap-2">
                {#if externalSearch === undefined}
                    <ShSearchInput bind:value={searchLocal} className="flex-1" />
                {:else}
                    <div class="grow"></div>
                {/if}
                <ShButton size="sm" variant="outline" onclick={newFolder}><FolderPlusIcon /><span class="max-sm:hidden">{language.folderNew}</span></ShButton>
                <ShButton size="sm" onclick={addNew}><PlusIcon /><span class="max-sm:hidden">{language.addCharacter}</span></ShButton>
            </div>
            <div class="flex items-center gap-2">
                <ShSelect bind:value={sort} size="sm" className="w-36 max-sm:grow">
                    <OptionInput value="order">{language.sortSidebarOrder}</OptionInput>
                    <OptionInput value="recent">{language.sortRecentChats}</OptionInput>
                    <OptionInput value="name">{language.sortByName}</OptionInput>
                    <OptionInput value="created">{language.sortByCreated}</OptionInput>
                    <OptionInput value="chats">{language.sortByChatCount}</OptionInput>
                </ShSelect>
                <ShButton
                    size="sm"
                    variant={sortReversed ? 'default' : 'outline'}
                    title={sortReversed ? '역순으로 표시 중' : '정방향으로 표시 중'}
                    aria-label={sortReversed ? '정방향으로 전환' : '역순으로 전환'}
                    onclick={toggleSortDirection}
                ><ArrowUpDownIcon /></ShButton>
                <ShSelect bind:value={filter} size="sm" className="w-36 max-sm:grow">
                    <OptionInput value="all">{language.filterAll}</OptionInput>
                    <OptionInput value="hidden">{language.filterHiddenOnly}</OptionInput>
                    <OptionInput value="archived">{language.filterArchivedOnly}</OptionInput>
                </ShSelect>
                <span class="shrink-0 text-xs text-textcolor2">{language.storageShowingOf(visibleLiveCount, liveEntries.length)}</span>
                <div class="grow max-sm:hidden"></div>
                {#if tab === 0}
                    <ShToggle bind:pressed={selectMode} size="sm" onPressedChange={(v) => { if (!v) clearSelection() }}>{language.select}</ShToggle>
                {:else}
                    <label class="flex items-center gap-2 cursor-pointer select-none text-sm text-textcolor2">
                        <ShSwitch checked={gridCompact} onCheckedChange={setGridCompact} />
                        {language.gridHideNames}
                    </label>
                {/if}
            </div>
        </div>

        {#if filter === 'hidden'}
            <div class="px-4 pb-2 text-xs text-textcolor2">{language.hiddenFromSidebarHint}</div>
        {/if}

        {#if selectMode && tab === 0}
            <div class="mx-4 mb-2 flex flex-wrap items-center gap-2 rounded-md border border-darkborderc bg-bgcolor px-3 py-2 text-sm text-textcolor">
                <span class="font-medium">{language.selectionCount(selectedIds.size)}</span>
                <div class="grow"></div>
                <ShButton variant="ghost" size="xs" disabled={selectedIds.size === 0} onclick={() => bulkHidden(true)}><EyeOffIcon />{language.hideFromSidebar}</ShButton>
                <ShButton variant="ghost" size="xs" disabled={selectedIds.size === 0} onclick={() => bulkHidden(false)}><EyeIcon />{language.showInSidebar}</ShButton>
                <ShButton variant="ghost" size="xs" disabled={selectedIds.size === 0} onclick={bulkMove}><FolderIcon />{language.folderMoveTo}</ShButton>
                <ShButton variant="ghost" size="xs" disabled={!archiveTargets.some((entry) => !entry.archived) || bulkBusy} onclick={bulkDeactivate}><ArchiveIcon />{language.deactivateCharacter}</ShButton>
                <ShButton variant="destructive" size="xs" disabled={archiveTargets.length === 0 || bulkBusy} onclick={bulkTrash}><TrashIcon />{language.trash}</ShButton>
                <ShButton variant="outline" size="xs" onclick={clearSelection}>{language.clearSelection}</ShButton>
            </div>
        {/if}

        {#if tab === 2}
        <div class="flex-1 min-h-0 overflow-y-auto px-4 pb-4">
            {#if gridList.length === 0 && gridSections.length === 0}
                <div class="py-8 text-center text-sm text-textcolor2">{language.noCharactersFound}</div>
            {:else}
                {#if sort === 'order'}
                    <div class="flex flex-col gap-3">
                        {#each gridSections as section (section.key)}
                            {#if section.items.length === 0 ? section.start <= gridShown : section.start < gridShown}
                                {@const shown = section.items.slice(0, gridShown - section.start)}
                                {#if section.folder}
                                    {@const f = section.folder}
                                    {@const FolderGlyph = (folderDisplayMode(f) === 'icon' ? folderIconComponent(f.nodeOnlyIcon) : undefined) ?? FolderIcon}
                                    <section class="rounded-md border border-darkborderc">
                                        <div class="flex items-center gap-2 px-2 py-2 text-textcolor">
                                            <span class="shrink-0 h-4 w-4 rounded-sm border border-darkborderc {FOLDER_COLOR_CLASS[f.color] ?? 'bg-bgcolor'}"></span>
                                            <FolderGlyph size={16} class="shrink-0 text-textcolor2"/>
                                            <span class="truncate grow text-sm font-medium">{f.name}</span>
                                            <span class="text-xs text-textcolor2">{section.items.length}{section.items.length !== f.data.length ? ` / ${f.data.length}` : ''}</span>
                                        </div>
                                        <div class="px-2 pb-2">
                                            {@render gridSection(shown, section.key, isDeactivatedSystemFolder(f))}
                                            {#if section.items.length === 0}
                                                <div class="text-xs text-textcolor2 text-center py-1">{language.none}</div>
                                            {/if}
                                        </div>
                                    </section>
                                {:else}
                                    {@render gridSection(shown, section.key, false)}
                                {/if}
                            {/if}
                        {/each}
                    </div>
                {:else}
                    {@render gridTiles(incremental.slice(gridList))}
                {/if}
                {#if incremental.hasMore(gridList.length)}
                    <div class="h-1" use:incremental.observeSentinel={gridList.length}></div>
                {/if}
            {/if}
        </div>
        {:else}
        <div class="flex-1 min-h-0 overflow-y-auto px-4 pb-4">
            {#if liveEntries.length === 0}
                <div class="py-8 text-center text-sm text-textcolor2">{language.noCharactersFound}</div>
            {:else if sort === 'order'}
                <CharacterOrderList
                    order={DBState.db.characterOrder}
                    {entries}
                    {visible}
                    narrowing={search.length > 0 || filter !== 'all'}
                    {dragDisabled}
                    reversed={sortReversed}
                    selectable={selectMode}
                    {selectedIds}
                    {activeChaId}
                    {similarityCounts}
                    {duplicateCounts}
                    onOpen={open}
                    onToggleSelect={toggleSelect}
                    {onLayoutChange}
                    {rowMenu}
                    {folderMenu}
                />
            {:else}
                <div class="flex flex-col gap-1">
                    {#each incremental.slice(flatList) as entry (entry.chaId)}
                        <CharacterRow
                            {entry}
                            selectable={selectMode}
                            selected={selectedIds.has(entry.chaId)}
                            active={activeChaId === entry.chaId}
                            similarityCount={similarityCounts.get(entry.chaId) ?? 0}
                            duplicateCount={duplicateCount(entry.chaId)}
                            onOpen={open}
                            onToggleSelect={toggleSelect}
                            menu={rowMenu}
                        />
                    {:else}
                        <div class="py-8 text-center text-sm text-textcolor2">{language.noCharactersFound}</div>
                    {/each}
                    {#if incremental.hasMore(flatList.length)}
                        <div class="h-1" use:incremental.observeSentinel={flatList.length}></div>
                    {/if}
                </div>
            {/if}
        </div>
        {/if}
    {:else}
        <div class="mx-4 mb-3 rounded-md border border-darkborderc bg-bgcolor px-3 py-2 text-xs text-textcolor2">{language.trashDesc}</div>
        <div class="flex flex-wrap items-center gap-2 px-4 pb-3">
            {#if externalSearch === undefined}
                <ShSearchInput bind:value={searchLocal} className="flex-1" />
            {:else}
                <div class="grow"></div>
            {/if}
            <span class="shrink-0 text-xs text-textcolor2">{language.storageShowingOf(trashEntries.length, allTrashEntries.length)}</span>
            <ShButton size="sm" variant="destructive" disabled={redTrashEntries.length === 0} onclick={emptyRedTrash}><TrashIcon />{language.emptyRedTrash(redTrashEntries.length)}</ShButton>
            <ShButton size="sm" variant="destructive" disabled={trashEntries.length === 0} onclick={emptyTrash}><TrashIcon />{language.emptyTrash}</ShButton>
        </div>
        <div class="flex-1 min-h-0 overflow-y-auto px-4 pb-4">
            <div class="flex flex-col gap-1">
                {#each trashEntries as entry (entry.chaId)}
                    <CharacterRow {entry} similarityCount={trashSimilarityCounts.get(entry.chaId) ?? 0} similarityTitle={TRASH_SIMILARITY_TITLE} duplicateCount={duplicateCount(entry.chaId)} onOpen={() => {}} menu={trashMenu} />
                {:else}
                    <div class="py-8 text-center text-sm text-textcolor2">{language.noCharactersFound}</div>
                {/each}
            </div>
        </div>
    {/if}
{/snippet}

{#if inline}
    <div class="flex flex-col h-full w-full">
        {@render body()}
    </div>
{:else}
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="absolute inset-0 z-40 bg-black/50 flex justify-center items-center sm:p-6" onclick={(e) => { if (e.target === e.currentTarget) close() }}>
        <div class="bg-darkbg rounded-md border border-darkborderc flex flex-col w-full max-w-3xl h-full sm:max-h-[90vh] max-sm:rounded-none max-sm:border-0 overflow-hidden">
            {@render body()}
        </div>
    </div>
{/if}
