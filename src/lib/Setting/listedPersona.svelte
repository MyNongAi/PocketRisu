<script lang="ts">
    import { Dialog } from 'bits-ui';
    import { handleDialogCloseAutoFocus } from 'src/lib/UI/GUI/dialogFocusPolicy';
    import { ChevronDownIcon, ChevronRightIcon, Clock3Icon, CornerDownRightIcon, FolderIcon, ImageIcon, SettingsIcon, StarIcon, Trash2Icon, UserRoundIcon, XIcon } from "@lucide/svelte";
    import { language } from "../../lang";
    import { DBState, selectedCharID } from 'src/ts/stores.svelte';
    import { changeUserPersona, ensureBlankPersonaIndex, removePersona, setUserPersonaImage, type PersonaTextFields } from "src/ts/persona";
    import { editPersonaTarget, editPersonaText } from "src/ts/personaTextEdit";
    import { PERSONA_IMAGE_EXTENSIONS } from "src/ts/personaImage";
    import { boundPersona, keepsNameOnly, nameOnlyName, setNameOnlyName } from "src/ts/nameOnlyPersona";
    import { compareRecentlyApplied, loadPersonaSort, savePersonaSort, sortPersonaGroups, type PersonaSortMode } from "src/ts/personaSort";
    import { v4 } from "uuid";
    import { selectSingleFile } from "src/ts/util";
    import { alertError } from "src/ts/alert";
    import ShSearchInput from "src/lib/UI/GUI/ShSearchInput.svelte";
    import { filterFolderGroups, groupByFolder, nestGroups, shownInside } from "src/ts/folders";
    import { openSettings, SettingsRoute } from "src/ts/routing";
    import LazyAssetPreview from "src/lib/Others/LazyAssetPreview.svelte";
    import ShContextMenu from "src/lib/UI/GUI/ShContextMenu.svelte";
    import ShDropdownMenuItem from "src/lib/UI/GUI/ShDropdownMenuItem.svelte";
    import ResizeCorner from "src/lib/UI/GUI/ResizeCorner.svelte";

    interface Props {
        close?: () => void;
        onSelect?: ((index: number) => void) | null;
    }

    let { close = () => {}, onSelect = null }: Props = $props();
    let searchQuery = $state('');
    let expanded = $state<Set<string>>(new Set());

    const query = $derived(searchQuery.trim());
    const bindingMode = $derived(onSelect !== null);
    const boundId = $derived.by(() => {
        if (!bindingMode) return '';
        const char = DBState.db.characters?.[$selectedCharID];
        return char?.chats?.[char?.chatPage]?.bindedPersona ?? '';
    });
    const boundIndex = $derived(boundId ? DBState.db.personas.findIndex((persona) => persona.id === boundId) : -1);
    // The chat binds a name with no persona behind it (nameOnlyPersona.ts):
    // no card in the list is it, and neither is "default".
    const boundNameOnly = $derived(boundIndex < 0 && nameOnlyName(DBState.db, boundId) !== undefined);
    const highlightIndex = $derived(bindingMode ? boundIndex : DBState.db.selectedPersona);
    // Registered or last applied first; the persona tab shares the choice.
    let sortMode = $state<PersonaSortMode>(loadPersonaSort());
    function toggleSort() {
        sortMode = sortMode === 'recent' ? 'registered' : 'recent';
        savePersonaSort(sortMode);
    }
    const groups = $derived(sortPersonaGroups(groupByFolder(
        DBState.db.personas.map((persona) => persona.folderId),
        DBState.db.personaFolders ?? [],
    ), DBState.db.personas, DBState.db.personaFolders ?? [], sortMode));
    // A folder shown inside another (made in the persona tab) sits under it,
    // indented, and opens and closes with it.
    const nestedGroups = $derived(nestGroups(groups, DBState.db.personaFolders ?? []));
    const searchTexts = $derived(DBState.db.personas.map(p => `${p.name ?? ''}\n${p.note ?? ''}`));
    const visibleGroups = $derived(query ? filterFolderGroups(groups, searchTexts, query) : groups);
    const visibleByKey = $derived(new Map(visibleGroups.map((group) => [
        group.folder?.id ?? '', group.indexes.filter(i => !DBState.db.personas[i]?.nodeOnlyBlank),
    ])));
    const visibleIndexes = $derived(new Set([...visibleByKey.values()].flat()));
    /** Personas shown in the folders inside the folder `key`. */
    function childTotal(key: string) {
        const folders = DBState.db.personaFolders ?? [];
        return nestedGroups
            .filter(({ group, depth }) => depth === 1 && shownInside(group.folder, folders) === key)
            .reduce((count, { group }) => count + (visibleByKey.get(group.folder?.id ?? '')?.length ?? 0), 0);
    }

    // One-tap row at the top: "default" (binding only), the blank persona and
    // the favorited personas.
    const favorites = $derived(DBState.db.personas
        .map((persona, index) => ({ persona, index }))
        .filter(({ persona, index }) => persona.favorite && visibleIndexes.has(index))
        .sort(sortMode === 'recent' ? (left, right) => compareRecentlyApplied(DBState.db.personas)(left.index, right.index) : () => 0));
    const blankIndex = $derived(DBState.db.personas.findIndex((persona) => persona.nodeOnlyBlank));

    function selectBlank() {
        select(ensureBlankPersonaIndex());
    }

    function isOpen(key: string) {
        return !!query || (key === '' ? !expanded.has(key) : expanded.has(key));
    }

    function toggle(key: string) {
        const next = new Set(expanded);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        expanded = next;
    }

    // Binding mode (the chat sidebar): a tap binds the persona and opens the
    // edit tab for it instead of closing; only X (or back/Escape) closes.
    // Editing the blank persona leaves it blank and makes a new persona with
    // the edit, bound to the chat in its place.
    // The popup opens on the edit tab: for the bound persona, or, when the
    // chat uses the default, for the global persona, which it then edits
    // (the user's requests, 2026-10-09 and 2026-10-13).
    let tab = $state<'list' | 'edit'>('edit');
    // null: the chat uses the default; the edit tab edits the global persona.
    let editId = $state<string | null>(null);
    $effect.pre(() => {
        if (!bindingMode || editId !== null) return;
        if (boundIndex >= 0) editId = DBState.db.personas[boundIndex]?.id ?? null;
        else if (boundNameOnly) editId = boundId;
    });
    const editIndex = $derived(editId
        ? DBState.db.personas.findIndex((persona) => persona.id === editId)
        : bindingMode ? DBState.db.selectedPersona : -1);
    const editingDefault = $derived(bindingMode && editId === null);
    // Editing the chat's name-only binding: a name and nothing else.
    const editNameOnly = $derived(!!editId && editIndex < 0 && nameOnlyName(DBState.db, editId) !== undefined);
    const editPersona = $derived(editIndex >= 0 ? DBState.db.personas[editIndex] : editNameOnly ? boundPersona(DBState.db, editId) ?? null : null);
    const globalPersonaName = $derived(DBState.db.personas[DBState.db.selectedPersona]?.name || 'User');

    function select(index: number) {
        if (onSelect) onSelect(index);
        else changeUserPersona(index);
        if (!bindingMode) {
            close();
            return;
        }
        editId = index >= 0 ? (DBState.db.personas[index]?.id ?? null) : null;
        tab = 'edit';
    }

    /** Binds the chat to the name-only binding `id`; the edit tab stays on it. */
    function bindNameOnly(id: string) {
        const char = DBState.db.characters?.[$selectedCharID];
        const chat = char?.chats?.[char?.chatPage];
        if (!chat) return;
        chat.bindedPersona = id;
        editId = id;
    }

    function editContext() {
        return {
            db: DBState.db,
            index: editIndex,
            nameOnlyId: editNameOnly ? editId : null,
            followsDefault: editingDefault,
            onBind: (index: number) => {
                onSelect?.(index);
                editId = DBState.db.personas[index]?.id ?? null;
            },
        };
    }

    // A name alone is no persona (the user's request, 2026-10-31): typed on
    // the blank persona the chat binds, it becomes the chat's name-only
    // binding, out of every persona list; a description, note or image
    // makes it a persona.
    function editText(patch: PersonaTextFields) {
        if (keepsNameOnly(patch) && patch.name !== undefined) {
            if (editNameOnly && editId) {
                setNameOnlyName(DBState.db, editId, patch.name);
                return;
            }
            if (!editingDefault && DBState.db.personas[editIndex]?.nodeOnlyBlank) {
                const id = v4();
                setNameOnlyName(DBState.db, id, patch.name);
                bindNameOnly(id);
                return;
            }
        }
        editPersonaText(editContext(), patch);
    }

    async function changeIcon() {
        if (editIndex < 0 && !editNameOnly) return;
        const picked = await selectSingleFile([...PERSONA_IMAGE_EXTENSIONS]);
        if (!picked) return;
        const { index } = editPersonaTarget(editContext());
        if (index < 0) return;
        try {
            await setUserPersonaImage(picked.data, index);
        } catch (error) {
            alertError(error);
        }
    }

    // A persona's right-click menu (long press on touch): remove it.
    async function deletePersona(index: number) {
        const id = DBState.db.personas[index]?.id;
        if (!await removePersona(index)) return;
        if (id && editId === id) editId = null;
    }

    function onEscapeKeydown(event: KeyboardEvent) {
        // Leave Escape to the IME or the open persona context menu.
        if (event.isComposing || document.querySelector('[role="menu"]')) event.preventDefault();
    }
</script>

<!-- A persona's right-click menu (long press on touch); the blank persona and
     "default" have none. -->
{#snippet personaMenuItems(index: number)}
    <ShDropdownMenuItem variant="destructive" onSelect={() => { void deletePersona(index) }}><Trash2Icon /><span>{language.remove}</span></ShDropdownMenuItem>
{/snippet}

<Dialog.Root open={true} onOpenChange={open => { if (!open) close() }}>
<div class="absolute inset-0 z-40 flex items-center justify-center bg-black/55 p-3 sm:p-6">
    <Dialog.Content
        class="[word-break:normal] wrap-anywhere flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-darkborderc bg-darkbg shadow-2xl"
        interactOutsideBehavior={bindingMode ? 'ignore' : 'close'}
        onCloseAutoFocus={handleDialogCloseAutoFocus}
        {onEscapeKeydown}
    >
        <div class="flex shrink-0 items-center border-b border-darkborderc px-4 py-3 text-textcolor">
            <Dialog.Title level={2} class="mt-0 mb-0 font-bold">{language.persona}</Dialog.Title>
            <!-- Keep Close first in the focus order and on the right of the tabs. -->
            <div class="order-last grow flex justify-end">
                <button type="button" aria-label={language.close} class="text-textcolor2 hover:text-primary rounded-md p-1 cursor-pointer" onclick={close}>
                    <XIcon size={24}/>
                </button>
            </div>
            {#if bindingMode}
                <div class="ml-3 flex rounded-md border border-darkborderc p-0.5 text-sm" role="tablist">
                    <button type="button" role="tab" aria-selected={tab === 'list'} class="rounded px-2.5 py-0.5 {tab === 'list' ? 'bg-selected text-textcolor' : 'text-textcolor2 hover:text-textcolor'}" onclick={() => tab = 'list'}>{language.personaBindTabList}</button>
                    <button type="button" role="tab" aria-selected={tab === 'edit'} class="rounded px-2.5 py-0.5 {tab === 'edit' ? 'bg-selected text-textcolor' : 'text-textcolor2 hover:text-textcolor'}" onclick={() => tab = 'edit'}>{language.personaBindTabEdit}</button>
                </div>
            {/if}
        </div>

        {#if bindingMode && tab === 'edit'}
        <div class="min-h-0 flex-1 overflow-y-auto p-4" data-persona-bind-edit>
            {#if !editPersona}
                <p class="text-sm text-textcolor2">{language.personaBindEditInherit.replace('{}', globalPersonaName)}</p>
            {:else}
                <div class="flex flex-wrap items-start gap-4">
                    <button
                        type="button"
                        class="group relative h-28 w-28 shrink-0 overflow-hidden rounded-md border border-darkborderc bg-selected/45 hover:border-primary"
                        title={language.personaBindChangeImage}
                        aria-label={language.personaBindChangeImage}
                        onclick={changeIcon}
                    >
                        {#if editPersona.icon}
                            {#key editPersona.icon}
                                <LazyAssetPreview path={editPersona.icon} kind="image" alt={editPersona.name || 'User'} mediaClass="h-full w-full object-cover" wrapperClass="h-full w-full" rootMargin="160px" />
                            {/key}
                        {:else}
                            <div class="flex h-full w-full items-center justify-center text-textcolor2"><UserRoundIcon size={36} /></div>
                        {/if}
                        <span class="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 bg-darkbg/80 py-0.5 text-[10px] text-textcolor opacity-80 group-hover:opacity-100"><ImageIcon size={12} />{language.personaBindChangeImage}</span>
                    </button>
                    <div class="flex min-w-0 grow basis-48 flex-col gap-3">
                        <label class="flex flex-col gap-1">
                            <span class="text-xs text-textcolor2">{language.name}</span>
                            <input class="risu-field-border rounded-md bg-transparent px-3 py-1.5 text-sm text-textcolor outline-none" value={editPersona.name} oninput={(e) => editText({ name: e.currentTarget.value })} />
                        </label>
                        <label class="flex flex-col gap-1">
                            <span class="text-xs text-textcolor2">{language.note}</span>
                            <input class="risu-field-border rounded-md bg-transparent px-3 py-1.5 text-sm text-textcolor outline-none" value={editPersona.nodeOnlyBlank ? '' : (editPersona.note ?? '')} oninput={(e) => editText({ note: e.currentTarget.value })} />
                        </label>
                    </div>
                </div>
                <label class="relative mt-3 flex flex-col gap-1">
                    <span class="text-xs text-textcolor2">{language.description}</span>
                    <textarea class="risu-field-border min-h-48 resize-none rounded-md bg-transparent px-3 py-2 text-sm text-textcolor outline-none" rows="10" placeholder={`Put the description of this persona here.\nExample: [<user> is a 20 year old girl.]`} value={editPersona.personaPrompt} oninput={(e) => editText({ personaPrompt: e.currentTarget.value })}></textarea>
                    <ResizeCorner />
                </label>
                <p class="mt-2 text-xs text-textcolor2">{editingDefault
                    ? (editPersona.nodeOnlyBlank ? language.personaBindEditDefaultBlank : language.personaBindEditDefault)
                    : editNameOnly ? language.personaBindEditNameOnly
                    : (editPersona.nodeOnlyBlank ? language.personaBindEditBlank : language.personaBindEditShared)}</p>
            {/if}
        </div>
        {:else}
        <div class="mx-4 mt-3 flex shrink-0 items-center gap-2">
            <ShSearchInput bind:value={searchQuery} placeholder={language.personaSearch} className="flex-1" />
            <button
                type="button"
                aria-pressed={sortMode === 'recent'}
                title={language.personaSortRecent}
                onclick={toggleSort}
                class="flex shrink-0 items-center gap-1 rounded-md border px-2 py-1.5 text-xs {sortMode === 'recent' ? 'border-primary bg-primary/15 text-textcolor' : 'border-darkborderc text-textcolor2 hover:text-textcolor'}"
                data-persona-sort
            >
                <Clock3Icon size={14}/><span>{language.personaSortRecent}</span>
            </button>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto p-4">
            <div class="mb-3 flex flex-wrap content-start gap-3">
                {#if bindingMode}
                    <button
                        type="button"
                        aria-label={language.memoryPresetInherit}
                        aria-pressed={boundIndex < 0 && !boundNameOnly}
                        onclick={() => select(-1)}
                        class={`flex min-h-20 w-20 items-center justify-center rounded-md border p-2 text-center text-xs font-semibold text-textcolor shadow-lg hover:border-primary hover:bg-primary/10
                            ${boundIndex < 0 && !boundNameOnly ? 'border-primary ring-2 ring-primary/40' : 'border-darkborderc bg-selected/20'}`}
                    >
                        {language.memoryPresetInherit}
                    </button>
                {/if}
                <button
                    type="button"
                    aria-label={language.personaBlankBind}
                    title={language.personaBlankBind}
                    aria-pressed={blankIndex >= 0 && blankIndex === highlightIndex}
                    onclick={selectBlank}
                    class={`flex min-h-20 w-20 flex-col items-center justify-center gap-1 rounded-md border p-2 text-center text-xs font-semibold text-textcolor shadow-lg hover:border-primary hover:bg-primary/10
                        ${blankIndex >= 0 && blankIndex === highlightIndex ? 'border-primary ring-2 ring-primary/40' : 'border-darkborderc bg-selected/20'}`}
                >
                    <UserRoundIcon size={20} class="text-textcolor2" />
                    {language.personaBlank}
                </button>
                {#each favorites as { persona, index } (persona.id ?? index)}
                    <ShContextMenu>
                    {#snippet items()}{@render personaMenuItems(index)}{/snippet}
                    {#snippet trigger(props)}
                    <button
                        {...props}
                        type="button"
                        aria-label={persona.name || 'User'}
                        aria-pressed={index === highlightIndex}
                        onclick={() => select(index)}
                        class={`group relative h-20 w-20 shrink-0 cursor-pointer overflow-hidden rounded-md border bg-selected/20 text-textcolor shadow-lg transition-colors hover:border-primary hover:bg-primary/10
                            ${index === highlightIndex ? 'border-primary ring-2 ring-primary/40' : 'border-darkborderc'}`}
                    >
                        <div class="relative h-full w-full overflow-hidden bg-selected/45">
                            {#if persona.icon}
                                <LazyAssetPreview
                                    path={persona.icon}
                                    kind="image"
                                    alt={persona.name || 'User'}
                                    mediaClass="h-full w-full object-cover"
                                    wrapperClass="h-full w-full"
                                    rootMargin="160px"
                                />
                            {:else}
                                <div class="flex h-full w-full items-center justify-center p-2 text-center text-xs font-semibold leading-tight text-textcolor">
                                    <span class="line-clamp-4 wrap-break-word">{persona.name || 'User'}</span>
                                </div>
                            {/if}
                            <StarIcon size={14} class="absolute right-1 top-1 fill-yellow-400 text-yellow-400" />
                            {#if persona.icon}
                                <span class="absolute inset-x-0 bottom-0 truncate bg-darkbg/80 px-1 text-[10px]">{persona.name || 'User'}</span>
                            {/if}
                        </div>
                    </button>
                    {/snippet}
                    </ShContextMenu>
                {/each}
            </div>

            {#if !visibleIndexes.size}
                <p role="status" class="text-textcolor2 text-sm text-center py-6">{query ? language.searchNoResults : language.none}</p>
            {/if}
            {#each nestedGroups as { group, depth } (group.folder?.id ?? '')}
                {@const key = group.folder?.id ?? ''}
                {@const visible = visibleByKey.get(key) ?? []}
                {@const parentKey = depth === 1 ? shownInside(group.folder, DBState.db.personaFolders ?? []) : undefined}
                {@const total = visible.length + (depth === 0 && group.folder ? childTotal(key) : 0)}
                {@const open = isOpen(key)}
                {#if total > 0 && (!parentKey || isOpen(parentKey))}
                    <button
                        type="button"
                        aria-expanded={open} disabled={!!query}
                        class="mt-1 flex w-full enabled:cursor-pointer select-none items-center gap-2 rounded-md py-2 pr-2 text-textcolor enabled:hover:bg-selected/30 {depth ? 'pl-6' : 'pl-2'}"
                        onclick={() => toggle(key)}
                    >
                        {#if depth}<CornerDownRightIcon size={14} class="shrink-0 text-textcolor2"/>{/if}
                        {#if !query}
                            {#if open}<ChevronDownIcon size={16} class="shrink-0 text-textcolor2"/>{:else}<ChevronRightIcon size={16} class="shrink-0 text-textcolor2"/>{/if}
                        {/if}
                        <FolderIcon size={16} class="shrink-0 text-textcolor2"/>
                        <span class="grow truncate text-left {group.folder ? '' : 'text-textcolor2'}">{group.folder?.name ?? language.folderUncategorized}</span>
                        <span class="text-xs text-textcolor2">{total}</span>
                    </button>

                    {#if open && visible.length > 0}
                        <div class="flex content-start flex-wrap gap-3 pb-3 pt-1 pr-2 {depth ? 'pl-10' : 'pl-2'}">
                            {#each visible as i}
                                {@const persona = DBState.db.personas[i]}
                                <ShContextMenu>
                                {#snippet items()}{@render personaMenuItems(i)}{/snippet}
                                {#snippet trigger(props)}
                                <button
                                    {...props}
                                    type="button"
                                    aria-label={persona.name || 'User'}
                                    aria-pressed={i === highlightIndex}
                                    onclick={() => select(i)}
                                    class={`group relative h-20 w-20 shrink-0 cursor-pointer overflow-hidden rounded-md border bg-selected/20 text-textcolor shadow-lg transition-colors hover:border-primary hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-primary
                                        ${i === highlightIndex ? 'border-primary ring-2 ring-primary/40' : 'border-darkborderc'}`}
                                >
                                    <div class="relative h-full w-full overflow-hidden bg-selected/45">
                                        {#if persona.icon}
                                            <LazyAssetPreview
                                                path={persona.icon}
                                                kind="image"
                                                alt={persona.name || 'User'}
                                                mediaClass="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                                                wrapperClass="h-full w-full"
                                                rootMargin="160px"
                                            />
                                        {:else}
                                            <div class="flex h-full w-full items-center justify-center p-2 text-center text-xs font-semibold leading-tight text-textcolor">
                                                <span class="line-clamp-4 wrap-break-word">{persona.name || 'User'}</span>
                                            </div>
                                        {/if}
                                        {#if persona.sourceInfo?.label}
                                            <span class="absolute right-1 bottom-1 max-w-[calc(100%-0.5rem)] truncate rounded-full bg-darkbg/85 px-1.5 py-0.5 text-[9px] text-textcolor">
                                                {persona.sourceInfo.label}
                                            </span>
                                        {/if}
                                    </div>
                                </button>
                                {/snippet}
                                </ShContextMenu>
                            {/each}
                        </div>
                    {/if}
                {/if}
            {/each}
        </div>

        <button
            type="button"
            class="mx-4 mb-3 flex shrink-0 cursor-pointer items-center gap-2 border-t border-darkborderc pt-2 text-sm text-textcolor2 hover:text-primary"
            onclick={() => { close(); openSettings(SettingsRoute.Persona); }}
        >
            <SettingsIcon size={16}/><span>{language.personaManage}</span>
        </button>
        {/if}
    </Dialog.Content>
</div>
</Dialog.Root>
