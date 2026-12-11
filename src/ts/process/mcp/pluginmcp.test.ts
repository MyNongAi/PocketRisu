import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('src/ts/storage/database.svelte', () => ({ getDatabase: () => ({}) }))
vi.mock('src/ts/stores.svelte', () => ({ DBState: { db: { authRefreshes: [] } } }))
vi.mock('../modules', () => ({ getModuleMcps: () => [], addModuleToDatabase: vi.fn() }))
vi.mock('src/ts/alert', () => ({ alertInput: vi.fn(), notifySuccess: vi.fn(), notifyError: vi.fn() }))
vi.mock('src/ts/util', () => ({ sleep: vi.fn() }))
vi.mock('src/ts/storage/persistentKv', () => ({
    makeEncodedStorageKey: vi.fn(), readPersistentJson: vi.fn(), writePersistentJson: vi.fn(),
}))
vi.mock('./mcplib', () => ({ MCPClient: class {} }))

import { callMCPTool, getMCPTools, MCPs } from './mcp'
import { registerMCPModule, registeredCustomPluginMCPs, unregisterMCPModule } from './pluginmcp'

const identifier = 'plugin:synthetic-reload'
const info = { identifier, name: 'Synthetic', version: '1', description: '' }

afterEach(async () => {
    await unregisterMCPModule(identifier)
    delete MCPs[identifier]
})

describe('plugin MCP registration', () => {
    it('uses the new owner for tools and calls after re-registration', async () => {
        const oldCall = vi.fn(async () => [{ type: 'text' as const, text: 'old' }])
        await registerMCPModule(info, async () => [{ name: 'old-tool', description: '', inputSchema: {} }], oldCall)
        const oldOwner = registeredCustomPluginMCPs.get(identifier)
        expect((await getMCPTools([identifier])).map(tool => tool.name)).toEqual(['old-tool'])

        await unregisterMCPModule(identifier, oldOwner)
        const newCall = vi.fn(async () => [{ type: 'text' as const, text: 'new' }])
        await registerMCPModule(info, async () => [{ name: 'new-tool', description: '', inputSchema: {} }], newCall)
        await unregisterMCPModule(identifier, oldOwner)

        expect((await getMCPTools([identifier])).map(tool => tool.name)).toEqual(['new-tool'])
        expect(await callMCPTool('new-tool', {}, identifier)).toEqual([{ type: 'text', text: 'new' }])
        expect(newCall).toHaveBeenCalledTimes(1)
        expect(oldCall).not.toHaveBeenCalled()
    })

    it('keeps an in-flight tool call on its original client', async () => {
        let finishList!: (tools: { name: string, description: string, inputSchema: object }[]) => void
        const oldList = new Promise<{ name: string, description: string, inputSchema: object }[]>(resolve => { finishList = resolve })
        let markStarted!: () => void
        const started = new Promise<void>(resolve => { markStarted = resolve })
        const oldCall = vi.fn(async () => [{ type: 'text' as const, text: 'old' }])
        await registerMCPModule(info, () => { markStarted(); return oldList }, oldCall)
        const pending = callMCPTool('shared-tool', {}, identifier)
        await started

        const newCall = vi.fn(async () => [{ type: 'text' as const, text: 'new' }])
        await registerMCPModule(info, async () => [{ name: 'shared-tool', description: '', inputSchema: {} }], newCall)
        finishList([{ name: 'shared-tool', description: '', inputSchema: {} }])

        expect(await pending).toEqual([{ type: 'text', text: 'old' }])
        expect(oldCall).toHaveBeenCalledTimes(1)
        expect(newCall).not.toHaveBeenCalled()
    })
})
