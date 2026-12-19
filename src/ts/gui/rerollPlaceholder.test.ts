import { beforeEach, describe, expect, it } from 'vitest'
import { get } from 'svelte/store'
import { chatForSave } from '../chatCopySnapshot'
import { openMessageEdit, readMessageEdit, updateMessageEdit } from './openMessageEdits'
import { withDeletionRestored } from './messageUndo'
import {
    clearRerollPlaceholder,
    deleteRerollPlaceholder,
    deleteRerollSwipe,
    editRerollPlaceholder,
    failedRerollMessages,
    flushRerollEdit,
    heldRerollSwipe,
    mergedRerollPages,
    rerollEditIdentity,
    rerollPlaceholderPages,
    rerollPlaceholderShows,
    rerollPlaceholders,
    rerollSwipes,
    setRerollPlaceholder,
    stepRerollPlaceholderSwipe,
    undoRerollDeletion,
} from './rerollPlaceholder'

const user = { role: 'user', data: 'hi' }
const old = { role: 'char', data: 'B', swipes: ['A', 'B', 'C'], swipeId: 1 }

describe('actions on old pages during a reroll (2026-12-19)', () => {
    const original = {
        ...old, chatId: 'out',
        scriptstateCheckpoint: { before: { n: 0 }, after: [{ n: 1 }, { n: 2 }, { n: 3 }] },
    }
    const note = { role: 'char', chatId: 'note', data: 'note', isComment: true }
    const generated = { role: 'char', chatId: 'new', data: 'D', scriptstateCheckpoint: { before: { n: 0 }, after: [{ n: 4 }] } }
    const copy = () => get(rerollPlaceholders).get('c1')!

    beforeEach(() => {
        rerollPlaceholders.set(new Map())
        setRerollPlaceholder({ chaId: 'bot', chatId: 'c1', index: 1, message: original, hold: true })
    })

    it('edits just the shown page and merges the latest pages on success or failure', () => {
        expect(editRerollPlaceholder(copy(), 'B2')).toBe(true)
        expect(copy().message).toMatchObject({ data: 'B2', swipes: ['A', 'B2', 'C'], swipeId: 1 })
        expect(original.swipes).toEqual(['A', 'B', 'C'])
        const saved = chatForSave({ message: [{ ...user, chatId: 'input' }, generated] }, 'new', copy())
        expect(saved.message[1]).toMatchObject({ data: 'B2', swipes: ['A', 'B2', 'C'] })
        expect(stepRerollPlaceholderSwipe('c1', -1, true)).toBe(true)
        expect(deleteRerollSwipe(copy())).toBe(true)
        expect(copy().message).toMatchObject({ data: 'B2', swipeId: 0, swipes: ['B2', 'C'] })
        expect(rerollSwipes(copy())).toEqual(['B2', 'C'])
        expect(mergedRerollPages(copy(), generated, true)).toEqual({
            swipes: ['B2', 'C', 'D'], swipeId: 2,
            checkpoint: { before: { n: 0 }, after: [{ n: 2 }, { n: 3 }, { n: 4 }] },
        })
        expect(original.scriptstateCheckpoint.after).toHaveLength(3)
        expect(failedRerollMessages([user, original, note], 1, copy())).toEqual([user, copy().message, note])
    })

    it('keeps edits even when the new reply already carries pages', () => {
        editRerollPlaceholder(copy(), 'B2')
        const incoming = { ...generated, swipes: ['D', 'E'], swipeId: 1, data: 'E',
            scriptstateCheckpoint: { before: { n: 0 }, after: [{ n: 4 }, { n: 5 }] } }
        expect(mergedRerollPages(copy(), incoming, true)).toEqual({
            swipes: ['A', 'B2', 'C', 'D', 'E'], swipeId: 4,
            checkpoint: { before: { n: 0 }, after: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }] },
        })
    })

    it('moves back when deleting the last page and keeps the final plain reply editable', () => {
        stepRerollPlaceholderSwipe('c1', 1, true)
        expect(deleteRerollSwipe(copy())).toBe(true)
        expect(copy().message).toMatchObject({ data: 'B', swipeId: 1, swipes: ['A', 'B'] })
        expect(deleteRerollSwipe(copy())).toBe(true)
        expect(copy().message.swipes).toBeUndefined()
        expect(deleteRerollSwipe(copy())).toBe(false)
        expect(editRerollPlaceholder(copy(), 'A2')).toBe(true)
        expect(rerollSwipes(copy())).toEqual(['A2'])
        expect(copy().message.scriptstateCheckpoint.after).toEqual([{ n: 1 }])
    })

    it('reopens a page draft across remounts and saves it before merging', () => {
        const identity = rerollEditIdentity(copy())!
        openMessageEdit(identity, 'B')
        updateMessageEdit(identity, 'draft')
        expect(readMessageEdit(rerollEditIdentity({ ...copy() }))).toBe('draft')
        expect(readMessageEdit(rerollEditIdentity({ ...copy(), message: { ...original, swipeId: 2 } }))).toBeUndefined()
        expect(flushRerollEdit('c1')).toBe(true)
        expect(readMessageEdit(identity)).toBeUndefined()
        expect(flushRerollEdit('c1')).toBe(false)
        expect(heldRerollSwipe('c1')).toBe(1)
        expect(mergedRerollPages(copy(), generated, true).swipes).toEqual(['A', 'draft', 'C', 'D'])
    })

    it('hides all old pages, retains the note, and only undoes the matching deletion', () => {
        editRerollPlaceholder(copy(), 'B2')
        expect(deleteRerollPlaceholder(copy(), 7)).toBe(true)
        expect(copy().deletedBy).toBe(7)
        expect(rerollPlaceholderShows([user], copy())).toBe(false)
        expect(stepRerollPlaceholderSwipe('c1', 1, true)).toBe(false)
        expect(heldRerollSwipe('c1')).toBeNull()
        expect(rerollSwipes(copy())).toEqual([])
        expect(mergedRerollPages(copy(), generated, true).swipes).toEqual(['D'])
        expect(failedRerollMessages([user, original, note], 1, copy())).toEqual([user, note])
        expect(undoRerollDeletion('c1', 8)).toBe(false)
        expect(undoRerollDeletion('c1', 7)).toBe(true)
        expect(heldRerollSwipe('c1')).toBe(1)
        expect(rerollSwipes(copy())).toEqual(['A', 'B2', 'C'])
    })

    it('can put the deleted reply before the generated reply after the reroll ends', () => {
        const input = { ...user, chatId: 'input' }
        const deletion = { id: 7, chaId: 'bot', chatId: 'c1', index: 1, after: 'input', messages: [copy().message] }
        deleteRerollPlaceholder(copy(), deletion.id)
        clearRerollPlaceholder('c1')
        expect(undoRerollDeletion('c1', deletion.id)).toBe(false)
        expect(withDeletionRestored([input, generated, note], deletion).messages).toEqual([input, original, generated, note])
    })

    it('rejects stale confirmations, the new page and error replacements', () => {
        const stale = copy()
        stepRerollPlaceholderSwipe('c1', 1, true)
        expect(deleteRerollSwipe(stale)).toBe(false)
        expect(deleteRerollPlaceholder(stale, 7)).toBe(false)
        stepRerollPlaceholderSwipe('c1', 1, true)
        expect(copy().showingNew).toBe(true)
        expect(rerollEditIdentity(copy())).toBeNull()
        expect(editRerollPlaceholder(copy(), 'wrong')).toBe(false)
        setRerollPlaceholder({ ...stale, hold: false })
        expect(editRerollPlaceholder(copy(), 'wrong')).toBe(false)
        expect(deleteRerollSwipe(copy())).toBe(false)
        expect(deleteRerollPlaceholder(copy(), 7)).toBe(false)
    })
})

describe('rerollPlaceholderShows', () => {
    it('stands in while nothing is at the old place, or only an empty stream start', () => {
        expect(rerollPlaceholderShows([user], { index: 1 })).toBe(true)
        expect(rerollPlaceholderShows([user, { role: 'char', data: '' }], { index: 1 })).toBe(true)
    })

    it('gives way once the new reply has text, or the old one is back', () => {
        expect(rerollPlaceholderShows([user, { role: 'char', data: 'new' }], { index: 1 })).toBe(false)
        expect(rerollPlaceholderShows([user, old], { index: 1 })).toBe(false)
        expect(rerollPlaceholderShows([user], null)).toBe(false)
    })
})

describe('the placeholder store', () => {
    beforeEach(() => rerollPlaceholders.set(new Map()))

    it('browses the copy\'s swipes without touching the original', () => {
        const original = { ...old, swipes: [...old.swipes] }
        setRerollPlaceholder({ chatId: 'c1', index: 1, message: original })
        expect(stepRerollPlaceholderSwipe('c1', 1, false)).toBe(true)
        expect(get(rerollPlaceholders).get('c1')?.message).toMatchObject({ data: 'C', swipeId: 2 })
        expect(stepRerollPlaceholderSwipe('c1', 1, false)).toBe(true)
        expect(get(rerollPlaceholders).get('c1')?.message).toMatchObject({ data: 'A', swipeId: 0 })
        expect(original).toMatchObject({ data: 'B', swipeId: 1 })
    })

    it('has nothing to browse for a reply without swipes or an unknown chat, and clears per chat', () => {
        setRerollPlaceholder({ chatId: 'c1', index: 1, message: { role: 'char', data: 'only' } })
        setRerollPlaceholder({ chatId: 'c2', index: 3, message: old })
        expect(stepRerollPlaceholderSwipe('c1', 1, false)).toBe(false)
        expect(stepRerollPlaceholderSwipe('nope', 1, false)).toBe(false)
        clearRerollPlaceholder('c1')
        expect([...get(rerollPlaceholders).keys()]).toEqual(['c2'])
    })
})

describe('a held placeholder', () => {
    beforeEach(() => rerollPlaceholders.set(new Map()))

    it("counts no new page before the new reply has text (the user's request, 2026-10-22)", () => {
        setRerollPlaceholder({ chatId: 'c1', index: 1, message: { ...old, swipes: [...old.swipes] }, hold: true })
        expect(rerollPlaceholderPages(get(rerollPlaceholders).get('c1')!, false)).toEqual({ current: 2, total: 3 })
        // past the last old page it goes round, not onto a page with nothing on it
        expect(stepRerollPlaceholderSwipe('c1', 1, false)).toBe(true)
        expect(stepRerollPlaceholderSwipe('c1', 1, false)).toBe(true)
        const round = get(rerollPlaceholders).get('c1')!
        expect(round.showingNew).toBeFalsy()
        expect(rerollPlaceholderPages(round, false)).toEqual({ current: 1, total: 3 })
        // once it has text, the page is there
        expect(rerollPlaceholderPages(round, true)).toEqual({ current: 1, total: 4 })
        // a reply without swipes stays 1/1 with nothing to step to
        setRerollPlaceholder({ chatId: 'c2', index: 1, message: { role: 'char', data: 'only' }, hold: true })
        expect(rerollPlaceholderPages(get(rerollPlaceholders).get('c2')!, false)).toEqual({ current: 1, total: 1 })
        expect(stepRerollPlaceholderSwipe('c2', 1, false)).toBe(false)
    })

    it('stays for the whole reroll, even once the new reply has text', () => {
        expect(rerollPlaceholderShows([user, { role: 'char', data: 'new' }], { index: 1, hold: true })).toBe(true)
    })

    it('counts the new reply as one more page and lets it show when stepped onto', () => {
        setRerollPlaceholder({ chatId: 'c1', index: 1, message: { ...old, swipes: [...old.swipes] }, hold: true })
        expect(rerollPlaceholderPages(get(rerollPlaceholders).get('c1')!, true)).toEqual({ current: 2, total: 4 })
        expect(heldRerollSwipe('c1')).toBe(1)
        // within the old pages it browses as before
        expect(stepRerollPlaceholderSwipe('c1', 1, true)).toBe(true)
        expect(heldRerollSwipe('c1')).toBe(2)
        // one past the last old page is the new reply: the copy stays held, on its last page
        expect(stepRerollPlaceholderSwipe('c1', 1, true)).toBe(true)
        const onNew = get(rerollPlaceholders).get('c1')!
        expect(onNew.hold).toBe(true)
        expect(onNew.showingNew).toBe(true)
        expect(rerollPlaceholderPages(onNew, true)).toEqual({ current: 4, total: 4 })
        expect(heldRerollSwipe('c1')).toBeNull()
        // the new reply shows there: an empty stream start too, as that page
        expect(rerollPlaceholderShows([user, { role: 'char', data: 'new' }], onNew)).toBe(false)
        expect(rerollPlaceholderShows([user, { role: 'char', data: '' }], onNew)).toBe(true)
    })

    it("steps back from the new reply to the old pages (the user's report, 2026-10-21)", () => {
        setRerollPlaceholder({ chatId: 'c1', index: 1, message: { ...old, swipes: [...old.swipes], swipeId: 2 }, hold: true, showingNew: true })
        expect(stepRerollPlaceholderSwipe('c1', -1, true)).toBe(true)
        const back = get(rerollPlaceholders).get('c1')!
        expect(back.showingNew).toBe(false)
        expect(rerollPlaceholderPages(back, true)).toEqual({ current: 3, total: 4 })
        expect(heldRerollSwipe('c1')).toBe(2)
        expect(back.message.data).toBe(old.swipes[2])
        expect(rerollPlaceholderShows([user, { role: 'char', data: 'new' }], back)).toBe(true)
        // and round from the new page forward to the first old one
        setRerollPlaceholder({ ...back, showingNew: true })
        expect(stepRerollPlaceholderSwipe('c1', 1, true)).toBe(true)
        expect(rerollPlaceholderPages(get(rerollPlaceholders).get('c1')!, true)).toEqual({ current: 1, total: 4 })
        // the text follows the page (the review, 2026-10-21: it kept the page left before)
        expect(get(rerollPlaceholders).get('c1')!.message.data).toBe(old.swipes[0])
    })

    it('reaches the new page backwards from the first one, and from a reply without swipes', () => {
        setRerollPlaceholder({ chatId: 'c1', index: 1, message: { ...old, swipeId: 0, data: 'A' }, hold: true })
        expect(stepRerollPlaceholderSwipe('c1', -1, true)).toBe(true)
        expect(get(rerollPlaceholders).get('c1')?.showingNew).toBe(true)

        setRerollPlaceholder({ chatId: 'c2', index: 1, message: { role: 'char', data: 'only' }, hold: true })
        expect(rerollPlaceholderPages(get(rerollPlaceholders).get('c2')!, true)).toEqual({ current: 1, total: 2 })
        expect(heldRerollSwipe('c2')).toBe(0)
        expect(stepRerollPlaceholderSwipe('c2', 1, true)).toBe(true)
        expect(heldRerollSwipe('c2')).toBeNull()
    })
})
