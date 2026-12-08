import { readFileSync } from 'fs'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptSecret } from '@/utils/mailImport/crypto'
import { createFakeStore } from './fakeStore'
import { fetchMail, htmlToText, MAX_ATTACHMENT_BASE64, MAX_TEXT_CHARS, parseMailSource } from './fetchMail'
import { MailboxAuthError, type MailboxPort } from './types'

const USER = 'user-1'
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name))

describe('parseMailSource', () => {
    it('reine HTML-Mail ergibt lesbaren Text ohne Tags', async () => {
        const r = await parseMailSource(fixture('nur-html.eml'))
        expect(r.text).toContain('Gesamtbetrag')
        expect(r.text).toContain('56,78 EUR')
        expect(r.text).not.toMatch(/[<>]/)
        expect(r.text).toMatch(/Hallo,\s*\n+\s*Gesamtbetrag/)
    })

    it('nur Text bleibt Text', async () => {
        const r = await parseMailSource(fixture('nur-text.eml'))
        expect(r.text).toContain('12,34 EUR')
        expect(r.attachments).toEqual([])
    })

    it('bei Text und HTML wird der Textteil genommen', async () => {
        const r = await parseMailSource(fixture('text-und-html.eml'))
        expect(r.text).toContain('TEXTTEIL')
        expect(r.text).not.toContain('HTMLTEIL')
    })

    it('PDF-Anhang kommt als Base64 mit', async () => {
        const r = await parseMailSource(fixture('mit-pdf.eml'))
        expect(r.attachments).toHaveLength(1)
        expect(r.attachments[0].mimeType).toBe('application/pdf')
        expect(r.attachments[0].filename).toBe('rechnung.pdf')
        expect(Buffer.from(r.attachments[0].base64, 'base64').toString('latin1').startsWith('%PDF')).toBe(true)
        expect(r.droppedAttachments).toEqual([])
    })

    it('.exe-Anhang landet nur als Name in droppedAttachments', async () => {
        const r = await parseMailSource(fixture('mit-exe.eml'))
        expect(r.attachments).toEqual([])
        expect(r.droppedAttachments).toEqual(['setup.exe'])
    })

    it('Mail ohne Message-ID lässt sich zerlegen', async () => {
        const r = await parseMailSource(fixture('ohne-message-id.eml'))
        expect(r.text).toContain('Keine Message-ID')
    })
})

describe('Textgrenze', () => {
    const plain = (body: string) =>
        Buffer.from(['From: a@example.org', 'Subject: x', 'MIME-Version: 1.0', 'Content-Type: text/plain', '', body].join('\r\n'))
    const line = 'x'.repeat(99) + '\r\n'

    it('kappt zu langen Text auf MAX_TEXT_CHARS und setzt textTruncated', async () => {
        expect(MAX_TEXT_CHARS).toBe(200_000)
        const r = await parseMailSource(plain(line.repeat(3000))) // ca. 300k Zeichen
        expect(r.text.length).toBe(MAX_TEXT_CHARS)
        expect(r.textTruncated).toBe(true)
    })

    it('kurzer Text bleibt unverändert, ohne Flag', async () => {
        const r = await parseMailSource(plain('kurz'))
        expect(r.text).toBe('kurz')
        expect(r.textTruncated).toBeUndefined()
    })
})

describe('htmlToText', () => {
    it('ungültige numerische Entities lösen keinen RangeError aus', () => {
        expect(htmlToText('<p>a &#99999999; b &#x110000; c &#65;</p>')).toBe('a &#99999999; b &#x110000; c A')
    })
})

describe('fetchMail', () => {
    beforeEach(() => { process.env.MAIL_SECRET_KEY = 'a'.repeat(64) })
    afterEach(() => { vi.restoreAllMocks() })

    async function setup(source: Buffer | null | Error, opts: { enabled?: boolean; openError?: Error; connected?: boolean } = {}) {
        const store = createFakeStore()
        if (opts.connected !== false) {
            await store.saveConnection({
                userId: USER, host: 'imap.gmail.com', port: 993, username: 'x@gmail.com',
                passwordEnc: encryptSecret('pw'), enabled: opts.enabled ?? true,
            })
        }
        await store.upsertMarker({
            userId: USER, messageId: '<att-1@shop.example>', folder: 'Alle', uid: 7, uidValidity: '1',
            fromAddress: 'rechnung@shop.example', fromName: 'Muster Shop', subject: 'Geheimer Betreff XYZ',
            receivedAt: new Date('2026-11-02T09:00:00Z'), hasPdf: true, matchedRule: 'pdf',
        })
        const readSource = vi.fn(async () => {
            if (source instanceof Error) throw source
            return source
        })
        const close = vi.fn(async () => {})
        const open = vi.fn(async () => {
            if (opts.openError) throw opts.openError
            return {
                listScanFolders: async () => [], readHeaders: async () => { throw new Error('nicht benötigt') },
                readSource, close,
            }
        })
        const port: MailboxPort = { open }
        return { store, port, open, readSource, close, id: store.markers[0].id }
    }

    it('liefert Payload mit Merker-Daten und liest im Ordner des Merkers', async () => {
        const s = await setup(fixture('mit-pdf.eml'))
        const r = await fetchMail(USER, s.id, s)
        expect(r.ok).toBe(true)
        if (!r.ok) return
        expect(r.payload).toMatchObject({
            id: s.id, messageId: '<att-1@shop.example>', fromAddress: 'rechnung@shop.example',
            fromName: 'Muster Shop', subject: 'Geheimer Betreff XYZ', receivedAt: '2026-11-02T09:00:00.000Z',
        })
        expect(r.payload.attachments).toHaveLength(1)
        expect(s.readSource).toHaveBeenCalledWith('Alle', { uid: 7, uidValidity: '1', messageId: '<att-1@shop.example>' })
        expect(s.close).toHaveBeenCalled()
    })

    it('zu große Anhänge: too_large, Status zu_gross, kein Payload', async () => {
        const big = Buffer.alloc(3_100_000, 1) // Base64 > 4_000_000
        const eml = Buffer.concat([
            Buffer.from('From: a@example.org\r\nSubject: x\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhi\r\n--b\r\nContent-Type: application/pdf; name="g.pdf"\r\nContent-Disposition: attachment; filename="g.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n'),
            Buffer.from(big.toString('base64')), Buffer.from('\r\n--b--\r\n'),
        ])
        expect(Math.ceil(big.length / 3) * 4).toBeGreaterThan(MAX_ATTACHMENT_BASE64)
        const s = await setup(eml)
        const r = await fetchMail(USER, s.id, s)
        expect(r).toEqual({ ok: false, kind: 'too_large' })
        expect(s.store.markers[0].status).toBe('zu_gross')
    })

    it('Text und Anhänge zusammen über 4_000_000 Zeichen: too_large', async () => {
        const big = Buffer.alloc(2_880_000, 1) // Base64 3_840_000, allein noch erlaubt
        const text = ('x'.repeat(99) + '\r\n').repeat(2500) // gekappt auf 200_000
        const head = [
            'From: a@example.org', 'Subject: x', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"', '',
            '--b', 'Content-Type: text/plain', '', text, '--b', 'Content-Type: application/pdf; name="g.pdf"',
            'Content-Disposition: attachment; filename="g.pdf"', 'Content-Transfer-Encoding: base64', '', '',
        ].join('\r\n')
        const eml = Buffer.concat([Buffer.from(head), Buffer.from(big.toString('base64')), Buffer.from('\r\n--b--\r\n')])
        const s = await setup(eml)
        expect(await fetchMail(USER, s.id, s)).toEqual({ ok: false, kind: 'too_large' })
        expect(s.store.markers[0].status).toBe('zu_gross')
    })

    it('verworfene Anhänge zählen nicht zur Größe', async () => {
        const big = Buffer.alloc(3_100_000, 1)
        const eml = Buffer.concat([
            Buffer.from('From: a@example.org\r\nSubject: x\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhi\r\n--b\r\nContent-Type: application/octet-stream; name="g.exe"\r\nContent-Disposition: attachment; filename="g.exe"\r\nContent-Transfer-Encoding: base64\r\n\r\n'),
            Buffer.from(big.toString('base64')), Buffer.from('\r\n--b--\r\n'),
        ])
        const s = await setup(eml)
        const r = await fetchMail(USER, s.id, s)
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.payload.droppedAttachments).toEqual(['g.exe'])
    })

    it('nicht mehr im Postfach: not_found und Status nicht_gefunden', async () => {
        const s = await setup(null)
        expect(await fetchMail(USER, s.id, s)).toEqual({ ok: false, kind: 'not_found' })
        expect(s.store.markers[0].status).toBe('nicht_gefunden')
    })

    it('fremder oder unbekannter Merker: not_found, Postfach bleibt zu', async () => {
        const s = await setup(fixture('nur-text.eml'))
        expect(await fetchMail('anderer', s.id, s)).toEqual({ ok: false, kind: 'not_found' })
        expect(await fetchMail(USER, 'gibt-es-nicht', s)).toEqual({ ok: false, kind: 'not_found' })
        expect(s.open).not.toHaveBeenCalled()
    })

    it('abgeschlossener Merker ist weiter abrufbar', async () => {
        const s = await setup(fixture('nur-text.eml'))
        await s.store.setStatus(USER, s.id, 'abgeschlossen')
        const r = await fetchMail(USER, s.id, s)
        expect(r.ok).toBe(true)
        expect(s.store.markers[0].status).toBe('abgeschlossen')
    })

    it('keine Verbindung oder deaktiviert: not_connected', async () => {
        const a = await setup(fixture('nur-text.eml'), { connected: false })
        expect(await fetchMail(USER, a.id, a)).toEqual({ ok: false, kind: 'not_connected' })
        const b = await setup(fixture('nur-text.eml'), { enabled: false })
        expect(await fetchMail(USER, b.id, b)).toEqual({ ok: false, kind: 'not_connected' })
        expect(b.open).not.toHaveBeenCalled()
    })

    it('Anmeldefehler: mailbox_auth, Merker unverändert, keine Versuchszählung', async () => {
        const s = await setup(null, { openError: new MailboxAuthError('Login geheim@gmail.com') })
        vi.spyOn(console, 'error').mockImplementation(() => {})
        expect(await fetchMail(USER, s.id, s)).toEqual({ ok: false, kind: 'mailbox_auth' })
        expect(s.store.markers[0].status).toBe('offen')
        expect(s.store.markers[0].fetchAttempts).toBe(0)
    })

    it('unerwarteter Fehler: failed, bumpAttempts, Log ohne Mailinhalt', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const s = await setup(new Error('Geheimer Betreff XYZ und Rechnungstext 12,34'))
        expect(await fetchMail(USER, s.id, s)).toEqual({ ok: false, kind: 'failed' })
        expect(s.store.markers[0].fetchAttempts).toBe(1)
        expect(s.close).toHaveBeenCalled()
        const logged = JSON.stringify(spy.mock.calls)
        expect(logged).toContain(s.id)
        expect(logged).toContain('Error')
        expect(logged).not.toContain('Geheimer Betreff')
        expect(logged).not.toContain('Rechnungstext')
    })
})
