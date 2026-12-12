<script lang="ts">
    import { SearchIcon, XIcon } from '@lucide/svelte'
    import type { Snippet } from 'svelte'
    import type { HTMLInputAttributes } from 'svelte/elements'
    import { language } from 'src/lang'
    import { cn } from 'src/lib/utils'
    import ShInput from './ShInput.svelte'

    interface Props extends Omit<HTMLInputAttributes, 'class' | 'value' | 'type'> {
        value: string
        className?: string
        trailing?: Snippet
    }

    let { value = $bindable(), placeholder = language.search, className, trailing, ...rest }: Props = $props()
    let wrapper: HTMLDivElement

    function clear() {
        value = ''
        wrapper.querySelector('input')?.focus()
    }
</script>

<!-- In management lists the count occupies the right side, so clear
     replaces the magnifier without squeezing the input on narrow screens. -->
<div bind:this={wrapper} class={cn('relative min-w-0 shrink-0', trailing && 'risu-field-border flex items-center gap-2 rounded-md pr-3 focus-within:border-borderc', className)}>
    {#if !trailing || !value}
        <SearchIcon size={16} class="absolute top-1/2 left-3 -translate-y-1/2 text-textcolor2 pointer-events-none" />
    {/if}
    <ShInput bind:value {placeholder} aria-label={placeholder} autocomplete="off"
        className={trailing ? 'pl-10 pr-0 border-0 focus-visible:ring-0' : 'pl-9 pr-10'} {...rest} />
    {@render trailing?.()}
    {#if value}
        <button type="button" class="absolute inset-y-0 {trailing ? 'left-0' : 'right-0'} w-10 grid place-items-center rounded-md text-textcolor2 hover:text-textcolor focus-visible:ring-2 focus-visible:ring-borderc/50"
            aria-label={trailing ? language.searchClear : language.settingActionClear} onclick={clear}>
            <XIcon size={16} />
        </button>
    {/if}
</div>
