<script lang="ts" module>
    // The NovelAI box starts folded and stays as it was left for the session
    // (the user's request, 2026-10-28).
    let naiOpen = $state(false)
    // The fields from 그리는 때 to 참고할 앞 메시지 수 fold the same way
    // (the user's request, 2026-11-20: "노벨ai값처럼 드롭다운으로").
    let basicsOpen = $state(false)
</script>

<script lang="ts">
    // A bot's illustration settings (illustration.ts), unfolded under the 🎨
    // switch by its ⚙ (inline: in a dialog the select lists opened beside it
    // and a pick closed the dialog unsaved). Style presets are "프리셋 X" lorebook entries — the bot's
    // own, the chat's, a module's for every bot with it on (2026-10-20), and
    // the 🎨 module's for every bot, on or off (illustrationModule.ts,
    // 2026-10-26); "new preset" and a dropped image write into the 🎨 module.
    // The NovelAI values are the settings page's own fields, bound here too
    // (the user's request, 2026-10-26: one set, changed from either place),
    // or the picked preset's [NAI] (2026-10-28), with the API key.
    // (Selects sit in plain divs: a <label> around ShSelect sent its clicks to
    // the hidden native select, which closed the list at once.)
    import { onMount, untrack } from 'svelte'
    import { ImagesIcon, PlusIcon } from '@lucide/svelte'
    import { openIllustrationAlbum } from 'src/ts/illustrationAlbum.svelte'
    import { language } from 'src/lang'
    import { DBState, selectedCharID } from 'src/ts/stores.svelte'
    import { notifyError, notifySuccess } from 'src/ts/alert'
    import {
        illustrationSettings, newPresetSections, ratioSize,
        type IllustrationBotSettings, type NaiParams, type PresetSections,
    } from 'src/ts/process/illustration'
    import { newPresetFolder, presetsFor, restoreIllustrationPresets, setPresetNai, writableIllustrationModule } from 'src/ts/process/illustrationRun'
    import { illustrationModuleOf } from 'src/ts/process/illustrationModule'
    import { presetSourceLabel } from 'src/ts/process/illustrationPresetName'
    import { NAI_MODELS, NAI_NOISE_SCHEDULES, naiModelShort, naiSamplers, naiSwitches } from 'src/ts/process/naiOptions'
    import { captureModuleRuntimeContext, getModules } from 'src/ts/process/modules'
    import { presetNameFromFile, presetSectionsFromMeta, readImageGenMeta } from 'src/ts/process/imageMeta'
    import { FileDropSurface, draggedItemsAreImages } from 'src/ts/gui/fileDropSurface.svelte'
    import ShButton from '../UI/GUI/ShButton.svelte'
    import ShSwitch from '../UI/GUI/ShSwitch.svelte'
    import ShAccordion from '../UI/GUI/ShAccordion.svelte'
    import SelectInput from '../UI/GUI/SelectInput.svelte'
    import OptionInput from '../UI/GUI/OptionInput.svelte'
    import TextAreaInput from '../UI/GUI/TextAreaInput.svelte'
    import NumberInput from '../UI/GUI/NumberInput.svelte'
    import TextInput from '../UI/GUI/TextInput.svelte'


    let char = $derived(DBState.db.characters[$selectedCharID])
    let chat = $derived(char?.chats?.[char.chatPage])
    let settings = $derived(illustrationSettings(char?.nodeOnlyIllustration))
    let presets = $derived(char ? presetsFor(char, chat, captureModuleRuntimeContext(char, chat)) : [])
    let chosen = $derived(presets.find((preset) => preset.name === settings.preset))
    let direction = $state(untrack(() => char?.nodeOnlyIllustration?.direction ?? ''))

    function set<K extends keyof IllustrationBotSettings>(key: K, value: IllustrationBotSettings[K]) {
        if (!char) return
        char.nodeOnlyIllustration = { ...(char.nodeOnlyIllustration ?? {}), [key]: value }
    }

    $effect(() => {
        const text = direction
        if (!char || (char.nodeOnlyIllustration?.direction ?? '') === text) return
        set('direction', text)
    })

    // The note every bot's illustrations carry; kept off the database until it holds something.
    let commonNote = $state(untrack(() => DBState.db.nodeOnlyIllustrationNote ?? ''))
    $effect(() => {
        const text = commonNote
        if ((DBState.db.nodeOnlyIllustrationNote ?? '') === text) return
        if (text) DBState.db.nodeOnlyIllustrationNote = text
        else delete DBState.db.nodeOnlyIllustrationNote
    })

    onMount(() => { restoreIllustrationPresets() })

    // NovelAI: with a preset picked, the fields show and change its [NAI]; a
    // value it does not set shows the settings' one, and changing it writes it
    // into the preset (the user's request, 2026-10-28). Without one, the
    // settings page's own values.
    let presetNai = $derived(chosen?.nai ?? {})
    let naiModel = $derived(presetNai.model ?? DBState.db.NAIImgModel)
    let naiSampler = $derived(presetNai.sampler ?? DBState.db.NAIImgConfig?.sampler)
    let naiSchedule = $derived(presetNai.noise_schedule ?? DBState.db.NAIImgConfig?.noise_schedule)
    let switches = $derived(naiSwitches(naiModel, naiSampler))
    let size = $derived(ratioSize(settings.ratio))

    type NaiField = 'model' | 'sampler' | 'noise_schedule' | 'steps' | 'scale' | 'cfg_rescale' | 'sm' | 'sm_dyn' | 'variety'
    const CONFIG_KEYS = {
        sampler: 'sampler', noise_schedule: 'noise_schedule', steps: 'steps', scale: 'scale',
        cfg_rescale: 'cfg_rescale', sm: 'sm', sm_dyn: 'sm_dyn', variety: 'variety_plus',
    } as const
    function naiValue(key: Exclude<NaiField, 'model'>) {
        return presetNai[key] ?? DBState.db.NAIImgConfig?.[CONFIG_KEYS[key]]
    }
    // The Asset Maid style's own values are the plugin's to change.
    function locked(key: NaiField) {
        return !!chosen?.assetMaid && presetNai[key] !== undefined
    }
    function setNai<K extends NaiField>(key: K, value: NaiParams[K]) {
        if (locked(key)) {
            notifyError(language.illustrationNaiAssetMaid)
            return
        }
        if (chosen?.place && char) {
            if (!setPresetNai(chosen, char, chat, key, value)) notifyError(language.illustrationPresetMissing)
            return
        }
        if (key === 'model') DBState.db.NAIImgModel = value as string
        else (DBState.db.NAIImgConfig as unknown as Record<string, unknown>)[CONFIG_KEYS[key as Exclude<NaiField, 'model'>]] = value
    }

    const NUMBER_FIELDS = [
        { key: 'steps', label: 'illustrationNaiSteps', max: 2048 },
        { key: 'scale', label: 'illustrationNaiScale', max: 2048 },
        { key: 'cfg_rescale', label: 'illustrationNaiRescale', max: 1 },
    ] as const
    const SWITCH_FIELDS = [
        { key: 'sm', text: 'SMEA', shown: 'smea' },
        { key: 'sm_dyn', text: 'DYN', shown: 'dyn' },
        { key: 'variety', text: 'Variety+', shown: 'variety' },
    ] as const

    // Shown under the folded title: what a drawing would use now, preset values first.
    let naiSummary = $derived([
        naiModelShort(naiModel),
        `${language.illustrationNaiSteps} ${naiValue('steps')}`,
        `CFG ${naiValue('scale')}`,
    ].join(' · '))
    // Shown under the folded 그리기 설정 title (2026-11-20): when, how many, which ratio.
    const shortLabel = (text: string) => text.replace(/\s*\(.*\)\s*$/, '')
    let basicsSummary = $derived([
        settings.trigger === 'button' ? language.illustrationTriggerButton : language.illustrationTriggerAuto,
        shortLabel(({ '0-1': language.illustrationCount01, '1': language.illustrationCount1, '1-2': language.illustrationCount12, '1-3': language.illustrationCount13 } as Record<string, string>)[settings.count] ?? settings.count),
        shortLabel(({ portrait: language.illustrationRatioPortrait, landscape: language.illustrationRatioLandscape, square: language.illustrationRatioSquare } as Record<string, string>)[settings.ratio] ?? settings.ratio),
    ].join(' · '))
    const presetValue = (value: unknown) => language.illustrationNaiPresetValue.replace('{value}', typeof value === 'boolean' ? (value ? 'ON' : 'OFF') : String(value))

    // Where a new preset goes: the 🎨 module (every bot can pick it), or a
    // module on now (every bot with that module gets it).
    let ownModule = $derived(illustrationModuleOf(DBState.db))
    let target = $state('illustration')
    let moduleTargets = $derived(char ? getModules(captureModuleRuntimeContext(char, chat)).filter((module) => !!module && module.id !== ownModule?.id) : [])

    function freeName(base: string): string {
        const taken = new Set(presets.map((preset) => preset.name))
        let name = base
        for (let i = 2; taken.has(name); i++) name = `${base} ${i}`
        return name
    }

    // A "프리셋 X" folder (Positive, Negative, NAI), never active in the main prompt; it becomes the bot's preset.
    function addPreset(base: string, sections: PresetSections): void {
        if (!char) return
        const name = freeName(base)
        const module = (target !== 'illustration' && DBState.db.modules.find((m) => m?.id === target)) || writableIllustrationModule()
        module.lorebook = [...(module.lorebook ?? []), ...newPresetFolder(name, sections)]
        set('preset', name)
        notifySuccess(language.illustrationPresetCreated
            .replace('{name}', `프리셋 ${name}`)
            .replace('{where}', module.name))
    }

    function newPreset() {
        addPreset(language.illustrationNewPresetName, newPresetSections())
    }

    // Images dropped (or picked, on a phone): their prompt and settings, whole.
    let reading = $state(false)
    let fileInput: HTMLInputElement | undefined = $state()
    async function takeImages(files: File[]) {
        reading = true
        try {
            for (const file of files.filter((f) => f.type.startsWith('image/'))) {
                const meta = await readImageGenMeta(file)
                if (!meta) {
                    notifyError(`${language.illustrationNoMeta} (${file.name})`)
                    continue
                }
                addPreset(presetNameFromFile(file.name), presetSectionsFromMeta(meta, file.name))
            }
        } catch (error) {
            notifyError(error)
        } finally {
            reading = false
        }
    }
    const imageDrop = new FileDropSurface({ accepts: draggedItemsAreImages, onDrop: takeImages })
    $effect(() => imageDrop.attachWindowReset())
</script>

<div class="flex w-full flex-col gap-3 rounded-md border border-darkborderc p-2 text-sm">
        {#if DBState.db.sdProvider === ''}
            <p class="text-red-400">{language.illustrationNoImageProvider}</p>
        {:else if DBState.db.sdProvider !== 'novelai'}
            <p class="text-textcolor2">{language.illustrationNotNovelAI}</p>
        {/if}

        <div class="flex flex-col gap-3">
            <!-- 그리는 때 … 참고할 앞 메시지 수, folded like the NovelAI values
                 with a one-line summary (the user's request, 2026-11-20). -->
            {#snippet basicsTitle()}
                <span class="flex min-w-0 flex-col leading-tight">
                    <span class="text-sm font-semibold text-textcolor">{language.illustrationBasics}</span>
                    {#if !basicsOpen}<span class="truncate text-xs font-normal text-textcolor2" data-illustration-basics-summary>{basicsSummary}</span>{/if}
                </span>
            {/snippet}
            <div data-illustration-basics>
            <ShAccordion bind:open={basicsOpen} trigger={basicsTitle} class="w-full" bodyClass="flex flex-col gap-1.5 text-xs">
                <div class="flex flex-col gap-1">
                    <span class="text-textcolor2">{language.illustrationTrigger}</span>
                    <SelectInput size="sm" value={settings.trigger} onchange={(e) => set('trigger', e.currentTarget.value as any)}>
                        <OptionInput value="auto">{language.illustrationTriggerAuto}</OptionInput>
                        <OptionInput value="button">{language.illustrationTriggerButton}</OptionInput>
                    </SelectInput>
                </div>
                <div class="flex flex-col gap-1">
                    <span class="text-textcolor2">{language.illustrationCount}</span>
                    <SelectInput size="sm" value={settings.count} onchange={(e) => set('count', e.currentTarget.value as any)}>
                        <OptionInput value="0-1">{language.illustrationCount01}</OptionInput>
                        <OptionInput value="1">{language.illustrationCount1}</OptionInput>
                        <OptionInput value="1-2">{language.illustrationCount12}</OptionInput>
                        <OptionInput value="1-3">{language.illustrationCount13}</OptionInput>
                    </SelectInput>
                </div>
                <div class="flex flex-col gap-1">
                    <span class="text-textcolor2">{language.illustrationPosition}</span>
                    <SelectInput size="sm" value={settings.position} onchange={(e) => set('position', e.currentTarget.value as any)}>
                        <OptionInput value="auto">{language.illustrationPositionAuto}</OptionInput>
                        <OptionInput value="top">{language.illustrationPositionTop}</OptionInput>
                        <OptionInput value="middle">{language.illustrationPositionMiddle}</OptionInput>
                        <OptionInput value="bottom">{language.illustrationPositionBottom}</OptionInput>
                    </SelectInput>
                </div>
                <div class="flex flex-col gap-1">
                    <span class="text-textcolor2">{language.illustrationRatio}</span>
                    <SelectInput size="sm" value={settings.ratio} onchange={(e) => set('ratio', e.currentTarget.value as any)}>
                        <OptionInput value="portrait">{language.illustrationRatioPortrait}</OptionInput>
                        <OptionInput value="landscape">{language.illustrationRatioLandscape}</OptionInput>
                        <OptionInput value="square">{language.illustrationRatioSquare}</OptionInput>
                    </SelectInput>
                </div>
                <div class="flex flex-col gap-1">
                    <span class="text-textcolor2">{language.illustrationMaxCharacters}</span>
                    <SelectInput size="sm" value={String(settings.maxCharacters)} onchange={(e) => set('maxCharacters', Number(e.currentTarget.value))}>
                        <OptionInput value="1">1</OptionInput>
                        <OptionInput value="2">2</OptionInput>
                        <OptionInput value="3">3</OptionInput>
                    </SelectInput>
                </div>
                <!-- What goes along to the auxiliary model (the user's toggle, 2026-10-28). -->
                <div class="flex flex-col gap-1" data-illustration-lore>
                    <span class="text-textcolor2">{language.illustrationLore}</span>
                    <SelectInput size="sm" value={settings.lore} onchange={(e) => set('lore', e.currentTarget.value as any)}>
                        <OptionInput value="scene">{language.illustrationLoreScene}</OptionInput>
                        <OptionInput value="all">{language.illustrationLoreAll}</OptionInput>
                    </SelectInput>
                </div>
                <div class="flex flex-col gap-1">
                    <span class="text-textcolor2">{language.illustrationContextCount}</span>
                    <SelectInput size="sm" value={String(settings.contextCount)} onchange={(e) => set('contextCount', Number(e.currentTarget.value))}>
                        {#each [0, 1, 2, 3, 4, 5] as count (count)}
                            <OptionInput value={String(count)}>{count}</OptionInput>
                        {/each}
                    </SelectInput>
                </div>
            </ShAccordion>
            </div>
            <div class="flex items-center justify-between gap-2 min-h-10">
                <span>{language.illustrationNsfw}</span>
                <ShSwitch checked={settings.nsfw} onCheckedChange={(checked) => set('nsfw', checked)} />
            </div>
        </div>

        <div class="flex flex-col gap-1">
            <span>{language.illustrationPreset}</span>
            <div class="flex flex-col gap-2">
                <SelectInput value={settings.preset ?? ''} onchange={(e) => set('preset', e.currentTarget.value || undefined)}>
                    <OptionInput value="">{language.illustrationPresetNone}</OptionInput>
                    {#each presets as preset (preset.name)}
                        <!-- Only a preset from outside the 🎨 module says where it is from (2026-12-11). -->
                        {@const source = presetSourceLabel(preset, ownModule?.id)}
                        <OptionInput value={preset.name}>{preset.name}{source ? ` · ${source}` : ''}</OptionInput>
                    {/each}
                </SelectInput>
                <!-- Asked only when there is somewhere else to put it than the 🎨 module (2026-12-11). -->
                {#if moduleTargets.length > 0}
                    <div class="flex items-center gap-2 text-xs" data-illustration-target>
                        <span class="shrink-0 text-textcolor2">{language.illustrationTarget}</span>
                        <SelectInput size="sm" className="grow" value={target} onchange={(e) => { target = e.currentTarget.value }}>
                            <OptionInput value="illustration">{ownModule?.name ?? language.illustrationModuleName}</OptionInput>
                            {#each moduleTargets as module (module.id)}
                                <OptionInput value={module.id}>{module.name}</OptionInput>
                            {/each}
                        </SelectInput>
                    </div>
                {/if}
                <div class="flex flex-wrap gap-2">
                    <ShButton size="sm" variant="outline" onclick={newPreset}><PlusIcon size={14}/> {language.illustrationNewPreset}</ShButton>
                    <!-- Each preset drawn once, to pick by the picture (the 🎨 album's 화풍 샘플). -->
                    <ShButton size="sm" variant="outline" onclick={() => { if (char) openIllustrationAlbum(char.chaId, chat?.id ?? '', 'samples') }} data-illustration-samples-open><ImagesIcon size={14}/> {language.illustrationSamplesOpen}</ShButton>
                </div>
                <!-- NovelAI / WebUI images: drop (or tap to pick) to make a preset of everything they hold. -->
                <div
                    role="button"
                    tabindex="0"
                    class="flex min-h-16 cursor-pointer items-center justify-center rounded-md border border-dashed px-2 py-3 text-center text-xs {imageDrop.active ? 'border-primary bg-primary/10 text-textcolor' : 'border-darkborderc text-textcolor2 hover:border-textcolor2'}"
                    ondragenter={imageDrop.over}
                    ondragover={imageDrop.over}
                    ondragleave={imageDrop.leave}
                    ondrop={imageDrop.drop}
                    onclick={() => fileInput?.click()}
                    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput?.click() } }}
                >
                    {reading ? language.illustrationReadingImage : language.illustrationFromImageHint}
                </div>
                <input
                    bind:this={fileInput}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    class="hidden"
                    onchange={(e) => { void takeImages(Array.from(e.currentTarget.files ?? [])); e.currentTarget.value = '' }}
                />
            </div>
            {#if settings.preset && !chosen}
                <span class="text-xs text-yellow-500">{language.illustrationPresetMissing}</span>
            {/if}
        </div>

        {#if DBState.db.sdProvider === 'novelai' && DBState.db.NAIImgConfig}
            <!-- The settings page's NovelAI fields, or the picked preset's [NAI] (a value it sets is marked). -->
            {#snippet naiTitle()}
                <span class="flex min-w-0 flex-col leading-tight">
                    <span class="text-sm font-semibold text-textcolor">{language.illustrationNai}</span>
                    {#if !naiOpen}<span class="truncate text-xs font-normal text-textcolor2" data-illustration-nai-summary>{naiSummary}</span>{/if}
                </span>
            {/snippet}
            <!-- The label, marked when the picked preset sets the value.
                 Kept outside the accordion: a snippet inside a component becomes its prop. -->
            {#snippet label(text: string, fromPreset: boolean)}
                <span class="min-w-0 text-textcolor2">{text}{#if fromPreset}<span class="ml-1 text-yellow-500" data-nai-from-preset>· {language.illustrationNaiFromPreset}</span>{/if}</span>
            {/snippet}
            <div data-illustration-nai>
            <ShAccordion bind:open={naiOpen} trigger={naiTitle} class="w-full" bodyClass="flex flex-col gap-1.5 text-xs">
                {#if chosen?.place}
                    <span class="text-yellow-500" data-nai-saves-to>{language.illustrationNaiSavesTo.replace('{name}', chosen.name)}</span>
                {:else if chosen?.assetMaid}
                    <span class="text-yellow-500" data-nai-asset-maid>{language.illustrationNaiAssetMaid}</span>
                {/if}
                <div class="flex flex-col gap-1">
                    {@render label(language.illustrationNaiApiKey, false)}
                    <TextInput size="sm" hideText deferred placeholder="pst-..." bind:value={DBState.db.NAIApiKey} />
                </div>
                <div class="flex flex-col gap-1">
                    {@render label(language.illustrationNaiModel, presetNai.model !== undefined)}
                    <SelectInput size="sm" value={naiModel} onchange={(e) => setNai('model', e.currentTarget.value)}>
                        {#each NAI_MODELS as model (model)}
                            <OptionInput value={model}>{model}</OptionInput>
                        {/each}
                    </SelectInput>
                </div>
                <div class="flex flex-col gap-1">
                    {@render label(language.illustrationNaiSampler, presetNai.sampler !== undefined)}
                    {#if locked('sampler')}
                        <span class="px-1 text-textcolor2">{naiSamplers(naiModel).find((s) => s.value === naiSampler)?.label ?? naiSampler}</span>
                    {:else}
                        <SelectInput size="sm" value={naiSampler} onchange={(e) => setNai('sampler', e.currentTarget.value)}>
                            {#each naiSamplers(naiModel) as sampler (sampler.value)}
                                <OptionInput value={sampler.value}>{sampler.label}</OptionInput>
                            {/each}
                        </SelectInput>
                    {/if}
                </div>
                <div class="flex flex-col gap-1">
                    {@render label(language.illustrationNaiSchedule, presetNai.noise_schedule !== undefined)}
                    {#if locked('noise_schedule')}
                        <span class="px-1 text-textcolor2">{naiSchedule}</span>
                    {:else}
                        <SelectInput size="sm" value={naiSchedule} onchange={(e) => setNai('noise_schedule', e.currentTarget.value)}>
                            {#each NAI_NOISE_SCHEDULES as schedule (schedule)}
                                <OptionInput value={schedule}>{schedule}</OptionInput>
                            {/each}
                        </SelectInput>
                    {/if}
                </div>
                {#each NUMBER_FIELDS as field (field.key)}
                    <div class="flex items-center justify-between gap-2">
                        {@render label(language[field.label], presetNai[field.key] !== undefined)}
                        <div class="shrink-0">
                            <NumberInput size="sm" padding className="w-20" min={0} max={field.max} value={Number(naiValue(field.key))} disabled={locked(field.key)}
                                onChange={(e) => { const n = Number(e.currentTarget.value); if (Number.isFinite(n)) setNai(field.key, n) }} />
                        </div>
                    </div>
                {/each}
                {#each SWITCH_FIELDS as field (field.key)}
                    {#if switches[field.shown]}
                        <div class="flex min-h-8 items-center justify-between gap-2">
                            {@render label(field.text, presetNai[field.key] !== undefined)}
                            <div class="shrink-0">
                                <ShSwitch checked={!!naiValue(field.key)} disabled={locked(field.key)} onCheckedChange={(v) => setNai(field.key, v)} />
                            </div>
                        </div>
                    {/if}
                {/each}
                {#if switches.decrisp}
                    <div class="flex min-h-8 items-center justify-between gap-2">
                        {@render label('Decrisp', false)}
                        <ShSwitch checked={!!DBState.db.NAIImgConfig.decrisp} onCheckedChange={(v) => DBState.db.NAIImgConfig.decrisp = v} />
                    </div>
                {/if}
                {#if switches.legacyUc}
                    <div class="flex min-h-8 items-center justify-between gap-2">
                        {@render label('Legacy UC', false)}
                        <ShSwitch checked={!!DBState.db.NAIImgConfig.legacy_uc} onCheckedChange={(v) => DBState.db.NAIImgConfig.legacy_uc = v} />
                    </div>
                {/if}
                <div class="flex items-center justify-between gap-2">
                    <span class="text-textcolor2">{language.illustrationNaiSeed}</span>
                    <span class={presetNai.seed !== undefined ? 'text-yellow-500' : 'text-textcolor2'}>{presetNai.seed !== undefined ? presetValue(presetNai.seed) : language.illustrationNaiSeedRandom}</span>
                </div>
                <div class="flex items-center justify-between gap-2">
                    <span class="text-textcolor2">{language.illustrationNaiSize}</span>
                    <span class="text-right text-textcolor2">{size.width}×{size.height} · {language.illustrationNaiSizeHint}</span>
                </div>
                {#if !chosen?.assetMaid}
                    <span class="text-textcolor2">{chosen?.place ? language.illustrationNaiPresetLinked : language.illustrationNaiLinked}</span>
                {/if}
            </ShAccordion>
            </div>
        {/if}

        <!-- The illustration author's notes: every bot's, then this bot's (the user's choice, 2026-10-28). -->
        <div class="flex flex-col gap-1" data-illustration-common-note>
            <span>{language.illustrationCommonNote}</span>
            <TextAreaInput bind:value={commonNote} size="sm" placeholder={language.illustrationCommonNoteHint} />
        </div>
        <div class="flex flex-col gap-1">
            <span>{language.illustrationDirection}</span>
            <TextAreaInput bind:value={direction} size="sm" placeholder={language.illustrationDirectionHint} />
        </div>
</div>
