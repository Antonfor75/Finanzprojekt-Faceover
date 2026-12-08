export type MatchedRule = 'absender' | 'pdf' | 'betreff'
export type CandidateMeta = { fromAddress: string; subject: string; hasPdf: boolean }

/** Form des Body-Struktur-Baums von imapflow. */
export type BodyStructureNode = {
    type?: string
    parameters?: Record<string, string>
    dispositionParameters?: Record<string, string>
    childNodes?: BodyStructureNode[]
}

export const SUBJECT_KEYWORDS: readonly string[] = [
    'rechnung', 'rechnungsbeleg', 'beitrag', 'beitragsrechnung', 'lastschrift', 'abbuchung',
    'zahlung', 'vorabankuendigung', 'mandat', 'invoice', 'receipt', 'quittung', 'abo',
    'monatsrechnung', 'kontoauszug', 'mitgliedsbeitrag',
]

export const FREEMAIL_DOMAINS: readonly string[] = [
    'gmail.com', 'googlemail.com', 'web.de', 'gmx.de', 'gmx.net', 'outlook.com', 'outlook.de',
    'hotmail.com', 'hotmail.de', 'live.com', 'icloud.com', 'me.com', 'yahoo.com', 'yahoo.de',
    't-online.de', 'freenet.de', 'posteo.de', 'mailbox.org', 'aol.com',
]

/** Startbelegung für mail_senders. Bewusst leer, bis die echten Absender bekannt sind (Task 9). */
export const START_SENDERS: readonly { pattern: string; label: string }[] = []

export function normalizeAddress(raw: string): string {
    return raw.toLowerCase().replace(/\s+/g, '')
}

function normalizeText(s: string): string {
    return s.toLowerCase()
        .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
}

export function senderMatches(address: string, pattern: string): boolean {
    const a = normalizeAddress(address)
    const p = normalizeAddress(pattern)
    if (!a || !p) return false
    if (p.startsWith('@')) {
        const at = a.lastIndexOf('@')
        if (at < 0) return false
        const domain = a.slice(at + 1)
        const want = p.slice(1)
        if (!want || !domain) return false
        return domain === want || domain.endsWith('.' + want)
    }
    return a === p
}

export function validateSenderPattern(raw: string): string | null {
    const p = normalizeAddress(raw ?? '')
    if (!p || p.length > 254 || !p.includes('@')) return null
    if (p.startsWith('@')) {
        const domain = p.slice(1)
        if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return null
        // Freemail-Domain samt Subdomains ablehnen, aber nicht "@notgmail.com".
        if (FREEMAIL_DOMAINS.some(f => domain === f || domain.endsWith('.' + f))) return null
    }
    return p
}

export function hasPdfPart(structure: BodyStructureNode | undefined): boolean {
    if (!structure) return false
    const type = (structure.type ?? '').toLowerCase()
    if (type === 'application/pdf') return true
    const name = structure.dispositionParameters?.filename ?? structure.parameters?.name ?? ''
    if (name.toLowerCase().endsWith('.pdf')) return true
    return (structure.childNodes ?? []).some(hasPdfPart)
}

export function matchCandidate(meta: CandidateMeta, senderPatterns: string[]): MatchedRule | null {
    if (senderPatterns.some(p => senderMatches(meta.fromAddress, p))) return 'absender'
    if (meta.hasPdf) return 'pdf'
    const subject = normalizeText(meta.subject ?? '')
    if (SUBJECT_KEYWORDS.some(k => subject.includes(normalizeText(k)))) return 'betreff'
    return null
}
