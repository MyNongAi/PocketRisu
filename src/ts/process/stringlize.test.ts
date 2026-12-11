import { expect, test, vi } from 'vitest'

vi.mock('../storage/database.svelte', () => ({ getDatabase: () => ({}) }))
vi.mock('../util', () => ({ getUserName: () => 'User' }))

import { stringlizeAINChat } from './stringlize'

test('NovelList starts a new Alice reply without NaN and preserves continue suffix', () => {
    expect(stringlizeAINChat([], 'Alice', false)).toBe('\n\nAlice 「')
    expect(stringlizeAINChat([], 'Alice', true)).toBe(' 「')
})
