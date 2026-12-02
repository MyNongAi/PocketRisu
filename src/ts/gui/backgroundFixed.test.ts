import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_PINNED_ATTR, pinBackgroundFixed, unpinBackgroundFixed } from './backgroundFixed'

function backgroundBox(html: string) {
    const box = document.createElement('div')
    box.setAttribute('data-pr-bot-background', '')
    box.style.position = 'absolute'
    box.innerHTML = html
    document.body.appendChild(box)
    return box
}

afterEach(() => {
    document.body.innerHTML = ''
})

describe('pinBackgroundFixed', () => {
    it('makes a full-screen fixed backdrop absolute over the background box, keeping its z-index', () => {
        const box = backgroundBox('<div id="map" style="position:fixed;inset:0;z-index:-1"><div id="ring" style="position:absolute;top:50%"></div></div>')
        expect(pinBackgroundFixed(box)).toBe(1)
        const map = box.querySelector<HTMLElement>('#map')!
        expect(map.style.getPropertyValue('position')).toBe('absolute')
        expect(map.style.getPropertyPriority('position')).toBe('important')
        expect(map.style.zIndex).toBe('-1')
        // A z-index already makes its own layer.
        expect(map.style.getPropertyValue('isolation')).toBe('')
        expect(map.hasAttribute(BACKGROUND_PINNED_ATTR)).toBe(true)
        expect(box.querySelector<HTMLElement>('#ring')!.style.position).toBe('absolute')
        expect(box.querySelector('#ring')!.hasAttribute(BACKGROUND_PINNED_ATTR)).toBe(false)
    })

    it('keeps the own layer a fixed element had when its z-index is auto', () => {
        const box = backgroundBox('<details id="panel" style="position:fixed;top:12px;right:12px"></details>')
        expect(pinBackgroundFixed(box)).toBe(1)
        const panel = box.querySelector<HTMLElement>('#panel')!
        expect(panel.style.getPropertyValue('position')).toBe('absolute')
        expect(panel.style.getPropertyValue('isolation')).toBe('isolate')
    })

    it('reads fixed from a <style> rule too', () => {
        const box = backgroundBox('<style>.backdrop { position: fixed; inset: 0; z-index: -1; }</style><div class="wrap"><div class="backdrop"></div></div>')
        expect(pinBackgroundFixed(box)).toBe(1)
        expect(box.querySelector<HTMLElement>('.backdrop')!.style.getPropertyValue('position')).toBe('absolute')
    })

    it('leaves a fixed element alone when a positioned or transformed ancestor would become its box', () => {
        const box = backgroundBox(
            '<div style="position:relative"><div id="a" style="position:fixed;inset:0"></div></div>'
            + '<div style="transform:translateX(1px)"><div id="b" style="position:fixed;inset:0"></div></div>'
            + '<div style="position:fixed;inset:0" id="outer"><div id="inner" style="position:fixed;inset:0"></div></div>',
        )
        expect(pinBackgroundFixed(box)).toBe(1)
        expect(box.querySelector<HTMLElement>('#a')!.style.position).toBe('fixed')
        expect(box.querySelector<HTMLElement>('#b')!.style.position).toBe('fixed')
        expect(box.querySelector<HTMLElement>('#outer')!.style.position).toBe('absolute')
        expect(box.querySelector<HTMLElement>('#inner')!.style.position).toBe('fixed')
    })

    it('leaves absolute, relative and static elements as they are', () => {
        const box = backgroundBox('<div id="a" style="position:absolute;z-index:20"></div><div id="r" style="position:relative"></div><p id="s">x</p>')
        expect(pinBackgroundFixed(box)).toBe(0)
        expect(box.querySelectorAll(`[${BACKGROUND_PINNED_ATTR}]`).length).toBe(0)
        expect(box.querySelector<HTMLElement>('#s')!.getAttribute('style')).toBeNull()
    })

    it('undoes its pins exactly, and pinning again gives the same result', () => {
        const box = backgroundBox('<div id="map" style="position: fixed !important; inset: 0; isolation: auto"></div>')
        expect(pinBackgroundFixed(box)).toBe(1)
        expect(pinBackgroundFixed(box)).toBe(1)
        const map = box.querySelector<HTMLElement>('#map')!
        expect(map.style.getPropertyValue('position')).toBe('absolute')
        unpinBackgroundFixed(box)
        expect(map.style.getPropertyValue('position')).toBe('fixed')
        expect(map.style.getPropertyPriority('position')).toBe('important')
        expect(map.style.getPropertyValue('isolation')).toBe('auto')
        expect(map.hasAttribute(BACKGROUND_PINNED_ATTR)).toBe(false)
    })
})
