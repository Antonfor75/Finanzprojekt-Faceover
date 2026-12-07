import { fetchMail } from '@/lib/mailImport/fetchMail'
import { scanMailbox } from '@/lib/mailImport/scan'
import { MailboxAuthError, type InboxStore, type MailboxPort } from '@/lib/mailImport/types'
import { encryptSecret } from '@/utils/mailImport/crypto'
import { hasMailImport, isMailImportOn } from '@/utils/mailImport/access'
import { validateSenderPattern } from '@/utils/mailImport/rules'

/**
 * Handy-Routen für den Rechnungs-Import per Mail. Reine Logik ohne Next-Objekte (testbar);
 * die route.ts-Dateien verdrahten sie. Antwort immer { ok: true, … } oder { ok: false, kind, message }.
 */

export type MailAction = 'scan' | 'open' | 'fetch' | 'complete' | 'senders' | 'connect'
export type MailErrorKind =
    | 'unauthorized' | 'not_enabled' | 'disabled' | 'bad_request' | 'not_connected'
    | 'mailbox_auth' | 'not_found' | 'too_large' | 'failed'

export const OPEN_LIMIT = 50
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_LABEL = 80
// Nur Gmail ist erlaubt (Spezifikation): kein frei wählbarer Host.
const GMAIL_HOST = 'imap.gmail.com'
const GMAIL_PORT = 993

type Deps = {
    getUser: (jwt: string) => Promise<{ id: string; app_metadata?: Record<string, unknown> | null } | null>
    store: InboxStore
    port: MailboxPort
    env?: Record<string, string | undefined>
    now?: () => number
}
type Reply = { status: number; json: object }

const STATUS: Record<MailErrorKind, number> = {
    unauthorized: 401, not_enabled: 403, disabled: 503, bad_request: 400, not_connected: 409,
    mailbox_auth: 502, not_found: 404, too_large: 413, failed: 500,
}
// Feste deutsche Texte — nie Fehlertext von Postfach oder Datenbank weitergeben.
const MESSAGE: Record<MailErrorKind, string> = {
    unauthorized: 'Nicht angemeldet.',
    not_enabled: 'Der Rechnungs-Import per Mail ist für dein Konto nicht freigeschaltet.',
    disabled: 'Der Rechnungs-Import per Mail ist gerade abgeschaltet.',
    bad_request: 'Ungültige Anfrage.',
    not_connected: 'Es ist noch kein Postfach verbunden.',
    mailbox_auth: 'Die Anmeldung am Postfach ist fehlgeschlagen.',
    not_found: 'Die Mail wurde nicht gefunden.',
    too_large: 'Die Mail ist zu groß.',
    failed: 'Das hat nicht geklappt. Bitte später erneut versuchen.',
}
const fail = (kind: MailErrorKind): Reply => ({ status: STATUS[kind], json: { ok: false, kind, message: MESSAGE[kind] } })
const ok = (extra: object = {}): Reply => ({ status: 200, json: { ok: true, ...extra } })

function parseId(body: unknown): string | null {
    const id = (body as { id?: unknown } | null)?.id
    return typeof id === 'string' && UUID_RE.test(id) ? id : null
}

export async function handleMailInbox(
    action: MailAction,
    input: { authHeader: string | null; body: unknown },
    deps: Deps,
): Promise<Reply> {
    if (!isMailImportOn(deps.env ?? process.env)) return fail('disabled')

    const jwt = /^Bearer\s+(\S+)$/i.exec(input.authHeader ?? '')?.[1]
    if (!jwt) return fail('unauthorized')
    const user = await deps.getUser(jwt).catch(() => null)
    if (!user) return fail('unauthorized')
    if (!hasMailImport(user)) return fail('not_enabled')

    const { store, port } = deps
    try {
        switch (action) {
            case 'scan': {
                const r = await scanMailbox(user.id, { store, port, now: deps.now })
                return r.ok ? ok({ skipped: r.skipped, newMarkers: r.newMarkers, done: r.done }) : fail(r.kind)
            }
            case 'open': {
                // listOpen liefert die ältesten zuerst: so verhungern alte Rechnungen nicht, wenn neue Mails nachkommen.
                const rows = await store.listOpen(user.id, OPEN_LIMIT)
                const items = rows
                    .map(m => ({
                        id: m.id, fromAddress: m.fromAddress, fromName: m.fromName, subject: m.subject,
                        receivedAt: m.receivedAt.toISOString(), hasPdf: m.hasPdf,
                    }))
                return ok({ items })
            }
            case 'fetch': {
                const id = parseId(input.body)
                if (!id) return fail('bad_request')
                const r = await fetchMail(user.id, id, { store, port })
                return r.ok ? ok({ mail: r.payload }) : fail(r.kind)
            }
            case 'complete': {
                const id = parseId(input.body)
                if (!id) return fail('bad_request')
                const marker = await store.getMarker(user.id, id)
                if (!marker) return fail('not_found')
                if (marker.status !== 'abgeschlossen') await store.setStatus(user.id, id, 'abgeschlossen')
                return ok()
            }
            case 'senders': {
                const b = input.body as { pattern?: unknown; label?: unknown } | null
                const pattern = typeof b?.pattern === 'string' ? validateSenderPattern(b.pattern) : null
                if (!pattern) return fail('bad_request')
                const label = typeof b?.label === 'string' ? b.label.trim().slice(0, MAX_LABEL) || null : null
                await store.addSender(user.id, pattern, label, 'qwen')
                return ok({ pattern })
            }
            case 'connect': {
                const b = input.body as { host?: unknown; port?: unknown; username?: unknown; password?: unknown } | null
                if (
                    b?.host !== GMAIL_HOST || b.port !== GMAIL_PORT
                    || typeof b.username !== 'string' || !b.username.trim()
                    || typeof b.password !== 'string' || !b.password
                ) return fail('bad_request')
                const creds = { host: GMAIL_HOST, port: GMAIL_PORT, username: b.username.trim(), password: b.password }
                // Erst prüfen, ob die Anmeldung klappt; nur dann wird verschlüsselt und gespeichert.
                try {
                    const session = await port.open(creds)
                    await session.close().catch(() => {})
                } catch (error) {
                    if (error instanceof MailboxAuthError) return fail('mailbox_auth')
                    throw error
                }
                await store.saveConnection({
                    userId: user.id, host: creds.host, port: creds.port, username: creds.username,
                    passwordEnc: encryptSecret(creds.password), enabled: true,
                })
                return ok()
            }
        }
    } catch (error) {
        console.error('mail-inbox failed', { userId: user.id, action, error: error instanceof Error ? error.name : 'unknown' })
        return fail('failed')
    }
}
