import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeStore } from '@/lib/mailImport/fakeStore'
import { decryptSecret, encryptSecret } from '@/utils/mailImport/crypto'
import { MailboxAuthError, type MailboxPort } from '@/lib/mailImport/types'
import { handleMailInbox, type MailAction } from './handler'

const UID = 'user-1'
const UUID = '11111111-1111-4111-8111-111111111111'
const ENV = { MAIL_IMPORT_ENABLED: '1' }
const enabledUser = async () => ({ id: UID, app_metadata: { mail_import: true } })

function marker(over: Record<string, unknown> = {}) {
    return {
        userId: UID, messageId: '<a@x>', folder: 'F', uid: 5, uidValidity: '9',
        fromAddress: 'rechnung@superselect.de', fromName: 'Super', subject: 'Rechnung', receivedAt: new Date('2026-11-05T10:00:00Z'),
        hasPdf: true, matchedRule: 'absender' as const, ...over,
    }
}

function setup(over: { getUser?: ReturnType<typeof vi.fn>; port?: MailboxPort; env?: Record<string, string | undefined> } = {}) {
    const store = createFakeStore()
    const port: MailboxPort = over.port ?? { open: vi.fn(async () => { throw new MailboxAuthError('geheim123') }) }
    const getUser = over.getUser ?? vi.fn(enabledUser)
    const deps = { getUser, store, port, env: over.env ?? ENV, now: () => 1_000_000 } as unknown as Parameters<typeof handleMailInbox>[2]
    const call = (action: MailAction, body: unknown = null, authHeader: string | null = 'Bearer t1') =>
        handleMailInbox(action, { authHeader, body }, deps)
    return { store, getUser, call }
}

describe('handleMailInbox', () => {
    it('ohne Bearer → 401', async () => {
        const { call } = setup()
        const r = await call('open', null, null)
        expect(r.status).toBe(401)
        expect(r.json).toMatchObject({ ok: false, kind: 'unauthorized' })
    })

    it('unbekanntes Token → 401', async () => {
        const { call } = setup({ getUser: vi.fn(async () => null) })
        expect((await call('open')).status).toBe(401)
    })

    it('Nutzer ohne mail_import → 403 not_enabled', async () => {
        const { call } = setup({ getUser: vi.fn(async () => ({ id: UID, app_metadata: {} })) })
        const r = await call('open')
        expect(r.status).toBe(403)
        expect(r.json).toMatchObject({ ok: false, kind: 'not_enabled' })
    })

    it('Notschalter aus → 503 disabled, getUser wird nicht gerufen', async () => {
        const { call, getUser } = setup({ env: {} })
        const r = await call('open')
        expect(r.status).toBe(503)
        expect(r.json).toMatchObject({ ok: false, kind: 'disabled' })
        expect(getUser).not.toHaveBeenCalled()
    })

    it('open: nur offene Merker des eigenen Nutzers, genau die vereinbarten Felder, älteste zuerst', async () => {
        const { call, store } = setup()
        await store.upsertMarker(marker({ messageId: '<neu>', receivedAt: new Date('2026-11-10T10:00:00Z') }))
        await store.upsertMarker(marker({ messageId: '<alt>', receivedAt: new Date('2026-11-01T10:00:00Z') }))
        await store.upsertMarker(marker({ messageId: '<fremd>', userId: 'other' }))
        await store.upsertMarker(marker({ messageId: '<zu>' }))
        await store.setStatus(UID, 'm4', 'abgeschlossen')
        const r = await call('open')
        expect(r.status).toBe(200)
        const items = (r.json as { items: Record<string, unknown>[] }).items
        expect(items).toHaveLength(2)
        expect(items.map(i => i.receivedAt)).toEqual(['2026-11-01T10:00:00.000Z', '2026-11-10T10:00:00.000Z'])
        expect(Object.keys(items[0]).sort()).toEqual(['fromAddress', 'fromName', 'hasPdf', 'id', 'receivedAt', 'subject'])
    })

    it('open: bei 51 offenen Merkern kommen die 50 ältesten, aufsteigend', async () => {
        const { call, store } = setup()
        for (let i = 0; i < 51; i++) {
            await store.upsertMarker(marker({ messageId: `<m${i}>`, receivedAt: new Date(Date.UTC(2026, 0, 1 + ((i * 7) % 51))) }))
        }
        const items = ((await call('open')).json as { items: { receivedAt: string }[] }).items
        expect(items).toHaveLength(50)
        const days = items.map(i => new Date(i.receivedAt).getUTCDate() + new Date(i.receivedAt).getUTCMonth() * 31)
        expect(days).toEqual([...days].sort((a, b) => a - b))
        // der neueste (letzter Tag) fehlt
        expect(items.at(-1)!.receivedAt).toBe(new Date(Date.UTC(2026, 0, 50)).toISOString())
    })

    it('complete mit fremder ID → 404; zweimal complete → beide 200', async () => {
        const { call, store } = setup()
        await store.upsertMarker(marker({ userId: 'other' }))
        await store.upsertMarker(marker({ messageId: '<b>' }))
        // m1 gehört other; m2 gehört UID — IDs sind im Fake-Store keine UUIDs, daher über eigene Prüfung:
        store.markers[0].id = UUID
        store.markers[1].id = '22222222-2222-4222-8222-222222222222'
        expect((await call('complete', { id: UUID })).status).toBe(404)
        expect((await call('complete', { id: store.markers[1].id })).status).toBe(200)
        expect((await call('complete', { id: store.markers[1].id })).status).toBe(200)
        expect(store.markers[1].status).toBe('abgeschlossen')
    })

    it('complete bei zu_gross / nicht_gefunden → 200 und abgeschlossen', async () => {
        const { call, store } = setup()
        await store.upsertMarker(marker({ messageId: '<z>' }))
        store.markers[0].id = UUID
        store.markers[0].status = 'zu_gross'
        expect((await call('complete', { id: UUID })).status).toBe(200)
        expect(store.markers[0].status).toBe('abgeschlossen')
        store.markers[0].status = 'nicht_gefunden'
        expect((await call('complete', { id: UUID })).status).toBe(200)
        expect(store.markers[0].status).toBe('abgeschlossen')
    })

    it('id keine UUID → 400, ohne Zugriff auf den Store', async () => {
        const { call, store } = setup()
        const spy = vi.spyOn(store, 'getMarker')
        for (const action of ['fetch', 'complete'] as const) {
            const r = await call(action, { id: 'm1' })
            expect(r.status).toBe(400)
            expect(r.json).toMatchObject({ ok: false, kind: 'bad_request' })
        }
        expect((await call('fetch', null)).status).toBe(400)
        expect(spy).not.toHaveBeenCalled()
    })

    it('fetch: nicht verbunden → 409, unbekannter Merker → 404', async () => {
        const { call, store } = setup()
        expect((await call('fetch', { id: UUID })).status).toBe(404)
        await store.upsertMarker(marker())
        store.markers[0].id = UUID
        const r = await call('fetch', { id: UUID })
        expect(r.status).toBe(409)
        expect(r.json).toMatchObject({ ok: false, kind: 'not_connected' })
    })

    it('fetch: mailbox_auth → 502 ohne Passwort in der Antwort', async () => {
        const prev = process.env.MAIL_SECRET_KEY
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
        process.env.MAIL_SECRET_KEY = 'a'.repeat(64)
        try {
            const { call, store } = setup()
            await store.saveConnection({
                userId: UID, host: 'imap.gmail.com', port: 993, username: 'u@gmail.com',
                passwordEnc: encryptSecret('geheim123'), enabled: true,
            })
            await store.upsertMarker(marker())
            store.markers[0].id = UUID
            const r = await call('fetch', { id: UUID })
            expect(r.status).toBe(502)
            expect(r.json).toMatchObject({ ok: false, kind: 'mailbox_auth' })
            expect(JSON.stringify(r.json)).not.toContain('geheim123')
        } finally {
            errSpy.mockRestore()
            if (prev === undefined) delete process.env.MAIL_SECRET_KEY
            else process.env.MAIL_SECRET_KEY = prev
        }
    })

    it('scan ohne Verbindung → 409 not_connected', async () => {
        const { call } = setup()
        const r = await call('scan')
        expect(r.status).toBe(409)
        expect(r.json).toMatchObject({ ok: false, kind: 'not_connected' })
    })

    it('senders: Freemail-Domain → 400', async () => {
        const { call, store } = setup()
        const r = await call('senders', { pattern: '@gmail.com', label: 'x' })
        expect(r.status).toBe(400)
        expect(store.senders).toHaveLength(0)
    })

    it('senders: gültiges Muster → 200, als qwen gespeichert', async () => {
        const { call, store } = setup()
        const r = await call('senders', { pattern: '@SuperSelect.de', label: 'Super' })
        expect(r.status).toBe(200)
        expect(r.json).toEqual({ ok: true, pattern: '@superselect.de' })
        expect(store.senders).toEqual([{ userId: UID, pattern: '@superselect.de', label: 'Super', source: 'qwen' }])
    })

    describe('connect', () => {
        const KEY = '0'.repeat(63) + '1'
        const PW = 'abcd efgh ijkl mnop'
        const good = { host: 'imap.gmail.com', port: 993, username: 'me@gmail.com', password: PW }
        const okPort = () => {
            const close = vi.fn(async () => {})
            const open = vi.fn(async () => ({ close }))
            return { port: { open } as unknown as MailboxPort, open, close }
        }
        let prevKey: string | undefined
        beforeEach(() => { prevKey = process.env.MAIL_SECRET_KEY; process.env.MAIL_SECRET_KEY = KEY })
        afterEach(() => { if (prevKey === undefined) delete process.env.MAIL_SECRET_KEY; else process.env.MAIL_SECRET_KEY = prevKey })

        it('fremder Host → 400, nichts geöffnet, nichts gespeichert', async () => {
            const { port, open } = okPort()
            const { call, store } = setup({ port })
            const r = await call('connect', { ...good, host: 'imap.web.de' })
            expect(r.status).toBe(400)
            expect(open).not.toHaveBeenCalled()
            expect(store.connections.size).toBe(0)
        })

        it.each([
            ['Port 143', { port: 143 }],
            ['Port als Text', { port: '993' }],
            ['Benutzername fehlt', { username: '' }],
            ['Passwort fehlt', { password: undefined }],
            ['Passwort kein Text', { password: 5 }],
        ])('%s → 400', async (_n, over) => {
            const { port } = okPort()
            const { call, store } = setup({ port })
            expect((await call('connect', { ...good, ...over })).status).toBe(400)
            expect(store.connections.size).toBe(0)
        })

        it('Body fehlt → 400', async () => {
            const { call } = setup()
            expect((await call('connect', null)).status).toBe(400)
        })

        it('gültig: Anmeldung geprüft, geschlossen, verschlüsselt gespeichert, Klartext nirgends', async () => {
            const { port, open, close } = okPort()
            const { call, store } = setup({ port })
            const spies = (['log', 'error', 'warn', 'info'] as const).map(k => vi.spyOn(console, k).mockImplementation(() => {}))
            const r = await call('connect', good)
            expect(r.status).toBe(200)
            expect(r.json).toEqual({ ok: true })
            expect(open).toHaveBeenCalledWith(good)
            expect(close).toHaveBeenCalledTimes(1)
            const saved = store.connections.get(UID)!
            expect(saved).toMatchObject({ userId: UID, host: 'imap.gmail.com', port: 993, username: 'me@gmail.com', enabled: true })
            expect(saved.passwordEnc).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/)
            expect(decryptSecret(saved.passwordEnc)).toBe(PW)
            expect(JSON.stringify(saved)).not.toContain(PW)
            expect(JSON.stringify(r.json)).not.toContain(PW)
            expect(JSON.stringify(spies.map(s => s.mock.calls))).not.toContain(PW)
            spies.forEach(s => s.mockRestore())
        })

        it('Anmeldung scheitert → 502 mailbox_auth, nichts gespeichert, Passwort nicht im Log', async () => {
            const { call, store } = setup()
            const spies = (['log', 'error', 'warn', 'info'] as const).map(k => vi.spyOn(console, k).mockImplementation(() => {}))
            const r = await call('connect', good)
            expect(r.status).toBe(502)
            expect(r.json).toMatchObject({ ok: false, kind: 'mailbox_auth' })
            expect(store.connections.size).toBe(0)
            expect(JSON.stringify(spies.map(s => s.mock.calls))).not.toContain(PW)
            spies.forEach(s => s.mockRestore())
        })

        it('anderer Verbindungsfehler → 500 failed, nichts gespeichert, kein Fehlertext', async () => {
            const port = { open: vi.fn(async () => { throw new Error(`timeout ${PW}`) }) } as unknown as MailboxPort
            const { call, store } = setup({ port })
            const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
            const r = await call('connect', good)
            expect(r.status).toBe(500)
            expect(store.connections.size).toBe(0)
            expect(JSON.stringify(spy.mock.calls)).not.toContain(PW)
            spy.mockRestore()
        })
    })

    it('Store-Fehler → 500 failed ohne Fehlertext', async () => {
        const { call, store } = setup()
        store.listOpen = async () => { throw new Error('db passwort=xyz') }
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const r = await call('open')
        expect(r.status).toBe(500)
        expect(JSON.stringify(r.json)).not.toContain('xyz')
        expect(JSON.stringify(spy.mock.calls)).not.toContain('xyz')
        spy.mockRestore()
    })
})
