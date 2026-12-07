// Spielt NUR drizzle/0015_mail_inbox.sql ein (Rechnungen per Mail: Tabellen mail_connection,
// mail_scan_state, mail_inbox und mail_senders, RLS an und bewusst ohne Policies — Zugriff nur über
// die Service-Rolle). Legt nur neue Tabellen an, fasst keine bestehenden an.
//
//   node scripts/apply-0015-mail-inbox.mjs --dry-run   # in einer Transaktion anlegen, prüfen, ROLLBACK
//   node scripts/apply-0015-mail-inbox.mjs             # wirklich einspielen
//
// Nicht über `drizzle-kit migrate` — die Migrations-Buchführung ist hier leer.
// Der Direkt-Host aus DATABASE_URL ist nur per IPv6 erreichbar; ohne IPv6 auf den
// Session-Pooler (IPv4) ausweichen: POOLER_HOST=aws-1-eu-west-1.pooler.supabase.com
import 'dotenv/config'
import fs from 'node:fs/promises'
import postgres from 'postgres'

const dryRun = process.argv.includes('--dry-run')

function connectionUrl() {
    const url = new URL(process.env.DATABASE_URL)
    const poolerHost = process.env.POOLER_HOST
    if (poolerHost && url.hostname.startsWith('db.')) {
        const ref = url.hostname.split('.')[1]
        url.hostname = poolerHost
        url.username = `postgres.${ref}`
    }
    return url.toString()
}

const sql = postgres(connectionUrl(), { ssl: 'require', max: 1, onnotice: () => {} })

async function runMigration(tx) {
    const file = await fs.readFile('drizzle/0015_mail_inbox.sql', 'utf-8')
    for (const stmt of file.split('--> statement-breakpoint')) {
        const trimmed = stmt.trim()
        if (!trimmed) continue
        await tx.unsafe(trimmed)
        console.log('OK:', trimmed.split('\n').find(l => l && !l.startsWith('--'))?.slice(0, 80))
    }
}

async function check(db) {
    const tables = ['mail_connection', 'mail_scan_state', 'mail_inbox', 'mail_senders']
    const rls = await db`
        select c.relname, c.relrowsecurity as rls,
               (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)::int as policies
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any(${tables})`
    console.log('\nTabellen:', rls)
    return rls.length === tables.length && rls.every(r => r.rls && r.policies === 0)
}

class Rollback extends Error {}

try {
    // Prüfung und Schema-Reload laufen INNERHALB der Transaktion: schlägt die Prüfung fehl, wird nichts übernommen.
    try {
        await sql.begin(async (tx) => {
            await runMigration(tx)
            if (!(await check(tx))) throw new Error('Prüfung fehlgeschlagen')
            await tx`NOTIFY pgrst, 'reload schema'`
            if (dryRun) throw new Rollback()
        })
    } catch (e) {
        if (!(e instanceof Rollback)) throw e
    }
    console.log(dryRun
        ? '\nROLLBACK — Dry-Run fertig, alles zurückgerollt, die DB ist unverändert.'
        : '\nEingespielt, Schema-Cache neu geladen.')
} finally {
    await sql.end()
}
