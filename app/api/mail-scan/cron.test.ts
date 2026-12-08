import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptSecret } from '@/utils/mailImport/crypto'
import { createFakeStore } from '@/lib/mailImport/fakeStore'
import { MailboxAuthError, type MailboxPort } from '@/lib/mailImport/types'
import { RETENTION_DAYS, runDailyMailScan } from './cron'

const NOW = new Date('2026-12-04T10:00:00Z').getTime()
const ON = { MAIL_IMPORT_ENABLED: '1' }
const unlocked = async () => ({ app_metadata: { mail_import: true } })

async function setup(users: string[]) {
    process.env.MAIL_SECRET_KEY = 'a'.repeat(64)
    const store = createFakeStore()
    for (const userId of users) {
        await store.saveConnection({
            userId, host: 'imap.gmail.com', port: 993, username: `${userId}@gmail.com`,
            passwordEnc: encryptSecret('pw'), enabled: true,
        })
    }
    return store
}

function okSession() {
    return {
        async listScanFolders() { return [] },
        async readHeaders() { return { uidValidity: '1', headers: [], highestUid: 0 } },
        async readSource() { return null },
        async close() {},
    }
}

describe('runDailyMailScan', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
    afterEach(() => { vi.restoreAllMocks() })

    it('scannt den zweiten Nutzer trotz Auth-Fehler beim ersten', async () => {
        const store = await setup(['a', 'b'])
        const open = vi.fn()
            .mockRejectedValueOnce(new MailboxAuthError())
            .mockResolvedValue(okSession())
        const port: MailboxPort = { open }
        const res = await runDailyMailScan({ store, port, getUser: unlocked, env: ON, now: () => NOW })
        expect(open).toHaveBeenCalledTimes(2)
        expect(res).toMatchObject({ users: 1, failed: 1, newMarkers: 0 })
    })

    it('zählt einen geworfenen Fehler als failed und macht weiter', async () => {
        const store = await setup(['a', 'b'])
        const spy = vi.spyOn(store, 'getConnection').mockRejectedValueOnce(new Error('geheim'))
        const port: MailboxPort = { open: vi.fn(async () => okSession()) }
        const res = await runDailyMailScan({ store, port, getUser: unlocked, env: ON, now: () => NOW })
        expect(res.failed).toBe(1)
        expect(res.users).toBe(1)
        spy.mockRestore()
    })

    it('löscht abgeschlossene Merker älter als 90 Tage, auch bei Fehlern', async () => {
        const store = await setup(['a'])
        const del = vi.spyOn(store, 'deleteCompletedBefore').mockResolvedValue(3)
        const port: MailboxPort = { open: vi.fn().mockRejectedValue(new MailboxAuthError()) }
        const res = await runDailyMailScan({ store, port, getUser: unlocked, env: ON, now: () => NOW })
        expect(RETENTION_DAYS).toBe(90)
        expect(del).toHaveBeenCalledWith(new Date(NOW - 90 * 86_400_000))
        expect(res.purged).toBe(3)
        expect(res.failed).toBe(1)
    })

    it('tut bei ausgeschaltetem Notschalter nichts', async () => {
        const store = await setup(['a'])
        const del = vi.spyOn(store, 'deleteCompletedBefore')
        const port: MailboxPort = { open: vi.fn() }
        const res = await runDailyMailScan({ store, port, getUser: unlocked, env: {}, now: () => NOW })
        expect(res).toEqual({ users: 0, newMarkers: 0, failed: 0, purged: 0 })
        expect(port.open).not.toHaveBeenCalled()
        expect(del).not.toHaveBeenCalled()
    })

    it('startet nach ca. 20 s keine weiteren Nutzer', async () => {
        const store = await setup(['a', 'b', 'c'])
        let t = NOW
        const open = vi.fn(async () => { t += 21_000; return okSession() })
        const port: MailboxPort = { open }
        const res = await runDailyMailScan({ store, port, getUser: unlocked, env: ON, now: () => t })
        expect(open).toHaveBeenCalledTimes(1)
        expect(res).toMatchObject({ users: 1, failed: 0 })
    })

    it('überspringt Nutzer ohne Freischaltung (kein Login, weder scanned noch failed)', async () => {
        const store = await setup(['a', 'b'])
        const open = vi.fn(async () => okSession())
        const getUser = vi.fn(async (id: string) => ({ app_metadata: id === 'b' ? { mail_import: true } : {} }))
        const res = await runDailyMailScan({ store, port: { open }, getUser, env: ON, now: () => NOW })
        expect(open).toHaveBeenCalledTimes(1)
        expect(res).toMatchObject({ users: 1, failed: 0 })
    })

    it('überspringt Nutzer, die es nicht mehr gibt (null)', async () => {
        const store = await setup(['a'])
        const open = vi.fn(async () => okSession())
        const res = await runDailyMailScan({ store, port: { open }, getUser: async () => null, env: ON, now: () => NOW })
        expect(open).not.toHaveBeenCalled()
        expect(res).toMatchObject({ users: 0, failed: 0 })
    })

    it('zählt einen Fehler beim Nutzer-Nachschlagen als failed und macht weiter', async () => {
        const store = await setup(['a', 'b'])
        const open = vi.fn(async () => okSession())
        const getUser = vi.fn()
            .mockRejectedValueOnce(new Error('geheim'))
            .mockResolvedValue({ app_metadata: { mail_import: true } })
        const res = await runDailyMailScan({ store, port: { open }, getUser, env: ON, now: () => NOW })
        expect(open).toHaveBeenCalledTimes(1)
        expect(res).toMatchObject({ users: 1, failed: 1 })
    })
})
