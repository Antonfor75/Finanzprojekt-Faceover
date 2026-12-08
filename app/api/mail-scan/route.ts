import { NextResponse, type NextRequest } from 'next/server'
import { createInboxStore } from '@/lib/mailImport/store'
import { createImapPort } from '@/lib/mailImport/imap'
import { supabaseAdmin } from '@/utils/supabase/admin'
import { runDailyMailScan } from './cron'

/**
 * Täglicher Lauf (vercel.json): scannt alle verbundenen Postfächer nach Rechnungs-Mails und räumt
 * alte abgeschlossene Merker auf. Aufruf mit "Authorization: Bearer <CRON_SECRET>".
 * Die Antwort enthält nur Zahlen.
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(request: NextRequest) {
    const secret = process.env.CRON_SECRET
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
        return NextResponse.json({ error: 'Nicht erlaubt.' }, { status: 401 })
    }
    try {
        const result = await runDailyMailScan({
            store: createInboxStore(),
            port: createImapPort(),
            getUser: async id => {
                const { data, error } = await supabaseAdmin.auth.admin.getUserById(id)
                if (error) throw new Error('getUserById failed')
                return data.user
            },
        })
        return NextResponse.json(result)
    } catch (error) {
        console.error('mail-scan cron failed', error instanceof Error ? error.name : 'unknown')
        return NextResponse.json({ error: 'Fehler.' }, { status: 500 })
    }
}
