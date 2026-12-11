import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnServer, type ServerHandle } from '../../test/compat/helpers/spawnServer.js'
import { createClient } from '../../test/compat/helpers/client.js'
import { createSeedBackup } from '../../test/compat/helpers/seed.js'
import { sessionCookie } from '../../test/compat/helpers/disk.js'

const FAIL_SNAPSHOT = fileURLToPath(new URL('../../test/compat/helpers/fail-snapshot-preload.cjs', import.meta.url))
const DB_KEY_HEX = Buffer.from('database/database.bin').toString('hex')
const utils = require('./utils.cjs') as typeof import('./utils.cjs')
const servers: ServerHandle[] = []

afterEach(async () => {
    await Promise.allSettled(servers.splice(0).map((server) => server.cleanup()))
})

async function boot(options: Parameters<typeof spawnServer>[0] = {}) {
    const server = await spawnServer(options)
    servers.push(server)
    return server
}

const base = (server: ServerHandle) => `http://127.0.0.1:${server.port}`
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('server audit regressions', () => {
    it('rejects malformed login and initial password bodies without stopping the server', async () => {
        const locked = await boot()
        const invalid = await fetch(`${base(locked)}/api/login`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":1}',
        })
        expect(invalid.status).toBe(400)
        expect((await fetch(`${base(locked)}/api/test_auth`)).status).toBe(200)

        const fresh = await boot({ withoutPassword: true })
        for (const value of [1, '', '   ']) {
            const rejected = await fetch(`${base(fresh)}/api/set_password`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: value }),
            })
            expect(rejected.status).toBe(400)
        }
        const accepted = await fetch(`${base(fresh)}/api/set_password`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'synthetic-password' }),
        })
        expect(accepted.status).toBe(200)
        expect((await fetch(`${base(fresh)}/api/login`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'synthetic-password' }),
        })).status).toBe(200)
    }, 60_000)

    it('keeps a successful flush and clears its timer when only snapshot rotation fails', async () => {
        const server = await boot({ env: {
            NODE_OPTIONS: `--require ${FAIL_SNAPSHOT}`,
            POCKETRISU_BACKUP_INTERVAL_MS: '1',
        } })
        const client = await createClient(server.port, server.password)
        expect((await client.importBackup(createSeedBackup({ characterCount: 2 }))).ok).toBe(true)
        const read = await client.fetch('/api/read', { headers: { 'file-path': DB_KEY_HEX } })
        const db = utils.normalizeJSON(await utils.decodeRisuSave(Buffer.from(await read.arrayBuffer()))) as any
        const patched = await client.fetch('/api/patch', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'file-path': DB_KEY_HEX },
            body: JSON.stringify({ patch: [{ op: 'replace', path: '/characters/0/name', value: 'Synthetic rename' }], expectedHash: utils.calculateHash(db).toString(16) }),
        })
        expect(patched.status).toBe(200)
        await writeFile(path.join(server.cwd, 'fail-snapshot'), '')
        // Snapshot keys round to 100 ms, so pass that clock granularity.
        await sleep(150)
        const cookie = await sessionCookie(client)
        const flushed = await client.fetch('/api/db/flush', { method: 'POST', headers: { cookie } })
        expect(flushed.status).toBe(200)
        const logs = await client.fetch('/api/logs?level=warning&origin=server')
        const warnings = (await logs.json() as any).content as { message: string }[]
        expect(warnings.some((entry) => entry.message.includes('[Flush] Backup rotation failed'))).toBe(true)
        const memory = await client.fetch('/api/debug/memory')
        expect((await memory.json() as any).pendingSaves).toBe(0)
        const nextBarrier = await client.fetch('/api/characters/archive-batch', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ chaIds: ['test-char-0'] }),
        })
        expect(nextBarrier.status).toBe(200)
    }, 60_000)

    it('returns 409 for archive mutations while a backup upload holds exclusive storage', async () => {
        const server = await boot()
        const client = await createClient(server.port, server.password)
        expect((await client.importBackup(createSeedBackup({ characterCount: 2 }))).ok).toBe(true)
        const backup = await client.exportBackup()
        const upload = http.request(`${base(server)}/api/backup/import`, {
            method: 'POST',
            headers: {
                'risu-auth': client.token,
                'content-type': 'application/x-risu-backup',
                'content-length': String(backup.length),
            },
        })
        upload.on('error', () => {})
        upload.on('response', (response) => { response.resume() })
        upload.write(backup.subarray(0, Math.min(128, backup.length - 1)))
        try {
            let locked = false
            for (let i = 0; i < 50; i++) {
                const probe = await client.fetch('/api/db/flush', { method: 'POST' })
                if (probe.status === 409) { locked = true; break }
                await sleep(100)
            }
            expect(locked).toBe(true)
            const requests: [string, string, unknown?][] = [
                ['POST', '/api/characters/test-char-0/archive'],
                ['POST', '/api/characters/archive-batch', { chaIds: ['test-char-0'] }],
                ['POST', '/api/characters/test-char-0/activate'],
                ['POST', '/api/db/archive/purge-orphans'],
                ['DELETE', '/api/characters/test-char-0/archive'],
            ]
            for (const [method, route, body] of requests) {
                const res = await client.fetch(route, {
                    method,
                    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
                })
                expect(res.status, `${method} ${route}`).toBe(409)
            }
        } finally {
            upload.destroy()
        }
    }, 60_000)

    it('omits query credentials from proxy failure logs', async () => {
        const server = await boot()
        const client = await createClient(server.port, server.password)
        const target = 'http://127.0.0.1:1/synthetic/path?key=synthetic-secret'
        const failed = await client.fetch('/proxy2', {
            method: 'POST',
            headers: { 'risu-url': encodeURIComponent(target), 'content-type': 'application/json' },
            body: '{}',
        })
        expect(failed.status).toBeGreaterThanOrEqual(500)
        const logs = await client.fetch('/api/logs?level=error&origin=server')
        expect(logs.status).toBe(200)
        const entries = (await logs.json() as any).content as { message: string; description?: string }[]
        const proxyEntry = entries.find((entry) => entry.message.startsWith('[Proxy] POST'))
        expect(proxyEntry?.message).toContain('http://127.0.0.1:1/synthetic/path')
        expect(JSON.stringify(entries)).not.toContain('synthetic-secret')
    }, 60_000)
})
