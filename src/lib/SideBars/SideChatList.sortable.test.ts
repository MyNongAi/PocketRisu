// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { DBState, selectedCharID } from 'src/ts/stores.svelte'
import { useTogglesTestDb } from './togglesTestDb.svelte'

const sortable = vi.hoisted(() => ({ instances: [] as any[] }))
vi.mock('sortablejs/modular/sortable.core.esm.js', () => {
    class FakeSortable {
        element: HTMLElement
        options: any
        destroyed = false
        constructor(element: HTMLElement, options: any) {
            this.element = element
            this.options = options
            sortable.instances.push(this)
        }
        destroy() { this.destroyed = true }
        static create(element: HTMLElement, options: any) { return new FakeSortable(element, options) }
    }
    return { default: FakeSortable }
})

const { default: SideChatList } = await import('./SideChatList.svelte')
const mounted: Record<string, any>[] = []

async function settle() {
    flushSync()
    await tick()
    await new Promise(resolve => setTimeout(resolve, 5))
    flushSync()
}

afterEach(() => {
    for (const component of mounted.splice(0).reverse()) unmount(component)
    document.body.replaceChildren()
    sortable.instances.length = 0
})

describe('legacy chat list Sortable lifecycle', () => {
    it('keeps the active instance count stable across repeated drags', async () => {
        const db: any = useTogglesTestDb({ nodeOnlyChatListRecent: false })
        db.characters[0].chats = [
            { id: 'A', name: 'A', message: [], note: '', localLore: [] },
            { id: 'B', name: 'B', message: [], note: '', localLore: [] },
        ]
        db.characters[0].chatPage = 0
        db.characters[0].chatFolders = []
        selectedCharID.set(0)
        const target = document.createElement('div')
        document.body.appendChild(target)
        mounted.push(mount(SideChatList, { target, props: { chara: DBState.db.characters[0] } }))
        await settle()
        const active = () => sortable.instances.filter(instance => !instance.destroyed)
        const count = active().length
        expect(count).toBeGreaterThan(0)
        for (let i = 0; i < 3; i++) {
            const instance = active().find(candidate => candidate.options.onEnd && candidate.options.draggable === '>[data-risu-chat-idx]')
            expect(instance).toBeDefined()
            await instance.options.onEnd({ from: instance.element, to: instance.element })
            await settle()
            expect(active()).toHaveLength(count)
        }
    })
})
