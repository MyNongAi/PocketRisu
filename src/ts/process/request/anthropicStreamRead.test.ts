import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ fetchNative: vi.fn() }))

vi.mock('src/ts/globalApi.svelte', () => ({
    fetchNative: (...args: any[]) => mocks.fetchNative(...args),
    globalFetch: vi.fn(),
    textifyReadableStream: async () => '',
}))
vi.mock('src/ts/storage/database.svelte', () => ({ getDatabase: () => ({}) }))
vi.mock('src/ts/model/modellist', () => ({ LLMFlags: {}, LLMFormat: {} }))
vi.mock('src/ts/model/types', () => ({ resolveClaudeThinkingType: () => 'none' }))
vi.mock('src/ts/observer.svelte', () => ({ registerClaudeObserver: () => {} }))
vi.mock('src/ts/util', () => ({ replaceAsync: async () => '', simplifySchema: (schema: unknown) => schema, sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)) }))
vi.mock('../templates/jsonSchema', () => ({ extractJSON: (text: string) => text }))
vi.mock('../mcp/mcp', () => ({ callTool: async () => [], decodeToolCall: async () => null, encodeToolCall: async () => '' }))
vi.mock('./shared', () => ({ applyParameters: (value: unknown) => value, applyAdditionalParameters: (value: unknown) => value, getAdditionalParameters: () => [] }))

const { requestClaudeHTTP } = await import('./anthropic')

afterEach(() => { mocks.fetchNative.mockReset() })

describe('Anthropic classic stream', () => {
    it('errors the output when the upstream reader rejects after a chunk', async () => {
        let rejectNextRead: (() => void) | undefined
        const firstChunk = new TextEncoder().encode('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n')
        const upstreamReader = {
            read: vi.fn()
                .mockResolvedValueOnce({ done: false, value: firstChunk })
                .mockImplementationOnce(() => new Promise((_, reject) => {
                    rejectNextRead = () => reject(new Error('network dropped'))
                })),
        }
        mocks.fetchNative.mockResolvedValue({ status: 200, body: { getReader: () => upstreamReader } })
        const abort = new AbortController()
        const response = await requestClaudeHTTP('https://example.test/messages', {}, {}, {
            useStreaming: true, abortSignal: abort.signal, mode: 'model',
        } as any)
        expect(response.type).toBe('streaming')
        if (response.type !== 'streaming') return
        const reader = response.result.getReader()
        try {
            expect((await reader.read()).done).toBe(false)
            await vi.waitFor(() => expect(rejectNextRead).toBeTypeOf('function'))
            rejectNextRead!()
            await expect(Promise.race([
                reader.read(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('stream timed out')), 200)),
            ])).rejects.toThrow('network dropped')
        } finally {
            abort.abort()
        }
    })
})
