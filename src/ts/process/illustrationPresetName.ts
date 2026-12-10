// A style preset's name in the 🎨 album and settings (the user's request,
// 2026-12-11): a tap on a sample's title renames its "프리셋 X", and a preset
// of the 🎨 module shows no source beside its name — that module is where
// presets are kept, so only one from somewhere else says where it is from.
// Pure helpers: illustrationRun.ts renames in the database,
// illustrationSamples.ts gives the sample its new name.
import { presetNameOf, type IllustrationPreset, type PresetLorebookEntry, type PresetPlace } from './illustration'
import { sampleAssetName } from './illustrationAlbum'

/** Where a preset is from, to show beside its name: nothing for the 🎨 module's own. */
export function presetSourceLabel(preset: Pick<IllustrationPreset, 'source' | 'place'>, ownModuleId: string | undefined): string | undefined {
    const target = preset.place?.target
    if (ownModuleId && target?.kind === 'module' && target.id === ownModuleId) return undefined
    return preset.source || undefined
}

/** Whether two presets were read from the same entry of the same lorebook. */
export function samePresetPlace(a: PresetPlace | undefined, b: PresetPlace | undefined): boolean {
    if (!a || !b || a.target.kind !== b.target.kind) return false
    if (a.target.kind === 'module' && b.target.kind === 'module' && a.target.id !== b.target.id) return false
    if (a.folder !== undefined || b.folder !== undefined) return a.folder === b.folder
    return a.index !== undefined && a.index === b.index
}

export type PresetRenameProblem = 'empty' | 'same' | 'taken'

/** Why `next` cannot be the preset's new name, or null when it can. `taken`: the names in use. */
export function presetRenameProblem(current: string, next: string, taken: readonly string[]): PresetRenameProblem | null {
    const name = next.trim()
    if (!name) return 'empty'
    if (name === current) return 'same'
    return taken.includes(name) ? 'taken' : null
}

/**
 * The lorebook with the preset at `place` named `next`: its folder, or its one
 * entry. Null when the entry there is not the preset `current` any more.
 */
export function renamePresetEntry<E extends PresetLorebookEntry>(
    entries: readonly E[], place: Pick<PresetPlace, 'folder' | 'index'>, current: string, next: string,
): E[] | null {
    const at = place.folder !== undefined
        ? entries.findIndex((entry) => entry?.mode === 'folder' && entry.key === place.folder)
        : place.index ?? -1
    const entry = entries[at]
    if (!entry || presetNameOf(entry.comment) !== current) return null
    if (place.folder === undefined && entry.mode === 'folder') return null
    return entries.map((each, index) => (index === at ? { ...each, comment: `프리셋 ${next}` } : each))
}

type AssetTuple = [string, string, string]

/**
 * How a renamed preset's sample follows it among the 🎨 module's assets: the
 * asset to rename, and the samples already of the new name (left by a preset
 * that is gone) to take out, last first. Null when the preset has no sample.
 */
export function sampleRenamePlan(
    assets: readonly (AssetTuple | null | undefined)[], current: string, next: string,
): { index: number, name: string, remove: number[] } | null {
    const from = sampleAssetName(current)
    const name = sampleAssetName(next)
    const index = assets.findIndex((asset) => asset?.[0] === from)
    if (index < 0) return null
    const remove: number[] = []
    for (let i = assets.length - 1; i >= 0; i--) {
        if (i !== index && assets[i]?.[0] === name) remove.push(i)
    }
    return { index, name, remove }
}
