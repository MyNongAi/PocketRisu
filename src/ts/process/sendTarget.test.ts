import { writable } from 'svelte/store'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const trackChatForSave = vi.fn()
const requestImmediateSave = vi.fn()
const selectedCharID = writable(0)
const DBState = { db: { characters: [] as any[] } }

vi.mock('../globalApi.svelte', () => ({ requestImmediateSave, trackChatForSave }))
vi.mock('../stores.svelte', () => ({ DBState, selectedCharID }))

const { getContinuedReply, getSendTarget, keepContinuedPage, saveSendTargetIfHidden } = await import('./sendTarget')

function char(chaId: string, chats: any[], chatPage = 0) {
    return { chaId, chats, chatPage } as any
}

beforeEach(() => {
    trackChatForSave.mockClear()
    requestImmediateSave.mockClear()
    selectedCharID.set(0)
})

describe('reply save for the chat a send wrote to', () => {
    test('nothing extra while the chat is still on screen', () => {
        DBState.db.characters = [char('x', [{ id: 'a' }, { id: 'b' }])]
        const target = getSendTarget()
        saveSendTargetIfHidden(target)
        expect(trackChatForSave).not.toHaveBeenCalled()
        expect(requestImmediateSave).not.toHaveBeenCalled()
    })

    test('queued after another chat of the character was opened', () => {
        DBState.db.characters = [char('x', [{ id: 'a' }, { id: 'b' }])]
        const target = getSendTarget()
        DBState.db.characters[0].chatPage = 1
        saveSendTargetIfHidden(target)
        expect(trackChatForSave).toHaveBeenCalledWith('x', 'a')
        expect(requestImmediateSave).toHaveBeenCalled()
    })

    test('queued after another character was opened, even if characters moved', () => {
        DBState.db.characters = [char('x', [{ id: 'a' }]), char('y', [{ id: 'c' }])]
        const target = getSendTarget()
        DBState.db.characters.reverse()
        selectedCharID.set(0)
        saveSendTargetIfHidden(target)
        expect(trackChatForSave).toHaveBeenCalledWith('x', 'a')
    })

    test('skipped when the chat is gone or now an unloaded placeholder', () => {
        DBState.db.characters = [char('x', [{ id: 'a' }, { id: 'b' }])]
        const target = getSendTarget()
        DBState.db.characters[0].chatPage = 1
        DBState.db.characters[0].chats[0] = { id: 'a', _placeholder: true }
        saveSendTargetIfHidden(target)
        DBState.db.characters[0].chats.splice(0, 1)
        DBState.db.characters[0].chatPage = 0
        saveSendTargetIfHidden(target)
        expect(trackChatForSave).not.toHaveBeenCalled()
    })

    test('skipped for a legacy chat without an id', () => {
        DBState.db.characters = [char('x', [{}, { id: 'b' }])]
        const target = getSendTarget()
        DBState.db.characters[0].chatPage = 1
        saveSendTargetIfHidden(target)
        expect(trackChatForSave).not.toHaveBeenCalled()
    })
})

describe('continue keeps its text on the shown swipe page', () => {
    function replyChat() {
        const reply: any = { role: 'char', data: 'B', swipes: ['A', 'B', 'C'], swipeId: 1, chatId: 'r1' }
        DBState.db.characters = [char('x', [{ id: 'a', message: [{ role: 'user', data: 'hi' }, reply] }])]
        return reply
    }

    test('the page takes the continued text, the other pages stay', () => {
        const reply = replyChat()
        const target = getSendTarget()
        const continued = getContinuedReply(target)!
        expect(continued).toEqual({ message: reply, page: 1 })
        reply.data = 'B and more'
        keepContinuedPage(target, continued)
        expect(reply.swipes).toEqual(['A', 'B and more', 'C'])
        expect(reply.data).toBe('B and more')
    })

    test('found by chatId when an output trigger replaced the message object', () => {
        const reply = replyChat()
        const target = getSendTarget()
        const continued = getContinuedReply(target)!
        const chat = DBState.db.characters[0].chats[0]
        chat.message[1] = { ...reply, swipes: [...reply.swipes], data: 'B, rewritten' }
        keepContinuedPage(target, continued)
        expect(chat.message[1].swipes).toEqual(['A', 'B, rewritten', 'C'])
    })

    test('a page the user moved to while the reply was written keeps its own text', () => {
        const reply = replyChat()
        const target = getSendTarget()
        const continued = getContinuedReply(target)!
        reply.swipeId = 2
        reply.data = 'B and more'
        keepContinuedPage(target, continued)
        expect(reply.swipes).toEqual(['A', 'B', 'C'])
    })

    test('a reply without swipes only keeps its text', () => {
        DBState.db.characters = [char('x', [{ id: 'a', message: [{ role: 'char', data: 'B' }] }])]
        const target = getSendTarget()
        const continued = getContinuedReply(target)!
        continued.message.data = 'B and more'
        keepContinuedPage(target, continued)
        expect(continued.message).toEqual({ role: 'char', data: 'B and more' })
    })

    test('nothing for a chat that is gone or unloaded', () => {
        const reply = replyChat()
        const target = getSendTarget()
        const continued = getContinuedReply(target)!
        reply.data = 'B and more'
        DBState.db.characters[0].chats[0] = { id: 'a', _placeholder: true, message: [reply] }
        keepContinuedPage(target, continued)
        DBState.db.characters = []
        keepContinuedPage(target, continued)
        expect(reply.swipes).toEqual(['A', 'B', 'C'])
    })
})
