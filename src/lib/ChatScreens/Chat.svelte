<script lang="ts">
    import { reissueMessageIds, retitleChatFromLastInput } from "src/ts/chatClone";
    import { clearReplyInProgress } from "src/ts/chatCopySnapshot";
    import { copyFolderPersonaName, folderForChatCopy } from "src/ts/chatBranchFolder";
    import { chatTitleState } from "src/ts/chatTitleState";
    import { ArrowLeft, ArrowLeftRightIcon, ArrowRight, BookmarkIcon, BotIcon, CopyIcon, PowerOff, GitBranch, HamburgerIcon, LanguagesIcon, MenuIcon, PencilIcon, RefreshCcwIcon, SplitIcon, TrashIcon, UserIcon, Volume2Icon, Scissors, EyeOff, PaletteIcon, MoonIcon } from "@lucide/svelte"
    import { illustrateReply, illustratingReplies, removeIllustrations } from "src/ts/process/illustrationRun"
    import { captureModuleRuntimeContext } from "src/ts/process/modules"
    import { auxAssetSettings } from "src/ts/process/auxLorebook"
    import { auxRetagging, retagReplyByAuxLorebook } from "src/ts/process/auxLorebookRun"
    import { aiLawApplies, changeChatTo, foldChatToMessage, getFileSrc, createChatCopyName, trackChatForSave } from "src/ts/globalApi.svelte"
    import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme"
    import { getModelInfo } from "src/ts/model/modellist"
    import { runLuaInteractionTrigger } from 'src/ts/process/scriptings'
    import { getTriggerOrigin, setTriggerOriginChat } from 'src/ts/process/triggerOrigin'
    import { risuChatParser } from "src/ts/process/scripts"
    import { runTrigger } from 'src/ts/process/triggers'
    import { sayTTS } from "src/ts/process/tts"
    import { DBState, ReloadChatPointer, CurrentTriggerIdStore, popupStore } from 'src/ts/stores.svelte'

    import { capitalize, getUserIcon, getUserName, sleep } from "src/ts/util"
    import { getContext, onDestroy, onMount, tick, untrack } from "svelte"
    import { get, type Unsubscriber } from "svelte/store"
    import { v4 as uuidv4, v4 } from 'uuid'
    import { language } from "../../lang"
    import { alertConfirm, alertConfirmMulti, alertInput, alertRequestData, notifyError, notifyInfo, notifySuccess, notifyWarning, type AlertAction } from "../../ts/alert"
    import { ParseMarkdown, type CbsConditions, type simpleCharacterArgument } from "../../ts/parser/parser.svelte"
    import { getLLMCache, setLLMCache } from "../../ts/translator/translator"
    import { getCurrentCharacter, getCurrentChat, type Message, type MessageGenerationInfo, type StreamingDisplayOptimizationMode } from "../../ts/storage/database.svelte"
    import { messageIndexAfterConfirm, swipeIndexAfterConfirm } from "src/ts/gui/afterConfirm"
    import { recordMessageDeletion } from "src/ts/gui/messageUndo"
    import { undoMessageDeletion } from "src/ts/gui/messageUndoRun"
    import { currentOldReply, deleteRerollPlaceholder, deleteRerollSwipe, editRerollPlaceholder, flushRerollEdit, rerollEditIdentity, rerollPlaceholders, showingOldReply, type RerollPlaceholder } from "src/ts/gui/rerollPlaceholder"
    import { HideIconStore, ReloadGUIPointer } from "../../ts/stores.svelte"
    import { getPaneView, selectedChatIds } from "src/ts/chatPanes.svelte"
    import { paneMayRedraw, PaneRedrawGate } from "src/ts/gui/paneRedraw"
    import { withFallbackTimeout } from "src/ts/gui/parsedBodyCache"
    import { scrollWithinContainer } from './scrollWithin'
    import { backgroundGate } from "src/ts/gui/backgroundGate.svelte"
    import AutoresizeArea from "../UI/GUI/TextAreaResizable.svelte"
    import { isSendKey } from "src/ts/gui/sendKey"
    import { isMobile } from "src/ts/platform"
    import { inputEchoDraft, inputEchoKey, inputEditRequest, nextReplyIndex, restoresEchoEdit } from "src/ts/gui/inputEcho"
    import { registerInputEditFlush } from "src/ts/gui/inputEditFlush"
    import { closeMessageEdit, messageEditIndex, messageEditScope, openMessageEdit, readMessageEdit, updateMessageEdit, type MessageEditIdentity } from "src/ts/gui/openMessageEdits"
    import { carryTypedInput, typedText } from "src/ts/typedInput"
    import { inputVersionIndex, isRequestInput, recordInputEdit, saveThenStepInputVersion, stepInputVersion } from "src/ts/inputVersions"
    import { recordReplyEdit } from "src/ts/chatSwipes"
    import { isLogCapturePickingHere, isLogCaptureStart, logCapture, logCaptureMarkFor, markLogCapture as markLogCaptureAt, type LogCaptureMode } from "src/ts/gui/logCaptureState.svelte"
    import { keepInnerScroll } from "src/ts/gui/innerScrollKeeper"
    import { closeTogglePanels, looksLikeCloseControl } from "src/ts/gui/closeTogglePanels"
    import ChatBody from './ChatBody.svelte'
    import PopupButton from "../UI/PopupButton.svelte";
    import PartialEditController from './PartialEditController.svelte';
    import { getChatAssetRenderWindow, normalizeExternalAssetRecentOutputs, shouldResolveChatAssets, watchAssetViewport } from '../../ts/chatAssetWindow';
    import { BOARD_POST_SAFE_BYTES, boardCopyWrapper, boardDroppedStyles, boardPostBytes, boardSafeStyles, boardSafeTags, buildPortableChatFragment, chatClipboardErrorMessage, clipboardSizeLabel, embedParsedChatAssets, fetchClipboardDataUrl, hexColors, rasterizeCoverImage, replaceFormControls, shrinkClipboardImage, writeChatClipboard } from '../../ts/chatClipboard';

    let translating = $state(false)
    let editMode = $state(false)
    let statusMessage:string = $state('')
    let retranslate = $state(false)
    let editTranslationMode = $state(false)
    let loadingTranslationEdit = $state(false)
    let editTranslationText = $state('')
    let editTranslationKey: string | null = null
    let chatBodyRevision = $state(0)
    let bodyRoot:HTMLElement|null = $state(null)
    let copyingChat = $state(false)
    interface Props {
        message?: string;
        /** This message's identity for the input echo draft (gui/inputEcho.ts). */
        messageKey?: string;
        /** For a reply: the user message it answers, echoed under it. */
        previousInput?: string;
        previousInputKey?: string;
        previousInputIndex?: number;
        name?: string;
        largePortrait?: boolean;
        isLastMemory: boolean;
        img?: string|Promise<string>;
        loadSenderImage?: () => string|Promise<string>;
        idx?: number;
        messageGenerationInfo?: MessageGenerationInfo|null;
        rerollIcon?: boolean|'dynamic'|'force';
        role?: string;
        totalLength?: number;
        onReroll?: () => void;
        /** The displayed chat is generating or preparing a reply. */
        chatBusy?: boolean;
        onNextSwipe?: () => void;
        unReroll?: () => void;
        onDeleteSwipe?: (index?: number) => void;
        /** An older reply: arrows browse its swipes, no regenerate. */
        swipeOnly?: boolean;
        character?: simpleCharacterArgument|string|null;
        firstMessage?: boolean;
        altGreeting?: boolean;
        currentPage?: number;
        totalPages?: number;
        /** A page a reroll added is waiting unseen: a dot on the forward arrow (chatSwipes.ts). */
        unseenPage?: boolean;
        /** That page's reply is 300 characters or fewer: the arrow is red. */
        unseenPageShort?: boolean;
        isComment?: boolean;
        disabled?: boolean | 'allBefore';
        isOptimizedStreamingMessage?: boolean;
        /** The reply being written right now, whatever the display optimization: no editing until it ends. */
        isStreamingMessage?: boolean;
        streamingOptimizationMode?: StreamingDisplayOptimizationMode;
        rawStreamingText?: string;
        resolveChatAssets?: boolean;
        resolveSenderIcon?: boolean;
        allowViewportAssetActivation?: boolean;
        /** Drawn for a log (logCaptureRender.ts): display scripts are told (meta.logCapture), so a module can show the text instead of its screen-only view. */
        forLog?: boolean;
        /** The body is in the DOM (log image capture, logCaptureRender.ts). */
        onBodyRendered?: () => void;
        /** A reroll copy. Its slot may already hold a different reply. */
        placeholder?: RerollPlaceholder<Message>;
    }

    let {
        message = $bindable(''),
        messageKey = '',
        previousInput = '',
        previousInputKey = '',
        previousInputIndex = -1,
        name = '',
        largePortrait = false,
        isLastMemory,
        img = '',
        loadSenderImage,
        idx = -1,
        rerollIcon = false,
        messageGenerationInfo = null,
        role = null,
        totalLength = 0,
        onReroll = () => {},
        chatBusy = false,
        onNextSwipe = () => {},
        unReroll = () => {},
        onDeleteSwipe = () => {},
        swipeOnly = false,
        character = null,
        firstMessage = false,
        altGreeting = false,
        currentPage = 1,
        totalPages = 1,
        unseenPage = false,
        unseenPageShort = false,
        isComment = false,
        disabled = false,
        isOptimizedStreamingMessage = false,
        isStreamingMessage = false,
        streamingOptimizationMode = 'off',
        rawStreamingText = message,
        resolveChatAssets,
        resolveSenderIcon,
        allowViewportAssetActivation = true,
        forLog = false,
        onBodyRendered,
        placeholder,
    }: Props = $props();
    // The pane this message is drawn in (chatPanes.svelte.ts): its chat, which
    // in a split is not always the selected one.
    const view = getPaneView()
    // SPLIT-PANE-ISOLATION (2026-11-25): each message has its own effective redraw revision.
    const redrawGate = new PaneRedrawGate()
    let gatedReloadPointer = $state(0)
    const preserveReader = getContext<(() => void) | undefined>('pane-redraw-anchor')
    const redrawAllowed = () => untrack(() => paneMayRedraw(view.active, view.chat?.id, selectedChatIds()?.chatId))
    function signalRedraw() {
        if (!redrawGate.signal(redrawAllowed())) return
        // Only a pane the user is not in keeps its reader in place; the active pane
        // (and a single screen) redraws as before, so a streamed reply still follows the tail.
        if (!untrack(() => view.active)) preserveReader?.()
        gatedReloadPointer = redrawGate.revision
        updateDisplayedMessage()
    }
    let editScope = $derived(messageEditScope({ chaId: view.character?.chaId ?? '', chatId: view.chat?.id, chatIndex: view.chatIndex }))
    // Hidden while the bot just entered still parses its background <style>
    // (backgroundGate.svelte.ts); a log image is drawn as it is.
    const bodyGate = backgroundGate(view)
    /** Context for display scripts when this pane is not the selected chat. */
    const paneRenderContext = () => untrack(() => view.active || !view.character || !view.chat
        ? undefined
        : captureModuleRuntimeContext(view.character, view.chat))

    let chatRoot:HTMLElement|null = $state(null)
    let viewportAssetVisible = $state(false)
    let deferredSenderImage:string|Promise<string> = $state('')
    let recentWindowResolvesAssets = $derived.by(() => {
        if(resolveChatAssets !== undefined) return resolveChatAssets
        if(!firstMessage) return true

        const chat = getCurrentChat()
        return getChatAssetRenderWindow(
            chat?.message ?? [],
            DBState.db.externalAssetRecentOutputs,
            chat?.firstMessageDisabled !== true,
        ).firstMessage
    })
    let effectiveResolveChatAssets = $derived(shouldResolveChatAssets(
        recentWindowResolvesAssets,
        allowViewportAssetActivation && viewportAssetVisible,
        DBState.db.externalAssetRecentOutputs,
    ))
    let effectiveResolveSenderIcon = $derived((resolveSenderIcon ?? false) || effectiveResolveChatAssets)
    let effectiveSenderImage = $derived(img || deferredSenderImage)

    // A card's scrolled panel keeps its place when an HTML/CSS button rebuilds the body.
    $effect(() => {
        if(!bodyRoot) return
        return keepInnerScroll(bodyRoot)
    })

    $effect(() => {
        const root = chatRoot
        const limit = normalizeExternalAssetRecentOutputs(DBState.db.externalAssetRecentOutputs)
        if(!root || !allowViewportAssetActivation || limit === 0 || typeof IntersectionObserver === 'undefined') {
            viewportAssetVisible = false
            return
        }

        return watchAssetViewport(root, (visible) => { viewportAssetVisible = visible })
    })

    $effect(() => {
        if(effectiveResolveSenderIcon && !img && !deferredSenderImage && loadSenderImage) {
            deferredSenderImage = loadSenderImage()
        }
        else if(!effectiveResolveSenderIcon) {
            deferredSenderImage = ''
        }
    })

    let msgDisplay = $state('')
    let translated = $state(false)
    let partialEditEnabled = $state(true)
    let translationViewControlsDisabled = $derived(editMode || editTranslationMode || loadingTranslationEdit)
    let originalEditControlDisabled = $derived(editTranslationMode || loadingTranslationEdit)
    let translationEditControlDisabled = $derived(editMode || loadingTranslationEdit)

    export function updateStreamingDisplay(state: {
        isOptimizedStreamingMessage: boolean
        isStreamingMessage?: boolean
        streamingOptimizationMode: StreamingDisplayOptimizationMode
        rawStreamingText: string
    }){
        isOptimizedStreamingMessage = state.isOptimizedStreamingMessage
        isStreamingMessage = state.isStreamingMessage ?? false
        streamingOptimizationMode = state.streamingOptimizationMode
        rawStreamingText = state.rawStreamingText
    }

    // The reroll/swipe controls follow whichever message is currently the last
    // real char message; updating them in place avoids remounting the message
    // (and collapsing its height) whenever a newer message takes over.
    export function updateRerollTarget(state: {
        rerollIcon: boolean|'dynamic'|'force'
        swipeOnly: boolean
        onNextSwipe: () => void
        onDeleteSwipe: (index?: number) => void
        unReroll: () => void
        currentPage: number
        totalPages: number
        unseenPage?: boolean
        unseenPageShort?: boolean
    }, busy: boolean){
        chatBusy = busy
        rerollIcon = state.rerollIcon
        swipeOnly = state.swipeOnly
        onNextSwipe = state.onNextSwipe
        onDeleteSwipe = state.onDeleteSwipe
        unReroll = state.unReroll
        currentPage = state.currentPage
        totalPages = state.totalPages
        unseenPage = state.unseenPage ?? false
        unseenPageShort = state.unseenPageShort ?? false
    }

    // The user's report, 2026-12-19: "수정 복사 버리기 햄버거 다 안눌리더라".
    // A bookmark would point at an id that disappears with the old reply.
    // Other actions needing a real message must also wait for the reroll.
    function afterReroll() {
        notifyInfo(language.afterReroll)
    }

    // A log range needs the reply in the chat, which the copy is not yet.
    function markLogCapture(index: number, mode?: LogCaptureMode) {
        if (placeholder) return afterReroll()
        markLogCaptureAt(index, mode)
    }

    async function removeOldReply(copy: RerollPlaceholder<Message>, onePage = false) {
        const { chaId, chatId, index } = copy
        const single = onePage && (copy.message.swipes?.length ?? 0) > 1
        if (!await alertConfirm(single ? language.deleteRerollMessageConfirm : language.deleteOldReplyConfirm)) return
        const chat = view.chat
        if (!chaId || view.character?.chaId !== chaId || chat?.id !== chatId || !currentOldReply(copy)) {
            notifyInfo(language.rerollPageChanged)
            return
        }
        if (single) {
            if (deleteRerollSwipe(copy)) trackChatForSave(chaId, chatId)
            return
        }
        // Undo should also put back any text still in the editor.
        flushRerollEdit(chatId)
        const latest = get(rerollPlaceholders).get(chatId)!
        const after = chat.message[index - 1]?.chatId ?? null
        const undoId = recordMessageDeletion({ chaId, chatId, index, after, messages: [latest.message], reroll: true })
        deleteRerollPlaceholder(latest, undoId)
        trackChatForSave(chaId, chatId)
        notifySuccess(language.messageRemoved, {
            action: { label: language.messageUndo, onClick: () => { undoMessageDeletion(undoId) } },
            duration: 10_000,
        })
    }

    async function rm(){
        if (placeholder) return removeOldReply(placeholder)
        const chat = view.chat
        const target = chat?.message?.[idx]
        if(!chat || !target) return
        const cascadeCount = chat.message.length - idx

        const actions: AlertAction[] = [
            { label: language.removeMessageOnly, variant: 'destructive' },
        ]
        if(cascadeCount > 1){
            actions.push({
                label: language.removeMessageAndAfter.replace('{}', cascadeCount.toString()),
                variant: 'destructive',
            })
        }
        const sel = await alertConfirmMulti(language.removeChat, actions)
        if(sel < 0) return
        // The question can stay open while messages or the pane's chat change.
        const now = view.chat
        const at = messageIndexAfterConfirm(now, chat, target)
        if(!now || at < 0) return
        let msg = now.message
        // Kept in memory so it can be put back for a while (messageUndo.ts).
        const removed = $state.snapshot(sel === 1 ? msg.slice(at) : [msg[at]])
        const after = at > 0 ? (msg[at - 1]?.chatId ?? null) : null
        if(sel === 1){
            msg = msg.slice(0, at)
        }
        else{
            msg.splice(at, 1)
        }
        now.message = msg
        retitleCurrentChat()
        const chaId = DBState.db.characters[view.characterIndex]?.chaId
        if(!chaId || !now.id){
            notifySuccess(sel === 1 ? language.messagesRemoved.replace('{}', removed.length.toString()) : language.messageRemoved)
            return
        }
        const undoId = recordMessageDeletion({ chaId, chatId: now.id, messages: removed, index: at, after })
        notifySuccess(sel === 1 ? language.messagesRemoved.replace('{}', removed.length.toString()) : language.messageRemoved, {
            action: { label: language.messageUndo, onClick: () => { undoMessageDeletion(undoId) } },
            duration: 10_000,
        })
    }

    // The chat's title is always its last input (chatClone.ts): it follows
    // an input that is edited or deleted, as it does one that is sent.
    function retitleCurrentChat() {
        const chara = DBState.db.characters[view.characterIndex]
        // A title the user typed stays (chatTitleState.ts).
        if (chara && chatTitleState(chara, chara.chats[view.chatIndex]?.id) === 'auto') retitleChatFromLastInput(chara.chats, view.chatIndex)
    }

    async function edit(){
        const identity = originalEditIdentity()
        if (!identity) return
        if (placeholder) {
            if (editRerollPlaceholder(placeholder, message)) trackChatForSave(identity.chaId, placeholder.chatId)
            return
        }
        const messages = DBState.db.characters[view.characterIndex]?.chats[view.chatIndex]?.message ?? []
        const currentIndex = messageEditIndex(messages, identity, idx)
        if (currentIndex < 0) return
        const msg = messages[currentIndex]
        // A reply: the page shown is the page edited (chatSwipes.ts, 2026-11-08).
        if (msg.role !== 'user') {
            recordReplyEdit(msg, message)
            return
        }
        const before = msg.data
        if (recordInputEdit(msg, message)) carryTypedInput(msg, before)
        if (msg.swipes && msg.swipeId !== undefined) {
            msg.swipes[msg.swipeId] = message
        }
        retitleCurrentChat()
    }

    // ── Input echo ──────────────────────────────────────────────────────────
    // Under a reply: the user message it answers. Editing it (or the original)
    // puts every keystroke in a shared draft that both places show; the text
    // reaches the chat once, when the edit closes.
    let echoEditing = $state(false)
    let echoText = $state('')
    let showInputEcho = $derived(role === 'char' && previousInputIndex >= 0 && DBState.db.nodeOnlyShowInputEcho !== false)
    let echoShown = $derived($inputEchoDraft && $inputEchoDraft.scope === editScope && $inputEchoDraft.key === previousInputKey ? $inputEchoDraft.text : previousInput)

    // 2026-11-20 request: Stop can remount the reply; reopen its unsaved input edit.
    onMount(() => {
        const draft = $inputEchoDraft
        if (showInputEcho && restoresEchoEdit(draft, editScope, previousInputKey)) {
            echoText = draft!.text
            echoEditing = true
        }
    })

    $effect(() => {
        if (echoEditing) inputEchoDraft.set({ scope: editScope, key: previousInputKey, text: echoText, editor: 'echo' })
    })

    /** The user message echoed under this reply, found again by its key. */
    function echoTarget() {
        const chara = DBState.db.characters[view.characterIndex]
        const messages = chara?.chats?.[view.chatIndex]?.message ?? []
        let index = previousInputIndex
        if (inputEchoKey(messages[index], index) !== previousInputKey) {
            index = messages.findIndex((candidate, i) => inputEchoKey(candidate, i) === previousInputKey)
        }
        return index >= 0 && messages[index]?.role === 'user' ? messages[index] : null
    }

    function commitInputEcho() {
        const target = echoTarget()
        const before = target?.data ?? ''
        if (target && recordInputEdit(target, echoText)) {
            carryTypedInput(target, before)
            retitleCurrentChat()
        }
        if ($inputEchoDraft?.scope === editScope && $inputEchoDraft.key === previousInputKey) inputEchoDraft.set(null)
    }

    // The input's versions (inputVersions.ts): the text as sent, then each
    // saved edit. The arrows make the version shown the input, like a reply's
    // swipes; the one this reply was requested with is marked.
    let echoMessage = $derived.by(() => {
        if (!showInputEcho) return null
        const chara = DBState.db.characters[view.characterIndex]
        const candidate = chara?.chats?.[view.chatIndex]?.message?.[previousInputIndex]
        return candidate?.role === 'user' ? candidate : null
    })
    // Shown and copied as the user typed it (typedInput.ts, 2026-11-09):
    // without what the bot's regex and Lua added on send (the 명조 bot's
    // [[SIM_…]] marks) or a module's hidden marks (장면 접기's <!--sf:…-->).
    // Editing keeps them, so the bot's context and the module's ranges hold.
    let echoVisible = $derived(typedText(echoShown ?? '', echoMessage?.nodeOnlyTypedInputs))
    let echoVersionCount = $derived(echoMessage?.nodeOnlyInputVersions?.length ?? 0)
    let echoVersionIndex = $derived(inputVersionIndex(echoMessage))
    let echoIsRequestInput = $derived.by(() => {
        if (echoVersionCount < 2) return false
        const chara = DBState.db.characters[view.characterIndex]
        const reply = chara?.chats?.[view.chatIndex]?.message?.[idx]
        return isRequestInput(reply, echoShown)
    })

    // 🎨 in the message menu (illustrationRun.ts).
    let illustrationMessage = $derived.by(() => {
        if (role !== 'char' || idx < 0 || placeholder) return null
        const chara = DBState.db.characters[view.characterIndex]
        return chara?.chats?.[view.chatIndex]?.message?.[idx] ?? null
    })
    let hasIllustrations = $derived(Object.keys(illustrationMessage?.nodeOnlyIllustrations ?? {}).length > 0)
    let illustrationBusy = $derived(!!illustrationMessage?.chatId && $illustratingReplies.has(illustrationMessage.chatId))

    // The 🎨 in the reply's own button row (the user's request, 2026-11-09:
    // above each reply, for one that came out without a picture). Asked for,
    // so at least one picture; drawing again asks first.
    async function drawIllustrations() {
        const chara = DBState.db.characters[view.characterIndex]
        const chat = chara?.chats?.[view.chatIndex]
        const message = chat?.message?.[idx]
        if (!chara || !chat || !message || message.role !== 'char') return
        if (Object.keys(message.nodeOnlyIllustrations ?? {}).length > 0 && !await alertConfirm(language.illustrationRedrawConfirm)) return
        message.chatId ??= v4()
        removeIllustrations(message)
        void illustrateReply({ chaId: chara.chaId, chatId: chat.id, messageId: message.chatId, moduleContext: captureModuleRuntimeContext(chara, chat), manual: true, atLeastOne: true })
    }

    // 🌙 in the message menu, when the bot's ⚙ turns it on, or leaves tagging
    // to it with the automatic tagging off (auxLorebookRun.ts).
    let auxRetagButton = $derived.by(() => {
        if (role !== 'char') return false
        const settings = auxAssetSettings(DBState.db.characters[view.characterIndex]?.nodeOnlyAuxAsset)
        return settings.rerollButton || !settings.auto
    })
    let auxRetagBusy = $derived(!!illustrationMessage?.chatId && $auxRetagging.has(illustrationMessage.chatId))

    function retagAuxAssets() {
        const chara = DBState.db.characters[view.characterIndex]
        const chat = chara?.chats?.[view.chatIndex]
        const message = chat?.message?.[idx]
        if (!chara || !chat || !message || message.role !== 'char') return
        message.chatId ??= v4()
        void retagReplyByAuxLorebook({ chaId: chara.chaId, chatId: chat.id, messageId: message.chatId, moduleContext: captureModuleRuntimeContext(chara, chat) })
    }

    // The same version arrows on the input itself, where a reply has its
    // swipe arrows (the user's request, 2026-10-19).
    let ownInputMessage = $derived.by(() => {
        if (role !== 'user' || idx < 0 || placeholder) return null
        const chara = DBState.db.characters[view.characterIndex]
        return chara?.chats?.[view.chatIndex]?.message?.[idx] ?? null
    })
    let ownVersionCount = $derived(ownInputMessage?.nodeOnlyInputVersions?.length ?? 0)
    let ownVersionIndex = $derived(inputVersionIndex(ownInputMessage))
    // The reply this input is answered by, and whether its shown swipe was
    // requested with the version shown here: marked as under the reply.
    let ownReplyIndex = $derived.by(() => {
        if (!ownInputMessage) return -1
        const messages = DBState.db.characters[view.characterIndex]?.chats?.[view.chatIndex]?.message ?? []
        return nextReplyIndex(messages, idx)
    })
    let ownIsRequestInput = $derived.by(() => {
        if (ownVersionCount < 2 || ownReplyIndex < 0) return false
        const reply = DBState.db.characters[view.characterIndex]?.chats?.[view.chatIndex]?.message?.[ownReplyIndex]
        return isRequestInput(reply, ownInputMessage?.data)
    })

    function stepOwnVersion(step: -1 | 1) {
        if (editMode) {
            if (originalEditControlDisabled) return
            if (!saveThenStepInputVersion(toggleOriginalEdit, () => ownInputMessage, step)) return
            retitleCurrentChat()
            return
        }
        const target = ownInputMessage
        if (!target || !stepInputVersion(target, step)) return
        retitleCurrentChat()
    }

    function stepEchoVersion(step: -1 | 1) {
        if (echoEditing) {
            if (!saveThenStepInputVersion(toggleInputEchoEdit, echoTarget, step)) return
            retitleCurrentChat()
            return
        }
        const target = echoTarget()
        if (!target || !stepInputVersion(target, step)) return
        retitleCurrentChat()
    }

    async function copyInputEcho() {
        try {
            await navigator.clipboard.writeText(echoVisible)
            notifyInfo(language.copied)
        } catch (error) {
            notifyError(chatClipboardErrorMessage(error))
        }
    }

    function toggleInputEchoEdit() {
        if (!echoEditing) {
            // This reply is redrawn while it is written (every chunk with the
            // display optimization off, once at the end otherwise), which
            // closed the edit at once: the original message above opens its
            // own edit instead (the user's report, 2026-10-26).
            if (replyInProgress) {
                const key = { key: previousInputKey, pane: view.pane, chatId: view.chat?.id ?? '' }
                inputEditRequest.set(key)
                setTimeout(() => inputEditRequest.update((current) => current === key ? null : current), 1000)
                return
            }
            echoText = echoShown ?? ''
            echoEditing = true
            return
        }
        echoEditing = false
        commitInputEcho()
    }

    function finishInputEchoOnSendKey(e: KeyboardEvent) {
        if (e.key !== 'Enter' || e.isComposing || !echoEditing) return
        if (!isSendKey(e, isMobile ? DBState.db.sendKeyMobile : DBState.db.sendKeyPC)) return
        e.preventDefault()
        toggleInputEchoEdit()
    }

    function originalEditIdentity(): MessageEditIdentity | null {
        if (placeholder) return rerollEditIdentity(placeholder)
        const chara = view.character
        const chat = view.chat
        if (idx < 0 || !chara?.chaId || !chat) return null
        const key = messageKey || inputEchoKey(chat.message?.[idx], idx)
        return { chaId: chara.chaId, chatId: chat.id, chatIndex: view.chatIndex, messageKey: key, role: role ?? '' }
    }

    // The original edit survives a hash-driven Chat remount. The input echo
    // still shares the live user draft with the copy below the reply.
    onMount(() => {
        const saved = readMessageEdit(originalEditIdentity())
        if (saved !== undefined) {
            message = saved
            editMode = true
        }
    })

    $effect(() => {
        if (editMode) {
            const identity = originalEditIdentity()
            if (identity) updateMessageEdit(identity, message)
        }
        if (role === 'user' && editMode && messageKey) inputEchoDraft.set({ scope: editScope, key: messageKey, text: message, editor: 'original' })
    })
    let userDraftText = $derived(role === 'user' && !editMode && $inputEchoDraft && $inputEchoDraft.scope === editScope && $inputEchoDraft.key === messageKey ? $inputEchoDraft.text : null)

    function clearOwnEchoDraft() {
        const draft = $inputEchoDraft
        if (role === 'user' && draft && draft.scope === editScope && draft.key === messageKey) inputEchoDraft.set(null)
    }

    function startOriginalEdit() {
        if (originalEditControlDisabled) return
        if (placeholder && !currentOldReply(placeholder)) return
        const identity = originalEditIdentity()
        if (identity) openMessageEdit(identity, message)
        editMode = true
    }

    function cancelOriginalEdit() {
        editMode = false
        const identity = originalEditIdentity()
        if (identity) {
            closeMessageEdit(identity)
            if (placeholder) {
                message = placeholder.message.data
                return
            }
            const messages = DBState.db.characters[view.characterIndex]?.chats[view.chatIndex]?.message ?? []
            const currentIndex = messageEditIndex(messages, identity, idx)
            if (currentIndex >= 0) message = messages[currentIndex].data
        }
        clearOwnEchoDraft()
    }

    // The copy under a reply being written hands its edit to this message.
    $effect(() => {
        const request = $inputEditRequest
        if (!request || role !== 'user' || request.key !== messageKey || request.pane !== view.pane || request.chatId !== view.chat?.id) return
        untrack(() => {
            inputEditRequest.set(null)
            if (!editMode) startOriginalEdit()
            void tick().then(() => {
                const scroller = chatRoot?.closest('.flex-col-reverse')?.parentElement as HTMLElement | null
                if (!chatRoot || !scroller) return
                const target = chatRoot.getBoundingClientRect()
                const viewport = scroller.getBoundingClientRect()
                if (target.top < viewport.top) scrollWithinContainer(chatRoot, scroller, { block: 'start', behavior: 'instant' })
                else if (target.bottom > viewport.bottom) scrollWithinContainer(chatRoot, scroller, { block: 'end', behavior: 'instant' })
            })
        })
    })

    // The chat input's send key (Enter by default on a PC) finishes the edit,
    // like pressing the pencil again; the other combinations insert a newline.
    function finishEditOnSendKey(e: KeyboardEvent) {
        if (e.key !== 'Enter' || e.isComposing || !editMode) return
        if (!isSendKey(e, isMobile ? DBState.db.sendKeyMobile : DBState.db.sendKeyPC)) return
        e.preventDefault()
        toggleOriginalEdit()
    }

    function toggleOriginalEdit() {
        if (originalEditControlDisabled) return

        if (editMode) {
            editMode = false
            edit()
            const identity = originalEditIdentity()
            if (identity) closeMessageEdit(identity)
            clearOwnEchoDraft()
        } else {
            startOriginalEdit()
        }
    }

    // Save the paired input before reply navigation (the user's request, 2026-12-12).
    $effect(() => {
        const chatId = view.chat?.id
        if (role !== 'user' || !editMode || !messageKey || !chatId) return
        return registerInputEditFlush({ pane: view.pane, chatId, messageKey, flush: () => {
            if (editMode) toggleOriginalEdit()
        } })
    })

    $effect(() => {
        const chatId = view.chat?.id
        if (!echoEditing || !previousInputKey || !chatId) return
        return registerInputEditFlush({ pane: view.pane, chatId, messageKey: previousInputKey, flush: () => {
            if (echoEditing) toggleInputEchoEdit()
        } })
    })

    function toggleTranslation() {
        if (translationViewControlsDisabled) return
        translated = !translated
    }

    function requestRetranslation() {
        if (translationViewControlsDisabled) return
        retranslate = true
    }

    async function handlePartialEditSave(e: CustomEvent<{ newData: string; target: 'original' | 'translation'; translationKey?: string }>) {
        if (idx < 0) return

        if (e.detail.target === 'translation') {
            if (!e.detail.translationKey) return

            await updateTranslationCache(e.detail.translationKey, e.detail.newData)
            return
        }

        message = e.detail.newData
        const msg = DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx]
        if (msg.role !== 'user') recordReplyEdit(msg, e.detail.newData)
        else {
            recordInputEdit(msg, e.detail.newData)
            if (msg.swipes && msg.swipeId !== undefined) {
                msg.swipes[msg.swipeId] = e.detail.newData
            }
            retitleCurrentChat()
        }
        displaya(e.detail.newData)
    }

    async function updateTranslationCache(key: string, data: string) {
        await setLLMCache(key, data)
        editTranslationText = data
        chatBodyRevision += 1
    }

    async function getTranslationPartialEditContext() {
        if (!translated || DBState.db.translatorType !== 'llm') {
            return null
        }

        const key = await getTranslationCacheKey()
        if (!key) {
            return null
        }
        const data = await getLLMCache(key)
        if (data === null) {
            return null
        }

        return { key, data }
    }

    function getCbsCondition(){
        try{
            const cbsConditions:CbsConditions = {
                firstmsg: firstMessage ?? false,
                chatRole: showingOldReply(placeholder) ? 'char' : DBState.db.characters[view.characterIndex].chats[view.chatIndex]?.message?.[idx]?.role ?? null,
                ...(forLog ? { logCapture: true } : {}),
            }
            return cbsConditions
        }
        catch(e){
            return {
                firstmsg: firstMessage ?? false,
                chatRole: null,
                ...(forLog ? { logCapture: true } : {}),
            }
        }
    }

    async function getTranslationCacheKey(): Promise<string> {
        if(DBState.db.translateBeforeHTMLFormatting){
            return msgDisplay
        }
        if(!DBState.db.legacyTranslation){
            return await ParseMarkdown(msgDisplay, character, 'pretranslate', idx, getCbsCondition(), { resolveAssets: effectiveResolveChatAssets, context: paneRenderContext() })
        }
        return await ParseMarkdown(msgDisplay, character, 'notrim', idx, getCbsCondition(), { resolveAssets: effectiveResolveChatAssets, context: paneRenderContext() })
    }

    async function loadTranslationForEdit() {
        if (translationViewControlsDisabled) return

        loadingTranslationEdit = true
        try {
            // CHAT-BODY-RESUME (2026-11-25): A stalled lookup must release the pencil.
            const [key, cached] = await withFallbackTimeout((async () => {
                const key = await getTranslationCacheKey()
                return [key, await getLLMCache(key)] as const
            })(), 8000, () => { throw new Error('Translation edit lookup timed out') })
            editTranslationKey = key
            editTranslationText = cached ?? ''
            editTranslationMode = true
        } catch (error) {
            editTranslationKey = null
            throw error
        } finally {
            loadingTranslationEdit = false
        }
    }

    async function saveTranslationEdit() {
        if (editTranslationKey === null) return

        await updateTranslationCache(editTranslationKey, editTranslationText)
        editTranslationKey = null
        editTranslationMode = false
    }

    function displaya(message:string){
        // The chat drawn: its variables, also in the split's other pane.
        msgDisplay = risuChatParser(message, {chara: name, chat: untrack(() => view.chat), chatID: idx, rmVar: true, visualize: true, cbsConditions: getCbsCondition()})
    }

    const setStatusMessage = (message:string, timeout:number = 0)=>{
        statusMessage = message
        if(timeout === 0) return
        setTimeout(() => {
            statusMessage = ''
        }, timeout)
    }


    let blankMessage = $derived((message === '{{none}}' || message === '{{blank}}' || message === '') && idx === -1 && !altGreeting || isComment)
    let showLogCaptureButton = $derived(DBState.db.nodeOnlyLogCaptureButton !== false && !blankMessage && !isComment && (idx >= 0 || firstMessage))
    let logCaptureStart = $derived(isLogCaptureStart(idx))
    // Once a start is marked, every message shows ✂️ in its button row, so
    // the end is one tap away without opening each message's ☰ menu.
    let logCapturePicking = $derived(isLogCapturePickingHere())
    // Dashed box around the marked start, then around the range being captured.
    let logCaptureMark = $derived(logCaptureMarkFor(idx))
    // While a 📝 text log is being picked, the button ends that one.
    let logCaptureText = $derived(logCapturePicking && logCapture.mode === 'text')
    let logCaptureMenuLabel = $derived(
        logCaptureStart ? (logCaptureText ? language.logCapture.textMenuSingle : language.logCapture.menuSingle)
        : logCapturePicking ? (logCaptureText ? language.logCapture.textMenuEnd : language.logCapture.menuEnd)
        : language.logCapture.menuStart
    )
    let logCaptureGlyph = $derived(logCaptureText ? '📝' : '✂️')
    let displayMessage = $derived(isOptimizedStreamingMessage ? rawStreamingText : message)
    // A reply being written (streamed as is or optimized) cannot be edited
    // yet: its edit controls wait for the end (the user's report, 2026-10-26).
    let replyInProgress = $derived(isOptimizedStreamingMessage || isStreamingMessage)
    let renderRawStreaming = $derived(isOptimizedStreamingMessage && streamingOptimizationMode === 'strong')

    function updateDisplayedMessage(){
        if(renderRawStreaming){
            return
        }
        const shown = displayMessage
        // The inactive pane parses with its chat scope; app-wide toggle and preset reads
        // must not subscribe this effect to the active pane's selection changes.
        if (untrack(() => view.active)) displaya(shown)
        else untrack(() => displaya(shown))
    }

    $effect.pre(() => {
        updateDisplayedMessage()
    });

    const unsubscribers:Unsubscriber[] = []

    onMount(()=>{
        let firstGui = true
        unsubscribers.push(ReloadGUIPointer.subscribe(() => {
            if (firstGui) { firstGui = false; return }
            signalRedraw()
        }))
        // This message's reload (an HTML button's trigger, reloadChat,
        // v2UpdateChatAt) re-renders it in place instead of rebuilding it
        // (Chats.svelte): the displayed text is worked out again so changed
        // variables show, and the body re-parses on chatReloadPointer.
        let reloadMark = get(ReloadChatPointer)[idx] ?? 0
        unsubscribers.push(ReloadChatPointer.subscribe((pointers) => {
            const mark = pointers[idx] ?? 0
            if (mark === reloadMark) return
            reloadMark = mark
            signalRedraw()
        }))
    })

    $effect(() => {
        void view.active
        void view.chat?.id
        if (redrawGate.catchUp(redrawAllowed())) {
            preserveReader?.()
            gatedReloadPointer = redrawGate.revision
            updateDisplayedMessage()
        }
    })

    onDestroy(()=>{
        unsubscribers.forEach(u => u())
    })

    function RenderGUIHtml(html:string){
        try {
            const parser = new DOMParser()
            const doc = parser.parseFromString(risuChatParser(html ?? '', {cbsConditions: getCbsCondition()}), 'text/html')
            return doc.body   
        } catch (error) {
            const placeholder = document.createElement('div')
            return placeholder
        }
    }

    async function handleButtonTriggerWithin(event: UIEvent) {
        const currentChar = getCurrentCharacter()
        if(!currentChar){
            return
        }
        const target = event.target as HTMLElement
        const origin = target.closest('[risu-trigger], [risu-btn]')
        if (!origin) {
            return
        }

        const triggerName = origin.getAttribute('risu-trigger')
        const triggerId = origin.getAttribute('risu-id')
        const btnEvent = origin.getAttribute('risu-btn')
        const triggerOrigin = getTriggerOrigin(currentChar)

        // A ✕ that runs a trigger closes the panel a ticked box shows, as a
        // re-created message did before bodies changed in place (closeTogglePanels.ts).
        if (looksLikeCloseControl(origin) && event.currentTarget instanceof Element) {
            closeTogglePanels(origin, event.currentTarget)
        }

        const triggerResult =
            triggerName ?
                await runTrigger(currentChar, 'manual', {
                    chat: triggerOrigin.chat,
                    manualName: triggerName,
                    triggerId: triggerId || undefined,
                }) :
            btnEvent ?
                await runLuaInteractionTrigger('button', currentChar, btnEvent, undefined, triggerOrigin.chat) :
            null

        if(triggerResult && setTriggerOriginChat(triggerOrigin, triggerResult.chat)) {
            ReloadChatPointer.update((v) => {
                v[idx] = (v[idx] ?? 0) + 1
                return v
            })
        }
        
        if(triggerName && triggerId) {
            setTimeout(() => {
                CurrentTriggerIdStore.set(null)
            }, 100) // Small delay to allow display mode to complete
        }
    }

    async function handleFormTriggerWithin(event: SubmitEvent) {
        const target = event.target as HTMLFormElement
        const submitter = event.submitter as HTMLButtonElement | HTMLInputElement | null
        const method = submitter?.hasAttribute('formmethod') ? submitter.formMethod : target.method
        // Regardless of attribute presence, prevent undesirable site exits via form submission.
        // method="dialog" only closes its <dialog> and never leaves the page, so it goes through.
        if (method !== 'dialog') {
            event.preventDefault()
        }

        const currentChar = getCurrentCharacter()
        if (!currentChar) {
            return
        }

        const formEvent = target.getAttribute('risu-form')

        if (!formEvent) {
            return
        }

        const data: Record<string, FormDataEntryValue | FormDataEntryValue[]> = Object.create(null)
        for (const [key, value] of new FormData(target, event.submitter)) {
            if (Object.hasOwn(data, key)) {
                if (Array.isArray(data[key])) {
                    data[key].push(value)
                } else {
                    data[key] = [data[key], value]
                }
            } else {
                data[key] = value
            }
        }

        const triggerOrigin = getTriggerOrigin(currentChar)
        const triggerResult = await runLuaInteractionTrigger('form', currentChar, formEvent, { data }, triggerOrigin.chat)

        if(triggerResult && setTriggerOriginChat(triggerOrigin, triggerResult.chat)) {
            ReloadChatPointer.update((v) => {
                v[idx] = (v[idx] ?? 0) + 1
                return v
            })
        }
    }

    let isBookmarked = $derived(
        !placeholder && (DBState.db.characters[view.characterIndex]
            ?.chats[view.chatIndex]
            ?.bookmarks?.includes(DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx]?.chatId) ?? false)
    );

    async function toggleBookmark() {
        const chat = DBState.db.characters[view.characterIndex].chats[view.chatIndex];
        
        if(!chat.message[idx]) return;

        let messageId = chat.message[idx]?.chatId;
        const messageContent = chat.message[idx]?.data;

        if (!messageId) {
            messageId = uuidv4();
            chat.message[idx].chatId = messageId;
        }

        chat.bookmarks ??= [];
        chat.bookmarkNames ??= {};

        const bookmarkIndex = chat.bookmarks.indexOf(messageId);

        if (bookmarkIndex > -1) {
            chat.bookmarks.splice(bookmarkIndex, 1);
            delete chat.bookmarkNames[messageId];
        } else {
            chat.bookmarks.push(messageId);

            const msgSender = chat.message[idx]?.role === 'user' ? getUserName() : name;
            const newName= await alertInput(language.bookmarkAskNameOrDefault, [], chat.bookmarkNames[messageId] || '');

            if (newName && newName.trim() !== '') {
                chat.bookmarkNames[messageId] = newName;
            } else {
                let defaultName;

                const blacklist = ['!', '@', '#', '$', '%', '^', '&', '*', '(', ')', '_', '+', '-', '=', '[', ']', '{', '}', '|', ';', ':', '"', "'", ',', '.', '<', '>', '/', '?'];
                let lines = messageContent.split('\n');
                lines = lines.splice(Math.floor(lines.length * 0.5));
                for (const line of lines) {
                    if (line && !blacklist.some(char => line.startsWith(char))) {
                        defaultName = line.trim().slice(0, 50) + '...';
                        break;
                    }
                }
                if (!defaultName) {
                    defaultName = messageContent.slice(0, 50) + '...';
                }
                chat.bookmarkNames[messageId] = msgSender + '| ' + defaultName;
            }
        }

        chat.bookmarks = [...chat.bookmarks];
    }
</script>


{#snippet genInfo()}
    <div class="flex flex-col items-end" data-log-skip>
        {#if messageGenerationInfo && (DBState.db.requestInfoInsideChat || aiLawApplies())}
            <button class="text-sm p-1 text-textcolor2 border-darkborderc float-end mr-2 my-1
                    hover:ring-darkbutton hover:ring-3 rounded-md hover:text-textcolor transition-all flex justify-center items-center" 
                    onclick={() => {
                        const currentGenerationInfo = idx >= 0 && !placeholder ? 
                            DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].generationInfo :
                            messageGenerationInfo

                        alertRequestData({
                            genInfo: currentGenerationInfo,
                            idx: placeholder ? -1 : idx,
                        })
                    }}
            >
                <BotIcon size={20} />
                <span class="ml-1 max-w-[288px] truncate">
                    {capitalize(getModelInfo(messageGenerationInfo.model).shortName.replace(/^pluginmodel:::/, ''))}
                </span>
            </button>
        {/if}
        {#if DBState.db.translatorType === 'llm' && translated}
            <button class={"text-sm p-1 text-textcolor2 border-darkborderc float-end mr-2 my-1 rounded-md transition-all flex justify-center items-center " + (translationViewControlsDisabled ? 'opacity-50 cursor-not-allowed' : 'hover:ring-darkbutton hover:ring-3 hover:text-textcolor')}
                    disabled={translationViewControlsDisabled}
                    onclick={requestRetranslation}
            >
                <RefreshCcwIcon size={20} />
                <span class="ml-1">
                    {language.retranslate}
                </span>
            </button>
            <button class={"text-sm p-1 border-darkborderc float-end mr-2 my-1 rounded-md transition-all flex justify-center items-center " + (editTranslationMode ? 'text-blue-400 hover:ring-darkbutton hover:ring-3 hover:text-textcolor' : translationEditControlDisabled ? 'text-textcolor2 opacity-50 cursor-not-allowed' : 'text-textcolor2 hover:ring-darkbutton hover:ring-3 hover:text-textcolor')}
                    disabled={translationEditControlDisabled}
                    onclick={() => {
                        if(editTranslationMode){
                            saveTranslationEdit()
                        }
                        else{
                            loadTranslationForEdit()
                        }
                    }}
            >
                <PencilIcon size={20} />
                <span class="ml-1">
                    {editTranslationMode ? language.editTranslationSave : language.editTranslation}
                </span>
            </button>
        {/if}
    </div>
{/snippet}

{#snippet textBox()}
    {#if editTranslationMode}
        <AutoresizeArea bind:value={editTranslationText} handleLongPress={() => {
            saveTranslationEdit()
        }} />
    {/if}
    {#if editMode}
        <AutoresizeArea bind:value={message} onkeydown={finishEditOnSendKey} handleLongPress={() => {
            cancelOriginalEdit()
        }} />
    {:else if userDraftText !== null}
        <span class="block whitespace-pre-wrap wrap-break-word">{userDraftText}</span>
    {:else if isComment}
        <div class="w-full flex justify-center text-textcolor2 italic mb-12">

            {#if msgDisplay.startsWith('{{specialcomment')}
                {@const parts = msgDisplay.split('::')}
                {@const type = parts[1]}

                {#if type === 'branchedfrom'}
                    <button class="text-blue-500 hover:underline"
                        onclick={() => {
                            console.log(parts)
                            changeChatTo(parts[2] ?? '')
                            foldChatToMessage(parts[4])
                        }}
                    >
                        <GitBranch size={20} class="inline-block mr-1" />
                        {language.branchedText.replace("{}", parts[3] ?? '')}
                    </button>
                {/if}
            {:else}
                {msgDisplay}
            {/if}
        </div>
    {:else if blankMessage}
        <div class="w-full flex justify-center text-textcolor2 italic mb-12">
            {language.noMessage}
        </div>
    {:else}
        {@const totalLengthPointer = (idx > totalLength - 6) ? totalLength : 0}
        <!-- The greeting row (idx -1) takes a length change as a reload: it re-parses
             in place (see below), where a rebuild would collapse it and pull the view.
             The pointer is under 6 there and the revisions are whole numbers, so
             pointer / 8 keeps every change a different revision. -->
        {@const chatReloadPointer = gatedReloadPointer + (idx === -1 ? totalLengthPointer / 8 : 0)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <span class="text chat-width chattext prose minw-0"
            class:hidden={editTranslationMode}
            class:prose-invert={$ColorSchemeTypeStore === 'dark'}
            style:visibility={bodyGate.waiting && !forLog ? 'hidden' : null}
            bind:this={bodyRoot}
            onclick={() => {
            if(DBState.db.clickToEdit && idx > -1 && !replyInProgress && !placeholder){
                startOriginalEdit()
            }
        }}
            style:font-size="{0.875 * (DBState.db.zoomsize / 100)}rem"
            style:line-height="{(DBState.db.lineHeight ?? 1.25) * (DBState.db.zoomsize / 100)}rem"
        >
            <!-- A reload (an HTML button's trigger, reloadChat/v2UpdateChatAt, v2UpdateGUI)
                 re-parses in place: the body keeps showing what it showed until the new
                 HTML is ready. Re-keying on it rebuilt the body empty, so the message
                 collapsed and regrew and the view jumped (the first message most of all,
                 which nothing above it holds in place). -->
            {#key `${idx === -1 ? 0 : totalLengthPointer}|${effectiveResolveChatAssets}`}
                <ChatBody
                    {character}
                    chatId={view.chat?.id}
                    messageId={messageKey || undefined}
                    {firstMessage}
                    {idx}
                    {forLog}
                    {msgDisplay}
                    {name}
                    {bodyRoot}
                    renderRevision={chatBodyRevision + chatReloadPointer}
                    modelShortName={
                        messageGenerationInfo ? getModelInfo(messageGenerationInfo?.model).shortName : ''
                    }
                    role={role ?? null}
                    bind:translated={translated}
                    bind:translating={translating}
                    bind:retranslate={retranslate}
                    {renderRawStreaming}
                    {rawStreamingText}
                    onRendered={onBodyRendered}
                    resolveAssets={effectiveResolveChatAssets} />
            {/key}
        </span>
        {#if idx >= 0 && !placeholder && !editMode && !editTranslationMode && !replyInProgress && partialEditEnabled && (DBState.db.enableBlockPartialEdit || DBState.db.enableDragPartialEdit)}
            <PartialEditController
                messageData={message}
                chatIndex={idx}
                {bodyRoot}
                blockEditEnabled={DBState.db.enableBlockPartialEdit}
                dragEditEnabled={DBState.db.enableDragPartialEdit}
                translatedView={translated}
                getTranslationEditContext={getTranslationPartialEditContext}
                on:save={handlePartialEditSave}
            />
        {/if}
    {/if}
    {#if showInputEcho && !editMode}
        <span class="input-echo mt-2 flex items-start gap-1.5 border-t border-darkborderc pt-1.5 text-xs text-textcolor2">
            <span class="shrink-0 font-semibold">{language.inputEcho}</span>
            {#if echoEditing}
                <span class="block min-w-0 grow">
                    <AutoresizeArea bind:value={echoText} onkeydown={finishInputEchoOnSendKey} />
                </span>
            {:else}
                <span class="min-w-0 grow whitespace-pre-wrap wrap-break-word line-clamp-3" title={echoVisible}>{echoVisible}</span>
            {/if}
            {#if echoVersionCount >= 2}
                <span class="input-echo-versions flex shrink-0 items-center gap-0.5">
                    <button type="button" class="transition-colors hover:text-primary" title={language.inputEchoPrevious} aria-label={language.inputEchoPrevious} onclick={() => stepEchoVersion(-1)}><ArrowLeft size={14} /></button>
                    <span class="tabular-nums" class:text-primary={echoIsRequestInput} title={echoIsRequestInput ? language.inputEchoRequested : undefined}>{echoVersionIndex + 1}/{echoVersionCount}{#if echoIsRequestInput}<span class="ml-0.5 rounded bg-selected px-1">{language.inputEchoRequestedShort}</span>{/if}</span>
                    <button type="button" class="transition-colors hover:text-primary" title={language.inputEchoNext} aria-label={language.inputEchoNext} onclick={() => stepEchoVersion(1)}><ArrowRight size={14} /></button>
                </span>
            {/if}
            {#if !echoEditing}
                <button
                    type="button"
                    class="shrink-0 transition-colors hover:text-primary"
                    title={language.inputEchoCopy}
                    aria-label={language.inputEchoCopy}
                    onclick={copyInputEcho}
                ><CopyIcon size={14} /></button>
            {/if}
            <button
                type="button"
                class="shrink-0 transition-colors hover:text-primary"
                class:text-blue-400={echoEditing}
                title={language.inputEchoEdit}
                aria-label={language.inputEchoEdit}
                aria-pressed={echoEditing}
                onclick={toggleInputEchoEdit}
            ><PencilIcon size={14} /></button>
        </span>
    {/if}
{/snippet}

{#snippet iconButtons(options:{applyTextColors?:boolean} = {})}
    <div class="grow flex items-center justify-end" class:text-textcolor2={options?.applyTextColors !== false} data-log-skip>
        {#if isComment}
            <button
                class="flex items-center hover:text-red-400 transition-colors button-icon-remove"
                onclick={async () => {
                    await rm()
                }}
            >
                <TrashIcon size={20} />

            </button>
        {:else}
            <span class="text-xs">{statusMessage}</span>
            <div class="flex items-center ml-2 gap-2 flex-wrap justify-end">
                <!-- Keep the same header height on the locked pages too. -->
                <div class="contents" inert={!!placeholder && !showingOldReply(placeholder)}>
                {#if showLogCaptureButton && (idx < 0 || logCapturePicking)}
                    <!-- ✂️ log image; the greeting has no ☰ menu, other messages carry it
                         there, and show it here too while the end is being picked. -->
                    <button
                        type="button"
                        class={"flex items-center justify-center shrink-0 rounded-md px-0.5 leading-none transition-colors button-icon-logcapture " + (logCaptureStart ? 'ring-2 ring-primary bg-primary/25' : 'hover:bg-primary/20')}
                        title={logCaptureMenuLabel}
                        aria-label={logCaptureMenuLabel}
                        aria-pressed={logCaptureStart}
                        onclick={() => markLogCapture(idx)}
                    ><span class="text-[17px]" aria-hidden="true">{logCaptureGlyph}</span></button>
                {/if}
                <!-- Hidden from the button row by the input menu's toggle, the translate button is in the ☰ menu
                     instead; the edit button it shares the snippet with stays in the row. -->
                {@render translationButton(false, !DBState.db.nodeOnlyHideMessageTranslateButton)}
                {#if role === 'char' && idx > -1 && DBState.db.characters[view.characterIndex]?.nodeOnlyIllustration?.enabled}
                    {@const illustrationLabel = illustrationBusy ? language.illustrationDrawing : hasIllustrations ? language.illustrationRedraw : language.illustrationDraw}
                    <!-- 🎨 Draw this reply's illustrations, or draw them again (illustration.ts); it was in the ☰ menu until 2026-11-09. -->
                    <button
                        class={"flex items-center shrink-0 transition-colors button-icon-illustration " + (illustrationBusy ? 'animate-pulse text-primary' : 'hover:text-primary')}
                        disabled={illustrationBusy}
                        title={illustrationLabel}
                        aria-label={illustrationLabel}
                        data-illustration-draw
                        onclick={async () => {
                            if (placeholder) return afterReroll()
                            await sleep(1)
                            await drawIllustrations()
                        }}
                    ><PaletteIcon size={20}/></button>
                {/if}
                <!-- Copy, 🔊 and delete stay in the row at every width: a narrow screen
                     used to put them in the ☰ menu too, which left only the edit button
                     beside it on a phone (the user's request, 2026-11-07). -->
                {@render majorIconButtonsBody(false)}
                {#if DBState.db.characters[view.characterIndex] && idx > -1}
                    <PopupButton>
                        {@render minorIconButtonsBody(true)}
                    </PopupButton>
                {/if}
                {#if firstMessage}
                    <button class={"flex items-center shrink-0 transition-colors " + (disabled === true ? 'text-red-500 hover:text-red-400' : 'hover:text-primary')} onclick={async () => {
                        await sleep(1)
                        const chat = DBState.db.characters[view.characterIndex].chats[view.chatIndex]
                        if(chat.firstMessageDisabled){
                            chat.firstMessageDisabled = false
                        } else if(await alertConfirm(language.disableFirstMessageConfirm)){
                            chat.firstMessageDisabled = true
                        }
                    }}>
                        <EyeOff size={20}/>
                    </button>
                {/if}
                </div>
                <div class="flex items-center gap-1">
                    {@render rerolls()}
                    {#if ownVersionCount >= 2}
                        <!-- The input's versions (inputVersions.ts): the one shown is the input. -->
                        <button class="flex items-center shrink-0 hover:text-primary transition-colors button-icon-input-version" title={language.inputEchoPrevious} aria-label={language.inputEchoPrevious} onclick={() => stepOwnVersion(-1)}>
                            <ArrowLeft size={22}/>
                        </button>
                        <span class="flex items-center text-xs text-textcolor2 tabular-nums" class:text-primary={ownIsRequestInput} title={ownIsRequestInput ? language.inputEchoRequested : undefined}>{ownVersionIndex + 1}/{ownVersionCount}{#if ownIsRequestInput}<span class="ml-0.5 rounded bg-selected px-1">{language.inputEchoRequestedShort}</span>{/if}</span>
                        <button class="flex items-center shrink-0 hover:text-primary transition-colors button-icon-input-version" title={language.inputEchoNext} aria-label={language.inputEchoNext} onclick={() => stepOwnVersion(1)}>
                            <ArrowRight size={22}/>
                        </button>
                    {/if}
                    {#if placeholder}
                        <!-- Where the reply's ↻ stands. -->
                        <span class="flex items-center shrink-0 button-icon-reroll dyna-icon force-show opacity-40" aria-hidden="true"><RefreshCcwIcon size={20}/></span>
                    {/if}
                </div>
            </div>
        {/if}
    </div>
{/snippet}


{#snippet majorIconButtonsBody(showNames:boolean)}
    {#if !blankMessage}
    <button class="flex items-center hover:text-primary transition-colors button-icon-copy disabled:opacity-50" disabled={copyingChat} onclick={async ()=>{
        if (copyingChat) return
        copyingChat = true
        try {
            setStatusMessage('이미지와 액자를 복사하는 중…')
            const copyText = renderRawStreaming
                ? risuChatParser(rawStreamingText, {chara: name, chatID: idx, rmVar: true, visualize: true, cbsConditions: getCbsCondition()})
                : msgDisplay
            // Register the promised HTML with the clipboard in this click turn;
            // downloading images or opening a modal first can lose activation.
            const htmlPromise = (async () => {
                const root = getComputedStyle(document.documentElement);
                const currentCharacter = getCurrentCharacter()
                const isUserMessage = role === 'user'
                const displayName = isUserMessage ? getUserName() : name
                const iconPath = isUserMessage ? getUserIcon() : currentCharacter?.image
                const escapeHtml = (text: string) => {
                    const span = document.createElement('span')
                    span.textContent = text
                    return span.innerHTML
                }

                const parser = new DOMParser()
                const hasLiveBody = !!bodyRoot?.isConnected && effectiveResolveChatAssets && !renderRawStreaming
                const doc = parser.parseFromString(
                    hasLiveBody
                        ? await buildPortableChatFragment(bodyRoot!, { unboardable: DBState.db.nodeOnlyCopyUnboardable })
                        : await ParseMarkdown(copyText, currentCharacter, 'normal', idx, getCbsCondition(), { resolveAssets: true })
                , 'text/html')

                if(!hasLiveBody){
                    await embedParsedChatAssets(doc.body)
                    replaceFormControls(doc.body)
                
                doc.querySelectorAll('mark').forEach((el) => {
                    const d = el.getAttribute('risu-mark')
                    if(d === 'quote1' || d === 'quote2'){
                        const newEle = document.createElement('div')
                        newEle.innerHTML = el.innerHTML
                        newEle.style.background = 'transparent'
                        newEle.style.color = root.getPropertyValue('--FontColorQuote' + d.slice(-1))
                        el.replaceWith(newEle)
                        return
                    }
                })
                doc.querySelectorAll('p').forEach((el) => {
                    el.style.color = root.getPropertyValue('--FontColorStandard')
                })
                doc.querySelectorAll('em').forEach((el) => {
                    el.style.fontStyle = 'italic'
                    el.style.color = root.getPropertyValue('--FontColorItalic')
                })
                doc.querySelectorAll('strong').forEach((el) => {
                    el.style.fontWeight = 'bold'
                    el.style.color = root.getPropertyValue('--FontColorBold')
                })
                doc.querySelectorAll<HTMLElement>('em strong').forEach((el) => {
                    el.style.fontWeight = 'bold'
                    el.style.fontStyle = 'italic'
                    el.style.color = root.getPropertyValue('--FontColorItalicBold')
                })
                doc.querySelectorAll<HTMLElement>('strong em').forEach((el) => {
                    el.style.fontWeight = 'bold'
                    el.style.fontStyle = 'italic'
                    el.style.color = root.getPropertyValue('--FontColorItalicBold')
                })
                }
                
                doc.querySelectorAll('img').forEach((img) => {
                    img.setAttribute('alt', img.getAttribute('alt') || 'from PocketRisu')
                })
                // Tags a board would unwrap (a <mark> quote) go out as span/div.
                if(!hasLiveBody) boardSafeTags(doc.body)
                // Last write to the body's styles: the longhands a board keeps.
                boardSafeStyles(doc.body)
                boardDroppedStyles(doc.body)

                let finalIconDataUrl = ''
                
                try {
                    if (iconPath) {
                        const iconImage = await getFileSrc(iconPath)
                        // Drawn at the size shown: the full portrait made the copy megabytes larger.
                        // Cropped square as shown, since a board drops the width and object-fit
                        // and drew it as a tall oval at twice the size (Arca, 2026-10-26).
                        if (iconImage) {
                            const embedded = await fetchClipboardDataUrl(iconImage)
                            finalIconDataUrl = await rasterizeCoverImage(embedded, 40, 40, 'center').catch(() => shrinkClipboardImage(embedded, 40, 40))
                        }
                    }
                } catch (error) {
                    console.error('Icon error:', error)
                }

                // As the chat shows it, without the buttons: a small portrait and the
                // name on one line, then the reply. The big centered card (80 px
                // portrait, title, model badge) took a screen per copy and made
                // several single replies in a row awkward to post (the user's
                // request, 2026-10-28).
                const html = boardCopyWrapper(`
<div style="display: flex; flex-direction: row; align-items: center; gap: 8px; margin-bottom: 0.5rem;">
    ${finalIconDataUrl ? `<img style="width: 40px; height: 40px; max-width: 40px; border-radius: 50%; object-fit: cover;" src="${finalIconDataUrl}" alt="profile">` : ''}
    <span style="color: ${root.getPropertyValue('--risu-theme-textcolor')}; font-weight: 600; font-size: 1rem;">${escapeHtml(displayName)}</span>
</div>
<div>
    ${doc.body.innerHTML}
</div>
`, root.getPropertyValue('--risu-theme-textcolor'), root.getPropertyValue('--risu-theme-bgcolor'), DBState.db.nodeOnlyCopyWidth, bodyRoot?.getBoundingClientRect().width ?? 0)

                const safeCopy = new DOMParser().parseFromString(html, 'text/html')
                boardSafeStyles(safeCopy.body)
                boardDroppedStyles(safeCopy.body)
                return hexColors(safeCopy.body.innerHTML)
            })()
            await writeChatClipboard(copyText, htmlPromise)
            // How large the post will be: a board refuses a post past its limit
            // (Arca's "413 request entity too large"); pictures count as the
            // address the board gives them (boardPostBytes).
            const postBytes = boardPostBytes(await htmlPromise)
            const copiedLabel = `${language.copied} (${clipboardSizeLabel(postBytes)})`
            if (postBytes > BOARD_POST_SAFE_BYTES) notifyWarning(`${copiedLabel} · ${language.copiedOverBoardLimit}`)
            else notifyInfo(copiedLabel)
            setStatusMessage(copiedLabel, 3000)
        } catch (error) {
            setStatusMessage('')
            notifyError(chatClipboardErrorMessage(error))
        } finally {
            copyingChat = false
        }
    }}>
        <CopyIcon size={20}/>
        {#if showNames}
            <span class="ml-1">{language.copy}</span>
        {/if}
    </button>    
{/if}
{#if idx > -1}
    <!-- Hidden from the button row by the input menu's toggle, it stays in the ☰ menu (showNames). -->
    {#if DBState.db.characters[view.characterIndex].ttsMode !== 'none' && (DBState.db.characters[view.characterIndex].ttsMode) && (showNames || !DBState.db.nodeOnlyHideMessageTtsButton)}
        <button class="flex items-center hover:text-primary transition-colors button-icon-tts" onclick={async () => {
            await sleep(1)
            return sayTTS(null, isOptimizedStreamingMessage ? rawStreamingText : message)
        }}>
            <Volume2Icon size={20}/>
            {#if showNames}
                <span class="ml-1">TTS</span>
            {/if}
        </button>
    {/if}
    <button class="flex items-center hover:text-red-400 transition-colors button-icon-remove" onclick={async () => {
        await sleep(1)
        rm()
    }}>
        <TrashIcon size={20}/>

        {#if showNames}
            <span class="ml-1">{language.remove}</span>
        {/if}
    </button>
{/if}
{/snippet}

{#snippet translationButton(showNames = false, withTranslate = true, withEdit = true)}
    {#if withTranslate && DBState.db.translator !== '' && !blankMessage && !isOptimizedStreamingMessage}
        <button
            class={"flex items-center transition-colors button-icon-translate " + (translationViewControlsDisabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer hover:text-primary') + (translated ? ' text-blue-400' : '')}
            class:translating={translating}
            disabled={translationViewControlsDisabled}
            onclick={async () => {
                await sleep(1)
                toggleTranslation()
            }}
        >
            <LanguagesIcon />
            {#if showNames}
                <!-- language.translate reads "코드 주소 번역하기" in Korean (another use upstream). -->
                <span class="ml-1">{language.messageTranslateMenu}</span>
            {/if}
        </button>
    {/if}
    {#if withEdit}
    {#if idx > -1 && !replyInProgress}
        <button
            class={"flex items-center transition-colors button-icon-edit " + (editMode ? 'text-blue-400 hover:text-primary' : originalEditControlDisabled ? 'opacity-50 cursor-not-allowed' : 'hover:text-primary')}
            disabled={originalEditControlDisabled}
            onclick={() => {
                toggleOriginalEdit()
            }}
        >
            <PencilIcon size={20}/>

            {#if showNames}
                <span class="ml-1">{language.edit}</span>
            {/if}
        </button>
    {/if}
    {/if}
{/snippet}

{#snippet rerolls()}
    {#if (rerollIcon || altGreeting) && role !== 'user'}
        {#if altGreeting}
            <!-- First message: ← counter → -->
            <button class="flex items-center shrink-0 hover:text-primary transition-colors button-icon-unreroll" onclick={async () => {
                await sleep(1)
                unReroll()
            }}>
                <ArrowLeft size={22}/>
            </button>
            {#if !DBState.db.hideMessagePageCount}
                <span class="flex items-center text-xs text-textcolor2 shrink overflow-hidden whitespace-nowrap min-w-0">{currentPage}/{totalPages}</span>
            {/if}
            <button class="flex items-center shrink-0 hover:text-primary transition-colors button-icon-reroll" onclick={async () => {
                await sleep(1)
                onReroll()
            }}>
                <ArrowRight size={22}/>
            </button>
        {:else if swipeOnly}
            <!-- Older replies: ← counter → browses the kept swipes; no regenerate -->
            <button class="flex items-center shrink-0 hover:text-primary transition-colors button-icon-unreroll" class:force-show={rerollIcon === 'force'} onclick={async () => {
                await sleep(1)
                unReroll()
            }}>
                <ArrowLeft size={22}/>
            </button>
            {#if !DBState.db.hideMessagePageCount}
                <span class="flex items-center text-xs text-textcolor2 shrink overflow-hidden whitespace-nowrap min-w-0" class:force-show={rerollIcon === 'force'}>{currentPage}/{totalPages}</span>
            {/if}
            <button class="relative flex items-center shrink-0 hover:text-primary transition-colors button-icon-swipe-next" class:force-show={rerollIcon === 'force'} class:new-page-arrow={unseenPage} class:new-page-short={unseenPage && unseenPageShort} title={unseenPage ? (unseenPageShort ? language.shortSwipeWaiting : language.newSwipeWaiting) : undefined} onclick={async () => {
                await sleep(1)
                onNextSwipe()
            }}>
                <ArrowRight size={22}/>
                {#if unseenPage}<span class="new-page-dot" aria-hidden="true"></span>{/if}
            </button>
        {:else}
            <!-- Normal messages: ← counter → ↻ -->
            <button class={'flex items-center shrink-0 transition-colors button-icon-unreroll ' + (chatBusy && totalPages <= 1 ? 'opacity-50' : 'hover:text-primary')} class:dyna-icon={rerollIcon === 'dynamic' || rerollIcon === 'force'} class:force-show={rerollIcon === 'force'} onclick={async () => {
                await sleep(1)
                if (totalPages <= 1) {
                    if (chatBusy) { notifyInfo(language.replyBusy); return }
                    if (!DBState.db.confirmReroll || await alertConfirm(language.noSwipesRerollConfirm)) onReroll()
                } else {
                    unReroll()
                }
            }}>
                <ArrowLeft size={22}/>
            </button>
            {#if !DBState.db.hideMessagePageCount}
                <span class="flex items-center text-xs text-textcolor2 shrink overflow-hidden whitespace-nowrap min-w-0" class:dyna-icon={rerollIcon === 'dynamic' || rerollIcon === 'force'} class:force-show={rerollIcon === 'force'}>{currentPage}/{totalPages}</span>
            {/if}
            <button class={'relative flex items-center shrink-0 transition-colors button-icon-reroll ' + (chatBusy && totalPages <= 1 ? 'opacity-50' : 'hover:text-primary')} class:dyna-icon={rerollIcon === 'dynamic' || rerollIcon === 'force'} class:force-show={rerollIcon === 'force'} class:new-page-arrow={unseenPage} class:new-page-short={unseenPage && unseenPageShort} title={unseenPage ? (unseenPageShort ? language.shortSwipeWaiting : language.newSwipeWaiting) : undefined} onclick={async () => {
                await sleep(1)
                if (totalPages <= 1) {
                    if (chatBusy) { notifyInfo(language.replyBusy); return }
                    if (!DBState.db.confirmReroll || await alertConfirm(language.noSwipesRerollConfirm)) onReroll()
                } else {
                    onNextSwipe()
                }
            }}>
                <ArrowRight size={22}/>
                {#if unseenPage}<span class="new-page-dot" aria-hidden="true"></span>{/if}
            </button>
            <button class={'flex items-center shrink-0 transition-colors button-icon-reroll ' + (chatBusy ? 'opacity-50' : 'hover:text-primary')} class:dyna-icon={rerollIcon === 'dynamic' || rerollIcon === 'force'} class:force-show={rerollIcon === 'force'} onclick={async () => {
                await sleep(1)
                if (chatBusy) { notifyInfo(language.replyBusy); return }
                if (!DBState.db.confirmReroll || await alertConfirm(language.rerollConfirm)) onReroll()
            }}>
                <RefreshCcwIcon size={20}/>
            </button>
        {/if}
    {/if}
{/snippet}

{#snippet minorIconButtonsBody(showNames:boolean)}
    {#if idx > -1}
    {#if DBState.db.nodeOnlyHideMessageTranslateButton}
        {@render translationButton(showNames, true, false)}
    {/if}
    {#if DBState.db.nodeOnlyHideMessageTtsButton && DBState.db.characters[view.characterIndex].ttsMode && DBState.db.characters[view.characterIndex].ttsMode !== 'none'}
        <!-- The 🔊 button the input menu's toggle took off the button row. -->
        <button class="flex items-center hover:text-primary transition-colors button-icon-tts" onclick={async () => {
            await sleep(1)
            return sayTTS(null, isOptimizedStreamingMessage ? rawStreamingText : message)
        }}>
            <Volume2Icon size={20}/>
            {#if showNames}
                <span class="ml-1">TTS</span>
            {/if}
        </button>
    {/if}
    {#if auxRetagButton && !placeholder}
        <!-- 🌙 Tag this reply's assets again (auxLorebookRun.ts). -->
        <button class="flex items-center hover:text-primary transition-colors button-icon-auxasset" disabled={auxRetagBusy} onclick={async () => {
            await sleep(1)
            retagAuxAssets()
        }}>
            <MoonIcon size={20}/>
            {#if showNames}
                <span class="ml-1">{auxRetagBusy ? language.auxAssetRetagging : language.auxAssetRetag}</span>
            {/if}
        </button>
    {/if}
    {#if showLogCaptureButton}
        <!-- ✂️ log image: first press marks the start, the next the end (the same message: just it). -->
        <button type="button" class="flex items-center hover:text-primary transition-colors button-icon-logcapture" title={logCaptureMenuLabel} aria-label={logCaptureMenuLabel} onclick={() => markLogCapture(idx, 'image')}>
            <span class="w-5 text-center text-[17px] leading-none" aria-hidden="true">{logCaptureGlyph}</span>
            {#if showNames}
                <span class="ml-1">{logCaptureMenuLabel}</span>
            {/if}
        </button>
        {#if !logCapturePicking}
            <!-- 📝 text log: a range picked the same way, copied as one post (logTextRender.ts). -->
            <button type="button" class="flex items-center hover:text-primary transition-colors button-icon-logcapture" title={language.logCapture.textMenuStart} aria-label={language.logCapture.textMenuStart} onclick={() => markLogCapture(idx, 'text')}>
                <span class="w-5 text-center text-[17px] leading-none" aria-hidden="true">📝</span>
                {#if showNames}
                    <span class="ml-1">{language.logCapture.textMenuStart}</span>
                {/if}
            </button>
        {/if}
    {/if}
    {#if DBState.db.enableBookmark}
        <button class="flex items-center hover:text-primary transition-colors button-icon-bookmark {isBookmarked ? 'text-yellow-400' : ''}" onclick={async () => {
            if (placeholder) return afterReroll()
            await sleep(1)
            toggleBookmark()
        }}>
            <BookmarkIcon size={20}/>
            {#if showNames}
                <span class="ml-1">{language.bookmark}</span>
            {/if}
        </button>
    {/if}

    {#if totalPages > 1 || showingOldReply(placeholder)}
        <button class={'flex items-center transition-colors ' + (chatBusy && !placeholder ? 'opacity-50' : 'hover:text-red-500')} onclick={async () => {
            if (placeholder) return removeOldReply(placeholder, true)
            const ownerId = view.character?.chaId
            const ownerChat = view.chat
            const target = ownerChat?.message[idx]
            const page = target?.swipeId ?? 0
            const pageData = target?.swipes?.[page]
            await sleep(1)
            if (chatBusy) { notifyInfo(language.replyBusy); return }
            if (!ownerId || !ownerChat || !target || pageData === undefined) return
            if(await alertConfirm(language.deleteRerollMessageConfirm)){
                if (view.character?.chaId !== ownerId) return
                const at = swipeIndexAfterConfirm(view.chat, ownerChat, target, page, pageData)
                if (at < 0) return
                onDeleteSwipe(at)
            }
        }}>
            <TrashIcon size={20}/>
            {#if showNames}
                <span class="ml-1">{language.deleteRerollMessage}</span>
            {/if}
        </button>
    {/if}

    <button class="flex items-center hover:text-primary transition-colors" onclick={async () => {
        if (placeholder) return afterReroll()
        const owner = DBState.db.characters[view.characterIndex]
        const targetChat = owner?.chats[view.chatIndex]
        const targetMessage = targetChat?.message[idx]
        if (!owner || !targetChat || !targetMessage) return
        await sleep(1)
        const currentOwner = DBState.db.characters[view.characterIndex]
        const currentChat = currentOwner?.chats[view.chatIndex]
        if (currentOwner?.chaId !== owner.chaId || !currentChat) return
        const at = messageIndexAfterConfirm(currentChat, targetChat, targetMessage)
        if (at < 0) return

        const folderId = folderForChatCopy(currentOwner, currentChat, at + 1, DBState.db.createFolderOnBranch, v4, copyFolderPersonaName(DBState.db, currentChat))
        
        const currentMessage = currentChat.message[at]
        // Branched while the chat streams: the branch itself is not being answered.
        const newChat = clearReplyInProgress($state.snapshot(currentChat))
        newChat.folderId = folderId
        newChat.name = createChatCopyName(newChat.name, 'Branch')
        newChat.id = v4()
        // CHAT-LIST-RECENT (2026-11-22): a branch is new now, regardless of its source.
        newChat.lastDate = Date.now()
        newChat.message = newChat.message.slice(0, at + 1)
        // Own message ids for the branch; drops summaries/bookmarks that point past the cut
        reissueMessageIds(newChat, currentChat.message.map(m => m.chatId))
        newChat.message.push({
            role: 'char',
            data: '{{specialcomment::branchedfrom::' + currentChat.id + '::' + currentChat.name + '::' + currentMessage.chatId + '::}}',
            isComment: true,
            disabled: true,
            chatId: v4(),
        })

        currentOwner.chats.unshift(newChat)
        changeChatTo(0)
    }}>
        <SplitIcon size={20}/>
        {#if showNames}
            <span class="ml-1">{language.branch}</span>
        {/if}
    </button>

    <button class="flex items-center hover:text-primary transition-colors" onclick={async () => {
        if (placeholder) return afterReroll()
        await sleep(1)
        const currentMessage = DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx]
        DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].disabled = !currentMessage.disabled
    }}>
        <PowerOff size={20}/>
        {#if showNames}
            <span class="ml-1">{language.disableMessage}</span>
        {/if}
    </button>

    <button class="flex items-center hover:text-primary transition-colors" onclick={async () => {
        if (placeholder) return afterReroll()
        await sleep(1)
        const currentMessage = DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx]
        DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].disabled = currentMessage.disabled === 'allBefore' ? false : 'allBefore'
    }}>
        <Scissors size={20}/>
        {#if showNames}
            <span class="ml-1">{language.disableAbove}</span>
        {/if}
    </button>
    {/if}
{/snippet}

{#snippet senderIcon(options:{rounded?:boolean,styleFix?:string} = {})}
    {#if !blankMessage && !$HideIconStore}
        {#if DBState.db.characters[view.characterIndex]?.chaId === "§playground"}
        <div data-log-avatar class="shadow-lg border-textcolor2 border flex justify-center items-center text-textcolor2" style={options?.styleFix ?? `height:${DBState.db.iconsize * 3.5 / 100}rem;width:${DBState.db.iconsize * 3.5 / 100}rem;min-width:${DBState.db.iconsize * 3.5 / 100}rem`}
            class:rounded-md={options?.rounded} class:rounded-full={options?.rounded}>
                {#if name === 'assistant'}
                    <BotIcon />
                {:else}
                    <UserIcon />
                {/if}
            </div>
        {:else if effectiveResolveSenderIcon}
            {#await effectiveSenderImage}
                <div data-log-avatar class="shadow-lg bg-textcolor2" style={options?.styleFix ??`height:${DBState.db.iconsize * 3.5 / 100}rem;width:${DBState.db.iconsize * 3.5 / 100}rem;min-width:${DBState.db.iconsize * 3.5 / 100}rem`}
                class:rounded-md={!options?.rounded} class:rounded-full={options?.rounded}></div>
            {:then m}
                {#if largePortrait && (!options?.rounded)}
                    <div data-log-avatar class="shadow-lg bg-textcolor2" style={m + (options?.styleFix ?? `height:${DBState.db.iconsize * 3.5 / 100 / 0.75}rem;width:${DBState.db.iconsize * 3.5 / 100}rem;min-width:${DBState.db.iconsize * 3.5 / 100}rem`)}
                    class:rounded-md={!options?.rounded} class:rounded-full={options?.rounded}></div>
                {:else}
                    <div data-log-avatar class="shadow-lg bg-textcolor2" style={m + (options?.styleFix ?? `height:${DBState.db.iconsize * 3.5 / 100}rem;width:${DBState.db.iconsize * 3.5 / 100}rem;min-width:${DBState.db.iconsize * 3.5 / 100}rem`)}
                    class:rounded-md={!options?.rounded} class:rounded-full={options?.rounded}></div>
                {/if}
            {/await}
        {:else}
            <div data-log-avatar class="shadow-lg bg-textcolor2" style={options?.styleFix ??`height:${DBState.db.iconsize * 3.5 / 100}rem;width:${DBState.db.iconsize * 3.5 / 100}rem;min-width:${DBState.db.iconsize * 3.5 / 100}rem`}
            class:rounded-md={!options?.rounded} class:rounded-full={options?.rounded}></div>
        {/if}
    {/if}
{/snippet}

{#snippet renderGuiHtmlPart(dom:HTMLElement)}
    {#if dom.tagName === 'IMG'}
        <img class={dom.getAttribute('class') ?? ''} alt="" style={dom.getAttribute('style') ?? ''} />
    {:else if dom.tagName === 'A'}
        <a target="_blank" rel="noreferrer" href={
            (dom.getAttribute('href') && dom.getAttribute('href').startsWith('https')) ? dom.getAttribute('href') : ''
        } class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </a>
    {:else if dom.tagName === 'SPAN'}
        <span class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </span>
    {:else if dom.tagName === 'DIV'}
        <div class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </div>
    {:else if dom.tagName === 'P'}
        <p class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </p>
    {:else if dom.tagName === 'H1'}
        <h1 class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </h1>
    {:else if dom.tagName === 'H2'}
        <h2 class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </h2>
    {:else if dom.tagName === 'H3'}
        <h3 class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </h3>
    {:else if dom.tagName === 'H4'}
        <h4 class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </h4>
    {:else if dom.tagName === 'H5'}
        <h5 class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </h5>
    {:else if dom.tagName === 'H6'}
        <h6 class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </h6>
    {:else if dom.tagName === 'UL'}
        <ul class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </ul>
    {:else if dom.tagName === 'OL'}
        <ol class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </ol>
    {:else if dom.tagName === 'LI'}
        <li class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </li>
    {:else if dom.tagName === 'TABLE'}
        <table class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </table>
    {:else if dom.tagName === 'TR'}
        <tr class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </tr>
    {:else if dom.tagName === 'TD'}
        <td class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </td>
    {:else if dom.tagName === 'TH'}
        <th class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </th>
    {:else if dom.tagName === 'HR'}
        <hr class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''} />
    {:else if dom.tagName === 'BR'}
        <br class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''} />
    {:else if dom.tagName === 'CODE'}
        <code class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </code>
    {:else if dom.tagName === 'PRE'}
        <pre class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </pre>
    {:else if dom.tagName === 'BLOCKQUOTE'}
        <blockquote class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </blockquote>
    {:else if dom.tagName === 'EM'}
        <em class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </em>
    {:else if dom.tagName === 'STRONG'}
        <strong class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </strong>
    {:else if dom.tagName === 'U'}
        <u class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </u>
    {:else if dom.tagName === 'DEL'}
        <del class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </del>
    {:else if dom.tagName === 'BUTTON'}
        <button class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </button>
    {:else if dom.tagName === 'RISUTEXTBOX'}
        {@render textBox()}
    {:else if dom.tagName === 'RISUICON'}
        {@render senderIcon()}
    {:else if dom.tagName === 'RISUBUTTONS'}
        {@render iconButtons()}
    {:else if dom.tagName === 'RISUGENINFO'}
        {@render genInfo()}
    {:else if dom.tagName === 'STYLE'}
        <svelte:element this={'style'}>
            {dom.innerHTML}
        </svelte:element>
    {:else}
        <div class={dom.getAttribute('class') ?? ''} style={dom.getAttribute('style') ?? ''}>
            {@render renderChilds(dom)}
        </div>
    {/if}

    
{/snippet}

{#snippet renderChilds(dom:HTMLElement)}
    {#each dom.childNodes as node}
        {#if node.nodeType === Node.TEXT_NODE}
            {node.textContent}
        {:else if node.nodeType === Node.ELEMENT_NODE}
            {@render renderGuiHtmlPart((node as HTMLElement))}
        {/if}
    {/each}
{/snippet}


{#if disabled === true}
<div class="w-full border-t-2 border-dashed border-blue-500" data-log-skip></div>
{/if}
{#if DBState.db.theme === ''}
<!-- NodeOnly Standard: 전용 외부 구조 -->
<div class="flex max-w-full justify-center risu-chat"
     bind:this={chatRoot}
     data-chat-index={idx}
     data-chat-id={DBState.db.characters?.[view.characterIndex]?.chats?.[view.chatIndex]?.message?.[idx]?.chatId ?? ''}
     data-log-mark={logCaptureMark ?? undefined}
     style={isLastMemory ? `border-top:${DBState.db.memoryLimitThickness}px solid rgba(98, 114, 164, 0.7);` : ''}
     onclickcapture={handleButtonTriggerWithin}
     onsubmitcapture={handleFormTriggerWithin}>
    <div class="text-textcolor grow max-w-full sm:px-4 py-4">
        {#if !blankMessage}
            {@const nodeOnlyWidthClass =
                DBState.db.nodeOnlyStandardChatWidth === 'full' ? 'max-w-full' :
                DBState.db.nodeOnlyStandardChatWidth === 'wide' ? 'max-w-6xl' :
                'max-w-3xl'}
            <div class="flex flex-col w-full min-w-0 {nodeOnlyWidthClass} mx-auto py-6 px-4 sm:px-8 bg-bgcolor sm:rounded-lg">
                <!-- Header: icon, then a column beside it as in the official layout
                     (the user's request, 2026-10-08): the name and the mirrored
                     actions along the icon's top edge, the model button under
                     them. The footer keeps its own actions for long messages. -->
                <div class="mb-4 flex items-start gap-3">
                    {@render senderIcon({rounded: DBState.db.roundIcons})}
                <div class="flex min-w-0 flex-1 flex-col">
                <div class="flex items-center gap-3">
                    {#if DBState.db.characters[view.characterIndex]?.chaId === "§playground" && DBState.db.characters[view.characterIndex]?.chats?.[view.chatIndex]?.message?.[idx]}
                        <span class="text-lg sm:text-xl text-textcolor flex items-center min-w-0">
                            <span>{DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role === 'char' ? 'Assistant' : 'User'}</span>
                            <button class="ml-2 text-textcolor2 hover:text-textcolor" onclick={() => {
                                DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role = DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role === 'char' ? 'user' : 'char'
                                ReloadChatPointer.update((v) => {
                                    v[idx] = (v[idx] ?? 0) + 1
                                    return v
                                })
                            }}><ArrowLeftRightIcon size="18" /></button>
                        </span>
                    {:else if !$HideIconStore}
                        <span class="text-lg sm:text-xl text-textcolor min-w-0 truncate">{name}</span>
                    {/if}
                    <div class="ml-auto min-w-0 text-textcolor2">
                        {@render iconButtons()}
                    </div>
                </div>
                <!-- geninfo above the text too, right under the header's buttons
                     as in the official layout (the user's request, 2026-10-07);
                     the footer keeps its own copy (nodeonly-standard.css,
                     .nodeonly-geninfo-top). -->
                <div class="nodeonly-geninfo-top">
                    {@render genInfo()}
                </div>
                </div>
                </div>
                <!-- Body: message text -->
                <div class="mb-3 leading-relaxed">
                    {@render textBox()}
                </div>
                <!-- Footer: geninfo + buttons -->
                <div class="flex flex-wrap items-center justify-between pt-2 border-t border-darkborderc border-opacity-30 text-textcolor2 gap-2" data-log-skip>
                    <div class="min-w-0">
                        {@render genInfo()}
                    </div>
                    <div class="w-full sm:w-auto ml-auto">
                        {@render iconButtons()}
                    </div>
                </div>
            </div>
        {:else if isComment}
            <!-- Comment messages (e.g. branch-point markers) are blankMessage,
                 but must still render their text and delete button. -->
            <div class="flex flex-col w-full min-w-0 max-w-3xl mx-auto px-4 sm:px-8">
                <div class="flexium items-center">
                    {@render iconButtons()}
                </div>
                {@render textBox()}
            </div>
        {/if}
    </div>
</div>
{:else}
<!-- 기존 테마: 공유 외부 구조 -->
<div class="flex max-w-full justify-center risu-chat"
     bind:this={chatRoot}
     data-chat-index={idx}
     data-chat-id={DBState.db.characters?.[view.characterIndex]?.chats?.[view.chatIndex]?.message?.[idx]?.chatId ?? ''}
     data-log-mark={logCaptureMark ?? undefined}
     style={isLastMemory ? `border-top:${DBState.db.memoryLimitThickness}px solid rgba(98, 114, 164, 0.7);` : ''}
     onclickcapture={handleButtonTriggerWithin}
     onsubmitcapture={handleFormTriggerWithin}>
    <div class="text-textcolor mt-1 ml-4 mr-4 mb-1 p-2 bg-transparent grow border-t-gray-900 border-opacity/30 border-transparent flexium items-start max-w-full" >
        {#if DBState.db.theme === 'mobilechat' && !blankMessage}
            <div class={role === 'user' ? "flex items-start w-full justify-end" : "flex items-start"}>
                {#if role !== 'user'}
                    {@render senderIcon({rounded: true})}
                {/if}
                <div
                    class="bg-gray-100 rounded-lg p-3 max-w-[70%] mx-2"
                    class:rounded-tl-none={role !== 'user'}
                    class:rounded-tr-none={role === 'user'}
                >
                    <p class="text-gray-800">{@render textBox()}</p>
                    {#if DBState.db.characters?.[view.characterIndex]?.chats?.[view.chatIndex]?.message?.[idx]?.time}
                        <span class="text-xs text-textcolor2 mt-1 block">
                            {new Intl.DateTimeFormat(undefined, {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                                month: '2-digit',
                                day: '2-digit',
                                hour12: false
                            }).format(DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].time)}
                        </span>
                    {/if}
                </div>
                {#if role === 'user'}
                    {@render senderIcon({rounded: true})}
                {/if}
            </div>
        {:else if DBState.db.theme === 'cardboard' && !blankMessage}
            <div class="w-full flex flex-col px-0 sm:px-4 py-4 relative">
                <div class="bg-linear-to-b from-gray-100 to-gray-200 rounded-lg shadow-lg border-gray-400 border p-4 flex flex-col">
                    <div class="flex gap-4 mt-2 flex-col sm:flex-row">
                        <div class="flex flex-col items-center">
                            <div class="sm:h-96 sm:w-72 sm:min-w-72 w-48 h-64">
                                {@render senderIcon({rounded: false, styleFix:'height:100%;width:100%;'})}
                            </div>
                            <h2 class="text-base font-bold text-gray-500 text-center mt-2 max-w-full text-ellipsis">{name}</h2>

                        </div>
                        {#if editMode}
                            <textarea class="grow h-138 sm:h-96 overflow-y-auto bg-transparent text-black p-2 mb-2 resize-none message-edit-area" bind:value={message}></textarea>
                        {:else}
                            <div class="grow h-138 sm:h-96 overflow-y-auto p-2 mb-2 sm:mb-0">
                                {@render textBox()}
                            </div>
                        {/if}
                    </div>
                </div>
                <div class="absolute bottom-0 right-0 bg-linear-to-b from-gray-200 to-gray-300 p-2 rounded-md border border-gray-400 text-gray-400" data-log-skip>
                    {@render iconButtons({applyTextColors: false})}
                </div>
            </div>
        {:else if DBState.db.theme === 'customHTML' && !blankMessage}
            {@render renderGuiHtmlPart(RenderGUIHtml(DBState.db.guiHTML))}
        {:else if DBState.db.theme === 'standardRisu' && !blankMessage}
            {@render senderIcon({rounded: DBState.db.roundIcons})}
            <span class="flex flex-col ml-4 w-full max-w-full min-w-0 text-black">
                <div class="flexium items-center chat-width">
                    {#if DBState.db.characters[view.characterIndex]?.chaId === "§playground" && !blankMessage && DBState.db.characters[view.characterIndex]?.chats?.[view.chatIndex]?.message?.[idx]}
                        <span class="chat-width text-xl border-darkborderc flex items-center text-textcolor">
                            <span>{DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role === 'char' ? 'Assistant' : 'User'}</span>
                            <button class="ml-2 text-textcolor2 hover:text-textcolor" onclick={() => {
                                DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role = DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role === 'char' ? 'user' : 'char'
                                ReloadChatPointer.update((v) => {
                                    v[idx] = (v[idx] ?? 0) + 1
                                    return v
                                })
                            }}><ArrowLeftRightIcon size="18" /></button>
                        </span>
                    {:else if !blankMessage && !$HideIconStore}
                        <div class="chat-width text-xl unmargin text-textcolor flex items-center">
                            <span>{name}</span>
                        </div>
                    {/if}
                    {@render iconButtons()}
                </div>
                {@render genInfo()}
                {@render textBox()}
            </span>
        {:else}
            {@render senderIcon({rounded: DBState.db.roundIcons})}
            <span class="flex flex-col ml-4 w-full max-w-full min-w-0 text-black">
                <div class="flexium items-center chat-width">
                    {#if DBState.db.characters[view.characterIndex]?.chaId === "§playground" && !blankMessage && DBState.db.characters[view.characterIndex]?.chats?.[view.chatIndex]?.message?.[idx]}
                        <span class="chat-width text-xl border-darkborderc flex items-center text-textcolor">
                            <span>{DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role === 'char' ? 'Assistant' : 'User'}</span>
                            <button class="ml-2 text-textcolor2 hover:text-textcolor" onclick={() => {
                                DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role = DBState.db.characters[view.characterIndex].chats[view.chatIndex].message[idx].role === 'char' ? 'user' : 'char'
                                ReloadChatPointer.update((v) => {
                                    v[idx] = (v[idx] ?? 0) + 1
                                    return v
                                })
                            }}><ArrowLeftRightIcon size="18" /></button>
                        </span>
                    {:else if !blankMessage && !$HideIconStore}
                        <div class="chat-width text-xl unmargin text-textcolor flex items-center">
                            <span>{name}</span>
                        </div>
                    {/if}
                    {@render iconButtons()}
                </div>
                {@render genInfo()}
                {@render textBox()}
            </span>
        {/if}
    </div>
</div>
{/if}

{#if disabled}
<div data-log-skip class={{
    "w-full border-t-2 border-dashed": true,
    "border-blue-500": disabled === true,
    "border-amber-500": disabled === 'allBefore',
}}></div>
{/if}
