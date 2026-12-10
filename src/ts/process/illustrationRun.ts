// Drawing the illustrations of a reply (illustration.ts). Runs after the reply
// is done, in the background: the chat can go on meanwhile. Each picture is
// first a "drawing…" line, then the picture; a reply edited, deleted or
// rerolled in between simply loses the lines it no longer has.
import { get, writable } from 'svelte/store'
import type { Chat, Message, character, loreBook } from '../storage/database.svelte'
import { DBState } from '../stores.svelte'
import { risuChatParser } from '../parser/parser.svelte'
import { notifyError, notifyInfo } from '../alert'
import { language } from '../../lang'
import { captureModuleRuntimeContext, getModuleLorebooks, getModules, type ModuleRuntimeContext, type RisuModule } from './modules'
import { loadLoreBookV3Prompt } from './lorebook.svelte'
import { requestChatData } from './request/request'
import { collectStreamingText } from './request/shared'
import { generateAIImage } from './stableDiff'
import { setInlayMetaFields, writeInlayImage } from './files/inlays'
import { inlayIdsOf } from './illustrationAlbum'
import { presetRenameProblem, renamePresetEntry, samePresetPlace, type PresetRenameProblem } from './illustrationPresetName'
import { auxEntryText, loreRole, markedLorebookEntries, rememberAuxLines, splitReplyForTags, withoutAuxLines } from './auxLorebook'
import { rekeyRequestMark } from '../inputVersions'
import { v4 } from 'uuid'
import {
    ensureIllustrationModule, folderIllustrationPresetsOnce, illustrationModuleOf, presetFolderKey,
    presetLorebookFolder, restoreIllustrationPresetsOnce, syncPresetFolder, syncPresetFolders,
} from './illustrationModule'
import {
    buildScenePrompt,
    composeImagePrompt,
    countRange,
    drawingLine,
    illustrationSettings,
    inlayLine,
    insertSceneLines,
    lorebookPresets,
    parsePresetEntry,
    parseScenes,
    placeScenes,
    PRESET_NAI_HINT,
    presetNaiText,
    ratioSize,
    replaceReplyLine,
    replaceReplyText,
    sceneLoreEntries,
    setNaiLine,
    withPresetNai,
    type IllustrationPreset,
    type NaiParams,
    type PresetPlace,
    type PresetSections,
} from './illustration'

/**
 * The lorebook entries the last messages name, as the scene's information
 * (⚙ "로어북: 최근 메시지에서 걸린 것만", the default; 2026-10-28): a side
 * character's looks reach the auxiliary model without a 🎨 mark, and the
 * rest of the active lorebook stays home. 🎨 and 🌙 entries go their own way.
 */
function sceneLore(character: character, chat: Chat, moduleContext: ModuleRuntimeContext | undefined, reply: string, parse: (text: string) => string): string[] {
    const entries = [character.globalLore, chat.localLore, getModuleLorebooks(moduleContext)]
        .flatMap((source) => source ?? [])
        .filter((entry) => !!entry && loreRole(entry) === 'main')
    return sceneLoreEntries(entries, reply, character.loreSettings?.fullWordMatching ?? false)
        .map((entry) => parse(auxEntryText(entry.content)))
        .filter(Boolean)
}

/**
 * Every lorebook entry on for this chat now, as the main model gets it
 * (⚙ "로어북: 메인 모델처럼 전부", Lightboard's loadLoreBooks). 🎨 and 🌙
 * entries are never among them. Nothing when the lorebook cannot be read.
 */
async function activeLore(
    character: character, chat: Chat, moduleContext: ModuleRuntimeContext | undefined, parse: (text: string) => string,
): Promise<string[]> {
    const context = moduleContext?.character === character && moduleContext?.chat === chat
        ? moduleContext
        : captureModuleRuntimeContext(character, chat)
    try {
        return (await loadLoreBookV3Prompt(context)).actives.map((book) => parse(book.prompt)).filter(Boolean)
    } catch (error) {
        console.warn('[illustration] lorebook not read', error)
        return []
    }
}

/** Replies being illustrated, by message id (one pass at a time per reply). */
export const illustratingReplies = writable<ReadonlySet<string>>(new Set())

function setIllustrating(messageId: string, on: boolean) {
    illustratingReplies.update((current) => {
        const next = new Set(current)
        if (on) next.add(messageId)
        else next.delete(messageId)
        return next
    })
}

/** The reply and its chat, found again by id (the chat can change meanwhile). */
function findReply(chaId: string, chatId: string, messageId: string): { character: character, chat: Chat, message: Message, index: number } | null {
    const char = DBState.db.characters.find((c) => c?.chaId === chaId)
    const chat = char?.chats?.find((c) => c?.id === chatId)
    const index = chat?.message?.findIndex((m) => m?.chatId === messageId) ?? -1
    if (!char || !chat || index < 0) return null
    return { character: char as character, chat, message: chat.message[index], index }
}

function illustrationModuleMake() {
    return { id: v4, name: language.illustrationModuleName, description: language.illustrationModuleDescription, now: Date.now() }
}

/**
 * The old app-wide presets into the 🎨 module, and its one-entry presets
 * into folders, the first time anything needs them.
 */
export function restoreIllustrationPresets(): void {
    restoreIllustrationPresetsOnce(DBState.db, illustrationModuleMake())
    folderIllustrationPresetsOnce(DBState.db, illustrationModuleMake())
    // Its folders get their 전체 entry, and agree with it (2026-10-30).
    const lorebook = illustrationModuleOf(DBState.db)?.lorebook
    if (lorebook) syncPresetFolders(lorebook)
}

/** The 🎨 module to write a preset into, made when there is none. */
export function writableIllustrationModule(): RisuModule {
    return ensureIllustrationModule(DBState.db, illustrationModuleMake())
}

/** A new "프리셋 X" folder's entries, its key made here. */
export function newPresetFolder(name: string, sections: PresetSections): loreBook[] {
    return presetLorebookFolder(name, sections, presetFolderKey(v4()))
}

/** The lorebook a preset was read from, and how to put a changed one back. */
function presetLorebook(place: PresetPlace, character: character, chat: Chat | null | undefined): { entries: loreBook[], write: (next: loreBook[]) => void } | null {
    if (place.target.kind === 'bot') return { entries: character.globalLore ?? [], write: (next) => { character.globalLore = next } }
    if (place.target.kind === 'chat') return chat ? { entries: chat.localLore ?? [], write: (next) => { chat.localLore = next } } : null
    const id = place.target.id
    const module = DBState.db.modules.find((m) => m?.id === id)
    return module ? { entries: module.lorebook ?? [], write: (next) => { module.lorebook = next } } : null
}

/**
 * One NovelAI value into a preset's [NAI]: the sidebar's NovelAI fields while
 * a preset is picked (the user's request, 2026-10-28). A folder gets an NAI
 * entry when it has none; undefined takes the value out. False when the
 * preset could not be found where it was read.
 */
export function setPresetNai<K extends keyof NaiParams>(
    preset: IllustrationPreset, character: character, chat: Chat | null | undefined, key: K, value: NaiParams[K] | undefined,
): boolean {
    const place = preset.place
    const book = place ? presetLorebook(place, character, chat) : null
    if (!place || !book) return false
    const entries = book.entries
    if (place.folder !== undefined) {
        if (!entries.some((e) => e?.mode === 'folder' && e.key === place.folder)) return false
        // A 전체 edited last is the preset: into the sections first, then the
        // value into NAI, then the sections back into 전체.
        const next = [...entries]
        syncPresetFolder(next, place.folder)
        const nai = next.find((e) => e?.folder === place.folder && e.mode !== 'folder' && /^(nai|settings)$/i.test((e.comment ?? '').trim()))
        if (nai) {
            next[next.indexOf(nai)] = { ...nai, content: setNaiLine(nai.content ?? '', key, value) }
        } else {
            const last = next.reduce((at, e, i) => (e?.key === place.folder || e?.folder === place.folder ? i : at), -1)
            next.splice(last + 1, 0, {
                key: '', secondkey: '', insertorder: 100, comment: 'NAI', content: setNaiLine(PRESET_NAI_HINT, key, value),
                mode: 'normal', alwaysActive: false, selective: false, folder: place.folder,
            })
        }
        syncPresetFolder(next, place.folder)
        book.write(next)
        return true
    }
    const entry = place.index !== undefined ? entries[place.index] : undefined
    if (!entry || parsePresetEntry(entry.comment ?? '', entry.content ?? '')?.name !== preset.name) return false
    const content = withPresetNai(entry.content ?? '', setNaiLine(presetNaiText(entry.content ?? ''), key, value))
    book.write(entries.map((e) => (e === entry ? { ...entry, content } : e)))
    return true
}

/** The 🎨 module when it is not on for this bot (so not among `modules` already). */
function illustrationModuleBesides(modules: readonly RisuModule[]): RisuModule | undefined {
    const own = illustrationModuleOf(DBState.db)
    return own && !modules.some((module) => module.id === own.id) ? own : undefined
}

/** The style presets a bot can use: its own lorebook, the chat's, each module's on, then the 🎨 module's, on or off. */
export function presetsFor(character: character, chat: Chat | null | undefined, moduleContext?: ModuleRuntimeContext) {
    const modules = getModules(moduleContext).filter(Boolean)
    const own = illustrationModuleBesides(modules)
    return lorebookPresets([
        { label: '봇', entries: character.globalLore, target: { kind: 'bot' } },
        { label: '채팅', entries: chat?.localLore, target: { kind: 'chat' } },
        ...modules.map((module) => ({ label: module.name, entries: module.lorebook, target: { kind: 'module', id: module.id } as const })),
        ...(own ? [{ label: own.name, entries: own.lorebook, target: { kind: 'module', id: own.id } as const }] : []),
    ])
}

/**
 * Rename a style preset where it is kept (a tap on its title in the 🎨
 * album, the user's request 2026-12-11). `character`, `chat` and
 * `moduleContext`: the list the preset was shown in. Every bot whose pick was
 * this very preset follows the new name; a bot whose pick of that name is a
 * preset of another lorebook keeps it. `bots`: the other bots that followed.
 */
export function renameIllustrationPreset(
    preset: IllustrationPreset, name: string, character: character, chat: Chat | null | undefined, moduleContext?: ModuleRuntimeContext,
): { ok: false, problem: PresetRenameProblem | 'missing' } | { ok: true, name: string, bots: number } {
    const next = name.trim()
    const problem = presetRenameProblem(preset.name, next, presetsFor(character, chat, moduleContext).map((each) => each.name))
    if (problem) return { ok: false, problem }
    const place = preset.place
    const book = place ? presetLorebook(place, character, chat) : null
    const renamed = place && book ? renamePresetEntry(book.entries, place, preset.name, next) : null
    if (!place || !book || !renamed) return { ok: false, problem: 'missing' }
    // Who draws with this preset, found before its name changes.
    const followers = DBState.db.characters.filter((other) => {
        if (other?.nodeOnlyIllustration?.preset !== preset.name) return false
        if (other.chaId === character.chaId) return true
        // A bot's own preset, or a chat's, is no other bot's.
        if (place.target.kind !== 'module') return false
        try {
            const otherChat = other.chats?.[other.chatPage]
            if (!otherChat) return false
            const picked = presetsFor(other, otherChat, captureModuleRuntimeContext(other, otherChat)).find((each) => each.name === preset.name)
            return samePresetPlace(picked?.place, place)
        } catch {
            return false
        }
    })
    book.write(renamed)
    for (const follower of followers) follower.nodeOnlyIllustration = { ...(follower.nodeOnlyIllustration ?? {}), preset: next }
    return { ok: true, name: next, bots: followers.filter((follower) => follower.chaId !== character.chaId).length }
}

/** Change a reply's text wherever it shows (its swipe too); its request mark follows. */
function changeReply(message: Message, before: string, after: string): boolean {
    if (!replaceReplyText(message, before, after)) return false
    rekeyRequestMark(message, before, after)
    return true
}

function changeLine(message: Message, line: string, next: string | null): boolean {
    const before = message.data
    if (!replaceReplyLine(message, line, next)) return false
    if (message.data !== before) rekeyRequestMark(message, before, message.data)
    return true
}

/** Take out the pictures drawn into a reply before (to draw it again). */
export function removeIllustrations(message: Message): void {
    for (const id of Object.keys(message.nodeOnlyIllustrations ?? {})) {
        while (changeLine(message, inlayLine(id), null)) { /* every copy of the line */ }
    }
    delete message.nodeOnlyIllustrations
}

/** A drawn picture stays with the bot and chat it was drawn for (the album), even when another one is open by then. */
function keepPictureOwner(inlayId: string, chaId: string, chatId: string): void {
    void setInlayMetaFields(inlayId, { charId: chaId, chatId }).catch((error) => console.warn('[illustration] picture owner not kept', error))
}

/**
 * Draw the illustrations of one reply. `manual`: asked from the message menu
 * (says so when there is nothing to draw). `atLeastOne`: asked for (the 🎨
 * button, the album's batch; 2026-11-09), so "0–1 per reply" draws one.
 */
export async function illustrateReply(arg: {
    chaId: string
    chatId: string
    messageId: string
    moduleContext?: ModuleRuntimeContext
    manual?: boolean
    atLeastOne?: boolean
}): Promise<number> {
    if (get(illustratingReplies).has(arg.messageId)) return 0
    const found = findReply(arg.chaId, arg.chatId, arg.messageId)
    if (!found || found.message.role !== 'char') return 0
    const own = illustrationSettings(found.character.nodeOnlyIllustration)
    const settings = arg.atLeastOne && own.count === '0-1' ? { ...own, count: '1' as const } : own
    if (DBState.db.sdProvider === '') {
        if (arg.manual) notifyError(language.illustrationNoImageProvider)
        return 0
    }
    setIllustrating(arg.messageId, true)
    const placed: string[] = []
    try {
        const { character, chat, message } = found
        const parse = (text: string) => risuChatParser(text ?? '', { chara: character }).trim()
        restoreIllustrationPresets()
        // The 🎨 module's own 🎨 entries (art rules for every bot) go too, on or off.
        const own = illustrationModuleBesides(getModules(arg.moduleContext).filter(Boolean))
        const books = [character.globalLore, chat.localLore, getModuleLorebooks(arg.moduleContext)]
        // 🎨 entries, Lightboard's "lb-xnai.lb.extra" ones among them (by title,
        // auxLorebook.ts): bots made for it keep their characters' looks there.
        const rules = [...new Set(markedLorebookEntries([...books, own?.lorebook], 'illustration')
            .map((entry) => parse(auxEntryText(entry.content))).filter(Boolean))]
        const original = message.data ?? ''
        const { head, lines } = splitReplyForTags(original)
        if (!lines.some((line) => line.trim())) return 0
        const earlier = chat.message.slice(0, found.index).filter((m) => !m.isComment && !m.disabled)
        const context = (settings.contextCount > 0 ? earlier.slice(-settings.contextCount) : [])
            .map((m) => ({
                name: m.role === 'user' ? (arg.moduleContext?.userName ?? DBState.db.username ?? 'User') : character.name,
                text: withoutAuxLines(m.data ?? '', m.nodeOnlyAuxLines),
            }))
        const lore = (settings.lore === 'all'
            ? await activeLore(character, chat, arg.moduleContext, parse)
            : sceneLore(character, chat, arg.moduleContext, [...context.map((m) => m.text), lines.join('\n')].join('\n'), parse))
            .filter((text) => !rules.includes(text))
        const response = await requestChatData({
            formated: buildScenePrompt({
                lines,
                rules,
                lore,
                context,
                character: { name: character.name, description: parse(character.desc ?? '') },
                user: { name: arg.moduleContext?.userName ?? DBState.db.username ?? 'User', description: parse(arg.moduleContext?.personaPrompt ?? '') },
                count: settings.count,
                position: settings.position,
                maxCharacters: settings.maxCharacters,
                nsfw: settings.nsfw,
                direction: settings.direction,
                commonNote: parse(DBState.db.nodeOnlyIllustrationNote ?? ''),
            }),
            bias: {},
            useStreaming: false,
            noMultiGen: true,
            currentChar: character,
            currentChat: chat,
            moduleContext: arg.moduleContext,
        }, 'otherAx')
        let answer = ''
        if (response.type === 'fail') {
            notifyError(`${language.illustrationFailed}: ${response.result}`)
            return 0
        }
        if (response.type === 'streaming') answer = await collectStreamingText(response.result)
        else if (response.type === 'multiline') answer = response.result.map(([, text]) => text).join('\n')
        else answer = response.result

        const scenes = placeScenes(parseScenes(answer, lines.length, countRange(settings.count).max, settings.maxCharacters), settings.position, lines.length)
        if (scenes.length === 0) {
            if (arg.manual) notifyInfo(language.illustrationNothing)
            return 0
        }

        // "Drawing…" lines first, where the pictures go.
        const now = findReply(arg.chaId, arg.chatId, arg.messageId)
        if (!now) return 0
        const tag = arg.messageId.slice(0, 4)
        const drawing = scenes.map((_, index) => drawingLine(`${tag}${index + 1}`))
        const withLines = head + insertSceneLines(lines, scenes, (index) => drawing[index]).join('\n')
        if (!changeReply(now.message, original, withLines)) return 0
        placed.push(...drawing)
        rememberAuxLines(now.message, drawing)

        const preset = settings.preset ? presetsFor(character, chat, arg.moduleContext).find((p) => p.name === settings.preset) : undefined
        const size = ratioSize(settings.ratio)
        let drawn = 0
        for (let index = 0; index < scenes.length; index++) {
            const prompt = composeImagePrompt(preset, scenes[index])
            const image = await generateAIImage(prompt.positive, character, prompt.negative, 'inlay', { ...size, characters: prompt.characters, ...(prompt.nai ? { nai: prompt.nai } : {}) })
            const target = findReply(arg.chaId, arg.chatId, arg.messageId)
            if (!target) break
            if (!image) {
                changeLine(target.message, drawing[index], null)
                continue
            }
            const img = new Image()
            img.src = image
            const inlayId = await writeInlayImage(img)
            keepPictureOwner(inlayId, arg.chaId, arg.chatId)
            const after = findReply(arg.chaId, arg.chatId, arg.messageId)
            if (!after || !changeLine(after.message, drawing[index], inlayLine(inlayId))) continue
            rememberAuxLines(after.message, [inlayLine(inlayId)])
            after.message.nodeOnlyIllustrations = { ...(after.message.nodeOnlyIllustrations ?? {}), [inlayId]: prompt }
            drawn++
        }
        return drawn
    } catch (error) {
        console.error(error)
        notifyError(`${language.illustrationFailed}: ${error}`)
        return 0
    } finally {
        // A "drawing…" line never stays behind.
        const left = findReply(arg.chaId, arg.chatId, arg.messageId)
        if (left) for (const line of placed) changeLine(left.message, line, null)
        setIllustrating(arg.messageId, false)
    }
}

/** After a reply: draw when the bot draws on its own and the reply has no pictures yet. */
export function startAutoIllustration(arg: { character: character, chat: Chat, moduleContext?: ModuleRuntimeContext }): void {
    const settings = illustrationSettings(arg.character.nodeOnlyIllustration)
    if (!settings.enabled || settings.trigger !== 'auto') return
    const messages = arg.chat.message ?? []
    let reply: Message | null = null
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.isComment) continue
        if (messages[i]?.role === 'char') reply = messages[i]
        break
    }
    if (!reply?.chatId || Object.keys(reply.nodeOnlyIllustrations ?? {}).length > 0) return
    void illustrateReply({ chaId: arg.character.chaId, chatId: arg.chat.id, messageId: reply.chatId, moduleContext: arg.moduleContext })
}

/** Pictures being drawn again one at a time from the album, by picture id. */
export const redrawingIllustrations = writable<ReadonlySet<string>>(new Set())

function setRedrawing(inlayId: string, on: boolean) {
    redrawingIllustrations.update((current) => {
        const next = new Set(current)
        if (on) next.add(inlayId)
        else next.delete(inlayId)
        return next
    })
}

/**
 * One picture of a reply drawn again from the scene it was drawn from, with
 * another seed (Lightboard's per-scene 재생성; the user's request,
 * 2026-11-09). The new picture takes its place. Its id, or null.
 */
export async function redrawIllustration(arg: { chaId: string, chatId: string, messageId: string, inlayId: string }): Promise<string | null> {
    const found = findReply(arg.chaId, arg.chatId, arg.messageId)
    const prompt = found?.message.nodeOnlyIllustrations?.[arg.inlayId]
    if (!found || !prompt || get(redrawingIllustrations).has(arg.inlayId)) return null
    if (DBState.db.sdProvider === '') {
        notifyError(language.illustrationNoImageProvider)
        return null
    }
    setRedrawing(arg.inlayId, true)
    try {
        const size = ratioSize(illustrationSettings(found.character.nodeOnlyIllustration).ratio)
        // A preset's fixed seed would draw the same picture.
        const nai = prompt.nai ? { ...prompt.nai, seed: undefined } : undefined
        const image = await generateAIImage(prompt.positive, found.character, prompt.negative, 'inlay', { ...size, characters: prompt.characters, ...(nai ? { nai } : {}) })
        if (!image) return null
        const img = new Image()
        img.src = image
        const inlayId = await writeInlayImage(img)
        keepPictureOwner(inlayId, arg.chaId, arg.chatId)
        const after = findReply(arg.chaId, arg.chatId, arg.messageId)
        if (!after || !changeLine(after.message, inlayLine(arg.inlayId), inlayLine(inlayId))) return null
        while (changeLine(after.message, inlayLine(arg.inlayId), inlayLine(inlayId))) { /* every copy of the line */ }
        rememberAuxLines(after.message, [inlayLine(inlayId)])
        after.message.nodeOnlyIllustrations = Object.fromEntries(Object.entries(after.message.nodeOnlyIllustrations ?? {})
            .map(([id, kept]) => (id === arg.inlayId ? [inlayId, kept] : [id, kept])))
        return inlayId
    } catch (error) {
        console.error(error)
        notifyError(`${language.illustrationFailed}: ${error}`)
        return null
    } finally {
        setRedrawing(arg.inlayId, false)
    }
}

/** One picture 🎨 drew taken out of its reply (the picture itself stays in storage). */
export function takeOutIllustration(message: Message, inlayId: string): boolean {
    if (!message.nodeOnlyIllustrations?.[inlayId]) return false
    while (changeLine(message, inlayLine(inlayId), null)) { /* every copy of the line */ }
    const rest = Object.fromEntries(Object.entries(message.nodeOnlyIllustrations).filter(([id]) => id !== inlayId))
    if (Object.keys(rest).length > 0) message.nodeOnlyIllustrations = rest
    else delete message.nodeOnlyIllustrations
    return true
}

export interface IllustrationBatch {
    chatId: string
    done: number
    total: number
    drawn: number
    stopping: boolean
}

/** The album's "draw the replies without a picture", while it runs (one at a time, app-wide). */
export const illustrationBatch = writable<IllustrationBatch | null>(null)

export function stopIllustrationBatch(): void {
    illustrationBatch.update((batch) => (batch ? { ...batch, stopping: true } : batch))
}

/**
 * Draw the replies one after another (NovelAI takes one picture at a time),
 * each at least one picture. A reply that got a picture meanwhile is skipped.
 * How many pictures were drawn.
 */
export async function illustrateRepliesInTurn(arg: { chaId: string, chatId: string, messageIds: readonly string[], moduleContext?: ModuleRuntimeContext }): Promise<number> {
    if (get(illustrationBatch) || arg.messageIds.length === 0) return 0
    illustrationBatch.set({ chatId: arg.chatId, done: 0, total: arg.messageIds.length, drawn: 0, stopping: false })
    let drawn = 0
    try {
        for (let i = 0; i < arg.messageIds.length; i++) {
            if (get(illustrationBatch)?.stopping) break
            const found = findReply(arg.chaId, arg.chatId, arg.messageIds[i])
            if (found && inlayIdsOf(found.message.data).length === 0) {
                drawn += await illustrateReply({ chaId: arg.chaId, chatId: arg.chatId, messageId: arg.messageIds[i], moduleContext: arg.moduleContext, atLeastOne: true })
            }
            illustrationBatch.update((batch) => (batch ? { ...batch, done: i + 1, drawn } : batch))
        }
    } finally {
        illustrationBatch.set(null)
    }
    return drawn
}
