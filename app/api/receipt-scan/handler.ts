import { GeminiError, type GeminiFile } from '@/utils/receiptScan/gemini'
import type { analyzeReceipt } from '@/utils/receiptScan/analyze'
import { hasReceiptScan } from '@/utils/receiptScan/access'

/**
 * Bon-Auswertung für die Handy-App: Bild(er) rein, Ergebnis raus — es wird nichts gespeichert
 * (kein Bild, keine Zeile in pending_receipts). Die Handy-App darf den Gemini-Schlüssel nicht
 * kennen, deshalb ruft sie diese Route mit ihrem Supabase-Login auf.
 *
 * Reine Logik ohne Next-Objekte, damit sie sich testen lässt; route.ts verdrahtet sie.
 */

export const MAX_FILES = 4
/** Vercel lehnt Anfragen über 4,5 MB ab — Base64 zusammen darf also höchstens so groß sein. */
export const MAX_BASE64_CHARS = 4_000_000
/** Zeit für Lesen + Selbstkorrektur, mit Luft bis maxDuration = 90 s (route.ts). */
export const ANALYSIS_BUDGET_MS = 80_000
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])

export type ScanErrorKind = 'unauthorized' | 'not_enabled' | 'bad_request' | 'quota' | 'config' | 'failed'

type Deps = {
    getUser: (jwt: string) => Promise<{ app_metadata?: Record<string, unknown> | null } | null>
    analyze: typeof analyzeReceipt
    now?: () => number
}

type Reply = { status: number; json: object }

const fail = (status: number, kind: ScanErrorKind, message: string): Reply => ({ status, json: { ok: false, kind, message } })

function parseFiles(body: unknown): GeminiFile[] | string {
    const files = (body as { files?: unknown } | null)?.files
    if (!Array.isArray(files) || files.length === 0) return 'Kein Bild zum Auswerten.'
    if (files.length > MAX_FILES) return `Höchstens ${MAX_FILES} Bilder pro Bon.`
    let chars = 0
    const out: GeminiFile[] = []
    for (const f of files) {
        const mimeType = (f as { mimeType?: unknown })?.mimeType
        const base64 = (f as { base64?: unknown })?.base64
        if (typeof mimeType !== 'string' || !ALLOWED_TYPES.has(mimeType)) return 'Nur Fotos (JPG, PNG, WebP) oder PDF.'
        if (typeof base64 !== 'string' || base64.length === 0) return 'Ein Bild ist leer.'
        chars += base64.length
        out.push({ mimeType, base64 })
    }
    if (chars > MAX_BASE64_CHARS) return 'Die Bilder sind zu groß.'
    return out
}

export async function handleReceiptScan(input: { authHeader: string | null; body: unknown }, deps: Deps): Promise<Reply> {
    const jwt = /^Bearer\s+(\S+)$/i.exec(input.authHeader ?? '')?.[1]
    if (!jwt) return fail(401, 'unauthorized', 'Nicht angemeldet.')

    const user = await deps.getUser(jwt).catch(() => null)
    if (!user) return fail(401, 'unauthorized', 'Nicht angemeldet.')
    if (!hasReceiptScan(user)) return fail(403, 'not_enabled', 'Der Kassenbon-Scan ist für dein Konto nicht freigeschaltet.')

    const files = parseFiles(input.body)
    if (typeof files === 'string') return fail(400, 'bad_request', files)

    const now = deps.now ?? Date.now
    try {
        const { result, findings, model } = await deps.analyze(files, { deadlineAt: now() + ANALYSIS_BUDGET_MS })
        return { status: 200, json: { ok: true, result, findings, model } }
    } catch (err) {
        if (err instanceof GeminiError) {
            const status = err.kind === 'quota' ? 429 : err.kind === 'config' ? 503 : 502
            // Konfigurationsfehler nennen Umgebungsvariablen (GEMINI_API_KEY): die gehören nicht in die Antwort an die App.
            if (err.kind === 'config') {
                console.error('[receipt-scan] Konfiguration:', err.message)
                return fail(status, 'config', 'Die Online-Auswertung ist gerade nicht verfügbar.')
            }
            return fail(status, err.kind, err.message)
        }
        console.error('[receipt-scan] Auswertung:', err)
        return fail(502, 'failed', 'Die Auswertung ist fehlgeschlagen.')
    }
}
