import { expect, test, vi } from 'vitest'

vi.mock('./scripts', () => ({ risuChatParser: (value: string) => value }))

import { exampleMessage } from './exampleMessages'

test('exampleMessage recognizes character case and preserves body colons and newlines', () => {
    const character = { name: 'Alice', exampleMessage: 'Alice: Hello\ncontinued\n{{char}}: Time: dawn\n{{user}}: Why: now?' } as any
    expect(exampleMessage(character, 'User')).toMatchObject([
        { role: 'assistant', content: 'Hello\ncontinued' },
        { role: 'assistant', content: 'Time: dawn' },
        { role: 'user', content: 'Why: now?' },
    ])
})
