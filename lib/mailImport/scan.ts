import { decryptSecret } from '@/utils/mailImport/crypto'
import { matchCandidate, START_SENDERS } from '@/utils/mailImport/rules'
import {
    MailboxAuthError, MailboxStructureError,
    type FolderBatch, type InboxStore, type MailboxPort, type MailboxSession, type ScanFolder,
} from './types'

export const SCAN_BUDGET_MS = 40_000
export const SCAN_COOLDOWN_MS = 10 * 60_000
export const HEADER_BATCH = 200
const REWIND_MS = 7 * 86_400_000

export type ScanResult =
    | { ok: true; skipped: boolean; newMarkers: number; done: boolean }
    | { ok: false; kind: 'not_connected' | 'mailbox_auth' | 'failed' }

/** 1. Januar 00:00 Berliner Zeit des Berliner Jahres von `now` (der 1. Januar liegt immer in der Winterzeit, UTC+1). */
export function startOfYearBerlin(now: Date): Date {
    const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric' }).format(now))
    return new Date(Date.UTC(year, 0, 1) - 3_600_000)
}

type Deps = {
    store: InboxStore
    port: MailboxPort
    now?: () => number
    force?: boolean
    /** Standard: START_SENDERS. Nur für Tests überschrieben. */
    startSenders?: readonly { pattern: string; label: string }[]
}

export async function scanMailbox(userId: string, deps: Deps): Promise<ScanResult> {
    const { store, port, force = false } = deps
    const now = deps.now ?? Date.now
    const startedAt = now()

    const conn = await store.getConnection(userId)
    if (!conn || !conn.enabled) return { ok: false, kind: 'not_connected' }
    if (!force && conn.lastScanAt && startedAt - conn.lastScanAt.getTime() < SCAN_COOLDOWN_MS) {
        return { ok: true, skipped: true, newMarkers: 0, done: true }
    }

    let session: MailboxSession | null = null
    let newMarkers = 0
    try {
        session = await port.open({
            host: conn.host, port: conn.port, username: conn.username, password: decryptSecret(conn.passwordEnc),
        })

        let patterns = await store.listSenderPatterns(userId)
        if (patterns.length === 0) {
            const start = deps.startSenders ?? START_SENDERS
            for (const s of start) await store.addSender(userId, s.pattern, s.label, 'start')
            patterns = start.map(s => s.pattern)
        }

        const folders = await session.listScanFolders()
        const yearStart = startOfYearBerlin(new Date(startedAt))
        const rewindSince = conn.lastScanAt ? new Date(conn.lastScanAt.getTime() - REWIND_MS) : yearStart

        for (const folder of folders) {
            const res = await scanFolder(userId, folder, session, store, patterns, {
                yearStart, rewindSince, outOfBudget: () => now() - startedAt > SCAN_BUDGET_MS,
            })
            newMarkers += res.newMarkers
            if (!res.complete) return { ok: true, skipped: false, newMarkers, done: false }
        }

        await store.markScan(userId, new Date(now()), null)
        return { ok: true, skipped: false, newMarkers, done: true }
    } catch (error) {
        // Nie error.message ausgeben: kann Servertext oder den Benutzernamen enthalten.
        const [kind, text] =
            error instanceof MailboxAuthError ? ['mailbox_auth', 'Anmeldung am Postfach fehlgeschlagen'] as const
            : error instanceof MailboxStructureError ? ['failed', 'Gmail-Ordner „Alle Nachrichten“ nicht gefunden'] as const
            : ['failed', 'Postfach-Scan fehlgeschlagen'] as const
        console.error('mail scan failed', { userId, kind })
        try { await store.markScan(userId, new Date(now()), text) } catch { /* Fehler beim Fehlervermerk nicht weiterreichen */ }
        return { ok: false, kind }
    } finally {
        if (session) {
            try { await session.close() } catch { /* nichts zu tun */ }
        }
    }
}

async function scanFolder(
    userId: string, folder: ScanFolder, session: MailboxSession, store: InboxStore, patterns: string[],
    ctx: { yearStart: Date; rewindSince: Date; outOfBudget: () => boolean },
): Promise<{ newMarkers: number; complete: boolean }> {
    let newMarkers = 0
    const state = await store.getState(userId, folder.path)
    let afterUid: number | null = state ? state.lastUid : null
    let since = ctx.yearStart
    let expectedValidity: string | null = state ? state.uidValidity : null

    for (;;) {
        if (ctx.outOfBudget()) return { newMarkers, complete: false }

        let batch: FolderBatch = await session.readHeaders(folder.path, { afterUid, since, limit: HEADER_BATCH })
        if (expectedValidity !== null && afterUid !== null && batch.uidValidity !== expectedValidity) {
            // UIDs sind nicht mehr vergleichbar: neu aufsetzen, Merker-Dubletten fängt die Message-ID ab.
            afterUid = null
            since = ctx.rewindSince
            batch = await session.readHeaders(folder.path, { afterUid, since, limit: HEADER_BATCH })
        }

        expectedValidity = batch.uidValidity

        for (const h of batch.headers) {
            const rule = matchCandidate(h, patterns)
            if (!rule) continue
            const result = await store.upsertMarker({
                userId, messageId: h.messageId, folder: folder.path, uid: h.uid, uidValidity: batch.uidValidity,
                fromAddress: h.fromAddress, fromName: h.fromName, subject: h.subject,
                receivedAt: h.receivedAt, hasPdf: h.hasPdf, matchedRule: rule,
            })
            if (result === 'neu') newMarkers++
        }

        const last = Math.max(batch.highestUid, afterUid ?? 0)
        await store.setState(userId, folder.path, batch.uidValidity, last)
        if (batch.headers.length < HEADER_BATCH) return { newMarkers, complete: true }
        afterUid = last
    }
}
