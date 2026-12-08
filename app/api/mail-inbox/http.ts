import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@supabase/supabase-js'

/** Gemeinsame HTTP-Hilfen der Handy-Routen unter /api/mail-inbox. */

/** Herkunft der Capacitor-WebView der Handy-App. Nur sie darf diese Routen aus einem Browser-Kontext aufrufen. */
const APP_ORIGIN = 'https://localhost'

export function corsHeaders(request: NextRequest, methods: string): Record<string, string> {
    const headers: Record<string, string> = { Vary: 'Origin' }
    if (request.headers.get('origin') === APP_ORIGIN) {
        headers['Access-Control-Allow-Origin'] = APP_ORIGIN
        headers['Access-Control-Allow-Headers'] = 'authorization, content-type'
        headers['Access-Control-Allow-Methods'] = methods
        headers['Access-Control-Max-Age'] = '86400'
    }
    return headers
}

export function optionsResponse(request: NextRequest) {
    return new NextResponse(null, { status: 204, headers: { ...corsHeaders(request, 'GET, POST, OPTIONS'), 'Cache-Control': 'no-store' } })
}

/** Token frisch beim Auth-Server prüfen (nicht nur die Signatur) — so gilt eine Abschaltung sofort. */
export async function getUser(jwt: string) {
    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await supabase.auth.getUser(jwt)
    return error ? null : data.user
}

export function respond(request: NextRequest, reply: { status: number; json: object }) {
    return NextResponse.json(reply.json, {
        status: reply.status,
        headers: { ...corsHeaders(request, 'GET, POST, OPTIONS'), 'Cache-Control': 'no-store' },
    })
}
