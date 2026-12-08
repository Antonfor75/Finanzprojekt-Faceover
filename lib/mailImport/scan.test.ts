import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptSecret } from '@/utils/mailImport/crypto'
import { createFakeStore } from './fakeStore'
import { HEADER_BATCH, SCAN_BUDGET_MS, SCAN_COOLDOWN_MS, scanMailbox, startOfYearBerlin } from './scan'
import {
    MailboxAuthError, MailboxStructureError,
    type FolderBatch, type HeaderInfo, type MailboxPort, type ScanFolder,
} from './types'

const USER = 'user-1'
const NOW = new Date('2026-12-04T10:00:00Z').getTime()

function header(uid: number, over: Partial<HeaderInfo> = {}): HeaderInfo {
    return {
        uid, messageId: `<m${uid}@x>`, fromAddress: 'shop@example.de', fromName: null,
        subject: 'Hallo', receivedAt: new Date('2026-11-01T00:00:00Z'), hasPdf: false, ...over,
    }
}

type FolderFake = { role: 'all' | 'junk'; uidValidity: string; headers: HeaderInfo[] }

function makePort(folders: Record<string, FolderFake>, opts: { openError?: Error; readError?: { folder: string; afterCalls: number } } = {}) {
    const calls: { folder: string; afterUid: number | null; since: Date; limit: number }[] = []
    const close = vi.fn(async () => {})
    const open = vi.fn(async () => {
        if (opts.openError) throw opts.openError
        return {
            async listScanFolders(): Promise<ScanFolder[]> {
                return Object.entries(folders).map(([path, f]) => ({ path, role: f.role }))
            },
            async readHeaders(folder: string, o: { afterUid: number | null; since: Date; limit: number }): Promise<FolderBatch> {
                calls.push({ folder, ...o })
                if (opts.readError && opts.readError.folder === folder
                    && calls.filter(c => c.folder === folder).length > opts.readError.afterCalls) {
                    throw new Error('IMAP kaputt: geheim@example.de')
                }
                const f = folders[folder]
                const hs = f.headers.filter(h => o.afterUid === null || h.uid > o.afterUid).slice(0, o.limit)
                return { uidValidity: f.uidValidity, headers: hs, highestUid: hs.length ? hs[hs.length - 1].uid : (o.afterUid ?? 0) }
            },
            async readSource() { return null },
            close,
        }
    })
    const port: MailboxPort = { open }
    return { port, calls, close, open }
}

async function setup(lastScanAt: Date | null = null) {
    process.env.MAIL_SECRET_KEY = 'a'.repeat(64)
    const store = createFakeStore()
    await store.saveConnection({
        userId: USER, host: 'imap.gmail.com', port: 993, username: 'u@gmail.com',
        passwordEnc: encryptSecret('pw'), enabled: true,
    })
    if (lastScanAt) await store.markScan(USER, lastScanAt, null)
    store.scans.length = 0
    return store
}

describe('startOfYearBerlin', () => {
    it('liefert den 1. Januar 00:00 Berliner Zeit', () => {
        expect(startOfYearBerlin(new Date('2026-12-04T10:00:00Z')).toISOString()).toBe('2025-12-31T23:00:00.000Z')
    })
    it('nutzt das Berliner Jahr um Silvester', () => {
        expect(startOfYearBerlin(new Date('2026-12-31T23:30:00Z')).toISOString()).toBe('2026-12-31T23:00:00.000Z')
    })
})

describe('scanMailbox', () => {
    beforeEach(() => { process.env.MAIL_SECRET_KEY = 'a'.repeat(64) })

    it('erster Scan: Jahresanfang, Wasserstand je Ordner', async () => {
        const store = await setup()
        const { port, calls } = makePort({
            All: { role: 'all', uidValidity: '5', headers: [header(1), header(7)] },
            Junk: { role: 'junk', uidValidity: '9', headers: [header(3)] },
        })
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toEqual({ ok: true, skipped: false, newMarkers: 0, done: true })
        expect(calls[0].afterUid).toBeNull()
        expect(calls[0].since.toISOString()).toBe(startOfYearBerlin(new Date(NOW)).toISOString())
        expect(await store.getState(USER, 'All')).toEqual({ uidValidity: '5', lastUid: 7 })
        expect(await store.getState(USER, 'Junk')).toEqual({ uidValidity: '9', lastUid: 3 })
        expect(store.scans.at(-1)?.error).toBeNull()
    })

    it('legt nur Kandidaten an, Newsletter nirgends', async () => {
        const store = await setup()
        const { port } = makePort({
            All: {
                role: 'all', uidValidity: '5', headers: [
                    header(1, { subject: 'Ihre Rechnung 123' }),
                    header(2, { subject: 'Newsletter Angebote', fromAddress: 'news@spam.de' }),
                    header(3, { fromAddress: 'fremd@firma.de', hasPdf: true }),
                ],
            },
        })
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toMatchObject({ ok: true, newMarkers: 2 })
        expect(store.markers.map(m => [m.uid, m.matchedRule])).toEqual([[1, 'betreff'], [3, 'pdf']])
        expect(JSON.stringify(store.markers)).not.toContain('Newsletter')
        expect(store.markers[0]).toMatchObject({ folder: 'All', uidValidity: '5', userId: USER })
    })

    it('gleiche Message-ID in zwei Ordnern ergibt einen Merker', async () => {
        const store = await setup()
        const h = header(1, { subject: 'Rechnung', messageId: '<same@x>' })
        const { port } = makePort({
            All: { role: 'all', uidValidity: '5', headers: [h] },
            Junk: { role: 'junk', uidValidity: '9', headers: [{ ...h, uid: 4 }] },
        })
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toMatchObject({ ok: true, newMarkers: 1 })
        expect(store.markers).toHaveLength(1)
    })

    it('gm:-ID ohne Message-ID, zweimal gescannt, ergibt einen Merker', async () => {
        const store = await setup()
        const { port } = makePort({
            All: { role: 'all', uidValidity: '5', headers: [header(1789, { messageId: 'gm:1789', subject: 'Rechnung' })] },
        })
        await scanMailbox(USER, { store, port, now: () => NOW })
        store.states.clear()
        const r2 = await scanMailbox(USER, { store, port, now: () => NOW, force: true })
        expect(r2).toMatchObject({ ok: true, newMarkers: 0 })
        expect(store.markers).toHaveLength(1)
        expect(store.markers[0].messageId).toBe('gm:1789')
    })

    it('geänderte UIDVALIDITY: Neustart mit lastScanAt minus 7 Tage', async () => {
        const last = new Date('2026-12-01T00:00:00Z')
        const store = await setup(last)
        await store.setState(USER, 'All', '5', 40)
        const { port, calls } = makePort({
            All: { role: 'all', uidValidity: '6', headers: [header(2), header(3)] },
        })
        await scanMailbox(USER, { store, port, now: () => NOW })
        expect(calls).toHaveLength(2)
        expect(calls[0].afterUid).toBe(40)
        expect(calls[1].afterUid).toBeNull()
        expect(calls[1].since.toISOString()).toBe(new Date(last.getTime() - 7 * 86_400_000).toISOString())
        expect(await store.getState(USER, 'All')).toEqual({ uidValidity: '6', lastUid: 3 })
    })

    it('geänderte UIDVALIDITY bei mehr als einem Stapel: kein erneutes Zurücksetzen', async () => {
        const store = await setup(new Date('2026-12-01T00:00:00Z'))
        await store.setState(USER, 'All', '5', 400)
        const hs = Array.from({ length: HEADER_BATCH + 5 }, (_, i) => header(i + 1))
        const { port, calls } = makePort({ All: { role: 'all', uidValidity: '6', headers: hs } })
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toMatchObject({ ok: true, done: true })
        expect(calls.map(c => c.afterUid)).toEqual([400, null, HEADER_BATCH])
    })

    it('gleiche UIDVALIDITY: nur Neues nach dem Wasserstand', async () => {
        const store = await setup(new Date('2026-12-01T00:00:00Z'))
        await store.setState(USER, 'All', '5', 1)
        const { port, calls } = makePort({
            All: { role: 'all', uidValidity: '5', headers: [header(1), header(2, { subject: 'Rechnung' })] },
        })
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(calls).toHaveLength(1)
        expect(calls[0].afterUid).toBe(1)
        expect(r).toMatchObject({ newMarkers: 1 })
    })

    it('Zeitbudget: done false, Wasserstand gespeichert, zweiter Ordner unberührt', async () => {
        const store = await setup()
        let t = NOW
        const base = makePort({
            All: { role: 'all', uidValidity: '5', headers: [header(1), header(2)] },
            Junk: { role: 'junk', uidValidity: '9', headers: [header(3)] },
        })
        const port: MailboxPort = {
            async open(c) {
                const s = await base.port.open(c)
                return { ...s, async readHeaders(f, o) { const b = await s.readHeaders(f, o); t += SCAN_BUDGET_MS + 1; return b } }
            },
        }
        const r = await scanMailbox(USER, { store, port, now: () => t })
        expect(r).toMatchObject({ ok: true, done: false })
        expect(await store.getState(USER, 'All')).toEqual({ uidValidity: '5', lastUid: 2 })
        expect(await store.getState(USER, 'Junk')).toBeNull()
        expect(base.calls.map(c => c.folder)).toEqual(['All'])
        expect(base.close).toHaveBeenCalled()
        expect(store.scans).toHaveLength(0)
    })

    it('mehrere Stapel je Ordner bis alles gelesen ist', async () => {
        const store = await setup()
        const hs = Array.from({ length: HEADER_BATCH + 5 }, (_, i) => header(i + 1))
        const { port, calls } = makePort({ All: { role: 'all', uidValidity: '5', headers: hs } })
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toMatchObject({ ok: true, done: true })
        expect(calls.map(c => c.afterUid)).toEqual([null, HEADER_BATCH])
        expect((await store.getState(USER, 'All'))?.lastUid).toBe(HEADER_BATCH + 5)
    })

    it('Sperre: kürzlich gescannt wird übersprungen, force scannt trotzdem', async () => {
        const store = await setup(new Date(NOW - 5 * 60_000))
        const { port, open } = makePort({ All: { role: 'all', uidValidity: '5', headers: [] } })
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toMatchObject({ ok: true, skipped: true, newMarkers: 0 })
        expect(open).not.toHaveBeenCalled()
        const r2 = await scanMailbox(USER, { store, port, now: () => NOW, force: true })
        expect(r2).toMatchObject({ ok: true, skipped: false })
        expect(open).toHaveBeenCalledTimes(1)
        expect(SCAN_COOLDOWN_MS).toBe(600_000)
    })

    it('Fehler setzt last_scan_at nicht: sofortiger Scan nach Neu-Verbinden wird nicht von der Sperre übersprungen', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const before = new Date(NOW - 60 * 60_000)
        const store = await setup(before)
        const bad = makePort({}, { openError: new MailboxAuthError('x') })
        expect(await scanMailbox(USER, { store, port: bad.port, now: () => NOW })).toEqual({ ok: false, kind: 'mailbox_auth' })
        expect(store.connections.get(USER)?.lastScanAt).toEqual(before)
        const good = makePort({})
        const r = await scanMailbox(USER, { store, port: good.port, now: () => NOW + 60_000 })
        expect(r).toMatchObject({ ok: true, skipped: false })
        expect(good.open).toHaveBeenCalledTimes(1)
    })

    it('Fehler lässt last_scan_at auch nach abgelaufener Sperre unverändert (Rewind-Anker driftet nicht)', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const before = new Date(NOW - 11 * 60_000)
        const store = await setup(before)
        const bad = makePort({}, { openError: new MailboxAuthError('x') })
        await scanMailbox(USER, { store, port: bad.port, now: () => NOW })
        expect(store.connections.get(USER)?.lastScanAt).toEqual(before)
    })

    it('Auth-Fehler: mailbox_auth, fester Text, keine Fehlermeldung im Log', async () => {
        const store = await setup()
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { port } = makePort({}, { openError: new MailboxAuthError('Invalid credentials u@gmail.com pw') })
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toEqual({ ok: false, kind: 'mailbox_auth' })
        expect(store.scans.at(-1)?.error).toBe('Anmeldung am Postfach fehlgeschlagen')
        expect(JSON.stringify(spy.mock.calls)).not.toContain('u@gmail.com')
        spy.mockRestore()
    })

    it('fehlender \\All-Ordner: failed mit festem Text', async () => {
        const store = await setup()
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { port, close } = makePort({})
        const open = port.open
        port.open = async c => {
            const s = await open(c)
            return { ...s, async listScanFolders() { throw new MailboxStructureError('no all') } }
        }
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toEqual({ ok: false, kind: 'failed' })
        expect(store.scans.at(-1)?.error).toBe('Gmail-Ordner „Alle Nachrichten“ nicht gefunden')
        expect(close).toHaveBeenCalled()
        spy.mockRestore()
    })

    it('Fehler mitten im Ordner: bisheriger Wasserstand bleibt, failed, close', async () => {
        const store = await setup()
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const hs = Array.from({ length: HEADER_BATCH + 5 }, (_, i) => header(i + 1, { subject: 'Rechnung' }))
        const { port, close } = makePort(
            { All: { role: 'all', uidValidity: '5', headers: hs } },
            { readError: { folder: 'All', afterCalls: 1 } },
        )
        const r = await scanMailbox(USER, { store, port, now: () => NOW })
        expect(r).toEqual({ ok: false, kind: 'failed' })
        expect(await store.getState(USER, 'All')).toEqual({ uidValidity: '5', lastUid: HEADER_BATCH })
        expect(store.markers).toHaveLength(HEADER_BATCH)
        expect(store.scans.at(-1)?.error).toBe('Postfach-Scan fehlgeschlagen')
        expect(JSON.stringify(spy.mock.calls)).not.toContain('geheim@example.de')
        expect(close).toHaveBeenCalled()
        spy.mockRestore()
    })

    it('ohne Verbindung oder deaktiviert: not_connected', async () => {
        const store = createFakeStore()
        const { port } = makePort({})
        expect(await scanMailbox(USER, { store, port })).toEqual({ ok: false, kind: 'not_connected' })
        const s2 = await setup()
        const c = (await s2.getConnection(USER))!
        await s2.saveConnection({ ...c, enabled: false })
        expect(await scanMailbox(USER, { store: s2, port })).toEqual({ ok: false, kind: 'not_connected' })
    })

    it('Startbelegung: ohne Absender werden die Startabsender geschrieben und genutzt', async () => {
        const store = await setup()
        const { port } = makePort({
            All: { role: 'all', uidValidity: '5', headers: [header(1, { fromAddress: 'x@paypal.de' })] },
        })
        const r = await scanMailbox(USER, {
            store, port, now: () => NOW, startSenders: [{ pattern: '@paypal.de', label: 'PayPal' }],
        })
        expect(store.senders).toEqual([{ userId: USER, pattern: '@paypal.de', label: 'PayPal', source: 'start' }])
        expect(store.markers[0].matchedRule).toBe('absender')
        expect(r).toMatchObject({ newMarkers: 1 })
    })

    it('Startbelegung wird nicht erneut geschrieben, wenn der Nutzer schon Absender hat', async () => {
        const store = await setup()
        await store.addSender(USER, '@eigen.de', null, 'nutzer')
        const { port } = makePort({ All: { role: 'all', uidValidity: '5', headers: [] } })
        await scanMailbox(USER, { store, port, now: () => NOW, startSenders: [{ pattern: '@paypal.de', label: 'PayPal' }] })
        expect(store.senders).toHaveLength(1)
    })

    it('close wird auch nach einem Fehler aufgerufen', async () => {
        const store = await setup()
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { port, close } = makePort(
            { All: { role: 'all', uidValidity: '5', headers: [header(1)] } },
            { readError: { folder: 'All', afterCalls: 0 } },
        )
        await scanMailbox(USER, { store, port, now: () => NOW })
        expect(close).toHaveBeenCalledTimes(1)
        spy.mockRestore()
    })
})
