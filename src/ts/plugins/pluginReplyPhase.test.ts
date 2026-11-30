import { describe, expect, it } from 'vitest'
import { get } from 'svelte/store'
import { classifySseEvent, pluginReplyPhase, pluginReplyPhases, registerPluginReplyCall, tapPluginReplyStream } from './pluginReplyPhase'

describe('PLUGIN-REPLY-PHASE', () => {
    it('classifies supported reasoning and answer events', () => {
        const gemini = (part: unknown) => ({ candidates: [{ content: { parts: [part] } }] })
        expect(classifySseEvent(gemini({ thought: true, text: 'reason' }))).toBe('thinking')
        expect(classifySseEvent(gemini({ text: 'answer' }))).toBe('responding')
        expect(classifySseEvent(gemini({ text: '' }))).toBeNull()
        expect(classifySseEvent(gemini({ thought: true, text: '' }))).toBe('thinking')
        expect(classifySseEvent({ type: 'content_block_delta', delta: { type: 'thinking_delta' } })).toBe('thinking')
        expect(classifySseEvent({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'answer' } })).toBe('responding')
        expect(classifySseEvent({ type: 'content_block_delta', delta: { type: 'text_delta', text: '' } })).toBeNull()
        for (const type of ['thinking', 'redacted_thinking']) {
            expect(classifySseEvent({ type: 'content_block_start', content_block: { type } })).toBe('thinking')
        }
        const openai = (delta: unknown) => ({ choices: [{ delta }] })
        expect(classifySseEvent(openai({ content: 'answer' }))).toBe('responding')
        for (const key of ['reasoning_content', 'reasoning', 'reasoning_text']) {
            expect(classifySseEvent(openai({ [key]: 'reason' }))).toBe('thinking')
        }
        expect(classifySseEvent(openai({ reasoning_details: [{}] }))).toBe('thinking')
        expect(classifySseEvent(openai({ content: '', reasoning_details: [] }))).toBeNull()
        expect(classifySseEvent({ type: 'response.output_text.delta' })).toBe('responding')
        expect(classifySseEvent({ type: 'response.reasoning_summary_text.delta' })).toBe('thinking')
        expect(classifySseEvent({ type: 'response.reasoning_text.delta' })).toBe('thinking')
        for (const value of [null, 4, 'text', {}, { choices: [] }]) expect(classifySseEvent(value)).toBeNull()
        expect(classifySseEvent({ get choices() { throw new Error('bad event') } })).toBeNull()
    })

    it('observes chunked CRLF events and passes bytes through unchanged', async () => {
        pluginReplyPhases.set(new Map())
        const signal = new AbortController().signal
        expect(tapPluginReplyStream(signal, 'text/event-stream')).toBeNull()
        registerPluginReplyCall(signal, 'generation')
        expect(tapPluginReplyStream(signal, 'application/json')).toBeNull()
        const phases: string[] = []
        const stopWatching = pluginReplyPhases.subscribe(map => {
            const phase = map.get('generation')
            if (phase && phases.at(-1) !== phase) phases.push(phase)
        })
        const tap = tapPluginReplyStream(signal, 'text/event-stream; charset=utf-8')!
        expect(pluginReplyPhase('generation')).toBe('connecting')
        const encoder = new TextEncoder()
        const chunks = [
            encoder.encode('data: {bad}\r\ndata: {"candidates":[{"content":{"parts":[{"thought":true,"text":"rea'),
            encoder.encode('son"}]}}]}\r\ndata: {"candidates":[{"content":{"parts":[{"text":"answer"}]}}]}\r\n'),
            encoder.encode('data: [DONE]\r\n'),
        ]
        const writer = tap.writable.getWriter()
        const output = tap.readable.getReader()
        const received: Uint8Array[] = []
        for (const chunk of chunks) {
            const writing = writer.write(chunk)
            const result = await output.read()
            received.push(result.value!)
            await writing
            // The thought event is cut in the middle of the first chunk: nothing yet.
            if (received.length === 1) expect(pluginReplyPhase('generation')).toBe('connecting')
        }
        await writer.close()
        expect(received.map(chunk => [...chunk])).toEqual(chunks.map(chunk => [...chunk]))
        expect(phases).toEqual(['connecting', 'thinking', 'responding'])
        stopWatching()
        expect(pluginReplyPhase('generation')).toBe('responding')
        expect(get(pluginReplyPhases).get('generation')).toBe('responding')
        expect(tapPluginReplyStream(signal, 'text/event-stream')).not.toBeNull()
        expect(pluginReplyPhase('generation')).toBe('connecting')
    })
})
