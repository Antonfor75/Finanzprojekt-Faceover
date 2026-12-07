// Verbindet das Gmail-Postfach mit dem Rechnungs-Import (Einrichtung, einmalig).
//
//   npx tsx scripts/mail-connect.ts [--url https://andere-adresse.de]
//
// Fragt im eigenen Terminal ab: Anmeldung der Web-App (E-Mail + Passwort), Gmail-Adresse und
// das Gmail-App-Passwort. Passwörter werden beim Tippen nicht angezeigt. Nichts davon wird
// gespeichert oder ausgegeben; das App-Passwort geht nur per HTTPS an die Route
// /api/mail-inbox/connect und wird dort verschlüsselt abgelegt.
import 'dotenv/config'
import readline from 'node:readline'
import { createClient } from '@supabase/supabase-js'

const DEFAULT_URL = 'https://melinasbudgetplaner.vercel.app'

const MESSAGES: Record<string, string> = {
    not_enabled: 'Der Import ist für dieses Konto nicht freigeschaltet (erst enable-mail-import.mjs ausführen).',
    disabled: 'Der Import ist abgeschaltet (MAIL_IMPORT_ENABLED=1 in Vercel setzen und neu ausrollen).',
    mailbox_auth: 'Gmail hat die Anmeldung abgelehnt. Adresse und App-Passwort prüfen und IMAP in Gmail aktivieren.',
    bad_request: 'Die Eingaben wurden abgelehnt.',
    unauthorized: 'Die Anmeldung an der Web-App ist abgelaufen oder ungültig.',
}

function parseUrl(): string {
    const i = process.argv.indexOf('--url')
    const value = i >= 0 ? process.argv[i + 1] : DEFAULT_URL
    if (!value || !/^https?:\/\//.test(value)) throw new Error('--url braucht eine Adresse wie https://beispiel.de')
    return value.replace(/\/+$/, '')
}

/** Eine Zeile lesen; bei `hidden` wird die Eingabe nicht auf dem Bildschirm gezeigt. */
function ask(question: string, hidden = false): Promise<string> {
    return new Promise((resolve) => {
        let muted = false
        const output = {
            write: (chunk: string) => { if (!muted) process.stdout.write(chunk); return true },
        } as unknown as NodeJS.WritableStream
        const rl = readline.createInterface({ input: process.stdin, output, terminal: true })
        rl.question(question, (answer) => {
            rl.close()
            if (hidden) process.stdout.write('\n')
            resolve(answer)
        })
        muted = hidden
    })
}

async function main() {
    const webUrl = parseUrl()
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    if (!supabaseUrl || !anonKey) throw new Error('NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY fehlen in .env')

    console.log(`Verbinde mit ${webUrl}\n`)
    const email = (await ask('E-Mail der Web-App: ')).trim()
    const appPassword = await ask('Passwort der Web-App: ', true)
    const gmail = (await ask('Gmail-Adresse: ')).trim()
    const gmailAppPassword = await ask('Gmail-App-Passwort: ', true)

    const supabase = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const { data, error } = await supabase.auth.signInWithPassword({ email, password: appPassword })
    if (error || !data.session) throw new Error('Anmeldung an der Web-App fehlgeschlagen.')

    const res = await fetch(`${webUrl}/api/mail-inbox/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
        body: JSON.stringify({ host: 'imap.gmail.com', port: 993, username: gmail, password: gmailAppPassword.replace(/\s+/g, '') }),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean; kind?: string } | null
    if (res.ok && json?.ok) {
        console.log('\nFertig: Das Postfach ist verbunden.')
        return
    }
    throw new Error(MESSAGES[json?.kind ?? ''] ?? `Fehlgeschlagen (HTTP ${res.status}).`)
}

main().catch((e) => {
    console.error('\n' + (e instanceof Error ? e.message : 'Unbekannter Fehler.'))
    process.exit(1)
})
