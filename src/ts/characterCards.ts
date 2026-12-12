import { writable, type Writable } from "svelte/store"
import { alertCardExport, alertConfirm, alertError, alertInput, alertNormal, alertStore, alertTOS, alertWait, notifySuccess, notifyError } from "./alert"
import { defaultSdDataFunc, type character, setDatabase, type customscript, type loreSettings, type loreBook, type triggerscript, importPreset, getDatabase, setDatabaseLite, appVer, newChatModelDefaults } from "./storage/database.svelte"
import { checkNullish, decryptBuffer, isKnownUri, selectFileByDom, sleep } from "./util"
import { language } from "src/lang"
import { v4 as uuidv4, v4 } from 'uuid';
import { characterFormatUpdate } from "./characters"
import { AppendableBuffer, BlankWriter, checkCharOrder, downloadFile, forageStorage, loadAsset, loadAssetManifestItems, LocalWriter, readImage, saveAsset, VirtualWriter } from "./globalApi.svelte"
import { compressImage, getImageType } from "./media"
import { DBState, selectedCharID } from "./stores.svelte"
import { openSettings, SettingsRoute } from "./routing"
import { hasher } from "./parser/parser.svelte"
import { type CharacterCardV3, type LorebookEntry } from '@risuai/ccardlib'
import { reencodeImage } from "./process/files/inlays"
import { PngChunk } from "./pngChunk"
import type { OnnxModelFiles } from "./process/transformers"
import { CharXImporter, CharXSkippableChecker, CharXWriter } from "./process/processzip"
import { addModuleToDatabase, exportModuleLegacy, readModule, type RisuModule } from "./process/modules"
import { importModuleFile } from "./process/moduleImport"
import { promoteNewlyImportedCharacter, promoteRecentlyViewedCharacter } from "./characterRecentOrder"
import { adaptLegacyProgress, runExportTask, runImportBatch, runImportTask, type ImportProgressReporter } from "./importProgress"
import { isCharxFileName, type CharxDestination } from "./charxPreflight"
import { planLargeCharxImport } from "./largeCharxImport"
import { isModuleCharxName } from './shareTargetRouting'
import { ImportCancelledError, isImportCancelled, runImportTransaction, type ImportWriteScope } from "./importTransaction"
import { organizeImportedCharacterSimilarity } from "./process/similarityFolders"
import { creatorsOf, placeImportedByCreator } from "./creatorFolders"
import { filterBlockedRealmBots, filterBlockedRealmCards, isRealmCreatorBlocked } from "./realmBlocking"
import { normalizeOnboarding } from "./onboarding"
import { encodeRccCard } from "./rccCard"
import { validKoMap } from './koView'


const EXTERNAL_HUB_URL = 'https://sv.risuai.xyz';
const NIGHTLY_HUB_URL = 'https://nightly.sv.risuai.xyz'
export const hubURL = '/hub-proxy';
export function isTrustedHubOrigin(origin: string) {
    if (origin === EXTERNAL_HUB_URL || origin === NIGHTLY_HUB_URL || origin === window.location.origin) {
        return true;
    }
    return import.meta.env.DEV && (origin === 'http://127.0.0.1' || origin.startsWith('http://127.0.0.1:'));
}

export function appendImportedCharacter(db: ReturnType<typeof getDatabase>, char: character) {
    // When this install first saw the card. Distinct from creation_date, which
    // the card carries from its author and can predate the download by years.
    char.importedAt ??= Date.now()
    // NEW in the bot list until it is opened (newMarks.svelte.ts).
    char.nodeOnlyUnseen = true
    db.characters.push(char)
    const favoriteIds = new Set(db.characters.filter((character) => character.favorite).map((character) => character.chaId))
    db.characterOrder = promoteNewlyImportedCharacter(db.characterOrder ?? [], char.chaId, favoriteIds)
    organizeImportedCharacterSimilarity(db, char.chaId, uuidv4)
    // Into the creator's folder, when there is one (creatorFolders.ts).
    db.characterOrder = placeImportedByCreator(db.characterOrder, char.chaId, creatorsOf(db.characters))
    // Wherever it landed comes first, like a bot just opened: the bot at the
    // front of its folder, and that folder and the folders it is shown in at
    // the top of the list (FOLDER-FACE-RECENT, the user's report, 2026-12-09:
    // an import inside a folder within a folder was hard to find).
    db.characterOrder = promoteRecentlyViewedCharacter(db.characterOrder, char.chaId, favoriteIds)
}

function reportCharacterImport(
    reporter: ImportProgressReporter | undefined,
    label: string,
    progress: number | null = null,
): void {
    if(reporter){
        reporter({ label, progress })
        return
    }
    if(progress === null){
        alertWait(label)
        return
    }
    alertStore.set({
        type: 'progress',
        msg: label,
        submsg: progress.toFixed(2),
    })
}

function rejectCharacterImport(reporter: ImportProgressReporter | undefined, message: unknown): void {
    if(reporter){
        throw message instanceof Error ? message : new Error(String(message))
    }
    alertError(message)
}

function notifyCharacterImported(suppressSuccess: boolean | undefined): void {
    if(!suppressSuccess){
        notifySuccess(language.importedCharacter)
    }
}

export async function importCharacter(pickedFiles?: File[]) {
    try {
        const files = pickedFiles ?? await selectFileByDom(["*"], 'multiple')
        if(!files.length){
            return
        }

        const result = await runImportBatch(files, async (f, report) => {
            if (isModuleCharxName(f.name)) {
                await importModuleFile({ name: f.name, data: f }, { onProgress: report, suppressSuccess: true })
            } else {
                await importCharacterProcess({
                    name: f.name,
                    data: f,
                    onProgress: report,
                    suppressSuccess: true,
                })
                checkCharOrder()
            }
        })
        if(result.completed > 0){
            notifySuccess(`${result.completed}/${result.total} ${files.some((file) => isModuleCharxName(file.name)) ? language.successImport : language.importedCharacter}`)
        }
    } catch (error) {
        notifyError(error)
        return null
    }
}

type CharacterImportFile = {
    name: string;
    data: Uint8Array|File|ReadableStream<Uint8Array>
    lightningRealmImport?:boolean
    returnCharacter?:boolean //note That this option only works with v3 charx
    onProgress?:ImportProgressReporter
    suppressSuccess?:boolean
    /**
     * PocketRisu: the cancellable import this runs in (importTransaction.ts).
     * Set by the large-CHARX guard; callers leave it unset.
     */
    importScope?:ImportWriteScope
    /** PocketRisu: false skips the large-CHARX question and cancel guard (the caller needs a bot). */
    charxGuard?:boolean
    /** PocketRisu: the large-CHARX question sent the file to the module importer instead. */
    onImportedAsModule?:(module: RisuModule | undefined) => void
}

/**
 * A large CHARX (charxPreflight.ts) after the user picked what it is: the
 * import runs as a cancellable transaction. A caller that has no progress card
 * gets one, so the cancel action is always there.
 */
async function importLargeCharx(f: CharacterImportFile, destination: CharxDestination): Promise<number | null> {
    const run = (report: ImportProgressReporter) => runImportTransaction(report, async (scope) => {
        if(destination === 'module'){
            const module = await importModuleFile({ name: f.name, data: f.data as Uint8Array|File }, {
                suppressSuccess: f.suppressSuccess,
                onProgress: report,
                importScope: scope,
            })
            f.onImportedAsModule?.(module)
            return null
        }
        const index = await importCharacterProcess({ ...f, returnCharacter: false, onProgress: report, importScope: scope })
        return typeof index === 'number' ? index : null
    })
    if(f.onProgress) return run(f.onProgress)
    try {
        return await runImportTask(f.name, run)
    } catch (error) {
        if(isImportCancelled(error)) return null
        throw error
    }
}

export async function importCharacterProcess<T extends boolean = false>(f:CharacterImportFile & {
    returnCharacter?:T
}):Promise<T extends true ? character | number | null : number | null>{
    if (!f.returnCharacter && f.charxGuard !== false && isModuleCharxName(f.name)) {
        const module = await importModuleFile({ name: f.name, data: f.data as Uint8Array | File }, {
            suppressSuccess: f.suppressSuccess,
            onProgress: f.onProgress,
            importScope: f.importScope,
        })
        f.onImportedAsModule?.(module)
        return null as any
    }
    // PocketRisu: a large CHARX first asks bot / module / cancel. Callers that
    // need the character object itself (returnCharacter) decided already.
    if(!f.importScope && !f.returnCharacter && f.charxGuard !== false && isCharxFileName(f.name)){
        const plan = await planLargeCharxImport(f.name, f.data, 'character')
        if(plan.kind === 'cancel'){
            // A tracked task shows "cancelled"; a blocking-alert caller just stops.
            if(f.onProgress) throw new ImportCancelledError()
            return null
        }
        if(plan.kind === 'guarded'){
            return await importLargeCharx(f, plan.destination) as any
        }
    }
    const progress = f.onProgress
    reportCharacterImport(progress, language.importProgress.readingFile, 2)
    if(f.name.endsWith('json')){
        if(f.data instanceof ReadableStream){
            return null
        }
        const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(await f.data.arrayBuffer())
        const da = JSON.parse(Buffer.from(data).toString('utf-8'))
        const imported = await importCharacterCardSpec(
            da,
            undefined,
            'normal',
            {},
            null,
            f.returnCharacter,
            progress,
            f.suppressSuccess,
            f.importScope,
        )
        if(f.returnCharacter){
            return (imported || null) as any
        }
        if(imported){
            let db = getDatabase()
            return db.characters.length - 1 as any
        }
        if((da.char_name || da.name) && (da.char_persona || da.description) && (da.char_greeting || da.first_mes)){
            let db = getDatabase()
            const offSpec = convertOffSpecCards(da)
            appendImportedCharacter(db, offSpec)
            f.importScope?.registerOwner('character', offSpec.chaId)
            setDatabaseLite(db)
            notifyCharacterImported(f.suppressSuccess)
            return
        }
        else{
            rejectCharacterImport(progress, language.errors.noData)
            return
        }
    }
    let db = getDatabase()
    if(!f.returnCharacter) db.statics.imports += 1

    if(f.name.endsWith('charx') || f.name.endsWith('jpg') || f.name.endsWith('jpeg')){
        console.log('reading charx')
        reportCharacterImport(progress, language.importProgress.readingCharx)

        const importer = new CharXImporter()
        importer.importScope = f.importScope
        importer.alertInfo = !progress
        importer.progressCallback = progress
            ? (done, total) => reportCharacterImport(
                progress,
                `${language.importProgress.savingAssets} (${done}/${total})`,
                total > 0 ? 5 + (done / total * 45) : 5,
            )
            : undefined
        await importer.parse(f.data)
        const cardData = importer.cardData
        if(!cardData){
            rejectCharacterImport(progress, language.errors.noData)
            return
        }
        const card:CharacterCardV3 = JSON.parse(cardData)
        if(card.spec !== 'chara_card_v3'){
            rejectCharacterImport(progress, language.errors.noData)
            return
        }
        let lorebook:loreBook[] = null
        if(importer.moduleData){
            const md = await readModule(Buffer.from(importer.moduleData), {
                onProgress: progress,
                importScope: f.importScope,
                confirmLowLevelAccess: false,
            })
            card.data.extensions ??= {}
            card.data.extensions.risuai ??= {}
            card.data.extensions.risuai.triggerscript = md.trigger ?? []
            card.data.extensions.risuai.customScripts = md.regex ?? []
            if(md.lorebook){
                lorebook = md.lorebook
            }
        }
        await importer.done()
        let v = await importCharacterCardSpec(
            card,
            undefined,
            'normal',
            importer.assets,
            lorebook,
            f.returnCharacter,
            progress,
            f.suppressSuccess,
            f.importScope,
        )
        if(f.returnCharacter){
            return v as any
        }
        let db = getDatabase()
        return db.characters.length - 1
    }

    if(!f.name.endsWith('png')){
        rejectCharacterImport(progress, language.errors.noData)
        return
    }
    

    reportCharacterImport(progress, language.importProgress.readingPng)
    await sleep(10)
    
    // const readed = PngChunk.read(img, ['chara'])?.['chara']
    let readedChara = ''
    let readedCCv3 = ''
    let img:Uint8Array
    let pngChunks = 0
    let readedPngChunks = 0

    {

        let readData:File | Uint8Array | ReadableStream<Uint8Array>
        if(f.data instanceof ReadableStream){
            const tee = f.data.tee()
            f.data = tee[0]
            readData = tee[1]
        }
        else{
            readData = f.data
        }

        const prereader = PngChunk.readGenerator(readData, {

        })

        for await(const chunk of prereader){
            if(chunk instanceof AppendableBuffer){
                break
            }
            if(chunk.key.startsWith('chara-ext-asset_')){
                pngChunks++
            }
        }
    }


    const readGenerator = PngChunk.readGenerator(f.data, {
        returnTrimed: true
    })
    const assets:{[key:string]:string} = {}
    let queueFetch:Promise<Response>[] = []
    let queueFetchKey:string[] = []
    let queueFetchData:Buffer[] = []
    for await (const chunk of readGenerator){
        if(!chunk){
            continue
        }
        if(chunk instanceof AppendableBuffer){
            img = chunk.buffer
            break
        }
        if(chunk.key === 'chara'){
            //For memory reason, limit to 5MB
            if(readedChara.length < 5 * 1024 * 1024){
                readedChara = chunk.value
            }
            continue
        }
        if(chunk.key === 'ccv3'){
            if(readedCCv3.length < 5 * 1024 * 1024){
                readedCCv3 = chunk.value
            }
            continue
        }
        if(chunk.key.startsWith('chara-ext-asset_')){
            const assetIndex = chunk.key.replace('chara-ext-asset_:', '').replace('chara-ext-asset_', '')
            const assetData = Buffer.from(chunk.value, 'base64')
            reportCharacterImport(
                progress,
                `${language.importProgress.savingEmbeddedAssets} (${readedPngChunks}/${pngChunks || '?'})`,
                pngChunks > 0 ? 5 + (readedPngChunks / pngChunks * 45) : null,
            )

            readedPngChunks++

            if(db.account?.useSync && f.lightningRealmImport){
                const id = await hasher(assetData)
                const xid = 'assets/' + id + '.png'
                queueFetchKey.push(assetIndex)
                queueFetchData.push(assetData)
                queueFetch.push(fetch('https://sv.risuai.xyz/rs/' + xid))
                assets[assetIndex] =  'xid:' + xid
                if(queueFetch.length > 10){
                    const res = await Promise.all(queueFetch)
                    for(let i=0;i<res.length;i++){
                        if(res[i].status !== 200){
                            const assetId = await saveAsset(queueFetchData[i])
                            assets[queueFetchKey[i]] = assetId
                        }
                        else{
                            assets[queueFetchKey[i]] = assets[queueFetchKey[i]].replace('xid:', '')
                        }
                    }
                    queueFetch = []
                    queueFetchKey = []
                    queueFetchData = []
                }
                continue
            }


            const assetId = await saveAsset(assetData, '', '', f.importScope)
            assets[assetIndex] = assetId
        }
    }

    if(queueFetch.length > 0){
        const res = await Promise.all(queueFetch)
        for(let i=0;i<res.length;i++){
            if(res[i].status !== 200){
                const assetId = await saveAsset(queueFetchData[i])
                assets[queueFetchKey[i]] = assetId
            }
            else{
                assets[queueFetchKey[i]] = assets[queueFetchKey[i]].replace('xid:', '')
            }
        }
        queueFetch = []
        queueFetchKey = []
        queueFetchData = []
    }

    if(!readedChara && !readedCCv3){
        rejectCharacterImport(progress, language.errors.noData)
        return
    }

    if(readedCCv3){
        readedChara = readedCCv3
    }

    if(!img){
        rejectCharacterImport(progress, language.errors.noData)
        return
    }

    if(readedChara.startsWith('rcc||')){
        const parts = readedChara.split('||')
        const type = parts[1]
        if(type === 'rccv1'){
            if(parts.length !== 5){
                rejectCharacterImport(progress, language.errors.noData)
                return
            }
            const encrypted = Buffer.from(parts[2], 'base64')
            const hashed = await hasher(encrypted)
            if(hashed !== parts[3]){
                rejectCharacterImport(progress, language.errors.noData)
                return
            }
            const metaData:RccCardMetaData = JSON.parse(Buffer.from(parts[4], 'base64').toString('utf-8'))
            if(metaData.usePassword){
                const password = await alertInput(language.inputCardPassword, undefined, undefined, { hideText: true })
                if(!password){
                    return
                }
                else{
                    try {
                        const decrypted = await decryptBuffer(encrypted, password)         
                        const charaData:CharacterCardV2Risu = JSON.parse(Buffer.from(decrypted).toString('utf-8'))
                        if(await importCharacterCardSpec(charaData, img, "normal", assets, null, false, progress, f.suppressSuccess, f.importScope)){
                            let db = getDatabase()
                            return db.characters.length - 1
                        }
                        else{
                            throw new Error('Error while importing')
                        }
                    } catch (error) {
                        rejectCharacterImport(progress, language.errors.wrongPassword)
                        return
                    }
                }
            }
            else{
                const decrypted = await decryptBuffer(encrypted, 'RISU_NONE')
                try {
                    const charaData:CharacterCardV2Risu = JSON.parse(Buffer.from(decrypted).toString('utf-8'))
                    if(await importCharacterCardSpec(charaData, img, "normal", assets, null, false, progress, f.suppressSuccess, f.importScope)){
                        let db = getDatabase()
                        return db.characters.length - 1
                    }   
                } catch (error) {
                    rejectCharacterImport(progress, language.errors.noData)
                    return
                }
            }

        }
    }
    const parsed = JSON.parse(Buffer.from(readedChara, 'base64').toString('utf-8'))
    //fix readedChara version pointing number instead of string because of previous version
    if(typeof (parsed as CharacterCardV2Risu)?.data?.character_version === 'number'){
        (parsed as CharacterCardV2Risu).data.character_version = (parsed as CharacterCardV2Risu).data.character_version.toString()
    }

    if(parsed.spec !== 'chara_card_v2' && parsed.spec !== 'chara_card_v3'){
        const charaData:OldTavernChar = JSON.parse(Buffer.from(readedChara, 'base64').toString('utf-8'))
        const imgp = await saveAsset(img, '', '', f.importScope)
        const offSpec = convertOffSpecCards(charaData, imgp)
        appendImportedCharacter(db, offSpec)
        f.importScope?.registerOwner('character', offSpec.chaId)
        setDatabaseLite(db)
        notifyCharacterImported(f.suppressSuccess)
        return db.characters.length - 1
    }
    const imported = await importCharacterCardSpec(
        parsed,
        img,
        "normal",
        assets,
        null,
        f.returnCharacter,
        progress,
        f.suppressSuccess,
        f.importScope,
    )
    if(f.returnCharacter){
        return (imported || null) as any
    }
    
    db = getDatabase()
    return db.characters.length - 1
    
}

async function fetchRealmInfo(realmPath: string): Promise<hubType> {
    const res = await fetch(`${hubURL}/hub/info/${realmPath}`)
    if(res.status !== 200){
        throw new Error(await res.text())
    }

    return await res.json()
}

function canAccessRealmCreator(creator?: string): boolean {
    if(isRealmCreatorBlocked(DBState.db.blockedRealmCreators ?? [], creator)){
        alertNormal(language.realmCreatorBlocked)
        return false
    }

    return true
}

export const getRealmInfo = async (realmPath:string) => {
    const url = new URL(location.href);
    url.searchParams.delete('realm');
    window.history.pushState(null, '', url.toString());

    if(!(await alertTOS())){
        return
    }

    try {
        const realmInfo = await fetchRealmInfo(realmPath)
        if(!canAccessRealmCreator(realmInfo.creator)){
            return
        }
        showRealmInfoStore.set(realmInfo)
    } catch (error) {
        notifyError(error)
    }
}

export const showRealmInfoStore:Writable<null|hubType> = writable(null)

// Returns false when the file type is not importable or the import failed.
export async function importFileByName(name:string, data:Uint8Array):Promise<boolean> {
    if(isModuleCharxName(name)){
        return Boolean(await importModuleFile({ name, data }))
    }
    if(name.endsWith('.charx') || name.endsWith('.jpg') || name.endsWith('.jpeg') || name.endsWith('.png')){
        // importCharacterProcess returns the last index even when the user
        // declines the card, so count the characters instead.
        const before = getDatabase().characters.length
        await importCharacterProcess({
            name: name,
            data: data
        })
        return getDatabase().characters.length > before
    }
    if(name.endsWith('.risupreset') || name.endsWith('.risup')){
        await importPreset({
            name: name,
            data: data
        })
        openSettings(SettingsRoute.ChatBot)
        notifySuccess(language.successImport)
        return true
    }
    if(name.endsWith('risum')){
        // View, not copy: asset modules can be hundreds of MB.
        const md = await readModule(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
        // readModule has already told the user why.
        if(!md){
            return false
        }
        md.id = v4()
        addModuleToDatabase(md, { received: true })
        notifySuccess(language.successImport)
        openSettings(SettingsRoute.Module)
        return true
    }
    return false
}

export async function characterURLImport() {
    const realmPath = (new URLSearchParams(location.search)).get('realm')
    try {
        if(realmPath){
           getRealmInfo(realmPath)
        }
    } catch (error) {
        
    }

    const charPath = (new URLSearchParams(location.search)).get('charahub')
    try {
        if(charPath){
            alertWait('Loading from Chub...')
            const url = new URL(location.href);
            url.searchParams.delete('charahub');
            window.history.pushState(null, '', url.toString());
            const chara = await fetch("https://api.chub.ai/api/characters/download", {
                method: "POST",
                body: JSON.stringify({
                    "format": "tavern",
                    "fullPath": charPath,
                    "version": "main"
                }),
                headers: {
                    "content-type": "application/json"
                }
            })
            const img = new Uint8Array(await chara.arrayBuffer())
            await importCharacterProcess({
                name: 'charahub.png',
                data: img
            })
        }
    } catch (error) {
        notifyError(language.errors.noData)
        return null
    }


    const hash = location.hash
    if(hash.startsWith('#import=')){
        location.hash = ''
        const url = hash.replace('#import=', '')
        try {
            const res = await fetch(url, {
                method: 'GET',
            })
            const data = new Uint8Array(await res.arrayBuffer())
            await importFileByName(getFileName(res), data)
            checkCharOrder()
        } catch (error) {
            notifyError(language.errors.noData)
            return null
        }
    }
    if(hash.startsWith('#import_module=')){
        const data = hash.replace('#import_module=', '')
        const importData = JSON.parse(Buffer.from(decodeURIComponent(data), 'base64').toString('utf-8'))
        importData.id = v4()
        delete importData.mcp

        // Asked only when "allow low-level access on import" is turned off (on by default).
        if(importData.lowLevelAccess && getDatabase().nodeOnlyAutoAllowLowLevelImport === false){
            const conf = await alertConfirm(language.lowLevelAccessConfirm, { stayOpen: true })
            if(!conf){
                return false
            }
        }
        addModuleToDatabase(importData, { received: true })
        notifySuccess(language.successImport)
        openSettings(SettingsRoute.Module)
        return
    }
    if(hash.startsWith('#import_preset=')){
        const data = hash.replace('#import_preset=', '')
        const importData =Buffer.from(decodeURIComponent(data), 'base64')
        await importPreset({
            name: 'imported.risupreset',
            data: importData
        })
        openSettings(SettingsRoute.ChatBot)
        return
    }
    if(hash.startsWith('#share_character')){
        const data = await fetch("/sw/share/character")
        if(data.status !== 200){
            return
        }
        const charx = new Uint8Array(await data.arrayBuffer())
        await importCharacterProcess({
            name: 'shared.charx',
            data: charx
        })
    }
    if(hash.startsWith('#share_module')){
        const data = await fetch("/sw/share/module")
        if(data.status !== 200){
            return
        }
        const module = new Uint8Array(await data.arrayBuffer())
        const md = await readModule(Buffer.from(module))
        md.id = v4()
        addModuleToDatabase(md, { received: true })
        notifySuccess(language.successImport)
        openSettings(SettingsRoute.Module)
    }
    if(hash.startsWith('#share_preset')){
        const data = await fetch("/sw/share/preset")
        if(data.status !== 200){
            return
        }
        const preset = new Uint8Array(await data.arrayBuffer())
        await importPreset({
            name: 'shared.risup',
            data: preset
        })
        openSettings(SettingsRoute.ChatBot)
    }
    if ("launchQueue" in window) {
        const handleFiles = async (files:FileSystemFileHandle[]) => {
            for(const f of files){
                const file = await f.getFile()
                const data = new Uint8Array(await file.arrayBuffer())
                await importFileByName(f.name, data);
            }
        }
        //@ts-expect-error launchQueue is File Handling API for PWA, not yet in TypeScript's Window interface
        window.launchQueue.setConsumer((launchParams) => {
            if (launchParams.files && launchParams.files.length) {
                const files = launchParams.files as FileSystemFileHandle[]
                handleFiles(files)
            }
        });
    }

    function getFileName(res : Response) : string {
        return getFromContent(res.headers.get('content-disposition')) || getFromURL(res.url);
    
        function getFromContent(contentDisposition : string) {
            if (!contentDisposition) return null;
            const pattern = /filename\*=UTF-8''([^"';\n]+)|filename[^;\n=]*=["']?([^"';\n]+)["']?/;
            const matches = contentDisposition.match(pattern);
            if (matches) {
                if (matches[1]) {
                    return decodeURIComponent(matches[1]);
                } else if (matches[2]) {
                    return matches[2];
                }
            }
            return null;
        }
        
        function getFromURL(url : string) : string {
            try {
                const path = new URL(url).pathname;
                return path.substring(path.lastIndexOf('/') + 1);
            } catch {
                return "";
            }
        }
    }
}


function convertOffSpecCards(charaData:OldTavernChar|CharacterCardV2Risu, imgp:string|undefined = undefined):character{
    const data = charaData.spec_version === '2.0' ? charaData.data : charaData
    const charbook = charaData.spec_version === '2.0' ? charaData.data.character_book : null
    let lorebook:loreBook[] = []
    let loresettings:undefined|loreSettings = undefined
    let loreExt:undefined|any = undefined
    if(charbook){
        const a = convertCharbook({
            lorebook,
            charbook,
            loresettings,
            loreExt
        })

        lorebook = a.lorebook
        loresettings = a.loresettings
        loreExt = a.loreExt
    }

    return {
        name: data.name ?? 'unknown name',
        firstMessage: data.first_mes ?? 'unknown first message',
        desc:  data.description ?? '',
        notes: '',
        chats: [{
            message: [],
            note: '',
            name: 'Chat 1',
            localLore: [],
            // An id from the start: the save path uploads only chats that have one.
            id: v4(),
            ...newChatModelDefaults()
        }],
        chatPage: 0,
        image: imgp,
        emotionImages: [],
        bias: [],
        globalLore: lorebook,
        viewScreen: 'none',
        chaId: uuidv4(),
        sdData: defaultSdDataFunc(),
        utilityBot: false,
        customscript: [],
        exampleMessage: data.mes_example,
        creatorNotes:'',
        systemPrompt: (charaData.spec_version === '2.0' ? charaData.data.system_prompt : '') ?? '',
        postHistoryInstructions: (charaData.spec_version === '2.0' ? charaData.data.post_history_instructions : '') ?? '',
        alternateGreetings:[],
        tags:[],
        creator:"",
        characterVersion: '',
        personality: data.personality ?? '',
        scenario:data.scenario ?? '',
        firstMsgIndex: -1,
        replaceGlobalNote: "",
        triggerscript: [],
        additionalText: '',
        loreExt: loreExt,
        loreSettings: loresettings,
        chatFolders: []
        
    }
}

export async function exportChar(charaID:number):Promise<string> {
    const db = getDatabase({snapshot: true})
    let char = safeStructuredClone(db.characters[charaID])

    if(!char.image){
        const res = await fetch('/none.webp')
        const data = new Uint8Array(await res.arrayBuffer())
        char.image = await saveAsset(data)
    }

    const option = await alertCardExport('', char.license ?? '')
    // Without an onProgress the exporter drives a blocking modal; reporting into
    // the background task toast keeps the app usable while assets are written.
    if(option.type === ''){
        const type = option.type2 === 'json' ? 'json' : (option.type2 === 'charx' ? 'charx' : option.type2 === 'charxJpeg' ? 'charxJpeg' : 'png')
        void runExportTask(char.name, (report) => exportCharacterCard(char, type, {spec: 'v3', onProgress: adaptLegacyProgress(report)}))
    }
    else if(option.type === 'ccv2'){
        void runExportTask(char.name, (report) => exportCharacterCard(char, 'png', {spec: 'v2', onProgress: adaptLegacyProgress(report)}))
    }
    else if(option.type === 'rcc'){
        // A Risu-only card (rccCard.ts). The license chosen for it rides inside
        // the encrypted card, so it cannot be cut out before import; the bot
        // here keeps its own (char is a copy).
        char.license = option.license ?? ''
        void runExportTask(char.name, (report) => exportCharacterCard(char, 'png', {spec: 'v3', rcc: {password: option.password ?? ''}, onProgress: adaptLegacyProgress(report)}))
    }
    else if(option.type !== ''){
        return option.type
    }
    return ''
}

async function readCardExportImage(image?: string) {
    if(image){
        try{
            const img = await readImage(image)
            if(img?.length){
                return img
            }
        } catch (e) {
            console.warn('readCardExportImage: failed to read character image, falling back to none.webp', e)
        }
    }

    const res = await fetch('/none.webp')
    if(!res.ok){
        throw new Error(`Failed to load fallback character image: ${res.status} ${res.statusText}`)
    }
    const fallbackImage = new Uint8Array(await res.arrayBuffer())
    if(!fallbackImage.length){
        throw new Error('Failed to load fallback character image: empty response')
    }
    return fallbackImage
}


async function importCharacterCardSpec<T extends boolean = false>(
    card:CharacterCardV2Risu|CharacterCardV3,
    img?:Uint8Array,
    mode:'hub'|'normal' = 'normal',
    assetDict:{[key:string]:string} = {},
    overrideLorebook: loreBook[] = null,
    returnValue:T = false as T,
    progress?:ImportProgressReporter,
    suppressSuccess:boolean = false,
    importScope?:ImportWriteScope,
):Promise<T extends true ? character|false : boolean>{
    if(!card ||(card.spec !== 'chara_card_v2' && card.spec !== 'chara_card_v3' )){
        return false
    }

    console.log(`Importing ${card.spec}, mode is ${mode}`)

    const data = card.data
    reportCharacterImport(progress, language.importProgress.savingProfileImage, 52)
    let im = img ? await saveAsset(img, '', '', importScope) : undefined
    let db = getDatabase()

    const risuext = safeStructuredClone(data.extensions.risuai)
    let emotions:[string, string][] = []
    let bias:[string, number][] = []
    let viewScreen: "none" | "emotion" | "imggen" = 'none'
    let customScripts:customscript[] = []
    let utilityBot = false
    let sdData = defaultSdDataFunc()
    let extAssets:[string,string,string][] = []
    let ccAssets:{
        type: string
        uri: string
        name: string
        ext: string
    }[] = []
    
    let vits:null|OnnxModelFiles = null
    if(risuext && card.spec === 'chara_card_v2'){
        if(risuext.emotions){
            for(let i=0;i<risuext.emotions.length;i++){
                reportCharacterImport(
                    progress,
                    `${language.importProgress.savingEmotions} (${i + 1}/${risuext.emotions.length})`,
                    55 + (i / Math.max(1, risuext.emotions.length) * 12),
                )
                await sleep(10)
                if(risuext.emotions[i][1].startsWith('__asset:')){
                    const key = risuext.emotions[i][1].replace('__asset:', '')
                    const imgp = assetDict[key]
                    if(!imgp){
                        throw new Error('Error while importing, asset ' + key + ' not found')
                    }
                    emotions.push([risuext.emotions[i][0],imgp])
                    continue
                }
                const imgp = await saveAsset(mode === 'hub' ? (await getHubResources(risuext.emotions[i][1])) : Buffer.from(risuext.emotions[i][1], 'base64'), '', '', importScope)
                emotions.push([risuext.emotions[i][0],imgp])
            }
        }
        if(risuext.additionalAssets){
            for(let i=0;i<risuext.additionalAssets.length;i++){
                reportCharacterImport(
                    progress,
                    `${language.importProgress.savingAdditionalAssets} (${i + 1}/${risuext.additionalAssets.length})`,
                    68 + (i / Math.max(1, risuext.additionalAssets.length) * 17),
                )

                if(i % 100 === 0){
                    await sleep(10)
                }
                let fileName = ''
                if(risuext.additionalAssets[i].length >= 3)
                    fileName = risuext.additionalAssets[i][2]
                if(risuext.additionalAssets[i][1].startsWith('__asset:')){
                    const key = risuext.additionalAssets[i][1].replace('__asset:', '')
                    const imgp = assetDict[key]
                    if(!imgp){
                        throw new Error('Error while importing, asset ' + key + ' not found')
                    }
                    extAssets.push([risuext.additionalAssets[i][0],imgp,fileName])
                    continue
                }
                const imgp = await saveAsset(mode === 'hub' ? (await getHubResources(risuext.additionalAssets[i][1])) :Buffer.from(risuext.additionalAssets[i][1], 'base64'), '', fileName, importScope)
                extAssets.push([risuext.additionalAssets[i][0],imgp,fileName])
            }
        }
        if(risuext.vits){
            const keys = Object.keys(risuext.vits)
            for(let i=0;i<keys.length;i++){
                reportCharacterImport(
                    progress,
                    `${language.importProgress.savingVoiceAssets} (${i + 1}/${keys.length})`,
                    86 + (i / Math.max(1, keys.length) * 8),
                )
                await sleep(10)
                const key = keys[i]
                if(risuext.vits[key].startsWith('__asset:')){
                    const rkey = risuext.vits[key].replace('__asset:', '')
                    const imgp = assetDict[rkey]
                    if(!imgp){
                        throw new Error('Error while importing, asset ' + rkey + ' not found')
                    }
                    risuext.vits[key] = imgp
                    continue
                }
                const imgp = await saveAsset(mode === 'hub' ? (await getHubResources(risuext.vits[key])) : Buffer.from(risuext.vits[key], 'base64'), '', '', importScope)
                risuext.vits[key] = imgp
            }

            if(keys.length > 0){
                vits = {
                    name: "Imported VITS",
                    files: risuext.vits,
                    id: uuidv4().replace(/-/g, '')
                }
            }


        }

        if(risuext){
            bias = risuext.bias ?? bias
            viewScreen = risuext.viewScreen ?? viewScreen
            customScripts = risuext.customScripts ?? customScripts
            utilityBot = risuext.utilityBot ?? utilityBot
            sdData = risuext.sdData ?? sdData
        }
    }
    if(card.spec === 'chara_card_v3'){
        const data = card.data //required for type checking
        if(data.assets){
            for(let i=0;i<data.assets.length;i++){
                reportCharacterImport(
                    progress,
                    `${language.importProgress.savingCardAssets} (${i + 1}/${data.assets.length})`,
                    55 + (i / Math.max(1, data.assets.length) * 39),
                )
                if(i % 100 === 0){
                    await sleep(10)
                    importScope?.check()
                }
                let fileName = ''
                let imgp = ''
                if(data.assets[i].name){
                    fileName = data.assets[i].name
                }
                if(data.assets[i].uri.startsWith('__asset:')){
                    const key = data.assets[i].uri.replace('__asset:', '')
                    imgp = assetDict[key]
                    if(!imgp){
                        throw new Error('Error while importing, asset ' + key + ' not found')
                    }
                }
                else if(data.assets[i].uri === 'ccdefault:'){
                    imgp = im
                }
                else if(data.assets[i].uri.startsWith('embeded://')){
                    const key = data.assets[i].uri.replace('embeded://', '')
                    imgp = assetDict[key]
                    if(!imgp){
                        throw new Error('Error while importing, asset ' + key + ' not found')
                    }
                }
                else if(data.assets[i].uri.startsWith('data:')){
                    //data uri
                    const b64 = data.assets[i].uri.split(',')[1]
                    if(b64.length < 50 * 1024 * 1024){
                        imgp = await saveAsset(Buffer.from(b64, 'base64'), '', '', importScope)
                    }
                    else{
                        if(progress){
                            notifyError('Data URI too large')
                        }
                        else{
                            alertError('Data URI too large')
                        }
                        continue
                    }
                }
                else{
                    continue
                }
                if(data.assets[i].type === 'emotion'){
                    emotions.push([fileName,imgp])
                }
                else if(data.assets[i].type === 'x-risu-asset'){
                    extAssets.push([fileName,imgp, data.assets[i].ext ?? 'unknown'])
                }
                else if(data.assets[i].type === 'icon' && data.assets[i].name === 'main'){
                    im = imgp
                }
                else{
                    ccAssets.push({
                        type: data.assets[i].type ?? 'asset',
                        uri: imgp,
                        name: fileName,
                        ext: data.assets[i].ext ?? 'unknown'
                    })
                }
            }
        }

        if(risuext){
            bias = risuext.bias ?? bias
            viewScreen = risuext.viewScreen ?? viewScreen
            customScripts = risuext.customScripts ?? customScripts
            utilityBot = risuext.utilityBot ?? utilityBot
            sdData = risuext.sdData ?? sdData
        }
    }

    // Asked only when "allow low-level access on import" is turned off (on by default).
    if(risuext && risuext?.lowLevelAccess && getDatabase().nodeOnlyAutoAllowLowLevelImport === false){
        const conf = await alertConfirm(language.lowLevelAccessConfirm, { stayOpen: true })
        if(!conf){
            return false
        }
    }
    const charbook = data.character_book
    let lorebook:loreBook[] = overrideLorebook ?? []
    let loresettings:undefined|loreSettings = undefined
    let loreExt:undefined|any = undefined
    if(charbook){
        const a = convertCharbook({
            lorebook: overrideLorebook ? [] : lorebook,
            charbook,
            loresettings,
            loreExt
        })

        if(!overrideLorebook){
            lorebook = a.lorebook
        }
        loresettings = a.loresettings
        loreExt = a.loreExt
    }

    let ext = safeStructuredClone(data?.extensions ?? {})
    delete (ext as Record<string, unknown>).pocketrisu

    for(const key in ext){
        if(key === 'risuai'){
            delete ext[key]
        }
        if(key === 'depth_prompt'){
            delete ext[key]
        }
    }

    let char:character = {
        name: data.name ?? '',
        firstMessage: data.first_mes ?? '',
        desc: data.description ?? '',
        notes: '',
        chats: [{
            message: [],
            note: '',
            name: 'Chat 1',
            localLore: [],
            // An id from the start: the save path uploads only chats that have one.
            id: v4(),
            ...newChatModelDefaults()
        }],
        chatPage: 0,
        image: im,
        emotionImages: emotions,
        bias: bias,
        globalLore: lorebook, //lorebook
        nodeOnlyKo: validKoMap((data.extensions as any)?.pocketrisu?.ko),
        viewScreen: viewScreen,
        chaId: uuidv4(),
        sdData: sdData,
        utilityBot: utilityBot,
        customscript: customScripts,
        exampleMessage: data.mes_example ?? '',
        creatorNotes:data.creator_notes ?? '',
        systemPrompt:data.system_prompt ?? '',
        postHistoryInstructions:'',
        alternateGreetings:data.alternate_greetings ?? [],
        tags:data.tags ?? [],
        creator:data.creator ?? '',
        characterVersion: `${data.character_version}` || '',
        personality:data.personality ?? '',
        scenario:data.scenario ?? '',
        firstMsgIndex: -1,
        removedQuotes: false,
        loreSettings: loresettings,
        loreExt: loreExt,
        additionalData: {
            tag: data.tags ?? [],
            creator: data.creator,
            character_version: data.character_version
        },
        additionalAssets: extAssets,
        replaceGlobalNote: data.post_history_instructions ?? '',
        backgroundHTML: data?.extensions?.risuai?.backgroundHTML,
        license: data?.extensions?.risuai?.license,
        triggerscript: data?.extensions?.risuai?.triggerscript ?? [],
        private: data?.extensions?.risuai?.private ?? false,
        additionalText: data?.extensions?.risuai?.additionalText ?? '',
        virtualscript: '', //removed dude to security issue
        extentions: ext ?? {},
        largePortrait: data?.extensions?.risuai?.largePortrait ?? (!data?.extensions?.risuai),
        inlayViewScreen: data?.extensions?.risuai?.inlayViewScreen ?? false,
        newGenData: data?.extensions?.risuai?.newGenData ?? undefined,
        vits: vits,
        ttsMode: vits ? 'vits' : 'normal',
        imported: true,
        source: card?.data?.extensions?.risuai?.source ?? [],
        ccAssets: ccAssets,
        lowLevelAccess: risuext?.lowLevelAccess ?? false,
        defaultVariables: data?.extensions?.risuai?.defaultVariables ?? '',
        chatFolders: [],
        prebuiltAssetCommand: data?.extensions?.risuai?.prebuiltAssetCommand ?? '',
        prebuiltAssetExclude: data?.extensions?.risuai?.prebuiltAssetExclude ?? [],
        prebuiltAssetStyle: data?.extensions?.risuai?.prebuiltAssetStyle ?? '',
        customModuleToggle: data?.extensions?.risuai?.toggles ?? '',
        moduleNamespace: data?.extensions?.risuai?.moduleNamespace,
        hideChatIcon: data?.extensions?.risuai?.hideChatIcon ?? false,
        onboarding: normalizeOnboarding(data?.extensions?.risuai?.onboarding),
    }

    if(card.spec === 'chara_card_v3'){
        char.group_only_greetings = card.data.group_only_greetings ?? []
        char.nickname = card.data.nickname ?? ''
        char.source = card.data.source ?? card.data?.extensions?.risuai?.source ?? []
        char.creation_date = card.data.creation_date ?? 0
        char.modification_date = card.data.modification_date ?? 0
    }

    if(returnValue){
        return char as any
    }

    reportCharacterImport(progress, language.importProgress.addingCharacter, 98)
    // Nothing awaits between this check and the append, so a cancel either
    // stops the import here or the character is registered for the rollback.
    importScope?.check()
    appendImportedCharacter(db, char)
    importScope?.registerOwner('character', char.chaId)
    notifyCharacterImported(suppressSuccess)
    return true as any

}

function convertCharbook(arg:{
    lorebook:loreBook[]
    charbook:CharacterBook
    loresettings:loreSettings
    loreExt:any
}){
    let {lorebook, loresettings, loreExt, charbook} = arg
    if((!checkNullish(charbook.recursive_scanning)) &&
        (!checkNullish(charbook.scan_depth)) &&
        (!checkNullish(charbook.token_budget))){
        loresettings = {
            tokenBudget:charbook.token_budget,
            scanDepth:charbook.scan_depth,
            recursiveScanning: charbook.recursive_scanning,
            fullWordMatching: charbook?.extensions?.risu_fullWordMatching ?? false,
        }
    }

    loreExt = charbook.extensions

    for(const book of charbook.entries){
        let content = book.content

        if(book.use_regex && !book.keys?.[0]?.startsWith('/')){
            book.use_regex = false
        }

        //extention migration
        // Clone so the delete-based migration below can't strip fields from the
        // source card object, which may be converted again (e.g. import retry).
        const extensions = safeStructuredClone(book.extensions ?? {})
        delete extensions.pocketrisu_ko

        if(extensions.useProbability && extensions.probability !== undefined && extensions.probability !== 100){
            content = `@@probability ${extensions.probability}\n` + content
            delete extensions.useProbability
            delete extensions.probability
        }
        if(extensions.position === 4 && typeof extensions.depth === 'number' && typeof(extensions.role) === 'number'){
            content = `@@depth ${extensions.depth}\n@@role ${['system','user','assistant'][extensions.role]}\n` + content
            delete extensions.position
            delete extensions.depth
            delete extensions.role
        }
        if(typeof(extensions.selectiveLogic) === 'number' && book.secondary_keys && book.secondary_keys.length > 0){
            switch(extensions.selectiveLogic){
                case 0:{
                    if(!book.secondary_keys || book.secondary_keys.length === 0){
                        book.selective = false
                    }
                    break
                }
                case 1:{
                    book.selective = false
                    content = `@@exclude_keys_all ${book.secondary_keys.join(',')}\n` + content
                    break
                }
                case 2:{
                    book.selective = false
                    for(const secKey of book.secondary_keys){
                        content = `@@exclude_keys ${secKey}\n` + content
                    }
                    break
                }
                case 3:{
                    book.selective = false
                    for(const secKey of book.secondary_keys){
                        content = `@@additional_keys ${secKey}\n` + content
                    }
                    break
                }
            }
        }
        if(typeof extensions.delay === 'number' && extensions.delay > 0){
            content = `@@activate_only_after ${extensions.delay}\n` + content
            delete extensions.delay
        }
        if(extensions.match_whole_words === true){
            content = `@@match_full_word\n` + content
            delete extensions.match_whole_words
        }
        if(extensions.match_whole_words === false){
            content = `@@match_partial_word\n` + content
            delete extensions.match_whole_words
        }

        lorebook.push({
            key: book.keys.join(', '),
            secondkey: book.secondary_keys?.join(', ') ?? '',
            insertorder: book.insertion_order,
            comment: book.name ?? book.comment ?? "",
            content: content,
            nodeOnlyKo: validKoMap((book.extensions as any)?.pocketrisu_ko),
            mode: (book.mode as any) ?? "normal",
            alwaysActive: book.constant ?? false,
            selective: book.selective ?? false,
            extentions: {...extensions, risu_case_sensitive: book.case_sensitive},
            activationPercent: book.extensions?.risu_activationPercent,
            loreCache: book.extensions?.risu_loreCache ?? null,
            useRegex: book.use_regex ?? false,
            folder: book.folder
        })
    }

    return {
        lorebook,
        loresettings,
        loreExt
    }
}



function createBaseV2(char:character) {
    
    let charBook:charBookEntry[] = []
    for(const lore of char.globalLore){
        let ext:{
            risu_case_sensitive?: boolean;
            risu_activationPercent?: number
            risu_loreCache?: {
                key:string
                data:string[]
            }
        } = safeStructuredClone(lore.extentions ?? {})

        let caseSensitive = ext.risu_case_sensitive ?? false
        ext.risu_activationPercent = lore.activationPercent
        ext.risu_loreCache = lore.loreCache
        // KO-VIEW (2026-11-22): private reading text rides in an ignored card extension.
        const loreKo = validKoMap(lore.nodeOnlyKo)
        if (loreKo) (ext as Record<string, unknown>).pocketrisu_ko = loreKo

        charBook.push({
            keys: lore.key.split(',').map(r => r.trim()),
            secondary_keys: lore.selective ? lore.secondkey.split(',').map(r => r.trim()) : undefined,
            content: lore.content,
            extensions: ext,
            enabled: true,
            insertion_order: lore.insertorder,
            constant: lore.alwaysActive,
            selective:lore.selective,
            name: lore.comment,
            comment: lore.comment,
            case_sensitive: caseSensitive,
            mode: lore.mode ?? "normal",
            folder: lore.folder,
        })
    }
    char.loreExt ??= {}

    char.loreExt.risu_fullWordMatching = char.loreSettings?.fullWordMatching ?? false

    const card:CharacterCardV2Risu = {
        spec: "chara_card_v2",
        spec_version: "2.0",
        data: {
            name: char.name,
            description: char.desc ?? '',
            personality: char.personality ?? '',
            scenario: char.scenario ?? '',
            first_mes: char.firstMessage ?? '',
            mes_example: char.exampleMessage ?? '',
            creator_notes: char.creatorNotes ?? '',
            system_prompt: char.systemPrompt ?? '',
            post_history_instructions: char.replaceGlobalNote ?? '',
            alternate_greetings: char.alternateGreetings ?? [],
            character_book: {
                scan_depth: char.loreSettings?.scanDepth,
                token_budget: char.loreSettings?.tokenBudget,
                recursive_scanning: char.loreSettings?.recursiveScanning,
                extensions: char.loreExt ?? {},
                entries: charBook
            },
            tags: char.tags ?? [],
            creator: char.additionalData?.creator ?? '',
            character_version: `${char.additionalData?.character_version}` || '',
            extensions: {
                risuai: {
                    // emotions: char.emotionImages,
                    bias: char.bias,
                    viewScreen: char.viewScreen,
                    customScripts: char.customscript,
                    utilityBot: char.utilityBot,
                    sdData: char.sdData,
                    // additionalAssets: char.additionalAssets,
                    backgroundHTML: char.backgroundHTML,
                    license: char.license,
                    triggerscript: char.triggerscript,
                    additionalText: char.additionalText,
                    virtualscript: '', //removed dude to security issue
                    largePortrait: char.largePortrait,
                    inlayViewScreen: char.inlayViewScreen,
                    newGenData: char.newGenData,
                    vits: {}
                },
                depth_prompt: char.depth_prompt
            }
        }
    }

    if(char.extentions){
        for(const key in char.extentions){
            if(key === 'risuai' || key === 'depth_prompt'){
                continue
            }
            card.data.extensions[key] = char.extentions[key]
        }
    }
    const cardKo = validKoMap(char.nodeOnlyKo)
    if (cardKo) (card.data.extensions as Record<string, unknown>).pocketrisu = { ko: cardKo }
    return card
}


/** Replace a lazy asset manifest with a plain array copy (export/conversion). */
export async function hydrateCharacterAssets(char:character): Promise<character> {
    if (Array.isArray(char.additionalAssets) || !char.additionalAssetManifest) return char
    const hydrated = safeStructuredClone(char)
    hydrated.additionalAssets = await loadAssetManifestItems(char.additionalAssetManifest) as [string, string, string][]
    delete hydrated.additionalAssetManifest
    return hydrated
}

export async function exportCharacterCard(char:character, type:'png'|'json'|'charx'|'charxJpeg' = 'png', arg:{
    password?:string
    writer?:LocalWriter|VirtualWriter,
    spec?:'v2'|'v3'
    /** A V3 PNG whose card is Risu's encrypted rccv1 (rccCard.ts). */
    rcc?:{password?:string}
    onProgress?:(msg:string, pct:number) => void
} = {}) {
    char = await hydrateCharacterAssets(safeStructuredClone(char))
    let img = await readCardExportImage(char.image)
    const spec:'v2'|'v3' = arg.spec ?? 'v2' //backward compatibility
    const onProgress = arg.onProgress ?? ((msg:string, pct:number) => {
        if (pct >= 100) {
            alertStore.set({ type: 'wait', msg })
        } else {
            alertStore.set({ type: 'progress', msg, submsg: pct.toFixed(2) })
        }
    })
    try{
        char.image = ''
        img = type === 'png' ? (await reencodeImage(img)) : img
        const localWriter = arg.writer ?? (new LocalWriter())
        if(!arg.writer && type !== 'json'){
            const nameExt = {
                'png': ['Image File', 'png'],
                'json': ['JSON File', 'json'],
                'charx': ['CharX File', 'charx'],
                'charxJpeg': ['CharX Embeded Jpeg', 'jpeg']
            }
            const ext = nameExt[type]
            await (localWriter as LocalWriter).init(ext[0], [ext[1]])
        }
        const writer = (type === 'charx' || type === 'charxJpeg') ? (new CharXWriter(localWriter)) : type === 'json' ? (new BlankWriter()) : (new PngChunk.streamWriter(img, localWriter))
        await writer.init()
        if(writer instanceof CharXWriter && type === 'charxJpeg'){
            await writer.writeJpeg(img)
        }
        let assetIndex = 0
        if(spec === 'v2'){
            const card = await createBaseV2(char)
            if(card.data.extensions.risuai.emotions && card.data.extensions.risuai.emotions.length > 0){
                for(let i=0;i<card.data.extensions.risuai.emotions.length;i++){
                    onProgress('Loading... (Adding Emotions)', i / card.data.extensions.risuai.emotions.length * 100)
                    const key = card.data.extensions.risuai.emotions[i][1]
                    const rData = await readImage(key)
                    const b64encoded = Buffer.from(await compressImage(rData)).toString('base64')
                    assetIndex++
                    card.data.extensions.risuai.emotions[i][1] = `__asset:${assetIndex}`
                    await writer.write("chara-ext-asset_:" + assetIndex, b64encoded)
                }
            }
    
            
            if(card.data.extensions.risuai.additionalAssets && card.data.extensions.risuai.additionalAssets.length > 0){
                for(let i=0;i<card.data.extensions.risuai.additionalAssets.length;i++){
                    onProgress('Loading... (Adding Additional Assets)', i / card.data.extensions.risuai.additionalAssets.length * 100)
                    const key = card.data.extensions.risuai.additionalAssets[i][1]
                    const rData = await readImage(key)
                    const b64encoded = Buffer.from(await compressImage(rData)).toString('base64')
                    assetIndex++
                    card.data.extensions.risuai.additionalAssets[i][1] = `__asset:${assetIndex}`
                    await writer.write("chara-ext-asset_:" + assetIndex, b64encoded)
                }
            }
    
            if(char.vits && char.ttsMode === 'vits'){
                const keys = Object.keys(char.vits.files)
                for(let i=0;i<keys.length;i++){
                    onProgress('Loading... (Adding VITS)', i / keys.length * 100)
                    const key = keys[i]
                    const rData = await loadAsset(char.vits.files[key])
                    const b64encoded = Buffer.from(rData).toString('base64')
                    assetIndex++
                    card.data.extensions.risuai.vits[key] = `__asset:${assetIndex}`
                    await writer.write("chara-ext-asset_:" + assetIndex, b64encoded)
                }
            }
            if(type === 'json'){
                await downloadFile(`${char.name.replace(/[<>:"/\\|?*\.\,]/g, "")}_export.json`, Buffer.from(JSON.stringify(card, null, 4), 'utf-8'))
                notifySuccess(language.successExport)
                return
            }
    
            await sleep(10)
            onProgress('Loading... (Writing)', 100)

            await writer.write("chara", Buffer.from(JSON.stringify(card)).toString('base64'))     
        }
        else if(spec === 'v3'){
            const card = createBaseV3(char)
            const seenPaths = new Set<string>()
            if(card.data.assets && card.data.assets.length > 0){
                for(let i=0;i<card.data.assets.length;i++){
                    onProgress('Loading... (Adding Assets)', i / card.data.assets.length * 100)
                    let key = card.data.assets[i].uri
                    let rData:Uint8Array
                    if(key === 'ccdefault:' && type !== 'png'){
                        key = char.image
                        rData = img
                    }
                    else if(isKnownUri(key)){
                        continue
                    }
                    else{
                        rData = await readImage(key)
                    }
                    assetIndex++
                    if(type === 'png'){
                        const b64encoded = Buffer.from(await compressImage(rData)).toString('base64')
                        card.data.assets[i].uri = `__asset:${assetIndex}`
                        await writer.write("chara-ext-asset_:" + assetIndex, b64encoded)
                    }
                    else if(type === 'json'){
                        const b64encoded = Buffer.from(await compressImage(rData)).toString('base64')
                        card.data.assets[i].uri = `data:application/octet-stream;base64,${b64encoded}`
                    }
                    else{
                        let type = 'other'
                        let itype = 'other'
                        switch(card.data.assets[i].type){
                            case 'emotion':
                                type = 'emotion'
                                break
                            case 'background':
                                type = 'background'
                                break
                            case 'user_icon':
                                type = 'user_icon'
                                break
                            case 'icon':
                                type = 'icon'
                                break
                        }
                        switch(card.data.assets[i].ext){
                            case 'png':
                            case 'jpg':
                            case 'jpeg':
                            case 'gif':
                            case 'webp':
                            case 'avif':
                                itype = 'image'
                                break
                            case 'mp3':
                            case 'wav':
                            case 'ogg':
                            case 'flac':
                                itype = 'audio'
                                break
                            case 'mp4':
                            case 'webm':
                            case 'mov':
                            case 'avi':
                            case 'mkv':
                                itype = 'video'
                                break
                            case 'mmd':
                            case 'obj':
                                itype = 'model'
                                break
                            case 'safetensors':
                            case 'cpkt':
                            case 'onnx':
                                itype = 'ai'
                                break
                            case 'otf':
                            case 'ttf':
                            case 'woff':
                            case 'woff2':
                                itype = 'fonts'
                                break
                            case 'js':
                            case 'ts':
                            case 'lua':
                                itype = 'code'
                        }

                        let path = ''
                        let name = card.data.assets[i].name || `asset_${assetIndex}`
                        if(name.length > 100){
                            name = name.substring(0,100)
                        }
                        const ext = card.data.assets[i].ext === 'unknown' ? 'png' : card.data.assets[i].ext
                        const baseDir = card.data.assets[i].ext === 'unknown'
                            ? `assets/${type}/image`
                            : `assets/${type}/${itype}`

                        // Generate unique path to avoid duplicate filenames
                        let uniqueName = name
                        let suffix = 0
                        while(seenPaths.has(`${baseDir}/${uniqueName}.${ext}`)){
                            suffix++
                            uniqueName = `${name}_${suffix}`
                        }
                        path = `${baseDir}/${uniqueName}.${ext}`
                        seenPaths.add(path)

                        card.data.assets[i].uri = 'embeded://' + path
                        const imageType = getImageType(rData)
                        const metaPath = `x_meta/${uniqueName}.json`
                        if(imageType === 'PNG' && writer instanceof CharXWriter){
                            const metadatas:Record<string,string> = {}
                            const gen = PngChunk.readGenerator(rData)
                            for await (const chunk of gen){
                                if(!chunk || chunk instanceof AppendableBuffer){
                                    continue
                                }
                                metadatas[chunk.key] = chunk.value
                            }
                            if(Object.keys(metadatas).length > 0){
                                await writer.write(metaPath, Buffer.from(JSON.stringify(metadatas, null, 4)), 6)
                            }
                            else{
                                await writer.write(metaPath, Buffer.from(JSON.stringify({
                                    'type': imageType
                                }), 'utf-8'), 6)
                            }
                        }
                        else{
                            await writer.write(metaPath, Buffer.from(JSON.stringify({
                                'type': imageType
                            }), 'utf-8'), 6)
                        }
                        await writer.write(path, Buffer.from(await compressImage(rData)))
                    }
                }
            }
            if(type === 'json'){
                await downloadFile(`${char.name.replace(/[<>:"/\\|?*\.\,]/g, "")}_export.json`, Buffer.from(JSON.stringify(card, null, 4), 'utf-8'))
                notifySuccess(language.successExport)
                return
            }

            await sleep(10)
            onProgress('Loading... (Writing)', 100)

            if(type === 'charx' || type === 'charxJpeg'){
                const md:RisuModule = {
                    name: `${char.name} Module`,
                    description: "Module for " + char.name,
                    id: v4(),
                    trigger: card.data.extensions.risuai.triggerscript ?? [],
                    regex: card.data.extensions.risuai.customScripts ?? [],
                    lorebook: char.globalLore ?? [],
                }
                delete card.data.extensions.risuai.triggerscript
                delete card.data.extensions.risuai.customScripts
                await writer.write("module.risum", await exportModuleLegacy(md, {
                    alertEnd: false,
                    saveData: false
                }))
                await writer.write("card.json", Buffer.from(JSON.stringify(card, null, 4)))
            }
            else{
                await writer.write("ccv3", arg.rcc
                    ? await encodeRccCard(card, arg.rcc.password)
                    : Buffer.from(JSON.stringify(card)).toString('base64'))
            }
        }
        await writer.end()

        await sleep(10)

        if(!arg.writer){
            notifySuccess(language.successExport)
        }

    }
    catch(e){
        alertError(e)
    }
}

// Extended LorebookEntry with Risuai specific fields
type RisuLorebookEntry = LorebookEntry & {
    mode?: string;
    folder?: string;
}

export function createBaseV3(char:character){
    
    let charBook:RisuLorebookEntry[] = []
    let assets:Array<{
        type: string
        uri: string
        name: string
        ext: string
    }> = safeStructuredClone(char.ccAssets ?? [])

    if(char.additionalAssets){
        for(const asset of char.additionalAssets){
            assets.push({
                type: 'x-risu-asset',
                uri: asset[1],
                name: asset[0],
                ext: asset[2] || 'png'
            })
        }
    }

    if(char.emotionImages){
        for(const asset of char.emotionImages){
            assets.push({
                type: 'emotion',
                uri: asset[1],
                name: asset[0],
                ext: 'png'
            })
        }
    
        assets.push({
            type: 'icon',
            uri: 'ccdefault:',
            name: 'main',
            ext: 'png'
        })
    }

    for(const lore of char.globalLore){
        let ext:{
            risu_case_sensitive?: boolean;
            risu_activationPercent?: number
            risu_loreCache?: {
                key:string
                data:string[]
            }
        } = safeStructuredClone(lore.extentions ?? {})

        let caseSensitive = ext.risu_case_sensitive ?? false
        ext.risu_activationPercent = lore.activationPercent
        ext.risu_loreCache = lore.loreCache
        const loreKo = validKoMap(lore.nodeOnlyKo)
        if (loreKo) (ext as Record<string, unknown>).pocketrisu_ko = loreKo

        charBook.push({
            ...{
                keys: lore.key.split(',').map(r => r.trim()),
                secondary_keys: lore.selective ? lore.secondkey.split(',').map(r => r.trim()) : undefined,
                content: lore.content,
                extensions: ext,
                enabled: true,
                insertion_order: lore.insertorder,
                constant: lore.alwaysActive,
                selective:lore.selective,
                name: lore.comment,
                comment: lore.comment,
                case_sensitive: caseSensitive,
                use_regex: lore.useRegex ?? false,
            } as LorebookEntry,
            mode: lore.mode ?? "normal",
            folder: lore.folder,
        })
    }
    char.loreExt ??= {}

    char.loreExt.risu_fullWordMatching = char.loreSettings?.fullWordMatching ?? false

    const card:CharacterCardV3 = {
        spec: "chara_card_v3",
        spec_version: "3.0",
        data: {
            name: char.name,
            description: char.desc ?? '',
            personality: char.personality ?? '',
            scenario: char.scenario ?? '',
            first_mes: char.firstMessage ?? '',
            mes_example: char.exampleMessage ?? '',
            creator_notes: char.creatorNotes ?? '',
            system_prompt: char.systemPrompt ?? '',
            post_history_instructions: char.replaceGlobalNote ?? '',
            alternate_greetings: char.alternateGreetings ?? [],
            character_book: {
                scan_depth: char.loreSettings?.scanDepth,
                token_budget: char.loreSettings?.tokenBudget,
                recursive_scanning: char.loreSettings?.recursiveScanning,
                extensions: char.loreExt ?? {},
                entries: charBook
            },
            tags: char.tags ?? [],
            creator: char.additionalData?.creator ?? '',
            character_version: `${char.additionalData?.character_version}` || '',
            extensions: {
                risuai: {
                    bias: char.bias,
                    viewScreen: char.viewScreen,
                    customScripts: char.customscript,
                    utilityBot: char.utilityBot,
                    sdData: char.sdData,
                    backgroundHTML: char.backgroundHTML,
                    license: char.license,
                    triggerscript: char.triggerscript,
                    additionalText: char.additionalText,
                    virtualscript: '', //removed dude to security issue
                    largePortrait: char.largePortrait,
                    inlayViewScreen: char.inlayViewScreen,
                    newGenData: char.newGenData,
                    vits: {},
                    lowLevelAccess: char.lowLevelAccess ?? false,
                    defaultVariables: char.defaultVariables ?? '',
                    prebuiltAssetCommand: char.prebuiltAssetCommand ?? '',
                    prebuiltAssetExclude: char.prebuiltAssetExclude ?? [],
                    prebuiltAssetStyle: char.prebuiltAssetStyle ?? '',
                    toggles: char.customModuleToggle ?? '',
                    moduleNamespace: char.moduleNamespace,
                    hideChatIcon: char.hideChatIcon ?? false,
                    onboarding: char.onboarding
                },
                depth_prompt: char.depth_prompt
            },
            group_only_greetings: char.group_only_greetings ?? [],
            nickname: char.nickname ?? '',
            source: char.source ?? [],
            creation_date: char.creation_date ?? 0,
            modification_date: Math.floor(Date.now() / 1000),
            assets: assets
        }
    }

    if(char.extentions){
        for(const key in char.extentions){
            if(key === 'risuai' || key === 'depth_prompt'){
                continue
            }
            card.data.extensions[key] = char.extentions[key]
        }
    }
    const cardKo = validKoMap(char.nodeOnlyKo)
    if (cardKo) (card.data.extensions as Record<string, unknown>).pocketrisu = { ko: cardKo }
    return card
}

export type hubType = {
    name:string
    desc: string
    download: string,
    id: string,
    img: string
    tags: string[],
    viewScreen: "none" | "emotion" | "imggen"
    hasLore:boolean
    hasEmotion:boolean
    hasAsset:boolean
    creator?:string
    creatorName?:string
    hot:number
    license:string
    authorname?:string
    original?:string
    type:string
    hidden?:boolean
}

export let hubAdditionalHTML = ''

export function getCharacterRealmId(character: Partial<character> | null | undefined): string | null {
    const value = character?.realmId
        ?? character?.extentions?.risuRealmImportId
        ?? (character as any)?.extensions?.risuRealmImportId
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

function tagCharacterRealmSource(character: character | null | undefined, id: string) {
    if (!character || !id) return
    character.realmId = id
    character.extentions ??= {}
    character.extentions.risuRealmImportId = id
}

export async function getRisuHub(arg:{
    search:string,
    page:number,
    nsfw:boolean
    sort:string
}):Promise<hubType[]> {
    try {
        arg.search += ' __shared'
        const stringArg = `search==${arg.search}&&page==${arg.page}&&nsfw==${arg.nsfw}&&sort==${arg.sort}&&web==other`

        const headers: Record<string, string> = {
            "x-risuai-info": appVer + ';node'
        }
        // The hub's results can depend on the region a search comes from; with
        // NSFW on, the server sends this search through the reader's relay
        // (server/node/realmRelay.cjs). Thumbnails and downloads stay direct.
        const relay = getDatabase().nodeOnlyRealmRelay?.trim()
        const useRelay = arg.nsfw && Boolean(relay)
        if(useRelay){
            headers['x-risu-realm-relay'] = relay
        }
        const searchURL = useRelay ? '/api/realm-relay' : hubURL
        const da = await fetch(searchURL + '/realm/' + encodeURIComponent(stringArg) + "?cache=30", {
            headers
        })
        if(da.status !== 200){
            return []
        }
        const jso = await da.json()
        const cards:hubType[] = Array.isArray(jso) ? jso : jso.cards
        if(!Array.isArray(jso)){
            hubAdditionalHTML = jso.additionalHTML || hubAdditionalHTML
        }
        return filterBlockedRealmBots(
            filterBlockedRealmCards(cards, DBState.db.blockedRealmCreators ?? []),
            DBState.db.nodeOnlyBlockedRealmCards ?? [],
        )
    } catch (error) {
        return[]
    }
}

type RealmCardAsset = NonNullable<CharacterCardV3['data']['assets']>[number]

export type RealmCharacterFetchOptions = {
    /** Core recovery uses this to keep only archive members that correspond to
     * currently missing slots. Ordinary Realm downloads omit the option. */
    selectAssets?: (assets: RealmCardAsset[]) => RealmCardAsset[]
    includePrimaryImage?: boolean
}

function selectedRealmCard(card: CharacterCardV3, options: RealmCharacterFetchOptions): CharacterCardV3 {
    if (!options.selectAssets) return card
    const extensions = { ...(card.data.extensions ?? {}) } as any
    extensions.risuai = {
        ...(extensions.risuai ?? {}),
        lowLevelAccess: false,
        customScripts: [],
        triggerscript: [],
        virtualscript: '',
    }
    return {
        ...card,
        data: {
            ...card.data,
            extensions,
            assets: options.selectAssets(card.data.assets ?? []),
        },
    }
}

function embeddedRealmAssetKey(asset: RealmCardAsset): string | null {
    const uri = String(asset?.uri ?? '')
    if (uri.startsWith('__asset:')) return uri.slice('__asset:'.length)
    if (uri.startsWith('embeded://')) return uri.slice('embeded://'.length)
    return null
}

export async function fetchRealmCharacter(
    id: string,
    options: RealmCharacterFetchOptions = {},
): Promise<character | null> {
    const res = await fetch(`https://realm.risuai.net/api/v1/download/dynamic/${encodeURIComponent(id)}?cors=true`, {
        headers: { "x-risu-api-version": "4" },
    })
    if (!res.ok) throw new Error((await res.text().catch(() => '')) || `Realm download failed: ${res.status}`)

    const contentType = (res.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase()
    let character: character | null = null
    if (contentType === 'application/zip' || contentType === 'application/charx') {
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (options.selectAssets) {
            // Pass 1 reads only metadata. Pass 2 asks fflate to skip every
            // unselected member, so a 700-image card can restore one missing
            // image without writing/decompressing the other 699.
            const metadata = new CharXImporter()
            metadata.assetAllowlist = new Set()
            await metadata.parse(bytes)
            await metadata.done()
            if (!metadata.cardData) throw new Error('Realm CharX did not contain card.json')
            const card = selectedRealmCard(JSON.parse(metadata.cardData) as CharacterCardV3, options)
            if (card.spec !== 'chara_card_v3') throw new Error('Realm CharX is not a v3 character card')

            const allowlist = new Set(
                (card.data.assets ?? [])
                    .map(embeddedRealmAssetKey)
                    .filter((key): key is string => Boolean(key)),
            )
            const assets = new CharXImporter()
            assets.assetAllowlist = allowlist
            await assets.parse(bytes)
            await assets.done()

            character = await importCharacterCardSpec(
                card, undefined, 'normal', assets.assets, null, true, undefined, true,
            ) || null
        } else {
            const imported = await importCharacterProcess<true>({
                name: 'realm.charx',
                data: bytes,
                lightningRealmImport: getDatabase().lightningRealmImport,
                returnCharacter: true,
                suppressSuccess: true,
            })
            character = imported && typeof imported === 'object' ? imported : null
        }
    } else if (contentType === 'image/png') {
        const imported = await importCharacterProcess<true>({
            name: 'realm.png',
            data: new Uint8Array(await res.arrayBuffer()),
            lightningRealmImport: getDatabase().lightningRealmImport,
            returnCharacter: true,
            suppressSuccess: true,
        })
        character = imported && typeof imported === 'object' ? imported : null
    } else {
        const result = await res.json()
        const card = selectedRealmCard(result.card as CharacterCardV3, options)
        if (!card?.data) throw new Error('Realm response did not contain a character card')
        card.data.extensions ??= {}
        card.data.extensions.risuRealmImportId = id
        character = await importCharacterCardSpec(
            card,
            options.includePrimaryImage === false ? undefined : await getHubResources(result.img),
            'hub',
            {},
            null,
            true,
            undefined,
            true,
        ) || null
    }
    tagCharacterRealmSource(character, id)
    return character
}

// One Realm card as served: a card file (PNG, or a CHARX archive) or the card
// spec with its image.
async function fetchRealmCard(id:string, signal?:AbortSignal):Promise<
    | { kind: 'file', name: string, data: Uint8Array }
    | { kind: 'spec', card: CharacterCardV3, img: Uint8Array }
>{
    const res = await fetch(`https://realm.risuai.net/api/v1/download/dynamic/${encodeURIComponent(id)}?cors=true`, {
        headers: {
            "x-risu-api-version": "4"
        },
        signal,
    })
    if(!res.ok){
        throw new Error((await res.text().catch(() => '')) || `Realm download failed: ${res.status}`)
    }

    const contentType = (res.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase()
    if(contentType === 'image/png' || contentType === 'application/zip' || contentType === 'application/charx'){
        const isArchive = contentType === 'application/zip' || contentType === 'application/charx'
        return { kind: 'file', name: isArchive ? 'realm.charx' : 'realm.png', data: new Uint8Array(await res.arrayBuffer()) }
    }
    const result = await res.json()
    const card:CharacterCardV3 = result.card
    if(!card?.data){
        throw new Error('Realm response did not contain a character card')
    }
    card.data.extensions ??= {}
    card.data.extensions.risuRealmImportId = id
    return { kind: 'spec', card, img: await getHubResources(result.img, signal) }
}

/**
 * fetchRealmCard with the task card's X (cancel) offered while the file comes
 * down: the X was missing on Realm downloads (the user's report, 2026-10-17).
 * The import after it offers its own cancel where it can roll back.
 */
async function fetchRealmCardCancellable(id:string, report:ImportProgressReporter){
    const controller = new AbortController()
    report.cancellable?.(() => controller.abort())
    try {
        return await fetchRealmCard(id, controller.signal)
    } catch (error) {
        if(controller.signal.aborted) throw new ImportCancelledError()
        throw error
    } finally {
        report.cancellable?.(null)
    }
}

/**
 * A Realm card as a module (the module import's Realm branch). The card is
 * read without being added as a bot and turned into a module the way the
 * character settings' "Convert to module" does (convertCharacterToModule).
 */
export async function downloadRisuHubAsModule(id:string) {
    try {
        if(!(await alertTOS())){
            return null
        }
        const module = await runImportTask(`Realm ${id}`, async (report) => {
            report({ label: language.importProgress.importing, progress: null })
            const fetched = await fetchRealmCardCancellable(id, report)
            if(fetched.kind === 'file' && isCharxFileName(fetched.name)){
                // The module importer converts the card the same way, and asks
                // first when the archive is large (charxPreflight.ts).
                return importModuleFile({ name: fetched.name, data: fetched.data }, {
                    suppressSuccess: true,
                    onProgress: report,
                })
            }
            const char = fetched.kind === 'file'
                ? await importCharacterProcess({
                    name: fetched.name,
                    data: fetched.data,
                    returnCharacter: true,
                    onProgress: report,
                    suppressSuccess: true,
                })
                : await importCharacterCardSpec(fetched.card, fetched.img, 'hub', {}, null, true, report, true)
            if(!char || typeof char === 'number'){
                throw new Error(language.errors.noData)
            }
            const { convertCharacterToModule } = await import('./interchangeability')
            const converted = convertCharacterToModule(char)
            addModuleToDatabase(converted, { received: true })
            return converted
        })
        notifySuccess(language.successImport)
        return module
    } catch (error) {
        if(isImportCancelled(error)) return null
        console.error(error)
        notifyError(error instanceof Error ? error.message : String(error))
        return null
    }
}

export async function downloadRisuHub(id:string, arg:{
    forceRedirect?: boolean
    creator?: string
} = {}) {
    try {
        if(!arg.forceRedirect && !(await alertTOS())){
            return
        }

        // PocketRisu: blocking only hides a bot from the Realm list
        // (realmBlocking.ts) and never stops a download. Upstream asked Realm
        // for the creator of every download without one, and a failed lookup
        // stopped the download even with nobody blocked (2026-10-22).
        if(!canAccessRealmCreator(arg.creator)){
            return
        }

        // A large CHARX can be sent to the module importer instead (charxPreflight.ts).
        let importedAsModule = false
        const index = await runImportTask(`Realm ${id}`, async (report) => {
            report({ label: language.importProgress.importing, progress: null })
            const fetched = await fetchRealmCardCancellable(id, report)
            let importedIndex: number | null = null
            if(fetched.kind === 'file'){
                const result = await importCharacterProcess({
                    name: fetched.name,
                    data: fetched.data,
                    lightningRealmImport: getDatabase().lightningRealmImport,
                    onProgress: report,
                    suppressSuccess: true,
                    onImportedAsModule: () => { importedAsModule = true },
                })
                if(importedAsModule) return null
                importedIndex = typeof result === 'number' ? result : null
            }
            else{
                const imported = await importCharacterCardSpec(
                    fetched.card,
                    fetched.img,
                    'hub',
                    {},
                    null,
                    false,
                    report,
                    true,
                )
                if(imported){
                    importedIndex = getDatabase().characters.length - 1
                }
            }

            const db = getDatabase()
            const character = importedIndex === null ? undefined : db.characters[importedIndex]
            if(!character){
                throw new Error('Realm character import did not create a character')
            }
            tagCharacterRealmSource(character, id)
            checkCharOrder()
            return importedIndex
        })
        if(importedAsModule){
            notifySuccess(language.successImport)
            return null
        }

        const db = getDatabase()
        checkCharOrder()
        if(db.characters[index] && (db.goCharacterOnImport || arg.forceRedirect)){
            characterFormatUpdate(index);
            selectedCharID.set(index);
            try {
                const char = db.characters[index]
                if (char?.chaId) {
                    localStorage.setItem('risu-last-active-character', char.chaId)
                }
            } catch {}
        }
        notifySuccess(language.importedCharacter)
        startRealmCompanionModules(id, db.characters[index])
        return index
    } catch (error) {
        if(isImportCancelled(error)) return null
        console.error(error)
        notifyError(error instanceof Error ? error.message : String(error))
        return null
    }
}

// The card's companion module, when its Realm description (or its creator
// notes) links a Proton Drive share: downloaded and paired with the character
// in the background (realmCompanionModule.ts). The character is already
// imported and selected by then.
function startRealmCompanionModules(realmId: string, character: character | undefined) {
    const chaId = character?.chaId
    if (!chaId) return
    const creatorNotes = character.creatorNotes
    void (async () => {
        const desc = await fetchRealmDescription(realmId)
        const { importRealmCompanionModules } = await import('./realmCompanionModule')
        await importRealmCompanionModules(chaId, [desc, creatorNotes])
    })()
}

/** A Realm card's description (its Realm page text), or undefined when it cannot be read. */
async function fetchRealmDescription(realmId: string): Promise<string | undefined> {
    try {
        const res = await fetch(`${hubURL}/hub/info/${encodeURIComponent(realmId)}`)
        if (!res.ok) return undefined
        return ((await res.json()) as hubType | null)?.desc
    } catch {
        return undefined
    }
}

export async function getHubResources(id:string, signal?:AbortSignal) {
    const res = await fetch(`${hubURL}/resource/${id}`, { signal })
    if(res.status !== 200){
        throw (await res.text())
    }
    return Buffer.from(await (res).arrayBuffer())
}

export function isCharacterHasAssets(char:character){
    if(char.additionalAssetManifest && char.additionalAssetManifest.count > 0){
        return true
    }

    if(char.additionalAssets && char.additionalAssets.length > 0){
        return true
    }

    if(char.emotionImages && char.emotionImages.length > 0){
        return true
    }

    if(char.ccAssets && char.ccAssets.length > 0){
        return true
    }

    return false
}


type CharacterCardV2Risu = {
    spec: 'chara_card_v2'
    spec_version: '2.0' // May 8th addition
    data: {
        name: string
        description: string
        personality: string
        scenario: string
        first_mes: string
        mes_example: string
        creator_notes: string
        system_prompt: string
        post_history_instructions: string
        alternate_greetings: string[]
        character_book?: CharacterBook
        tags: string[]
        creator: string
        character_version: string
        extensions: {
            risuai?:{
                emotions?:[string, string][]
                bias?:[string, number][],
                viewScreen?: any,
                customScripts?:customscript[]
                utilityBot?: boolean,
                sdData?:[string,string][],
                additionalAssets?:[string,string,string][],
                backgroundHTML?:string,
                license?:string,
                triggerscript?:triggerscript[]
                private?:boolean
                additionalText?:string
                virtualscript?:string
                largePortrait?:boolean
                inlayViewScreen?:boolean
                newGenData?: {
                    prompt: string,
                    negative: string,
                    instructions: string,
                    emotionInstructions: string,
                },
                vits?: {[key:string]:string}
            }
            depth_prompt?: { depth: number, prompt: string }
        }
    }
}  


interface OldTavernChar{
    avatar: "none"
    chat: string
    create_date: string
    description: string
    first_mes: string
    mes_example: string
    name: string
    personality: string
    scenario: string
    talkativeness: "0.5"
    spec_version?: '1.0'
}
type CharacterBook = {
    name?: string
    description?: string
    scan_depth?: number // agnai: "Memory: Chat History Depth"
    token_budget?: number // agnai: "Memory: Context Limit"
    recursive_scanning?: boolean // no agnai equivalent. whether entry content can trigger other entries
    extensions: Record<string, any>
    entries: Array<charBookEntry>
  }

interface charBookEntry{
    keys: Array<string>
    content: string
    extensions: Record<string, any>
    enabled: boolean
    insertion_order: number // if two entries inserted, lower "insertion order" = inserted higher

    // FIELDS WITH NO CURRENT EQUIVALENT IN SILLY
    name?: string // not used in prompt engineering
    priority?: number // if token budget reached, lower priority value = discarded first

    // FIELDS WITH NO CURRENT EQUIVALENT IN AGNAI
    id?: number // not used in prompt engineering
    comment?: string // not used in prompt engineering
    selective?: boolean // if `true`, require a key from both `keys` and `secondary_keys` to trigger the entry
    secondary_keys?: Array<string> // see field `selective`. ignored if selective == false
    constant?: boolean // if true, always inserted in the prompt (within budget limit)
    position?: 'before_char' | 'after_char' // whether the entry is placed before or after the character defs
    case_sensitive?:boolean
    use_regex?:boolean
    mode?: string // Risuai mode field
    folder?: string // Risuai folder field
}

interface RccCardMetaData{
    usePassword?: boolean
}
