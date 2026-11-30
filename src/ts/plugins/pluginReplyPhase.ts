import { get, writable } from 'svelte/store'

// PLUGIN-REPLY-PHASE (2026-11-30): observe attributed SSE without changing plugin bytes.
export type PluginReplyPhase = 'connecting' | 'thinking' | 'responding'

const calls = new WeakMap<AbortSignal, string>()
export const pluginReplyPhases = writable<Map<string, PluginReplyPhase>>(new Map())

export function registerPluginReplyCall(signal: AbortSignal | undefined, generationId: string | undefined): void {
    if (signal && generationId) calls.set(signal, generationId)
}

function setPhase(generationId: string, phase: PluginReplyPhase): void {
    if (get(pluginReplyPhases).get(generationId) === phase) return
    pluginReplyPhases.update(current => {
        const next = new Map(current)
        next.set(generationId, phase)
        if (next.size > 32) next.delete(next.keys().next().value!)
        return next
    })
}

export function pluginReplyPhase(generationId: string | undefined): PluginReplyPhase | undefined {
    return generationId ? get(pluginReplyPhases).get(generationId) : undefined
}

function nonEmpty(value: unknown): boolean {
    return typeof value === 'string' && value.length > 0
}

export function classifySseEvent(event: unknown): 'thinking' | 'responding' | null {
    try {
        if (!event || typeof event !== 'object') return null
        const data = event as Record<string, any>
        const parts = data.candidates?.[0]?.content?.parts
        if (Array.isArray(parts)) {
            if (parts.some(part => nonEmpty(part?.text) && part?.thought !== true)) return 'responding'
            if (parts.some(part => part?.thought === true)) return 'thinking'
        }
        if (data.type === 'content_block_delta') {
            if (data.delta?.type === 'thinking_delta') return 'thinking'
            if (data.delta?.type === 'text_delta' && nonEmpty(data.delta.text)) return 'responding'
        }
        if (data.type === 'content_block_start' &&
            (data.content_block?.type === 'thinking' || data.content_block?.type === 'redacted_thinking')) return 'thinking'
        if (data.type === 'response.output_text.delta') return 'responding'
        if (data.type === 'response.reasoning_summary_text.delta' || data.type === 'response.reasoning_text.delta') return 'thinking'
        const delta = data.choices?.[0]?.delta
        if (delta) {
            if (nonEmpty(delta.content)) return 'responding'
            if (nonEmpty(delta.reasoning_content) || nonEmpty(delta.reasoning) || nonEmpty(delta.reasoning_text) ||
                (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length > 0)) return 'thinking'
        }
    } catch { /* Malformed plugin events are only observations. */ }
    return null
}

export function tapPluginReplyStream(scopeSignal: AbortSignal | undefined, contentType: string | null): TransformStream<Uint8Array, Uint8Array> | null {
    const generationId = scopeSignal && calls.get(scopeSignal)
    if (!generationId || !contentType?.toLowerCase().includes('text/event-stream')) return null
    setPhase(generationId, 'connecting')
    const decoder = new TextDecoder()
    let tail = ''
    const readLines = (text: string) => {
        tail += text
        let end: number
        while ((end = tail.indexOf('\n')) !== -1) {
            const line = tail.slice(0, end).replace(/\r$/, '')
            tail = tail.slice(end + 1)
            if (!line.startsWith('data:')) continue
            const data = line.slice(5).trim()
            if (data === '[DONE]') continue
            try {
                const phase = classifySseEvent(JSON.parse(data))
                if (phase) setPhase(generationId, phase)
            } catch { /* Ignore malformed SSE lines. */ }
        }
        if (tail.length > 1024 * 1024) tail = ''
    }
    return new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            controller.enqueue(chunk)
            try { readLines(decoder.decode(chunk, { stream: true })) } catch { tail = '' }
        },
        flush() {
            try { readLines(decoder.decode() + '\n') } catch { /* Keep streaming independent of parsing. */ }
        },
    })
}
