import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret } from './crypto'

const KEY = 'a'.repeat(64)
let alt: string | undefined

describe('mailImport/crypto', () => {
    beforeEach(() => {
        alt = process.env.MAIL_SECRET_KEY
        process.env.MAIL_SECRET_KEY = KEY
    })
    afterEach(() => {
        if (alt === undefined) delete process.env.MAIL_SECRET_KEY
        else process.env.MAIL_SECRET_KEY = alt
    })

    it('Hin- und Rückweg ergibt den Klartext', () => {
        expect(decryptSecret(encryptSecret('geheim äöü 123'))).toBe('geheim äöü 123')
    })

    it('zwei Verschlüsselungen desselben Texts unterscheiden sich', () => {
        expect(encryptSecret('x')).not.toBe(encryptSecret('x'))
    })

    it('manipuliertes Chiffrat (tag) wirft', () => {
        const [iv, tag, data] = encryptSecret('x').split(':')
        const bad = (tag[0] === '0' ? '1' : '0') + tag.slice(1)
        expect(() => decryptSecret(`${iv}:${bad}:${data}`)).toThrow()
    })

    it('gekürzter Auth-Tag (nicht 16 Byte) wird abgelehnt', () => {
        const [iv, tag, data] = encryptSecret('x').split(':')
        expect(tag).toHaveLength(32)
        expect(() => decryptSecret(`${iv}:${tag.slice(0, 24)}:${data}`)).toThrow()
    })

    it('fehlender Schlüssel nennt MAIL_SECRET_KEY', () => {
        delete process.env.MAIL_SECRET_KEY
        expect(() => encryptSecret('x')).toThrow(/MAIL_SECRET_KEY/)
    })

    it('31-Byte-Schlüssel wirft ohne den Schlüsselwert zu nennen', () => {
        const kurz = Buffer.alloc(31, 7).toString('base64') // genau 31 Byte
        process.env.MAIL_SECRET_KEY = kurz
        let msg = ''
        try { encryptSecret('x') } catch (e) { msg = (e as Error).message }
        expect(msg).toMatch(/MAIL_SECRET_KEY/)
        expect(msg).not.toContain(kurz)
    })
})
