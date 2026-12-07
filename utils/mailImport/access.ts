/**
 * Freischaltung und Notschalter für den Rechnungs-Import per Mail.
 */

/** Freigeschaltet? Nur app_metadata zählt — user_metadata kann jeder Nutzer selbst setzen. */
export function hasMailImport(user: { app_metadata?: Record<string, unknown> | null } | null | undefined): boolean {
    return user?.app_metadata?.mail_import === true
}

/** Notschalter: Feature ist nur aktiv, wenn MAIL_IMPORT_ENABLED genau '1' ist. */
export function isMailImportOn(env: Record<string, string | undefined> = process.env): boolean {
    return env.MAIL_IMPORT_ENABLED === '1'
}
