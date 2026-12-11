import { get } from "svelte/store";
import { CharEmotion, selectedCharID } from "../stores.svelte";
import { type Chat, type character, type customscript, getDatabase, getCurrentCharacter, getCurrentChat } from "../storage/database.svelte";
import { downloadFile, loadAssetManifestItems } from "../globalApi.svelte";
import { alertConfirm, alertError, notifySuccess } from "../alert";
import { language } from "src/lang";
import { selectSingleFile } from "../util";
import { assetRegex, type CbsConditions, risuChatParser as risuChatParserOrg, type simpleCharacterArgument } from "../parser/parser.svelte";
import { hydrateAssetListsForCbs } from "../parser/assetListHydration";
import { getModuleAssets, getModuleRegexScripts, getModules, type ModuleRuntimeContext } from "./modules";
import { HypaProcesser } from "./memory/hypamemory";
import { runLuaEditTrigger } from "./scriptings";
import { pluginV2 } from "../plugins/plugins.svelte";
import { runTrigger } from "./triggers";
import { getFirstMessageAtIndex } from "../firstMessage";
import { LruMap } from "../util/lruMap";
import { unifiedAssetsOn, unifyImageTags, withoutImageScripts } from "./unifiedAssetsRuntime";

const dreg = /{{data}}/g
const randomness = /\|\|\|/g

export type ScriptMode = 'editinput'|'editoutput'|'editprocess'|'editdisplay'

type pScript = {
    script: customscript,
    order: number
    actions: string[]
}

export async function processScript(
    char:character,
    data:string,
    mode:ScriptMode,
    cbsConditions:CbsConditions = {},
    context?:ModuleRuntimeContext,
){
    return (await processScriptFull(char, data, mode, -1, cbsConditions, context)).data
}

export function exportRegex(s?:customscript[]){
    let db = getDatabase()
    const script = s ?? db.globalscript
    const data = Buffer.from(JSON.stringify({
        type: 'regex',
        data: script
    }), 'utf-8')
    downloadFile(`regexscript_export.json`,data)
    notifySuccess(language.successExport)
}

// Asks once before a whole regex list is cleared; false for an empty list.
export async function confirmDeleteAllRegex(scripts?:customscript[]):Promise<boolean>{
    const count = scripts?.length ?? 0
    if(count === 0){
        return false
    }
    return alertConfirm(language.regexDeleteAllConfirm(count))
}

export async function importRegex(o?:customscript[]):Promise<customscript[]>{
    o = o ?? []
    const filedata = (await selectSingleFile(['json']))?.data
    if(!filedata){
        return o
    }
    let db = getDatabase()
    try {
        const imported= JSON.parse(Buffer.from(filedata).toString('utf-8'))
        if(imported.type === 'regex' && imported.data){
            const datas:customscript[] = imported.data
            const script = o
            for(const data of datas){
                script.push(data)
            }
            return o
        }
        else{
            alertError("File invaid or corrupted")
        }

    } catch (error) {
        alertError(error)
    }
    return o
}

// Dynamic-asset best matches keyed by chat scope (persona prompt included)
// and asset name. Bounded because it is never reset; a dropped entry costs
// one query embedding to find again.
let bestMatchCache = new LruMap<string, string>(512)
let processScriptCache = new Map<string, string>()

function generateScriptCacheKey(
    scripts: customscript[],
    data: string,
    mode: ScriptMode,
    chatID = -1,
    cbsConditions: CbsConditions = {},
    parser: typeof risuChatParserOrg = risuChatParserOrg,
    runtimeScope = '',
) {
    let hash = data + '|||' + mode + '|||' + runtimeScope + '|||';
    for (const script of scripts) {
        if(script.type !== mode){
            continue
        }
        hash += `${script.flag?.includes('<cbs>') ? parser(script.in, { chatID: chatID, cbsConditions }) : script.in}|||${script.out}${chatID}|||${script.flag ?? ''}|||${script.ableFlag ? 1 : 0}`;
    }
    return hash;
}

function cacheScript(hash:string, result:string){
    processScriptCache.set(hash, result)

    if(processScriptCache.size > 1000){
        processScriptCache.delete(processScriptCache.keys().next().value)
    }

}

function getScriptCache(hash:string){
    return processScriptCache.get(hash)
}

export function resetScriptCache(){
    processScriptCache = new Map()
}

export async function processScriptFull(
    char:character|simpleCharacterArgument,
    data:string,
    mode:ScriptMode,
    chatID = -1,
    cbsConditions:CbsConditions = {},
    context?:ModuleRuntimeContext,
){
    let db = getDatabase()
    let emoChanged = false
    // A simple character stands for the one it was made from (by id: the
    // selected one, or the bot the split's other pane draws).
    const targetCharacter:character = context?.character
        ?? (char.type === 'simple'
            ? (db.characters.find((c) => c?.chaId === char.chaId) ?? getCurrentCharacter())
            : char as character)
    const targetChat:Chat = context?.chat ?? targetCharacter?.chats?.[targetCharacter.chatPage] ?? getCurrentChat()
    const risuChatParser = (
        text:string,
        parserArg:Parameters<typeof risuChatParserOrg>[1] = {},
    ) => risuChatParserOrg(text, {
        chara: targetCharacter,
        chat: targetChat,
        userName: context?.userName,
        personaPrompt: context?.personaPrompt,
        modules: context?.modules,
        ...parserArg,
    })
    // A log being drawn (logCaptureRender.ts) says so, so a module can show the
    // text instead of a screen-only view (the user's report, 2026-10-30: a log
    // image showed 장면 접기's folded stubs).
    data = await runLuaEditTrigger(char, mode, data, cbsConditions.logCapture ? { index:chatID, logCapture:true } : { index:chatID }, targetChat, context)

    if(mode === 'editdisplay'){
        const currentChar = targetCharacter
        if(currentChar){
            try{
                const perf = performance.now()
                const d = await runTrigger(currentChar, 'display', {
                    chat: targetChat,
                    displayMode: true,
                    displayData: data,
                    targetCharacter: currentChar,
                    targetChat,
                    moduleContext: context,
                })
    
                data = d?.displayData ?? data
                console.log('Trigger time', performance.now() - perf)
            }
            catch(e){
                console.error(e)
            }
        }
    }

    if(pluginV2[mode].size > 0){
        for(const plugin of pluginV2[mode]){
            const res = await plugin(data)
            if(res !== null && res !== undefined){
                data = res
            }
        }
    }

    // 에셋 통일 (unifiedAssetsRuntime.ts): the bot's and modules' image regexes
    // stay out, and every image tag goes through the one lookup instead.
    const unifiedAssets = unifiedAssetsOn(targetChat) && !!targetCharacter
    if(unifiedAssets && (mode === 'editdisplay' || mode === 'editprocess')){
        data = await unifyImageTags(data, mode === 'editdisplay' ? 'display' : 'request', targetCharacter, targetChat, context, String(chatID))
    }
    const scripts = (db.presetRegex ?? [])
        .concat(withoutImageScripts(char.customscript, unifiedAssets))
        .concat(withoutImageScripts(getModuleRegexScripts(context), unifiedAssets))
    // Script templates can introduce asset-list tokens after the initial
    // parse, so hydrate only the manifests referenced by this request.
    await hydrateAssetListsForCbs(char, [
        data,
        ...scripts.filter((script) => script.type === mode).flatMap((script) => [script.in, script.out]),
    ])
    data = risuChatParser(data, { chatID: chatID, cbsConditions })
    const runtimeScope = JSON.stringify([
        targetCharacter.chaId,
        targetChat?.id,
        context?.userName,
        context?.personaPrompt,
        context?.modules?.map((module) => module.id),
    ])
    const hash = generateScriptCacheKey(scripts, data, mode, chatID, cbsConditions, risuChatParser, runtimeScope)
    // These macros read mutable chat variables after the cache key is built.
    const cacheable = !scripts.some(script => script.type === mode && /{{\s*(?:getvar|getglobalvar)::/i.test(script.out))
    const cached = cacheable ? getScriptCache(hash) : undefined
    if(cached){
        return {data: cached, emoChanged: false}
    }
    
    if(scripts.length === 0){
        if(cacheable) cacheScript(hash, data)
        return {data, emoChanged}
    }
    function executeScript(pscript:pScript){
        const script = pscript.script
        
        if(script.in === ''){
            return
        }

        if(script.type === mode){

            let outScript2 = script.out.replaceAll("$n", "\n")
            let outScript = outScript2.replace(dreg, "$&")
            let flag = 'g'
            if(script.ableFlag){
                flag = script.flag || 'g'
            }
            if(outScript.startsWith('@@move_top') || outScript.startsWith('@@move_bottom') || pscript.actions.includes('move_top') || pscript.actions.includes('move_bottom')){
                flag = flag.replace('g', '') //temperary fix
            }
            if(outScript.endsWith('>') && !pscript.actions.includes('no_end_nl')){
                outScript += '\n'
            }
            //remove unsupported flag
            flag = flag.trim().replace(/[^dgimsuvy]/g, '')

            //remove repeated flags
            flag = flag.split('').filter((v, i, a) => a.indexOf(v) === i).join('')
            
            if(flag.length === 0){
                flag = 'u'
            }

            let input = script.in
            if(pscript.actions.includes('cbs')){
                input = risuChatParser(input, { chatID: chatID, cbsConditions })
            }

            const reg = new RegExp(input, flag)
            if(outScript.startsWith('@@') || pscript.actions.length > 0){
                if(reg.test(data)){
                    if(outScript.startsWith('@@emo ')){
                        const emoName = script.out.substring(6).trim()
                        let charemotions = get(CharEmotion)
                        let tempEmotion = charemotions[char.chaId]
                        if(!tempEmotion){
                            tempEmotion = []
                        }
                        if(tempEmotion.length > 4){
                            tempEmotion.splice(0, 1)
                        }
                        if(char.type !== 'simple'){
                            for(const emo of char.emotionImages){
                                if(emo[0] === emoName){
                                    const emos:[string, string,number] = [emo[0], emo[1], Date.now()]
                                    tempEmotion.push(emos)
                                    charemotions[char.chaId] = tempEmotion
                                    CharEmotion.set(charemotions)
                                    emoChanged = true
                                    break
                                }
                            }
                        }
                    }
                    else if((outScript.startsWith('@@inject') || pscript.actions.includes('inject')) && chatID !== -1){
                        if(targetChat?.message?.[chatID]) targetChat.message[chatID].data = data
                        data = data.replace(reg, "")
                    }
                    else if(
                        outScript.startsWith('@@move_top') || outScript.startsWith('@@move_bottom') ||
                        pscript.actions.includes('move_top') || pscript.actions.includes('move_bottom')
                    ){
                        const isGlobal = flag.includes('g')
                        const matchAll = isGlobal ? data.matchAll(reg) : [data.match(reg)]
                        data = data.replace(reg, "")
                        for(const matched of matchAll){
                            if(matched){
                                const inData = matched[0]
                                let out = outScript.replace('@@move_top ', '').replace('@@move_bottom ', '')
                                    .replace(/(?<!\$)\$[0-9]+/g, (v)=>{
                                        const index = parseInt(v.substring(1))
                                        if(index < matched.length){
                                            return matched[index]
                                        }
                                        return v
                                    })
                                    .replace(/\$\&/g, inData)
                                    .replace(/(?<!\$)\$<([^>]+)>/g, (v) => {
                                        const groupName = parseInt(v.substring(2, v.length - 1))
                                        if(matched.groups && matched.groups[groupName]){
                                            return matched.groups[groupName]
                                        }
                                        return v
                                    })
                                if(outScript.startsWith('@@move_top') || pscript.actions.includes('move_top')){
                                    data = out + '\n' +data
                                }
                                else{
                                    data = data + '\n' + out
                                }
                            }
                        }
                        data = risuChatParser(data, { chatID: chatID, cbsConditions })
                    }
                    else{
                        data = risuChatParser(data.replace(reg, outScript), { chatID: chatID, cbsConditions })
                    }
                }
                else{
                    if((outScript.startsWith('@@repeat_back') || pscript.actions.includes('repeat_back'))  && chatID !== -1){
                        const v = outScript.split(' ', 2)[1]
                        const selchar = targetCharacter
                        const chat = targetChat
                        let lastChat = getFirstMessageAtIndex(selchar, chat.fmIndex)
                        let pointer = chatID - 1
                        while(pointer >= 0){
                            if(chat.message[pointer].role === chat.message[chatID].role){
                                lastChat = chat.message[pointer].data
                                break
                            }
                            pointer--
                        }

                        const r = lastChat.match(reg)
                        if(!v){
                            data = data + r[0]
                        }
                        else if(r[0]){
                            switch(v){
                                case 'end':
                                    data = data + r[0]
                                    break
                                case 'start':
                                    data = r[0] + data
                                    break
                                case 'end_nl':
                                    data = data + "\n" + r[0]
                                    break
                                case 'start_nl':
                                    data = r[0] + "\n" + data
                                    break
                            }

                        }                        
                    }
                }
            }
            else{
                data = risuChatParser(data.replace(reg, outScript), { chatID: chatID, cbsConditions })
            }
        }
    }

    let parsedScripts:pScript[] = []
    let orderChanged = false
    for (const script of scripts){
        if(script.ableFlag && script.flag?.includes('<')){
            const rregex = /<(.+?)>/g
            const scriptData = safeStructuredClone(script)
            let order = 0
            const actions:string[] = []
            scriptData.flag = scriptData.flag?.replace(rregex, (v:string, p1:string) => {
                const meta = p1.split(',').map((v) => v.trim())
                for(const m of meta){
                    if(m.startsWith('order ')){
                        order = parseInt(m.substring(6))
                        orderChanged = true
                    }
                    else{
                        actions.push(m)
                    }
                }

                return ''
            })
            parsedScripts.push({
                script: scriptData,
                order,
                actions
            })
            continue
        }
        parsedScripts.push({
            script,
            order: 0,
            actions: []
        })
    }

    if(orderChanged){
        parsedScripts.sort((a, b) => b.order - a.order) //sort by order
    }
    for (const script of parsedScripts){
        try {
            executeScript(script)            
        } catch (error) {
            console.error(error)
        }
    }

    

    if(db.dynamicAssets && (char.type === 'simple' || char.type === 'character')
        && ((char.additionalAssets?.length ?? 0) > 0 || !!char.additionalAssetManifest)){
        if((!db.dynamicAssetsEditDisplay && mode === 'editdisplay')
            || mode === 'editinput' || mode === 'editprocess'){
            if(cacheable) cacheScript(hash, data)
            return {data, emoChanged}
        }
        const assetNames = (char.additionalAssets ?? []).map((v) => v[0])

        if (char.additionalAssetManifest) {
            const items = await loadAssetManifestItems(char.additionalAssetManifest)
            assetNames.push(...items.map((item) => item[0]))
        }

        const moduleAssets = getModuleAssets(context)
        if(moduleAssets.length > 0){
            for(const asset of moduleAssets){
                assetNames.push(asset[0])
            }
        }
        for (const module of getModules()) {
            if (!module?.assetManifest) continue
            const items = await loadAssetManifestItems(module.assetManifest)
            assetNames.push(...items.map((item) => item[0]))
        }

        // The embedding index over every asset name is built only when a tag
        // actually needs a fuzzy match — building it for each reply (asset
        // tags or not) stalled replies on phones over a remote link.
        let processer: HypaProcesser | null = null
        const matches = data.matchAll(assetRegex)

        for(const match of matches){
            const type = match[1]
            const assetName = match[2]
            const cacheKey = runtimeScope + '::' + assetName
            if(type !== 'emotion' && type !== 'source'){
                if(bestMatchCache.has(cacheKey)){
                    data = data.replaceAll(match[0], `{{${type}::${bestMatchCache.get(cacheKey)}}}`)
                }
                else if(!assetNames.includes(assetName)){
                    let bestMatch: string | undefined
                    try {
                        if(!processer){
                            processer = new HypaProcesser()
                            await processer.addText(assetNames)
                        }
                        bestMatch = (await processer.similaritySearch(assetName))[0]
                    } catch (error) {
                        // Embedding unavailable (model load / WebGPU / network):
                        // keep the tag as written rather than block the reply.
                        console.warn('[DynamicAssets] fuzzy match failed; leaving the tag as is', error)
                        break
                    }
                    if(bestMatch){
                        data = data.replaceAll(match[0], `{{${type}::${bestMatch}}}`)
                        bestMatchCache.set(cacheKey, bestMatch)
                    }
                }
            }
        }
    }

    if(cacheable) cacheScript(hash, data)

    return {data, emoChanged}
}


const rgx = /(?:{{|<)(.+?)(?:}}|>)/gm
export const risuChatParser = risuChatParserOrg
