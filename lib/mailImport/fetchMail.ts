import { simpleParser } from 'mailparser'
import { decryptSecret } from '@/utils/mailImport/crypto'
import { MailboxAuthError, type InboxStore, type MailboxPort, type MailboxSession } from './types'

/** Obergrenze für Text + Base64 aller Anhänge zusammen (Vercel-Antwortgrenze ca. 4,5 MB). */
export const MAX_ATTACHMENT_BASE64 = 4_000_000
export const MAX_TEXT_CHARS = 200_000
export const ALLOWED_ATTACHMENT_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'] as const

export type MailPayload = {
    id: string; messageId: string; fromAddress: string; fromName: string | null; subject: string; receivedAt: string
    text: string
    /** true, wenn der Text auf MAX_TEXT_CHARS gekürzt wurde */
    textTruncated?: true
    attachments: { filename: string; mimeType: string; base64: string }[]
    droppedAttachments: string[]
}

export type FetchResult =
    | { ok: true; payload: MailPayload }
    | { ok: false; kind: 'not_found' | 'too_large' | 'not_connected' | 'mailbox_auth' | 'failed' }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function htmlToText(html: string): string {
    return html
        .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
            if (e[0] === '#') {
                const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
                return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
            }
            return ENTITIES[e.toLowerCase()] ?? m
        })
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

export async function parseMailSource(
    source: Buffer,
): Promise<Pick<MailPayload, 'text' | 'textTruncated' | 'attachments' | 'droppedAttachments'>> {
    const parsed = await simpleParser(source)
    let text = (parsed.text ?? '').trim()
    if (!text && typeof parsed.html === 'string') text = htmlToText(parsed.html)

    let textTruncated: true | undefined
    if (text.length > MAX_TEXT_CHARS) {
        text = text.slice(0, MAX_TEXT_CHARS)
        textTruncated = true
    }

    const attachments: MailPayload['attachments'] = []
    const droppedAttachments: string[] = []
    for (const a of parsed.attachments) {
        const mimeType = (a.contentType ?? '').toLowerCase()
        const filename = a.filename || 'anhang'
        if ((ALLOWED_ATTACHMENT_TYPES as readonly string[]).includes(mimeType)) {
            attachments.push({ filename, mimeType, base64: a.content.toString('base64') })
        } else {
            droppedAttachments.push(filename)
        }
    }
    return { text, ...(textTruncated ? { textTruncated } : {}), attachments, droppedAttachments }
}

export async function fetchMail(
    userId: string, id: string, deps: { store: InboxStore; port: MailboxPort },
): Promise<FetchResult> {
    const { store, port } = deps
    const marker = await store.getMarker(userId, id)
    if (!marker) return { ok: false, kind: 'not_found' }

    const conn = await store.getConnection(userId)
    if (!conn || !conn.enabled) return { ok: false, kind: 'not_connected' }

    let session: MailboxSession | null = null
    try {
        session = await port.open({
            host: conn.host, port: conn.port, username: conn.username, password: decryptSecret(conn.passwordEnc),
        })
        const source = await session.readSource(marker.folder, {
            uid: marker.uid, uidValidity: marker.uidValidity, messageId: marker.messageId,
        })
        if (!source) {
            await store.setStatus(userId, id, 'nicht_gefunden')
            return { ok: false, kind: 'not_found' }
        }

        const parsed = await parseMailSource(source)
        const base64Size = parsed.text.length + parsed.attachments.reduce((sum, a) => sum + a.base64.length, 0)
        if (base64Size > MAX_ATTACHMENT_BASE64) {
            await store.setStatus(userId, id, 'zu_gross')
            return { ok: false, kind: 'too_large' }
        }

        return {
            ok: true,
            payload: {
                id: marker.id, messageId: marker.messageId, fromAddress: marker.fromAddress,
                fromName: marker.fromName, subject: marker.subject, receivedAt: marker.receivedAt.toISOString(),
                ...parsed,
            },
        }
    } catch (error) {
        // Nie error.message ausgeben: kann Mailinhalt oder Zugangsdaten enthalten.
        if (error instanceof MailboxAuthError) {
            console.error('mail fetch failed', { userId, id, kind: 'mailbox_auth' })
            return { ok: false, kind: 'mailbox_auth' }
        }
        console.error('mail fetch failed', { userId, id, kind: 'failed', error: error instanceof Error ? error.name : 'unknown' })
        try { await store.bumpAttempts(userId, id) } catch { /* nichts zu tun */ }
        return { ok: false, kind: 'failed' }
    } finally {
        if (session) {
            try { await session.close() } catch { /* nichts zu tun */ }
        }
    }
}
