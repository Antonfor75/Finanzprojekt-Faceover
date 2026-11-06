import { describe, expect, it, vi } from 'vitest'
import { GeminiError } from '@/utils/receiptScan/gemini'
import { handleReceiptScan, MAX_BASE64_CHARS } from './handler'

const OK_OUTCOME = {
    result: { store: 'Lidl', date: '2026-11-05', total: 12.34, category: 'Essen', items: [], ok: true },
    findings: [],
    model: 'gemini-flash-lite-latest',
    first: {},
    review: 'none',
}
const FILE = { mimeType: 'image/jpeg', base64: 'AAAA' }
const enabledUser = async () => ({ app_metadata: { receipt_scan: true } })

function deps(over: Partial<Parameters<typeof handleReceiptScan>[1]> = {}) {
    return {
        getUser: vi.fn(enabledUser),
        analyze: vi.fn(async () => OK_OUTCOME),
        now: () => 1_000_000,
        ...over,
    } as unknown as Parameters<typeof handleReceiptScan>[1]
}
const call = (body: unknown, d = deps(), authHeader: string | null = 'Bearer t1') => handleReceiptScan({ authHeader, body }, d)

describe('POST /api/receipt-scan (handleReceiptScan)', () => {
    it('ohne Bearer-Token → 401 unauthorized', async () => {
        const r = await call({ files: [FILE] }, deps(), null)
        expect(r.status).toBe(401)
        expect(r.json).toMatchObject({ ok: false, kind: 'unauthorized' })
    })

    it('unbekanntes Token (getUser liefert null) → 401', async () => {
        const r = await call({ files: [FILE] }, deps({ getUser: vi.fn(async () => null) }))
        expect(r.status).toBe(401)
    })

    it('Nutzer ohne receipt_scan → 403 not_enabled, analyze wird nicht gerufen', async () => {
        const d = deps({ getUser: vi.fn(async () => ({ app_metadata: {} })) })
        const r = await call({ files: [FILE] }, d)
        expect(r.status).toBe(403)
        expect(r.json).toMatchObject({ kind: 'not_enabled' })
        expect(d.analyze).not.toHaveBeenCalled()
    })

    it.each([
        ['keine Dateien', { files: [] }],
        ['kein files-Feld', {}],
        ['5 Dateien', { files: Array(5).fill(FILE) }],
        ['falscher mimeType', { files: [{ mimeType: 'image/gif', base64: 'AAAA' }] }],
        ['leeres Base64', { files: [{ mimeType: 'image/png', base64: '' }] }],
        ['Body ist kein Objekt', null],
    ])('%s → 400 bad_request', async (_name, body) => {
        const r = await call(body)
        expect(r.status).toBe(400)
        expect(r.json).toMatchObject({ kind: 'bad_request' })
    })

    it('Base64 zusammen über der Grenze → 400 bad_request', async () => {
        const big = { mimeType: 'image/jpeg', base64: 'A'.repeat(MAX_BASE64_CHARS / 2 + 1) }
        const r = await call({ files: [big, big] })
        expect(r.status).toBe(400)
    })

    it('Erfolg → 200 mit Ergebnis und Modell; analyze bekommt die Dateien und eine Frist', async () => {
        const d = deps()
        const r = await call({ files: [FILE, { mimeType: 'application/pdf', base64: 'BBBB' }] }, d)
        expect(r.status).toBe(200)
        expect(r.json).toMatchObject({ ok: true, model: 'gemini-flash-lite-latest', result: { total: 12.34 } })
        const [files, opts] = (d.analyze as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
        expect(files).toEqual([FILE, { mimeType: 'application/pdf', base64: 'BBBB' }])
        expect(opts.deadlineAt).toBeLessThanOrEqual(1_000_000 + 80_000)
    })

    it.each([
        ['quota', 429],
        ['failed', 502],
    ] as const)('GeminiError %s → %i mit der Meldung des Dienstes', async (kind, status) => {
        const d = deps({ analyze: vi.fn(async () => { throw new GeminiError('Meldung', kind) }) as never })
        const r = await call({ files: [FILE] }, d)
        expect(r.status).toBe(status)
        expect(r.json).toMatchObject({ ok: false, kind, message: 'Meldung' })
    })

    it('GeminiError config → 503 mit allgemeiner Meldung (kein Name einer Umgebungsvariable nach außen)', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const d = deps({ analyze: vi.fn(async () => { throw new GeminiError('GEMINI_API_KEY fehlt', 'config') }) as never })
        const r = await call({ files: [FILE] }, d)
        expect(r.status).toBe(503)
        expect(JSON.stringify(r.json)).not.toContain('GEMINI_API_KEY')
        expect(r.json).toMatchObject({ ok: false, kind: 'config' })
        spy.mockRestore()
    })

    it('getUser wirft → 401; receipt_scan als Text "true" zählt nicht als freigeschaltet', async () => {
        expect((await call({ files: [FILE] }, deps({ getUser: vi.fn(async () => { throw new Error('Auth down') }) }))).status).toBe(401)
        const d = deps({ getUser: vi.fn(async () => ({ app_metadata: { receipt_scan: 'true' } })) })
        expect((await call({ files: [FILE] }, d)).status).toBe(403)
    })

    it('unbekannter Fehler → 502 mit allgemeiner Meldung', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const d = deps({ analyze: vi.fn(async () => { throw new Error('boom') }) as never })
        const r = await call({ files: [FILE] }, d)
        expect(r.status).toBe(502)
        expect(r.json).toMatchObject({ kind: 'failed', message: 'Die Auswertung ist fehlgeschlagen.' })
        spy.mockRestore()
    })
})
