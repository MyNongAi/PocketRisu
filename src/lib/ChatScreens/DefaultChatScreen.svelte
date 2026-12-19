<script lang="ts">
    import { getActiveHypaV3Preset } from "src/ts/process/memory/memoryPresets";
    import { compactChat, compactCommand, compactGuardReason } from 'src/ts/process/memory/chatCompact';

    import Suggestion from './Suggestion.svelte';
    import { removeSwipeCheckpoint, restoreScriptstateBeforeReroll, restoreScriptstateSnapshot, restoreShownSwipeScriptstate, snapshotScriptstate } from 'src/ts/chatScriptstateCheckpoint';
    import { deleteShownSwipe, dropShownSwipe, findLastReplyIndex, markErrorLikeReply, markNewSwipe, seeShownSwipe, shiftErrorMarkAfterDelete, shiftNewMarkAfterDelete, showSwipe, shownSwipeIsErrorLike, stepSwipe } from 'src/ts/chatSwipes';
    import { previousInputIndex, replyInputKey } from 'src/ts/gui/inputEcho';
    import { flushInputEdits } from 'src/ts/gui/inputEditFlush';
    import { drawableNode, ignoreUndrawableImage } from 'src/ts/gui/pictureDrawOptions';
    import { clearSendEcho, setSendEcho, type PendingSendEcho } from 'src/ts/gui/sendEcho';
    import { boundPersona } from 'src/ts/nameOnlyPersona';
    import { pressedInput, recordSentRequestInput, requestedInputVersion, type SentInput } from 'src/ts/inputVersions';
    import { mergeAuxLines } from 'src/ts/process/auxLorebook';
    import { clearRerollPlaceholder, failedRerollMessages, flushRerollEdit, heldRerollSwipe, mergedRerollPages, rerollPlaceholders, setRerollPlaceholder, stepRerollPlaceholderSwipe, type RerollPlaceholder } from 'src/ts/gui/rerollPlaceholder';
    import { CameraIcon, Volume2Icon, ChevronUpIcon, ChevronDownIcon, DatabaseIcon, GlobeIcon, FileTextIcon, ImagePlusIcon, LanguagesIcon, Laugh, MenuIcon, MessageCircleQuestionMarkIcon, MicOffIcon, PackageIcon, Plus, RefreshCcwIcon, ReplyIcon, Send, StepForwardIcon, XIcon, BrainIcon, ArrowDown, ArrowLeft, ArrowRight, ZapIcon, Maximize2, Minimize2, GitBranch, Undo2Icon, SearchIcon } from "@lucide/svelte";
    import ShDropdownMenu from 'src/lib/UI/GUI/ShDropdownMenu.svelte';
    import ShDropdownMenuTrigger from 'src/lib/UI/GUI/ShDropdownMenuTrigger.svelte';
    import ShDropdownMenuContent from 'src/lib/UI/GUI/ShDropdownMenuContent.svelte';
    import ShDropdownMenuItem from 'src/lib/UI/GUI/ShDropdownMenuItem.svelte';
    import { selectedCharID, PlaygroundStore, createSimpleCharacter, hypaV3ModalOpen, ScrollToMessageStore, requestPaneScroll, additionalChatMenu, additionalFloatingActionButtons, chatDeselected, chatHydrationOverlayStore, chatPanelStore, holdChatEditorOverlay } from "../../ts/stores.svelte";
    import { onMount, tick, untrack } from 'svelte';
    import { SvelteSet } from 'svelte/reactivity';
    import { get } from 'svelte/store';
    import { SCROLL_CHAT_TO_END_EVENT } from 'src/ts/status/requestActions';
    import Chat from "./Chat.svelte";
    import { getAdditionalChatLoadPages, getInitialChatLoadPages } from 'src/ts/chatLoadPages';
    import { type Chat as ChatData, type Message, type character } from "../../ts/storage/database.svelte";
    import type { SearchHit } from 'src/ts/gui/chatSearchSource';
    import { searchHitMessageIndex } from 'src/ts/gui/searchPopupNav';
    import ChatSearchPopup from '../SideBars/ChatSearchPopup.svelte';
    import Portal from '../UI/GUI/Portal.svelte';
    import { rememberTypedInput } from "src/ts/typedInput";
    import { applySelectedChatToggles } from "src/ts/paneActivation";
    import { DBState } from 'src/ts/stores.svelte';
    import { getCharImage } from "../../ts/characters";
    import { sendChat } from "../../ts/process/index.svelte";
    import { recordReplyOutcome } from 'src/ts/gui/chatReplyStatus';
    import { composerSpinnerClass, replyIndicator } from 'src/ts/gui/replyIndicator';
    import { createReplyIndicator } from 'src/ts/gui/replyIndicatorState.svelte';
    import { auxiliaryGenerating, chatGenKey, endGeneration, generationStates, getGenerationAdmission, registerAbort, stopGeneration } from "../../ts/process/generationState";
    import { captureGenerationTarget, hydratedSendTargetStillOpen, resolveGenerationTarget, type GenerationTargetIdentity } from '../../ts/process/generationTarget';
    import { captureChatModelRoute, type RequestModelRouteSnapshot } from '../../ts/process/request/modelPresetBinding';
    import { claimPendingSend, clearPendingSend, markResumable, resumableSends, takeResumable } from "../../ts/process/request/pendingSends";
    import { chatLoadFailures, ensureCurrentChatReady } from "../../ts/storage/chatStorage";
    import { sleep } from "../../ts/util";
    import { language } from "../../lang";
    import { isExpTranslator, translate } from "../../ts/translator/translator";
    import { alertConfirm, alertError, alertStore, alertWait, notifySuccess, notifyError, notifyInfo, notifyWarning } from "../../ts/alert";
    import { playNotificationSound } from '../../ts/notificationSound'
import { isMobile } from 'src/ts/platform'
    import { processScript } from "src/ts/process/scripts";
    import { captureModuleRuntimeContext, type ModuleRuntimeContext } from 'src/ts/process/modules';
    import { captureChatMainRoute } from 'src/ts/process/mcp/toolGate';
    import { beginSendTurn, markSendGenerationStarted, markSendInputPushed } from 'src/ts/chatCopySnapshot';
    import { lastMessageDeletion, messageDeletions } from 'src/ts/gui/messageUndo';
    import { undoMessageDeletion } from 'src/ts/gui/messageUndoRun';
    import CreatorQuote from "./CreatorQuote.svelte";
    import { stopTTS } from "src/ts/process/tts";
    import MainMenu from '../UI/MainMenu.svelte';
    import AssetInput from './AssetInput.svelte';
    import { scrollWithinContainer } from './scrollWithin';
    import { pickInputTarget } from './inputNav';
    import { REPLY_ROW_BUTTONS, floatingSwipeBottom, floatingSwipeShows, floatingSwipeVisible, type NewestReplyControls } from './floatingSwipe';
    import { isAtTail, shouldLoadOlderPages } from './chatViewport';
    import { aiLawApplies, chatFoldedState, chatFoldedStateMessageIndex, downloadFile, forageStorage, requestImmediateSave, trackChatForSave } from 'src/ts/globalApi.svelte';
    import { runTrigger } from 'src/ts/process/triggers';
    import { v4 } from 'uuid';
    import { retitleChatFromLastInput } from 'src/ts/chatClone';
    import { ageManualChatTitle, chatTitleState } from 'src/ts/chatTitleState';
    import { chatSendsToNativeGemini } from 'src/ts/gui/geminiPdfToggle';
    import { processMultiCommand } from 'src/ts/process/command';
    import { postChatFile } from 'src/ts/process/files/multisend';
    import { getInlayAsset } from 'src/ts/process/files/inlays';
    import { quickMenu } from 'src/ts/hotkey';
    import { composerDraft, loadChatDraft, removeChatDraft } from 'src/ts/storage/chatDraft';
    import { onRemoteDraft, publishDraft, remoteGenerations } from 'src/ts/sync/remoteActivity';
    import { registerUnsavedText } from 'src/ts/storage/buildFence';
    import { getChatAssetRenderWindow } from 'src/ts/chatAssetWindow';
    import { chatWriterClaimMessage } from 'src/ts/storage/nodeStorage';
    import { BLANK_FIRST_MESSAGE_INDEX, firstMessagePageNumber, getFirstMessageAtIndex, lastFirstMessagePageNumber, nextFirstMessageIndex, previousFirstMessageIndex } from 'src/ts/firstMessage';

    import Chats from './Chats.svelte';
    import BtwSidePanel from './BtwSidePanel.svelte';
    import LogCaptureOverlay from './LogCaptureOverlay.svelte';
    import { btwSideChat, openBtwPanel } from 'src/ts/process/btwSideChat.svelte';
    import Button from '../UI/GUI/Button.svelte';
    import PluginDefinedIcon from '../Others/PluginDefinedIcon.svelte';

    import { isSendKey } from 'src/ts/gui/sendKey';
    import { getPaneView, paneState } from 'src/ts/chatPanes.svelte';
    import { matchesScrollRequest, type PaneScrollRequest } from 'src/ts/gui/paneRedraw';
    import { keepLabelInPane, newPaneFormId } from 'src/ts/gui/paneFormScope';

    const loadPlaygroundMenu = () => import('../Playground/PlaygroundMenu.svelte').then(m => m.default);

    // Whether an Enter keydown should send (vs insert a newline), based on the
    // per-platform send-key mode. Mobile uses sendKeyMobile, desktop sendKeyPC.
    function shouldSendOnEnter(e: KeyboardEvent): boolean {
        return isSendKey(e, isMobile ? DBState.db.sendKeyMobile : DBState.db.sendKeyPC);
    }

    interface Props {
        openModuleList?: boolean;
        openChatList?: boolean;
        customStyle?: string;
    }

    let messageInput:string = $state('')
    let messageInputTranslate:string = $state('')
    let openMenu = $state(false)
    let loadPages = $state(getInitialChatLoadPages(DBState.db))
    let doingChatInputTranslate = false
    // Reactive so the composer shows Stop while a send or reroll prepares.
    const preparingChatSends = new SvelteSet<string>()
    const cancelledPreparingChatSends = new Set<string>()
    // SEND-ECHO (2026-11-20): the user's text is visible during send preparation, only on this screen.
    let pendingSendEchoes = $state(new Map<string, PendingSendEcho>())
    const BLOCKED_SEND_STOP_OFFER_MS = 180_000
    let toggleStickers:boolean = $state(false)
    let fileInput:string[] = $state([])
    let showNewMessageButton = $state(false)
    let showScrollNav = $state(false)
    let scrollNavTimer: ReturnType<typeof setTimeout> | null = null
    let chatsInstance: any = $state()
    let isScrollingToMessage = $state(false)
    let showHydrationCancel = $state(false)
    let { openModuleList = $bindable(false), openChatList = $bindable(false), customStyle = '' }: Props = $props();
    // The pane this screen draws (chatPanes.svelte.ts): in the split, each
    // pane its own chat; the active one is also the app's selection, so the
    // actions below act on what it shows. Without a split, the selection.
    const view = getPaneView()
    let screenRoot: HTMLDivElement | undefined = $state()
    // A card's CSS panel pressed here acts on this pane's copy, not on the
    // other pane's one with the same id or radio name (paneFormScope.ts).
    const paneFormId = newPaneFormId()
    $effect(() => {
        const pane = screenRoot
        if (!pane) return
        const onClick = (event: MouseEvent) => keepLabelInPane(event, pane)
        pane.addEventListener('click', onClick, true)
        return () => pane.removeEventListener('click', onClick, true)
    })
    let currentCharacter = $derived(view.character)
    let currentChatSlot = $derived(view.chat)
    let currentSendEcho = $derived(pendingSendEchoes.get(currentChatSlot?.id ?? ''))
    let currentChatReady = $derived(!!currentChatSlot && !currentChatSlot._placeholder)
    let currentChat = $derived(currentChatReady ? currentChatSlot.message : [])
    let singleChatSearch = $state<{ chara: character; chatId: string } | null>(null)
    $effect(() => {
        if (singleChatSearch && (view.character?.chaId !== singleChatSearch.chara.chaId || view.chat?.id !== singleChatSearch.chatId || view.chat?._placeholder)) {
            singleChatSearch = null
        }
    })
    function openSingleChatHit(hit: SearchHit) {
        const chara = view.character
        const chat = view.chat
        if (!chara || !chat || chat._placeholder || chara.chaId !== hit.botId || chat.id !== hit.chatId) return
        const target = searchHitMessageIndex(chat.message ?? [], hit)
        if (target < 0) return
        requestPaneScroll(view.pane, chat.id, target)
    }
    let currentChatFmIndex = $derived(currentChatReady ? (currentChatSlot.fmIndex ?? -1) : -1)
    // Whether the greeting falls in the recent-outputs asset window. The blank
    // page 0 greeting resolves no assets of its own, but still shows the bot's
    // profile image like any other greeting.
    let firstMessageInAssetWindow = $derived(getChatAssetRenderWindow(
        currentChat,
        DBState.db.externalAssetRecentOutputs,
        currentChatSlot?.firstMessageDisabled !== true,
    ).firstMessage)
    let resolveFirstMessageAssets = $derived(currentChatFmIndex !== BLANK_FIRST_MESSAGE_INDEX && firstMessageInAssetWindow)

    $effect(() => {
        const active = $chatHydrationOverlayStore.active
        const requestId = $chatHydrationOverlayStore.requestId
        showHydrationCancel = false
        if(!active || !requestId) return
        const timer = setTimeout(() => {
            if($chatHydrationOverlayStore.active && $chatHydrationOverlayStore.requestId === requestId) {
                showHydrationCancel = true
            }
        }, 1200)
        return () => clearTimeout(timer)
    })

    // ─── Per-chat composer draft ────────────────────────────────────────────
    // The message input is kept per chat, stored outside the chat body, so it
    // survives unmounting the chat view (e.g. accidentally opening Settings while
    // composing a long message). Keyed by character + chat id.
    let draftChaId = $derived(currentCharacter?.chaId ?? '')
    let draftChatId = $derived(currentChatSlot?.id ?? '')
    // The newest deleted message(s) of this chat that can be put back (messageUndo.ts).
    let lastDeletion = $derived(draftChaId && draftChatId ? lastMessageDeletion($messageDeletions, draftChaId, draftChatId) : undefined)
    let draftLoading = $state(false)
    // The composer's text as it came from elsewhere (the stored draft, or
    // another device typing): it is not passed on to the other devices again.
    let draftEcho = ''
    let lastTypedAt = 0
    // Saves only what was typed here: the same chat can be in the other pane.
    const composer = composerDraft()

    function persistDraftNow() {
        composer.flush(draftChaId, draftChatId, { m: messageInput, t: messageInputTranslate })
    }

    // Load on chat enter (keyed by id, so no wait for hydration); flush the
    // latest text for the chat being left on switch / unmount.
    $effect(() => {
        const chaId = draftChaId
        const chatId = draftChatId
        if (!chaId || !chatId) return
        untrack(() => { messageInput = ''; messageInputTranslate = ''; draftLoading = true })
        composer.loaded(null)
        let active = true
        ;(async () => {
            const draft = await loadChatDraft(chaId, chatId)
            if (!active) return
            untrack(() => {
                // Text typed during the load counts as changed here.
                composer.loaded(draft, { chaId, chatId })
                // Don't clobber text the user began typing during the load.
                if (draft && messageInput === '' && messageInputTranslate === '') {
                    messageInput = draft.m
                    messageInputTranslate = draft.t
                }
                draftEcho = messageInput
                draftLoading = false
            })
            // Resize the textarea to fit the cleared/loaded text (height is
            // updated imperatively, not reactively to messageInput).
            await tick()
            if (active) updateInputSizeAll()
        })()
        return () => {
            active = false
            composer.flush(chaId, chatId, {
                m: untrack(() => messageInput),
                t: untrack(() => messageInputTranslate),
            })
        }
    })

    // Debounced save while typing (each write is a network round-trip, so it is
    // coalesced). Suppressed during the initial load to avoid racing it.
    $effect(() => {
        const chaId = draftChaId
        const chatId = draftChatId
        const m = messageInput
        const t = messageInputTranslate
        if (!chaId || !chatId || draftLoading) return
        composer.edited(chaId, chatId, { m, t })
        // Other devices with this chat open show the same text as it is typed
        // (the user's request, 2026-10-21; remoteActivity.ts).
        if (m !== draftEcho) {
            draftEcho = m
            publishDraft(chatId, m)
        }
    })

    // Text typed for this chat on another device comes in, unless this one
    // is being typed in right now.
    $effect(() => onRemoteDraft((chatId, text) => {
        if (chatId !== draftChatId || draftLoading || text === messageInput) return
        if (document.activeElement === inputEle && Date.now() - lastTypedAt < 2000) return
        draftEcho = text
        // The other device saved it already; a save typed here before it would land after it.
        composer.loaded({ m: text, t: messageInputTranslate }, { chaId: draftChaId, chatId: draftChatId, newer: true })
        messageInput = text
        void tick().then(() => updateInputSizeAll())
    }))

    // Unsent input is work only this screen holds. When the tab turns out to
    // run an outdated build it is not reloaded away but shown on the
    // stale-build notice for copying (storage/buildFence.ts).
    $effect(() => registerUnsavedText(() => [messageInput, messageInputTranslate].filter(Boolean).join('\n\n')))

    // Best-effort persist on tab hide / unload (refresh, app switch): the
    // unmount cleanup above does not fire on a hard page teardown.
    $effect(() => {
        const onHide = () => { if (document.visibilityState === 'hidden') persistDraftNow() }
        const onPageHide = () => persistDraftNow()
        document.addEventListener('visibilitychange', onHide)
        window.addEventListener('pagehide', onPageHide)
        return () => {
            document.removeEventListener('visibilitychange', onHide)
            window.removeEventListener('pagehide', onPageHide)
        }
    })

    /** Hydrate the chat captured by a send, never the tab selected afterwards. */
    async function ensureGenerationTargetReady(target: GenerationTargetIdentity): Promise<{
        target: GenerationTargetIdentity,
        character: typeof target.characterRef,
        chat: ChatData,
    } | null> {
        let resolved = resolveGenerationTarget(DBState.db.characters, target)
        if (!resolved) return null
        if (resolved.chat._placeholder) {
            const hydrated = await ensureCurrentChatReady(
                resolved.character.chats,
                resolved.chatIndex,
                resolved.character.chaId,
            )
            if (!hydrated) return null
            resolved = resolveGenerationTarget(DBState.db.characters, target)
            if (!resolved) return null
        }
        return {
            target: captureGenerationTarget(resolved.character, resolved.chat),
            character: resolved.character,
            chat: resolved.chat,
        }
    }

    type ChatLeaseTarget = { chaId: string, chatId: string }

    // A send or reroll here is the user acting on this page, so it never
    // waits for another page that holds the chat (often nothing was
    // generating there: a closed phone app, the other split pane). It takes
    // the chat over; a copy behind the server is still saved through the
    // usual conflict handling (the user's request, 2026-10-17).
    async function claimChatForSend(chaId: string, chatId: string) {
        const claim = await forageStorage.claimChatWriterSession(chaId, chatId)
        if (claim.ok === true || (claim.reason !== 'busy' && claim.reason !== 'conflict')) return claim
        console.warn(`[ChatLease] ${claim.reason}: taking ${chaId}/${chatId} over for this send`)
        return forageStorage.claimChatWriterSession(chaId, chatId, { force: true })
    }

    async function finishChatLease(target: ChatLeaseTarget | null) {
        if (!target) return
        try {
            // Let Svelte's granular tracker observe the final reply/swipe state,
            // then persist it before another device may enter this chat.
            await tick()
            await requestImmediateSave()
        } catch (error) {
            console.error('[ChatLease] final save failed:', error)
        } finally {
            await forageStorage.releaseChatWriterSession(target.chaId, target.chatId)
        }
    }

    async function ensureActiveChatReady(): Promise<ChatData | null> {
        const char = view.character
        const chatIndex = view.chatIndex
        if (!char) return null
        const chat = char.chats[chatIndex]
        if (!chat) return null
        if (!chat._placeholder) return chat
        return await ensureCurrentChatReady(char.chats, chatIndex, char.chaId)
    }

    // The load that failed never applied this chat's saved toggles (the
    // select/change paths do that only on success), so apply them here.
    async function retryChatLoad() {
        const char = DBState.db.characters[view.characterIndex]
        const chatId = char?.chats[view.chatIndex]?.id
        const hydrated = await ensureActiveChatReady().catch(() => null)
        const now = DBState.db.characters[view.characterIndex]
        if (hydrated && view.active && now?.chaId === char?.chaId && now?.chats[view.chatIndex]?.id === chatId) {
            // Its pin, then what its pane kept (the split; without one, the pin).
            applySelectedChatToggles(hydrated)
        }
    }

    // The pane beside the selection loads its own chat when it is still a
    // stub: after a reload, or the split opened again. Only the selected
    // chat was loaded, so this pane said "loading" until touched (2026-10-22
    // split review). A failure shows the retry instead of trying again; the
    // load runs outside the effect (it writes chatLoadFailures).
    let besideLoadAsked = ''
    $effect(() => {
        if (view.active) return
        const char = view.character
        const slot = char?.chats?.[view.chatIndex]
        if (!char || !slot?._placeholder) {
            besideLoadAsked = ''
            return
        }
        const key = `${char.chaId}/${slot.id}`
        untrack(() => {
            if (besideLoadAsked === key || get(chatLoadFailures).has(key)) return
            besideLoadAsked = key
            setTimeout(() => { void ensureActiveChatReady().catch(() => null) })
        })
    })

    function scrollToBottom() {
        chatsInstance?.scrollToLatestMessage();
    }

    function bumpScrollNav() {
        showScrollNav = true
        if (scrollNavTimer) clearTimeout(scrollNavTimer)
        scrollNavTimer = setTimeout(() => { showScrollNav = false }, 1500)
    }

    function getLoadedMessages(container: HTMLElement) {
        return Array.from(container.querySelectorAll('[data-chat-index]'))
            .map(el => ({ el: el as HTMLElement, idx: parseInt(el.getAttribute('data-chat-index')!) }))
            .sort((a, b) => a.idx - b.idx)
    }

    // Top of currently loaded messages (no force-load of older pages).
    function scrollToLoadedTop() {
        const container = (screenRoot ?? null) as HTMLElement | null
        chatsInstance?.releaseViewport?.()
        if (!container) return
        const messages = getLoadedMessages(container)
        if (messages.length === 0) return
        scrollWithinContainer(messages[0].el, container, { block: 'start', behavior: 'smooth' })
    }

    // The request card's ">" on this chat (requestActions.ts) brings its end into view.
    onMount(() => {
        const toEnd = () => { if (view.active) scrollToLoadedBottom() }
        window.addEventListener(SCROLL_CHAT_TO_END_EVENT, toEnd)
        return () => window.removeEventListener(SCROLL_CHAT_TO_END_EVENT, toEnd)
    })

    // Literal bottom of the scroll: the latest message's end and the composer.
    function scrollToLoadedBottom() {
        const container = (screenRoot ?? null) as HTMLElement | null
        chatsInstance?.releaseViewport?.()
        if (!container) return
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' })
    }

    // The two scroll buttons: a tap goes to the previous or next input
    // (navigateInput; inputs only since the user's request, 2026-12-11),
    // holding one jumps to the loaded top or bottom (the user's request,
    // 2026-10-13; it replaced the separate top/bottom buttons).
    const NAV_DIRECTIONS = ['prev', 'next'] as const
    const NAV_HOLD_MS = 450
    let navHoldTimer: ReturnType<typeof setTimeout> | null = null
    let navHeld = false

    function navPress(direction: 'prev' | 'next') {
        bumpScrollNav()
        navHeld = false
        if (navHoldTimer) clearTimeout(navHoldTimer)
        navHoldTimer = setTimeout(() => {
            navHoldTimer = null
            navHeld = true
            bumpScrollNav()
            if (direction === 'prev') scrollToLoadedTop()
            else scrollToLoadedBottom()
        }, NAV_HOLD_MS)
    }

    function navRelease() {
        if (navHoldTimer) clearTimeout(navHoldTimer)
        navHoldTimer = null
    }

    /** The finger left the button: no click follows. */
    function navCancel() {
        navRelease()
        navHeld = false
    }

    function navClick(direction: 'prev' | 'next') {
        bumpScrollNav()
        if (navHeld) {
            navHeld = false
            return
        }
        navigateInput(direction)
    }

    // The newest reply's ‹ page › ↻ row, floated at the bottom right while the
    // reader is below it in a long reply (floatingSwipe.ts; the user's
    // request, 2026-10-31). Chats.svelte says what the row does.
    let newestReplyControls = $state<NewestReplyControls | null>(null)
    let floatingSwipeShown = $state(false)
    let floatingSwipeHovered = $state(false)
    let floatingSwipePressed = $state(false)
    // Px of the view the composer covers when it is on screen: the copy sits above it.
    let floatingSwipeCover = $state(0)
    let floatingSwipeFrame = 0

    function updateFloatingSwipe() {
        floatingSwipeFrame = 0
        const controls = newestReplyControls
        const container = screenRoot as HTMLElement | null
        const reply = controls && container && DBState.db.nodeOnlyFloatingSwipe
            ? container.querySelector<HTMLElement>(`.chat-message-container[data-chat-slot="${controls.slot}"]`)
            : null
        if (!reply || !container) {
            floatingSwipeShown = false
            floatingSwipeHovered = false
            return
        }
        const viewRect = container.getBoundingClientRect()
        const composer = container.querySelector<HTMLElement>(':scope > [data-chat-composer]')
        const cover = composer ? Math.min(viewRect.height, Math.max(0, viewRect.bottom - composer.getBoundingClientRect().top)) : 0
        const rows = Array.from(reply.querySelectorAll<HTMLElement>(REPLY_ROW_BUTTONS))
            .filter((button) => button.getClientRects().length > 0)
            .map((button) => button.getBoundingClientRect())
        floatingSwipeCover = cover
        floatingSwipeShown = floatingSwipeShows(rows, reply.getBoundingClientRect(), { top: viewRect.top, bottom: viewRect.bottom - cover })
        if (!floatingSwipeShown) floatingSwipeHovered = false
    }

    function scheduleFloatingSwipe() {
        if (floatingSwipeFrame) return
        floatingSwipeFrame = requestAnimationFrame(updateFloatingSwipe)
    }

    function endFloatingSwipePress(event?: Event) {
        floatingSwipePressed = false
        if ((event as PointerEvent | undefined)?.pointerType !== 'mouse') floatingSwipeHovered = false
        window.removeEventListener('pointerup', endFloatingSwipePress)
        window.removeEventListener('pointercancel', endFloatingSwipePress)
        window.removeEventListener('blur', endFloatingSwipePress)
        bumpScrollNav()
    }

    function startFloatingSwipePress() {
        floatingSwipePressed = true
        bumpScrollNav()
        window.addEventListener('pointerup', endFloatingSwipePress)
        window.addEventListener('pointercancel', endFloatingSwipePress)
        window.addEventListener('blur', endFloatingSwipePress)
    }

    onMount(() => () => {
        window.removeEventListener('pointerup', endFloatingSwipePress)
        window.removeEventListener('pointercancel', endFloatingSwipePress)
        window.removeEventListener('blur', endFloatingSwipePress)
    })

    $effect(() => {
        void newestReplyControls
        void DBState.db.nodeOnlyFloatingSwipe
        scheduleFloatingSwipe()
    })

    /** ‹ or ›: another page is another text, so it shows from its start, where its own row is. */
    function floatingSwipe(direction: 'prev' | 'next') {
        const controls = newestReplyControls
        if (!controls) return
        if (direction === 'prev' ? controls.currentPage <= 1 : controls.currentPage >= controls.totalPages) return
        if (direction === 'prev') controls.prev()
        else controls.next()
        // Still the old page's element: the redraw takes its place.
        chatsInstance?.showMessageStart?.(controls.slot)
    }

    /** ↻ asks first when the row's ↻ does ("confirm reroll"). */
    async function floatingReroll() {
        const reroll = newestReplyControls?.reroll
        if (!reroll) return
        if (currentChatGenerating || currentChatPreparing) { notifyInfo(language.replyBusy); return }
        if (!DBState.db.confirmReroll || await alertConfirm(language.rerollConfirm)) reroll()
    }

    // A tap goes to the start of the previous or next input (the user's own
    // message), skipping replies (inputNav.ts). With none that way it goes to
    // the loaded top or the very bottom, as a hold does. Taps while the
    // smooth scroll still runs (until scrollend, at most NAV_STEP_MS) step on
    // from the last target.
    const NAV_STEP_MS = 1500
    let navStep: { direction: 'prev' | 'next', idx: number, at: number } | null = null
    $effect(() => {
        const root = screenRoot as HTMLElement | null | undefined
        if (!root) return
        const settled = () => { navStep = null }
        root.addEventListener('scrollend', settled)
        return () => root.removeEventListener('scrollend', settled)
    })

    function navigateInput(direction: 'prev' | 'next') {
        const container = (screenRoot ?? null) as HTMLElement | null
        chatsInstance?.releaseViewport?.()
        if (!container) return
        const viewTop = container.getBoundingClientRect().top
        const inputs = getLoadedMessages(container)
            .filter(({ el, idx }) => currentChat[idx]?.role === 'user' && el.getClientRects().length > 0)
            .map(({ el, idx }) => ({ el, idx, top: el.getBoundingClientRect().top - viewTop }))
        const now = performance.now()
        const after = navStep && navStep.direction === direction && now - navStep.at < NAV_STEP_MS ? navStep.idx : null
        const targetIdx = pickInputTarget(inputs, direction, { threshold: 30, after })
        const target = targetIdx === null ? undefined : inputs.find((input) => input.idx === targetIdx)
        if (!target) {
            navStep = null
            if (direction === 'prev') scrollToLoadedTop()
            else scrollToLoadedBottom()
            return
        }
        navStep = { direction, idx: target.idx, at: now }
        scrollWithinContainer(target.el, container, { block: 'start', behavior: 'smooth' })
    }
    // SPLIT-PANE-ISOLATION (2026-11-25): every async step checks its pane, chat and serial.
    $effect(() => {
        if (view.active && ScrollToMessageStore.value !== -1 && view.chat?.id) {
            requestPaneScroll(view.pane, view.chat.id, ScrollToMessageStore.value)
            ScrollToMessageStore.value = -1
        }
        const request = ScrollToMessageStore.request
        if (!request || !matchesScrollRequest(request, view.pane, view.chat?.id, ScrollToMessageStore.serial)) return
        ScrollToMessageStore.request = null
        void scrollToMessage(request)
    })

    async function scrollToMessage(request: PaneScrollRequest){
        const { index } = request
        const stillCurrent = () => matchesScrollRequest(request, view.pane, view.chat?.id, ScrollToMessageStore.serial)
        if (!stillCurrent()) return
        // Forces the loading of past messages not rendered on the screen
        isScrollingToMessage = true
        chatsInstance?.releaseViewport?.()
        try {
            const totalMessages = currentChat.length
            const neededLoadPages = totalMessages - index + 5

            if(loadPages < neededLoadPages){
                loadPages = neededLoadPages
                await tick()
                if (!stillCurrent()) return
            }

            let element: Element | null = null;
            // Poll for element existence (max 5 seconds)
            for(let i = 0; i < 50; i++){
                element = screenRoot?.querySelector(`[data-chat-index="${index}"]`) ?? null
                if(element) break;
                await sleep(100)
                if (!stillCurrent()) return
            }

            const chatContainer = (screenRoot ?? null) as HTMLElement | null;
            const preIndex = Math.max(0, index - 3)
            const preElement = screenRoot?.querySelector(`[data-chat-index="${preIndex}"]`)
            // Scroll within the chat container only — raw scrollIntoView climbs to
            // documentElement and, if the root is inflated, shoves the whole page up.
            if(chatContainer && preElement){
                scrollWithinContainer(preElement as HTMLElement, chatContainer, { block: 'start', behavior: 'instant' })
            } else if(chatContainer && element){
                scrollWithinContainer(element as HTMLElement, chatContainer, { block: 'start', behavior: 'instant' })
            }
            await sleep(50)
            if (!stillCurrent()) return

            if(element){
                // Wait for images to load to prevent layout shift
                if(chatContainer) {
                    const images = Array.from(chatContainer.querySelectorAll('img'));
                    const promises = images.map(img => {
                        if (img.complete) return Promise.resolve();
                        return new Promise(resolve => {
                            img.onload = () => resolve(null);
                            img.onerror = () => resolve(null);
                        });
                    });
                    // Wait for all images or timeout after 4 seconds
                    await Promise.race([
                        Promise.all(promises),
                        sleep(4000)
                    ]);
                    if (!stillCurrent()) return
                }

                if(chatContainer){
                    scrollWithinContainer(element as HTMLElement, chatContainer, { block: 'start', behavior: 'instant' })
                    // Small delay and scroll again to ensure position is correct after any final layout adjustments
                    await sleep(50)
                    if (!stillCurrent()) return
                    scrollWithinContainer(element as HTMLElement, chatContainer, { block: 'start', behavior: 'instant' })
                }

                element.classList.add('ring-2', 'ring-blue-500')
                setTimeout(() => {
                    element.classList.remove('ring-2', 'ring-blue-500')
                }, 2000)
            }
        } finally {
            if (ScrollToMessageStore.serial === request.serial) isScrollingToMessage = false
        }
    }

    async function send(){
        return sendMain(false)
    }
    async function sendContinue(){
        return sendMain(true)
    }

    // CHAT-COMPACT (2026-11-23): intercept before any send side effect or message insertion.
    let compactRunning = false
    async function runCompact(focusNote = '', onAccepted?: () => void) {
        const char = DBState.db.characters[view.characterIndex]
        const chat = char?.chats?.[view.chatIndex]
        const reason = compactGuardReason(!!char && !!chat && currentChatReady,
            compactRunning || remoteBusy || !!chat && (preparingChatSends.has(chatGenKey(chat.id)) || $generationStates.has(chatGenKey(chat.id))),
            !!char && !!chat && !!getActiveHypaV3Preset(DBState.db, char, chat))
        if (reason) {
            notifyInfo(reason === 'noChat' ? language.chatCompactNoChat : reason === 'busy' ? language.chatCompactBusy : language.chatCompactNoMemory)
            return { accepted: false, succeeded: false }
        }
        if (!char || !chat) return { accepted: false, succeeded: false }
        compactRunning = true
        onAccepted?.()
        try {
            const result = await compactChat(char, chat, DBState.db.nodeOnlyChatCompactMode ?? 'count',
                DBState.db.nodeOnlyChatCompactKeep ?? 6, focusNote)
            if (result === 'empty') notifyInfo(language.chatCompactEmpty)
            else { void requestImmediateSave(); notifySuccess(language.chatCompactDone) }
            return { accepted: true, succeeded: true }
        } catch (error) {
            void requestImmediateSave()
            alertError(`[HypaV3] ${error}`)
            return { accepted: true, succeeded: false }
        } finally {
            compactRunning = false
        }
    }

    async function sendMain(continueResponse:boolean) {
        if (!continueResponse) {
            const focusNote = compactCommand(messageInput)
            if (focusNote !== null) {
                const command = messageInput
                const result = await runCompact(focusNote, () => { messageInput = '' })
                if (result.accepted && !result.succeeded && !messageInput) messageInput = command
                return
            }
        }
        const selectedCharacter = DBState.db.characters[view.characterIndex]
        const selectedChatRoom = selectedCharacter?.chats?.[view.chatIndex]
        if(!selectedCharacter || !selectedChatRoom) return
        if(remoteBusy) { notifyInfo(language.remoteReplyRunning); return }

        let generationTarget = captureGenerationTarget(selectedCharacter, selectedChatRoom)
        const genKey = chatGenKey(generationTarget.chatId)
        let route = captureChatMainRoute(selectedCharacter, selectedChatRoom)
        let emotionRoute = captureChatModelRoute(selectedChatRoom, 'emotion')
        let memoryRoute = captureChatModelRoute(selectedChatRoom, 'memory')
        const admission = getGenerationAdmission(genKey, {
            characterId: generationTarget.characterId,
            chatId: generationTarget.chatId,
            presetId: route.kind === 'modelPreset' ? route.presetId : undefined,
            providerKey: route.kind === 'block' ? undefined : route.providerKey,
            modelId: route.kind === 'modelPreset'
                ? route.modelId
                : route.kind === 'classic'
                    ? route.aiModel
                    : undefined,
        })
        if(admission.allowed === false){
            if(admission.reason !== 'same-chat'){
                // The slots are held by other chats, whose Stop buttons are
                // not on screen. One that has run for a while may be stuck
                // (#85): offer to stop it from here instead of forcing a reload.
                const now = Date.now()
                const holder = [...$generationStates.entries()]
                    .filter(([key, entry]) => key !== genKey
                        && entry.kind === 'live'
                        && now - entry.startedAt > BLOCKED_SEND_STOP_OFFER_MS
                        && (admission.reason !== 'provider-limit' || entry.context?.providerKey === admission.providerKey))
                    .sort(([, a], [, b]) => a.startedAt - b.startedAt)[0]
                if(holder){
                    if(await alertConfirm(language.errors.otherChatGenerationStopConfirm)){
                        stopGeneration(holder[0], { onForceReleased: onGenerationForceReleased })
                    }
                }
                else{
                    alertError('Another chat is holding a generation slot.')
                }
            }
            return
        }
        // Any number of chats may generate at once (the user's request,
        // 2026-10-17); only this chat's own pending send blocks a second one.
        if(preparingChatSends.has(genKey)){
            return
        }
        preparingChatSends.add(genKey)
        let chatLease: ChatLeaseTarget | null = null
        let endSendTurn: (() => void) | null = null
        let echoSendId: string | null = null

        try {
        const capturedInput = messageInput
        const capturedTranslate = messageInputTranslate
        // The input versions shown now are what this send uses (inputVersions.ts).
        let capturedRequestInput = pressedInput(selectedChatRoom.message)
        const waitingForChat = !!selectedChatRoom._placeholder
        const capturedFiles = [...fileInput]
        const capturedDraftChaId = draftChaId
        const capturedDraftChatId = draftChatId
        echoSendId = !continueResponse && capturedInput !== '' && !capturedInput.startsWith('/') ? v4() : null
        if (echoSendId) pendingSendEchoes = setSendEcho(pendingSendEchoes, generationTarget.chatId, { sendId: echoSendId, text: capturedInput })
        const ready = await ensureGenerationTargetReady(generationTarget)
        if(!ready && waitingForChat && !get(chatDeselected) && view.characterIndex === DBState.db.characters.indexOf(selectedCharacter) &&
            view.chatIndex === selectedCharacter.chats.findIndex(chat => chat?.id === generationTarget.chatId)) {
            alertError('Chat is still loading. Please wait a moment.')
        }
        // A send queued during hydration belongs only to the chat still open here.
        if(!ready || (waitingForChat && get(chatDeselected)) || cancelledPreparingChatSends.has(genKey) ||
            !hydratedSendTargetStillOpen(DBState.db.characters, generationTarget, view.characterIndex, view.chatIndex)) return
        generationTarget = ready.target
        const targetCharacter = ready.character
        const activeChat = ready.chat
        if(waitingForChat) {
            capturedRequestInput = pressedInput(activeChat.message)
            route = captureChatMainRoute(targetCharacter, activeChat)
            emotionRoute = captureChatModelRoute(activeChat, 'emotion')
            memoryRoute = captureChatModelRoute(activeChat, 'memory')
        }
        // Record the variables before this send and whether its input reaches
        // the chat, so a mid-send copy keeps the input in the right place.
        if(!continueResponse) endSendTurn = beginSendTurn(activeChat, capturedInput, capturedTranslate, v4)
        const claim = await claimChatForSend(targetCharacter.chaId, activeChat.id)
        if (claim.ok === true) chatLease = { chaId: targetCharacter.chaId, chatId: activeChat.id }
        if (cancelledPreparingChatSends.has(genKey) || (waitingForChat && (get(chatDeselected) ||
            !hydratedSendTargetStillOpen(DBState.db.characters, generationTarget, view.characterIndex, view.chatIndex)))) return
        if (claim.ok === false) {
            notifyError(chatWriterClaimMessage(claim))
            return
        }
        const moduleContext = captureModuleRuntimeContext(targetCharacter, activeChat)

        let cha = activeChat.message

        if(capturedInput.startsWith('/')){
            const commandProcessed = await processMultiCommand(capturedInput, {
                character: targetCharacter,
                chat: activeChat,
                moduleContext,
            })
            if(commandProcessed !== false){
                const selected = resolveGenerationTarget(DBState.db.characters, generationTarget)
                if(selected && view.characterIndex === selected.characterIndex && view.chatIndex === selected.chatIndex){
                    messageInput = ''
                    messageInputTranslate = ''
                }
                removeChatDraft(capturedDraftChaId, capturedDraftChatId)
                return
            }
        }

        let inputToSend = capturedInput
        if(capturedFiles.length > 0){
            for(const file of capturedFiles){
                inputToSend += `{{inlayed::${file}}}`
            }
        }

        // The last point a tap on the spinner can call the send off: the input
        // trigger and editinput scripts below may change the chat and its
        // variables, so from here the send goes through (Stop works again once
        // the reply starts).
        if (cancelledPreparingChatSends.has(genKey)) return

        if(inputToSend === ''){
            if(cha.length === 0 || cha[cha.length - 1].role !== 'user'){
                if(DBState.db.useSayNothing){
                    cha.push({
                        role: 'user',
                        data: '*says nothing*',
                        name: null
                    })
                    markSendInputPushed(activeChat.id)
                }
            }
        }
        else{
            if(targetCharacter.type === 'character'){
                let triggerResult = await runTrigger(targetCharacter,'input', {
                    chat: activeChat,
                    targetCharacter,
                    targetChat: activeChat,
                    moduleContext,
                })
                if(triggerResult){
                    cha = triggerResult.chat.message
                }

                const sent: Message = {
                    role: 'user',
                    data: await processScript(targetCharacter,inputToSend,'editinput', {}, moduleContext),
                    time: Date.now(),
                    name: null
                }
                // What was typed, before the bot's regex and Lua edited it:
                // the input under a reply and the chat title show this (typedInput.ts).
                rememberTypedInput(sent, inputToSend)
                if (echoSendId) pendingSendEchoes = clearSendEcho(pendingSendEchoes, generationTarget.chatId, echoSendId)
                cha.push(sent)
                markSendInputPushed(activeChat.id)
            }
            else{
                const sent: Message = {
                    role: 'user',
                    data: inputToSend,
                    time: Date.now(),
                    name: null
                }
                rememberTypedInput(sent, inputToSend)
                if (echoSendId) pendingSendEchoes = clearSendEcho(pendingSendEchoes, generationTarget.chatId, echoSendId)
                cha.push(sent)
                markSendInputPushed(activeChat.id)
            }
        }

        // The new input gets its id now, not when sendChat assigns missing ids
        // a moment later: the id is part of a message's render key
        // (Chats.svelte), so getting one then remounted the message and closed
        // an edit opened on it right after sending.
        for(const message of cha){
            message.chatId ??= v4()
        }

        const attached = resolveGenerationTarget(DBState.db.characters, generationTarget)
        if(!attached) return
        attached.chat.message = cha
        if (chatTitleState(attached.character, attached.chat.id) === 'auto') retitleChatFromLastInput(attached.character.chats, attached.chatIndex)
        generationTarget = captureGenerationTarget(attached.character, attached.chat)
        if(view.characterIndex === attached.characterIndex && view.chatIndex === attached.chatIndex){
            messageInput = ''
            messageInputTranslate = ''
            fileInput = []
        }
        removeChatDraft(capturedDraftChaId, capturedDraftChatId)

        await sleep(10)
        const stillSelected = resolveGenerationTarget(DBState.db.characters, generationTarget)
        if(stillSelected && view.characterIndex === stillSelected.characterIndex && view.chatIndex === stillSelected.chatIndex){
            updateInputSizeAll()
        }
        // sendChat claims generation state synchronously before its first
        // await, so releasing the pre-send guard immediately before this call
        // leaves no event-loop gap for a duplicate click.
        preparingChatSends.delete(genKey)
        const sendStartedAt = Date.now()
        if (!continueResponse) markSendGenerationStarted(activeChat.id)
        const sent = await sendChatMain(
            continueResponse,
            generationTarget,
            moduleContext,
            route,
            emotionRoute,
            memoryRoute,
            capturedRequestInput,
        )
        if (sent && !continueResponse) markGeneratedReply(generationTarget, sendStartedAt)
        return sent
        } finally {
            if (echoSendId) pendingSendEchoes = clearSendEcho(pendingSendEchoes, generationTarget.chatId, echoSendId)
            endSendTurn?.()
            preparingChatSends.delete(genKey)
            cancelledPreparingChatSends.delete(genKey)
            await finishChatLease(chatLease)
        }

    }

    // Fullscreen compose mode: the same messageInput, just shown in a full-screen
    // editor. Enter inserts a newline (no send); sending is via the Send button.
    let composerFullscreen = $state(false)
    let fullscreenEle:HTMLTextAreaElement = $state()
    // Lift the chat layer above the docked sidebar while the editor is open (see ChatScreen).
    $effect(() => {
        if (composerFullscreen) return holdChatEditorOverlay()
    })
    $effect(() => {
        if (composerFullscreen && fullscreenEle) {
            const el = fullscreenEle
            requestAnimationFrame(() => {
                el.focus()
                el.selectionStart = el.selectionEnd = el.value.length
            })
        }
    })
    async function exitFullscreen(){
        composerFullscreen = false
        persistDraftNow()   // checkpoint the draft on return from the expanded composer
        await tick()   // let the inline composer re-measure with the latest text
        updateInputSizeAll()
        updateInputTransateMessage(false)
    }
    function sendFullscreen(){
        composerFullscreen = false
        send()
    }

    // With an empty input (and no attachments) and the last message being the
    // user's, pressing send doesn't add a new message — it regenerates a reply
    // to that last message. Surface that as a reroll affordance.
    const willResend = $derived.by(() => {
        if (messageInput !== '' || fileInput.length > 0) return false
        const cha = DBState.db.characters[view.characterIndex]
        if (!cha) return false
        const msgs = cha.chats?.[view.chatIndex]?.message
        if (!msgs || msgs.length === 0) return false
        return msgs[msgs.length - 1].role === 'user'
    })

    function getLastCharMsgIn(chat: ChatData | null | undefined) {
        const msgs = chat?.message
        if (!msgs || msgs.length === 0) return null
        const index = findLastReplyIndex(msgs)
        return index === -1 ? null : msgs[index]
    }

    // The newest input each running send read into its prompt, by chat id
    // (sendChatMain fills it, markRequestInput takes it).
    const requestInputs = new Map<string, SentInput>()

    /** The newest reply remembers the input its request read (inputVersions.ts). */
    function markRequestInput(chat: ChatData | null | undefined) {
        const sent = chat?.id ? requestInputs.get(chat.id) : undefined
        if (chat?.id) requestInputs.delete(chat.id)
        const msgs = chat?.message
        if (!msgs) return
        const replyIndex = findLastReplyIndex(msgs)
        if (replyIndex < 0) return
        const inputIndex = previousInputIndex(msgs, replyIndex)
        if (inputIndex >= 0) recordSentRequestInput(msgs[replyIndex], msgs[inputIndex], sent)
    }

    function getLastCharMsg() {
        const char = DBState.db.characters[view.characterIndex]
        return getLastCharMsgIn(char?.chats?.[view.chatIndex])
    }

    async function reroll() {
        if(currentChatGenerating) { notifyInfo(language.replyBusy); return }
        if(remoteBusy) { notifyInfo(language.remoteReplyRunning); return }
        let placeholderChatId: string | null = null
        const targetCharacter = DBState.db.characters[view.characterIndex]
        const targetChat = targetCharacter?.chats?.[view.chatIndex]
        if(!targetCharacter || !targetChat) return
        let generationTarget = captureGenerationTarget(targetCharacter, targetChat)
        const genKey = chatGenKey(generationTarget.chatId)
        if(preparingChatSends.has(genKey)) { notifyInfo(language.replyBusy); return }
        const replyIndex = findLastReplyIndex(targetChat.message)
        if (!flushReplyInputEdit(targetChat, replyIndex)) return
        // The input version shown now is what this reroll uses (inputVersions.ts).
        let requestInput = pressedInput(targetChat.message)
        preparingChatSends.add(genKey)
        let chatLease: ChatLeaseTarget | null = null
        try {
        const ready = await ensureGenerationTargetReady(generationTarget)
        if(!ready || cancelledPreparingChatSends.has(genKey) ||
            !hydratedSendTargetStillOpen(DBState.db.characters, generationTarget, view.characterIndex, view.chatIndex)) return
        generationTarget = ready.target
        const activeChat = ready.chat
        if (targetChat._placeholder) requestInput = pressedInput(activeChat.message)
        const claim = await claimChatForSend(ready.character.chaId, activeChat.id)
        if (claim.ok === true) chatLease = { chaId: ready.character.chaId, chatId: activeChat.id }
        if (cancelledPreparingChatSends.has(genKey)) return
        if (claim.ok === false) {
            notifyError(chatWriterClaimMessage(claim))
            return
        }
        const lastMsg = getLastCharMsgIn(activeChat)
        if (!lastMsg) return

        // A reply that looked like an error is replaced, not kept as a page.
        let dropErrorReply = false
        const replacesError = shownSwipeIsErrorLike(lastMsg)
        if (replacesError) {
            const removed = deleteShownSwipe(lastMsg)
            if (removed) removeSwipeCheckpoint(lastMsg, removed.removedIndex, removed.previousCount)
            else dropErrorReply = true
            delete lastMsg.nodeOnlyErrorSwipe
        }
        // Chat variables: the new candidate starts from the turn's baseline,
        // not from what the previous candidate left (chatScriptstateCheckpoint.ts).
        const scriptstateBeforeReroll = snapshotScriptstate(activeChat.scriptstate)
        const targetIndex = activeChat.message.indexOf(lastMsg)

        // Generate new response
        // Preserve trailing comment/disabled messages (e.g. branch comments)
        for (const message of activeChat.message) message.chatId ??= v4()
        let cha = safeStructuredClone(activeChat.message)
        const originalMessages = safeStructuredClone(cha)
        if(cha.length === 0) return
        openMenu = false

        const trailingComments = []
        while(cha.length > 0 && (cha[cha.length - 1].isComment || cha[cha.length - 1].disabled)) {
            trailingComments.unshift(cha.pop())
        }

        if(cha.length === 0) return
        const saying = cha[cha.length - 1].saying
        let sayingQu = 2
        while(cha[cha.length - 1].role !== 'user'){
            if(cha[cha.length - 1].saying === saying){
                sayingQu -= 1
                if(sayingQu === 0) break
            }
            let msg = cha.pop()
            if(!msg) return
        }
        // Roll the variables back only when the rerolled reply is among the
        // popped messages (a chat ending on the user's turn rerolls nothing old).
        const restoredBaseline = targetIndex >= cha.length && restoreScriptstateBeforeReroll(activeChat, lastMsg)
        activeChat.message = cha
        // The old reply stays on screen, its swipes browsable, until the new
        // one has text (gui/rerollPlaceholder.ts; the user's request, 2026-10-09).
        if (targetIndex >= cha.length && activeChat.id) {
            placeholderChatId = activeChat.id
            // Held: the reply shown now stays shown, the new one is the next
            // page (the user's request, 2026-10-19); one being replaced as an
            // error is not.
            // The copy (and the comments after it) is also what a save puts
            // back while the reply is out of the chat (chatCopySnapshot.ts).
            setRerollPlaceholder({ chaId: ready.character.chaId, chatId: activeChat.id, index: cha.length, message: safeStructuredClone(lastMsg), hold: !replacesError, trailing: safeStructuredClone(trailingComments) })
        }
        preparingChatSends.delete(genKey)
        const rerollStartedAt = Date.now()
        const generated = await sendChatMain(false, generationTarget, undefined, undefined, undefined, undefined, requestInput)
            .catch((error) => { alertError(error); return false })

        const attached = resolveGenerationTarget(DBState.db.characters, generationTarget)
        if(!attached) return
        generationTarget = captureGenerationTarget(attached.character, attached.chat)
        if (attached.chat._placeholder) return
        const currentMsgs = attached.chat.message
        // The user's request, 2026-12-19: keep changes to the old pages on
        // success and on Stop, including the text still under the pencil.
        if (placeholderChatId && flushRerollEdit(placeholderChatId)) notifyInfo(language.rerollEditSaved)
        const copy: RerollPlaceholder<Message> | undefined = placeholderChatId ? get(rerollPlaceholders).get(placeholderChatId) : undefined
        // The fork resolves the original generation target by identity.
        // Queue it if this pane moved while the reroll was running.
        if (view.characterIndex !== attached.characterIndex || view.chatIndex !== attached.chatIndex || view.chat?.id !== attached.chat.id) {
            trackChatForSave(attached.character.chaId, attached.chat.id)
            void requestImmediateSave()
        }

        // A missing or old reply id means generation did not produce a new reply here.
        const originalIds = new Set(originalMessages.map((message) => message.chatId).filter(Boolean))
        const newLastMsg = getLastCharMsgIn(attached.chat)
        if (!generated || !newLastMsg?.chatId || originalIds.has(newLastMsg.chatId)) {
            attached.chat.message = failedRerollMessages(originalMessages, targetIndex, copy)
            if (copy?.deletedBy !== undefined) {
                restoreScriptstateBeforeReroll(attached.chat, copy.message)
            } else {
                if (restoredBaseline) restoreScriptstateSnapshot(attached.chat, scriptstateBeforeReroll)
                if (copy?.hold && (copy.message.swipeId !== lastMsg.swipeId || copy.message.swipes?.length !== lastMsg.swipes?.length)) {
                    restoreShownSwipeScriptstate(attached.chat, copy.message)
                }
            }
            return
        }

        // Restore trailing comments after the new message
        if (trailingComments.length > 0) {
            currentMsgs.push(...trailingComments)
            attached.chat.message = currentMsgs
        }

        // Save new response to swipes
        if (copy?.deletedBy === undefined && (copy?.hold || !newLastMsg.swipes)) {
            const previous = copy?.hold ? copy : { message: originalMessages[targetIndex] }
            const merged = mergedRerollPages(dropErrorReply ? null : previous, newLastMsg, restoredBaseline)
            newLastMsg.swipes = merged.swipes
            newLastMsg.swipeId = merged.swipeId
            if (merged.checkpoint) newLastMsg.scriptstateCheckpoint = merged.checkpoint
            else delete newLastMsg.scriptstateCheckpoint
            // The new reply is a new message: the earlier swipes keep their marks,
            // and the lines the auxiliary model added to them (auxLorebook.ts).
            if (lastMsg.nodeOnlyRequestInputs) newLastMsg.nodeOnlyRequestInputs = { ...lastMsg.nodeOnlyRequestInputs }
            const auxLines = mergeAuxLines(lastMsg.nodeOnlyAuxLines, newLastMsg.nodeOnlyAuxLines)
            if (auxLines) newLastMsg.nodeOnlyAuxLines = auxLines
        }
        if (newLastMsg) markErrorLikeReply(newLastMsg, Date.now() - rerollStartedAt)
        markRequestInput(attached.chat)
        // The chat is still open: the page shown while it was rerolled stays
        // shown (rerollPlaceholder.ts). Away from it, the new reply shows.
        const keptSwipe = placeholderChatId ? heldRerollSwipe(placeholderChatId) : null
        const onScreen = view.characterIndex === attached.characterIndex && view.chatIndex === attached.chatIndex
        if (newLastMsg && keptSwipe !== null && onScreen) {
            // The new reply waits on its page; its arrow shows a dot until it is seen.
            const newIndex = newLastMsg.swipeId ?? 0
            if (showSwipe(newLastMsg, keptSwipe)) {
                restoreShownSwipeScriptstate(attached.chat, newLastMsg)
                markNewSwipe(newLastMsg, newIndex)
            }
        }
        } finally {
            if (placeholderChatId) clearRerollPlaceholder(placeholderChatId)
            preparingChatSends.delete(genKey)
            cancelledPreparingChatSends.delete(genKey)
            await finishChatLease(chatLease)
        }
    }

    // Swipes of any reply (`index`), the newest one by default. Only switching
    // the newest reply brings back the chat variables its swipe left: later
    // messages have changed them since an older reply was written.
    function swipeContext(index?: number) {
        const char = DBState.db.characters[view.characterIndex]
        const chat = char?.chats?.[view.chatIndex]
        const target = getLastCharMsgIn(chat)
        const msg = index === undefined ? target : (chat?.message?.[index] ?? null)
        return { chat, msg, isTarget: !!msg && msg === target }
    }

    // The user's request, 2026-12-12: save before a reply changes which input version is shown.
    function flushReplyInputEdit(chat: ChatData, replyIndex: number): boolean {
        const messageKey = replyInputKey(chat.message, replyIndex)
        if (!messageKey) return true
        const inputIndex = previousInputIndex(chat.message, replyIndex)
        const input = chat.message[inputIndex]
        flushInputEdits(view.pane, chat.id, messageKey)
        return chat.message[inputIndex] === input
    }

    function switchSwipe(step: -1 | 1, index?: number) {
        const { chat, msg, isTarget } = swipeContext(index)
        if (!chat || !msg) return
        if (!flushReplyInputEdit(chat, chat.message.indexOf(msg))) return
        // Moving off a reply that looked like an error (10 s, 100 chars or
        // fewer) drops its page (the user's request, 2026-10-17).
        if (!currentChatGenerating && shownSwipeIsErrorLike(msg)) {
            const removed = dropShownSwipe(msg, step)
            if (removed) {
                removeSwipeCheckpoint(msg, removed.removedIndex, removed.previousCount)
                delete msg.nodeOnlyErrorSwipe
                shiftNewMarkAfterDelete(msg, removed.removedIndex)
                seeShownSwipe(msg)
                followRequestedInput(chat, msg)
                if (isTarget) restoreShownSwipeScriptstate(chat, msg)
                DBState.db.characters[view.characterIndex].reloadKeys += 1
                return
            }
        }
        if (!stepSwipe(msg, step)) return
        seeShownSwipe(msg)
        followRequestedInput(chat, msg)
        // Swipes can be browsed while a reply is being written (the user's
        // request, 2026-10-09); the chat variables stay as the generation
        // found them then.
        if (isTarget && !currentChatGenerating) restoreShownSwipeScriptstate(chat, msg)
        DBState.db.characters[view.characterIndex].reloadKeys += 1
    }

    // Browsing a marked reply swipe shows the input version used to request it.
    // An input version arrow never moves the reply (2026-11-05).
    function followRequestedInput(chat: ChatData, reply: Message, replyIndex = chat.message.indexOf(reply)) {
        const input = chat.message[previousInputIndex(chat.message, replyIndex)]
        const version = requestedInputVersion(reply, input)
        if (!input || version === null || version === input.data) return
        input.data = version
        const character = DBState.db.characters[view.characterIndex]
        if (character && chatTitleState(character, chat.id) === 'auto') retitleChatFromLastInput(character.chats, view.chatIndex)
    }

    function switchPlaceholderSwipe(chatId: string, step: -1 | 1, newHasText: boolean) {
        const currentPlaceholder = get(rerollPlaceholders).get(chatId)
        const currentChat = DBState.db.characters[view.characterIndex]?.chats?.[view.chatIndex]
        if (currentPlaceholder && currentChat?.id === chatId && !flushReplyInputEdit(currentChat, currentPlaceholder.index)) return
        if (currentPlaceholder?.chaId && flushRerollEdit(chatId)) trackChatForSave(currentPlaceholder.chaId, chatId)
        if (!stepRerollPlaceholderSwipe(chatId, step, newHasText)) return
        const placeholder = get(rerollPlaceholders).get(chatId)
        const chat = DBState.db.characters[view.characterIndex]?.chats?.[view.chatIndex]
        if (placeholder && chat?.id === chatId && !placeholder.showingNew) {
            followRequestedInput(chat, placeholder.message, placeholder.index)
        }
    }

    /** After a send: mark its reply when it looks like an error (chatSwipes.ts). */
    function markGeneratedReply(target: GenerationTargetIdentity, startedAt: number) {
        const resolved = resolveGenerationTarget(DBState.db.characters, target)
        const reply = resolved ? getLastCharMsgIn(resolved.chat) : null
        if (reply) markErrorLikeReply(reply, Date.now() - startedAt)
        if (resolved) markRequestInput(resolved.chat)
        // A renamed (green) title turns yellow once the chat answers past it.
        if (resolved) ageManualChatTitle(resolved.character, resolved.chat.id)
    }

    function unReroll(index?: number) {
        switchSwipe(-1, index)
    }

    function nextSwipe(index?: number) {
        switchSwipe(1, index)
    }

    function deleteSwipe(index?: number) {
        if(currentChatGenerating || currentChatPreparing) { notifyInfo(language.replyBusy); return }
        const { chat, msg, isTarget } = swipeContext(index)
        if (!chat || !msg) return
        const removed = deleteShownSwipe(msg)
        if (!removed) return
        removeSwipeCheckpoint(msg, removed.removedIndex, removed.previousCount)
        shiftErrorMarkAfterDelete(msg, removed.removedIndex)
        shiftNewMarkAfterDelete(msg, removed.removedIndex)
        seeShownSwipe(msg)
        if (isTarget) restoreShownSwipeScriptstate(chat, msg)
        DBState.db.characters[view.characterIndex].reloadKeys += 1
    }

    // The abort controller lives in the per-chat generation-state registry so
    // the Stop button aborts the generation of the chat it is shown for (not
    // whatever this screen instance last started). See generationState.ts.
    function currentChatGenKey(){
        const char = DBState.db.characters[view.characterIndex]
        return chatGenKey(char?.chats?.[view.chatIndex]?.id)
    }

    // CHAT-REPLY-STATUS (2026-11-30): follow this pane's send target in split view.
    const composerReply = createReplyIndicator(() => {
        const chat = DBState.db.characters[view.characterIndex]?.chats?.[view.chatIndex]
        return { chatId: chat?.id, chat }
    })

    // Stop affordance is per-chat: shown when the CURRENTLY SELECTED chat has
    // a generation entry (live or background), so the button always targets
    // the chat it is rendered for — generate in A, switch to B, and B shows
    // Send while A (revisited) still shows a working Stop. Recomputes on chat
    // switch because currentChatGenKey reads the selected char/chatPage.
    let currentChatGenerating = $derived($generationStates.has(currentChatGenKey()))
    let currentChatPreparing = $derived(preparingChatSends.has(currentChatGenKey()))
    let currentChatAuxGenerating = $derived($auxiliaryGenerating.has(currentChatGenKey()))
    let currentChatProcessStage = $derived($generationStates.get(currentChatGenKey())?.stage ?? 0)
    // Another device is writing a reply in this chat (remoteActivity.ts): the
    // composer shows it busy, and sending waits, or both devices would write
    // into the same chat and one of them would end up a copy.
    let remoteBusy = $derived(!currentChatGenerating && !!draftChatId && $remoteGenerations.has(draftChatId))

    async function sendChatMain(
        continued:boolean = false,
        capturedTarget?:GenerationTargetIdentity,
        capturedModuleContext?:ModuleRuntimeContext,
        capturedRoute?:RequestModelRouteSnapshot,
        capturedEmotionRoute?:RequestModelRouteSnapshot,
        capturedMemoryRoute?:RequestModelRouteSnapshot,
        capturedRequestInput?:SentInput,
    ) {

        let generationTarget = capturedTarget
        if(!generationTarget){
            const char = DBState.db.characters[view.characterIndex]
            const chat = char?.chats?.[view.chatIndex]
            if(!char || !chat) return false
            generationTarget = captureGenerationTarget(char, chat)
        }
        if(!capturedModuleContext || !capturedRoute || !capturedEmotionRoute || !capturedMemoryRoute){
            const target = resolveGenerationTarget(DBState.db.characters, generationTarget)
            if(!target) return false
            capturedModuleContext ??= captureModuleRuntimeContext(target.character, target.chat)
            capturedRoute ??= captureChatMainRoute(target.character, target.chat, capturedModuleContext)
            capturedEmotionRoute ??= captureChatModelRoute(target.chat, 'emotion')
            capturedMemoryRoute ??= captureChatModelRoute(target.chat, 'memory')
        }
        const genKey = chatGenKey(generationTarget.chatId)
        // Mirror sendChat's per-chat guard BEFORE any side effects: a blocked
        // send must not run the unconditional conclude below, which would tear
        // down the RUNNING generation's guard entry and tombstone (e.g. Enter
        // pressed while an auto-resume is streaming).
        if ($generationStates.has(genKey)) {
            return false
        }
        const abortController = new AbortController()
        registerAbort(genKey, abortController)
        requestInputs.delete(genKey)
        let generated = false
        try {
            generated = await sendChat(-1, {
                signal:abortController.signal,
                continue:continued,
                generationTarget,
                moduleContext: capturedModuleContext,
                routeSnapshot: capturedRoute,
                emotionRouteSnapshot: capturedEmotionRoute,
                memoryRouteSnapshot: capturedMemoryRoute,
                onRequestInput: (chatId, text) => requestInputs.set(genKey, { chatId, text }),
                requestInput: capturedRequestInput,
            })
        } catch (error) {
            console.error(error)
            // Stop rejects a request still waiting with an AbortError ("signal
            // is aborted without reason"), shown as an unknown error (the
            // user's report, 2026-10-26). It is the user's own stop.
            if (!abortController.signal.aborted) {
                recordReplyOutcome(genKey, 'failed')
                alertError(error)
            }
        }
        // Owner-scoped: after a forced release (stopGeneration) this send may
        // conclude long after a newer send took the chat; leave that one alone.
        if(!endGeneration(genKey, { controller: abortController })){
            return generated
        }
        // Send concluded on THIS client (success, failure or abort alike) —
        // drop the resumable-send tombstone so no later boot re-runs it.
        clearPendingSend(genKey)
        if(DBState.db.playMessage){
            playNotificationSound(DBState.db.messageSound, DBState.db.messageSoundVolume)
        }
        return generated
    }

    // Auto-resume of an interrupted send (pendingSends.ts): discovery flags a
    // chat whose send died mid-pipeline with no recoverable response; opening
    // that chat re-runs the send once, as if the user pressed send again on
    // the same conversation tail. Unlike sendChatMain this must NOT touch
    // messageInput (a typed draft survives) and adds no new user message —
    // the original one is already the chat's last message.
    //
    // Everything is revalidated at execution time (a macrotask after the
    // effect): the selection must still point at the flagged chat, nothing may
    // be generating, the chat must still end on the user's turn, and the
    // server-side CLAIM must succeed — the atomic claim is what makes the
    // re-run at-most-once across devices, tabs and reloads.
    async function resumeInterruptedSend(chatId: string) {
        if (currentChatGenKey() !== chatId || $generationStates.has(chatId)) {
            // Not runnable right now (selection moved / something generating)
            // but not concluded either — restore the flag so returning to the
            // chat can retry without waiting for another discovery pass (and
            // without a duplicate notice).
            markResumable(chatId)
            return
        }
        const char = DBState.db.characters[view.characterIndex]
        const chat = char?.chats?.[view.chatIndex]
        const last = chat?.message?.[chat.message.length - 1]
        if (!last || last.role !== 'user') return        // tail changed — concluded
        if (!await claimPendingSend(chatId)) return      // another client won (or server unreachable)
        if (currentChatGenKey() !== chatId || $generationStates.has(chatId)) return
        const resumedChar = DBState.db.characters[view.characterIndex]
        const resumedChat = resumedChar?.chats?.[view.chatIndex]
        if (!resumedChar || !resumedChat || resumedChat.id !== chatId) return
        const claim = await forageStorage.claimChatWriterSession(resumedChar.chaId, resumedChat.id)
        if (claim.ok === false) {
            if (claim.reason === 'busy' || claim.reason === 'unavailable') markResumable(chatId)
            return
        }
        const chatLease: ChatLeaseTarget = { chaId: resumedChar.chaId, chatId: resumedChat.id }
        const generationTarget = captureGenerationTarget(resumedChar, resumedChat)
        const abortController = new AbortController()
        registerAbort(chatId, abortController)
        try {
            await sendChat(-1, { signal: abortController.signal, generationTarget })
        } catch (error) {
            console.error(error)
            if (!abortController.signal.aborted) recordReplyOutcome(chatId, 'failed')
        } finally {
            await finishChatLease(chatLease)
        }
        if(endGeneration(chatId, { controller: abortController })){
            clearPendingSend(chatId)
        }
    }

    // One-shot via takeResumable; the timeout escapes the effect before the
    // send mutates tracked state.
    $effect(() => {
        const char = DBState.db.characters[view.characterIndex]
        const chatId = char?.chats?.[view.chatIndex]?.id
        if (!chatId || !$resumableSends.has(chatId)) return
        if ($generationStates.has(chatGenKey(chatId))) return
        if (!takeResumable(chatId)) return
        setTimeout(() => { void resumeInterruptedSend(chatId) }, 0)
    })

    function abortChat(){
        if (currentChatPreparing && !currentChatGenerating) {
            cancelledPreparingChatSends.add(currentChatGenKey())
            const echo = pendingSendEchoes.get(currentChatSlot?.id ?? '')
            if (echo && currentChatSlot) pendingSendEchoes = clearSendEcho(pendingSendEchoes, currentChatSlot.id, echo.sendId)
            return
        }
        stopGeneration(currentChatGenKey(), { onForceReleased: onGenerationForceReleased })
    }

    // Stop was pressed but the generation never wound down (#85): its entry
    // was dropped so sending works again. The stuck send is over for the
    // user, so its resumable tombstone goes too.
    function onGenerationForceReleased(chatKey: string){
        clearPendingSend(chatKey)
        notifyWarning(language.errors.generationForceReleased)
    }

    let { userIconPortrait, currentUsername, userIcon } = $derived.by(() => {
        const bindedPersona = view.chat?.bindedPersona

        if(bindedPersona){
            const persona = boundPersona(DBState.db, bindedPersona)
            if(persona){
                return {
                    currentUsername: persona.name,
                    userIconPortrait: persona.largePortrait,
                    userIcon: persona.icon
                }
            }
        }

        const selectedPersonaIndex = DBState.db.selectedPersona
        return {
            currentUsername: DBState.db.username,
            userIconPortrait: DBState.db.personas[selectedPersonaIndex].largePortrait,
            userIcon: DBState.db.personas[selectedPersonaIndex].icon
        }
    })

    let inputHeight = $state("44px")
    let multiline = $state(false)
    let inputOverflow = $state(false)
    let inputEle:HTMLTextAreaElement = $state()
    let inputTranslateHeight = $state("44px")
    let inputTranslateEle:HTMLTextAreaElement = $state()

    // Standard theme: composer width follows the configured chat width (matches message cards).
    // Other themes: no width limit (original full-width behavior).
    let isStandardTheme = $derived(DBState.db.theme === '')
    let composerWidthClass = $derived(
        !isStandardTheme ? '' :
        DBState.db.nodeOnlyStandardChatWidth === 'full' ? 'max-w-full' :
        DBState.db.nodeOnlyStandardChatWidth === 'wide' ? 'max-w-6xl' :
        'max-w-3xl'
    )
    // Effective persona name for the input placeholder (chat-bound persona overrides the selected one).
    let activePersonaName = $derived.by(() => {
        const chat = view.chat
        const bound = boundPersona(DBState.db, chat?.bindedPersona)
        return (bound ?? DBState.db.personas[DBState.db.selectedPersona])?.name || 'User'
    })

    function updateInputSizeAll() {
        updateInputSize()
        updateInputTranslateSize()
    }

    // A BTW side answer (e.g. a suggested line) goes into the message box;
    // the user still edits and sends it.
    async function insertIntoComposer(text: string) {
        messageInput = messageInput.trim() ? `${messageInput}\n${text}` : text
        await tick()
        updateInputSizeAll()
    }

    function updateInputTranslateSize() {
        if(inputTranslateEle) {
            inputTranslateEle.style.height = "0";
            inputTranslateHeight = (inputTranslateEle.scrollHeight) + "px";
            inputTranslateEle.style.height = inputTranslateHeight
        }
    }
    // Measure the textarea's content height at a given css width (empty = the
    // textarea's current width). The measurement uses a hidden, absolutely
    // positioned copy: collapsing the real textarea to height 0 to read its
    // scrollHeight forced the whole chat column (every rendered message) to
    // relayout on each keystroke, twice per keystroke in a split view.
    let inputMirror: HTMLTextAreaElement | null = null
    function measureHeightAt(cssWidth:string):number {
        const host = inputEle.parentElement
        if(!host){
            return inputEle.scrollHeight
        }
        if(!inputMirror || inputMirror.parentElement !== host){
            inputMirror?.remove()
            inputMirror = document.createElement('textarea')
            inputMirror.setAttribute('aria-hidden', 'true')
            inputMirror.tabIndex = -1
            host.appendChild(inputMirror)
        }
        inputMirror.className = inputEle.className
        const mirrorStyle = inputMirror.style
        mirrorStyle.position = 'absolute'
        mirrorStyle.visibility = 'hidden'
        mirrorStyle.pointerEvents = 'none'
        mirrorStyle.left = '0'
        mirrorStyle.top = '0'
        mirrorStyle.height = '0'
        mirrorStyle.minHeight = '0'
        mirrorStyle.overflow = 'hidden'
        mirrorStyle.width = cssWidth && cssWidth !== '100%' ? cssWidth : `${cssWidth === '100%' ? host.clientWidth - horizontalPadding(host) : inputEle.clientWidth}px`
        // The state, not the DOM: a programmatic change (cleared after send)
        // reaches this pre-DOM-update effect before the textarea shows it.
        inputMirror.value = messageInput ?? ''
        return inputMirror.scrollHeight
    }

    function horizontalPadding(el: HTMLElement): number {
        const cs = getComputedStyle(el)
        return (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
    }

    // Width the textarea would have on a single inline row (pill content minus the
    // icon buttons and gaps). Computed from layout-independent sizes — the pill is
    // always full width and the icons are fixed-size — so it does NOT depend on the
    // current `multiline` state. That's what stops the 1↔2 line flip-flop.
    function inlineColWidth():number {
        const pill = inputEle.parentElement
        if(!pill) return 0
        const cs = getComputedStyle(pill)
        const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
        const gap = parseFloat(cs.columnGap || cs.gap || '0') || 0
        let used = 0, others = 0
        for(const c of Array.from(pill.children) as HTMLElement[]){
            if(c === inputEle || c === inputMirror) continue
            used += c.offsetWidth
            others++
        }
        return pill.clientWidth - padX - used - gap * others
    }

    function updateInputSize() {
        if(inputEle){
            const col = inlineColWidth()
            const ref = col > 0 ? col + "px" : ""
            // Gemini-style hysteresis: once the text grows past one line it stays
            // multiline until the input is fully cleared. Reflow is therefore a
            // one-way latch (cleared only on empty), so the layout toggle can never
            // feed back into the width measurement and flip-flop 1↔2 lines.
            // Locals instead of re-reading the state just written: a state the
            // effect read and then changed makes it run (and measure) again.
            let isMultiline = multiline
            let inlineHeight: number | undefined
            if(messageInput === ''){
                isMultiline = false
            } else if(!isMultiline){
                inlineHeight = measureHeightAt(ref)
                if(inlineHeight > 50) isMultiline = true
            }
            multiline = isMultiline
            // Height for the width that will actually be shown; a composer that
            // stays inline already measured it above.
            const sh = isMultiline ? measureHeightAt("100%") : (inlineHeight ?? measureHeightAt(ref))
            // Cap the composer at ~60% of the viewport; beyond that it scrolls.
            const maxH = Math.round(window.innerHeight * 0.6)
            const nextHeight = Math.min(sh, maxH) + "px"
            inputHeight = nextHeight
            // Touch the real textarea only when its height changes.
            if(inputEle.style.height !== nextHeight) inputEle.style.height = nextHeight
            inputOverflow = sh > maxH
        }
    }

    // Typing reaches the composer through bind:value, so this effect is the
    // one place a keystroke measures it (an extra call in oninput measured the
    // same text twice, translate box included). It runs after the DOM update:
    // text set from code (a translation, an inserted sticker or file) is only
    // in the textarea by then, and a pre-effect measured the old text.
    $effect(() => {
        updateInputSize()
    });
    // The translate box is measured after its DOM value updates, which covers
    // both typing in it and a translation written into it.
    $effect(() => {
        messageInputTranslate
        if(inputTranslateEle) untrack(() => updateInputTranslateSize())
    });

    async function updateInputTransateMessage(reverse: boolean) {
        // The menu toggle is hidden while Translator Language is Disabled (''),
        // so a stale useAutoTranslateInput must not keep translating.
        if(!DBState.db.useAutoTranslateInput || DBState.db.translator === ''){
            return
        }
        if(isExpTranslator()){
            if(!reverse){
                messageInputTranslate = ''
                return
            }
            if(messageInputTranslate === '') {
                messageInput = ''
                return
            }
            const lastMessageInputTranslate = messageInputTranslate
            await sleep(1500)
            if(lastMessageInputTranslate === messageInputTranslate){
                translate(reverse ? messageInputTranslate : messageInput, reverse).then((translatedMessage) => {
                    if(translatedMessage){
                        if(reverse)
                            messageInput = translatedMessage
                        else
                            messageInputTranslate = translatedMessage
                    }
                })
            }
            return

        }
        if(reverse && messageInputTranslate === '') {
            messageInput = ''
            return
        }
        if(!reverse && messageInput === '') {
            messageInputTranslate = ''
            return
        }
        translate(reverse ? messageInputTranslate : messageInput, reverse).then((translatedMessage) => {
            if(translatedMessage){
                if(reverse)
                    messageInput = translatedMessage
                else
                    messageInputTranslate = translatedMessage
            }
        })
    }

    async function screenShot(){
        try {
            loadPages = Infinity
            const html2canvas = await import('html-to-image');
            // Top to bottom as shown. The DOM order is not the reading order: the
            // first message precedes Chats' newest-first list (its own
            // col-reverse box), so the order is read from the layout.
            const chats = Array.from(screenRoot?.querySelectorAll('.risu-chat') ?? [])
                .map((el) => ({ el, top: el.getBoundingClientRect().top }))
                .sort((a, b) => a.top - b.top)
                .map(({ el }) => el)
            alertWait("Taking screenShot...")
            let canvases:HTMLCanvasElement[] = []

            for(const chat of chats){
                const cnv = await html2canvas.toCanvas(chat as HTMLElement, { filter: drawableNode, onImageErrorHandler: ignoreUndrawableImage })
                alertWait("Taking screenShot... "+canvases.length+"/"+chats.length)
                canvases.push(cnv)
            }

            alertWait("Merging images...")

            let mergedCanvas = document.createElement('canvas');
            mergedCanvas.width = 0;
            mergedCanvas.height = 0;
            let mergedCtx = mergedCanvas.getContext('2d');

            let totalHeight = 0;
            let maxWidth = 0;
            for(let i = 0; i < canvases.length; i++) {
                let canvas = canvases[i];
                totalHeight += canvas.height;
                maxWidth = Math.max(maxWidth, canvas.width);

                mergedCanvas.width = maxWidth;
                mergedCanvas.height = totalHeight;
            }

            mergedCtx.fillStyle = 'var(--risu-theme-bgcolor)'
            mergedCtx.fillRect(0, 0, maxWidth, totalHeight);
            let indh = 0
            for(let i = 0; i < canvases.length; i++) {
                let canvas = canvases[i];
                indh += canvas.height
                mergedCtx.drawImage(canvas, 0, indh - canvas.height);
                canvases[i].remove();
            }

            if(mergedCanvas){
                await downloadFile(`chat-${v4()}.png`, Buffer.from(mergedCanvas.toDataURL('png').split(',').at(-1), 'base64'))
                mergedCanvas.remove();
            }
            notifySuccess(language.screenshotSaved)
            loadPages = getInitialChatLoadPages(DBState.db)
        } catch (error) {
            console.error(error)
            notifyError("Error while taking screenshot")
        }
    }

    
</script>



<div class="w-full h-full relative" style={customStyle}>
    {#if view.active && $chatHydrationOverlayStore.active}
        <!-- 2026-11-20 request: loading runs behind usable chat controls. -->
        <div class="pointer-events-none absolute inset-x-0 top-3 z-[55] flex justify-center px-3" aria-live="polite">
            <div class="pointer-events-auto flex max-w-full items-center gap-2.5 rounded-full border border-darkborderc bg-bgcolor/95 px-4 py-2.5 text-textcolor shadow-lg">
                <svg class="h-5 w-5 animate-spin text-primary" style="will-change: transform;" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                </svg>
                <span class="min-w-0 truncate text-sm">{$chatHydrationOverlayStore.text || language.chatLoading}</span>
                {#if showHydrationCancel && $chatHydrationOverlayStore.onCancel}
                    <button
                        class="ml-1 rounded-full border border-darkborderc px-2.5 py-1 text-xs text-textcolor2 transition-colors hover:bg-selected hover:text-textcolor"
                        onclick={() => $chatHydrationOverlayStore.onCancel?.()}
                    >{language.cancel}</button>
                {/if}
            </div>
        </div>
    {/if}
    
    {#if DBState.db.nodeOnlyScrollButtonType !== 'off' && currentChat.length > 0}
        <!-- Where the scroll buttons sit: right edge centred (default), right
             edge at the bottom (the old place), or bottom centre as a row. -->
        {@const navPosition = DBState.db.nodeOnlyScrollButtonPosition ?? 'right-center'}
        {@const navSeparator = navPosition === 'bottom-center' ? 'border-l border-darkborderc border-opacity-30' : 'border-t border-darkborderc border-opacity-30'}
        <div
            class={"absolute z-40 flex rounded-lg bg-bgcolor/70 backdrop-blur-sm border border-darkborderc border-opacity-30 shadow-lg overflow-hidden transition-opacity duration-300 "
                + (navPosition === 'bottom-center' ? 'bottom-16 left-1/2 -translate-x-1/2 flex-row'
                : navPosition === 'right-bottom' ? 'right-3 bottom-16 flex-col'
                : 'right-3 top-1/2 -translate-y-1/2 flex-col')}
            class:opacity-0={!showScrollNav}
            class:pointer-events-none={!showScrollNav}
        >
            {#each NAV_DIRECTIONS as direction, i (direction)}
                {#if i > 0}<div class={navSeparator}></div>{/if}
                <!-- touch-none and the contextmenu guard keep a long press on a
                     phone from scrolling the page or opening the browser menu. -->
                <button
                    class="w-9 h-9 text-textcolor2 hover:text-textcolor hover:bg-darkbg/50 flex items-center justify-center transition-colors select-none touch-none [-webkit-touch-callout:none]"
                    title={direction === 'prev' ? language.scrollNavPrev : language.scrollNavNext}
                    aria-label={direction === 'prev' ? language.scrollNavPrev : language.scrollNavNext}
                    onpointerdown={() => navPress(direction)}
                    onpointerup={navRelease}
                    onpointerleave={navCancel}
                    onpointercancel={navCancel}
                    oncontextmenu={(e) => e.preventDefault()}
                    onclick={() => navClick(direction)}
                >
                    {#if direction === 'prev'}
                        <ChevronUpIcon size={18} />
                    {:else}
                        <ChevronDownIcon size={18} />
                    {/if}
                </button>
            {/each}
        </div>
    {/if}

    {#if floatingSwipeShown && newestReplyControls}
        {@const controls = newestReplyControls}
        {@const floatingButton = 'w-9 h-9 text-textcolor2 hover:text-textcolor hover:bg-darkbg/50 flex items-center justify-center transition-colors select-none'}
        {@const pillVisible = floatingSwipeVisible(floatingSwipeShown, showScrollNav, floatingSwipeHovered, floatingSwipePressed)}
        <!-- The newest reply's ‹ page › ↻ while its own row is scrolled away (floatingSwipe.ts). -->
        <div
            class="absolute z-40 right-3 flex flex-row rounded-lg bg-bgcolor/70 backdrop-blur-sm border border-darkborderc border-opacity-30 shadow-lg overflow-hidden transition-opacity duration-300"
            class:opacity-0={!pillVisible}
            class:pointer-events-none={!pillVisible}
            style:bottom={`${floatingSwipeBottom(DBState.db.nodeOnlyScrollButtonType, DBState.db.nodeOnlyScrollButtonPosition, floatingSwipeCover)}px`}
            data-floating-swipe
            role="group"
            onpointerenter={() => { floatingSwipeHovered = true }}
            onpointerleave={() => { floatingSwipeHovered = false; bumpScrollNav() }}
            onpointerdown={startFloatingSwipePress}
        >
            <button class={floatingButton} class:opacity-40={controls.currentPage <= 1}
                title={language.floatingSwipePrev} aria-label={language.floatingSwipePrev}
                onclick={() => floatingSwipe('prev')}>
                <ArrowLeft size={18} />
            </button>
            {#if !DBState.db.hideMessagePageCount}
                <div class="border-l border-darkborderc border-opacity-30"></div>
                <span class="flex items-center px-1.5 text-xs text-textcolor2 select-none">{controls.currentPage}/{controls.totalPages}</span>
            {/if}
            <div class="border-l border-darkborderc border-opacity-30"></div>
            <button class={floatingButton} class:opacity-40={controls.currentPage >= controls.totalPages}
                title={language.floatingSwipeNext} aria-label={language.floatingSwipeNext}
                onclick={() => floatingSwipe('next')}>
                <ArrowRight size={18} />
            </button>
            {#if controls.reroll}
                <div class="border-l border-darkborderc border-opacity-30"></div>
                <button class={currentChatGenerating || currentChatPreparing ? floatingButton.replace('hover:text-textcolor hover:bg-darkbg/50', 'opacity-50') : floatingButton} title={language.reroll} aria-label={language.reroll} onclick={floatingReroll}>
                    <RefreshCcwIcon size={17} />
                </button>
            {/if}
        </div>
    {/if}

    {#if showNewMessageButton}
        {#if (DBState.db.newMessageButtonStyle === 'bottom-center' || !DBState.db.newMessageButtonStyle)}
            <button class="absolute bottom-16 left-1/2 -translate-x-1/2 bg-primary text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-primary/90 transition-colors" onclick={scrollToBottom}>
                <ArrowDown size={16} />
                <span>{language.newMessage}</span>
            </button>
        {/if}

        {#if DBState.db.newMessageButtonStyle === 'bottom-right'}
            <button class="absolute bottom-20 right-4 bg-primary text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-primary/90 transition-colors" onclick={scrollToBottom}>
                <ArrowDown size={16} />
                <span>{language.newMessage}</span>
            </button>
        {/if}

        {#if DBState.db.newMessageButtonStyle === 'bottom-left'}
            <button class="absolute bottom-20 left-4 bg-primary text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-primary/90 transition-colors" onclick={scrollToBottom}>
                <ArrowDown size={16} />
                <span>{language.newMessage}</span>
            </button>
        {/if}

        {#if DBState.db.newMessageButtonStyle === 'floating-circle'}
            <button class="absolute bottom-36 right-4 bg-primary text-white w-12 h-12 rounded-full shadow-lg z-50 flex items-center justify-center hover:bg-primary/90 transition-colors" onclick={scrollToBottom} title="4. 원형 (우하단)">
                <ArrowDown size={20} />
            </button>
        {/if}

        {#if DBState.db.newMessageButtonStyle === 'right-center'}
            <button class="absolute top-1/2 right-2 -translate-y-1/2 bg-primary text-white px-2 py-3 rounded-l-lg shadow-lg z-50 flex flex-col items-center gap-1 hover:bg-primary/90 transition-colors" onclick={scrollToBottom}>
                <ArrowDown size={14} />
                <span class="text-xs writing-mode-vertical">{language.newMessage}</span>
            </button>
        {/if}

        {#if DBState.db.newMessageButtonStyle === 'top-bar'}
            <button class="absolute top-2 left-1/2 -translate-x-1/2 bg-primary text-white px-6 py-1.5 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-primary/90 transition-colors text-sm" onclick={scrollToBottom}>
                <ArrowDown size={14} />
                <span>{language.newMessage}</span>
            </button>
        {/if}
    {/if}
    {#if isScrollingToMessage}
        <div class="absolute inset-0 z-50 flex items-center justify-center bg-black/50 text-white text-xl font-bold backdrop-blur-sm">
            Loading...
        </div>
    {/if}
    {#if view.pane === 'side' && !view.chat && !paneState.home.side}
        <div class="h-full w-full flex items-center justify-center p-6 text-center text-textcolor2">
            <span>{language.splitPaneEmpty}</span>
        </div>
    {:else if view.characterIndex < 0}
        {#if $PlaygroundStore === 0}
            <MainMenu />
        {:else}
            {#await loadPlaygroundMenu() then PlaygroundMenu}
                <PlaygroundMenu />
            {/await}
        {/if}
    {:else if view.active && $chatDeselected}
        <div class="h-full w-full flex items-center justify-center text-textcolor2">
            <span>{language.selectChatToView}</span>
        </div>
    {:else}
        {#snippet composerCluster()}
            <div
                    data-chat-composer
                    class="{DBState.db.fixedChatTextarea ? 'sticky pt-2 pb-2 right-0 bottom-0 bg-bgcolor' : 'mt-2 mb-2'} w-full"
                    style="{DBState.db.fixedChatTextarea ? 'z-index:29;' : ''}"
            >
              <div class="mx-auto w-full {composerWidthClass} px-2">
                <!-- "plugin-compat-items-stretch" is a compat hook (not a Tailwind class):
                     plugins that locate the composer via div[class*="items-stretch"] (e.g. gemini-cache-keeper)
                     relied on the pre-redesign container class. Keep it so they can still find/anchor their UI,
                     and it scopes the timer re-flow rules in <style> below. -->
                <div class="flex flex-wrap items-center gap-1 rounded-3xl border border-darkborderc bg-bgcolor px-2 py-1.5 transition-colors focus-within:border-textcolor plugin-compat-items-stretch">
                {#if DBState.db.characters[view.characterIndex]?.chaId !== '§playground'}
                    <ShDropdownMenu bind:open={openMenu}>
                        <ShDropdownMenuTrigger>
                            {#snippet child({ props })}
                                <button {...props}
                                        aria-label="menu"
                                        class="shrink-0 flex justify-center items-center w-9 h-9 rounded-full text-textcolor hover:bg-primary/20 transition-colors">
                                    <MenuIcon size={20} />
                                </button>
                            {/snippet}
                        </ShDropdownMenuTrigger>
                        <ShDropdownMenuContent side="top" align="start" class="min-w-48 max-h-[70vh] overflow-y-auto">
                            {#if lastDeletion}
                                <ShDropdownMenuItem disabled={!currentChatReady} onSelect={() => { if (currentChatReady && lastDeletion) undoMessageDeletion(lastDeletion.id) }} data-message-undo>
                                    <Undo2Icon /><span>{language.messageUndoMenu.replace('{}', String(lastDeletion.messages.length))}</span>
                                </ShDropdownMenuItem>
                            {/if}
                            {#if DBState.db.characters[view.characterIndex].ttsMode === 'webspeech' || DBState.db.characters[view.characterIndex].ttsMode === 'elevenlab'}
                                <ShDropdownMenuItem onSelect={() => stopTTS()}>
                                    <MicOffIcon /><span>{language.ttsStop}</span>
                                </ShDropdownMenuItem>
                            {/if}
                            <ShDropdownMenuItem
                                disabled={(DBState.db.characters[view.characterIndex].chats[view.chatIndex].message.length < 2) || (DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[DBState.db.characters[view.characterIndex].chats[view.chatIndex].message.length - 1].role !== 'char')}
                                onSelect={() => sendContinue()}>
                                <StepForwardIcon /><span>{language.continueResponse}</span>
                            </ShDropdownMenuItem>
                            <ShDropdownMenuItem onSelect={() => openBtwPanel()}>
                                <MessageCircleQuestionMarkIcon /><span>{language.btwSideChat.menu}</span>
                            </ShDropdownMenuItem>
                            {#if DBState.db.showMenuChatList}
                                <ShDropdownMenuItem onSelect={() => { openChatList = true }}>
                                    <DatabaseIcon /><span>{language.chatList}</span>
                                </ShDropdownMenuItem>
                            {/if}
                            <ShDropdownMenuItem disabled={!currentChatReady} onSelect={() => {
                                if (currentChatReady && currentCharacter && currentChatSlot?.id) {
                                    singleChatSearch = { chara: currentCharacter, chatId: currentChatSlot.id }
                                }
                            }}>
                                <SearchIcon /><span>{language.chatSearchThisChat}</span>
                            </ShDropdownMenuItem>
                            <ShDropdownMenuItem onSelect={() => { alertStore.set({ type: 'branches', msg: '' }) }}>
                                <GitBranch /><span>{language.branchGraphTitle}</span>
                            </ShDropdownMenuItem>
                            {#each additionalChatMenu as menu}
                                <ShDropdownMenuItem disabled={!currentChatReady} onSelect={() => { if (currentChatReady) menu.callback() }}>
                                    <PluginDefinedIcon ico={menu} /><span>{menu.name}</span>
                                </ShDropdownMenuItem>
                            {/each}
                            {#if DBState.db.showMenuHypaMemoryModal && getActiveHypaV3Preset(DBState.db, DBState.db.characters[view.characterIndex], view.chat)}
                                <ShDropdownMenuItem onSelect={() => { $hypaV3ModalOpen = true }}>
                                    <BrainIcon /><span>{language.hypaMemoryV3Modal}</span>
                                </ShDropdownMenuItem>
                            {/if}
                            <ShDropdownMenuItem onSelect={() => { void runCompact() }}>
                                <BrainIcon /><span>{language.chatCompactMenu}</span>
                            </ShDropdownMenuItem>
                            {#if DBState.db.translator !== ''}
                                <ShDropdownMenuItem class={DBState.db.useAutoTranslateInput ? 'text-green-500' : ''} onSelect={() => { DBState.db.useAutoTranslateInput = !DBState.db.useAutoTranslateInput }}>
                                    <GlobeIcon /><span>{language.autoTranslateInput}</span>
                                </ShDropdownMenuItem>
                                <!-- The 文A button on each message (the user's request, 2026-10-30), green while shown;
                                     hidden, it moves into each message's ☰ menu (Chat.svelte). -->
                                <ShDropdownMenuItem class={DBState.db.nodeOnlyHideMessageTranslateButton ? '' : 'text-green-500'} onSelect={() => { DBState.db.nodeOnlyHideMessageTranslateButton = !DBState.db.nodeOnlyHideMessageTranslateButton }}>
                                    <LanguagesIcon /><span>{language.messageTranslateButton}</span>
                                </ShDropdownMenuItem>
                            {/if}
                            {#if DBState.db.characters[view.characterIndex]?.ttsMode && DBState.db.characters[view.characterIndex].ttsMode !== 'none'}
                                <!-- The 🔊 button on each message (the user's request, 2026-11-05), green while shown;
                                     hidden, it moves into each message's ☰ menu (Chat.svelte). -->
                                <ShDropdownMenuItem class={DBState.db.nodeOnlyHideMessageTtsButton ? '' : 'text-green-500'} onSelect={() => { DBState.db.nodeOnlyHideMessageTtsButton = !DBState.db.nodeOnlyHideMessageTtsButton }}>
                                    <Volume2Icon /><span>{language.messageTtsButton}</span>
                                </ShDropdownMenuItem>
                            {/if}
                            {#if currentChatReady && chatSendsToNativeGemini(currentChatSlot)}
                                <!-- The Gemini PDF input switch (Chat bot > Model), green while on. -->
                                <ShDropdownMenuItem class={DBState.db.nodeOnlyGeminiPdfInput ? 'text-green-500' : ''} onSelect={() => { DBState.db.nodeOnlyGeminiPdfInput = !DBState.db.nodeOnlyGeminiPdfInput }}>
                                    <FileTextIcon /><span>{language.geminiPdfInputMenu}</span>
                                </ShDropdownMenuItem>
                            {/if}
                            <ShDropdownMenuItem onSelect={() => { screenShot() }}>
                                <CameraIcon /><span>{language.screenshot}</span>
                            </ShDropdownMenuItem>
                            <ShDropdownMenuItem onSelect={async () => {
                                const results = await postChatFile(messageInput)
                                if(!results) return
                                for(const res of results){
                                    if(res?.type === 'asset'){
                                        fileInput.push(res.data)
                                    }
                                    if(res?.type === 'text'){
                                        messageInput += `{{file::${res.name}::${res.data}}}`
                                    }
                                }
                                updateInputSizeAll()
                            }}>
                                <ImagePlusIcon /><span>{language.postFile}</span>
                            </ShDropdownMenuItem>
                            <ShDropdownMenuItem class={DBState.db.useAutoSuggestions ? 'text-green-500' : ''} onSelect={() => { DBState.db.useAutoSuggestions = !DBState.db.useAutoSuggestions }}>
                                <ReplyIcon /><span>{language.autoSuggest}</span>
                            </ShDropdownMenuItem>
                            <ShDropdownMenuItem onSelect={() => {
                                if (!currentChatReady) return
                                DBState.db.characters[view.characterIndex].chats[view.chatIndex].modules ??= []
                                openModuleList = true
                            }}>
                                <PackageIcon /><span>{language.modules}</span>
                            </ShDropdownMenuItem>
                            {#if DBState.db.sideMenuRerollButton}
                                <ShDropdownMenuItem onSelect={() => { reroll() }}>
                                    <RefreshCcwIcon /><span>{language.reroll}</span>
                                </ShDropdownMenuItem>
                            {/if}
                            <ShDropdownMenuItem disabled={!currentChatReady} onSelect={() => { if (currentChatReady) quickMenu() }}>
                                <ZapIcon /><span>{language.hotkeyDesc.quickMenu}</span>
                            </ShDropdownMenuItem>
                        </ShDropdownMenuContent>
                    </ShDropdownMenu>
                {:else}
                    <button type="button" aria-label="Add empty assistant message" onclick={(e) => {
                        if (!currentChatReady) return
                        DBState.db.characters[view.characterIndex].chats[view.chatIndex].message.push({
                            role: 'char',
                            data: ''
                        })
                        DBState.db.characters[view.characterIndex].chats[view.chatIndex] = DBState.db.characters[view.characterIndex].chats[view.chatIndex]
                    }}
                         class="shrink-0 flex justify-center items-center w-9 h-9 rounded-full text-textcolor hover:bg-primary/20 transition-colors cursor-pointer"
                    >
                        <Plus size={20} />
                    </button>
                {/if}

                {#if DBState.db.useChatSticker}
                    <button type="button" aria-label="Toggle stickers" onclick={()=>{toggleStickers = !toggleStickers}}
                         class={"shrink-0 flex justify-center items-center w-9 h-9 rounded-full hover:bg-primary/20 transition-colors cursor-pointer "+(toggleStickers ? 'text-green-500':'text-textcolor')}>
                        <Laugh size={20}/>
                    </button>
                {/if}

                <textarea class="text-input-area outline-hidden text-textcolor px-2 py-1.5 min-w-0 bg-transparent input-text text-base resize-none overflow-x-hidden max-w-full"
                          class:flex-1={!multiline}
                          class:basis-full={multiline}
                          class:order-first={multiline}
                          class:overflow-y-auto={inputOverflow}
                          class:overflow-y-hidden={!inputOverflow}
                          placeholder={willResend ? language.resendLastMessage : language.enterMessageToPersona(activePersonaName)}
                          bind:value={messageInput}
                          bind:this={inputEle}
                          onkeydown={(e) => {
                        if(e.key.toLocaleLowerCase() === "enter" && !e.isComposing){
                            if(shouldSendOnEnter(e)){
                                send()
                                e.preventDefault()
                            }
                        }
                        if(e.key.toLocaleLowerCase() === "m" && (e.ctrlKey)){
                            reroll()
                            e.preventDefault()
                        }
                    }}
                          onpaste={(e) => {
                        const items = e.clipboardData?.items
                        if(!items){
                            return
                        }
                        let canceled = false

                        for(const item of items){
                            if(item.kind === 'file' && item.type.startsWith('image')){
                                if(!canceled){
                                    e.preventDefault()
                                    canceled = true
                                }
                                const file = item.getAsFile()
                                if(file){
                                    const reader = new FileReader()
                                    reader.onload = async (e) => {
                                        const buf = e.target?.result as ArrayBuffer
                                        const uint8 = new Uint8Array(buf)
                                        const results = await postChatFile({
                                            name: file.name,
                                            data: uint8
                                        })
                                        if(!results) return
                                        for(const res of results){
                                            if(res?.type === 'asset'){
                                                fileInput.push(res.data)
                                            }
                                            if(res?.type === 'text'){
                                                messageInput += `{{file::${res.name}::${res.data}}}`
                                            }
                                        }
                                        updateInputSizeAll()
                                    }
                                    reader.readAsArrayBuffer(file)
                                }
                            }
                        }
                    }}
                          oninput={()=>{lastTypedAt = Date.now(); updateInputTransateMessage(false)}}
                          onblur={persistDraftNow}
                          style:height={inputHeight}
                ></textarea>

                <button
                        onclick={() => composerFullscreen = true}
                        aria-label={language.chatInputExpandTitle}
                        class="composer-expand-btn order-1 shrink-0 flex justify-center items-center w-9 h-9 rounded-full text-textcolor hover:bg-primary/20 transition-colors"
                        class:ml-auto={multiline}
                >
                    <Maximize2 size={18} />
                </button>

                {#if currentChatPreparing || currentChatGenerating || currentChatAuxGenerating || doingChatInputTranslate}
                    <button
                            aria-labelledby="cancel"
                            class="order-2 shrink-0 flex justify-center items-center w-9 h-9 rounded-full text-textcolor hover:bg-primary/20 transition-colors" onclick={abortChat}
                    >
                        <div class="loadmove {composerSpinnerClass(currentChatPreparing, composerReply.indicator, currentChatProcessStage)}"></div>
                    </button>
                {:else if remoteBusy}
                    <button
                            aria-label={language.remoteReplyRunning}
                            title={language.remoteReplyRunning}
                            class="order-2 shrink-0 flex justify-center items-center w-9 h-9 rounded-full text-textcolor hover:bg-primary/20 transition-colors button-remote-busy"
                            onclick={() => notifyInfo(language.remoteReplyRunning)}
                    >
                        <div class="loadmove {composerSpinnerClass(false, replyIndicator(undefined, undefined, $remoteGenerations.get(draftChatId)?.phase) ?? 'waiting', 1)}"></div>
                    </button>
                {:else}
                    <button
                            onclick={send}
                            aria-label={willResend ? language.reroll : language.send}
                            class="order-2 shrink-0 flex justify-center items-center w-9 h-9 rounded-full bg-primary text-white hover:bg-primary/80 transition-colors button-icon-send"
                    >
                        {#if willResend}
                            <RefreshCcwIcon size={18} />
                        {:else}
                            <Send size={18} />
                        {/if}
                    </button>
                {/if}
                </div>
              </div>
            </div>
            {#if DBState.db.useAutoTranslateInput && DBState.db.translator !== '' && DBState.db.characters[view.characterIndex]?.chaId !== '§playground'}
                <div class="flex items-center mt-2 mb-2">
                    <label for={`messageInputTranslate-${view.pane}`} class="text-textcolor ml-4">
                        <LanguagesIcon />
                    </label>
                    <textarea id={`messageInputTranslate-${view.pane}`} class="text-textcolor rounded-md p-2 min-w-0 bg-transparent input-text text-xl grow ml-4 mr-2 border-darkbutton resize-none focus:bg-selected overflow-y-hidden overflow-x-hidden max-w-full"
                              bind:value={messageInputTranslate}
                              bind:this={inputTranslateEle}
                              onkeydown={(e) => {
                            if(e.key.toLocaleLowerCase() === "enter" && !e.isComposing){
                                if(shouldSendOnEnter(e)){
                                    send()
                                    e.preventDefault()
                                }
                            }
                            if(e.key.toLocaleLowerCase() === "m" && (e.ctrlKey)){
                                reroll()
                                e.preventDefault()
                            }
                        }}
                              oninput={()=>{updateInputTransateMessage(true)}}
                              placeholder={language.enterMessageForTranslateToEnglish}
                              style:height={inputTranslateHeight}
                    ></textarea>
                </div>
            {/if}

            {#if fileInput.length > 0}
                <div class="flex items-center ml-4 flex-wrap p-2 m-2 border-darkborderc border rounded-md">
                    {#each fileInput as file, i}
                        {#await getInlayAsset(file) then inlayAsset}
                            <div class="relative">
                                {#if inlayAsset.type === 'image'}
                                    <img src={inlayAsset.data} alt="Inlay" class="max-w-48 max-h-48 border border-darkborderc">
                                {:else if inlayAsset.type === 'video'}
                                    <video controls class="max-w-48 max-h-48 border border-darkborderc">
                                        <source src={inlayAsset.data} type="video/mp4" />
                                        <track kind="captions" />
                                        Your browser does not support the video tag.
                                    </video>
                                {:else if inlayAsset.type === 'audio'}
                                    <audio controls class="max-w-48 max-h-24 border border-darkborderc">
                                        <source src={inlayAsset.data} type="audio/mpeg" />
                                        Your browser does not support the audio tag.
                                    </audio>
                                {:else}
                                    <div class="max-w-24 max-h-24">{file}</div>
                                {/if}
                                <button class="absolute -right-1 -top-1 p-1 bg-darkbg text-textcolor rounded-md transition-colors hover:text-draculared focus:text-draculared" onclick={() => {
                                    fileInput.splice(i, 1)
                                    updateInputSizeAll()
                                }}>
                                    <XIcon size={18} />
                                </button>
                            </div>
                        {/await}
                    {/each}
                </div>

            {/if}

            {#if toggleStickers}
                <div class="ml-4 flex flex-wrap">
                    <AssetInput currentCharacter={currentCharacter} onSelect={(additionalAsset)=>{
                        let fileType = 'img'
                        if(additionalAsset.length > 2 && additionalAsset[2]) {
                            const fileExtension = additionalAsset[2]
                            if(fileExtension === 'mp4' || fileExtension === 'webm')
                                fileType = 'video'
                            else if(fileExtension === 'mp3' || fileExtension === 'wav')
                                fileType = 'audio'
                        }
                        messageInput += `<span class='notranslate' translate='no'>{{${fileType}::${additionalAsset[0]}}}</span> *${additionalAsset[0]} added*`
                        updateInputSizeAll()
                    }}/>
                </div>
            {/if}

            {#if DBState.db.useAutoSuggestions && view.active}
                <Suggestion messageInput={(msg)=>messageInput=(
                    (DBState.db.subModel === "textgen_webui" || DBState.db.subModel === "mancer" || DBState.db.subModel.startsWith('local_')) && DBState.db.autoSuggestClean
                    ? msg.replace(/ +\(.+?\) *$| - [^"'*]*?$/, '')
                    : msg
                )} {send}/>
            {/if}
        {/snippet}

        <!-- Top-origin scroller: scrollTop 0 is the oldest loaded message and the live tail
             (newest message, then the composer) is at the far end, so a reply streaming in
             grows below what the reader is looking at and never moves it (see "Viewport" in
             Chats.svelte). Children are in reading order; the first one's margin-top:auto keeps
             a short chat at the bottom, next to the composer.
             overscroll-y-contain: without it, repeated overscroll at the chat's end chains the
             gesture to the viewport; mobile Chrome then collapses its URL bar, the visual viewport
             resizes, and the sticky composer gets misanchored (bar floats up with a gap below).
             PWA/standalone has no URL bar, hence unaffected. -->
        <!-- This pane's message radios are one group among themselves only (paneFormScope.ts). -->
        <form id={paneFormId} hidden onsubmit={(e) => e.preventDefault()}></form>
        <div bind:this={screenRoot} class="h-full w-full flex flex-col overflow-y-auto overscroll-y-contain relative default-chat-screen"
            data-pane-form={paneFormId}
            class:nodeonly-standard={DBState.db.theme === ''}
            class:no-chat-width-wide={DBState.db.theme === '' && DBState.db.nodeOnlyStandardChatWidth === 'wide'}
            class:no-chat-width-full={DBState.db.theme === '' && DBState.db.nodeOnlyStandardChatWidth === 'full'}
            onscroll={(e) => {
            bumpScrollNav()
            scheduleFloatingSwipe()
            const chatTarget = e.currentTarget
            if(shouldLoadOlderPages(chatTarget, loadPages, currentChat.length)){
                loadPages += getAdditionalChatLoadPages(DBState.db)
            }
            if(isAtTail(chatTarget)){
                showNewMessageButton = false;
            }
        }}>
            <div class="mt-auto" aria-hidden="true"></div>

            {#if !currentChatReady}
                {@const loadFailure = $chatLoadFailures.get(`${currentCharacter?.chaId}/${currentChatSlot?.id}`)}
                {#if loadFailure}
                    <div role="alert" class="w-full flex flex-col items-center gap-2 text-textcolor2 mb-12 px-4 text-center">
                        <span>{loadFailure === 'missing' ? language.errors.chatBodyMissing : language.errors.chatLoadFailed}</span>
                        <Button size="sm" onclick={() => { void retryChatLoad() }}>
                            {language.errors.chatLoadRetry}
                        </Button>
                    </div>
                {:else}
                    <div class="w-full flex justify-center text-textcolor2 italic mb-12">
                        {language.loadingChatData}
                    </div>
                {/if}
            {:else}

            {#if currentChat.length <= loadPages}
                {#if !DBState.db.characters[view.characterIndex].removedQuotes && DBState.db.characters[view.characterIndex].creatorNotes.length >= 2}
                    <CreatorQuote quote={DBState.db.characters[view.characterIndex].creatorNotes} chaId={DBState.db.characters[view.characterIndex].chaId} onRemove={() => {
                        const cha = DBState.db.characters[view.characterIndex]
                        cha.removedQuotes = true
                        DBState.db.characters[view.characterIndex] = cha
                    }} />
                {/if}
                {#if (aiLawApplies() && DBState.db.characters[view.characterIndex].chats[view.chatIndex].message.length === 0)}
                    <div class="ml-auto mr-auto mt-4 text-textcolor2 italic max-w-2/3 wrap-break-word text-center">
                        {language.aiGenerationWarning}
                    </div>
                {/if}
                <Chat
                    character={createSimpleCharacter(DBState.db.characters[view.characterIndex])}
                    name={DBState.db.characters[view.characterIndex].name}
                    message={getFirstMessageAtIndex(DBState.db.characters[view.characterIndex], currentChatFmIndex)}
                    role='char'
                    img={firstMessageInAssetWindow ? getCharImage(DBState.db.characters[view.characterIndex].image, 'css') : ''}
                    loadSenderImage={() => getCharImage(DBState.db.characters[view.characterIndex].image, 'css')}
                    resolveChatAssets={resolveFirstMessageAssets}
                    resolveSenderIcon={firstMessageInAssetWindow}
                    allowViewportAssetActivation={currentChatSlot?.firstMessageDisabled !== true && currentChatFmIndex !== BLANK_FIRST_MESSAGE_INDEX}
                    idx={-1}
                    totalLength={currentChat.length}
                    altGreeting={true}
                    disabled={DBState.db.characters[view.characterIndex].chats[view.chatIndex].firstMessageDisabled === true}
                    largePortrait={DBState.db.characters[view.characterIndex].largePortrait}
                    firstMessage={true}
                    onReroll={() => {
                        const cha = DBState.db.characters[view.characterIndex]
                        const chat = DBState.db.characters[view.characterIndex].chats[view.chatIndex]
                        if (chat._placeholder) return
                        chat.fmIndex = nextFirstMessageIndex(chat.fmIndex, cha.alternateGreetings.length)
                        DBState.db.characters[view.characterIndex].chats[view.chatIndex] = chat
                    }}
                    unReroll={() => {
                        const cha = DBState.db.characters[view.characterIndex]
                        const chat = DBState.db.characters[view.characterIndex].chats[view.chatIndex]
                        if (chat._placeholder) return
                        chat.fmIndex = previousFirstMessageIndex(chat.fmIndex, cha.alternateGreetings.length)
                        DBState.db.characters[view.characterIndex].chats[view.chatIndex] = chat
                    }}
                    isLastMemory={false}
                    currentPage={firstMessagePageNumber(DBState.db.characters[view.characterIndex].chats[view.chatIndex].fmIndex)}
                    totalPages={lastFirstMessagePageNumber(DBState.db.characters[view.characterIndex].alternateGreetings.length)}

                />
            {/if}

            <Chats
                bind:this={chatsInstance}
                messages={currentChat}
                chatBusy={currentChatGenerating || currentChatPreparing}
                sendEcho={currentSendEcho}
                loadPages={loadPages}
                onReroll={reroll}
                onNextSwipe={nextSwipe}
                onPlaceholderSwipe={switchPlaceholderSwipe}
                onDeleteSwipe={deleteSwipe}
                unReroll={unReroll}
                currentCharacter={currentCharacter}
                currentUsername={currentUsername}
                userIcon={userIcon}
                userIconPortrait={userIconPortrait}
                bind:hasNewUnreadMessage={showNewMessageButton}
                bind:newestReplyControls
            />

            <!-- The fold is the selected chat's: not in the pane beside it. -->
            {#if view.active && chatFoldedStateMessageIndex.index !== -1}
                <button class="w-full flex justify-center max-w-full p-4">
                    <Button className="max-w-xl w-full" onclick={() => {
                        loadPages += chatFoldedStateMessageIndex.index + 1
                        chatFoldedState.data = null
                    }}>
                        {language.loadMore}
                    </Button>
                </button>
            {/if}

            {/if}

            {#if view.pane === 'main' && chatPanelStore.length > 0}
                <div class="mx-4 my-2 flex flex-col gap-2">
                    {#each chatPanelStore as panel (panel.id)}
                        <section class={`rounded-md border border-darkborderc bg-darkbg/80 p-3 text-textcolor ${panel.className ?? ''}`} data-plugin-chat-panel={panel.id}>
                            {@html panel.html}
                        </section>
                    {/each}
                </div>
            {/if}

            {@render composerCluster()}
        </div>

        {#if view.active && btwSideChat.open && currentChatReady && currentCharacter?.chaId !== '§playground'}
            <BtwSidePanel character={currentCharacter} chat={currentChatSlot} onInsert={insertIntoComposer} />
        {/if}
        {#if view.active}<LogCaptureOverlay />{/if}
    {/if}
</div>

{#if singleChatSearch}
    <Portal><ChatSearchPopup chara={singleChatSearch.chara} chatId={singleChatSearch.chatId}
        close={() => { singleChatSearch = null }} open={openSingleChatHit} /></Portal>
{/if}

{#if view.pane === 'main' && additionalFloatingActionButtons.length > 0}
    <div class="fixed top-4 right-4 flex flex-col gap-3 z-50">
        {#each additionalFloatingActionButtons as button}
            <button disabled={!currentChatReady} class="bg-primary text-white px-4 py-2 rounded-full shadow-lg flex items-center gap-2 hover:bg-primary/90 transition-colors disabled:opacity-50" onclick={() => {
                if (currentChatReady) button.callback()
            }}>
                <PluginDefinedIcon ico={button} />
            </button>
        {/each}
    </div>
{/if}

{#if composerFullscreen}
    <div class="fixed inset-0 z-50 bg-bgcolor flex flex-col p-4">
        <div class="mx-auto w-full max-w-3xl flex flex-col flex-1 min-h-0">
            <div class="flex items-center justify-between mb-2">
                <span class="text-textcolor text-sm">{language.chatInputExpandTitle}</span>
                <button onclick={exitFullscreen} aria-label="minimize"
                        class="shrink-0 flex justify-center items-center w-9 h-9 rounded-full text-textcolor hover:bg-primary/20 transition-colors">
                    <Minimize2 size={18} />
                </button>
            </div>
            <textarea
                    bind:value={messageInput}
                    bind:this={fullscreenEle}
                    onblur={persistDraftNow}
                    placeholder={language.enterMessageToPersona(activePersonaName)}
                    class="flex-1 min-h-0 w-full resize-none rounded-md border border-darkborderc bg-transparent p-3 text-textcolor text-base outline-hidden overflow-y-auto focus:border-textcolor transition-colors"
            ></textarea>
            <div class="flex justify-end mt-3">
                <button onclick={sendFullscreen} aria-label="send"
                        class="flex items-center gap-1 px-4 h-10 rounded-full bg-primary text-white hover:bg-primary/80 transition-colors">
                    <Send size={18} />
                    <span>{language.send}</span>
                </button>
            </div>
        </div>
    </div>
{/if}
<style>

    .loadmove:global(.reply-phase-waiting) { border-top: 0.4rem solid #9ca3af; border-left: 0.4rem solid #9ca3af; }
    .loadmove:global(.reply-phase-thinking) { border-top: 0.4rem solid #fb923c; border-left: 0.4rem solid #fb923c; }
    .loadmove:global(.reply-phase-responding) { border-top: 0.4rem solid #34d399; border-left: 0.4rem solid #34d399; }
    .loadmove:global(.reply-phase-memory) { border-top: 0.4rem solid #f87171; border-left: 0.4rem solid #f87171; }

    .loadmove:global(.chat-process-stage-1){
        border-top: 0.4rem solid #60a5fa;
        border-left: 0.4rem solid #60a5fa;
    }

    .loadmove:global(.chat-process-stage-2){
        border-top: 0.4rem solid #db2777;
        border-left: 0.4rem solid #db2777;
    }

    .loadmove:global(.chat-process-stage-3){
        border-top: 0.4rem solid #34d399;
        border-left: 0.4rem solid #34d399;
    }

    .loadmove:global(.chat-process-stage-4){
        border-top: 0.4rem solid #8b5cf6;
        border-left: 0.4rem solid #8b5cf6;
    }


    @keyframes spin {

        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
    }

    /* gemini-cache-keeper compat: the plugin injects #gck-cache-timer into the composer
       (found via the .plugin-compat-items-stretch hook) and absolutely positions it over
       the send button — which now overlaps the expand button and floats at the composer's
       vertical center. Re-flow it as an in-line flex item: order:0 (default, appended last)
       places it just left of the expand button (order-1) and send button (order-2). */
    :global(.plugin-compat-items-stretch #gck-cache-timer) {
        position: relative !important;  /* stay a positioned ancestor so the popup still anchors to it */
        inset: auto !important;         /* clear the plugin's top/right offsets */
        transform: none !important;     /* clear translateY(-50%) */
        margin-left: auto;              /* right-align the trailing cluster when the composer wraps (multiline) */
    }
    /* when the timer is present it owns the auto margin, so drop the expand button's own
       ml-auto to avoid a double gap splitting the timer away from the buttons */
    :global(.plugin-compat-items-stretch:has(#gck-cache-timer) .composer-expand-btn) {
        margin-left: 0;
    }
</style>
