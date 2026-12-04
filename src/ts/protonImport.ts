// Import bot files straight from a Proton Drive share link.
//
// The server fetches and decrypts the share (see server/node/proton), so the
// user pastes a link and nothing is ever downloaded by hand. A folder link
// opens PocketRisu's own folder browser rather than Proton's web UI.

import { alertError, alertInput, notifyLoading, notifySuccess } from './alert'
import { language } from 'src/lang'
import { runPrefetchedImportBatch, type ImportProgressReporter } from './importProgress'
import { inspectProtonShare, isProtonPasswordRequired, isProtonShareUrl, ProtonRequestError, stageProtonEntry, type ProtonEntry, type ProtonInspectResult } from './protonShareClient'
import { closeImportJournal, openImportJournal, runImportTransaction, type ImportWriteScope, type OpenedImportJournal } from './importTransaction'
import { withStagedAssets } from './stagedAssets'
import { buildProtonRows, openProtonBrowser, type ProtonBrowserChoice, type ProtonItemState, type ProtonPick } from './protonBrowser.svelte'
import { classifySharedImport, type ImportOrigin, type SharedImportKind } from './shareTargetRouting'
import { importCharacterProcess } from './characterCards'
import type { RisuModule } from './process/modules'
import { importModuleFile } from './process/moduleImport'
import { getDatabase, importPreset } from './storage/database.svelte'
import { snapshotImportedIds, stampProtonSource, type ProtonSourceRecord } from './protonSource'
import { trackCharacterForSave } from './globalApi.svelte'
import { isNodeServer } from './platform'
import { unwrapRedirectLink } from './redirectLink'

// Downloads of a multi-file pick that run at once, and the bytes downloaded
// files may hold before their turn to import (the laptop server keeps a
// whole file in memory per download).
const PROTON_PARALLEL_DOWNLOADS = 3
const PROTON_PREFETCH_BYTES = 256 * 1024 * 1024
const PROTON_UNKNOWN_SIZE_BYTES = 64 * 1024 * 1024

/** A share file ready to import; `staged` when the server unpacked it (stageProtonEntry). */
export interface ProtonFile {
    name: string
    data: Uint8Array
    staged?: { nonce: string, journal: OpenedImportJournal }
}

/**
 * Fetches one share file for import. The server unpacks a bot or module file
 * and stores its assets itself, under a journal opened here (server/node/
 * import-staging.cjs), so only the card data reaches this page — a phone on
 * mobile data no longer pays for the pictures twice (the user's request,
 * 2026-10-25). Anything else comes whole, as before.
 */
export async function fetchProtonFile(
    url: string,
    password: string,
    target: { linkId?: string; path?: readonly string[]; expectedSize?: number | null },
    report: ImportProgressReporter,
): Promise<ProtonFile> {
    const journal = await openImportJournal()
    try {
        const entry = await stageProtonEntry(url, password, target, report, journal.journaled ? journal.id : undefined)
        if (entry.stagedNonce) return { name: entry.name, data: entry.data, staged: { nonce: entry.stagedNonce, journal } }
        // Sent whole: whatever the server stored first, this import stores too.
        await closeImportJournal(journal, false)
        return { name: entry.name, data: entry.data }
    } catch (error) {
        // The server may have stored part of the file before it failed.
        await closeImportJournal(journal, true)
        throw error
    }
}

/** A fetched file that will not be imported: takes back what the server stored for it. */
export async function discardProtonFile(file: ProtonFile): Promise<void> {
    if (file.staged) await closeImportJournal(file.staged.journal, true)
}

/**
 * Imports a fetched file with `run`. A staged one runs as a cancellable
 * transaction on the journal its download opened, with its stubs accepted by
 * saveAsset (stagedAssets.ts): a failure or cancel takes the bot or module
 * back out and deletes the assets only it brought.
 */
export async function importProtonFile<T>(
    file: ProtonFile,
    report: ImportProgressReporter,
    run: (importScope?: ImportWriteScope) => Promise<T>,
): Promise<T> {
    const staged = file.staged
    if (!staged) return run()
    return runImportTransaction(report, (scope) => withStagedAssets(staged.nonce, () => run(scope)), undefined, staged.journal)
}

/**
 * Route one decrypted file to whichever importer matches its extension.
 *
 * `report` is passed through, not just for the progress numbers: the character
 * and module importers fall back to their own blocking alerts when no reporter
 * is supplied, which would put a modal back over a background task.
 */
async function importByKind(
    file: ProtonFile,
    report: ImportProgressReporter,
    origin: ImportOrigin,
    onModule?: (module: RisuModule) => void,
    source?: ProtonSourceRecord,
): Promise<SharedImportKind | null> {
    const run = (importScope?: ImportWriteScope) => importByKindOnly(file.name, file.data, report, origin, onModule, importScope)
    if (!source) return importProtonFile(file, report, run)
    // What this file adds keeps the link it came from (protonSource.ts).
    const before = snapshotImportedIds(getDatabase())
    const kind = await importProtonFile(file, report, run)
    const stamped = stampProtonSource(getDatabase(), before, source)
    for (const chaId of stamped.characters) trackCharacterForSave(chaId)
    return kind
}

async function importByKindOnly(
    name: string,
    data: Uint8Array,
    report: ImportProgressReporter,
    origin: ImportOrigin,
    onModule?: (module: RisuModule) => void,
    importScope?: ImportWriteScope,
): Promise<SharedImportKind | null> {
    const kind = classifySharedImport(name, '', origin)
    switch (kind) {
        case 'module': {
            const module = await importModuleFile({ name, data }, { suppressSuccess: true, onProgress: report, importScope })
            if (module) onModule?.(module)
            return kind
        }
        case 'preset':
            await importPreset({ name, data })
            return kind
        // A plugin runs code in the app: it comes in only through the plugin
        // page's Proton button, which warns first. From the bot, module and
        // preset pages (and a Realm link) it was installed without a word
        // (the user's report, 2026-11-08): it is skipped as unsupported.
        case 'character':
            await importCharacterProcess({ name, data, suppressSuccess: true, onProgress: report, importScope })
            return kind
        default:
            return null
    }
}

/**
 * The prompt preset page's Proton button (the user's request, 2026-10-18),
 * like the module page's: a share link to a preset (.risup, .risupreset or a
 * preset .json), or a folder of them, comes in without a manual download.
 * A link this server cannot read opens in a tab and the file picker follows,
 * as on the module page.
 */
export async function importPresetsFromProtonLink(): Promise<void> {
    const url = (await alertInput(language.protonPresetUrlPrompt))?.trim()
    if (!url) return
    if (isNodeServer && await importFromProtonLink(url, '', 'preset')) return
    if (url.includes('drive.proton.me/urls/')) window.open(url, '_blank')
    await importPreset()
}

/** Prompts before giving up on a password-protected link. */
const PROTON_PASSWORD_ATTEMPTS = 5

/**
 * Read a share link, asking for the password when its owner set one (the
 * server answers 401) and again when the typed one is refused. Other failures
 * are reported here. Returns null when the user cancels or it cannot be read;
 * otherwise the listing and the password to use for every later call.
 * `subject` heads the prompt when the user did not just paste this link.
 */
export async function openProtonShare(url: string, password = '', subject?: string): Promise<{ info: ProtonInspectResult, password: string } | null> {
    let current = password
    let typed = false
    for (let attempt = 0; attempt <= PROTON_PASSWORD_ATTEMPTS; attempt++) {
        // Reading the link takes a second or three: a toast, not a modal, so
        // the screen stays usable (the transfer itself runs in the task dock).
        const done = notifyLoading(language.protonInspecting)
        try {
            const info = await inspectProtonShare(url, current)
            done()
            return { info, password: current }
        } catch (error) {
            done()
            // Once a password was typed, a refusal from the share most likely
            // means that password was wrong; a network error is still just that.
            const askAgain = isProtonPasswordRequired(error) || (typed && error instanceof ProtonRequestError)
            if (!askAgain || attempt === PROTON_PASSWORD_ATTEMPTS) {
                alertError(`${language.protonImportFailed}\n${error?.message ?? error}`)
                return null
            }
            const prompt = typed ? `${language.protonPasswordWrong}\n(${error?.message ?? error})` : language.protonPasswordPrompt
            const answer = await alertInput(
                subject ? `${subject}\n\n${prompt}` : prompt,
                [],
                '',
                { hideText: true },
            )
            if (!answer) return null
            current = answer
            typed = true
        }
    }
    return null
}

/**
 * Pull one or more files out of a share link.
 *
 * Returns false when the link was not a Proton share, so the caller can fall
 * back to its manual path — Proton has announced a breaking crypto change, and
 * this must degrade to "download it yourself" rather than a dead end.
 *
 * `origin` is the page the link was opened from; a module exported as a
 * .charx is only a module to the module page (see classifySharedImport).
 */
export async function importFromProtonLink(link: string, password = '', origin: ImportOrigin = 'character'): Promise<boolean> {
    // A link from an arca.live post comes wrapped in its warning page.
    const url = unwrapRedirectLink(link)
    if (!isProtonShareUrl(url)) return false

    const opened = await openProtonShare(url, password)
    if (!opened) return true
    await importProtonShare(url, opened.password, opened.info, origin)
    return true
}

/**
 * The one file of a shared folder that needs no browser: the folder holds no
 * folders and exactly one file the browser would let this page import
 * (buildProtonRows). Files it cannot import (a readme) do not count.
 */
export function loneImportableFile(info: ProtonInspectResult, origin: ImportOrigin): ProtonEntry | null {
    if (info.kind !== 'folder') return null
    const rows = buildProtonRows(info.entries, origin)
    if (rows.some((row) => row.kind === 'folder')) return null
    const importable = rows.filter((row) => row.importable)
    return importable.length === 1 ? importable[0].entry : null
}

/**
 * The part of importFromProtonLink after the link was read: the folder
 * browser for a folder, then the downloads and imports. `onModule` sees every
 * module this imports (the Realm companion download pairs them with its bot).
 */
export async function importProtonShare(
    url: string,
    password: string,
    info: ProtonInspectResult,
    origin: ImportOrigin,
    onModule?: (module: RisuModule) => void,
    options: { browse?: boolean, taskName?: (fileName: string) => string } = {},
): Promise<void> {
    // A folder opens the browser, so the user sees what is inside before
    // anything imports. PROTON-LONE-FILE (2026-12-05): a folder holding no
    // folders and one file this page imports downloads it straight away, as a
    // shared file does (the user's request, "단일이면 바로 다운, 많으면 폴더 ui").
    // `browse` opens it for a single shared file too (a Realm link to a file
    // that is not plainly a module: the user picks it or closes the browser).
    const batches: Promise<void>[] = []
    let previousBatch = Promise.resolve()
    const startBatch = (choice: ProtonBrowserChoice, report?: (pick: ProtonPick, state: ProtonItemState) => void) => {
        const batch = previousBatch.then(() => importProtonPicks(choice.picks, choice.as, report))
        batches.push(batch)
        previousBatch = batch.catch(() => {})
    }
    const lone = options.browse ? null : loneImportableFile(info, origin)
    if (lone) {
        await importProtonPicks([{ entry: lone, path: info.trail.map((step) => step.linkId) }], origin)
    } else if (info.kind === 'folder' || options.browse) {
        await openProtonBrowser(url, password, info, origin, startBatch)
        await Promise.allSettled(batches)
    } else {
        await importProtonPicks(info.entries.map((entry) => ({ entry, path: [] })), origin)
    }

    async function importProtonPicks(chosen: ProtonPick[], importAs: ImportOrigin, report?: (pick: ProtonPick, state: ProtonItemState) => void): Promise<void> {
        if (!chosen.length) {
            alertError(language.protonNoImportableFiles)
            return
        }

        // From here on the work runs as tracked import tasks: the queue renders its
        // own progress and leaves the app usable, which a modal would not.
        // Downloads run ahead of the imports, a few at a time (the server holds a
        // whole file per download); the imports stay one at a time, in order.
        const skipped: string[] = []
        const result = await runPrefetchedImportBatch(
            // `taskName`: the card title for a file (the Realm companion's names it).
            chosen.map((pick) => ({ name: options.taskName ? options.taskName(pick.entry.name) : pick.entry.name, pick })),
            (item, report) => fetchProtonFile(url, password, {
                linkId: info.kind === 'folder' ? item.pick.entry.linkId : undefined,
                path: item.pick.path,
                expectedSize: item.pick.entry.size,
            }, report),
            async (item, file, report) => {
                report({ label: `${language.protonImporting} ${file.name}`, progress: 85 })
                const kind = await importByKind(file, report, importAs, onModule, {
                    link: url,
                    file: item.pick.entry.name,
                    ...(info.kind === 'folder' ? { linkId: item.pick.entry.linkId, path: item.pick.path } : {}),
                    ...(item.pick.entry.size != null ? { size: item.pick.entry.size } : {}),
                    at: Date.now(),
                })
                if (!kind) {
                    skipped.push(file.name)
                    throw new Error(language.protonUnsupportedFile)
                }
            },
            {
                concurrency: PROTON_PARALLEL_DOWNLOADS,
                maxBytes: PROTON_PREFETCH_BYTES,
                sizeOf: (item) => item.pick.entry.size,
                unknownSizeBytes: PROTON_UNKNOWN_SIZE_BYTES,
            },
            // A card the user took off the queue after its download: the
            // server's copies of its assets go too.
            (file) => { void discardProtonFile(file) },
            (item, phase, error) => report?.(item.pick, phase === 'done'
                ? { phase: 'done' }
                : { phase: 'failed', error: error instanceof Error ? error.message : String(error) }),
        )

        if (result.completed > 0) {
            notifySuccess(`${result.completed}/${result.total} ${language.successImport}`)
        }
        if (skipped.length > 0) {
            alertError(`${language.protonUnsupportedFile}\n${skipped.join('\n')}`)
        }
    }
}
