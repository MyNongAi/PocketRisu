// Request-status toasts folded into round buttons (the user's request,
// 2026-10-17): the toast's "−" folds it, the button spins while the reply is
// being written and opens the toast again on a tap; once the reply is done it
// shows a check, and a tap opens the chat it was written in. One action per
// state, so a tap never means both "open the toast" and "go to the chat".

import { get, writable } from 'svelte/store'
import { toast } from 'svelte-sonner'
import { isTerminalPhase, requestStatuses, type RequestStatusEntry } from './requestStatus'

/** Ids (generation ids) of the folded toasts, in folding order. */
export const minimizedRequests = writable<string[]>([])

export function minimizeRequest(id: string): void {
    minimizedRequests.update((ids) => (ids.includes(id) ? ids : [...ids, id]))
}

export function unminimizeRequest(id: string): void {
    minimizedRequests.update((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : ids))
}

// A swipe folds a request card like its "−" (the user's request, 2026-10-18:
// swiped away, a running request's card was gone for good). sonner reports
// every dismissal the same way, so the app's own (the "−", a finished card
// leaving) are marked here first and are not taken for swipes.
const quietDismissals = new Set<string>()

/** Close a request card from the app (not a swipe). */
export function dismissRequestToast(id: string): void {
    quietDismissals.add(id)
    toast.dismiss(`req:${id}`)
}

/** A request card is (re)shown: no stale mark from an earlier one. */
export function requestToastShown(id: string): void {
    quietDismissals.delete(id)
}

/**
 * sonner's onDismiss for a request card: a swipe folds a running request, a
 * reply that went well into its check (foldsWhenDone, the user's request,
 * 2026-11-18) and a failure into its ❗ (staysUntilClosed). A cancelled card,
 * or an auxiliary one that went well, just closes.
 */
export function requestToastDismissed(id: string): void {
    if (quietDismissals.delete(id)) return
    const entry = get(requestStatuses).get(id)
    if (entry && (!isTerminalPhase(entry.phase) || foldsWhenDone(entry) || staysUntilClosed(entry))) minimizeRequest(id)
}

/**
 * Whether a finished card stays until its "×" (REQUEST-ERROR-DETAILS, the
 * user's request, 2026-12-02: "x눌러야 꺼지게"): a failure, so its error can be
 * read to the end. It does not leave after the retention or when its chat is
 * opened; folded ("−" or a swipe), its ❗ stays in the dock and opens it again.
 */
export function staysUntilClosed(entry: Pick<RequestStatusEntry, 'phase'>): boolean {
    return entry.phase === 'failed'
}

export function isMinimizedRequest(id: string): boolean {
    return get(minimizedRequests).includes(id)
}

export type DockState = 'running' | 'done' | 'failed'

export function dockState(entry: Pick<RequestStatusEntry, 'phase'>): DockState {
    if (!isTerminalPhase(entry.phase)) return 'running'
    return entry.phase === 'done' ? 'done' : 'failed'
}

/**
 * Whether a finished card folds into the dock's check at once instead of
 * staying open: a main reply that went well (the user's request, 2026-11-18:
 * the open card at the top hid the top of the reply, its pictures too). In
 * the chat on screen the check leaves after the usual retention; another
 * chat's stays until it is tapped or that chat is opened (keepsDoneButton).
 */
export function foldsWhenDone(entry: Pick<RequestStatusEntry, 'phase' | 'kind'>): boolean {
    return entry.phase === 'done' && entry.kind === 'main'
}

/**
 * Whether a finished card that is open (not folded) stays up: a main reply
 * done or failed in another chat than the one on screen (the user's request,
 * 2026-10-19: it closed on its own while the reader was elsewhere). It closes
 * as usual once that chat is opened. A done one is folded first
 * (foldsWhenDone), so this keeps a failure.
 */
export function staysOpenUnseen(entry: Pick<RequestStatusEntry, 'phase' | 'chatId' | 'kind'>, currentChatId: string | null | undefined): boolean {
    return (entry.phase === 'done' || entry.phase === 'failed') && entry.kind === 'main' && !!entry.chatId && entry.chatId !== currentChatId
}

/**
 * Whether a finished folded request stays as a check button: a main reply
 * written in another chat than the one on screen. Anything else (an aux
 * request, a reply in the chat being read, a failure or a cancel) leaves
 * with its toast as before.
 */
export function keepsDoneButton(entry: Pick<RequestStatusEntry, 'phase' | 'chatId' | 'kind'>, currentChatId: string | null | undefined): boolean {
    return entry.phase === 'done' && entry.kind === 'main' && !!entry.chatId && entry.chatId !== currentChatId
}

/**
 * Whether a finished card leaves at once instead of showing "Done" for a
 * while: an auxiliary request (a memory summary, a translation) that went
 * well. Its "Done" was taken for the reply being done (the user's report,
 * 2026-10-29). A failed or cancelled one still shows.
 */
export function leavesAtOnce(entry: Pick<RequestStatusEntry, 'phase' | 'kind'>): boolean {
    return entry.phase === 'done' && entry.kind !== 'main'
}
