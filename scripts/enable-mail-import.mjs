// Schaltet den Rechnungs-Import per Mail für ein Konto frei (oder wieder aus).
//
//   node scripts/enable-mail-import.mjs <email>          # einschalten
//   node scripts/enable-mail-import.mjs <email> --off    # ausschalten
//
// Setzt app_metadata.mail_import mit dem Service-Role-Schlüssel aus .env. Vorhandene
// Metadaten (z. B. receipt_scan) bleiben erhalten: erst lesen, dann zusammenführen.
import 'dotenv/config'
import { createClient } from '@supabase/supabase-js'

const off = process.argv.includes('--off')
const email = process.argv.slice(2).find(a => !a.startsWith('--'))
if (!email) {
    console.error('Aufruf: node scripts/enable-mail-import.mjs <email> [--off]')
    process.exit(1)
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
    console.error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY fehlen in .env')
    process.exit(1)
}
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })

async function findUser(wanted) {
    for (let page = 1; page <= 50; page++) {
        const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
        if (error) throw new Error('Nutzerliste konnte nicht gelesen werden.')
        const hit = data.users.find(u => u.email?.toLowerCase() === wanted.toLowerCase())
        if (hit) return hit
        if (data.users.length < 200) return null
    }
    return null
}

const user = await findUser(email)
if (!user) {
    console.error('Kein Konto mit dieser E-Mail gefunden.')
    process.exit(1)
}
const merged = { ...(user.app_metadata ?? {}), mail_import: !off }
const { error } = await admin.auth.admin.updateUserById(user.id, { app_metadata: merged })
if (error) {
    console.error('Speichern fehlgeschlagen.')
    process.exit(1)
}
console.log(`Rechnungs-Import per Mail ist für ${email} jetzt ${off ? 'AUS' : 'AN'}.`)
console.log('Metadaten-Schlüssel:', Object.keys(merged).join(', '))
