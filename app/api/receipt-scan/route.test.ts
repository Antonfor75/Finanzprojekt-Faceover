import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { OPTIONS, POST } from './route'

const url = 'http://localhost/api/receipt-scan'

describe('/api/receipt-scan (CORS und Anmeldung)', () => {
    it('OPTIONS von der Handy-App (https://localhost) → 204 mit Freigabe nur für diese Herkunft', () => {
        const res = OPTIONS(new NextRequest(url, { method: 'OPTIONS', headers: { origin: 'https://localhost' } }))
        expect(res.status).toBe(204)
        expect(res.headers.get('access-control-allow-origin')).toBe('https://localhost')
        expect(res.headers.get('access-control-allow-headers')).toContain('authorization')
        expect(res.headers.get('access-control-allow-methods')).toContain('POST')
        expect(res.headers.get('vary')).toContain('Origin')
    })

    it('OPTIONS von einer fremden Herkunft → keine Freigabe', () => {
        const res = OPTIONS(new NextRequest(url, { method: 'OPTIONS', headers: { origin: 'https://boese.example' } }))
        expect(res.headers.get('access-control-allow-origin')).toBeNull()
        const none = OPTIONS(new NextRequest(url, { method: 'OPTIONS' }))
        expect(none.headers.get('access-control-allow-origin')).toBeNull()
    })

    it('POST ohne Anmeldung → 401 (ohne Netz und ohne den Body zu verarbeiten)', async () => {
        const res = await POST(new NextRequest(url, { method: 'POST', headers: { origin: 'https://localhost' }, body: JSON.stringify({ files: [{ mimeType: 'image/jpeg', base64: 'AAAA' }] }) }))
        expect(res.status).toBe(401)
        expect(await res.json()).toMatchObject({ ok: false, kind: 'unauthorized' })
        expect(res.headers.get('access-control-allow-origin')).toBe('https://localhost')
    })
})
