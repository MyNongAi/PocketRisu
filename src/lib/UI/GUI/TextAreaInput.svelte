<div
    class={"border border-darkborderc relative flex flex-col n-scroll focus-within:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus-within:ring-borderc focus-within:ring-2 focus-within:outline-hidden transition-colors duration-200 z-20 focus-within:z-40"
        + (margin === 'top' ? ' mt-4' : margin === 'bottom' ? ' mb-4' : margin === 'both' ? ' mt-2 mb-2' : '')
        + ((className) ? (' ' + className) : '')}
    class:text-sm={size === 'sm' || (size === 'default' && $textAreaTextSize === 1)}
    class:text-md={size === 'md' || (size === 'default' && $textAreaTextSize === 2)}
    class:text-lg={size === 'lg' || (size === 'default' && $textAreaTextSize === 3)}
    class:text-xl={size === 'xl'}
    class:text-xs={size === 'xs' || (size === 'default' && $textAreaTextSize === 0)}
    class:w-full={fullwidth}
    class:h-20={height === '20' || (height === 'default' && $textAreaSize === -5)}
    class:h-24={height === '24' || (height === 'default' && $textAreaSize === -4)}
    class:h-28={height === '28' || (height === 'default' && $textAreaSize === -3)}
    class:h-32={height === '32' || (height === 'default' && $textAreaSize === -2)}
    class:h-36={height === '36' || (height === 'default' && $textAreaSize === -1)}
    class:h-40={height === 'default' && $textAreaSize === 0}
    class:h-44={height === 'default' && $textAreaSize === 1}
    class:h-48={height === 'default' && $textAreaSize === 2}
    class:h-52={height === 'default' && $textAreaSize === 3}
    class:h-56={height === 'default' && $textAreaSize === 4}
    class:h-60={height === 'default' && $textAreaSize === 5}
    class:h-full={height === 'full'}
    class:border-blue-400={koActive}
    class:ring-1={koActive}
    class:ring-blue-400={koActive}
    class:min-h-20={height === '20' || (height === 'default' && $textAreaSize === -5)}
    class:min-h-24={height === '24' || (height === 'default' && $textAreaSize === -4)}
    class:min-h-28={height === '28' || (height === 'default' && $textAreaSize === -3)}
    class:min-h-32={height === '32' || (height === 'default' && $textAreaSize === -2)}
    class:min-h-36={height === '36' || (height === 'default' && $textAreaSize === -1)}
    class:min-h-40={height === 'default' && $textAreaSize === 0}
    class:min-h-48={height === 'default' && $textAreaSize === 1}
    class:min-h-56={height === 'default' && $textAreaSize === 2}
    class:min-h-64={height === 'default' && $textAreaSize === 3}
    class:min-h-72={height === 'default' && $textAreaSize === 4}
    class:min-h-80={height === 'default' && $textAreaSize === 5}
    bind:this={highlightDom}
    onfocusout={() => {
        hideAutoComplete()
    }}
>
    <div class="relative flex-1 min-h-0 w-full">
    {#if !highlight || $disableHighlight}
        {#if matches.length > 0}
            <TextareaMarks bind:this={marks} textarea={textareaDom} text={draft} {matches} current={findOpen ? findIndex : -1} {padding} />
        {/if}
        <textarea
            bind:this={textareaDom}
            class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto"
            class:px-4={padding}
            class:py-2={padding}
            {autocomplete}
            {placeholder}
            id={id}
            value={draft}
            oninput={(e) => {
                if(!optimaizedInput){
                    writeShown(e.currentTarget.value)
                    onInput()
                    return
                }
                draft = e.currentTarget.value
                scheduleDraftCommit()
            }}
            onchange={() => {
                commitDraft()
                onchange()
            }}
            onblur={commitDraft}
            onkeydown={async (e) => {
                if(
                    (e.ctrlKey || e.shiftKey || e.altKey)
                    && hotkeyMatches((DBState.db.hotkeys ?? []).find(hk => hk.action === 'popupEditor'), e)
                ){
                    e.preventDefault()
                    commitDraft()
                    popUpEditorStore.value = shownValue
                    popUpEditorStore.mode = 'default'
                    popUpEditorStore.language = popupLanguage
                    popUpEditorStore.open = true

                    //lazy wait
                    while(popUpEditorStore.open){
                        await sleep(100)
                    }

                    applyValue(popUpEditorStore.value)
                }
            }}

            oncontextmenu={(e) => {
                if(DBState.db.longPressToPopupEditor){
                    e.preventDefault()
                    commitDraft()
                    popUpEditorStore.value = shownValue
                    popUpEditorStore.mode = 'default'
                    popUpEditorStore.language = popupLanguage
                    popUpEditorStore.open = true

                    //lazy wait
                    const checkInterval = setInterval(() => {
                        if(!popUpEditorStore.open){
                            applyValue(popUpEditorStore.value)
                            clearInterval(checkInterval)
                        }
                    }, 100)
                }
            }}
></textarea>
{:else}
    <div
        class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto px-4 py-2 wrap-break-word whitespace-pre-wrap"
        contenteditable="true"
        bind:textContent={() => shownValue, (next) => writeShown(next ?? '')}
        onkeydown={async (e) => {
            if(
                (e.ctrlKey || e.shiftKey || e.altKey)
                && hotkeyMatches((DBState.db.hotkeys ?? []).find(hk => hk.action === 'popupEditor'), e)
            ){
                e.preventDefault()
                commitDraft()
                popUpEditorStore.value = shownValue
                popUpEditorStore.mode = 'default'
                popUpEditorStore.language = popupLanguage
                popUpEditorStore.open = true

                while(popUpEditorStore.open){
                    await sleep(100)
                }

                applyValue(popUpEditorStore.value)
                return
            }
            handleKeyDown(e)
            onInput()
        }}
        oncontextmenu={(e) => {
            if(DBState.db.longPressToPopupEditor){
                e.preventDefault()
                commitDraft()
                popUpEditorStore.value = shownValue
                popUpEditorStore.mode = 'default'
                popUpEditorStore.language = popupLanguage
                popUpEditorStore.open = true

                const checkInterval = setInterval(() => {
                    if(!popUpEditorStore.open){
                        applyValue(popUpEditorStore.value)
                        clearInterval(checkInterval)
                    }
                }, 100)
            }
        }}
        role="textbox"
        tabindex="0"
        oninput={(e) => {
            autoComplete()
        }}
        onchange={(e) => {
            onchange()
        }}
        bind:this={inputDom}
        translate="no"
    >{shownValue}</div>
{/if}
    {#if resizable}
        <!-- In the text's own corner, not the button row (the user's request, 2026-10-28). -->
        <ResizeCorner target={highlightDom ?? null} storageKey={resizeKey} class="z-60" />
    {/if}
    </div>
    {#if showActionBar}
        <div class="shrink-0 flex items-center gap-0.5 px-1.5 py-1 border-t border-darkborderc text-textcolor2">
            {#if findable}
                <!-- Find in this field: typed straight into, in the bar's empty left (the user's request, 2026-10-28). -->
                <label class="flex min-w-0 flex-1 items-center gap-1 rounded px-1 focus-within:text-textcolor" data-field-find>
                    <SearchIcon size={14} class="shrink-0" />
                    <input
                        bind:this={findInput}
                        bind:value={findQuery}
                        class="min-w-0 flex-1 bg-transparent py-0.5 text-sm text-textcolor outline-hidden placeholder:text-textcolor2"
                        placeholder={language.findInField}
                        aria-label={language.findInField}
                        onkeydown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault()
                                stepFind(e.shiftKey ? -1 : 1)
                            } else if (e.key === 'Escape') {
                                e.preventDefault()
                                e.stopPropagation()
                                closeFind()
                                findInput?.blur()
                            }
                        }}
                    />
                    {#if findOpen}
                        <span class="shrink-0 px-0.5 text-xs tabular-nums" aria-live="polite">{findCount}</span>
                        <button type="button" class="p-1 rounded hover:text-textcolor transition-colors disabled:opacity-40" title={language.findPrevMatch} aria-label={language.findPrevMatch} disabled={matches.length === 0} onclick={() => stepFind(-1)}><ChevronUpIcon size={16} /></button>
                        <button type="button" class="p-1 rounded hover:text-textcolor transition-colors disabled:opacity-40" title={language.findNextMatch} aria-label={language.findNextMatch} disabled={matches.length === 0} onclick={() => stepFind(1)}><ChevronDownIcon size={16} /></button>
                        <button type="button" class="p-1 rounded hover:text-textcolor transition-colors" title={language.close} aria-label={language.close} onclick={closeFind}><XIcon size={16} /></button>
                    {/if}
                </label>
            {/if}
            <!-- Set aside while finding, so the find field keeps room in a narrow panel. -->
            {#if !findOpen}
            <div class="ml-auto flex shrink-0 items-center gap-0.5" data-field-actions>
            {#if koView}
                <!-- KO-VIEW (2026-11-22): the toggle only appears on opted-in fields. -->
                <button type="button" class="p-1 rounded hover:text-textcolor transition-colors disabled:opacity-40 min-w-6 {koColor}" title={koLabel} aria-label={koLabel} disabled={koBusy} onclick={toggleKo}>
                    {#if koBusy}<LoaderCircleIcon size={16} class="animate-spin" />{:else}{koActive ? 'A' : '가'}{/if}
                </button>
                {#if koStatus === 'stale'}<button type="button" class="rounded bg-amber-500/15 px-1 text-xs text-amber-600" onclick={resolveStale}>{language.koViewStale}</button>{/if}
            {/if}
            <button type="button" class="p-1 rounded hover:text-textcolor transition-colors" title={language.copy} aria-label={language.copy} onclick={copyValue}>
                {#if copied}
                    <CheckIcon size={16} class="text-green-500" />
                {:else}
                    <CopyIcon size={16} />
                {/if}
            </button>
            {#if !koActive}<button type="button" class="p-1 rounded hover:text-red-500 transition-colors" title={language.reset} aria-label={language.reset} onclick={resetValue}>
                <RefreshCwIcon size={16} />
            </button>{/if}
            <button type="button" class="p-1 rounded hover:text-textcolor transition-colors" title={language.hotkeyDesc.popupEditor} aria-label={language.hotkeyDesc.popupEditor} onclick={openPopupEditor}>
                <Maximize2 size={16} />
            </button>
            </div>
            {/if}
        </div>
    {/if}
    <div class="hidden absolute z-100 bg-bgcolor border border-darkborderc p-2 flex-col" bind:this={autoCompleteDom}>
        {#each autocompleteContents as content, i}
            <button class="w-full text-left py-1 px-2 bg-bgcolor" class:text-blue-500={selectingAutoComplete === i} onclick={() => {
                insertContent(content)
            }}>{content}</button>
        {/each}
    </div>
</div>

<script lang="ts">
    import { textAreaSize, textAreaTextSize } from 'src/ts/gui/guisize'
    import { highlighter, getNewHighlightId, removeHighlight, AllCBS } from 'src/ts/gui/highlight'
    import { sleep } from 'src/ts/util';
    import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { DBState, disableHighlight, popUpEditorStore } from 'src/ts/stores.svelte';
  import { isMobile } from 'src/ts/platform'
    import { hotkeyMatches } from 'src/ts/hotkey';
    import { Maximize2, CopyIcon, CheckIcon, RefreshCwIcon, SearchIcon, ChevronUpIcon, ChevronDownIcon, XIcon, LoaderCircleIcon } from '@lucide/svelte'
    import ResizeCorner from './ResizeCorner.svelte'
    import TextareaMarks from './TextareaMarks.svelte'
    import { findTextMatches, MAX_TEXT_MATCHES, stepMatch } from 'src/ts/gui/textMatches'
    import { alertConfirm, alertSelect, notifyError } from 'src/ts/alert'
    import { fingerprint, koViewStatus, setKoEntry, type KoOwner } from 'src/ts/koView'
    import { koFieldViews, koViewKey, setKoViews } from 'src/ts/koViewState.svelte'
    import { ColorSchemeTypeStore } from 'src/ts/gui/colorscheme'
    import { translateKoView } from 'src/ts/koViewTranslate'
    import { isSecureContext } from 'src/ts/secureContext'
    import { language } from 'src/lang'
    interface Props {
        size?: 'xs'|'sm'|'md'|'lg'|'xl'|'default';
        autocomplete?: 'on'|'off';
        placeholder?: string;
        value: string;
        id?: string;
        padding?: boolean;
        margin?: "none"|"top"|"bottom"|"both";
        onInput?: any;
        fullwidth?: boolean;
        height?: '20'|'24'|'28'|'32'|'36'|'full'|'default';
        className?: string;
        optimaizedInput?: boolean;
        highlight?: boolean;
        onchange?: () => void;
        popupLanguage?: string;
        actionBar?: boolean;
        /**
         * Remembers the height the corner triangle (ResizeCorner) dragged the
         * field to, per key on this device; without one it lasts while shown.
         */
        resizeKey?: string;
        /** Marks this text wherever it occurs (the lorebook search). */
        searchText?: string;
        /** A find button in the action bar opens a find bar for this field. */
        findable?: boolean;
        koView?: { owner: KoOwner & { chaId?: string, id?: string }, key: string };
    }

    let {
        size = 'default',
        autocomplete = 'off',
        placeholder = '',
        value = $bindable(),
        id = undefined,
        padding = true,
        margin = "none",
        onInput = () => {},
        fullwidth = false,
        height = 'default',
        className = '',
        optimaizedInput = true,
        highlight = false,
        onchange = () => {},
        popupLanguage = 'markdown',
        actionBar = undefined,
        resizeKey = undefined,
        searchText = '',
        findable = false,
        koView = undefined
    }: Props = $props();

    // Every field gets the corner triangle (the user's request, 2026-10-26)
    // except one that fills its container.
    const resizable = $derived(height !== 'full')

    // `actionBar` prop overrides per-field; otherwise follow the accessibility toggle.
    const showActionBar = $derived(actionBar ?? DBState.db.showInputActionBar ?? true)
    let copied = $state(false)
    let koBusy = $state(false)
    const viewKey = $derived(koView ? koViewKey(koView.owner, koView.key) : undefined)
    const koActive = $derived(!!viewKey && koFieldViews.has(viewKey))
    const koEntry = $derived(koView?.owner.nodeOnlyKo?.[koView.key])
    const shownValue = $derived(koActive ? (koEntry?.text ?? '') : (value ?? ''))
    const koStatus = $derived(koViewStatus(koEntry, value ?? ''))
    const koLabel = $derived(`${koActive ? language.koViewEnglish : language.koViewKorean} · ${
        koStatus === 'current' ? language.koViewCurrent : koStatus === 'stale' ? language.koViewStale : language.koViewNone}`)
    const koColor = $derived($ColorSchemeTypeStore === 'light'
        ? { current: 'text-emerald-700', stale: 'text-amber-700', none: 'text-red-700' }[koStatus]
        : { current: 'text-emerald-400', stale: 'text-amber-400', none: 'text-red-400' }[koStatus])

    function writeShown(next: string, korean = koActive) {
        if (korean && koView) {
            const old = koView.owner.nodeOnlyKo?.[koView.key]
            setKoEntry(koView.owner, koView.key, { text: next, src: old?.src ?? fingerprint(value ?? '') })
        } else value = next
    }
    async function makeKorean() {
        if (!koView) return false
        const { owner, key } = koView
        koBusy = true
        try {
            const source = value ?? ''
            const text = await translateKoView(source)
            setKoEntry(owner, key, { text, src: fingerprint(source) })
            return true
        } catch (error) {
            notifyError(error instanceof Error && error.message === 'translator-none' ? language.koViewPickTranslator : language.koViewFailed)
            return false
        } finally { koBusy = false }
    }
    async function toggleKo() {
        commitDraft()
        const key = viewKey
        if (!key) return
        if (koActive) setKoViews([key], false)
        else if (koStatus !== 'none' || await makeKorean()) setKoViews([key], true)
        closeFind()
    }
    async function resolveStale() {
        if (!koView) return
        const choice = Number.parseInt(await alertSelect([language.koViewRetranslate, language.koViewMarkMatching, language.cancel]))
        if (choice === 0) {
            if (await alertConfirm(language.koViewOverwriteWarning)) await makeKorean()
        } else if (choice === 1) {
            const old = koView.owner.nodeOnlyKo?.[koView.key]
            if (old) setKoEntry(koView.owner, koView.key, { text: old.text, src: fingerprint(value ?? '') })
        }
    }
    let copiedTimer: ReturnType<typeof setTimeout> | null = null
    let selectingAutoComplete = $state(0)
    // TODO: Review if highlight prop can change dynamically - if so, this needs to be reactive
    // svelte-ignore state_referenced_locally
    let highlightId = highlight ? getNewHighlightId() : 0
    let highlightDom: HTMLDivElement = $state()
    let optiValue = $state(value)
    let hlTimer: ReturnType<typeof setTimeout> | null = null
    let autoCompleteDom: HTMLDivElement = $state()
    let autocompleteContents:string[] = $state([])
    let inputDom: HTMLDivElement = $state()

    // Typing goes into a draft. The bound value is usually a database field,
    // and every write to one makes the save watchers walk the whole selected
    // character or all root settings (tens of thousands of nodes), so writing
    // per keystroke made long lorebook and persona texts lag. The draft is
    // written once typing pauses, on blur, and before the page hides.
    // optimaizedInput=false keeps the old write-through for live previews.
    const DRAFT_COMMIT_MS = 250
    let draft = $state(untrack(() => shownValue))
    let draftDirty = false
    let draftInKorean = false
    let draftTimer: ReturnType<typeof setTimeout> | null = null
    $effect(() => {
        const external = shownValue
        // A bulk switch may arrive before blur or the 250 ms draft timer.
        if (draftDirty && draftInKorean !== koActive) untrack(commitDraft)
        if (!draftDirty) draft = external
    })
    function scheduleDraftCommit() {
        draftInKorean = koActive
        draftDirty = true
        if (draftTimer) clearTimeout(draftTimer)
        draftTimer = setTimeout(commitDraft, DRAFT_COMMIT_MS)
    }
    function commitDraft() {
        if (draftTimer) {
            clearTimeout(draftTimer)
            draftTimer = null
        }
        if (!draftDirty) return
        draftDirty = false
        if (draftInKorean !== koActive || shownValue !== draft) {
            writeShown(draft, draftInKorean)
            onInput()
        }
    }
    /** A value this component sets itself (popup editor result, reset). */
    function applyValue(next: string) {
        if (draftTimer) {
            clearTimeout(draftTimer)
            draftTimer = null
        }
        draftDirty = false
        draft = next
        writeShown(next)
        onInput()
    }

    // Search marks (the user's request, 2026-10-26): the find bar's text, or
    // else the text a list searches for (searchText), marked in the field.
    let textareaDom = $state<HTMLTextAreaElement>()
    let marks = $state<TextareaMarks>()
    let findInput = $state<HTMLInputElement>()
    let findQuery = $state('')
    const findOpen = $derived(findQuery.trim().length > 0)
    let findIndex = $state(-1)
    const markedText = $derived(findOpen && findQuery.trim() ? findQuery : searchText)
    const matches = $derived(findTextMatches(draft, markedText))
    const findCount = $derived(matches.length === 0
        ? (findQuery.trim() ? '0' : '')
        : `${findIndex + 1}/${matches.length}${matches.length >= MAX_TEXT_MATCHES ? '+' : ''}`)

    async function reveal(index: number) {
        await tick()
        marks?.reveal(index)
    }
    function closeFind() {
        findQuery = ''
        findIndex = -1
    }
    function stepFind(step: 1 | -1) {
        findIndex = stepMatch(findIndex, matches.length, step)
        if (findIndex >= 0) void reveal(findIndex)
    }
    // A new find text starts at its first match.
    $effect(() => {
        if (!findOpen) return
        findQuery
        const count = untrack(() => matches.length)
        findIndex = count > 0 ? 0 : -1
        if (count > 0) void reveal(0)
    })
    // Editing the text keeps the find bar's place within the new matches.
    $effect(() => {
        const count = matches.length
        if (untrack(() => findIndex) >= count) findIndex = count - 1
    })
    // The list's search shows its first match unless the field is being typed in.
    $effect(() => {
        const text = searchText
        if (!text || untrack(() => findOpen)) return
        if (untrack(() => matches.length) > 0 && document.activeElement !== textareaDom) void reveal(0)
    })

    const commitOnHide = () => {
        if (document.visibilityState === 'hidden') commitDraft()
    }

    const autoComplete = () => {
        if(isMobile){
            return
        }
        //autocomplete
        selectingAutoComplete = 0
        const sel = window.getSelection()
        if(!sel){
            return
        }

        const range = sel.getRangeAt(0)

        if(range){
            const qValue = (range.startContainer).textContent
            const splited = qValue.substring(0, range.startOffset).split('{{')
            if(splited.length === 1){
                hideAutoComplete()
                return
            }
            const qText = splited.pop()
            let filtered = AllCBS.filter((cb) => cb.startsWith(qText))
            if(filtered.length === 0){
                hideAutoComplete()
                return
            }
            filtered = filtered.slice(0, 10)
            autocompleteContents = filtered
        }

        const hlRect = highlightDom.getBoundingClientRect()
        const rect = range.getBoundingClientRect()
        if(rect.top === 0 && rect.left === 0){
            hideAutoComplete()
            return
        }
        const top = rect.top - hlRect.top + 15
        const left = rect.left - hlRect.left
        autoCompleteDom.style.top = top + 'px'
        autoCompleteDom.style.left = left + 'px'
        autoCompleteDom.style.display = 'flex'
    }

    const insertContent = (insertContent:string, type:'autoComplete'|'paste' = 'autoComplete') => {
        console.log(insertContent)
        const sel = window.getSelection()
        if(sel){
            const range = sel.getRangeAt(0)
            let content = (range.startContainer).textContent
            let contentStart = content.substring(0, range.startOffset)
            let contentEnd = content.substring(range.startOffset)
            if(type === 'autoComplete'){
                contentStart = contentStart.substring(0, contentStart.lastIndexOf('{{'))
                if(insertContent.endsWith(':')){
                    insertContent = `{{${insertContent}:`
                }
                else if(insertContent.startsWith('#')){
                    insertContent = `{{${insertContent} `
                }
                else{
                    insertContent = `{{${insertContent}}}`
                }
            }

            const cons = contentStart + insertContent + contentEnd
            range.startContainer.textContent = cons
            hideAutoComplete()

            try {
                sel.collapse(range.startContainer, contentStart.length + insertContent.length)                
            } catch (error) {}
            //invoke onInput
            
            try {
                inputDom.dispatchEvent(new Event('input'))
                inputDom.dispatchEvent(new Event('change'))
            } catch (error) {}
        }
    }

    const hideAutoComplete = () => {
        autoCompleteDom.style.display = 'none'
        selectingAutoComplete = 0
        autocompleteContents = []
    }

    // Open the Monaco popup editor for this field, mirroring the contextmenu/hotkey path.
    const openPopupEditor = () => {
        commitDraft()
        popUpEditorStore.value = shownValue
        popUpEditorStore.mode = 'default'
        popUpEditorStore.language = popupLanguage
        popUpEditorStore.open = true

        const checkInterval = setInterval(() => {
            if(!popUpEditorStore.open){
                applyValue(popUpEditorStore.value)
                clearInterval(checkInterval)
            }
        }, 100)
    }

    const copyValue = async () => {
        commitDraft()
        const text = shownValue
        try {
            if(isSecureContext && navigator.clipboard?.writeText){
                await navigator.clipboard.writeText(text)
            }
            else {
                // Fallback for non-secure (remote http) contexts where the Clipboard API is unavailable
                const ta = document.createElement('textarea')
                ta.value = text
                ta.style.position = 'fixed'
                ta.style.opacity = '0'
                document.body.appendChild(ta)
                ta.focus()
                ta.select()
                document.execCommand('copy')
                document.body.removeChild(ta)
            }
            copied = true
            if(copiedTimer) clearTimeout(copiedTimer)
            copiedTimer = setTimeout(() => { copied = false }, 1500)
        } catch (error) {}
    }

    const resetValue = async () => {
        if(await alertConfirm(language.clearInputConfirm)){
            applyValue('')
        }
    }

    onMount(() => {
        highlighter(highlightDom, highlightId)
        // Before the save path's own hidden/pagehide flush (capture runs first).
        document.addEventListener('visibilitychange', commitOnHide, { capture: true })
        window.addEventListener('pagehide', commitDraft, { capture: true })
    })

    onDestroy(() => {
        document.removeEventListener('visibilitychange', commitOnHide, { capture: true })
        window.removeEventListener('pagehide', commitDraft, { capture: true })
        commitDraft()
        if (hlTimer) clearTimeout(hlTimer)
        if (copiedTimer) clearTimeout(copiedTimer)
        removeHighlight(highlightId)
    })

    const handleKeyDown = (e:KeyboardEvent) => {
        if(autocompleteContents.length >= 1){
            switch(e.key){
                case 'ArrowDown':
                    selectingAutoComplete = Math.min(selectingAutoComplete + 1, autocompleteContents.length - 1)
                    e.preventDefault()
                    return
                case 'ArrowUp':
                    selectingAutoComplete = Math.max(selectingAutoComplete - 1, 0)
                    e.preventDefault()
                    return
                case 'Enter':
                case 'Tab':
                    e.preventDefault()
                    insertContent(autocompleteContents[selectingAutoComplete])
                    return
                case 'Escape':
                    hideAutoComplete()
                    return
            }
        }
        if(e.key === 'Enter'){
            e.stopPropagation()
            e.preventDefault()
            insertTextAtSelection('\n')
        }
    }

    function insertTextAtSelection(txt:string) {

        txt = txt.replace(/\r/g, '')

        let div = inputDom;
        let sel = window.getSelection();
        let text = div.textContent;
        let before = Math.min(sel.focusOffset, sel.anchorOffset);
        let after = Math.max(sel.focusOffset, sel.anchorOffset);
        let afterStr = text.substring(after);
        if (afterStr == "") afterStr = "\n";
        div.textContent = text.substring(0, before) + txt + afterStr;
        sel.removeAllRanges();
        let range = document.createRange();
        range.setStart(div.childNodes[0], before + txt.length);
        range.setEnd(div.childNodes[0], before + txt.length);
        sel.addRange(range);
        try {
            inputDom.dispatchEvent(new Event('input'))
            inputDom.dispatchEvent(new Event('change'))
        } catch (error) {}
    }
        
    $effect.pre(() => {
        optiValue = shownValue
    });
    // Re-highlight on a debounce instead of every keystroke, and only when
    // highlighting is actually on for this editor.
    $effect.pre(() => {
        shownValue
        if (!highlight || $disableHighlight) return
        if (hlTimer) clearTimeout(hlTimer)
        hlTimer = setTimeout(() => highlighter(highlightDom, highlightId), 200)
    });

</script>
