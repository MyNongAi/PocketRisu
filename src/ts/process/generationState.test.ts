import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import {
    abortGeneration,
    canKeepLateCompleteReply,
    auxiliaryGenerating,
    chatGenKey,
    chatProcessStage,
    doingChat,
    endAllGenerations,
    endGeneration,
    finishAuxiliaryAbort,
    generationStates,
    getGenerationAdmission,
    isAnyGenerating,
    isChatGenerating,
    registerAbort,
    registerAuxiliaryAbort,
    setGenerationStage,
    startGeneration,
    stopGeneration,
    syncDoingChat,
    tryStartGeneration,
    wasGenerationAborted,
} from './generationState'

beforeEach(() => {
    // endAllGenerations preserves background entries by design; drop them too.
    generationStates.set(new Map())
    endAllGenerations()
    chatProcessStage.set(0)
})

describe('chatGenKey', () => {
    it('uses the real chat id when present', () => {
        expect(chatGenKey('chat-1')).toBe('chat-1')
    })
    it('falls back to a shared key for id-less chats', () => {
        expect(chatGenKey(undefined)).toBe(chatGenKey(undefined))
    })
})

describe('late complete reply (2026-11-20)', () => {
    it('keeps a completed reply for the same chat while no newer send has started', () => {
        expect(tryStartGeneration('late-chat', 'old').allowed).toBe(true)
        endGeneration('late-chat', { generationId: 'old' }) // Stop grace release
        expect(canKeepLateCompleteReply('late-chat', 'old', 'late-chat', 'late-chat')).toBe(true)
        expect(canKeepLateCompleteReply('late-chat', 'old', 'late-chat', 'other-chat')).toBe(false)
        expect(canKeepLateCompleteReply('late-chat', 'old', 'late-chat')).toBe(false)
        expect(tryStartGeneration('late-chat', 'new').allowed).toBe(true)
        expect(canKeepLateCompleteReply('late-chat', 'old', 'late-chat', 'late-chat')).toBe(false)
        endGeneration('late-chat', { generationId: 'new' })
    })
})

describe('map lifecycle', () => {
    it('start/end creates and removes the entry', () => {
        startGeneration('c1', 'g1')
        expect(isChatGenerating('c1')).toBe(true)
        expect(get(generationStates).get('c1')?.generationId).toBe('g1')
        endGeneration('c1')
        expect(isChatGenerating('c1')).toBe(false)
        expect(get(generationStates).size).toBe(0)
    })

    it('isChatGenerating is per chat', () => {
        startGeneration('c1', 'g1')
        expect(isChatGenerating('c1')).toBe(true)
        expect(isChatGenerating('c2')).toBe(false)
        startGeneration('c2', 'g2')
        endGeneration('c1')
        expect(isChatGenerating('c1')).toBe(false)
        expect(isChatGenerating('c2')).toBe(true)
    })

    it('endGeneration on an unknown chat is a no-op', () => {
        startGeneration('c1', 'g1')
        endGeneration('other')
        expect(isChatGenerating('c1')).toBe(true)
    })

    it('endAllGenerations clears everything live', () => {
        startGeneration('c1', 'g1')
        startGeneration('c2', 'g2')
        endAllGenerations()
        expect(get(generationStates).size).toBe(0)
        expect(get(doingChat)).toBe(false)
    })

    it('endAllGenerations preserves background entries (running server-side jobs)', () => {
        startGeneration('c1', 'g1')
        startGeneration('bg', 'g-bg', 'background')
        endAllGenerations()
        expect(isChatGenerating('c1')).toBe(false)
        expect(isChatGenerating('bg')).toBe(true)
        expect(get(generationStates).get('bg')?.kind).toBe('background')
    })
})

describe('bounded user-send admission', () => {
    it('claims any number of distinct chats by default (no cap since 2026-10-17)', () => {
        for (let i = 1; i <= 5; i++) {
            expect(tryStartGeneration(`c${i}`, `g${i}`, { providerKey: 'openai' })).toEqual({ allowed: true })
        }
        expect(get(generationStates).size).toBe(5)
    })

    it('rejects a third chat under a two-chat policy', () => {
        const policy = { maxConcurrentChats: 2, defaultProviderLimit: 2 }
        expect(tryStartGeneration('c1', 'g1', { providerKey: 'openai' }, policy)).toEqual({ allowed: true })
        expect(tryStartGeneration('c2', 'g2', { providerKey: 'openai' }, policy)).toEqual({ allowed: true })
        expect(tryStartGeneration('c3', 'g3', { providerKey: 'anthropic' }, policy)).toMatchObject({
            allowed: false,
            reason: 'global-limit',
            limit: 2,
        })
        expect(get(generationStates).has('c3')).toBe(false)
    })

    it('rejects a second request for the same chat without replacing its identity', () => {
        tryStartGeneration('c1', 'original', { providerKey: 'openai' })
        expect(tryStartGeneration('c1', 'replacement', { providerKey: 'openai' })).toMatchObject({
            allowed: false,
            reason: 'same-chat',
        })
        expect(get(generationStates).get('c1')?.generationId).toBe('original')
    })

    it('stores the immutable route identity with the claimed chat', () => {
        const context = {
            characterId: 'char-a',
            chatId: 'c1',
            presetId: 'preset-a',
            providerKey: 'openai',
            modelId: 'gpt-x',
        }
        expect(tryStartGeneration('c1', 'g1', context)).toEqual({ allowed: true })
        expect(get(generationStates).get('c1')?.context).toEqual(context)
    })

    it('offers a side-effect-free preflight', () => {
        startGeneration('c1', 'g1')
        startGeneration('c2', 'g2')
        expect(getGenerationAdmission('c3')).toEqual({ allowed: true })
        expect(getGenerationAdmission('c3', undefined, 'live', { maxConcurrentChats: 2, defaultProviderLimit: 2 })).toMatchObject({ allowed: false, reason: 'global-limit' })
        expect(getGenerationAdmission('c1')).toMatchObject({ allowed: false, reason: 'same-chat' })
        expect(get(generationStates).size).toBe(2)
    })

    it('supports provider-specific policies without changing registry code', () => {
        const policy = {
            maxConcurrentChats: 2,
            defaultProviderLimit: 2,
            providerLimits: { local: 1 },
        }
        expect(tryStartGeneration('c1', 'g1', { providerKey: 'local' }, policy)).toEqual({ allowed: true })
        expect(tryStartGeneration('c2', 'g2', { providerKey: 'local' }, policy)).toMatchObject({
            allowed: false,
            reason: 'provider-limit',
        })
    })
})

describe('background kind', () => {
    it('does not flip the global doingChat', () => {
        startGeneration('bg', 'g1', 'background')
        expect(get(doingChat)).toBe(false)
        expect(isChatGenerating('bg')).toBe(true) // per-chat guard still held
        startGeneration('live', 'g2')
        expect(get(doingChat)).toBe(true)
        endGeneration('live')
        // background alone → global stays false
        expect(get(doingChat)).toBe(false)
        expect(isChatGenerating('bg')).toBe(true)
    })
})

describe('doingChat compat sync', () => {
    it('mirrors map emptiness through the lifecycle', () => {
        expect(get(doingChat)).toBe(false)
        startGeneration('c1', 'g1')
        expect(get(doingChat)).toBe(true)
        startGeneration('c2', 'g2')
        endGeneration('c1')
        // another chat still generating → stays true
        expect(get(doingChat)).toBe(true)
        endGeneration('c2')
        expect(get(doingChat)).toBe(false)
    })

    it('isAnyGenerating derives from the map', () => {
        expect(get(isAnyGenerating)).toBe(false)
        startGeneration('c1', 'g1')
        expect(get(isAnyGenerating)).toBe(true)
        endGeneration('c1')
        expect(get(isAnyGenerating)).toBe(false)
    })
})

describe('setGenerationStage', () => {
    it('feeds the global compat store (last write wins)', () => {
        setGenerationStage('c1', 3)
        setGenerationStage('c2', 1)
        expect(get(chatProcessStage)).toBe(1)
    })
})

describe('abort registry', () => {
    it('adopts a pre-registered controller into the generation and aborts it', () => {
        const controller = new AbortController()
        registerAbort('c1', controller)
        startGeneration('c1', 'g1')
        expect(get(generationStates).get('c1')?.abortController).toBe(controller)
        expect(abortGeneration('c1')).toBe(true)
        expect(controller.signal.aborted).toBe(true)
    })

    it('attaches to a live generation when the entry already exists', () => {
        startGeneration('c1', 'g1')
        const controller = new AbortController()
        registerAbort('c1', controller)
        abortGeneration('c1')
        expect(controller.signal.aborted).toBe(true)
    })

    it('aborts a still-pending controller (abort clicked before registration)', () => {
        const controller = new AbortController()
        registerAbort('c1', controller)
        expect(abortGeneration('c1')).toBe(true)
        expect(controller.signal.aborted).toBe(true)
    })

    it('only aborts the targeted chat', () => {
        const c1 = new AbortController()
        const c2 = new AbortController()
        registerAbort('c1', c1)
        registerAbort('c2', c2)
        startGeneration('c1', 'g1')
        startGeneration('c2', 'g2')
        abortGeneration('c1')
        expect(c1.signal.aborted).toBe(true)
        expect(c2.signal.aborted).toBe(false)
    })

    it('returns false when there is nothing to abort', () => {
        expect(abortGeneration('c1')).toBe(false)
        startGeneration('c1', 'g1') // no controller registered
        expect(abortGeneration('c1')).toBe(false)
    })

    it('the controller survives a keepPendingAbort end/restart under the same key (auto-continue)', () => {
        const controller = new AbortController()
        registerAbort('c1', controller)
        startGeneration('c1', 'g1')
        endGeneration('c1', { keepPendingAbort: true })
        startGeneration('c1', 'g2')
        expect(get(generationStates).get('c1')?.abortController).toBe(controller)
        expect(abortGeneration('c1')).toBe(true)
        expect(controller.signal.aborted).toBe(true)
    })

    it('a terminal endGeneration drops the pending controller (no stale adoption)', () => {
        const controller = new AbortController()
        registerAbort('c1', controller)
        startGeneration('c1', 'g1')
        endGeneration('c1')
        startGeneration('c1', 'g2')
        expect(get(generationStates).get('c1')?.abortController).toBeUndefined()
        expect(abortGeneration('c1')).toBe(false)
        expect(controller.signal.aborted).toBe(false)
    })

    it('reports false when the wired controller was already aborted', () => {
        const controller = new AbortController()
        registerAbort('c1', controller)
        startGeneration('c1', 'g1')
        expect(abortGeneration('c1')).toBe(true)
        expect(abortGeneration('c1')).toBe(false)
    })

    it('endAllGenerations clears pending controllers', () => {
        registerAbort('c1', new AbortController())
        endAllGenerations()
        expect(abortGeneration('c1')).toBe(false)
    })

    it('Stop aborts only the current chat auxiliary request', () => {
        const current = new AbortController()
        const other = new AbortController()
        registerAuxiliaryAbort('c1', current)
        registerAuxiliaryAbort('c2', other)
        expect(get(auxiliaryGenerating).has('c1')).toBe(true)
        expect(abortGeneration('c1')).toBe(true)
        expect(current.signal.aborted).toBe(true)
        expect(other.signal.aborted).toBe(false)
        expect(wasGenerationAborted('c1')).toBe(true)
        finishAuxiliaryAbort('c1', current)
        finishAuxiliaryAbort('c2', other)
        expect(get(auxiliaryGenerating).size).toBe(0)
    })

    it('a new accepted send clears the stopped-chat suggestion guard', () => {
        const controller = new AbortController()
        registerAbort('new-chat', controller)
        expect(abortGeneration('new-chat')).toBe(true)
        expect(wasGenerationAborted('new-chat')).toBe(true)
        expect(tryStartGeneration('new-chat', 'next').allowed).toBe(true)
        expect(wasGenerationAborted('new-chat')).toBe(false)
        endGeneration('new-chat')
    })
})

describe('syncDoingChat', () => {
    it('re-converges the compat store with the map after an external pulse', () => {
        doingChat.set(true) // Suggestion.svelte pulse
        syncDoingChat()
        expect(get(doingChat)).toBe(false)
        startGeneration('c1', 'g1')
        doingChat.set(false)
        syncDoingChat()
        expect(get(doingChat)).toBe(true)
    })
})

describe('owner-scoped endGeneration', () => {
    it('ignores an end from a generation that no longer owns the key', () => {
        startGeneration('c1', 'new')
        expect(endGeneration('c1', { generationId: 'old' })).toBe(false)
        expect(isChatGenerating('c1')).toBe(true)
        expect(endGeneration('c1', { generationId: 'new' })).toBe(true)
        expect(isChatGenerating('c1')).toBe(false)
    })

    it('ignores an end from a caller whose controller is not the registered one', () => {
        const oldCtl = new AbortController()
        const newCtl = new AbortController()
        registerAbort('c1', newCtl)
        startGeneration('c1', 'g-new')
        expect(endGeneration('c1', { controller: oldCtl })).toBe(false)
        expect(isChatGenerating('c1')).toBe(true)
        expect(endGeneration('c1', { controller: newCtl })).toBe(true)
        expect(isChatGenerating('c1')).toBe(false)
    })

    it('does not let an old controller end a newer generation without a controller', () => {
        startGeneration('c1', 'new')
        expect(endGeneration('c1', { controller: new AbortController() })).toBe(false)
        expect(isChatGenerating('c1')).toBe(true)
        endGeneration('c1', { generationId: 'new' })
    })

    it('does not drop a newer pending controller registered before its generation starts', () => {
        const oldCtl = new AbortController()
        const newCtl = new AbortController()
        registerAbort('c1', newCtl)
        expect(endGeneration('c1', { controller: oldCtl })).toBe(false)
        startGeneration('c1', 'g-new')
        expect(get(generationStates).get('c1')?.abortController).toBe(newCtl)
    })

    it('an owner end after the entry is gone still reports success', () => {
        const ctl = new AbortController()
        expect(endGeneration('c1', { controller: ctl })).toBe(true)
    })
})

describe('stopGeneration (#85)', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    it('aborts and leaves release to the pipeline when it winds down in time', () => {
        const ctl = new AbortController()
        registerAbort('c1', ctl)
        startGeneration('c1', 'g1')
        const released = vi.fn()
        stopGeneration('c1', { graceMs: 1000, onForceReleased: released })
        expect(ctl.signal.aborted).toBe(true)
        endGeneration('c1', { generationId: 'g1' })
        vi.advanceTimersByTime(1000)
        expect(released).not.toHaveBeenCalled()
    })

    it('force-releases a live generation that ignores the abort', () => {
        const ctl = new AbortController()
        registerAbort('c1', ctl)
        startGeneration('c1', 'g1')
        const released = vi.fn()
        stopGeneration('c1', { graceMs: 1000, onForceReleased: released })
        vi.advanceTimersByTime(999)
        expect(get(doingChat)).toBe(true)
        vi.advanceTimersByTime(1)
        expect(isChatGenerating('c1')).toBe(false)
        expect(get(doingChat)).toBe(false)
        expect(released).toHaveBeenCalledWith('c1')
    })

    it('does not release a newer generation that took the key during the grace period', () => {
        startGeneration('c1', 'g1')
        const released = vi.fn()
        stopGeneration('c1', { graceMs: 1000, onForceReleased: released })
        endGeneration('c1', { generationId: 'g1' })
        startGeneration('c1', 'g2')
        vi.advanceTimersByTime(1000)
        expect(get(generationStates).get('c1')?.generationId).toBe('g2')
        expect(released).not.toHaveBeenCalled()
    })

    it('leaves background (server job) entries to their poll loop', () => {
        startGeneration('c1', 'job', 'background')
        const released = vi.fn()
        stopGeneration('c1', { graceMs: 1000, onForceReleased: released })
        vi.advanceTimersByTime(1000)
        expect(isChatGenerating('c1')).toBe(true)
        expect(released).not.toHaveBeenCalled()
    })

    it('a force-released send waking up later cannot end the next send', () => {
        const oldCtl = new AbortController()
        registerAbort('c1', oldCtl)
        startGeneration('c1', 'g1')
        stopGeneration('c1', { graceMs: 1000 })
        vi.advanceTimersByTime(1000)
        const newCtl = new AbortController()
        registerAbort('c1', newCtl)
        startGeneration('c1', 'g2')
        // The stuck pipeline finally returns and runs both of its ends.
        expect(endGeneration('c1', { generationId: 'g1' })).toBe(false)
        expect(endGeneration('c1', { controller: oldCtl })).toBe(false)
        expect(get(generationStates).get('c1')?.generationId).toBe('g2')
    })
})
