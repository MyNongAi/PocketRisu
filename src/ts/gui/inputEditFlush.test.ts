import { describe, expect, it, vi } from 'vitest'
import { flushInputEdits, registerInputEditFlush } from './inputEditFlush'

describe('input edit flush', () => {
    it('runs matching editors and reports whether any ran', () => {
        const original = vi.fn()
        const echo = vi.fn()
        const removeOriginal = registerInputEditFlush({ pane: 'main', chatId: 'chat', messageKey: 'id:input', flush: original })
        const removeEcho = registerInputEditFlush({ pane: 'main', chatId: 'chat', messageKey: 'id:input', flush: echo })

        try {
            expect(flushInputEdits('main', 'chat', 'id:input')).toBe(true)
            expect(original).toHaveBeenCalledTimes(1)
            expect(echo).toHaveBeenCalledTimes(1)
            removeOriginal()
            expect(flushInputEdits('main', 'chat', 'id:input')).toBe(true)
            expect(original).toHaveBeenCalledTimes(1)
            expect(echo).toHaveBeenCalledTimes(2)
        } finally {
            removeOriginal()
            removeEcho()
        }
        expect(flushInputEdits('main', 'chat', 'id:input')).toBe(false)
    })

    it('requires pane, chat, and message key to match', () => {
        const wrongPane = vi.fn()
        const wrongChat = vi.fn()
        const wrongMessage = vi.fn()
        const remove = [
            registerInputEditFlush({ pane: 'side', chatId: 'chat', messageKey: 'id:input', flush: wrongPane }),
            registerInputEditFlush({ pane: 'main', chatId: 'other', messageKey: 'id:input', flush: wrongChat }),
            registerInputEditFlush({ pane: 'main', chatId: 'chat', messageKey: 'id:other', flush: wrongMessage }),
        ]
        try {
            expect(flushInputEdits('main', 'chat', 'id:input')).toBe(false)
            expect(wrongPane).not.toHaveBeenCalled()
            expect(wrongChat).not.toHaveBeenCalled()
            expect(wrongMessage).not.toHaveBeenCalled()
        } finally {
            remove.forEach((unregister) => unregister())
        }
    })

    it('uses a snapshot when a callback unregisters another editor', () => {
        const second = vi.fn()
        let removeSecond = () => {}
        const removeFirst = registerInputEditFlush({ pane: 'main', chatId: 'chat', messageKey: 'index:2', flush: () => removeSecond() })
        removeSecond = registerInputEditFlush({ pane: 'main', chatId: 'chat', messageKey: 'index:2', flush: second })
        try {
            expect(flushInputEdits('main', 'chat', 'index:2')).toBe(true)
            expect(second).toHaveBeenCalledTimes(1)
        } finally {
            removeFirst()
            removeSecond()
        }
    })
})
