import { describe, expect } from 'vitest'
import { asAdmin, asUser, dbTest, loadMigration, makeUser, sqlError, type Tx } from './dbTest'

// Mail-Merker (Migration 0015): vier Tabellen, RLS an, bewusst KEINE Policies — Zugriff nur über die
// Service-Rolle (Routen). Die Migration wird in jedem Test in die (zurückgerollte) Transaktion geladen.
async function load(tx: Tx) {
    await loadMigration(tx, 'drizzle/0015_mail_inbox.sql')
    // Je nach Standardrechten des Projekts hat authenticated schon Tabellenrechte oder nicht. Damit die Tests
    // wirklich RLS prüfen (und nicht nur fehlende Rechte), geben wir sie hier in der Transaktion ausdrücklich.
    await tx.unsafe('grant select, insert, update, delete on mail_inbox, mail_connection, mail_scan_state, mail_senders to authenticated')
}

async function insertInbox(tx: Tx, userId: string, messageId = '<a@example.invalid>') {
    await tx`
        insert into mail_inbox (user_id, message_id, folder, uid, uidvalidity, from_address, received_at, has_pdf, matched_rule)
        values (${userId}, ${messageId}, 'INBOX', 1, '123', 'rechnung@example.invalid', now(), true, 'pdf')`
}

// Je Tabelle eine Zeile als Service-Rolle (Besitzer) einfügen.
const rows: Record<string, (tx: Tx, uid: string) => Promise<unknown>> = {
    mail_inbox: (tx, uid) => insertInbox(tx, uid),
    mail_connection: (tx, uid) => tx`
        insert into mail_connection (user_id, imap_host, imap_port, username, password_enc)
        values (${uid}, 'imap.example.invalid', 993, 'a@example.invalid', 'verschluesselt')`,
    mail_scan_state: (tx, uid) => tx`
        insert into mail_scan_state (user_id, folder, uidvalidity, last_uid) values (${uid}, 'INBOX', '123', 5)`,
    mail_senders: (tx, uid) => tx`
        insert into mail_senders (user_id, pattern, label, source) values (${uid}, '@paypal.de', 'PayPal', 'start')`,
}

describe('RLS ohne Policies', () => {
    for (const [table, insert] of Object.entries(rows)) {
        dbTest(`authenticated sieht keine Zeile in ${table}`, async (tx) => {
            await load(tx)
            const uid = await makeUser(tx)
            await asAdmin(tx)
            await insert(tx, uid)
            const [own] = await tx.unsafe(`select count(*)::int as n from ${table}`)
            expect(own.n).toBe(1)
            await asUser(tx, uid)
            const [seen] = await tx.unsafe(`select count(*)::int as n from ${table}`)
            expect(seen.n).toBe(0)
        })
    }

    dbTest('authenticated darf nicht einfügen', async (tx) => {
        await load(tx)
        const uid = await makeUser(tx)
        await asUser(tx, uid)
        const msg = await sqlError(tx, (sp) => insertInbox(sp, uid))
        expect(msg).toMatch(/row-level security|permission denied/)
    })
})

describe('Tabellenrechte', () => {
    for (const table of ['mail_inbox', 'mail_connection']) {
        dbTest(`authenticated hat ohne Grant keinen Zugriff auf ${table} (42501)`, async (tx) => {
            await loadMigration(tx, 'drizzle/0015_mail_inbox.sql')
            const uid = await makeUser(tx)
            await asUser(tx, uid)
            let code = ''
            try {
                await tx.savepoint(async (sp) => { await sp.unsafe(`select count(*) from ${table}`) })
            } catch (e) {
                code = (e as { code?: string }).code ?? ''
            }
            expect(code).toBe('42501')
        })
    }
})

describe('mail_inbox', () => {
    dbTest('message_id ist je Nutzer eindeutig', async (tx) => {
        await load(tx)
        const uid = await makeUser(tx)
        await asAdmin(tx)
        await insertInbox(tx, uid)
        let code = ''
        try {
            await tx.savepoint(async (sp) => { await insertInbox(sp as unknown as Tx, uid) })
        } catch (e) {
            code = (e as { code?: string }).code ?? ''
        }
        expect(code).toBe('23505')
    })

    dbTest('derselbe message_id bei einem anderen Nutzer ist erlaubt', async (tx) => {
        await load(tx)
        const a = await makeUser(tx)
        const b = await makeUser(tx)
        await asAdmin(tx)
        await insertInbox(tx, a)
        await insertInbox(tx, b)
    })

    dbTest('status und matched_rule werden geprüft, Standardwerte greifen', async (tx) => {
        await load(tx)
        const uid = await makeUser(tx)
        await asAdmin(tx)
        await insertInbox(tx, uid)
        const [row] = await tx`select status, fetch_attempts from mail_inbox`
        expect(row.status).toBe('offen')
        expect(row.fetch_attempts).toBe(0)
        expect(await sqlError(tx, (sp) => sp`update mail_inbox set status = 'kaputt'`)).toMatch(/check constraint/)
        expect(await sqlError(tx, (sp) => sp`update mail_inbox set matched_rule = 'kaputt'`)).toMatch(/check constraint/)
    })
})
