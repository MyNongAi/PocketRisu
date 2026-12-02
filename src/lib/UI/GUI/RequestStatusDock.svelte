<script lang="ts">
    // Round buttons for the request-status toasts folded with "−"
    // (src/ts/status/requestStatusDock.ts). Spinning while the reply is being
    // written: a tap opens the toast again. A check once it is done: a tap
    // opens the chat it was written in. A failure's ❗ stays and opens its
    // toast again; only that toast's "×" clears it (staysUntilClosed).
    import { toast } from 'svelte-sonner'
    import { untrack } from 'svelte'
    import { get } from 'svelte/store'
    import { requestStatuses, clearStatus } from 'src/ts/status/requestStatus'
    import { dockState, minimizedRequests, requestToastDismissed, requestToastShown, unminimizeRequest } from 'src/ts/status/requestStatusDock'
    import { DBState, MobileGUI, selIdState } from 'src/ts/stores.svelte'
    import { dockPaneFor, paneToastBoxes, paneToasterFor } from 'src/ts/status/requestToastPane'
    import { openChatById } from 'src/ts/status/requestActions'
    import { language } from 'src/lang'
    import { DownloadIcon } from '@lucide/svelte'
    import { importDockPill, restoreImportDock } from 'src/ts/importDock'
    import RequestStatusToast, { REQUEST_TOAST_CLASS } from './RequestStatusToast.svelte'

    const items = $derived($minimizedRequests
        .map((id) => ({ id, entry: $requestStatuses.get(id) }))
        .filter((item): item is { id: string, entry: NonNullable<typeof item.entry> } => !!item.entry))
    const dockPlaces = ['window', 'main', 'side'] as const

    const currentChatId = $derived.by(() => {
        const character = DBState.db.characters?.[selIdState.selId]
        return character?.chats?.[character.chatPage]?.id ?? null
    })

    // Reaching the chat another way also answers its check. Only moving to
    // that chat does: a reply done in the chat on screen keeps its check for
    // the usual retention (RequestStatusToaster, the user's request,
    // 2026-11-18).
    let chatOnScreen: string | null | undefined = undefined
    $effect(() => {
        const here = currentChatId
        if (here === chatOnScreen) return
        chatOnScreen = here
        untrack(() => {
            for (const { id, entry } of items) {
                if (here && entry.chatId === here && dockState(entry) === 'done') close(id)
            }
        })
    })

    function close(id: string): void {
        unminimizeRequest(id)
        clearStatus(id)
    }

    function expand(id: string): void {
        unminimizeRequest(id)
        requestToastShown(id)
        toast.custom(RequestStatusToast, {
            id: `req:${id}`,
            // Over the pane of its chat while split (requestToastPane.ts).
            toasterId: paneToasterFor(get(requestStatuses).get(id)?.chatId),
            class: REQUEST_TOAST_CLASS,
            duration: Number.POSITIVE_INFINITY,
            componentProps: { id },
            // A swipe folds it again (requestStatusDock.ts).
            onDismiss: () => requestToastDismissed(id),
        })
    }

    function openChat(id: string, chatId: string | undefined): void {
        close(id)
        openChatById(chatId)
    }

    // Read when drawn: the dock mounts before the saved language is applied.
    const rs = () => language.requestStatus
</script>

{#each dockPlaces as place (place)}
    {@const box = place === 'window' ? undefined : $paneToastBoxes[place]}
    {@const placedItems = items.filter(({ entry }) => (dockPaneFor(entry.chatId, $paneToastBoxes) ?? 'window') === place)}
    {#if placedItems.length > 0 || (place === 'window' && $importDockPill.count > 0)}
    <div class="request-dock" role="group" aria-label={rs()?.dockLabel ?? 'Folded requests'}
        style:top={box ? `calc(env(safe-area-inset-top, 0px) + ${box.top}px + 3.5rem)` : undefined}
        style:right={box ? `${box.right + 8}px` : undefined}>
        {#if place === 'window' && $importDockPill.count > 0}
            <!-- Folded downloads (ImportProgressToaster): a tap shows their cards again. -->
            <button type="button" class="request-dock-button request-dock-import" class:request-dock-failed={$importDockPill.failed} title={language.importProgressShow} aria-label={`${language.importProgressShow} (${$importDockPill.count})`} onclick={restoreImportDock}>
                <DownloadIcon size={15} class={$importDockPill.failed ? 'text-red-500' : 'animate-pulse text-primary'} />
                <span class="request-dock-import-progress">{$importDockPill.progress === null ? '…' : `${$importDockPill.progress}%`}</span>
                {#if $importDockPill.count > 1}<span class="request-dock-count">{$importDockPill.count}</span>{/if}
            </button>
        {/if}
        {#each placedItems as { id, entry } (id)}
            {@const state = dockState(entry)}
            {#if state === 'running'}
                <button type="button" class="request-dock-button" title={rs()?.dockExpand ?? 'Show the request'} aria-label={rs()?.dockExpand ?? 'Show the request'} onclick={() => expand(id)}>
                    <span class="request-dock-spinner" aria-hidden="true"></span>
                </button>
            {:else if state === 'done'}
                <button type="button" class="request-dock-button request-dock-done" title={rs()?.dockOpenChat ?? 'Open the chat'} aria-label={rs()?.dockOpenChat ?? 'Open the chat'} onclick={() => openChat(id, entry.chatId)}>
                    <span aria-hidden="true">✅</span>
                </button>
            {:else}
                <button type="button" class="request-dock-button request-dock-failed" title={rs()?.failed ?? 'Failed'} aria-label={rs()?.failed ?? 'Failed'} onclick={() => expand(id)}>
                    <span aria-hidden="true">❗</span>
                </button>
            {/if}
        {/each}
    </div>
    {/if}
{/each}

<style>
    .request-dock {
        position: fixed;
        top: calc(env(safe-area-inset-top, 0px) + 3.5rem);
        right: 0.5rem;
        z-index: 60;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }
    .request-dock-button {
        display: grid;
        place-items: center;
        width: 2.5rem;
        height: 2.5rem;
        border-radius: 999px;
        background: var(--risu-theme-darkbg);
        border: 1px solid var(--risu-theme-darkborderc);
        box-shadow: 0 4px 12px rgb(0 0 0 / 0.35);
        font-size: 1.1rem;
        line-height: 1;
        transition: border-color .15s ease, transform .15s ease;
    }
    .request-dock-button:hover { border-color: var(--risu-theme-primary); }
    .request-dock-button:active { transform: scale(0.94); }
    .request-dock-button:focus-visible { outline: 2px solid var(--risu-theme-primary); outline-offset: 2px; }
    .request-dock-done { border-color: var(--risu-theme-success); }
    .request-dock-import { position: relative; display: flex; flex-direction: column; gap: 0; }
    .request-dock-import-progress { font-size: 0.6rem; line-height: 1; color: var(--risu-theme-textcolor2); }
    .request-dock-count {
        position: absolute;
        top: -0.3rem;
        right: -0.3rem;
        min-width: 1.1rem;
        height: 1.1rem;
        padding: 0 0.25rem;
        border-radius: 999px;
        background: var(--risu-theme-primary);
        color: white;
        font-size: 0.65rem;
        line-height: 1.1rem;
        text-align: center;
    }
    .request-dock-failed { border-color: var(--risu-theme-draculared); }
    .request-dock-spinner {
        width: 1.25rem;
        height: 1.25rem;
        border-radius: 999px;
        border: 2.5px solid var(--risu-theme-selected);
        border-top-color: var(--risu-theme-primary);
        animation: request-dock-spin 0.9s linear infinite;
    }
    @keyframes request-dock-spin { to { transform: rotate(360deg); } }
</style>
