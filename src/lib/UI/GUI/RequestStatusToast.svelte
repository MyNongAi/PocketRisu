<script lang="ts" module>
    /** Class on the sonner item that holds this card (see the styles below). */
    export const REQUEST_TOAST_CLASS = 'rs-toast'
</script>

<script lang="ts">
    // Body of a single request-status toast. Rendered as a sonner custom toast
    // (one per generationId). Subscribes to the shared store and reads its own
    // entry by id, so it re-renders live on each timer tick without the driver
    // re-issuing the toast. Final left-bar design — see
    // .agent/notes/request-status-toast-infra.md and the workspace mockup.
    //
    // Layout (left color bar = phase):
    //   row1: ●dot  phase(bold)  [kind chip]  elapsed ........ output N (right)
    //   row2: model · think N · tok/s   (dim detail; 0/empty hidden)
    //   row3+: cache/search/tool badges (future)
    import { onMount } from 'svelte'
    import { toast } from 'svelte-sonner'
    import { requestStatuses, isTerminalPhase, clearStatus, type RequestPhase, type RequestKind } from 'src/ts/status/requestStatus'
    import { language } from 'src/lang'
    import { ChevronDownIcon, ChevronRightIcon, MinusIcon, RotateCwIcon, XIcon } from '@lucide/svelte'
    import { DBState, selIdState } from 'src/ts/stores.svelte'
    import { openChatById } from 'src/ts/status/requestActions'
    import { stopRequestReply } from 'src/ts/status/requestStop'
    import { dismissRequestToast, minimizeRequest, staysUntilClosed, unminimizeRequest } from 'src/ts/status/requestStatusDock'

    let { id }: { id: string } = $props()

    const entry = $derived($requestStatuses.get(id))
    const rs = language.requestStatus

    // Live elapsed clock: tick while the entry is non-terminal.
    let now = $state(Date.now())
    onMount(() => {
        const t = setInterval(() => { now = Date.now() }, 200)
        return () => clearInterval(t)
    })

    const PHASE_LABEL: Record<RequestPhase, string> = {
        connecting: rs?.connecting ?? 'Connecting…',
        thinking:   rs?.thinking ?? 'Thinking…',
        responding: rs?.responding ?? 'Responding…',
        retrying:   rs?.retrying ?? 'Retrying…',
        stalled:    rs?.stalled ?? 'Stalled…',
        background: rs?.background ?? 'In background…',
        done:       rs?.done ?? 'Done',
        failed:     rs?.failed ?? 'Failed',
        aborted:    rs?.aborted ?? 'Cancelled',
    }
    const KIND_LABEL: Record<RequestKind, string> = {
        main:      rs?.kindMain ?? 'Main',
        translate: rs?.kindTranslate ?? 'Translate',
        memory:    rs?.kindMemory ?? 'Memory',
        emotion:   rs?.kindEmotion ?? 'Emotion',
        sub:       rs?.kindSub ?? 'Sub',
    }

    // Accent bar / phase text color by phase.
    function accentClass(phase: RequestPhase): string {
        if (phase === 'done') return 'rs-accent-success'
        if (phase === 'failed') return 'rs-accent-danger'
        if (phase === 'stalled' || phase === 'aborted') return 'rs-accent-muted'
        return 'rs-accent-primary'
    }
    // A memory (HypaV3) summary reads in red, told apart from the reply at a
    // glance (the user's request, 2026-10-29).
    function phaseColor(phase: RequestPhase, kind: RequestKind): string {
        if (phase === 'done') return 'text-success'
        if (phase === 'failed') return 'text-draculared'
        if (phase === 'stalled' || phase === 'aborted') return 'text-textcolor2'
        if (kind === 'memory') return 'text-draculared'
        return 'text-primary'
    }

    function fmt(n: number): string {
        if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
        return String(n)
    }
    function elapsedStr(e: NonNullable<typeof entry>): string {
        // Once terminal, freeze at the recorded end time (endStatus sets endedAt);
        // otherwise tick live. lastChunkAt is NOT used — non-streaming paths never
        // update it, which made completed elapsed read 0.
        const end = isTerminalPhase(e.phase) ? (e.endedAt ?? now) : now
        return ((Math.max(0, end - e.startedAt)) / 1000).toFixed(1) + 's'
    }

    // Right-side single number: output tokens once any arrive, else thinking.
    const right = $derived.by(() => {
        const e = entry
        if (!e) return null
        if (e.responseTokens > 0) return { label: rs?.outputTokens ?? 'out', value: fmt(e.responseTokens) }
        if (e.thinkingTokens > 0) return { label: rs?.thinkingTokensLabel ?? 'think', value: fmt(e.thinkingTokens) }
        return null
    })

    // Second-row detail: model · think (when both present) · tok/s. Empty parts dropped.
    const detail = $derived.by(() => {
        const e = entry
        if (!e) return ''
        const parts: string[] = [e.label]
        if (e.responseTokens > 0 && e.thinkingTokens > 0) parts.push(`${rs?.thinkingTokensLabel ?? 'think'} ${fmt(e.thinkingTokens)}`)
        if (e.tokPerSec > 0) parts.push(`${Math.round(e.tokPerSec)} ${rs?.tokensPerSec ?? 'tok/s'}`)
        return parts.join(' · ')
    })

    const spinning = $derived(entry ? !isTerminalPhase(entry.phase) && entry.phase !== 'stalled' : false)

    // "−" folds the toast into a round button (RequestStatusDock): spinning
    // while the reply is written, a check that opens its chat once it is
    // done (the user's request, 2026-10-17; it replaced closing with X).
    function minimize(): void {
        minimizeRequest(id)
        dismissRequestToast(id)
    }

    // Under it (the user's request, 2026-10-19): ">" for a reply written in
    // another chat opens that chat; on the chat it is written in (or for a
    // request of no chat) "×" closes the card, stopping a reply still being
    // written as the chat's own stop button does (requestStop.ts).
    const onItsChat = $derived.by(() => {
        if (!entry?.chatId) return false
        const character = DBState.db.characters?.[selIdState.selId]
        return character?.chats?.[character.chatPage]?.id === entry.chatId
    })
    // A reply written on another device cannot be stopped from here.
    const closeLabel = $derived(entry && !entry.remote && !isTerminalPhase(entry.phase) && entry.chatId ? (rs?.stopAndClose ?? 'Stop and close') : (rs?.close ?? 'Close'))

    function goToChat(): void {
        openChatById(entry?.chatId)
    }

    function close(): void {
        if (entry && !entry.remote && !isTerminalPhase(entry.phase)) stopRequestReply(id, entry.chatId)
        unminimizeRequest(id)
        dismissRequestToast(id)
        // A failure waits for this "×" (staysUntilClosed): nothing else clears it.
        if (entry && staysUntilClosed(entry)) clearStatus(id)
    }

    // REQUEST-ERROR-DETAILS (2026-12-02): an error runs to one line; "details"
    // shows all of it (the user's request: a long error was cut off at the
    // end). A finished card always has its "×" (beside ">" for another chat),
    // and a failure waits for it (staysUntilClosed).
    let detailsOpen = $state(false)
    const showsClose = $derived(!!entry && (!(entry.chatId && !onItsChat) || isTerminalPhase(entry.phase)))
</script>

{#if entry}
    <!-- sonner skips its default chrome for custom-component toasts
         (data-styled=false), so apply the app toast look + left accent bar. -->
    <div class="rs-card {accentClass(entry.phase)}">
        <div class="rs-body">
            <div class="rs-row1">
                <span class="rs-dot" class:rs-dot-success={entry.phase === 'done'}
                      class:rs-dot-danger={entry.phase === 'failed'}
                      class:rs-dot-muted={entry.phase === 'stalled' || entry.phase === 'aborted'}
                      class:rs-breathe={spinning}></span>

                {#if entry.phase === 'retrying'}
                    <RotateCwIcon size={14} class="text-primary rs-spin shrink-0" />
                {/if}

                <span class="rs-phase {phaseColor(entry.phase, entry.kind)}">{PHASE_LABEL[entry.phase]}</span>
                <span class="rs-chip" class:rs-chip-memory={entry.kind === 'memory'}>{KIND_LABEL[entry.kind]}</span>
                <span class="rs-elapsed">{elapsedStr(entry)}</span>

                {#if entry.retryAttempt}
                    <span class="rs-retry">#{entry.retryAttempt}</span>
                {/if}
                {#if right}
                    <span class="rs-actions">
                        <span class="rs-right">{right.label} <b>{right.value}</b></span>
                    </span>
                {/if}
            </div>

            {#if entry.error}
                {#if detailsOpen}
                    <!-- Scrolls and selects inside without swiping the card away. -->
                    <div class="rs-detail rs-error rs-error-full" role="presentation" onpointerdown={(event) => event.stopPropagation()}>{entry.error}</div>
                    <div class="rs-detail truncate">{entry.label}</div>
                {:else}
                    <div class="rs-detail rs-error truncate">{entry.error} · {entry.label}</div>
                {/if}
                <button class="rs-more" type="button" aria-expanded={detailsOpen} onclick={() => { detailsOpen = !detailsOpen }}>
                    {#if detailsOpen}
                        <ChevronDownIcon size={12} />{rs?.hideDetails ?? 'Less'}
                    {:else}
                        <ChevronRightIcon size={12} />{rs?.showDetails ?? 'Details'}
                    {/if}
                </button>
            {:else if detail}
                <div class="rs-detail truncate">{detail}</div>
            {/if}

            {#each entry.badges as badge (badge.key)}
                <div class="rs-badge-row"
                     class:rs-badge-success={badge.tone === 'success'}
                     class:rs-badge-warn={badge.tone === 'warn'}>
                    {badge.text}
                </div>
            {/each}
        </div>
        <div class="rs-side">
            <button class="rs-close" type="button" aria-label={rs?.minimize ?? 'Fold'} title={rs?.minimize ?? 'Fold'} onclick={minimize}><MinusIcon size={14} /></button>
            {#if entry.chatId && !onItsChat}
                <button class="rs-close" type="button" aria-label={rs?.openChat ?? 'Open the chat'} title={rs?.openChat ?? 'Open the chat'} onclick={goToChat}><ChevronRightIcon size={14} /></button>
            {/if}
            {#if showsClose}
                <button class="rs-close" type="button" aria-label={closeLabel} title={closeLabel} onclick={close}><XIcon size={14} /></button>
            {/if}
        </div>
    </div>
{/if}

<style>
    /* The card is as wide as its text (the user's request, 2026-10-17): on a
       phone sonner stretches the toast item across the screen, which left a
       wide blank card over the sidebar button. The item itself lets taps
       through; the card takes them (swipes still reach the item). */
    :global([data-sonner-toast].rs-toast) {
        pointer-events: none;
        display: flex;
        justify-content: flex-end;
    }
    :global([data-sonner-toast].rs-toast[data-x-position='center']) {
        justify-content: center;
    }
    :global([data-sonner-toast].rs-toast[data-x-position='left']) {
        justify-content: flex-start;
    }
    /* A hidden or leaving toast takes no taps either. */
    :global([data-sonner-toast].rs-toast:is([data-visible='false'], [data-removed='true'])) .rs-card {
        pointer-events: none;
    }
    .rs-card {
        display: flex;
        width: fit-content;
        max-width: min(100%, 22rem);
        pointer-events: auto;
        background: var(--risu-theme-darkbg);
        color: var(--risu-theme-textcolor);
        border: 1px solid var(--risu-theme-darkborderc);
        border-radius: 0.5rem;
        overflow: hidden;
        font-size: 0.875rem;
    }
    /* left accent bar via left border */
    .rs-card { border-left-width: 4px; }
    .rs-accent-primary { border-left-color: var(--risu-theme-primary); }
    .rs-accent-success { border-left-color: var(--risu-theme-success); }
    .rs-accent-danger  { border-left-color: var(--risu-theme-draculared); }
    .rs-accent-muted   { border-left-color: var(--risu-theme-textcolor2); }

    .rs-body { flex: 1; min-width: 0; padding: 10px 6px 10px 13px; }
    .rs-side { display: flex; flex-direction: column; gap: 2px; padding: 7px 7px 7px 0; flex-shrink: 0; }
    .rs-row1 { display: flex; align-items: center; gap: 8px; }

    .rs-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0;
        background: var(--risu-theme-primary); }
    .rs-dot-success { background: var(--risu-theme-success); }
    .rs-dot-danger  { background: var(--risu-theme-draculared); }
    .rs-dot-muted   { background: var(--risu-theme-textcolor2); }
    .rs-breathe { animation: rs-breathe 1.5s ease-in-out infinite; }
    @keyframes rs-breathe {
        0%,100% { transform: scale(.7); opacity: .5; }
        50% { transform: scale(1.15); opacity: 1; }
    }
    :global(.rs-spin) { animation: rs-spin 1s linear infinite; }
    @keyframes rs-spin { to { transform: rotate(360deg); } }

    .rs-phase { font-weight: 600; }
    .rs-chip {
        font-size: 11px; padding: 1px 7px; border-radius: 999px; flex-shrink: 0;
        background: var(--risu-theme-selected); color: var(--risu-theme-textcolor);
    }
    .rs-chip-memory { color: var(--risu-theme-draculared); font-weight: 600; }
    .rs-elapsed { font-size: 12px; color: var(--risu-theme-textcolor2); font-variant-numeric: tabular-nums; }
    .rs-retry { font-size: 12px; color: var(--risu-theme-textcolor2); }
    .rs-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; }
    .rs-right { font-size: 12px; color: var(--risu-theme-textcolor2); white-space: nowrap; }
    .rs-right b { color: var(--risu-theme-textcolor); font-weight: 600; font-variant-numeric: tabular-nums; }
    .rs-close { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 5px;
        color: var(--risu-theme-textcolor2); transition: color .15s ease, background .15s ease; }
    .rs-close:hover { color: var(--risu-theme-textcolor); background: var(--risu-theme-selected); }
    .rs-close:focus-visible { outline: 2px solid var(--risu-theme-primary); outline-offset: 1px; }

    .rs-detail { font-size: 12px; color: var(--risu-theme-textcolor2); margin-top: 3px; }
    .rs-error { color: var(--risu-theme-draculared); }
    .truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    /* The whole error: wrapped, scrolled when very long, selectable. */
    .rs-error-full {
        white-space: pre-wrap; overflow-wrap: anywhere;
        max-height: 40vh; overflow-y: auto;
        user-select: text; -webkit-user-select: text; cursor: text;
    }
    .rs-more { display: inline-flex; align-items: center; gap: 2px; margin-top: 4px;
        font-size: 12px; color: var(--risu-theme-textcolor2); }
    .rs-more:hover { color: var(--risu-theme-textcolor); }
    .rs-more:focus-visible { outline: 2px solid var(--risu-theme-primary); outline-offset: 1px; border-radius: 4px; }

    .rs-badge-row { font-size: 12px; color: var(--risu-theme-textcolor2); margin-top: 5px; }
    .rs-badge-success { color: #4ade80; }
    .rs-badge-warn { color: #facc15; }
</style>
