import { describe, expect, it } from 'vitest'
import { guardThoughtTags, releaseThoughtTags } from './thoughtsTagGuard'

describe('guardThoughtTags', () => {
    const message = '<Thoughts>include <TowerDelta> later</Thoughts>\nReply <TowerDelta>state</TowerDelta>'

    it('guards only the opening tag mentioned in the thoughts', () => {
        expect(guardThoughtTags(message)).toBe(
            '<Thoughts>include \uE9C1TowerDelta> later</Thoughts>\nReply <TowerDelta>state</TowerDelta>',
        )
    })

    it('keeps a display script from consuming the end of the thoughts and the start of the reply', () => {
        const displayed = guardThoughtTags(message).replace(
            /<TowerDelta>([\s\S]*?)<\/TowerDelta>/g, '<div class="panel">P</div>',
        )
        expect(releaseThoughtTags(displayed)).toBe(
            '<Thoughts>include &lt;TowerDelta> later</Thoughts>\nReply <div class="panel">P</div>',
        )
    })

    it('leaves paired tags available to display scripts', () => {
        const data = '<Thoughts><plan>a</plan></Thoughts>'
        expect(guardThoughtTags(data)).toBe(data)
    })

    it('pairs the most recent opening tag of the same name regardless of case', () => {
        expect(guardThoughtTags('<Thoughts><Plan_1:a id="x"><plan_1:a>a</PLAN_1:A></Thoughts>'))
            .toBe('<Thoughts>\uE9C1Plan_1:a id="x"><plan_1:a>a</PLAN_1:A></Thoughts>')
    })

    it('leaves void elements and self-closing tags alone', () => {
        const data = '<Thoughts><br><img src=x><x-y/></Thoughts>'
        expect(guardThoughtTags(data)).toBe(data)
    })

    it('guards an unpaired closing tag', () => {
        expect(guardThoughtTags('<Thoughts>close </TowerDelta></Thoughts>'))
            .toBe('<Thoughts>close \uE9C1/TowerDelta></Thoughts>')
    })

    it('leaves unclosed thoughts alone', () => {
        const data = '<Thoughts>include <TowerDelta>'
        expect(guardThoughtTags(data)).toBe(data)
    })

    it('leaves tags outside literal thoughts blocks alone', () => {
        const data = '<before><Thoughts>ok</Thoughts><thoughts><TowerDelta></thoughts></after>'
        expect(guardThoughtTags(data)).toBe(data)
    })

    it('skips the whole input if it already contains the placeholder', () => {
        const data = '<Thoughts>include <TowerDelta></Thoughts>\uE9C1'
        expect(guardThoughtTags(data)).toBe(data)
    })

    it('pairs tags independently in each outer block', () => {
        expect(guardThoughtTags('<Thoughts><x></Thoughts>body<Thoughts></x></Thoughts>'))
            .toBe('<Thoughts>\uE9C1x></Thoughts>body<Thoughts>\uE9C1/x></Thoughts>')
    })

    it('preserves nested delimiters and guards through the outer closing tag', () => {
        expect(guardThoughtTags('<Thoughts><Thoughts><x></Thoughts><y></Thoughts><z>'))
            .toBe('<Thoughts><Thoughts>\uE9C1x></Thoughts>\uE9C1y></Thoughts><z>')
    })
})

describe('releaseThoughtTags', () => {
    it('escapes every placeholder and leaves other characters alone', () => {
        expect(releaseThoughtTags('\uE9C1a> <b> &lt; \uE9C1/c>')).toBe('&lt;a> <b> &lt; &lt;/c>')
        expect(releaseThoughtTags('<a>')).toBe('<a>')
    })
})
