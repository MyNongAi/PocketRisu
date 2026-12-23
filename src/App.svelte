<script lang="ts">
    import { DynamicGUI, settingsOpen, sideBarClosing, sideBarStore, openPresetList, openCharacterManager, openModelPresetList, openModelProfileBrowser, openPersonaList, personaSelectCallback, openMemoryPresetList, memoryPresetSelectCallback, openThemePresetList, MobileGUI, loadedStore, accountImportBlocking, alertStore, LoadingStatusState, bookmarkListOpen, popupStore, popUpEditorStore } from './ts/stores.svelte';
    import Sidebar from './lib/SideBars/Sidebar.svelte';
    import { DBState, selectedCharID } from './ts/stores.svelte';
    import ChatScreen from './lib/ChatScreens/ChatScreen.svelte';
    import SplitWorkspace from './lib/ChatScreens/SplitWorkspace.svelte';
    import AlertComp from './lib/Others/AlertComp.svelte';
    import LaptopRestartOverlay from './lib/Others/LaptopRestartOverlay.svelte';
    import RealmPopUp from './lib/UI/Realm/RealmPopUp.svelte';
    import FolderSettingsDialog from './lib/CharacterManager/FolderSettingsDialog.svelte';
    import ItemInfoDialog from './lib/Others/ItemInfoDialog.svelte';
    import RisuAccountImportScreen from './lib/Setting/RisuAccountImportScreen.svelte';
    import { showRealmInfoStore } from './ts/characterCards';
    import SavePopupIconComp from './lib/Others/SavePopupIcon.svelte';
    import { ArrowLeft, ArrowUpIcon, GlobeIcon, PlusIcon } from '@lucide/svelte';
    import { hypaV3ModalOpen, hypaV3ProgressStore } from "./ts/stores.svelte";
    import { assetViewerStore } from './ts/assetViewer.svelte';
    import { illustrationAlbumStore } from './ts/illustrationAlbum.svelte';
    import { protonBrowserState } from './ts/protonBrowser.svelte';
    import PluginAlertModal from './lib/Others/PluginAlertModal.svelte';
    import LazyComponent from './lib/Others/LazyComponent.svelte';
    import UpdatePopup from './lib/Others/UpdatePopup.svelte';
    import SupportDialog from './lib/Others/SupportDialog.svelte';
    import InputWordRankDialog from './lib/Others/InputWordRankDialog.svelte';
    import ProtonImportDialog from './lib/Others/ProtonImportDialog.svelte';
    import ProtonLinkDialog from './lib/Others/ProtonLinkDialog.svelte';
    import BootBackupPrompt from './lib/Others/BootBackupPrompt.svelte';
    import StaleBuildNotice from './lib/Others/StaleBuildNotice.svelte';
    import PopupList from './lib/UI/PopupList.svelte';
    import LoadingOverlay from './lib/Others/LoadingOverlay.svelte';
    import Toaster from './lib/UI/GUI/Toaster.svelte';
    import PaneToasters from './lib/UI/GUI/PaneToasters.svelte';
    import RequestStatusToaster from './lib/UI/GUI/RequestStatusToaster.svelte';
    import RequestStatusDock from './lib/UI/GUI/RequestStatusDock.svelte';
    import ImportProgressToaster from './lib/UI/GUI/ImportProgressToaster.svelte';
    import { createKeepAliveAudio } from './ts/keepAliveAudio';
    import { RISU_APP_INTERNAL_DRAG_TYPE, RISU_CHAT_ROOM_DRAG_TYPE, RISU_SIDEBAR_DRAG_TYPE } from './ts/dragTypes';
    import { importDroppedFiles } from './ts/dropImport';
    import { droppedLink, droppedPictureLink, isExternalLinkDrag, isExternalTextIntoTextBox } from './ts/gui/fileDropSurface.svelte';
    import { importDroppedLink } from './ts/linkDropImport';
    import { isEmbeddedRisuPane, parseChatRoomDragPayload, splitChatOpen } from './ts/chatSplitPane';
    import { changeChatTo } from './ts/globalApi.svelte';
    import { BackLayerRank, useBackLayer } from './ts/gui/backLayers.svelte';
    import { startModuleOnWatch } from './ts/process/moduleOnWatch.svelte';

    // A module that comes on by itself (another bot, chat or preset) is lifted in 최근순 too.
    $effect(() => {
        if (!$loadedStore) return
        return startModuleOnWatch()
    })

    let aprilFools = $state(new Date().getMonth() === 3 && new Date().getDate() === 1)
    let aprilFoolsPage = $state(0)
    let keepingSessionAlive = $state(false)
    let legacyGridOpen = $state(false)
    let LegacyGridComponent = $state<any>(null)
    // The grid only replaces the regular shell (see the markup below).
    useBackLayer(
        BackLayerRank.Popup,
        () => legacyGridOpen && !!LegacyGridComponent && !$settingsOpen && !$MobileGUI,
        () => { legacyGridOpen = false },
    )

    const settingsLoader = () => import('./lib/Setting/Settings.svelte')
    const characterManagerLoader = () => import('./lib/CharacterManager/CharacterManager.svelte')
    const botPresetLoader = () => import('./lib/Setting/botpreset.svelte')
    const modelPresetLoader = () => import('./lib/Setting/modelpreset.svelte')
    const modelProfileBrowserLoader = () => import('./lib/Setting/modelProfileBrowser.svelte')
    const themePresetLoader = () => import('./lib/Setting/themepreset.svelte')
    const personaLoader = () => import('./lib/Setting/listedPersona.svelte')
    const memoryPresetLoader = () => import('./lib/Setting/listedMemoryPreset.svelte')
    const mobileHeaderLoader = () => import('./lib/Mobile/MobileHeader.svelte')
    const mobileBodyLoader = () => import('./lib/Mobile/MobileBody.svelte')
    const mobileFooterLoader = () => import('./lib/Mobile/MobileFooter.svelte')
    const bookmarkLoader = () => import('./lib/Others/BookmarkList.svelte')
    const hypaModalLoader = () => import('./lib/Others/HypaV3Modal.svelte')
    const hypaProgressLoader = () => import('./lib/Others/HypaV3Progress.svelte')
    const popupEditorLoader = () => import('./lib/Others/PopupEditor.svelte')
    const assetViewerLoader = () => import('./lib/Others/AssetViewer.svelte')
    const protonBrowserLoader = () => import('./lib/Others/ProtonFolderBrowser.svelte')
    const illustrationAlbumLoader = () => import('./lib/Others/IllustrationAlbum.svelte')

    function openLegacyGrid() {
        openCharacterManager.set(false)
        void (async () => {
            LegacyGridComponent ??= (await import('./lib/Others/GridCatalog.svelte')).default
            legacyGridOpen = true
        })()
    }
    let keepAliveAudio: HTMLAudioElement | null = null

    const getMainDropEffect = (e:DragEvent): DataTransfer['dropEffect'] => {
        const types = Array.from(e.dataTransfer?.types ?? [])
        if(types.includes(RISU_CHAT_ROOM_DRAG_TYPE)){
            // The split's right pane takes a chat (SecondaryChatPanel).
            return isEmbeddedRisuPane || (e.target as Element | null)?.closest?.('[data-chat-pane="side"]') ? 'copy' : 'none'
        }
        if(types.includes(RISU_SIDEBAR_DRAG_TYPE)){
            return 'none'
        }
        if(types.includes(RISU_APP_INTERNAL_DRAG_TYPE)){
            return 'none'
        }
        return types.includes('Files') || isExternalLinkDrag(e) ? 'copy' : 'none'
    }

    const markAppInternalDrag = (e:DragEvent) => {
        e.dataTransfer?.setData(RISU_APP_INTERNAL_DRAG_TYPE, 'true')
    }

    const openDroppedChatRoom = (e: DragEvent): boolean => {
        if (!isEmbeddedRisuPane || !e.dataTransfer?.types.includes(RISU_CHAT_ROOM_DRAG_TYPE)) return false
        const payload = parseChatRoomDragPayload(e.dataTransfer.getData(RISU_CHAT_ROOM_DRAG_TYPE))
        if (!payload) return true
        const characterIndex = DBState.db.characters.findIndex((character) => character.chaId === payload.characterId)
        if (characterIndex < 0) return true
        const character = DBState.db.characters[characterIndex]
        if (!character.chats.some((chat) => chat.id === payload.chatId)) return true
        selectedCharID.set(characterIndex)
        changeChatTo(payload.chatId)
        return true
    }

    const captureLegacyModuleDrop = async (e: DragEvent) => {
        const types = Array.from(e.dataTransfer?.types ?? [])
        if(
            types.includes(RISU_APP_INTERNAL_DRAG_TYPE)
            || types.includes(RISU_SIDEBAR_DRAG_TYPE)
            || !e.dataTransfer?.files.length
        ) return

        const files = Array.from(e.dataTransfer.files)
        // A dedicated image/persona drop target may stop bubbling. Capture a
        // pure module/script batches first so these formats truly work from
        // anywhere without stealing mixed/image drops from those editors.
        if(!files.every((file) => /\.(risum|js|ts)$/i.test(file.name))) return
        e.preventDefault()
        e.stopPropagation()
        await importDroppedFiles(files)
    }

</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<main class="flex bg-bg w-full h-full max-w-100vw text-textcolor" ondropcapture={captureLegacyModuleDrop} ondragover={(e) => {
    // The browser drops outside text into a text box itself.
    if (isExternalTextIntoTextBox(e)) return
    const dropEffect = getMainDropEffect(e)
    e.preventDefault()
    e.dataTransfer.dropEffect = dropEffect
}} ondragstart={markAppInternalDrag} ondrop={async (e) => {
    if (isExternalTextIntoTextBox(e)) return
    e.preventDefault()
    if (openDroppedChatRoom(e)) return
    const types = Array.from(e.dataTransfer.types ?? [])
    if (types.includes(RISU_APP_INTERNAL_DRAG_TYPE) || types.includes(RISU_SIDEBAR_DRAG_TYPE)) {
        return
    }
    // A link from another page imports as the Proton box would import it.
    const picture = droppedPictureLink(e)
    if (picture || isExternalLinkDrag(e)) {
        await importDroppedLink(picture ?? await droppedLink(e), 'character')
        return
    }
    if (e.dataTransfer.files.length === 0) {
        return
    }
    await importDroppedFiles(Array.from(e.dataTransfer.files))
}} onclick={() => {
    if(keepingSessionAlive){
        return
    }

    const aliveMode = DBState?.db?.keepSessionAlive
    switch(aliveMode){
        case 'pip':{

            break
        }
        case 'sound':{
            console.log("Starting inaudible audio to keep session alive")
            if(!keepAliveAudio){
                keepAliveAudio = createKeepAliveAudio()
                // Paused by the OS or by another app taking audio focus; restart on the next click
                keepAliveAudio.addEventListener('pause', () => {
                    keepingSessionAlive = false
                })
            }
            keepingSessionAlive = true
            keepAliveAudio.play().catch(() => {
                keepingSessionAlive = false
            })
            if('mediaSession' in navigator){
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: 'PocketRisu'
                })
            }
            break
        }
    }

}}>
    {#if aprilFools}

        <div class="bg-[#212121] w-full h-screen min-h-screen text-black flex relative">
            <div class="w-full max-w-3xl mx-auto py-8 px-4 flex justify-center items-center">
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div class="flex flex-col w-full items-center text-[#bbbbbb]">
                    {#if aprilFoolsPage === 0}
                        <h1 class="text-3xl text-white font-bold mb-6">What can I help you?</h1>
                        <div class="resize-none relative w-full bg-[#303030] rounded-3xl h-[110px] mb-6 text-[#bbbbbb]" placeholder="Ask me" onkeydown={(e) => {
                            if(e.key === 'Enter'){
                                aprilFoolsPage = 1
                            }
                        }}>
                            <textarea class="absolute top-0 left-0 w-full placeholder-[#bbbbbb] rounded-3xl h-full p-4 bg-transparent resize-none" placeholder="Ask me"></textarea>
                            <div class="absolute bottom-2 left-4 flex gap-1.5">
                                <button class="p-2 rounded-full border border-[#bbbbbb30]">
                                    <PlusIcon size={18} color="#bbbbbb" />
                                </button>
                                <button class="p-2 rounded-full border border-[#bbbbbb30]">
                                    <GlobeIcon size={18} color="#bbbbbb" />
                                </button>
                                
                            </div>
                            <div class="absolute bottom-2 right-4 flex">
                                <button class="p-2 rounded-full bg-[#bbbbbb]">
                                    <ArrowUpIcon size={18} color="#00000080" />
                                </button>
                            </div>
                        </div>
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <div class="flex gap-1.5" onclick={() => {
                            aprilFoolsPage = 1
                        }}>
                            <button class="rounded-full border border-[#bbbbbb15] px-4 py-2">
                                <span class="text-[#bbbbbb]">🔍</span>
                                Search
                            </button>
                            <button class="rounded-full border border-[#bbbbbb15] px-4 py-2">
                                <span class="text-[#bbbbbb]">🎮</span>
                                Games
                            </button>
                            <button class="rounded-full border border-[#bbbbbb15] px-4 py-2">
                                <span class="text-[#bbbbbb]">🎨</span>
                                Roleplay
                            </button>
                            <button class="rounded-full border border-[#bbbbbb15] px-4 py-2">
                                More
                            </button>
                        </div>
                    {:else}
                    <h1 class="text-3xl text-white font-bold mb-6">
                        We do not have search results.
                    </h1>
                    <p class="text-[#bbbbbb] mb-6">
                        <!-- svelte-ignore a11y_missing_attribute -->
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        Go to <a class="text-blue-500 cursor-pointer" onclick={() => {
                            aprilFoolsPage = 0
                            aprilFools = false
                        }}>
                            PocketRisu  
                        </a>
                    </p>

                    {/if}
                </div>
            </div>
            <span class="absolute top-4 left-4 font-bold text-[#bbbbbb] text-md md:text-lg">RisyGTP-9</span>
        </div>
    {:else if $accountImportBlocking}
        <RisuAccountImportScreen />
    {:else if !$loadedStore}
        <div class="w-full h-full flex justify-center items-center text-textcolor text-xl bg-gray-900 flex-col">
            <div class="flex flex-row items-center">
                <svg class="animate-spin -ml-1 mr-3 h-5 w-5 text-textcolor" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                </svg>
                <span>Loading...</span>
            </div>

            <span class="text-sm mt-2 text-textcolor2">{LoadingStatusState.text}</span>
        </div>
    {:else}
        <!-- The PC split's right pane sits beside whatever the left shows,
             chat or settings, so opening settings does not reload it. -->
        <SplitWorkspace {openLegacyGrid}>
        {#if $settingsOpen && !$MobileGUI}
        <LazyComponent loader={settingsLoader} />
    {:else if $MobileGUI}
        <div class="w-full h-full flex flex-col">
            <LazyComponent loader={mobileHeaderLoader} />
            {#if $settingsOpen}
                <div class="w-full flex-1 min-h-0">
                    <LazyComponent loader={settingsLoader} />
                </div>
            {:else}
                <LazyComponent loader={mobileBodyLoader} />
                <LazyComponent loader={mobileFooterLoader} />
            {/if}
        </div>
    {:else}
        {#if legacyGridOpen && LegacyGridComponent}
            <LegacyGridComponent endGrid={() => { legacyGridOpen = false }} />
        {:else}
        {#if (!$DynamicGUI)}
            {#if $splitChatOpen && !isEmbeddedRisuPane}
                <!-- The docked split places the bot list and each pane's
                     character panel itself (SplitWorkspace). -->
            {:else if isEmbeddedRisuPane}
                <div
                    class="split-workspace-sidebar fixed left-0 top-0 z-30 flex h-full"
                    class:pointer-events-none={!$sideBarStore}
                >
                    <Sidebar hidden={!$sideBarStore} {openLegacyGrid} />
                    {#if $sideBarStore}
                        <button
                            type="button"
                            class="mt-3 flex h-12 w-12 shrink-0 items-center justify-center rounded-r-md border border-l-0 border-transparent bg-darkbg text-textcolor transition-colors hover:border-neutral-200"
                            aria-label="사이드바 닫기"
                            title="사이드바 닫기"
                            onclick={() => sideBarClosing.set(true)}
                        >
                            <ArrowLeft />
                        </button>
                    {/if}
                </div>
            {:else}
                <Sidebar hidden={!$sideBarStore} {openLegacyGrid} />
            {/if}
        {:else if $splitChatOpen && !isEmbeddedRisuPane}
            <!-- A narrow split opens a pane's own sidebar over that pane
                 (SplitWorkspace); the app's, kept hidden beside it, was a
                 second bot list nobody opened (2026-10-27). -->
        {:else}
            <div class="top-0 w-full h-full left-0 z-30 flex flex-row items-center" class:fixed={$sideBarStore} class:hidden={!$sideBarStore} >
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <Sidebar hidden={false} {openLegacyGrid} />
            </div>
        {/if}
        <ChatScreen />
        {#if $openCharacterManager}
            <LazyComponent overlay loader={characterManagerLoader} />
        {/if}
        {/if}
        {/if}
        </SplitWorkspace>
    {/if}
    <!-- Before the alerts: its confirms show above it. -->
    {#if illustrationAlbumStore.open}
        <LazyComponent overlay loader={illustrationAlbumLoader} />
    {/if}
    <AlertComp />
    <LaptopRestartOverlay />
    {#if $showRealmInfoStore}
        <RealmPopUp bind:openedData={$showRealmInfoStore} />
    {/if}
    <FolderSettingsDialog />
    <ItemInfoDialog />
    {#if $openPresetList}
        <LazyComponent overlay loader={botPresetLoader} props={{ close: () => {$openPresetList = false} }} />
    {/if}
    {#if $openModelPresetList}
        <LazyComponent overlay loader={modelPresetLoader} props={{ close: () => {$openModelPresetList = false} }} />
    {/if}
    {#if $openModelProfileBrowser}
        <LazyComponent overlay loader={modelProfileBrowserLoader} props={{ close: () => {$openModelProfileBrowser = false} }} />
    {/if}
    {#if $openThemePresetList}
        <LazyComponent overlay loader={themePresetLoader} props={{ close: () => {$openThemePresetList = false} }} />
    {/if}
    {#if $openPersonaList}
        <LazyComponent overlay loader={personaLoader} props={{ close: () => {$openPersonaList = false; $personaSelectCallback = null}, onSelect: $personaSelectCallback }} />
    {/if}
    {#if $openMemoryPresetList}
        <LazyComponent overlay loader={memoryPresetLoader} props={{ close: () => {$openMemoryPresetList = false; $memoryPresetSelectCallback = null}, onSelect: $memoryPresetSelectCallback }} />
    {/if}
    {#if $bookmarkListOpen}
        <LazyComponent overlay loader={bookmarkLoader} />
    {/if}
    {#if $hypaV3ModalOpen}
        <LazyComponent overlay loader={hypaModalLoader} />
    {/if}
    <SavePopupIconComp />
    {#if $hypaV3ProgressStore.open}
        <LazyComponent overlay loader={hypaProgressLoader} />
    {/if}
    <PluginAlertModal />
    <LoadingOverlay />
    <UpdatePopup />
    <SupportDialog />
    <InputWordRankDialog />
    <ProtonImportDialog />
    <ProtonLinkDialog />
    <BootBackupPrompt />
    <StaleBuildNotice />
    {#if popupStore.children}
        <PopupList />
    {/if}
    {#if popUpEditorStore.open}
        <LazyComponent overlay loader={popupEditorLoader} />
    {/if}
    {#if assetViewerStore.open}
        <LazyComponent overlay loader={assetViewerLoader} />
    {/if}
    {#if protonBrowserState.open}
        {#key protonBrowserState.session}
            <LazyComponent overlay loader={protonBrowserLoader} />
        {/key}
    {/if}
    <Toaster />
    <PaneToasters />
    <RequestStatusToaster />
    <RequestStatusDock />
    <ImportProgressToaster />
</main>
