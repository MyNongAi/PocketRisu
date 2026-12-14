<script lang="ts">
    import { language } from 'src/lang'
    import { koFieldViews, setKoViews } from 'src/ts/koViewState.svelte'

    let { keys }: { keys: string[] } = $props()
    const allKorean = $derived(keys.every(key => koFieldViews.has(key)))
</script>

{#if keys.length}
    <div class="mb-2 flex w-full min-w-0 shrink-0 justify-end">
        <button type="button" class="max-w-full rounded-md border border-selected px-2 py-1 text-sm text-textcolor hover:bg-selected"
            onclick={() => setKoViews(keys, !allKorean)}>
            {allKorean ? language.koViewAllEnglish : language.koViewAllKorean}
        </button>
    </div>
{/if}
