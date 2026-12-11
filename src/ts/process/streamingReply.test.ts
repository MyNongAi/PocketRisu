import { expect, test } from 'vitest'
import { findStreamingReplyIndex, writeStreamingReply } from './streamingReply'

test('streaming reply follows its id after an earlier message is restored', async () => {
    const chat = { message: [
        { role: 'user', data: 'new input', chatId: 'user-2' },
        { role: 'char', data: '', chatId: 'reply' },
    ] } as any
    let streamController!: ReadableStreamDefaultController<string>
    const chunks = new ReadableStream<string>({
        start(controller) {
            streamController = controller
            controller.enqueue('first')
        },
    })
    const reader = chunks.getReader()
    expect(writeStreamingReply(chat, 'reply', (await reader.read()).value!)).toBe(true)
    chat.message.splice(0, 0, { role: 'user', data: 'restored', chatId: 'user-1' })
    streamController.enqueue('second')
    streamController.close()
    expect(writeStreamingReply(chat, 'reply', (await reader.read()).value!)).toBe(true)
    expect(chat.message.map((message: any) => message.data)).toEqual(['restored', 'new input', 'second'])
    expect(findStreamingReplyIndex(chat, 'reply')).toBe(2)
})

test('streaming reply stops writing after its message is deleted', () => {
    const chat = { message: [{ role: 'char', data: 'first', chatId: 'reply' }] } as any
    chat.message.splice(0, 1)
    expect(writeStreamingReply(chat, 'reply', 'second')).toBe(false)
    expect(chat.message).toEqual([])
})
