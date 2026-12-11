<script lang="ts">
    import type { character, Message, StreamingDisplayOptimizationMode } from 'src/ts/storage/database.svelte';
    import { hasBrowsableSwipes, hasUnseenSwipe, unseenSwipeIsShort } from 'src/ts/chatSwipes';
    import { echoedInputIndex, inputEchoKey } from 'src/ts/gui/inputEcho';
    import { getAllContexts, mount, onDestroy, setContext, tick, unmount } from 'svelte';
    import { getPaneView } from 'src/ts/chatPanes.svelte';
    import { get } from 'svelte/store';
    import Chat from './Chat.svelte';
    import { getCharImage } from 'src/ts/characters';
    import { createSimpleCharacter, DBState } from 'src/ts/stores.svelte';
    import { chatFoldedState, chatFoldedStateMessageIndex } from 'src/ts/globalApi.svelte';
    import { foldStartFor } from 'src/ts/chatFold.svelte';
    import { getChatAssetRenderWindow } from '../../ts/chatAssetWindow';
    import { roomChanged } from 'src/ts/gui/paneRedraw';
    import { isAtTail, isOwnScroll, lineKey, matchingLineIndex, revealScrollTop, shouldFollowTail, shouldRevealAddedMessage } from './chatViewport';
    import { chatGenKey, isChatGenerating } from 'src/ts/process/generationState';
    import { rerollPlaceholderPages, rerollPlaceholderShows, rerollPlaceholders, type RerollPlaceholder } from 'src/ts/gui/rerollPlaceholder';
    import { SWIPE_ROW_BUTTONS, buttonRows, rowAt, rowFromBottom } from 'src/ts/gui/swipeAnchor';
    import type { NewestReplyControls } from './floatingSwipe';
    import type { PendingSendEcho } from 'src/ts/gui/sendEcho';
    
    // The pane this list draws (chatPanes.svelte.ts). Messages are mounted
    // by hand below; they get this component's context so they know it too.
    const view = getPaneView();
    const getCurrentChatRoomId = () => view.chat?.id ?? null;

    let {
        messages,
        chatBusy = false,
        sendEcho = null,
        currentCharacter,
        onReroll,
        onNextSwipe = () => {},
        onPlaceholderSwipe = () => {},
        unReroll,
        onDeleteSwipe = () => {},
        currentUsername,
        userIcon,
        loadPages,
        userIconPortrait,
        hasNewUnreadMessage = $bindable(false),
        newestReplyControls = $bindable(null)
    }:{
        messages: Message[]
        /** The displayed chat is generating or preparing a reply. */
        chatBusy?: boolean
        /** Display-only composer send awaiting its real message. */
        sendEcho?: PendingSendEcho | null
        currentCharacter: character
        onReroll: () => void
        onNextSwipe?: (index?: number) => void
        onPlaceholderSwipe?: (chatId: string, step: -1 | 1, newHasText: boolean) => void
        unReroll: (index?: number) => void
        onDeleteSwipe?: (index?: number) => void
        currentUsername: string
        userIcon: string
        loadPages: number
        userIconPortrait?: boolean
        hasNewUnreadMessage?: boolean
        /** The newest reply's ‹ page › ↻ row, for its floating copy (floatingSwipe.ts). */
        newestReplyControls?: NewestReplyControls | null
    } = $props();

    let chatBody: HTMLDivElement;
    let hashes: Set<number> = new Set();
    type ChatInstance = {
        updateStreamingDisplay?: (state: {
            isOptimizedStreamingMessage: boolean
            isStreamingMessage?: boolean
            streamingOptimizationMode: StreamingDisplayOptimizationMode
            rawStreamingText: string
        }) => void
        updateRerollTarget?: (state: {
            rerollIcon: boolean|'dynamic'|'force'
            swipeOnly: boolean
            onNextSwipe: () => void
            onDeleteSwipe: (index?: number) => void
            unReroll: () => void
            currentPage: number
            totalPages: number
            unseenPage?: boolean
            unseenPageShort?: boolean
        }, busy: boolean) => void
    }
    let mountInstances: Map<number, ChatInstance> = new Map();

    //Non-cryptographic hash function to generate a unique hash for each message
    function hashCode(str:string):number {
        let hash = 0;
        for (let i = 0, len = str.length; i < len; i++) {
            let chr = str.charCodeAt(i);
            hash = (hash << 5) - hash + chr;
            hash |= 0; // Convert to 32bit integer
        }
        if(hash == 0){
            hash = 1; // Ensure hash is not zero
        }
        return hash;
    }

    // The newest reply gets the full reroll controls; an older reply with
    // swipes gets only the arrows (and swipe delete) to browse them.
    const rerollTargetState = (message: Message, isRerollTarget: boolean, index: number) => isRerollTarget || hasBrowsableSwipes(message) ? {
        rerollIcon: 'force' as const,
        swipeOnly: !isRerollTarget,
        onNextSwipe: () => onNextSwipe(index),
        onDeleteSwipe: (currentIndex?: number) => onDeleteSwipe(currentIndex ?? index),
        unReroll: () => unReroll(index),
        currentPage: (message.swipeId ?? 0) + 1,
        totalPages: message.swipes?.length ?? 1,
        unseenPage: hasUnseenSwipe(message),
        unseenPageShort: unseenSwipeIsShort(message),
    } : {
        rerollIcon: false as const,
        swipeOnly: false,
        onNextSwipe: () => {},
        onDeleteSwipe: () => {},
        unReroll: () => {},
        currentPage: 1,
        totalPages: 1,
        unseenPage: false,
        unseenPageShort: false,
    };

    // The reply being written while a held reroll copy is on its page
    // (gui/rerollPlaceholder.ts showingNew): browse-only, ← and → step to the
    // old pages; reroll and swipe delete wait for the reply to end.
    // The new reply of a reroll is a page of its own only once it has text
    // (the user's request, 2026-10-22): read when drawn and when an arrow is
    // pressed, as the reply streams in between.
    const newReplyHasText = (placeholder: RerollPlaceholder<any>) => {
        const at = currentCharacter?.chats?.[view.chatIndex]?.message?.[placeholder.index]
        return !!at && at.role === 'char' && !!at.data
    };
    const newReplyPageState = (placeholder: RerollPlaceholder<any>) => {
        const pages = rerollPlaceholderPages(placeholder, newReplyHasText(placeholder))
        return {
            rerollIcon: 'force' as const,
            swipeOnly: true,
            onNextSwipe: () => { onPlaceholderSwipe(placeholder.chatId, 1, newReplyHasText(placeholder)) },
            onDeleteSwipe: () => {},
            unReroll: () => { onPlaceholderSwipe(placeholder.chatId, -1, newReplyHasText(placeholder)) },
            currentPage: pages.current,
            totalPages: pages.total,
            unseenPage: false,
            unseenPageShort: false,
        }
    };

    /** The newest reply's ‹ page › ↻ row: what its floating copy does (floatingSwipe.ts). */
    const newestControls = (placeholder: RerollPlaceholder<any> | undefined, placeholderIndex: number, lastRealCharIdx: number): NewestReplyControls | null => {
        if (placeholder && placeholderIndex >= 0) {
            const pages = rerollPlaceholderPages(placeholder, newReplyHasText(placeholder))
            return {
                slot: placeholderIndex,
                currentPage: pages.current,
                totalPages: pages.total,
                prev: () => { onPlaceholderSwipe(placeholder.chatId, -1, newReplyHasText(placeholder)) },
                next: () => { onPlaceholderSwipe(placeholder.chatId, 1, newReplyHasText(placeholder)) },
                reroll: null,
            }
        }
        if (lastRealCharIdx < 0) return null
        const state = placeholder?.hold && placeholder.showingNew && lastRealCharIdx === placeholder.index
            ? newReplyPageState(placeholder)
            : rerollTargetState(messages[lastRealCharIdx], true, lastRealCharIdx)
        return {
            slot: lastRealCharIdx,
            currentPage: state.currentPage,
            totalPages: state.totalPages,
            prev: state.unReroll,
            next: state.onNextSwipe,
            reroll: state.swipeOnly ? null : onReroll,
        }
    };

    const updateChatBody = () => {
        if(!chatBody){
            return
        }

        let nextHash = 0;
        let currentHashes: Set<number> = new Set();
        let charImage: ReturnType<typeof getCharImage> | undefined
        let userImage: ReturnType<typeof getCharImage> | undefined
        const getSenderImage = (role: string) => {
            if(role === 'user'){
                userImage ??= getCharImage(userIcon, 'css')
                return userImage
            }
            charImage ??= getCharImage(currentCharacter.image, 'css')
            return charImage
        }
        const simpleChar = createSimpleCharacter(currentCharacter);
        let loadStart = messages.length - 1
        let loadEnd = messages.length - loadPages
        const currentChat = currentCharacter.chats?.[view.chatIndex]
        const configuredPerformanceMode = DBState.db.streamingDisplayOptimizationMode ?? 'off';
        const performanceMode = currentChat?.isStreaming
            ? currentChat.activeStreamingDisplayOptimizationMode ?? configuredPerformanceMode
            : configuredPerformanceMode
        const activeStreamingIndex = performanceMode !== 'off' && currentChat?.isStreaming
            ? messages.length - 1
            : -1
        const streamingReplyIndex = currentChat?.isStreaming ? messages.length - 1 : -1
        const assetRenderWindow = getChatAssetRenderWindow(
            messages,
            DBState.db.externalAssetRecentOutputs,
            currentChat?.firstMessageDisabled !== true,
        )

        // Find the last real (non-comment, non-disabled) char message index
        // Only show reroll if it's the actual last non-disabled message
        let lastRealCharIdx = -1;
        let lastNonDisabledIdx = -1;
        for (let i = messages.length - 1; i >= 0; i--) {
            if (!messages[i].isComment && !messages[i].disabled) {
                lastNonDisabledIdx = i;
                break;
            }
        }
        if (lastNonDisabledIdx >= 0 && messages[lastNonDisabledIdx].role === 'char') {
            lastRealCharIdx = lastNonDisabledIdx;
        }

        // The folded view belongs to the selected chat (the active pane), and
        // only to the chat it was made for: a stale index past a shorter
        // chat's end threw below.
        const foldStart = view.active ? foldStartFor(chatFoldedStateMessageIndex.index, chatFoldedState.data, currentChat?.id, messages.length) : -1
        if(foldStart !== -1){
            loadStart = foldStart
            loadEnd = Math.max(0, foldStart - loadPages)
        }


        // The old reply while it is rerolled (gui/rerollPlaceholder.ts): drawn
        // as the newest message, in place of the new reply's empty stream
        // start, until the new reply has text (a held one: until the reroll
        // ends). Only its swipe arrows act.
        const placeholder = currentChat?.id ? get(rerollPlaceholders).get(currentChat.id) : undefined
        const placeholderIndex = placeholder && rerollPlaceholderShows(messages, placeholder) ? placeholder.index : -1
        if (placeholder && placeholderIndex >= 0) {
            const placeholderChatId = placeholder.chatId
            // On the new reply's page before it has text: that page, still empty.
            const message = (placeholder.showingNew ? { ...placeholder.message, data: '' } : placeholder.message) as Message
            const echoIndex = echoedInputIndex(messages, Math.min(placeholderIndex, messages.length))
            const echoText = echoIndex >= 0 ? (messages[echoIndex].data ?? '') : ''
            const pages = rerollPlaceholderPages(placeholder, newReplyHasText(placeholder))
            const currentHash = hashCode(['reroll-placeholder', placeholderChatId, placeholderIndex, pages.current, pages.total, echoText, message.data].join('\u0000'))
            currentHashes.add(currentHash)
            if (!hashes.has(currentHash)) {
                const previous = chatBody.querySelector<HTMLElement>(`:scope > [data-chat-slot="${placeholderIndex}"]`)
                const previousHeight = previous?.offsetHeight ?? 0
                const b = document.createElement('div')
                b.setAttribute('x-hashed', currentHash.toString())
                b.dataset.chatSlot = placeholderIndex.toString()
                b.classList.add('chat-message-container')
                const hold = { rendered: false, release: () => {} }
                const browsable = pages.total > 1
                const inst = mount(Chat, {
                    target: b,
                    context: chatContexts,
                    props: {
                        message: message.data,
                        messageKey: '',
                        previousInput: echoText,
                        previousInputKey: echoIndex >= 0 ? inputEchoKey(messages[echoIndex], echoIndex) : '',
                        previousInputIndex: echoIndex,
                        isLastMemory: false,
                        idx: placeholderIndex,
                        totalLength: messages.length,
                        img: getSenderImage('char'),
                        loadSenderImage: () => getSenderImage('char'),
                        onReroll: () => {},
                        chatBusy,
                        rerollIcon: browsable ? 'force' : false,
                        swipeOnly: true,
                        onNextSwipe: () => { onPlaceholderSwipe(placeholderChatId, 1, newReplyHasText(placeholder)) },
                        unReroll: () => { onPlaceholderSwipe(placeholderChatId, -1, newReplyHasText(placeholder)) },
                        onDeleteSwipe: () => {},
                        currentPage: pages.current,
                        totalPages: pages.total,
                        character: simpleChar,
                        largePortrait: (currentCharacter as character).largePortrait ?? false,
                        messageGenerationInfo: message.generationInfo,
                        role: 'char',
                        name: currentCharacter.name,
                        isComment: false,
                        disabled: false,
                        resolveChatAssets: true,
                        resolveSenderIcon: true,
                        onBodyRendered: () => { hold.rendered = true; hold.release() },
                        placeholder: true,
                    },
                })
                mountInstances.set(currentHash, inst)
                chatBody.prepend(b)
                if (!hold.rendered) hold.release = holdHeight(b, previousHeight)
            }
            nextHash = currentHash
        }

        for(let i=loadStart ; i >= loadEnd; i--){
            if(i < 0) break; // Prevent out of bounds
            if(i === placeholderIndex) continue; // the empty stream start the old reply stands in for
            const message = messages[i];
            if(!message) continue;
            const messageLargePortrait = message.role === 'user' ? (userIconPortrait ?? false) : ((currentCharacter as character).largePortrait ?? false);
            const isRerollTarget = i === lastRealCharIdx;
            // The reply being written, on its page of a held reroll copy: the
            // copy's count, with arrows back to the old pages.
            const targetState = placeholder?.hold && placeholder.showingNew && i === placeholder.index
                ? newReplyPageState(placeholder)
                : rerollTargetState(message, isRerollTarget, i);
            const activeStreamingMessage = i === activeStreamingIndex && message.role === 'char';
            // The reply being written, whatever the display optimization.
            const streamingMessage = i === streamingReplyIndex && message.role === 'char';
            const resolveChatAssets = assetRenderWindow.messageIndices.has(i)
            const hashMessageData = activeStreamingMessage ? '' : message.data;
            // The input a reply answers is echoed under it, when the user typed it (not a
            // bot's request message); a changed input remounts the reply.
            const echoIndex = message.role === 'char' ? echoedInputIndex(messages, i) : -1;
            const echoText = echoIndex >= 0 ? (messages[echoIndex].data ?? '') : '';
            // A reload signal (an HTML button's trigger, reloadChat, v2UpdateChatAt)
            // is not part of the hash: the message re-renders in place
            // (Chat.svelte), as before upstream's "New chat loading"
            // (2025-06-07). Rebuilding it swapped the whole element under the
            // reader, and the browser's scroll anchoring then moved the view
            // by the size of the panel the button opened. The role is, since
            // a role switch (playground) needs the new sender.
            // A user message shows the persona's name and icon from when it was
            // mounted; they are part of its hash, so binding another persona to
            // the chat (or picking another one) redraws it (the user's report,
            // 2026-11-18: the old name stayed on the inputs).
            const senderKey = message.role === 'user' ? `${currentUsername}\u0000${userIcon}\u0000` : '';
            let hashd = senderKey + (echoIndex >= 0 ? echoText + '\u0000' : '') + hashMessageData + (message.chatId ?? '') + i.toString() + (message.role ?? '') + messageLargePortrait.toString() + message.disabled?.toString() + (message.swipeId ?? 0).toString() + (message.swipes?.length ?? 0).toString() + resolveChatAssets.toString();
            const currentHash = hashCode(hashd);
            currentHashes.add(currentHash);
            if(!hashes.has(currentHash)){
                // Streamed text changes the hash every chunk, so the streaming
                // message is remounted each time. Its replacement renders its
                // body asynchronously; hold the old height meanwhile so the
                // transcript never collapses under the reader for a frame.
                const previous = chatBody.querySelector<HTMLElement>(`:scope > [data-chat-slot="${i}"]`);
                const previousHeight = previous?.offsetHeight ?? 0;
                const b = document.createElement('div');
                b.setAttribute('x-hashed', currentHash.toString());
                b.dataset.chatSlot = i.toString();
                if (message.chatId) b.dataset.chatId = message.chatId;
                b.classList.add('chat-message-container');
                const hold = { rendered: false, release: () => {} };
                const inst = mount(Chat, {
                    target: b,
                    context: chatContexts,
                    props: {
                        message: message.data,
                        messageKey: inputEchoKey(message, i),
                        previousInput: echoText,
                        previousInputKey: echoIndex >= 0 ? inputEchoKey(messages[echoIndex], echoIndex) : '',
                        previousInputIndex: echoIndex,
                        isLastMemory: false,
                        idx: i,
                        totalLength: messages.length,
                        img: resolveChatAssets ? getSenderImage(message.role) : '',
                        loadSenderImage: () => getSenderImage(message.role),
                        onReroll: onReroll,
                        chatBusy,
                        unReroll: unReroll,
                        ...targetState,
                        character: simpleChar,
                        largePortrait: messageLargePortrait,
                        messageGenerationInfo: message.generationInfo,
                        role: message.role,
                        name: message.role === 'user' ? currentUsername : currentCharacter.name,
                        isComment: message.isComment ?? false,
                        disabled: message.disabled ?? false,
                        isOptimizedStreamingMessage: activeStreamingMessage,
                        isStreamingMessage: streamingMessage,
                        streamingOptimizationMode: performanceMode,
                        rawStreamingText: message.data,
                        resolveChatAssets,
                        resolveSenderIcon: resolveChatAssets,
                        onBodyRendered: () => { hold.rendered = true; hold.release(); },
                    },

                })
                mountInstances.set(currentHash, inst);
                const nextElement = nextHash === 0 ? null : chatBody.querySelector(`[x-hashed="${nextHash}"]`);
                if(nextElement){
                    chatBody.insertBefore(b, nextElement?.nextSibling);
                }
                else{
                    chatBody.prepend(b);
                }
                if (!hold.rendered) hold.release = holdHeight(b, previousHeight);
            }
            else{
                const inst = mountInstances.get(currentHash)
                inst?.updateStreamingDisplay?.({
                    isOptimizedStreamingMessage: activeStreamingMessage,
                    isStreamingMessage: streamingMessage,
                    streamingOptimizationMode: performanceMode,
                    rawStreamingText: message.data,
                })
                // A message that stopped being the reroll target must also drop its
                // swipe-delete control: onDeleteSwipe acts on the current last message.
                inst?.updateRerollTarget?.(targetState, chatBusy)
            }
            nextHash = currentHash;

        }

        //@ts-expect-error Set<T> requires type arg, and Set.difference needs 'esnext' lib (polyfilled by Core-js)
        const toRemove:Set = hashes.difference(currentHashes);
        toRemove.forEach((hash) => {
            const inst = mountInstances.get(hash);
            if(inst){
                unmount(inst);
                mountInstances.delete(hash);
            }
            const element = chatBody.querySelector(`[x-hashed="${hash}"]`);
            if(element){
                chatBody.removeChild(element);
            }
        });

        hashes = currentHashes;
        newestReplyControls = newestControls(placeholder, placeholderIndex, lastRealCharIdx);
    };

    onDestroy(() => {
        console.log('Unmounting Chats');
        hashes.clear();
        mountInstances.forEach((inst) => {
            unmount(inst);
        });
        mountInstances.clear();
    })

    // ── Viewport ─────────────────────────────────────────────────────────────
    // The scroller (DefaultChatScreen's .default-chat-screen) is top-origin:
    // scrollTop 0 is the oldest loaded message and the live tail is at the far
    // end. Text streaming into the newest reply therefore grows BELOW what the
    // reader is looking at and cannot move it, so nothing here has to put the
    // view back afterwards. (The upstream flex-col-reverse scroller measured
    // from the bottom: every streamed chunk, and every remount of the
    // streaming message, shifted the whole transcript under the reader.)
    //
    // The view scrolls by itself only when:
    // - a chat is opened: it starts at its tail, which stays pinned while
    //   bodies and images finish rendering, until the reader scrolls, taps or
    //   types;
    // - a message is added: if the reader was at the tail (or sent it), the
    //   view moves once to show where it starts, never past its first line;
    // - the reader is at the tail and the viewport or composer resizes (the
    //   mobile keyboard opening, a growing input), so the tail stays in view;
    // - "auto-scroll to new message" is on and the reader is at the tail.
    const getScroller = () => chatBody?.parentElement ?? null

    function checkIfAtBottom() {
        const sc = getScroller()
        return !sc || isAtTail(sc)
    }

    function scrollToTail() {
        const sc = getScroller()
        if (sc) sc.scrollTop = sc.scrollHeight
    }

    /** Toward the tail, but never past the newest message's first line. */
    function revealNewestMessage() {
        const sc = getScroller()
        if (!sc) return
        const newest = chatBody.firstElementChild as HTMLElement | null
        const newestTop = newest
            ? sc.scrollTop + newest.getBoundingClientRect().top - sc.getBoundingClientRect().top
            : sc.scrollHeight
        sc.scrollTop = revealScrollTop(sc, newestTop)
    }

    /** Keep a remounted message at its previous height until its body has
     *  rendered (the caller releases it then, Chat's onBodyRendered) or grown
     *  that tall, or 1.5 s at most. Waiting for the old height alone left a
     *  gap under a shorter swipe for the whole 1.5 s, and then the view
     *  jumped (the user's report, 2026-10-09). Returns the release. */
    function holdHeight(el: HTMLElement, height: number): () => void {
        if (height <= 0) return () => {}
        el.style.minHeight = `${height}px`
        // Not yet the place to read a line from (recordReaderAnchor).
        el.dataset.redrawing = ''
        let released = false
        const contentHeight = () => {
            let total = 0
            for (const child of Array.from(el.children)) total += (child as HTMLElement).offsetHeight
            return total
        }
        const release = () => {
            if (released) return
            released = true
            observer.disconnect()
            clearTimeout(timer)
            el.style.minHeight = ''
            delete el.dataset.redrawing
            // Settle the view now, before this frame is drawn: the transcript
            // observer would see the new height a frame later, and the text
            // being read showed displaced meanwhile.
            if (el.isConnected) followOrKeepReader(true)
        }
        const observer = new ResizeObserver(() => {
            if (contentHeight() >= height - 1) release()
        })
        for (const child of Array.from(el.children)) observer.observe(child)
        const timer = setTimeout(release, 1500)
        return release
    }

    let pinnedToTail = false
    // The "just opened" pin follows the tail while the chat first renders
    // (images and inlays arriving); after that a card's own animation (a
    // banner that grows and shrinks) must not drag the view along.
    const OPEN_PIN_MS = 3000
    let pinnedAt = 0

    /** A reply is being written into this chat right now. */
    function generatingHere(): boolean {
        const chat = currentCharacter?.chats?.[view.chatIndex]
        return !!chat?.isStreaming || isChatGenerating(chatGenKey(chat?.id))
    }

    /**
     * The reply being written is on screen: not behind a rerolled reply's old
     * page, the copy's or, once the copy goes, the message's own. Following
     * the tail for a reply out of sight moved the old page being read as the
     * reroll ended (the user's report, 2026-10-31).
     */
    function writingInView(): boolean {
        if (!generatingHere()) return false
        const chat = currentCharacter?.chats?.[view.chatIndex]
        const placeholder = chat?.id ? get(rerollPlaceholders).get(chat.id) : undefined
        if (placeholder) return !!placeholder.hold && !!placeholder.showingNew
        const newest = messages[messages.length - 1]
        return !(newest?.role === 'char' && (newest.swipes?.length ?? 0) > 1 && (newest.swipeId ?? 0) < newest.swipes.length - 1)
    }
    // The message at the top of the view and how far its top sits from the
    // view's top, as of the reader's last scroll. A message whose content
    // changes after it rendered (a late image inlay, a trigger from an HTML
    // button, a reroll pointer) is remounted; that, or anything above the
    // reader changing height, must not move what they are reading. Resize
    // observer callbacks run after layout and before the scroll events a
    // shift causes, so this is still the pre-change position when they do.
    // `line` is the element at the reader's line inside that message (a
    // paragraph, a panel): a card's header that grows, shrinks or animates
    // above it, in the same message, must not move it either. Anchored to
    // the message's top, an animated banner shook the text being read by
    // its full height change on every frame. When a re-render replaces it,
    // the line with the same text in the redrawn message stands in for it:
    // a rerolled reply's old page, drawn from a copy while the new one is
    // written, is drawn again from the message when it ends, with another
    // header, and anchored to the message's top the text being read jumped
    // (the user's report, 2026-10-31). The message's top is the last resort.
    type ReaderAnchor = { chatId: string | null, slot: string, offsetTop: number, roomId: string | null, line: HTMLElement | null, lineOffsetTop: number, lineText: string, lineInMessage: number }
    let readerAnchor: ReaderAnchor | null = null
    let readerAnchorFrame = 0
    // READER-ANCHOR-OWN-SCROLL (2026-12-07): where keepReaderAnchor last put
    // the view. Its own scroll event must not record the anchor again: that
    // ran on the next frame, after a pulsing panel in an earlier reply had
    // grown again but before the resize observer put the line back, so the
    // anchor took in that frame's growth and every other frame went
    // uncorrected. The text being read rose and fell with the panel by half
    // its growth (the user's report, 2026-12-07, "텍스트가 통통튀는").
    let ownScrollTop: number | null = null

    const GREETING_SLOT = 'greeting'

    // The greeting is drawn by DefaultChatScreen above this list, in the same
    // scroller. It must be an anchor too: anchored to the first message below
    // it instead, a greeting that grew (a CSS button opening a panel) pushed
    // itself up out of view by exactly the growth.
    function greetingElement(): HTMLElement | null {
        const element = getScroller()?.querySelector<HTMLElement>('.risu-chat[data-chat-index="-1"]') ?? null
        return element && !chatBody?.contains(element) ? element : null
    }

    function containerOf(anchor: ReaderAnchor): HTMLElement | null {
        if (anchor.slot === GREETING_SLOT) return greetingElement()
        if (anchor.chatId) {
            const byId = chatBody.querySelector<HTMLElement>(`:scope > [data-chat-id="${CSS.escape(anchor.chatId)}"]`)
            if (byId) return byId
        }
        return chatBody.querySelector<HTMLElement>(`:scope > [data-chat-slot="${anchor.slot}"]`)
    }

    /** The innermost element at the view's top edge inside `container`, skipping fixed and sticky ones. */
    function readingLine(container: HTMLElement, top: number): HTMLElement | null {
        let node = container
        for (let depth = 0; depth < 32; depth++) {
            let next: HTMLElement | null = null
            for (const child of Array.from(node.children) as HTMLElement[]) {
                const rect = child.getBoundingClientRect()
                if (rect.height === 0 || rect.bottom <= top) continue
                const position = getComputedStyle(child).position
                if (position === 'fixed' || position === 'sticky') continue
                next = child
                break
            }
            if (!next) break
            node = next
        }
        return node === container ? null : node
    }

    function recordReaderAnchor() {
        readerAnchorFrame = 0
        const sc = getScroller()
        if (!sc || !chatBody) return
        const top = sc.getBoundingClientRect().top
        let best: HTMLElement | null = null
        let bestTop = Infinity
        const greeting = greetingElement()
        const candidates = Array.from(chatBody.children).filter((child) => !(child as HTMLElement).hasAttribute('data-send-echo')) as HTMLElement[]
        if (greeting) candidates.push(greeting)
        for (const child of candidates) {
            const rect = child.getBoundingClientRect()
            if (rect.bottom <= top || rect.height === 0) continue
            if (rect.top < bestTop) {
                bestTop = rect.top
                best = child
            }
        }
        const slot = best && best === greeting ? GREETING_SLOT : best?.dataset.chatSlot
        // A message being redrawn has no lines yet: the last line read in
        // its slot stays the anchor, expected where it sat in the message and
        // found again once it is drawn (redrawnLine). Recorded now, the view
        // following the tail as a rerolled reply ended kept only the
        // message's top.
        if (best && best !== greeting && best.dataset.redrawing !== undefined && readerAnchor?.slot === slot && readerAnchor.lineText) {
            readerAnchor = {
                ...readerAnchor,
                chatId: best.dataset.chatId ?? null,
                offsetTop: bestTop - top,
                roomId: getCurrentChatRoomId(),
                lineOffsetTop: bestTop - top + readerAnchor.lineInMessage,
            }
            return
        }
        const line = best && slot ? readingLine(best, top) : null
        readerAnchor = best && slot
            ? {
                chatId: best === greeting ? null : best.dataset.chatId ?? null,
                slot,
                offsetTop: bestTop - top,
                roomId: getCurrentChatRoomId(),
                line,
                lineOffsetTop: line ? line.getBoundingClientRect().top - top : 0,
                lineText: line ? lineKey(line.textContent) : '',
                lineInMessage: line ? line.getBoundingClientRect().top - bestTop : 0,
            }
            : null
    }

    /** The reader's line in its message as redrawn (ReaderAnchor), or null. */
    function redrawnLine(anchor: ReaderAnchor): HTMLElement | null {
        if (!anchor.line || !anchor.lineText) return null
        const container = containerOf(anchor)
        if (!container) return null
        const containerTop = container.getBoundingClientRect().top
        const candidates = Array.from(container.querySelectorAll<HTMLElement>(anchor.line.tagName))
            .filter((element) => element.getClientRects().length > 0)
        const index = matchingLineIndex(
            candidates.map((element) => ({ text: lineKey(element.textContent), top: element.getBoundingClientRect().top - containerTop })),
            anchor.lineText,
            anchor.lineInMessage,
        )
        if (index === -1) return null
        anchor.line = candidates[index]
        return anchor.line
    }

    function scheduleReaderAnchor() {
        if (readerAnchorFrame) return
        readerAnchorFrame = requestAnimationFrame(recordReaderAnchor)
    }

    /** Put the reader's message back where it was; true if the view moved. */
    function keepReaderAnchor(): boolean {
        const anchor = readerAnchor
        const sc = getScroller()
        if (!anchor || !sc || anchor.roomId !== getCurrentChatRoomId()) return false
        // The reader's line while it is still on the page, then the same line
        // in its redrawn message; else the message's top.
        const line = anchor.line?.isConnected && anchor.line.getClientRects().length > 0 ? anchor.line : redrawnLine(anchor)
        const element = line ?? containerOf(anchor)
        if (!element) return false
        const delta = element.getBoundingClientRect().top - sc.getBoundingClientRect().top - (line ? anchor.lineOffsetTop : anchor.offsetTop)
        if (Math.abs(delta) <= 0.5) return false
        // When the transcript got shorter below the reader (a shorter swipe
        // of the last reply) the browser stops it at the tail, so the view
        // moves up and shows the new end. Blank space kept under the newest
        // message to hold the view still left a shorter swipe above the
        // screen on a phone (the user's report, 2026-10-13).
        const wanted = sc.scrollTop + delta
        sc.scrollTop = wanted
        // Stopped at an end, the line is not where the anchor says: the
        // scroll event records it again as before.
        ownScrollTop = Math.abs(sc.scrollTop - wanted) < 1 ? sc.scrollTop : null
        return true
    }
    // A swipe arrow (or ↻, an input version arrow) pressed: the row it sits
    // in stays where it was on screen while the message is redrawn with the
    // other text and its images load (swipeAnchor.ts; the user's report,
    // 2026-10-20). Kept to the reader's line instead, a longer swipe pushed
    // the bottom row off the screen and a shorter one at the tail pulled the
    // transcript down. It ends at the reader's next input, or after 4 s.
    type SwipeAnchor = { slot: string, chatId: string | null, fromBottom: number, offsetTop: number, roomId: string | null, until: number }
    let swipeAnchor: SwipeAnchor | null = null

    function rowTops(container: HTMLElement): number[] {
        return buttonRows(Array.from(container.querySelectorAll<HTMLElement>(SWIPE_ROW_BUTTONS))
            .filter((button) => button.getClientRects().length > 0)
            .map((button) => button.getBoundingClientRect().top))
    }

    function holdSwipeRow(event: MouseEvent) {
        const button = (event.target as Element | null)?.closest?.(SWIPE_ROW_BUTTONS)
        const container = button?.closest<HTMLElement>('.chat-message-container')
        const sc = getScroller()
        if (!button || !container || !sc || container.parentElement !== chatBody) return
        const top = button.getBoundingClientRect().top
        swipeAnchor = {
            slot: container.dataset.chatSlot ?? '',
            chatId: container.dataset.chatId ?? null,
            fromBottom: rowFromBottom(rowTops(container), top),
            offsetTop: top - sc.getBoundingClientRect().top,
            roomId: getCurrentChatRoomId(),
            until: performance.now() + 4000,
        }
    }

    /** Put the pressed row back where it was; false when no press is being kept. */
    function keepSwipeRow(): boolean {
        const anchor = swipeAnchor
        const sc = getScroller()
        if (!anchor || !sc) return false
        if (performance.now() > anchor.until || anchor.roomId !== getCurrentChatRoomId()) {
            swipeAnchor = null
            return false
        }
        const container = (anchor.chatId ? chatBody.querySelector<HTMLElement>(`:scope > [data-chat-id="${CSS.escape(anchor.chatId)}"]`) : null)
            ?? chatBody.querySelector<HTMLElement>(`:scope > [data-chat-slot="${anchor.slot}"]`)
        const top = container ? rowAt(rowTops(container), anchor.fromBottom) : null
        if (top === null) return false
        const delta = top - sc.getBoundingClientRect().top - anchor.offsetTop
        if (Math.abs(delta) > 0.5) sc.scrollTop = sc.scrollTop + delta
        return true
    }

    // Where the reader was at their last scroll. Growth does not scroll, so
    // until they scroll again this still says whether they were at the tail.
    let readerAtTail = true
    // Bumped by anything that takes the viewport over (the reader's own
    // input, a programmatic jump); scheduled tail moves from before it lapse.
    let viewportIntent = 0
    let pendingTailMove: 'tail' | 'reveal' | null = null

    function scheduleTailMove(kind: 'tail' | 'reveal') {
        if (pendingTailMove === 'tail') return
        const scheduled = pendingTailMove !== null
        pendingTailMove = kind
        if (scheduled) return
        const intent = viewportIntent
        void tick().then(() => requestAnimationFrame(() => {
            const move = pendingTailMove
            pendingTailMove = null
            if (intent !== viewportIntent) return
            if (move === 'tail') scrollToTail()
            else if (move === 'reveal') revealNewestMessage()
        }))
    }

    type ViewportAnchor = {
        element: HTMLElement
        offsetTop: number
        roomId: string | null
    }
    let viewportRestoreRevision = 0
    // SPLIT-PANE-ISOLATION (2026-11-25): coalesce redraws of this pane's messages
    // around one reader anchor. Chat instances inherit this context when mounted.
    let redrawAnchorPending = false
    setContext('pane-redraw-anchor', () => {
        if (redrawAnchorPending) return
        redrawAnchorPending = true
        const anchor = captureViewportAnchor()
        const revision = ++viewportRestoreRevision
        if (anchor) void restoreViewportAnchor(anchor, revision)
        void tick().then(() => { redrawAnchorPending = false })
    })
    const chatContexts = getAllContexts()

    /** First visible message, to keep in place while older pages mount above. */
    function captureViewportAnchor(): ViewportAnchor | null {
        const sc = getScroller()
        if (!sc) return null
        const scRect = sc.getBoundingClientRect()
        const candidates = Array.from(chatBody.querySelectorAll<HTMLElement>('[data-chat-index]'))
        const element = candidates
            .filter((candidate) => {
                const rect = candidate.getBoundingClientRect()
                return rect.bottom > scRect.top && rect.top < scRect.bottom
            })
            .sort((left, right) => left.getBoundingClientRect().top - right.getBoundingClientRect().top)[0]
        if (!element) return null
        return {
            element,
            offsetTop: element.getBoundingClientRect().top - scRect.top,
            roomId: getCurrentChatRoomId(),
        }
    }

    // Browsers with CSS scroll anchoring already keep it in place; then the
    // measured delta is 0. Without it (Safari), older pages pushed it down.
    async function restoreViewportAnchor(anchor: ViewportAnchor, revision: number) {
        await tick()
        requestAnimationFrame(() => {
            if (revision !== viewportRestoreRevision || !anchor.element.isConnected) return
            if (anchor.roomId !== getCurrentChatRoomId()) return
            const sc = getScroller()
            if (!sc) return
            const delta = anchor.element.getBoundingClientRect().top
                - sc.getBoundingClientRect().top
                - anchor.offsetTop
            if (Math.abs(delta) > 0.5) sc.scrollTop += delta
        })
    }

    export const scrollToLatestMessage = () => {
        if(!chatBody) return;
        hasNewUnreadMessage = false;
        viewportIntent++;
        scrollToTail();
    }

    /** Hand the viewport to a programmatic scroll (message jump, nav buttons). */
    export const releaseViewport = () => {
        pinnedToTail = false;
        viewportIntent++;
        viewportRestoreRevision++;
    }

    /**
     * Show a message from its start and make that the reader's place, before
     * it is redrawn (a floating swipe arrow, floatingSwipe.ts): kept to the
     * line read before, the redraw put the view back there.
     */
    export const showMessageStart = (slot: number) => {
        const sc = getScroller()
        const element = chatBody?.querySelector<HTMLElement>(`:scope > [data-chat-slot="${slot}"]`)
        if (!sc || !element) return
        releaseViewport()
        swipeAnchor = null
        sc.scrollTop += element.getBoundingClientRect().top - sc.getBoundingClientRect().top
        readerAtTail = isAtTail(sc)
        recordReaderAnchor()
    }

    /** After a size change: follow the tail if the reader asked for that, else keep their line. */
    function followOrKeepReader(onlyTranscriptResized: boolean) {
        const sc = getScroller()
        if (!sc) return
        if (pinnedToTail && performance.now() - pinnedAt > OPEN_PIN_MS) pinnedToTail = false
        const follow = shouldFollowTail({
            pinnedToTail,
            readerAtTail,
            onlyTranscriptResized,
            // Auto-scroll follows a reply as it is written. Once it is
            // done, a reader at the tail keeps their line: following the
            // tail then made an animated panel in the reply shake the
            // text up and down.
            autoScroll: DBState.db.autoScrollToNewMessage && writingInView(),
        })
        if (follow) {
            scrollToTail()
        } else {
            if (pendingTailMove === null && !keepSwipeRow()) keepReaderAnchor()
            readerAtTail = isAtTail(sc)
        }
    }

    $effect(() => {
        const sc = getScroller()
        if (!sc) return
        const onReaderInput = () => {
            pinnedToTail = false
            swipeAnchor = null
            viewportIntent++
        }
        const onScroll = () => {
            readerAtTail = isAtTail(sc)
            const own = isOwnScroll(ownScrollTop, sc.scrollTop)
            ownScrollTop = null
            if (!own) scheduleReaderAnchor()
        }
        let viewportHeight = sc.clientHeight
        const observer = new ResizeObserver((entries) => {
            const viewportResized = sc.clientHeight !== viewportHeight
            viewportHeight = sc.clientHeight
            // The transcript itself (streamed text, a remount settling, the
            // greeting re-rendering or opening a panel) only drags the view
            // along when the reader asked for that.
            const greeting = greetingElement()
            followOrKeepReader(!viewportResized && entries.every((entry) => entry.target === chatBody || entry.target === greeting))
        })
        const observeChildren = () => {
            observer.disconnect()
            observer.observe(sc)
            for (const child of Array.from(sc.children)) observer.observe(child)
        }
        observeChildren()
        const children = new MutationObserver(observeChildren)
        children.observe(sc, { childList: true })
        const inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
        sc.addEventListener('scroll', onScroll, { passive: true })
        for (const type of inputEvents) sc.addEventListener(type, onReaderInput, { passive: true })
        // After the press's pointerdown (reader input) has cleared an older one.
        chatBody.addEventListener('click', holdSwipeRow, true)
        recordReaderAnchor()
        return () => {
            if (readerAnchorFrame) cancelAnimationFrame(readerAnchorFrame)
            readerAnchorFrame = 0
            observer.disconnect()
            children.disconnect()
            sc.removeEventListener('scroll', onScroll)
            for (const type of inputEvents) sc.removeEventListener(type, onReaderInput)
            chatBody.removeEventListener('click', holdSwipeRow, true)
        }
    })

    let previousLength = 0;
    let previousLoadPages = 0;
    let previousChatRoomId: string | null = null;

    let previousEchoSendId: string | null = null
    $effect.pre(() => {
        const sendId = sendEcho?.sendId ?? null
        if (sendId === previousEchoSendId) return
        previousEchoSendId = sendId
        // Capture this before Svelte inserts/removes the tail item. Its size
        // change can make a scroll event report that the reader is no longer
        // at the tail before the resize observer gets to follow it.
        if (!checkIfAtBottom()) return
        // A reader at the tail follows the echo in: the resize observer would
        // otherwise keep their line and undo the move, leaving the echo under
        // the composer. The real message's arrival ends this pin (`added`).
        if (sendId) {
            pinnedToTail = true
            pinnedAt = performance.now()
        }
        scheduleTailMove('tail')
    })

    $effect(() => {
        // Message bodies gate redraw pointers themselves; list updates track actual chat data.
        void $rerollPlaceholders; // and the old reply shown while it is rerolled
        const currentChatRoomId = getCurrentChatRoomId();
        const isSameChat = !roomChanged(previousChatRoomId, currentChatRoomId);
        const added = isSameChat && messages.length > previousLength;
        const olderPagesMounted = isSameChat && loadPages > previousLoadPages;
        const wasAtTail = checkIfAtBottom();
        const anchor = olderPagesMounted && !pinnedToTail && pendingTailMove === null
            ? captureViewportAnchor()
            : null
        const restoreRevision = ++viewportRestoreRevision
        updateChatBody()
        if (anchor) void restoreViewportAnchor(anchor, restoreRevision)

        if (!isSameChat) {
            pinnedToTail = true
            pinnedAt = performance.now()
            scheduleTailMove('tail')
        } else if (added) {
            // The first new message ends the "just opened" pin however it
            // was sent (tap, Enter, a plugin or another device); from here the
            // reply streams in below without dragging the view.
            pinnedToTail = false
            const lastMsg = messages[messages.length - 1];
            const reveal = shouldRevealAddedMessage({
                wasAtTail,
                role: lastMsg?.role,
                autoScroll: DBState.db.autoScrollToNewMessage,
                alwaysScroll: DBState.db.alwaysScrollToNewMessage,
            })
            if (reveal) {
                scheduleTailMove('reveal')
            } else if (lastMsg?.role === 'char' && DBState.db.autoScrollToNewMessage) {
                hasNewUnreadMessage = true;
            }
        }
        if (currentChatRoomId !== null) {
            previousLength = messages.length;
            previousLoadPages = loadPages;
            previousChatRoomId = currentChatRoomId;
        }
    })

</script>

<div class="flex flex-col-reverse" bind:this={chatBody}>
    {#if sendEcho}
        <!-- Order puts this after the newest manually mounted message in the
             reversed flex column, without giving it a message slot. -->
        <div class="order-first w-full flex justify-end px-6 py-2 text-textcolor" data-log-skip data-send-echo aria-live="polite">
            <div class="max-w-[85%] min-w-0 rounded-lg border border-darkborderc bg-darkbg/80 px-3 py-2 opacity-60">
                <div class="whitespace-pre-wrap wrap-break-word">{sendEcho.text}</div>
                <div class="mt-1 flex items-center gap-1.5 text-xs text-textcolor2">
                    <span class="inline-block size-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true"></span>
                    보내는 중
                </div>
            </div>
        </div>
    {/if}
</div>
