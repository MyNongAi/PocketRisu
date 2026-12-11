import { expect, test, vi } from 'vitest'

vi.mock('src/ts/parser/parser.svelte', () => ({ risuChatParser: (value: string) => value }))
vi.mock('src/ts/storage/database.svelte', () => ({ getDatabase: vi.fn() }))
vi.mock('src/ts/util', () => ({ jsonOutputTrimmer: (value: string) => value }))

import { extractJSON } from './jsonSchema'

test('extractJSON reads nested objects and array entries', () => {
    expect(extractJSON('{"reply":{"text":"ok"}}', 'reply.text')).toBe('ok')
    expect(extractJSON('{"reply":[{"text":"first"},{"text":"second"}]}', 'reply.1.text')).toBe('second')
    expect(extractJSON('plain response', 'reply.text')).toBe('plain response')
})
