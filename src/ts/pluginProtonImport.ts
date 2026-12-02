// PROTON-PLUGIN-FOLDER (2026-12-03): the plugin page's Proton button opens a
// folder link in PocketRisu's folder browser, where only .js and .ts can be
// picked, warns once with every picked name, then installs them in order (the
// user's request: "플긴도 폴더 열어서 선택해서 가져올수있게 하고싶어").
// Plugins still come in only from here: the bot, module and preset pages and
// shared imports keep skipping them (protonImport.ts, 2026-11-08).
import { language } from 'src/lang'
import { alertConfirm, alertError, alertInput, notifySuccess } from './alert'
import { openProtonBrowser, type ProtonItemState, type ProtonPick } from './protonBrowser.svelte'
import { fetchProtonFile, openProtonShare } from './protonImport'
import { isProtonShareUrl } from './protonShareClient'
import { importPlugin } from './plugins/plugins.svelte'
import { isNodeServer } from './platform'
import { protonImportDialogOpen } from './proton/protonImport'
import { unwrapRedirectLink } from './redirectLink'

export function isPluginScript(name: string): boolean {
    return /\.(js|ts)$/i.test(name)
}

export async function confirmProtonPlugins(picks: ProtonPick[]): Promise<boolean> {
    return alertConfirm(language.protonPluginBatchConfirm(picks.map((pick) => pick.entry.name).join('\n')))
}

export async function installProtonPlugins(
    url: string,
    password: string,
    picks: ProtonPick[],
    folder: boolean,
    report?: (pick: ProtonPick, state: ProtonItemState) => void,
): Promise<number> {
    let completed = 0
    for (const pick of picks) {
        report?.(pick, { phase: 'importing' })
        try {
            if (!isPluginScript(pick.entry.name)) throw new Error(language.protonUnsupportedFile)
            const file = await fetchProtonFile(url, password, {
                linkId: folder ? pick.entry.linkId : undefined,
                path: pick.path,
                expectedSize: pick.entry.size,
            }, () => {})
            const code = new TextDecoder('utf-8').decode(file.data).replace(/^\uFEFF/, '')
            if (!code.trim()) throw new Error(language.errors.noData)
            if (await importPlugin(code, { isTypescript: /\.ts$/i.test(pick.entry.name) }) !== true) {
                throw new Error(language.protonImportFailed)
            }
            completed++
            report?.(pick, { phase: 'done' })
        } catch (error) {
            report?.(pick, { phase: 'failed', error: error instanceof Error ? error.message : String(error) })
        }
    }
    if (completed > 0) notifySuccess(language.protonPluginBatchSuccess(completed))
    return completed
}

export async function importPluginsFromProtonLink(): Promise<void> {
    if (!isNodeServer) {
        protonImportDialogOpen.set(true)
        return
    }
    const typed = (await alertInput(language.protonPluginUrlPrompt))?.trim()
    if (!typed) return
    // A link from an arca.live post comes wrapped in its warning page.
    const url = unwrapRedirectLink(typed)
    if (!isProtonShareUrl(url)) {
        protonImportDialogOpen.set(true)
        return
    }
    const opened = await openProtonShare(url)
    if (!opened) return
    if (opened.info.kind === 'folder') {
        let previous = Promise.resolve()
        await openProtonBrowser(url, opened.password, opened.info, 'character', (choice, report) => {
            previous = previous.then(() => installProtonPlugins(url, opened.password, choice.picks, true, report)).then(() => {})
        }, { mode: 'plugin', confirm: confirmProtonPlugins })
        await previous
        return
    }
    const picks = opened.info.entries.map((entry) => ({ entry, path: [] }))
    if (picks.length !== 1 || !isPluginScript(picks[0].entry.name)) {
        alertError(language.protonUnsupportedFile)
        return
    }
    if (await confirmProtonPlugins(picks)) await installProtonPlugins(url, opened.password, picks, false)
}
