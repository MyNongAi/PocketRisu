import { describe, expect, it } from 'vitest'
import { lorebookPresets, type PresetLorebookEntry } from './illustration'
import { presetLorebookFolder } from './illustrationModule'
import { sampleAssetName, samplesByPreset } from './illustrationAlbum'
import {
    presetRenameProblem, presetSourceLabel, renamePresetEntry, samePresetPlace, sampleRenamePlan,
} from './illustrationPresetName'

const sections = { positive: '{prompt}, pixel art', negative: 'blurry', nai: '' }

describe('presetSourceLabel', () => {
    it('says nothing for a preset of the 🎨 module', () => {
        expect(presetSourceLabel({ source: '🎨 삽화', place: { target: { kind: 'module', id: 'own' }, folder: 'f' } }, 'own')).toBeUndefined()
    })

    it('names any other lorebook', () => {
        expect(presetSourceLabel({ source: '라이트보드', place: { target: { kind: 'module', id: 'other' }, folder: 'f' } }, 'own')).toBe('라이트보드')
        expect(presetSourceLabel({ source: '봇', place: { target: { kind: 'bot' }, index: 0 } }, 'own')).toBe('봇')
        expect(presetSourceLabel({ source: '채팅', place: { target: { kind: 'chat' }, index: 2 } }, 'own')).toBe('채팅')
    })

    it('keeps the label of a preset read without a place, and while there is no 🎨 module', () => {
        expect(presetSourceLabel({ source: '봇' }, 'own')).toBe('봇')
        expect(presetSourceLabel({ source: '🎨 삽화', place: { target: { kind: 'module', id: 'own' }, folder: 'f' } }, undefined)).toBe('🎨 삽화')
    })
})

describe('samePresetPlace', () => {
    it('matches the same folder of the same module only', () => {
        const place = { target: { kind: 'module', id: 'm1' }, folder: 'f1' } as const
        expect(samePresetPlace(place, { target: { kind: 'module', id: 'm1' }, folder: 'f1' })).toBe(true)
        expect(samePresetPlace(place, { target: { kind: 'module', id: 'm2' }, folder: 'f1' })).toBe(false)
        expect(samePresetPlace(place, { target: { kind: 'module', id: 'm1' }, folder: 'f2' })).toBe(false)
        expect(samePresetPlace(place, { target: { kind: 'bot' }, folder: 'f1' })).toBe(false)
        expect(samePresetPlace(place, undefined)).toBe(false)
    })

    it('matches one-entry presets by their index, never a folder with an entry', () => {
        expect(samePresetPlace({ target: { kind: 'bot' }, index: 3 }, { target: { kind: 'bot' }, index: 3 })).toBe(true)
        expect(samePresetPlace({ target: { kind: 'bot' }, index: 3 }, { target: { kind: 'bot' }, index: 4 })).toBe(false)
        expect(samePresetPlace({ target: { kind: 'bot' }, index: 3 }, { target: { kind: 'bot' }, folder: 'f' })).toBe(false)
        expect(samePresetPlace({ target: { kind: 'bot' } }, { target: { kind: 'bot' } })).toBe(false)
    })
})

describe('presetRenameProblem', () => {
    it('refuses an empty name, the same name and a name in use', () => {
        expect(presetRenameProblem('도트', '   ', ['도트', '수채화'])).toBe('empty')
        expect(presetRenameProblem('도트', ' 도트 ', ['도트', '수채화'])).toBe('same')
        expect(presetRenameProblem('도트', '수채화', ['도트', '수채화'])).toBe('taken')
        expect(presetRenameProblem('도트', ' 픽셀 ', ['도트', '수채화'])).toBeNull()
    })
})

describe('renamePresetEntry', () => {
    it('renames a preset folder and leaves its entries and the other presets alone', () => {
        const entries = [...presetLorebookFolder('도트', sections, 'f1'), ...presetLorebookFolder('수채화', sections, 'f2')]
        const renamed = renamePresetEntry(entries, { folder: 'f1' }, '도트', '픽셀')
        expect(renamed).not.toBeNull()
        expect(renamed!.map((entry) => entry.comment)).toEqual(['프리셋 픽셀', '전체', 'Positive', 'Negative', 'NAI', '프리셋 수채화', '전체', 'Positive', 'Negative', 'NAI'])
        // the entries stay in the folder: its key is not its name
        expect(renamed!.filter((entry) => entry.folder === 'f1')).toHaveLength(4)
        const presets = lorebookPresets([{ label: '🎨 삽화', entries: renamed, target: { kind: 'module', id: 'own' } }])
        expect(presets.map((preset) => preset.name)).toEqual(['픽셀', '수채화'])
        expect(presets[0].positive).toBe('{prompt}, pixel art')
        expect(presets[0].place).toEqual({ target: { kind: 'module', id: 'own' }, folder: 'f1' })
        // the lorebook given is not changed
        expect(entries[0].comment).toBe('프리셋 도트')
    })

    it('renames a one-entry preset by its index', () => {
        const entries: PresetLorebookEntry[] = [
            { comment: '세계관', content: '...' },
            { comment: '프리셋 도트', content: '[Positive]\n{prompt}, pixel art\n\n[Negative]\nblurry' },
        ]
        const renamed = renamePresetEntry(entries, { index: 1 }, '도트', '픽셀')
        expect(renamed!.map((entry) => entry.comment)).toEqual(['세계관', '프리셋 픽셀'])
        expect(renamed![1].content).toBe(entries[1].content)
    })

    it('gives null when the preset is not there under that name any more', () => {
        const entries = presetLorebookFolder('도트', sections, 'f1')
        expect(renamePresetEntry(entries, { folder: 'gone' }, '도트', '픽셀')).toBeNull()
        expect(renamePresetEntry(entries, { folder: 'f1' }, '수채화', '픽셀')).toBeNull()
        expect(renamePresetEntry(entries, { index: 9 }, '도트', '픽셀')).toBeNull()
        expect(renamePresetEntry(entries, {}, '도트', '픽셀')).toBeNull()
        // an index that now holds a folder is another preset
        expect(renamePresetEntry(entries, { index: 0 }, '도트', '픽셀')).toBeNull()
    })
})

describe('sampleRenamePlan', () => {
    const asset = (name: string, path: string): [string, string, string] => [name, path, 'png']

    it('renames the preset\'s sample', () => {
        const assets = [asset('표지', 'a'), asset(sampleAssetName('도트'), 'b'), asset(sampleAssetName('수채화'), 'c')]
        expect(sampleRenamePlan(assets, '도트', '픽셀')).toEqual({ index: 1, name: sampleAssetName('픽셀'), remove: [] })
    })

    it('takes out the samples a gone preset of the new name left, last first', () => {
        const assets = [asset(sampleAssetName('픽셀'), 'old1'), asset(sampleAssetName('도트'), 'b'), asset(sampleAssetName('픽셀'), 'old2')]
        const plan = sampleRenamePlan(assets, '도트', '픽셀')
        expect(plan).toEqual({ index: 1, name: sampleAssetName('픽셀'), remove: [2, 0] })
        // applied the way illustrationSamples.ts does: the renamed sample is the one left
        const next = assets
            .map((each, index): [string, string, string] => (index === plan!.index ? [plan!.name, each[1], each[2]] : each))
            .filter((_, index) => !plan!.remove.includes(index))
        expect(samplesByPreset(next).get('픽셀')?.path).toBe('b')
        expect(next).toHaveLength(1)
    })

    it('gives null when the preset has no sample', () => {
        expect(sampleRenamePlan([asset(sampleAssetName('수채화'), 'c'), null, undefined], '도트', '픽셀')).toBeNull()
        expect(sampleRenamePlan([], '도트', '픽셀')).toBeNull()
    })
})
