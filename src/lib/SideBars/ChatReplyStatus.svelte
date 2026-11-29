<!-- REPLY-STATUS-OUTCOME: the chat list's mark tells a failed reply from a finished one. -->
<script lang="ts">
    // A chat row's reply status: the composer's spinner while a reply
    // for this chat runs, foreground, on the server or on another device, then
    // a check until the chat is opened again. The chat on screen shows its check only briefly.
    import { chatGenKey, generationStates } from 'src/ts/process/generationState'
    import { clearFinishedReply, finishedReplies } from 'src/ts/gui/chatReplyStatus'
    import { remoteGenerations } from 'src/ts/sync/remoteActivity'
    import { requestStatuses, STALL_THRESHOLD_MS } from 'src/ts/status/requestStatus'
    import { replyIndicator } from 'src/ts/gui/replyIndicator'
    import { resendFromChatList } from 'src/ts/process/chatListResend'
    import type { Chat, character } from 'src/ts/storage/database.svelte'

    interface Props {
        chatId: string | undefined
        chat: Chat
        owner: character
        onOpen: () => void
        current: boolean
        /** A reroll's new reply waits on a later page here (the arrow's dot, chatSwipes.ts). */
        unseen?: boolean
    }
    let { chatId, chat, owner, onOpen, current, unseen = false }: Props = $props()

    const generation = $derived(chatId ? $generationStates.get(chatGenKey(chatId)) : undefined)
    let classicReceiving = $state(false)
    $effect(() => {
        // Only a request in flight reads the chat's last message, so idle rows track nothing.
        if (generation?.stage !== 3) {
            classicReceiving = false
            return
        }
        const last = chat.message?.at(-1)
        const text = last?.role === 'char' &&
            last.generationInfo?.generationId === generation.generationId ? last.data : ''
        classicReceiving = !!text
        if (!text) return
        const timer = setTimeout(() => { classicReceiving = false }, STALL_THRESHOLD_MS)
        return () => clearTimeout(timer)
    })
    const mainPhase = $derived.by(() => {
        if (!chatId || !generation) return undefined
        const entries = [...$requestStatuses.values()].filter(entry =>
            entry.chatId === chatId && entry.kind === 'main' && !entry.remote && entry.id === generation.generationId)
        const phase = entries.at(-1)?.phase
        if (phase) return phase
        // Classic streaming has no request card. Its own reply text is the chunk signal.
        return classicReceiving ? 'responding' : undefined
    })
    const indicator = $derived(replyIndicator(generation, mainPhase, chatId ? $remoteGenerations.get(chatId)?.phase : undefined))
    const running = $derived(indicator !== null)
    const outcome = $derived(!running && chatId ? $finishedReplies.get(chatId) : undefined)
    const indicatorTitle = $derived(indicator === 'memory' ? '장기기억 요약 중' : indicator === 'responding' ? '응답 받는 중' : '응답 대기 중')

    // Inside the row's own button, so a span with the button role (as the row's other icons).
    async function resend(event: Event) {
        event.stopPropagation()
        event.preventDefault()
        if (!chatId) return
        const result = await resendFromChatList(owner, chatId)
        if (result === 'open') onOpen()
    }

    // Opening the chat clears its check.
    // svelte-ignore state_referenced_locally
    let wasCurrent = current
    $effect(() => {
        if (current && !wasCurrent) clearFinishedReply(chatId)
        wasCurrent = current
    })

    // The chat on screen saw its reply arrive: its check goes after a moment,
    // or once the app is back in front (the user's report, 2026-10-21: it
    // stayed until the chat was left and opened again). A reroll whose new
    // reply waits on a later page keeps it until that page is turned to, and
    // then it goes at once (the user's request, the same day).
    const SEEN_AFTER_MS = 2000
    let waitedForPage = false
    $effect(() => {
        if (!current || !outcome) return
        if (unseen) {
            waitedForPage = true
            return
        }
        if (waitedForPage) {
            waitedForPage = false
            clearFinishedReply(chatId)
            return
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        const settle = () => {
            clearTimeout(timer)
            if (document.visibilityState === 'visible') timer = setTimeout(() => clearFinishedReply(chatId), SEEN_AFTER_MS)
        }
        settle()
        document.addEventListener('visibilitychange', settle)
        return () => {
            clearTimeout(timer)
            document.removeEventListener('visibilitychange', settle)
        }
    })
</script>

{#if indicator}
    <span class="reply-spinner mr-1.5 shrink-0" class:waiting={indicator === 'waiting'} class:memory={indicator === 'memory'} role="status" title={indicatorTitle} aria-label={indicatorTitle}></span>
{:else if outcome === 'done'}
    <span class="mr-1 shrink-0 text-sm leading-none" role="status" title="응답 도착" aria-label="응답 도착">✅</span>
{:else if outcome === 'failed'}
    <span role="button" tabindex="0" class="mr-1 shrink-0 text-sm leading-none cursor-pointer" title="다시 요청" aria-label="다시 요청" onclick={resend} onkeydown={(event) => { if (event.key === 'Enter' || event.key === ' ') void resend(event) }}>⚠️</span>
{/if}

<style>
    .reply-spinner {
        display: inline-block;
        width: 0.9rem;
        height: 0.9rem;
        border-radius: 50%;
        border: 0.2rem solid rgba(0, 0, 0, 0);
        border-top-color: #34d399;
        border-left-color: #34d399;
        animation: reply-spin 1s linear infinite;
    }
    .reply-spinner.waiting { border-top-color: #facc15; border-left-color: #facc15; }
    .reply-spinner.memory { border-top-color: #f87171; border-left-color: #f87171; }
    @keyframes reply-spin {
        to { transform: rotate(360deg); }
    }
</style>
