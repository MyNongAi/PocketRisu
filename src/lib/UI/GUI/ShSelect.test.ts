// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRawSnippet, mount, tick, unmount } from 'svelte'
import ShSelect from './ShSelect.svelte'

const mounted: unknown[] = []
const OPTION_HEIGHT = 30
const LIST_HEIGHT = 90

function renderSelect(value: string, count: number) {
    const target = document.createElement('div')
    document.body.appendChild(target)
    // One root element for the raw snippet; the select reads options inside an optgroup too.
    const options = Array.from({ length: count }, (_, i) => `<option value="${i}">Option ${i}</option>`).join('')
    const component = mount(ShSelect, {
        target,
        props: {
            value,
            children: createRawSnippet(() => ({
                render: () => `<optgroup label="all">${options}</optgroup>`,
                // bind:value matches options by the value OptionInput gives them.
                setup: (group: Element) => group.querySelectorAll('option').forEach((option) => { (option as any).__value = option.value }),
            })),
        },
    })
    mounted.push(component)
    return target
}

/** Mounted, with its effects (the select's bound value) settled. */
async function renderSettled(value: string, count: number) {
    const target = renderSelect(value, count)
    await tick()
    return target
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/** happy-dom lays nothing out: give the list and its options the sizes a browser would. */
function layOut(listbox: HTMLElement) {
    Object.defineProperty(listbox, 'clientHeight', { configurable: true, get: () => LIST_HEIGHT })
    let scrollTop = 0
    Object.defineProperty(listbox, 'scrollTop', { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } })
    listbox.querySelectorAll<HTMLElement>('[role="option"]').forEach((option, i) => {
        Object.defineProperty(option, 'offsetTop', { configurable: true, get: () => i * OPTION_HEIGHT })
        Object.defineProperty(option, 'offsetHeight', { configurable: true, get: () => OPTION_HEIGHT })
    })
}

afterEach(async () => {
    await Promise.all(mounted.splice(0).map((component) => unmount(component as never)))
    document.body.replaceChildren()
    vi.restoreAllMocks()
})

describe('ShSelect (mouse)', () => {
    // SPLIT-SELECT-NO-PUSH: in a split pane, scrollIntoView scrolled a page
    // taller than the window, moving the whole app up (the user's report,
    // 2026-12-03).
    it('brings the highlighted option into view by scrolling the list only', async () => {
        const scrollIntoView = vi.fn()
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
        const target = await renderSettled('0', 12)
        const trigger = target.querySelector<HTMLElement>('[role="combobox"]')!

        trigger.click()
        await tick()
        const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!
        layOut(listbox)
        await nextFrame()
        expect(listbox.scrollTop).toBe(0)

        for (let i = 0; i < 5; i++) trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
        await tick()
        await nextFrame()
        // Option 5 ends at 180 px; the 90 px list scrolls to show it at the bottom.
        expect(listbox.scrollTop).toBe(6 * OPTION_HEIGHT - LIST_HEIGHT)

        for (let i = 0; i < 5; i++) trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
        await tick()
        await nextFrame()
        expect(listbox.scrollTop).toBe(0)

        expect(scrollIntoView).not.toHaveBeenCalled()
    })

    it('opens with the chosen option in view', async () => {
        const target = await renderSettled('9', 12)
        const trigger = target.querySelector<HTMLElement>('[role="combobox"]')!
        trigger.click()
        await tick()
        const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!
        layOut(listbox)
        await nextFrame()
        expect(listbox.scrollTop).toBe(10 * OPTION_HEIGHT - LIST_HEIGHT)
    })
})
