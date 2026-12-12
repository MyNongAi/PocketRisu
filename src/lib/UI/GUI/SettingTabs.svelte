<script lang="ts" module>
    import { getContext, setContext } from "svelte";

    const BOXED_TABS = Symbol("setting-tabs-boxed");

    /**
     * Sub-tabs under this component draw as the official client's boxed
     * buttons (equal widths) instead of the underline strip. Labels wrap only
     * at spaces (keep-all), so a narrow box shows "정규식 / 스크립트" rather
     * than breaking inside a word. The Ctrl+Q side panel uses it; the
     * settings page keeps the strip.
     */
    export function useBoxedSettingTabs() {
        setContext(BOXED_TABS, true);
    }
</script>

<script lang="ts">
    interface Tab {
        label: string;
        value: number;
    }

    let {
        tabs,
        selected = $bindable(0),
        sticky = false,
        onSelect = () => {},
    }: {
        tabs: Tab[];
        selected?: number;
        sticky?: boolean;
        onSelect?: (value: number) => void;
    } = $props();

    const boxed = getContext<boolean | undefined>(BOXED_TABS) === true;
    let rail: HTMLDivElement;
    let width = $state(0);
    const current = $derived(Math.max(0, tabs.findIndex(tab => tab.value === selected)));

    // Move only the horizontal rail. scrollIntoView would also move the
    // settings page away from an item just opened by search.
    $effect(() => {
        if (!width) return;
        const button = rail.children[current];
        if (!button) return;
        const bounds = rail.getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        if (rect.left < bounds.left) rail.scrollLeft += rect.left - bounds.left;
        else if (rect.right > bounds.right) rail.scrollLeft += rect.right - bounds.right;
    });

    function navigate(e: KeyboardEvent, index: number) {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        let next: number;
        switch (e.key) {
            case 'ArrowRight': next = (index + 1) % tabs.length; break;
            case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
            case 'Home': next = 0; break;
            case 'End': next = tabs.length - 1; break;
            default: return;
        }
        e.preventDefault();
        e.stopPropagation();
        selected = tabs[next].value;
        onSelect(selected);
        (rail.children[next] as HTMLButtonElement).focus({ preventScroll: true });
    }
</script>

{#if boxed}
<div class="flex w-full shrink-0 overflow-hidden rounded-md border border-darkborderc mb-4"
    class:sticky={sticky} class:top-0={sticky} class:z-20={sticky} class:bg-bgcolor={sticky}
    role="tablist" bind:this={rail} bind:clientWidth={width}>
    {#each tabs as tab, i}
        <button
            type="button"
            role="tab"
            tabindex={i === current ? 0 : -1}
            onkeydown={(event) => navigate(event, i)}
            aria-selected={selected === tab.value}
            class="min-h-10 min-w-0 flex-1 px-1 py-2 text-[13px] leading-tight break-keep wrap-break-word transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-borderc
                {i < tabs.length - 1 ? 'border-r border-darkborderc' : ''}
                {selected === tab.value
                    ? 'bg-darkbutton text-textcolor'
                    : 'text-textcolor2 hover:bg-selected/30 hover:text-textcolor'}"
            onclick={() => {
                selected = tab.value
                onSelect(tab.value)
            }}
        >{tab.label}</button>
    {/each}
</div>
{:else}
<div class="setting-tabs flex w-full shrink-0 border-b border-darkborderc mb-4 overflow-x-auto"
    class:sticky={sticky} class:top-0={sticky} class:z-20={sticky} class:bg-bgcolor={sticky}
    role="tablist" bind:this={rail} bind:clientWidth={width}>
    {#each tabs as tab, i}
        <button
            type="button"
            role="tab"
            tabindex={i === current ? 0 : -1}
            onkeydown={(event) => navigate(event, i)}
            aria-selected={selected === tab.value}
            class="relative px-4 py-2 text-sm whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-borderc
                {selected === tab.value
                    ? 'text-textcolor'
                    : 'text-textcolor2 hover:text-textcolor'}"
            onclick={() => {
                selected = tab.value
                onSelect(tab.value)
            }}
        >
            {tab.label}
            {#if selected === tab.value}
                <span class="absolute bottom-0 left-0 right-0 h-0.5 bg-primary"></span>
            {/if}
        </button>
    {/each}
</div>
{/if}

<style>
    .setting-tabs {
        scrollbar-width: none;
        -ms-overflow-style: none;
    }
    .setting-tabs::-webkit-scrollbar {
        display: none;
    }
</style>
