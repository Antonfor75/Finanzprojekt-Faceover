import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { analyzeReceipt } from '@/utils/receiptScan/analyze'
import { handleReceiptScan } from './handler'

/**
 * Bon-Auswertung für die Handy-App (siehe handler.ts). Läuft synchron: Bild(er) rein, Ergebnis
 * raus — Flash-Lite liest, bei Summen-Fehler prüft Flash nach.
 */
export const maxDuration = 90

/** Herkunft der Capacitor-WebView der Handy-App. Nur sie darf diese Route aus einem Browser-Kontext aufrufen. */
const APP_ORIGIN = 'https://localhost'

function corsHeaders(request: NextRequest): Record<string, string> {
    const headers: Record<string, string> = { Vary: 'Origin' }
    if (request.headers.get('origin') === APP_ORIGIN) {
        headers['Access-Control-Allow-Origin'] = APP_ORIGIN
        headers['Access-Control-Allow-Headers'] = 'authorization, content-type'
        headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS'
        headers['Access-Control-Max-Age'] = '86400'
    }
    return headers
}

export function OPTIONS(request: NextRequest) {
    return new NextResponse(null, { status: 204, headers: corsHeaders(request) })
}

/** Token frisch beim Auth-Server prüfen (nicht nur die Signatur) — so gilt eine Abschaltung sofort. */
async function getUser(jwt: string) {
    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await supabase.auth.getUser(jwt)
    return error ? null : data.user
}

export async function POST(request: NextRequest) {
    const authHeader = request.headers.get('authorization')
    // Erst anmelden, dann parsen: anonyme Aufrufer sollen keine bis zu 4,5 MB Body verarbeiten lassen.
    const body = /^Bearer\s+\S+$/i.test(authHeader ?? '') ? await request.json().catch(() => null) : null
    const { status, json } = await handleReceiptScan(
        { authHeader, body },
        { getUser, analyze: analyzeReceipt },
    )
    return NextResponse.json(json, { status, headers: corsHeaders(request) })
}
