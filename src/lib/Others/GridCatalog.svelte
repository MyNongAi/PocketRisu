<script lang="ts">
    import { matchesCatalogText } from "src/ts/gui/catalogSearch";
    import { cancelCharacterChatPrefetch, changeChar, getCharThumbnail, prefetchCharacterChat, removeChar, scheduleCharacterChatPrefetch } from "../../ts/characters";
    import { isPendingArchive } from "../../ts/characterArchiveQueue.svelte";
    import { archiveCharacter, deleteTrashedCharacter, promptActivateCharacter, restoreTrashedCharacter, trashDeactivatedCharacter } from "../../ts/characterArchive";
    import { type Database } from "../../ts/storage/database.svelte";
    import { onDestroy, onMount } from "svelte";
    import { DBState } from 'src/ts/stores.svelte';
    import { findCharacterIndexbyId } from "../../ts/util";
    import BarIcon from "../SideBars/BarIcon.svelte";
    import { ArrowLeft, MessageSquareIcon, InfoIcon, User, SquareMousePointer, TrashIcon, Undo2Icon } from "@lucide/svelte";
    import { selectedCharID } from "../../ts/stores.svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { language } from "src/lang";
    import { makeAgoText, parseMultilangString } from "src/ts/util";
    import { checkCharOrder } from "src/ts/globalApi.svelte";
    import { exportChar } from "src/ts/characterCards";
    import { alertConfirm, alertError, alertSelect, type AlertAction } from "src/ts/alert";
    import { botHasModules, findModulesOfBot } from "src/ts/gui/pairFinder";
    import { isFolderEntry, moveCharacterToFolder, setHidden } from "src/ts/characterOrder";
    import { syncFavoritesWithFolderMoves } from "src/ts/favoritesFolder";
    import { isDeactivatedSystemFolder } from "src/ts/deactivatedCharacterFolders";
    import MobileCharacters from "../Mobile/MobileCharacters.svelte";
    import { getCharacterAssetCount } from "src/ts/gui/characterAssetCount";
    import { localOriginOf, resolveCharacterSourceBadge } from "src/ts/gui/characterSourceBadge";
    import { openItemInfo } from "src/ts/gui/itemInfo";
    import { isRealmAssetRecoveryAvailable, isRedListTitle, listTitleColor, shownMissingAssetCount } from "src/ts/gui/titleColors";
    import VirtualGrid from "../UI/Virtual/VirtualGrid.svelte";
    import VirtualList from "../UI/Virtual/VirtualList.svelte";
    import { buildCharacterNameSimilarityCounts, buildExactCharacterDuplicateCounts, buildTrashNameSimilarityCounts, countCatalogCharacters, TRASH_SIMILARITY_TITLE } from "src/ts/gui/characterCatalogMetrics";
    import { formatImportedDate } from "src/ts/gui/importedDate";
    import { characterRings } from "src/ts/gui/characterRings.svelte";

    interface Props { endGrid?: () => void }
    let { endGrid = () => {} }: Props = $props();
    let search = $state('')
    let selected = $state(3)
    let duplicateCounts = $state<Map<string, number> | null>(null)
    let duplicateScanGeneration = 0

    function selectAndClose(index = -1){ changeChar(index); endGrid() }

    type CatalogEntry = {
        image:string; index:number; name:string; desc:string; chaId:string; archived:boolean;
        assetCount:number; sourceBadge:string; sourceRecorded:boolean;
        chats:number; interaction:number; agoText:string;
        missingAssetCount:number; realmRecoveryAvailable:boolean; titleColor?:string;
        hidden:boolean; importedLabel:string;
    }

    async function openChar(char: CatalogEntry){
        if(char.archived){
            const opened = await promptActivateCharacter(char.chaId)
            if(opened) endGrid()
            return
        }
        selectAndClose(char.index)
    }

    async function moveToFolderPrompt(chaId:string){
        // The idle-age folders of deactivated characters are filled automatically, never by hand.
        const folders = DBState.db.characterOrder.filter(isFolderEntry).filter((entry) => !isDeactivatedSystemFolder(entry))
        // "No folder" first, then the folders (the user's request, 2026-10-05).
        const options = [language.noFolder, ...folders.map((folder) => folder.name), language.cancel]
        const selected = Number.parseInt(await alertSelect(options))
        if(!Number.isInteger(selected) || selected >= options.length - 1) return
        const folderId = selected === 0 ? undefined : folders[selected - 1].id
        const next = moveCharacterToFolder(DBState.db.characterOrder, chaId, folderId)
        syncFavoritesWithFolderMoves(DBState.db.characterOrder, next, DBState.db.characters)
        DBState.db.characterOrder = next
        checkCharOrder()
    }

    async function openGridContextMenu(char:CatalogEntry, event:MouseEvent | KeyboardEvent){
        event.preventDefault()
        event.stopPropagation()
        const labels:(string | AlertAction)[] = []
        const actions:Array<() => void | Promise<void>> = []
        const add = (label:string, action:() => void | Promise<void>, variant?:'destructive') => {
            labels.push(variant ? { label, variant } : label)
            actions.push(action)
        }

        add(language.openCharacter, () => openChar(char))
        add(char.hidden ? language.showInSidebar : language.hideFromSidebar, () => {
            DBState.db.nodeOnlyHiddenCharacterIds = setHidden(
                DBState.db.nodeOnlyHiddenCharacterIds ?? [],
                [char.chaId],
                !char.hidden,
            )
        })
        add(language.folderMoveTo, () => moveToFolderPrompt(char.chaId))
        if(char.archived){
            add(language.activateCharacter, () => openChar(char))
            add(language.moveToTrash, async () => {
                if(await alertConfirm(language.moveToTrashConfirm + char.name)) trashDeactivatedCharacter(char.chaId)
            }, 'destructive')
        }
        else{
            add('정보 (색·표시)', () => openItemInfo('character', char.chaId))
            add(language.deactivateCharacter, async () => { await archiveCharacter(char.index) })
            add(language.exportCharacter, async () => { await exportChar(char.index) })
            if(botHasModules(char.chaId)) add(language.pairFindModule, () => { endGrid(); void findModulesOfBot(char.chaId) })
            add(language.moveToTrash, () => removeChar(char.chaId, char.name), 'destructive')
        }
        const selected = Number.parseInt(await alertSelect([...labels, language.cancel]))
        if(!Number.isInteger(selected) || selected < 0 || selected >= actions.length) return
        await actions[selected]()
    }

    // Trash rows: a trashed deactivated character, or a legacy live one.
    function restoreTrashEntry(char: CatalogEntry){
        if(char.archived){
            restoreTrashedCharacter(char.chaId)
            return
        }
        const idx = findCharacterIndexbyId(char.chaId)
        if(idx !== -1){
            DBState.db.characters[idx].trashTime = undefined
            checkCharOrder()
        }
    }

    async function deleteTrashEntry(char: CatalogEntry){
        if(!char.archived){
            await removeChar(char.chaId, char.name, 'permanent')
            return
        }
        if(!await alertConfirm(language.removeConfirm + char.name)) return
        if(!await alertConfirm(language.removeConfirm2 + char.name)) return
        try {
            await deleteTrashedCharacter(char.chaId)
        } catch (error) {
            alertError(language.deleteCharacterFailed + (error instanceof Error ? error.message : String(error)))
        }
    }

    // PocketRisu: empties only the red-titled ones, whatever the search shows (the user's request, 2026-10-23).
    async function emptyRedTrash(){
        const targets = formatChars('', DBState.db, true).filter((char) => isRedListTitle(char.titleColor, char.missingAssetCount > 0))
        if(targets.length === 0) return
        if(!await alertConfirm(language.emptyRedTrashConfirm(targets.length))) return
        for(const char of targets){
            if(!char.archived){
                await removeChar(char.chaId, char.name, 'permanentForce')
                continue
            }
            try {
                await deleteTrashedCharacter(char.chaId)
            } catch (error) {
                alertError(language.deleteCharacterFailed + (error instanceof Error ? error.message : String(error)))
            }
        }
    }

    function matchesSearch(name:string, value:string){
        return matchesCatalogText(name, value)
    }

    function formatChars(value:string, db:Database, trash = false){
        const charas:CatalogEntry[] = []
        for(let i=0;i<db.characters.length;i++){
            const c = db.characters[i]
            if(isPendingArchive(c.chaId) || !!c.trashTime !== trash || !matchesSearch(c.name, value)) continue
            const source = resolveCharacterSourceBadge(c.sourceInfo?.label, localOriginOf(c))
            charas.push({
                image: c.image, index: i, name: c.name, desc: c.creatorNotes ?? 'No description',
                chaId: c.chaId, archived: false, assetCount: getCharacterAssetCount(c),
                sourceBadge: source.label, sourceRecorded: source.recorded,
                chats: c.chats.length, interaction: c.lastInteraction ?? 0,
                agoText: makeAgoText(c.lastInteraction ?? 0),
                missingAssetCount: shownMissingAssetCount(c.sourceInfo),
                realmRecoveryAvailable: isRealmAssetRecoveryAvailable(c),
                titleColor: c.titleColor,
                hidden: (db.nodeOnlyHiddenCharacterIds ?? []).includes(c.chaId),
                importedLabel: formatImportedDate(c.importedAt ?? c.sourceInfo?.importedAt),
            })
        }
        // The trash is deactivated characters marked trashed since 2026-09-06
        // (characterArchive.ts); the live trashTime shape above is only legacy
        // data not yet migrated, so the trash tab lists both.
        if(trash || !db.nodeOnlyHideArchivedCharacters){
            for(const stub of db.nodeOnlyArchivedCharacters ?? []){
                if(!stub?.chaId || !!stub.trashedAt !== trash || !matchesSearch(stub.name, value)) continue
                const source = resolveCharacterSourceBadge(stub.sourceInfo?.label, localOriginOf(stub))
                charas.push({
                    image: stub.image, index: -1, name: stub.name, desc: language.deactivatedBadge,
                    chaId: stub.chaId, archived: true, assetCount: stub.assetCount ?? 0,
                    sourceBadge: source.label, sourceRecorded: source.recorded,
                    chats: stub.chatCount ?? 0, interaction: stub.lastInteraction ?? 0,
                    agoText: makeAgoText(stub.lastInteraction ?? 0),
                    missingAssetCount: shownMissingAssetCount(stub.sourceInfo),
                    realmRecoveryAvailable: isRealmAssetRecoveryAvailable(stub),
                    titleColor: stub.titleColor,
                    hidden: (db.nodeOnlyHiddenCharacterIds ?? []).includes(stub.chaId),
                    importedLabel: formatImportedDate((stub as { importedAt?: number }).importedAt ?? stub.sourceInfo?.importedAt),
                })
            }
        }
        return charas.sort((a, b) => b.interaction - a.interaction || a.name.localeCompare(b.name))
    }

    function schedulePrefetch(index:number){ if(index >= 0) scheduleCharacterChatPrefetch(index) }
    function cancelPrefetch(index:number){ if(index >= 0) cancelCharacterChatPrefetch(index) }
    function immediatePrefetch(index:number){ if(index >= 0) void prefetchCharacterChat(index) }

    const characters = $derived(formatChars(search, DBState.db))
    const catalogCount = $derived(countCatalogCharacters(
        DBState.db.characters.filter(c => !isPendingArchive(c.chaId)),
        DBState.db.nodeOnlyArchivedCharacters ?? [],
        (name) => matchesSearch(name, search),
    ))
    const trashedCharacters = $derived(formatChars(search, DBState.db, true))
    const redTrashCount = $derived(formatChars('', DBState.db, true).filter((char) => isRedListTitle(char.titleColor, char.missingAssetCount > 0)).length)
    const similarityCounts = $derived(buildCharacterNameSimilarityCounts(DBState.db.characters, DBState.db.nodeOnlyArchivedCharacters ?? []))
    const trashSimilarityCounts = $derived(selected === 2 ? buildTrashNameSimilarityCounts(DBState.db.characters, DBState.db.nodeOnlyArchivedCharacters ?? []) : new Map<string, number>())

    onMount(() => {
        const generation = ++duplicateScanGeneration
        void buildExactCharacterDuplicateCounts(
            DBState.db.characters,
            DBState.db.nodeOnlyArchivedCharacters ?? [],
            { shouldContinue: () => generation === duplicateScanGeneration },
        ).then((result) => {
            if(generation === duplicateScanGeneration) duplicateCounts = result
        })
    })
    onDestroy(() => { duplicateScanGeneration += 1 })
</script>

<div class="flex h-full w-full justify-center">
    <div class="flex h-full w-2xl max-w-full flex-col overflow-hidden bg-darkbg p-6">
        <div class="mx-4 mb-6 flex shrink-0 flex-col">
            <div class="mb-2 flex items-center gap-3">
                <button class="flex shrink-0 items-center justify-center rounded-lg p-2 transition-colors hover:bg-selected" onclick={endGrid} title={language.goback}><ArrowLeft size={20}/></button>
                <div class="flex-1"><TextInput placeholder={language.search} bind:value={search} autocomplete="off" fullwidth={true}/></div>
            </div>
            <div class="mt-2 flex flex-wrap gap-2">
                <Button styled={selected === 3 ? 'primary' : 'outlined'} size="sm" onclick={() => selected = 3}>{language.simple}</Button>
                <Button styled={selected === 0 ? 'primary' : 'outlined'} size="sm" onclick={() => selected = 0}>{language.grid}</Button>
                <Button styled={selected === 1 ? 'primary' : 'outlined'} size="sm" onclick={() => selected = 1}>{language.list}</Button>
                <Button styled={selected === 2 ? 'primary' : 'outlined'} size="sm" onclick={() => selected = 2}>{language.trash}</Button>
                <div class="grow"></div><span class="text-sm text-textcolor2" title={language.catalogCountTitle}>{catalogCount.active.toLocaleString()} / {catalogCount.all.toLocaleString()} {language.character}</span>
            </div>
        </div>
        {#if selected === 0}
            <VirtualGrid items={characters} minItemWidth={64} gap={8} className="min-h-0 flex-1" key={(char) => char.chaId}>
                {#snippet children(char)}
                    <div
                        class="relative flex h-full w-full items-center justify-center text-textcolor"
                        class:opacity-40={char.archived}
                        class:grayscale={char.archived}
                        title={`${char.name} · ${char.sourceBadge} · 에셋 ${char.assetCount}개`}
                        role="button"
                        tabindex="0"
                        oncontextmenu={(event) => { void openGridContextMenu(char, event) }}
                        onkeydown={(event) => {
                            if(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) void openGridContextMenu(char, event)
                        }}
                    >
                        {#if char.image}
                            <BarIcon
                                onPrefetch={() => schedulePrefetch(char.index)}
                                onPrefetchCancel={() => cancelPrefetch(char.index)}
                                onPrefetchImmediate={() => immediatePrefetch(char.index)}
                                onClick={() => void openChar(char)}
                                additionalStyle={() => getCharThumbnail(char.image, 'css')}
                                ring={characterRings.of(char.chaId)}
                            />
                        {:else}
                            <BarIcon
                                onPrefetch={() => schedulePrefetch(char.index)}
                                onPrefetchCancel={() => cancelPrefetch(char.index)}
                                onPrefetchImmediate={() => immediatePrefetch(char.index)}
                                onClick={() => void openChar(char)}
                                additionalStyle={char.index === $selectedCharID ? 'background:var(--risu-theme-selected)' : ''}
                                ring={characterRings.of(char.chaId)}
                            ><User/></BarIcon>
                        {/if}
                        <span class="pointer-events-none absolute -bottom-1 left-0 rounded border border-darkborderc bg-darkbg/95 px-0.5 text-[8px]">[{char.sourceBadge}]</span>
                        {#if char.missingAssetCount > 0}
                            <span class="pointer-events-none absolute right-0 top-0 text-xs" class:text-emerald-400={char.realmRecoveryAvailable} aria-label={char.realmRecoveryAvailable ? 'Realm 에셋 복구 가능' : '에셋 누락'}>{char.realmRecoveryAvailable ? '!' : '❗'}</span>
                        {/if}
                    </div>
                {/snippet}
            </VirtualGrid>
        {:else if selected === 1}
            <!-- Card: p-2 + title line 28 + mb-1 + two description lines 48 + mt-1 + stats line 20 = 120px; +m-1 = 128. -->
            <VirtualList items={characters} itemHeight={128} className="min-h-0 flex-1" key={(char) => char.chaId}>
                {#snippet children(char)}
                    <div class="m-1 flex h-[120px] rounded-md border border-darkborderc p-2" class:opacity-60={char.archived}>
                        <!-- self-start: stretched to the card's height, the badge sat at the card's bottom, not the thumbnail's. -->
                        <div class="relative shrink-0 self-start" class:grayscale={char.archived}>
                            <BarIcon
                                onPrefetch={() => schedulePrefetch(char.index)}
                                onPrefetchCancel={() => cancelPrefetch(char.index)}
                                onPrefetchImmediate={() => immediatePrefetch(char.index)}
                                onClick={() => void openChar(char)}
                                additionalStyle={() => getCharThumbnail(char.image, 'css')}
                                ring={characterRings.of(char.chaId)}
                            />
                            <span
                                class="pointer-events-none absolute -bottom-1 -left-1 z-10 rounded border border-darkborderc bg-darkbg/95 px-0.5 text-[8px] font-semibold leading-tight"
                                class:text-sky-300={char.sourceBadge === '로컬'}
                                class:text-violet-300={char.sourceBadge === '웹'}
                                class:text-emerald-300={char.sourceBadge === '모바일'}
                                class:text-amber-300={char.sourceBadge === '포켓'}
                                class:border-dashed={!char.sourceRecorded}
                                title={char.sourceRecorded ? `기록된 출처: ${char.sourceBadge}` : '출처 기록 없음 · 기존 웹리스 기준'}
                            >[{char.sourceBadge}]</span>
                            {#if char.missingAssetCount > 0}
                                {#if char.realmRecoveryAvailable}<span class="pointer-events-none absolute right-0 top-0 z-10 rounded-full bg-darkbg px-1 text-sm font-black leading-none text-emerald-400 drop-shadow" aria-label="Realm 에셋 복구 가능">!</span>{:else}<span class="pointer-events-none absolute right-0 top-0 z-10 text-sm leading-none drop-shadow" aria-label="에셋 누락">❗</span>{/if}
                            {/if}
                        </div>
                        <div class="ml-2 flex min-w-0 flex-1 flex-col">
                            <!-- The row's actions share the title line (top right) instead of a
                                 line of their own, which every row reserved at its fixed height. -->
                            <div class="mb-1 flex min-w-0 items-center gap-2">
                                <h4 class="flex min-w-0 flex-1 items-center gap-1 text-lg font-bold text-textcolor" style:color={listTitleColor(char.titleColor, char.missingAssetCount > 0)}>
                                    <span class="truncate">{char.name || 'Unnamed'}</span>
                                    {#if char.archived}<span class="shrink-0 rounded border border-darkborderc px-1 text-xs font-normal text-textcolor2">{language.deactivatedBadge}</span>{/if}
                                </h4>
                                <div class="flex shrink-0 gap-2">
                                    {#if !char.archived}<button class="text-textcolor2 hover:text-textcolor" title="정보 (색·표시)" aria-label="정보 (색·표시)" onclick={() => openItemInfo('character', char.chaId)}><InfoIcon/></button>{/if}
                                    <button class="text-textcolor2 hover:text-textcolor" title={language.selectChar} aria-label={language.selectChar} onclick={() => void openChar(char)}><SquareMousePointer/></button>
                                    {#if !char.archived}<button class="text-textcolor2 hover:text-textcolor" title={language.trash} aria-label={language.trash} onclick={() => removeChar(char.chaId, char.name)}><TrashIcon/></button>{/if}
                                </div>
                            </div>
                            <span class="line-clamp-2 text-textcolor2">{parseMultilangString(char.desc)['en'] || parseMultilangString(char.desc)['xx'] || 'No description'}</span>
                            <div class="mt-1 flex items-center text-sm text-textcolor2">
                                <span class="mr-1">{char.chats}</span><MessageSquareIcon size={14}/><span class="mx-1">|</span><span>{char.agoText}</span><span class="mx-1">|</span><span>에셋 {char.assetCount.toLocaleString()}개</span>
                                {#if char.missingAssetCount > 0}<span class="ml-1 text-red-400">· 누락 {char.missingAssetCount.toLocaleString()}개</span>{/if}
                                {#if (similarityCounts.get(char.chaId) ?? 0) > 0}<span class="ml-1" title="이름 유사도 90% 이상 후보">· {language.characterSimilarityCountLabel(similarityCounts.get(char.chaId) ?? 0)}</span>{/if}
                                {#if (duplicateCounts?.get(char.chaId) ?? 0) > 0}<span class="ml-1">· {language.characterDuplicateCountLabel(duplicateCounts?.get(char.chaId) ?? 0)}</span>{/if}
                                {#if char.importedLabel}<span class="mx-1">|</span><span title={language.characterImportedAtHint}>{char.importedLabel}</span>{/if}
                            </div>
                        </div>
                    </div>
                {/snippet}
            </VirtualList>
        {:else if selected === 2}
            <span class="mb-2 shrink-0 text-sm text-textcolor2">{language.trashDesc}</span>
            {#if redTrashCount > 0}
                <div class="mb-2 flex shrink-0 justify-end">
                    <Button styled="danger" size="sm" onclick={emptyRedTrash}>{language.emptyRedTrash(redTrashCount)}</Button>
                </div>
            {/if}
            <!-- Card: p-2 + the 56px thumbnail = 72px; +m-1 = 80. The title line carries
                 the actions and a stats line sits under it, so the card has no empty
                 bottom (it was a fixed 118px holding a title and one button row). -->
            <VirtualList items={trashedCharacters} itemHeight={80} className="min-h-0 flex-1" key={(char) => char.chaId}>
                {#snippet children(char)}
                    <div class="m-1 flex h-[72px] rounded-md border border-darkborderc p-2">
                        <BarIcon onClick={() => { if(!char.archived) selectAndClose(char.index) }} additionalStyle={() => getCharThumbnail(char.image, 'css')}/>
                        <div class="ml-2 flex min-w-0 flex-1 flex-col justify-center">
                            <div class="flex min-w-0 items-center gap-2">
                                <h4 class="min-w-0 flex-1 truncate text-lg font-bold text-textcolor" style:color={listTitleColor(char.titleColor, char.missingAssetCount > 0)}>{char.name || 'Unnamed'}</h4>
                                <div class="flex shrink-0 gap-2">
                                    <button class="text-textcolor2 hover:text-textcolor" title={language.restore} aria-label={language.restore} onclick={() => restoreTrashEntry(char)}><Undo2Icon/></button>
                                    <button class="text-textcolor2 hover:text-textcolor" title={language.remove} aria-label={language.remove} onclick={() => deleteTrashEntry(char)}><TrashIcon/></button>
                                </div>
                            </div>
                            <div class="mt-1 flex items-center text-sm text-textcolor2">
                                <span class="mr-1">{char.chats}</span><MessageSquareIcon size={14}/><span class="mx-1">|</span><span>{char.agoText}</span><span class="mx-1">|</span><span>에셋 {char.assetCount.toLocaleString()}개</span>
                                {#if (trashSimilarityCounts.get(char.chaId) ?? 0) > 0}<span class="mx-1">|</span><span title={TRASH_SIMILARITY_TITLE}>{language.characterSimilarityCountLabel(trashSimilarityCounts.get(char.chaId) ?? 0)}</span>{/if}
                            </div>
                        </div>
                    </div>
                {/snippet}
            </VirtualList>
        {:else}
            <MobileCharacters {search} gridMode endGrid={endGrid} {similarityCounts} {duplicateCounts}/>
        {/if}
    </div>
</div>
