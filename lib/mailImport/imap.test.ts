import { describe, expect, it } from 'vitest'
import { createImapPort, type ImapClientLike } from './imap'
import { MailboxAuthError, MailboxStructureError, type MailCredentials } from './types'

const creds: MailCredentials = { host: 'imap.gmail.com', port: 993, username: 'me@gmail.com', password: 'geheim-pw-123' }

type Msg = Record<string, unknown>
type Fake = ImapClientLike & { calls: { name: string; args: unknown[] }[] }

function makeFake(opts: {
    folders?: { path: string; specialUse?: string }[]
    uidValidity?: bigint
    searchResult?: number[] | false
    messages?: Msg[]
    sources?: Record<string, Buffer>
    connectError?: unknown
} = {}): Fake {
    const calls: Fake['calls'] = []
    const rec = (name: string, ...args: unknown[]) => { calls.push({ name, args }) }
    const fake = {
        calls,
        mailbox: { uidValidity: opts.uidValidity ?? BigInt(777) },
        async connect() { rec('connect'); if (opts.connectError) throw opts.connectError },
        async logout() { rec('logout') },
        async list() { rec('list'); return opts.folders ?? [] },
        async getMailboxLock(path: string, o?: { readOnly?: boolean }) {
            rec('getMailboxLock', path, o)
            return { release: () => rec('release') }
        },
        async search(q: unknown, o?: unknown) { rec('search', q, o); return opts.searchResult ?? [] },
        async *fetch(range: unknown, q: unknown, o?: unknown) {
            rec('fetch', range, q, o)
            for (const m of opts.messages ?? []) yield m
        },
        async fetchOne(seq: string, q: unknown, o?: unknown) {
            rec('fetchOne', seq, q, o)
            const s = opts.sources?.[seq]
            return s ? { uid: Number(seq), source: s } : false
        },
    }
    return fake as unknown as Fake
}

const open = async (fake: Fake) => createImapPort(() => fake).open(creds)

const folders = [
    { path: 'INBOX' },
    { path: '[Gmail]/Gesendet', specialUse: '\\Sent' },
    { path: '[Gmail]/Spam', specialUse: '\\Junk' },
    { path: '[Gmail]/Alle Nachrichten', specialUse: '\\All' },
]

const msg = (uid: number, extra: Msg = {}): Msg => ({
    uid,
    emailId: String(1000 + uid),
    internalDate: new Date('2026-03-01T10:00:00Z'),
    envelope: {
        messageId: `<m${uid}@x>`, subject: 'Rechnung',
        from: [{ name: 'Shop', address: ' Billing@Shop.DE ' }],
    },
    bodyStructure: { type: 'multipart/mixed', childNodes: [{ type: 'application/pdf' }] },
    ...extra,
})

describe('listScanFolders', () => {
    it('wählt nur \\All und \\Junk über Special-Use', async () => {
        const s = await open(makeFake({ folders }))
        expect(await s.listScanFolders()).toEqual([
            { path: '[Gmail]/Alle Nachrichten', role: 'all' },
            { path: '[Gmail]/Spam', role: 'junk' },
        ])
    })
    it('ohne \\All: MailboxStructureError', async () => {
        const s = await open(makeFake({ folders: [{ path: 'INBOX' }] }))
        await expect(s.listScanFolders()).rejects.toBeInstanceOf(MailboxStructureError)
    })
})

describe('readHeaders', () => {
    it('sperrt readOnly, sucht n:*, filtert Rückläufer, sortiert, begrenzt, uidValidity als String', async () => {
        const fake = makeFake({
            searchResult: [12, 10, 11, 13],
            messages: [msg(11), msg(12)],
        })
        const s = await open(fake)
        const batch = await s.readHeaders('F', { afterUid: 10, since: new Date(), limit: 2 })
        expect(fake.calls.find(c => c.name === 'search')!.args[0]).toEqual({ uid: '11:*' })
        expect(fake.calls.find(c => c.name === 'fetch')!.args[0]).toBe('11,12')
        expect(batch.headers.map(h => h.uid)).toEqual([11, 12])
        expect(batch.highestUid).toBe(12)
        expect(batch.uidValidity).toBe('777')
        for (const c of fake.calls.filter(c => c.name === 'getMailboxLock')) {
            expect(c.args[1]).toEqual({ readOnly: true })
        }
        expect(fake.calls.some(c => c.name === 'release')).toBe(true)
    })
    it('ohne afterUid: Suche seit `since`', async () => {
        const since = new Date('2026-01-01T00:00:00Z')
        const fake = makeFake({ searchResult: [] })
        const s = await open(fake)
        const batch = await s.readHeaders('F', { afterUid: null, since, limit: 5 })
        expect(fake.calls.find(c => c.name === 'search')!.args[0]).toEqual({ since })
        expect(batch).toEqual({ uidValidity: '777', headers: [], highestUid: 0 })
    })
    it('Message-ID-Ersatz: gm:<emailId>, sonst uid:<validity>:<uid>', async () => {
        const noId = (uid: number, extra: Msg) => msg(uid, { envelope: { subject: 'x', from: [{ address: 'a@b.de' }] }, ...extra })
        const fake = makeFake({
            searchResult: [1, 2],
            messages: [noId(1, { emailId: '1789' }), noId(2, { emailId: undefined })],
        })
        const s = await open(fake)
        const b = await s.readHeaders('F', { afterUid: null, since: new Date(), limit: 10 })
        expect(b.headers.map(h => h.messageId)).toEqual(['gm:1789', 'uid:777:2'])
    })
    it('normalisiert Absender, liest Name, hasPdf aus bodyStructure', async () => {
        const fake = makeFake({ searchResult: [1, 2], messages: [msg(1), msg(2, { bodyStructure: { type: 'text/plain' } })] })
        const s = await open(fake)
        const b = await s.readHeaders('F', { afterUid: null, since: new Date(), limit: 10 })
        expect(b.headers[0]).toMatchObject({
            uid: 1, messageId: '<m1@x>', fromAddress: 'billing@shop.de', fromName: 'Shop',
            subject: 'Rechnung', hasPdf: true,
        })
        expect(b.headers[0].receivedAt).toEqual(new Date('2026-03-01T10:00:00Z'))
        expect(b.headers[1].hasPdf).toBe(false)
    })
})

describe('readSource', () => {
    it('passende uidValidity: fetchOne per UID', async () => {
        const fake = makeFake({ sources: { '5': Buffer.from('raw') } })
        const s = await open(fake)
        const r = await s.readSource('F', { uid: 5, uidValidity: '777', messageId: '<a@b>' })
        expect(r?.toString()).toBe('raw')
        expect(fake.calls.find(c => c.name === 'fetchOne')!.args).toEqual(['5', { source: true }, { uid: true }])
        expect(fake.calls.some(c => c.name === 'search')).toBe(false)
        expect(fake.calls.find(c => c.name === 'getMailboxLock')!.args[1]).toEqual({ readOnly: true })
    })
    it('abweichende uidValidity: Suche über Message-ID, dann fetchOne des Treffers', async () => {
        const fake = makeFake({ searchResult: [9], sources: { '9': Buffer.from('neu') } })
        const s = await open(fake)
        const r = await s.readSource('F', { uid: 5, uidValidity: '1', messageId: '<a@b>' })
        expect(r?.toString()).toBe('neu')
        expect(fake.calls.find(c => c.name === 'search')!.args[0]).toEqual({ header: { 'message-id': '<a@b>' } })
        expect(fake.calls.find(c => c.name === 'fetchOne')!.args[0]).toBe('9')
    })
    it('abweichende uidValidity + gm:-ID: Suche über emailId, dann fetchOne des Treffers', async () => {
        const fake = makeFake({ searchResult: [9], sources: { '9': Buffer.from('gm') } })
        const s = await open(fake)
        const r = await s.readSource('F', { uid: 5, uidValidity: '1', messageId: 'gm:1789' })
        expect(r?.toString()).toBe('gm')
        expect(fake.calls.find(c => c.name === 'search')!.args[0]).toEqual({ emailId: '1789' })
        expect(fake.calls.find(c => c.name === 'fetchOne')!.args[0]).toBe('9')
    })
    it('abweichende uidValidity + uid:-ID: null ohne Suche', async () => {
        const fake = makeFake({ searchResult: [9] })
        const s = await open(fake)
        expect(await s.readSource('F', { uid: 5, uidValidity: '1', messageId: 'uid:1:5' })).toBeNull()
        expect(fake.calls.some(c => c.name === 'search')).toBe(false)
    })
    it('kein Treffer: null', async () => {
        const fake = makeFake({ searchResult: [] })
        const s = await open(fake)
        expect(await s.readSource('F', { uid: 5, uidValidity: '1', messageId: '<a@b>' })).toBeNull()
    })
})

describe('open', () => {
    it('authenticationFailed: MailboxAuthError ohne Passwort in der Meldung', async () => {
        const err = Object.assign(new Error(`Login failed for ${creds.username} ${creds.password}`), { authenticationFailed: true })
        const p = createImapPort(() => makeFake({ connectError: err })).open(creds)
        await expect(p).rejects.toBeInstanceOf(MailboxAuthError)
        await p.catch((e: Error) => {
            expect(e.message).not.toContain(creds.password)
            expect(e.message).not.toContain(creds.username)
        })
    })
    it('andere Verbindungsfehler laufen durch', async () => {
        const p = createImapPort(() => makeFake({ connectError: new Error('ETIMEDOUT') })).open(creds)
        await expect(p).rejects.not.toBeInstanceOf(MailboxAuthError)
    })
})

describe('close', () => {
    it('meldet sich ab', async () => {
        const fake = makeFake()
        const s = await open(fake)
        await s.close()
        expect(fake.calls.some(c => c.name === 'logout')).toBe(true)
    })
})
