<script module lang="ts">
    // Ctrl+Q closes this component while Settings is open. Keep its lightweight
    // view state at module scope so returning from a module edit resumes the
    // same catalog position instead of rebuilding it from the top.
    let rememberedModuleMenuSearch = ''
    let rememberedModuleMenuScrollTop = 0
    let rememberedModuleMenuExpanded = new Set<string>()
</script>

<script lang="ts">
    // Chat module picker. Grouped by folder; folder management lives in
    // Settings → Modules. Each row has two scope buttons: chat scope and
    // character scope. Globally enabled modules show a globe instead.
    import { ChevronDownIcon, ChevronRightIcon, CircleCheckIcon, FolderIcon, GlobeIcon, MessageSquareIcon, SettingsIcon, Waypoints, XIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import ShSearchInput from "src/lib/UI/GUI/ShSearchInput.svelte";
    import { filterFolderGroups, groupByFolder, type FolderGroup } from "src/ts/folders";

    import { DBState, ReloadGUIPointer } from 'src/ts/stores.svelte';
    import { selectedCharID } from "src/ts/stores.svelte";
    import { openSettings, SettingsRoute } from "src/ts/routing";
    import { onDestroy, onMount, untrack } from "svelte";
    import { getLatestModuleCatalogPromotion, interleaveModuleCatalogGroups, recordModuleActivation, recordModuleFolderActivation, seedModuleActivationHistory, sortModuleFoldersByActivation, sortModulesByActivation, unpinModuleFavoritesOnce } from "src/ts/process/moduleSort";
    import { listTitleColor, shownMissingAssetCount } from "src/ts/gui/titleColors";
    import { restoreIllustrationPresets } from "src/ts/process/illustrationRun";
    import PairedModuleMark from "src/lib/UI/GUI/PairedModuleMark.svelte";
    import { dropMissingBotModules, forgetModulePair, moduleLinks, recordModulePair } from "src/ts/gui/pairedModules";
    import { syncFavoriteModules, syncLinkedFolders } from "src/ts/process/modules";
    import { isColdModule, wakeModules } from "src/ts/process/moduleCold.svelte";
    interface Props {
        close?: any;
        alertMode?: boolean;
    }
    interface ModuleMenuGroup extends FolderGroup {
        key: string
        promotedRoot?: boolean
    }

    let { close = (i:string) => {}, alertMode = false }: Props = $props();
    let moduleSearch = $state(untrack(() => alertMode ? '' : rememberedModuleMenuSearch))
    let listEl: HTMLDivElement = $state()
    // Folders start collapsed; searching shows matching contents. Root modules
    // are standalone rows, not a synthetic uncategorized folder.
    let expanded = $state<Set<string>>(untrack(() => alertMode ? new Set() : new Set(rememberedModuleMenuExpanded)));

    const query = $derived(moduleSearch.trim())
    const pairedModules = $derived(moduleLinks(DBState.db.modules, DBState.db.characters, DBState.db.nodeOnlyArchivedCharacters ?? []))
    let sortedModules = $derived(sortModulesByActivation(DBState.db.modules, '', {
        fallbackOrders: [
            DBState.db.enabledModules,
            DBState.db.characters[$selectedCharID]?.modules,
            currentChat()?.modules,
        ],
        activationHistory: DBState.db.moduleActivationHistory,
    }))
    let sortedFolders = $derived(sortModuleFoldersByActivation(
        DBState.db.moduleFolders ?? [],
        DBState.db.modules,
        {
            fallbackOrders: [
                DBState.db.enabledModules,
                DBState.db.characters[$selectedCharID]?.modules,
                currentChat()?.modules,
            ],
            activationHistory: DBState.db.moduleActivationHistory,
        },
    ))
    const catalogPromotion = $derived(getLatestModuleCatalogPromotion(
        DBState.db.modules,
        DBState.db.moduleFolders ?? [],
        {
            fallbackOrders: [
                DBState.db.enabledModules,
                DBState.db.characters[$selectedCharID]?.modules,
                currentChat()?.modules,
            ],
            activationHistory: DBState.db.moduleActivationHistory,
        },
    ))
    const groups = $derived.by(() => {
        const grouped = groupByFolder(sortedModules.map(m => m.folderId), sortedFolders)
        const promotedIndex = catalogPromotion && !catalogPromotion.folderId
            ? sortedModules.findIndex((module) => module.id === catalogPromotion.moduleId)
            : -1
        // Favorites hold the top, and under them the modules lit here (on
        // everywhere, in this chat or for this bot), as in the module page.
        const favorites = new Set(sortedModules.flatMap((module, index) => module?.favorite ? [index] : []))
        const chat = currentChat()
        const bot = DBState.db.characters[$selectedCharID]
        const active = new Set(sortedModules.flatMap((module, index) => module
            && (DBState.db.enabledModules.includes(module.id) || !!chat?.modules?.includes(module.id) || !!bot?.modules?.includes(module.id)) ? [index] : []))
        const order = interleaveModuleCatalogGroups(grouped, promotedIndex, catalogPromotion?.folderId, favorites, active)
        const result: ModuleMenuGroup[] = []
        for (const block of order) {
            if (block.kind === 'root') {
                result.push({ folder: null, indexes: block.indexes, key: `root:${block.indexes[0]}`, promotedRoot: true })
            } else {
                const group = grouped.find((item) => item.folder?.id === block.folderId)
                if (group) result.push({ ...group, key: `folder:${block.folderId}` })
            }
        }
        return result
    })

    const searchTexts = $derived(sortedModules.map(p => `${p.name ?? ''}\n${p.description ?? ''}`))
    const visibleGroups = $derived(query ? filterFolderGroups(groups, searchTexts, query) : groups)

    function toggle(key: string) {
        const next = new Set(expanded);
        if (next.has(key)) next.delete(key); else next.add(key);
        expanded = next;
    }

    function currentChat() {
        const character = DBState.db.characters[$selectedCharID]
        return character?.chats?.[character.chatPage]
    }

    function hasMissingAssets(index: number) {
        return shownMissingAssetCount(sortedModules[index]?.sourceInfo) > 0
    }

    function rememberActivation(moduleId: string) {
        DBState.db.moduleActivationHistory = recordModuleActivation(
            seedModuleActivationHistory(
                DBState.db.moduleActivationHistory,
                DBState.db.enabledModules,
                DBState.db.characters[$selectedCharID]?.modules,
                currentChat()?.modules,
            ),
            moduleId,
        )
        DBState.db.moduleFolders = recordModuleFolderActivation(
            DBState.db.moduleFolders ?? [], DBState.db.modules, moduleId,
            { activationHistory: DBState.db.moduleActivationHistory },
        )
        // Turned on here: a stored module brings its body back (moduleCold.svelte.ts).
        void wakeModules([moduleId])
    }

    function toggleChatScope(moduleId: string) {
        const chat = currentChat()
        if (!chat) return
        chat.modules ??= []
        if (chat.modules.includes(moduleId)) chat.modules.splice(chat.modules.indexOf(moduleId), 1)
        else {
            chat.modules.push(moduleId)
            rememberActivation(moduleId)
        }
        chat.modules = chat.modules
        $ReloadGUIPointer += 1
    }

    function toggleCharacterScope(moduleId: string) {
        const character = DBState.db.characters[$selectedCharID]
        if (!character) return
        character.modules ??= []
        if (character.modules.includes(moduleId)) {
            character.modules.splice(character.modules.indexOf(moduleId), 1)
            // Taken off on purpose: no red chain for this pair.
            forgetModulePair(DBState.db.modules, moduleId, character.chaId)
        }
        else {
            character.modules.push(moduleId)
            recordModulePair(DBState.db.modules, [moduleId], character.chaId)
            dropMissingBotModules(character, DBState.db.modules)
        }
        // Gathered first, so 최근순 lifts the folder the module ends up in.
        syncLinkedFolders()
        if (character.modules.includes(moduleId)) rememberActivation(moduleId)
        $ReloadGUIPointer += 1
    }

    function toggleFolderGlobal(indexes: number[]) {
        const ids = indexes.map((index) => sortedModules[index]?.id).filter((id): id is string => !!id)
        if (ids.length === 0) return
        const enabled = new Set(DBState.db.enabledModules)
        if (ids.every((id) => enabled.has(id))) {
            DBState.db.enabledModules = DBState.db.enabledModules.filter((id) => !ids.includes(id))
        } else {
            for (const id of ids) {
                if (!enabled.has(id)) DBState.db.enabledModules.push(id)
                rememberActivation(id)
            }
            DBState.db.enabledModules = [...new Set(DBState.db.enabledModules)]
        }
        $ReloadGUIPointer += 1
    }

    function rememberViewState() {
        if (alertMode) return
        rememberedModuleMenuSearch = moduleSearch
        rememberedModuleMenuExpanded = new Set(expanded)
        rememberedModuleMenuScrollTop = listEl?.scrollTop ?? rememberedModuleMenuScrollTop
    }

    function closePanel(value = '') {
        rememberViewState()
        close(value)
    }

    onMount(() => {
        unpinModuleFavoritesOnce(DBState.db)
        syncFavoriteModules()
        restoreIllustrationPresets()
        const frame = requestAnimationFrame(() => {
            if (!alertMode && listEl) listEl.scrollTop = rememberedModuleMenuScrollTop
            listEl?.focus({ preventScroll: true })
        })
        return () => cancelAnimationFrame(frame)
    })

    onDestroy(rememberViewState)
</script>


<div class="absolute w-full h-full z-40 bg-black/50 flex justify-center items-center">
    <div class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl w-full max-h-full overflow-hidden max-sm:w-full max-sm:h-full max-sm:max-w-none max-sm:rounded-none">
        <div class="flex items-center text-textcolor">
            <h2 class="mt-0 mb-0 text-lg">{language.modules}</h2>
            <div class="grow flex justify-end">
                <button aria-label={language.close} class="text-textcolor2 hover:text-primary rounded-md p-1 cursor-pointer" onclick={() => {
                    closePanel()
                }}>
                    <XIcon size={24}/>
                </button>
            </div>
        </div>

        <span class="text-sm text-textcolor2">{language.chatModulesInfo}</span>

        <ShSearchInput bind:value={moduleSearch} className="my-2" />

        <!-- A real focusable scroll region keeps the scrollbar and PageUp/
             PageDown/arrow-key scrolling available in the Ctrl+Q panel. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div bind:this={listEl} role="region" aria-label={language.modules} tabindex="0" class="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 outline-none focus:ring-1 focus:ring-primary/40">
        {#if !visibleGroups.length || !sortedModules.length}
            <p role="status" class="text-textcolor2 text-sm text-center py-6">{query ? language.searchNoResults : language.noModules}</p>
        {/if}
        {#each visibleGroups as group (group.key)}
            {@const visible = group.indexes}
            {@const key = group.folder?.id ?? ''}
            {@const hasHeader = !!group.folder}
            {@const open = !hasHeader || !!query || expanded.has(key)}
            {#if visible.length > 0}
                {#if hasHeader}
                    {@const activeCount = visible.filter((index) => DBState.db.enabledModules.includes(sortedModules[index]?.id)).length}
                    <div class="flex items-center gap-2 w-full rounded-md px-2 mt-1 border-t border-darkborderc text-textcolor select-none">
                        <button type="button" aria-expanded={open} disabled={!!query}
                            class="flex min-w-0 grow items-center gap-2 rounded-md py-2 enabled:cursor-pointer enabled:hover:bg-selected/30"
                            onclick={() => toggle(key)}>
                            {#if !query}
                                {#if open}<ChevronDownIcon size={16} class="shrink-0 text-textcolor2"/>{:else}<ChevronRightIcon size={16} class="shrink-0 text-textcolor2"/>{/if}
                            {/if}
                            <FolderIcon size={16} class="shrink-0 text-textcolor2"/>
                            <span class="grow text-left truncate {group.folder ? '' : 'text-textcolor2'}" style:color={listTitleColor(group.folder?.titleColor, visible.some(hasMissingAssets))}>{#if visible.some(hasMissingAssets)}<span aria-label="에셋 누락" title="에셋 누락">❗</span> {/if}{group.folder?.favorite ? '★ ' : ''}{group.folder?.name ?? language.folderUncategorized}</span>
                        </button>
                        {#if !alertMode}
                            <button
                                class="shrink-0 rounded-sm p-1 {activeCount > 0 ? 'text-emerald-500 bg-emerald-500/15' : 'text-textcolor2 hover:text-primary'}"
                                title={`폴더 모듈 전체 활성화 (${activeCount}/${visible.length})`}
                                aria-label={`폴더 모듈 전체 활성화 (${activeCount}/${visible.length})`}
                                onclick={(event) => { event.stopPropagation(); toggleFolderGlobal(visible) }}
                            ><GlobeIcon size={16}/></button>
                        {/if}
                        <span class="text-xs {activeCount > 0 ? 'text-emerald-500' : 'text-textcolor2'}">{activeCount > 0 ? `${activeCount}/` : ''}{visible.length}</span>
                    </div>
                {/if}
                {#each open ? visible : [] as i}
                    {@const rmodule = sortedModules[i]}
                    {@const isGlobal = DBState.db.enabledModules.includes(rmodule.id)}
                    {@const inChat = currentChat()?.modules?.includes(rmodule.id) ?? false}
                    {@const inCharacter = DBState.db.characters[$selectedCharID]?.modules?.includes(rmodule.id) ?? false}
                    <!-- Chat and character scope are separate buttons: the old
                         right-click / long-press toggle is not reachable on iOS
                         (Safari fires no contextmenu on long press). -->
                    <div class="flex items-center gap-2 text-textcolor border-t border-darkborderc p-2 {group.promotedRoot ? 'pl-2' : 'pl-7'}">
                        {#if rmodule.mcp}
                            <Waypoints size={18} class="shrink-0 text-textcolor2" />
                        {/if}
                        <span class="min-w-0 grow truncate {!alertMode && isGlobal ? 'text-textcolor2' : ''}" class:stored-module-muted={isColdModule(rmodule)} title={isColdModule(rmodule) ? language.moduleColdBadge : undefined} style:color={listTitleColor(rmodule.titleColor, hasMissingAssets(i))}>{#if hasMissingAssets(i)}<span aria-label="에셋 누락" title="에셋 누락">❗</span> {/if}<PairedModuleMark link={pairedModules.get(rmodule.id)} />{rmodule.favorite ? '★ ' : ''}{rmodule.name}</span>
                        {#if alertMode}
                            <button class="text-textcolor2 cursor-pointer hover:text-success transition-colors shrink-0" onclick={(e) => {
                                e.stopPropagation()
                                close(rmodule.id)
                            }}>
                                <CircleCheckIcon size={18}/>
                            </button>
                        {:else if isGlobal}
                            <!-- Globally enabled: always on, managed in Settings > Modules.
                                 Shown explicitly so the row does not read as "off". -->
                            <span class="shrink-0 p-1 rounded-sm text-emerald-500 bg-emerald-500/15" title={language.moduleScopeGlobal} aria-label={language.moduleScopeGlobal}>
                                <GlobeIcon size={18}/>
                            </span>
                        {:else}
                            <button class="shrink-0 cursor-pointer p-1 rounded-sm {inChat ? 'text-blue-500 bg-blue-500/15' : 'text-textcolor2 hover:text-blue-400'}"
                                title={language.moduleScopeChat} aria-label={language.moduleScopeChat} aria-pressed={inChat}
                                onclick={(e) => { e.stopPropagation(); toggleChatScope(rmodule.id) }}>
                                <MessageSquareIcon size={18}/>
                            </button>
                            <!-- MODULE-CHAT-MENU-BOT-GLOBE (2026-11-23): an orange globe, as the side
                                 module panel draws a bot's own module, not the chain of 2026-10-27
                                 (the user's request: "링크>지구본 이모지로 바꾸자 색도 사이드탭처럼 주황색으로"). -->
                            <button class="shrink-0 cursor-pointer p-1 rounded-sm {inCharacter ? 'text-amber-500 bg-amber-500/15' : 'text-textcolor2 hover:text-amber-400'}"
                                title={language.moduleScopeCharacter} aria-label={language.moduleScopeCharacter} aria-pressed={inCharacter}
                                onclick={(e) => { e.stopPropagation(); toggleCharacterScope(rmodule.id) }}>
                                <GlobeIcon size={18}/>
                            </button>
                        {/if}
                    </div>
                {/each}
            {/if}
        {/each}
        </div>
        <button class="mt-3 pt-2 shrink-0 w-full border-t border-darkborderc flex items-center gap-2 text-sm text-textcolor2 hover:text-primary cursor-pointer"
            onclick={() => { rememberViewState(); openSettings(SettingsRoute.Module); close('') }}>
            <SettingsIcon size={16}/><span>{language.moduleManage}</span>
        </button>
    </div>
</div>

<style>
    /* A stored module (moduleCold.svelte.ts), dimmed as in the catalog. */
    .stored-module-muted {
        opacity: 0.6;
    }
    .break-any{
        word-break: normal;
        overflow-wrap: anywhere;
    }
</style>
