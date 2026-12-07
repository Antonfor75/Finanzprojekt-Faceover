import { describe, expect, it } from 'vitest'
import { hasMailImport, isMailImportOn } from './access'

describe('hasMailImport', () => {
    it('true nur bei app_metadata.mail_import === true', () => {
        expect(hasMailImport({ app_metadata: { mail_import: true } })).toBe(true)
    })
    it('String "true" zählt nicht', () => {
        expect(hasMailImport({ app_metadata: { mail_import: 'true' } })).toBe(false)
    })
    it('user_metadata allein zählt nicht', () => {
        expect(hasMailImport({ user_metadata: { mail_import: true } } as never)).toBe(false)
    })
    it('null/undefined → false', () => {
        expect(hasMailImport(null)).toBe(false)
        expect(hasMailImport(undefined)).toBe(false)
    })
})

describe('isMailImportOn', () => {
    it('nur "1" schaltet ein', () => {
        expect(isMailImportOn({ MAIL_IMPORT_ENABLED: '1' })).toBe(true)
        expect(isMailImportOn({ MAIL_IMPORT_ENABLED: '0' })).toBe(false)
        expect(isMailImportOn({ MAIL_IMPORT_ENABLED: 'true' })).toBe(false)
        expect(isMailImportOn({ MAIL_IMPORT_ENABLED: undefined })).toBe(false)
    })
})
