import { scanMailbox } from '@/lib/mailImport/scan'
import type { InboxStore, MailboxPort } from '@/lib/mailImport/types'
import { hasMailImport, isMailImportOn } from '@/utils/mailImport/access'

export const RETENTION_DAYS = 90
/**
 * maxDuration der Route ist 60 s und ein Scan dauert bis zu SCAN_BUDGET_MS (40 s):
 * nach 20 s keinen weiteren Nutzer mehr beginnen (der nächste Tag macht weiter).
 */
export const CRON_START_BUDGET_MS = 20_000

type Deps = {
    store: InboxStore
    port: MailboxPort
    /** Liefert den Auth-Nutzer (für die Freischaltung in app_metadata) oder null, wenn es ihn nicht gibt. */
    getUser: (userId: string) => Promise<{ app_metadata?: Record<string, unknown> | null } | null>
    env?: Record<string, string | undefined>
    now?: () => number
}

export type DailyScanResult = { users: number; newMarkers: number; failed: number; purged: number }

/** Scannt nacheinander alle verbundenen Postfächer und löscht alte abgeschlossene Merker. */
export async function runDailyMailScan(deps: Deps): Promise<DailyScanResult> {
    const { store, port } = deps
    const now = deps.now ?? Date.now
    const result: DailyScanResult = { users: 0, newMarkers: 0, failed: 0, purged: 0 }
    if (!isMailImportOn(deps.env)) return result

    const startedAt = now()
    const userIds = await store.listUsersWithConnection()
    for (const userId of userIds) {
        if (now() - startedAt > CRON_START_BUDGET_MS) break
        try {
            // Freischaltung frisch prüfen: nach "--off" darf der Cron nicht mehr ins Postfach.
            if (!hasMailImport(await deps.getUser(userId))) continue
            const r = await scanMailbox(userId, { store, port, now, force: true })
            if (r.ok) {
                result.users++
                result.newMarkers += r.newMarkers
            } else {
                result.failed++ // scanMailbox hat die Fehlerart schon geloggt
            }
        } catch (err) {
            result.failed++
            console.error('mail-scan cron: Fehler beim Scan', userId, err instanceof Error ? err.name : 'unknown')
        }
    }

    result.purged = await store.deleteCompletedBefore(new Date(now() - RETENTION_DAYS * 86_400_000))
    return result
}
