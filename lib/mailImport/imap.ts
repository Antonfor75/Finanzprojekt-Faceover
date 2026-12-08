import { ImapFlow } from 'imapflow'
import { hasPdfPart, normalizeAddress, type BodyStructureNode } from '@/utils/mailImport/rules'
import {
    MailboxAuthError, MailboxStructureError,
    type FolderBatch, type HeaderInfo, type MailboxPort, type MailboxSession,
    type MailCredentials, type ScanFolder,
} from './types'

/**
 * Kleinste Teilmenge von ImapFlow, die der Adapter braucht. Bewusst ohne Flag-,
 * Verschiebe-, Kopier- und Löschmethoden: Das Postfach wird nur gelesen.
 */
export interface ImapClientLike {
    connect(): Promise<void>
    logout(): Promise<void>
    list(): Promise<{ path: string; specialUse?: string }[]>
    getMailboxLock(path: string, options: { readOnly: true }): Promise<{ release(): void }>
    readonly mailbox: { uidValidity: bigint } | false
    search(query: Record<string, unknown>, options?: { uid: true }): Promise<number[] | false | undefined>
    fetch(range: string, query: Record<string, unknown>, options: { uid: true }): AsyncIterable<FetchedMessage>
    fetchOne(seq: string, query: { source: true }, options: { uid: true }): Promise<{ source?: Buffer } | false>
}

type FetchedMessage = {
    uid: number
    emailId?: string
    internalDate?: Date | string
    envelope?: {
        messageId?: string
        subject?: string
        date?: Date | string
        from?: { name?: string; address?: string }[]
    }
    bodyStructure?: BodyStructureNode
}

const SPECIAL_USE_ALL = '\\All'
const SPECIAL_USE_JUNK = '\\Junk'

const defaultFactory = (c: MailCredentials): ImapClientLike =>
    new ImapFlow({
        host: c.host, port: c.port, secure: true,
        auth: { user: c.username, pass: c.password },
        logger: false, // sonst gelangen Protokollzeilen in die Vercel-Logs
        greetingTimeout: 15000,
        socketTimeout: 60000,
    }) as unknown as ImapClientLike

function toDate(v: Date | string | undefined): Date | null {
    if (!v) return null
    const d = v instanceof Date ? v : new Date(v)
    return Number.isNaN(d.getTime()) ? null : d
}

/** Nur lesende Sitzung; jede Sperre ist readOnly. */
async function withLock<T>(client: ImapClientLike, folder: string, fn: () => Promise<T>): Promise<T> {
    const lock = await client.getMailboxLock(folder, { readOnly: true })
    try {
        return await fn()
    } finally {
        lock.release()
    }
}

function currentUidValidity(client: ImapClientLike): string {
    return client.mailbox ? String(client.mailbox.uidValidity) : ''
}

function toHeader(m: FetchedMessage, uidValidity: string): HeaderInfo {
    const from = m.envelope?.from?.[0]
    return {
        uid: m.uid,
        messageId: m.envelope?.messageId || (m.emailId ? `gm:${m.emailId}` : `uid:${uidValidity}:${m.uid}`),
        fromAddress: normalizeAddress(from?.address ?? ''),
        fromName: from?.name?.trim() || null,
        subject: m.envelope?.subject ?? '',
        receivedAt: toDate(m.internalDate) ?? toDate(m.envelope?.date) ?? new Date(0),
        hasPdf: hasPdfPart(m.bodyStructure),
    }
}

class ImapSession implements MailboxSession {
    constructor(private readonly client: ImapClientLike) {}

    async listScanFolders(): Promise<ScanFolder[]> {
        const boxes = await this.client.list()
        const all = boxes.find(b => b.specialUse === SPECIAL_USE_ALL)
        if (!all) throw new MailboxStructureError('Kein Ordner „Alle Nachrichten“ (Special-Use All) gefunden.')
        const result: ScanFolder[] = [{ path: all.path, role: 'all' }]
        const junk = boxes.find(b => b.specialUse === SPECIAL_USE_JUNK)
        if (junk) result.push({ path: junk.path, role: 'junk' })
        return result
    }

    readHeaders(folder: string, opts: { afterUid: number | null; since: Date; limit: number }): Promise<FolderBatch> {
        const { afterUid, since, limit } = opts
        return withLock(this.client, folder, async () => {
            const uidValidity = currentUidValidity(this.client)
            const query = afterUid !== null ? { uid: `${afterUid + 1}:*` } : { since }
            const found = (await this.client.search(query, { uid: true })) || []
            // IMAP liefert bei „n:*“ immer mindestens die letzte Mail, auch wenn ihre UID <= afterUid ist.
            const uids = found
                .filter(u => afterUid === null || u > afterUid)
                .sort((a, b) => a - b)
                .slice(0, limit)
            const headers: HeaderInfo[] = []
            if (uids.length > 0) {
                const query = { uid: true, envelope: true, bodyStructure: true, emailId: true, internalDate: true }
                for await (const m of this.client.fetch(uids.join(','), query, { uid: true })) {
                    headers.push(toHeader(m, uidValidity))
                }
                headers.sort((a, b) => a.uid - b.uid)
            }
            const highestUid = headers.length > 0 ? headers[headers.length - 1].uid : (afterUid ?? 0)
            return { uidValidity, headers, highestUid }
        })
    }

    readSource(folder: string, ref: { uid: number; uidValidity: string; messageId: string }): Promise<Buffer | null> {
        return withLock(this.client, folder, async () => {
            let uid: number | null = ref.uid
            if (currentUidValidity(this.client) !== ref.uidValidity) {
                // UIDs gelten nicht mehr: Gmail-ID (X-GM-MSGID) bzw. Message-ID-Header suchen.
                // Ersatz-IDs der Form uid:... lassen sich nicht wiederfinden.
                let criteria: Record<string, unknown>
                if (ref.messageId.startsWith('gm:')) criteria = { emailId: ref.messageId.slice(3) }
                else if (ref.messageId.startsWith('uid:')) return null
                else criteria = { header: { 'message-id': ref.messageId } }
                const hits = (await this.client.search(criteria, { uid: true })) || []
                uid = hits.length > 0 ? hits[0] : null
            }
            if (uid === null) return null
            const msg = await this.client.fetchOne(String(uid), { source: true }, { uid: true })
            return msg && msg.source ? msg.source : null
        })
    }

    async close(): Promise<void> {
        try {
            await this.client.logout()
        } catch {
            // Verbindung ist ohnehin weg; nichts weiter zu tun.
        }
    }
}

export function createImapPort(factory: (creds: MailCredentials) => ImapClientLike = defaultFactory): MailboxPort {
    return {
        async open(creds: MailCredentials): Promise<MailboxSession> {
            const client = factory(creds)
            try {
                await client.connect()
            } catch (err) {
                if ((err as { authenticationFailed?: boolean } | null)?.authenticationFailed) {
                    // Originalmeldung weglassen: Sie kann Zugangsdaten enthalten.
                    throw new MailboxAuthError('Anmeldung am Postfach fehlgeschlagen.')
                }
                throw err
            }
            return new ImapSession(client)
        },
    }
}
