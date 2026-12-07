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
