// @vitest-environment happy-dom

import { afterEach, describe, expect, test, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { get } from 'svelte/store'

vi.mock('svelte-sonner', () => ({ toast: { dismiss: vi.fn(), custom: vi.fn() } }))
vi.mock('src/ts/stores.svelte', () => ({ DBState: { db: { characters: [] } }, selIdState: { selId: 0 } }))
vi.mock('src/ts/status/requestActions', () => ({ openChatById: vi.fn() }))
vi.mock('src/ts/status/requestStop', () => ({ stopRequestReply: vi.fn() }))

import RequestStatusToast from './RequestStatusToast.svelte'
import { clearStatus, endStatus, requestStatuses, startStatus } from 'src/ts/status/requestStatus'
import { minimizedRequests, unminimizeRequest } from 'src/ts/status/requestStatusDock'

const mounted: ReturnType<typeof mount>[] = []
const LONG_ERROR = 'the provider rejected the request: ' + Array.from({ length: 20 }, (_, i) => `detail ${i + 1}`).join(', ') + ' END'

function card(id: string) {
    const target = document.createElement('div')
    document.body.appendChild(target)
    mounted.push(mount(RequestStatusToast, { target, props: { id } }))
    flushSync()
    return target
}

function failed(id: string, chatId?: string) {
    startStatus(id, { kind: 'main', label: 'argon', phase: 'responding', now: Date.now(), chatId })
    endStatus(id, 'failed', { now: Date.now(), error: LONG_ERROR })
}

afterEach(() => {
    for (const component of mounted.splice(0)) unmount(component)
    for (const id of ['failed-1', 'failed-2', 'running-1']) { clearStatus(id); unminimizeRequest(id) }
    document.body.innerHTML = ''
})

describe('a failed request card (2026-12-02)', () => {
    test('shows its error on one line, and all of it after "details"', () => {
        failed('failed-1')
        const target = card('failed-1')
        expect(target.querySelector('.rs-error.truncate')?.textContent).toContain('the provider rejected')
        expect(target.querySelector('.rs-error-full')).toBeNull()

        const more = target.querySelector<HTMLButtonElement>('.rs-more')!
        expect(more.getAttribute('aria-expanded')).toBe('false')
        more.click()
        flushSync()
        expect(more.getAttribute('aria-expanded')).toBe('true')
        expect(target.querySelector('.rs-error-full')?.textContent).toBe(LONG_ERROR)

        more.click()
        flushSync()
        expect(target.querySelector('.rs-error-full')).toBeNull()
    })

    test('has its "×" also for a reply of another chat, beside ">"; "×" closes it for good', () => {
        failed('failed-2', 'another-chat')
        const target = card('failed-2')
        const buttons = [...target.querySelectorAll<HTMLButtonElement>('.rs-side button')]
        expect(buttons.length).toBe(3)
        buttons[2].click()
        flushSync()
        expect(get(requestStatuses).has('failed-2')).toBe(false)
        expect(get(minimizedRequests)).not.toContain('failed-2')
    })

    test('a card still running in another chat keeps "−" and ">" only, and no details', () => {
        startStatus('running-1', { kind: 'main', label: 'argon', phase: 'responding', now: Date.now(), chatId: 'another-chat' })
        const target = card('running-1')
        expect(target.querySelectorAll('.rs-side button').length).toBe(2)
        expect(target.querySelector('.rs-more')).toBeNull()
    })
})
