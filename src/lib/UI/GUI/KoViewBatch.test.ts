// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { language } from 'src/lang'
import { DBState } from 'src/ts/stores.svelte'
import { fingerprint } from 'src/ts/koView'
import { botKoKeys, koFieldViews, koViewKey, loreKoKeys } from 'src/ts/koViewState.svelte'
import { translateKoView } from 'src/ts/koViewTranslate'
import KoViewBatch from './KoViewBatch.svelte'
import TextAreaInput from './TextAreaInput.svelte'

vi.mock('src/ts/koViewTranslate', () => ({ translateKoView: vi.fn() }))

const mounted: Record<string, any>[] = []
afterEach(() => {
    for (const component of mounted.splice(0)) unmount(component)
    koFieldViews.clear()
    document.body.replaceChildren()
})

const saved = { text: '설명', src: fingerprint('Description') }
const stale = { text: '옛 글', src: fingerprint('Old') }
const blank = { text: '  ', src: '' }

function mountBatch(keys: string[]) {
    const target = document.createElement('div')
    document.body.appendChild(target)
    mounted.push(mount(KoViewBatch, { target, props: { keys } }))
    flushSync()
    return target.querySelector('button')
}

describe('KO-VIEW batch', () => {
    it('limits the bot to supported fields, existing greetings and translated lore including nested entries', () => {
        const nested = { id: 'nested', folder: 'folder', nodeOnlyKo: { content: stale } }
        const globalLore = [nested, { mode: 'folder', nodeOnlyKo: { content: saved } }, { nodeOnlyKo: { content: blank } }]
        const bot = {
            chaId: 'bot', id: 'ignored', alternateGreetings: ['a', 'b'], globalLore,
            nodeOnlyKo: { desc: saved, scenario: stale, firstMessage: blank, unknown: saved,
                'alternateGreetings.1': saved, 'alternateGreetings.2': saved },
        }
        expect(botKoKeys(bot)).toEqual(['bot:desc', 'bot:scenario', 'bot:alternateGreetings.1', 'nested:content'])
        expect(loreKoKeys(globalLore)).toEqual(['nested:content'])
        expect(mountBatch(botKoKeys({ nodeOnlyKo: { desc: blank } }))).toBeNull()
    })

    it('reacts in both directions while mounted and never translates or switches an empty field', () => {
        DBState.db = { showInputActionBar: true } as never
        const owner = { nodeOnlyKo: { desc: saved, scenario: stale, firstMessage: blank } }
        const keys = botKoKeys(owner)
        expect(keys[0]).not.toBe(koViewKey({ ...owner }, 'desc'))
        koFieldViews.add(koViewKey(owner, 'scenario'))
        const batch = mountBatch(keys)!
        const fields = ['desc', 'scenario', 'firstMessage'].map(key => {
            const target = document.createElement('div')
            document.body.appendChild(target)
            mounted.push(mount(TextAreaInput, { target, props: { value: 'Description', koView: { owner, key } } }))
            return target
        })
        flushSync()
        const values = () => fields.map(field => field.querySelector('textarea')!.value)
        const toggles = fields.map(field => field.querySelector<HTMLButtonElement>('[data-field-actions] button')!)
        expect(values()).toEqual(['Description', '옛 글', 'Description'])
        expect(toggles[0].className).toContain('text-emerald-')
        expect(toggles[1].className).toContain('text-amber-')
        expect(toggles[2].className).toContain('text-red-')
        expect(toggles[0].title).toContain(language.koViewCurrent)
        expect(toggles[1].title).toContain(language.koViewStale)
        expect(toggles[2].title).toContain(language.koViewNone)
        expect(batch.textContent).toContain(language.koViewAllKorean)
        flushSync(() => batch.click())
        expect(values()).toEqual(['설명', '옛 글', 'Description'])
        expect(toggles[0].textContent?.trim()).toBe('A')
        expect(toggles[0].className).toContain('text-emerald-')
        expect(toggles[0].getAttribute('aria-label')).toContain(language.koViewCurrent)
        expect(batch.textContent).toContain(language.koViewAllEnglish)
        flushSync(() => batch.click())
        expect(values()).toEqual(['Description', 'Description', 'Description'])
        expect(toggles[1].className).toContain('text-amber-')
        flushSync(() => toggles[0].click())
        flushSync(() => toggles[1].click())
        expect(batch.textContent).toContain(language.koViewAllEnglish)
        expect(translateKoView).not.toHaveBeenCalled()
    })
})
