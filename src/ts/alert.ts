import { get, writable } from "svelte/store"
import { toast } from "svelte-sonner"
import { sleep } from "./util"
import { getCurrentLocale, language } from "../lang"
import { getDatabase, nodeOnlyVer, type MessageGenerationInfo } from "./storage/database.svelte"
import { alertMinimizedStore, alertStore as alertStoreImported, togglePresetsOpenStore } from "./stores.svelte"
import { addLog } from "./log"
import { nativeConsoleError } from "./log-capture"
import type { ShButtonVariant } from "../lib/UI/GUI/ShButton.svelte"
import { formatErrorCopyText, localizeErrorMessage } from "./errorPresentation"

/**
 * Action descriptor for dialog buttons. Reusable across any alert type
 * that renders a list of pressable actions (confirmMulti, future variants).
 */
export interface AlertAction {
    label: string
    variant?: ShButtonVariant
    /** alertSelect: neighbours with the same row share one line, side by side. */
    row?: string
}

export interface alertData{
    type: 'error'|'normal'|'none'|'ask'|'wait'|'selectChar'
            |'input'|'wait2'|'markdown'|'select'|'login'
            |'tos'|'cardexport'|'requestdata'|'addchar'|'selectModule'
            |'pukmakkurit'|'branches'|'progress'|'pluginconfirm'
            |'confirmMulti',
    msg: string,
    submsg?: string
    datalist?: [string, string][],
    stackTrace?: string;
    defaultValue?: string
    files?: File[]
    actions?: AlertAction[]
    /** 'select' only: a picture above the options (a bot's thumbnail on its menu). */
    image?: string | Promise<string>
    /** 'input' only: mask the typed text (a password). */
    hideText?: boolean
    /**
     * 'ask' only, kept for callers: a tap outside no question answers "no"
     * any more, it only tucks the question away (alertMinimizedStore).
     */
    stayOpen?: boolean
    /** Set by askQuestion: which question this alert shows, so its answer cannot go to another. */
    questionId?: number
}

export interface NotifyOptions {
    description?: string
    source?: string
}

type AlertGenerationInfoStoreData = {
    genInfo: MessageGenerationInfo,
    idx: number
}
export const alertGenerationInfoStore = writable<AlertGenerationInfoStoreData>(null)
export const alertStore = {
    set: (d:alertData) => {
        alertStoreImported.set(d)
    }
}

// A tap outside a question (yes/no, pick one, type a value) only tucks it
// into a small round button (alertMinimizedStore), and the app stays usable
// meanwhile, so another alert can take the screen before it is answered.
// That alert must neither answer the question nor lose it: each question
// carries an id, its answer is recorded when the alert showing it closes,
// and a question whose alert was replaced is shown again once the screen is
// free. Before this, a background download's question was cancelled by a
// tap outside it, or by any alert that came up in front of it.
let nextQuestionId = 1
const questionAnswers = new Map<number, string>()
let shownAlert: alertData | null = null
let watchingAlerts = false

// Subscribed on first use: alert.ts and stores.svelte.ts import each other,
// so the store does not exist yet while this module is first evaluated.
function watchAlertAnswers() {
    if (watchingAlerts) return
    watchingAlerts = true
    alertStoreImported.subscribe((next) => {
        if (next.type === 'none' && shownAlert?.questionId !== undefined) {
            questionAnswers.set(shownAlert.questionId, next.msg)
        }
        // Whatever comes up next is shown in full.
        if (shownAlert !== null && next !== shownAlert) alertMinimizedStore.set(false)
        shownAlert = next
    })
}

async function askQuestion(request: alertData): Promise<string> {
    watchAlertAnswers()
    const id = nextQuestionId++
    const shown: alertData = { ...request, questionId: id }
    alertStoreImported.set(shown)
    while (!questionAnswers.has(id)) {
        await sleep(10)
        if (!questionAnswers.has(id) && get(alertStoreImported).type === 'none') {
            alertStoreImported.set(shown)
        }
    }
    const answer = questionAnswers.get(id) ?? ''
    questionAnswers.delete(id)
    return answer
}

// Acceptance of RisuAI's own Terms of Service / Privacy Policy, asked before
// PocketRisu uses a RisuAI-operated server (Realm, MCP OAuth helper). The
// stored value is the terms revision: bump it when RisuAI revises its terms so
// an older acceptance asks again. The legacy 'tos2' key recorded the 2024
// terms and is intentionally not carried over.
const RISU_TOS_STORAGE_KEY = 'nodeOnlyRisuTos'
const RISU_TOS_REVISION = '2026-04-11'

function readRisuTosAccepted(){
    try {
        return localStorage.getItem(RISU_TOS_STORAGE_KEY) === RISU_TOS_REVISION
    } catch {
        return false
    }
}

// Lets surfaces that load Realm on their own (home list, Realm screen) wait
// for acceptance without popping the dialog themselves.
export const risuTosAccepted = writable(readRisuTosAccepted())

// The result only the terms dialog's accept button writes. Alerts share one
// store, so a plain 'yes' could come from another dialog that replaced this
// one while it was open — that must not count as accepting the terms.
export const RISU_TOS_ACCEPT_RESULT = 'risu-tos-accepted'

// Normalize any value (string / Error / plain object / primitive) into a
// human-readable message and an optional stack trace. Shared by alertError
// and the notify* family so callers can pass raw catch() values safely —
// a raw Error object would otherwise end up as `[object Object]` in the
// toast title and get dropped by the server's string-message filter.
function normalizeErrorMessage(msg: unknown): { message: string; stack?: string } {
    if (typeof msg === 'string') return { message: msg }
    try {
        if (msg instanceof Error) {
            return { message: msg.message || String(msg), stack: msg.stack }
        }
        if (msg && typeof msg === 'object') {
            const errorLike = msg as { message?: unknown; stack?: unknown }
            const stack = typeof errorLike.stack === 'string' ? errorLike.stack : undefined
            const messageField = typeof errorLike.message === 'string' ? errorLike.message : ''
            const message = messageField || (JSON.stringify(msg) ?? String(msg))
            return { message, stack }
        }
        return { message: JSON.stringify(msg) ?? String(msg) }
    } catch {
        return { message: String(msg) }
    }
}

// Some browser/DnD APIs reject cancellation paths with `null` instead of a
// real Error. Turning those sentinels into a literal "null" toast/modal is
// pure noise and used to appear during harmless sidebar open/close actions.
function isEmptyNotification(msg: unknown, normalizedMessage?: string): boolean {
    if (msg === null || msg === undefined) return true
    if (normalizedMessage === undefined && typeof msg !== 'string') return false
    const message = (normalizedMessage !== undefined ? normalizedMessage : msg as string).trim().toLowerCase()
    return message === '' || message === 'null' || message === 'undefined' || message === '{}'
}

async function copyNotificationText(text: string): Promise<void> {
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text)
            return
        }
    } catch {}
    if (typeof document === 'undefined') return
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    document.execCommand('copy')
    textarea.remove()
}

export function alertError(msg: unknown) {
    if (isEmptyNotification(msg)) return
    // Use nativeConsoleError (pre-monkey-patch) so devtools still shows the error
    // but log-capture does not also persist it — alertError below calls addLog
    // explicitly with source='blocking-alert', avoiding a duplicate entry.
    nativeConsoleError(`[NodeOnly v${nodeOnlyVer}]`, msg)
    const db = getDatabase()

    let { message: errorMessage, stack: stackTrace } = normalizeErrorMessage(msg)
    errorMessage = errorMessage.trim()
    if (isEmptyNotification(msg, errorMessage)) return
    const originalMessage = errorMessage
    const presentation = localizeErrorMessage(originalMessage, getCurrentLocale())

    // The existing error-details panel already has a clipboard button. Add the
    // raw message there even when the caller supplied only a string, so a Korean
    // summary never hides the exact server response support needs to diagnose.
    if (presentation.original) {
        stackTrace = formatErrorCopyText(presentation, stackTrace)
    }
    errorMessage = presentation.message

    let submsg = ''

    //check if it's a known error
    if(originalMessage.includes('Failed to fetch') || originalMessage.includes("NetworkError when attempting to fetch resource.")){
        submsg =    db.usePlainFetch ? language.errors.networkFetchPlain : language.errors.networkFetch
    }

    // Persist error to logs.db alongside the blocking modal. UX remains blocking;
    // logging is a parallel concern.
    addLog({
        level: 'error',
        message: originalMessage,
        description: stackTrace,
        source: 'blocking-alert',
    })

    alertStoreImported.set({
        'type': 'error',
        'msg': errorMessage,
        'submsg': submsg,
        'stackTrace': stackTrace
    })
}

export async function waitAlert(){
    while(true){
        if (get(alertStoreImported).type === 'none'){
            break
        }
        await sleep(10)
    }
}

export function alertNormal(msg:string){
    alertStoreImported.set({
        'type': 'normal',
        'msg': msg
    })
}

export async function alertNormalWait(msg:string){
    alertStoreImported.set({
        'type': 'normal',
        'msg': msg
    })
    await waitAlert()
}

export async function alertAddCharacter() {
    alertStoreImported.set({
        'type': 'addchar',
        'msg': language.addCharacter
    })
    await waitAlert()

    const { msg: choice, files } = get(alertStoreImported)
    if (files) alertStoreImported.set({ type: 'none', msg: '' })
    return { choice, files }
}

export async function alertLogin(){
    alertStoreImported.set({
        'type': 'login',
        'msg': 'login'
    })
    await waitAlert()

    return get(alertStoreImported).msg
}

/**
 * Options are labels, or `{label, variant}` for one drawn otherwise (a red
 * delete). `image` is drawn above them once it resolves.
 */
export async function alertSelect(msg:(string | AlertAction)[], display?:string, options: { image?: string | Promise<string> } = {}){
    const labels = msg.map((option) => typeof option === 'string' ? option : option.label)
    const message = display !== undefined ? `__DISPLAY__${display}||${labels.join('||')}` : labels.join('||')
    const styled = msg.some((option) => typeof option !== 'string')
    return await askQuestion({
        'type': 'select',
        'msg': message,
        ...(styled ? { actions: msg.map((option) => typeof option === 'string' ? { label: option } : option) } : {}),
        ...(options.image ? { image: options.image } : {}),
    })
}

export async function alertErrorWait(msg:string){
    alertStoreImported.set({
        'type': 'wait2',
        'msg': msg
    })
    await waitAlert()
}

export function alertMd(msg:string){
    alertStoreImported.set({
        'type': 'markdown',
        'msg': msg
    })
}

export function doingAlert(){
    // A question tucked into its round button leaves the app usable.
    return get(alertStoreImported).type !== 'none' && get(alertStoreImported).type !== 'wait' && !get(alertMinimizedStore)
}

// ─── Non-blocking notify* family ────────────────────────────────────────────
// Pairs a sonner toast with a persistent log entry. Pick the level that fits
// the message; blocking equivalents (alertError, alertConfirm, alertInput)
// stay in place for cases that require user acknowledgement.

// Clear any in-flight wait/progress modal before showing a notify*. The legacy
// alertNormal side-effect of overwriting alertStore used to do this implicitly;
// without it, a lingering "Loading..." modal stays on screen after the toast
// fires. Only clears transitional states — input/ask/etc. stay intact.
//
// TODO(refactor): this is a workaround for the two-layer UI state (alertStore
// modals + sonner toasts). The cleaner fix is migrating wait/progress to
// sonner's toast.loading/toast.promise and dropping them from alertStore, so
// the two systems do not need explicit coordination. Tracked for a follow-up
// branch, out of scope for the alert-to-notify migration.
function clearTransitionalAlert() {
    const current = get(alertStoreImported).type
    if (current === 'wait' || current === 'wait2' || current === 'progress') {
        alertStoreImported.set({ type: 'none', msg: '' })
    }
}

// notify* accept `unknown` so catch-block callers (notifyError(err)) work
// safely. Raw Error objects were previously stringified as `[object Object]`
// by sonner and dropped by the server's string-message filter — now they
// normalize to .message + .stack (stack → description unless caller overrides).
export function notifyError(msg: unknown, opts?: NotifyOptions) {
    clearTransitionalAlert()
    const { message, stack } = normalizeErrorMessage(msg)
    if (isEmptyNotification(msg, message)) return
    const description = opts?.description ?? stack
    addLog({ level: 'error', message, description, source: opts?.source })
    const presentation = localizeErrorMessage(message, getCurrentLocale())
    const visibleDescription = presentation.original
        ? formatErrorCopyText({ message: `[원문] ${presentation.original}` }, description)
        : description
    const copyText = formatErrorCopyText(presentation, description)
    toast.error(presentation.message, {
        ...(visibleDescription ? { description: visibleDescription } : {}),
        // Errors need enough dwell time to be read/copied. The cancel action
        // renders beside Copy and is the explicit X requested by the desktop
        // and touch layouts; Sonner dismisses cancel actions automatically.
        duration: 15_000,
        action: {
            label: language.copy,
            onClick: () => { void copyNotificationText(copyText) },
        },
        cancel: {
            label: '×',
            onClick: () => {},
        },
    })
}

export function notifyWarning(msg: unknown, opts?: NotifyOptions) {
    clearTransitionalAlert()
    const { message, stack } = normalizeErrorMessage(msg)
    if (isEmptyNotification(msg, message)) return
    const description = opts?.description ?? stack
    addLog({ level: 'warning', message, description, source: opts?.source })
    toast.warning(message, description ? { description } : undefined)
}

export function notifyInfo(msg: unknown, opts?: NotifyOptions) {
    clearTransitionalAlert()
    const { message } = normalizeErrorMessage(msg)
    if (isEmptyNotification(msg, message)) return
    addLog({ level: 'info', message, description: opts?.description, source: opts?.source })
    toast.info(message, opts?.description ? { description: opts.description } : undefined)
}

/**
 * A short wait shown as a toast, leaving the screen usable (the user's
 * request, 2026-10-20: a 1–3 s modal while a share link was read locked the
 * whole app). Returns the function that takes it away.
 */
export function notifyLoading(msg: string): () => void {
    const id = toast.loading(msg)
    return () => toast.dismiss(id)
}

export function notifySuccess(msg: unknown, opts?: Pick<NotifyOptions, 'description'> & {
    /** One button on the toast, e.g. the undo of a deletion (messageUndo.ts). */
    action?: { label: string, onClick: () => void }
    duration?: number
}) {
    // Intentionally not logged (decision 4-2): success feedback has low timeline value.
    clearTransitionalAlert()
    const { message } = normalizeErrorMessage(msg)
    if (isEmptyNotification(msg, message)) return
    const options = {
        ...(opts?.description ? { description: opts.description } : {}),
        ...(opts?.action ? { action: opts.action } : {}),
        ...(opts?.duration ? { duration: opts.duration } : {}),
    }
    toast.success(message, Object.keys(options).length > 0 ? options : undefined)
}

export function alertWait(msg:string){
    alertStoreImported.set({
        'type': 'wait',
        'msg': msg
    })

}


export function alertClear(){
    alertStoreImported.set({
        'type': 'none',
        'msg': ''
    })
}

export async function alertSelectChar(){
    alertStoreImported.set({
        'type': 'selectChar',
        'msg': ''
    })

    await waitAlert()

    return get(alertStoreImported).msg
}

export async function alertConfirm(msg:string, options: { stayOpen?: boolean } = {}){

    const answer = await askQuestion({
        'type': 'ask',
        'msg': msg,
        stayOpen: options.stayOpen,
    })

    return answer === 'yes'
}

/**
 * Confirm dialog with multiple actions and a cancel button.
 * Renders prompt as title, actions as stacked buttons in body, and a single
 * outline Cancel button in the footer. Bare strings render with the `default`
 * variant; pass `{label, variant}` to opt into destructive/primary/etc.
 *
 * @returns index of the picked action, or -1 if cancelled.
 */
/**
 * @param prompt Short heading. Rendered as the dialog title, so keep it to a line.
 * @param actions Buttons, in order. The dialog always adds its own Cancel.
 * @param detail Optional body text below the title, for anything longer than a
 *               heading (breakdowns, consequences). Newlines are preserved.
 */
export async function alertConfirmMulti(prompt:string, actions:(string | AlertAction)[], detail?:string){
    const normalized: AlertAction[] = actions.map(a =>
        typeof a === 'string' ? { label: a, variant: 'default' } : a
    )
    const raw = await askQuestion({
        'type': 'confirmMulti',
        'msg': prompt,
        'submsg': detail,
        'actions': normalized,
    })

    const n = parseInt(raw)
    return isNaN(n) ? -1 : n
}

export async function alertPluginConfirm(msg:string){

    const answer = await askQuestion({
        'type': 'pluginconfirm',
        'msg': msg
    })

    return answer === 'yes'
}

/** `license`: the bot's own, preselected for a Risu-only (RCC) card. */
export async function alertCardExport(type:string = '', license:string = ''){

    alertStoreImported.set({
        'type': 'cardexport',
        'msg': '',
        'submsg': type,
        'defaultValue': license
    })

    await waitAlert()

    return JSON.parse(get(alertStoreImported).msg) as {
        type: string,
        type2: string,
        password?: string,
        license?: string,
    }
}

export async function alertTOS(){

    if(readRisuTosAccepted()){
        risuTosAccepted.set(true)
        return true
    }

    const answer = await askQuestion({
        'type': 'tos',
        'msg': 'tos'
    })

    if(answer === RISU_TOS_ACCEPT_RESULT){
        try {
            localStorage.setItem(RISU_TOS_STORAGE_KEY, RISU_TOS_REVISION)
        } catch {}
        risuTosAccepted.set(true)
        return true
    }

    return false
}

export async function alertInput(msg:string, datalist?:[string, string][], defaultValue?:string, options: { hideText?: boolean } = {}) {

    return await askQuestion({
        'type': 'input',
        'msg': msg,
        'datalist': datalist ?? [],
        'defaultValue': defaultValue ?? '',
        'hideText': options.hideText ?? false,
    })
}

export async function alertModuleSelect(){

    alertStoreImported.set({
        'type': 'selectModule',
        'msg': ''
    })

    while(true){
        if (get(alertStoreImported).type === 'none'){
            break
        }
        await sleep(20)
    }

    return get(alertStoreImported).msg
}

export function alertRequestData(info:AlertGenerationInfoStoreData){
    alertGenerationInfoStore.set(info)
    alertStoreImported.set({
        'type': 'requestdata',
        'msg': info.genInfo.generationId ?? 'none'
    })
}

export async function alertTogglePresets(): Promise<void> {
    // Toggle preset selector lives in its own store (togglePresetsOpenStore)
    // rather than alertStore. This way, alertConfirm / alertInput triggered
    // from inside the toggle preset menu overlay on top instead of replacing
    // the alertStore singleton, so the legacy reopenPresets() round-trip
    // disappears.
    //
    // Returns void: applying a preset now happens directly in AlertComp's
    // onclick handler (via applyToggleValues) rather than being threaded
    // back through this function's return value.
    return new Promise<void>(resolve => {
        togglePresetsOpenStore.set(true)
        const unsub = togglePresetsOpenStore.subscribe(v => {
            if (!v) {
                // subscribe fires once on subscribe with current value (true),
                // then again only on changes. Skip initial true and resolve
                // once the consumer flips it back to false.
                unsub()
                resolve()
            }
        })
    })
}
