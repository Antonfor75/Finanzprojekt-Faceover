import { describe, expect, it } from 'vitest'
import { hasPdfPart, matchCandidate, normalizeAddress, senderMatches, validateSenderPattern } from './rules'

const meta = (subject: string, fromAddress = 'x@fremd.de', hasPdf = false) => ({ fromAddress, subject, hasPdf })

describe('matchCandidate', () => {
    it('Betreff-Schlüsselwörter', () => {
        expect(matchCandidate(meta('Ihre Rechnung 11/2026'), [])).toBe('betreff')
        expect(matchCandidate(meta('Vorabankündigung SEPA-Lastschrift'), [])).toBe('betreff')
        expect(matchCandidate(meta('RECHNUNGSBELEG'), [])).toBe('betreff')
        expect(matchCandidate(meta('Newsletter Dezember'), [])).toBeNull()
    })
    it('bekannter Absender', () => {
        expect(matchCandidate(meta('Hallo', 'a@superselect.de'), ['@superselect.de'])).toBe('absender')
        expect(matchCandidate(meta('Hallo', 'rechnung@mail.superselect.de'), ['@superselect.de'])).toBe('absender')
        expect(matchCandidate(meta('Hallo', 'a@superselect.de.evil.com'), ['@superselect.de'])).toBeNull()
    })
    it('PDF-Anhang', () => {
        expect(matchCandidate(meta('Hallo', 'x@fremd.de', true), [])).toBe('pdf')
    })
    it('Absender hat Vorrang vor PDF und Betreff', () => {
        expect(matchCandidate(meta('Rechnung', 'a@superselect.de', true), ['@superselect.de'])).toBe('absender')
        expect(matchCandidate(meta('Rechnung', 'x@fremd.de', true), [])).toBe('pdf')
    })
})

describe('senderMatches', () => {
    it('Domain-Grenze', () => {
        expect(senderMatches('x@domain.tld', '@domain.tld')).toBe(true)
        expect(senderMatches('x@sub.domain.tld', '@domain.tld')).toBe(true)
        expect(senderMatches('x@notdomain.tld', '@domain.tld')).toBe(false)
        expect(senderMatches('x@domain.tld.evil.com', '@domain.tld')).toBe(false)
    })
    it('ganzes Muster nur exakt', () => {
        expect(senderMatches('Max@Gmail.com', 'max@gmail.com')).toBe(true)
        expect(senderMatches('xmax@gmail.com', 'max@gmail.com')).toBe(false)
    })
})

describe('hasPdfPart', () => {
    it('tief verschachtelt', () => {
        expect(hasPdfPart({ type: 'multipart/mixed', childNodes: [{ type: 'multipart/alternative', childNodes: [{ type: 'text/plain' }] }, { type: 'application/pdf' }] })).toBe(true)
    })
    it('octet-stream mit .PDF-Dateiname', () => {
        expect(hasPdfPart({ type: 'application/octet-stream', dispositionParameters: { filename: 'Rechnung.PDF' } })).toBe(true)
    })
    it('nur Bild / undefined', () => {
        expect(hasPdfPart({ type: 'image/png' })).toBe(false)
        expect(hasPdfPart(undefined)).toBe(false)
    })
})

describe('senderMatches', () => {
    it('leere Domain im Muster oder in der Adresse trifft nie', () => {
        expect(senderMatches('x@', '@')).toBe(false)
        expect(senderMatches('a@b.de', '@')).toBe(false)
    })
})

describe('normalizeAddress / validateSenderPattern', () => {
    it('normalisiert', () => {
        expect(normalizeAddress(' Info@Superselect.de ')).toBe('info@superselect.de')
        expect(validateSenderPattern(' Info@Superselect.de ')).toBe('info@superselect.de')
    })
    it('lehnt ab', () => {
        expect(validateSenderPattern('@gmail.com')).toBeNull()
        expect(validateSenderPattern('superselect.de')).toBeNull()
        expect(validateSenderPattern('')).toBeNull()
        expect(validateSenderPattern('@com')).toBeNull()
        expect(validateSenderPattern('@mail.gmail.com')).toBeNull()
        expect(validateSenderPattern('@x.web.de')).toBeNull()
        expect(validateSenderPattern('a'.repeat(250) + '@x.de')).toBeNull()
    })
    it('erlaubt', () => {
        expect(validateSenderPattern('max@gmail.com')).toBe('max@gmail.com')
        expect(validateSenderPattern('@superselect.de')).toBe('@superselect.de')
        expect(validateSenderPattern('@notgmail.com')).toBe('@notgmail.com')
        expect(validateSenderPattern('max@mail.gmail.com')).toBe('max@mail.gmail.com')
    })
})
