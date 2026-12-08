export type MailCredentials = { host: string; port: number; username: string; password: string }
export type ScanFolder = { path: string; role: 'all' | 'junk' }
export type HeaderInfo = {
    uid: number; messageId: string; fromAddress: string; fromName: string | null
    subject: string; receivedAt: Date; hasPdf: boolean
}
export type FolderBatch = { uidValidity: string; headers: HeaderInfo[]; highestUid: number }

export interface MailboxSession {
    listScanFolders(): Promise<ScanFolder[]>
    /** Kopfzeilen mit UID > afterUid; ist afterUid null, alle seit `since`. Höchstens `limit` Stück, aufsteigend nach UID. */
    readHeaders(folder: string, opts: { afterUid: number | null; since: Date; limit: number }): Promise<FolderBatch>
    /** Rohquelle; erst per UID (wenn uidValidity passt), sonst Suche über Message-ID. null = nicht gefunden. */
    readSource(folder: string, ref: { uid: number; uidValidity: string; messageId: string }): Promise<Buffer | null>
    close(): Promise<void>
}

export interface MailboxPort { open(creds: MailCredentials): Promise<MailboxSession> }

export class MailboxAuthError extends Error {}
/** z. B. kein \All-Ordner */
export class MailboxStructureError extends Error {}

export type ConnectionRow = {
    userId: string; host: string; port: number; username: string; passwordEnc: string
    enabled: boolean; lastScanAt: Date | null
}
export type InboxRow = {
    id: string; userId: string; messageId: string; folder: string; uid: number; uidValidity: string
    fromAddress: string; fromName: string | null; subject: string; receivedAt: Date; hasPdf: boolean
    matchedRule: 'absender' | 'pdf' | 'betreff'
    status: 'offen' | 'abgeschlossen' | 'zu_gross' | 'nicht_gefunden'
    fetchAttempts: number
}

export interface InboxStore {
    getConnection(userId: string): Promise<ConnectionRow | null>
    saveConnection(row: Omit<ConnectionRow, 'lastScanAt'>): Promise<void>
    /** Erfolgreicher Scan: setzt last_scan_at und last_error. */
    markScan(userId: string, at: Date, error: string | null): Promise<void>
    /** Fehlgeschlagener Scan: setzt nur last_error, last_scan_at bleibt (Sperre und 7-Tage-Anker unberührt). */
    markScanError(userId: string, error: string): Promise<void>
    listUsersWithConnection(): Promise<string[]>
    getState(userId: string, folder: string): Promise<{ uidValidity: string; lastUid: number } | null>
    setState(userId: string, folder: string, uidValidity: string, lastUid: number): Promise<void>
    listSenderPatterns(userId: string): Promise<string[]>
    /** Upsert, nie Fehler bei Dublette */
    addSender(userId: string, pattern: string, label: string | null, source: 'start' | 'qwen' | 'nutzer'): Promise<void>
    /** Konflikt auf (user_id, message_id) = vorhanden */
    upsertMarker(row: Omit<InboxRow, 'id' | 'status' | 'fetchAttempts'>): Promise<'neu' | 'vorhanden'>
    listOpen(userId: string, limit: number): Promise<InboxRow[]>
    getMarker(userId: string, id: string): Promise<InboxRow | null>
    /** setzt completed_at bei 'abgeschlossen' */
    setStatus(userId: string, id: string, status: InboxRow['status']): Promise<void>
    bumpAttempts(userId: string, id: string): Promise<void>
    deleteCompletedBefore(cutoff: Date): Promise<number>
}
