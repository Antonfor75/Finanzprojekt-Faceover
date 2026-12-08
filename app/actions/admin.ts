'use server'

import { supabaseAdmin } from '@/utils/supabase/admin'
import { assertAdmin } from '@/utils/adminGuard'
import { removeAllReceiptImages } from '@/lib/receiptScanStorage'
import { DELETION_FLAG, endUserSharing } from '@/utils/accountDeletion'

export async function getUsers() {
    try {
        await assertAdmin()

        const { data: { users }, error } = await supabaseAdmin.auth.admin.listUsers()

        if (error) {
            console.error('Error fetching users:', error)
            throw new Error(error.message)
        }

        return { success: true, users }
    } catch (error: any) {
        return { success: false, error: error.message }
    }
}

/**
 * Kassenbon-Scan (Gemini) für ein Konto ein-/ausschalten. Steht in app_metadata, das nur die
 * Service-Role ändern kann — der Nutzer selbst nicht. GoTrue führt app_metadata zusammen,
 * provider/providers bleiben also erhalten. Gleiche Aktion wie "setReceiptScan" in der
 * chef-admin Edge Function der Chefansicht-App.
 */
export async function setReceiptScan(userId: string, enabled: boolean) {
    try {
        await assertAdmin()
        if (!userId) throw new Error('userId fehlt.')
        const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { app_metadata: { receipt_scan: enabled } })
        if (error) throw new Error(error.message)
        if (!enabled) {
            // Ausgeschaltet: offene Bons samt Fotos weg — sie ließen sich ohnehin nicht mehr öffnen.
            await removeAllReceiptImages(userId)
            const { error: delError } = await supabaseAdmin.from('pending_receipts').delete().eq('user_id', userId)
            if (delError) throw new Error(delError.message)
            // Freunde und geteilte Einkäufe gibt es nur mit Scan-Freischaltung: Freundschaft und Teilungen enden sofort.
            await endUserSharing(supabaseAdmin, userId)
        }
        return { success: true as const }
    } catch (error) {
        return { success: false as const, error: error instanceof Error ? error.message : 'Unbekannter Fehler' }
    }
}

/**
 * Ein vom Nutzer gelöschtes Konto (Frist läuft noch, siehe utils/accountDeletion.ts) wieder
 * freigeben: Sperre weg, Löschvermerk weg — alle Daten sind noch da. Nur der Admin kann das.
 */
export async function restoreDeletedAccount(userId: string) {
    try {
        await assertAdmin()
        if (!userId) throw new Error('userId fehlt.')
        // null entfernt den Schlüssel aus app_metadata (GoTrue führt zusammen).
        const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
            ban_duration: 'none',
            app_metadata: { [DELETION_FLAG]: null },
        })
        if (error) throw new Error(error.message)
        return { success: true as const }
    } catch (error) {
        return { success: false as const, error: error instanceof Error ? error.message : 'Unbekannter Fehler' }
    }
}

export async function createUser(email: string, password: string) {
    try {
        await assertAdmin()

        const { data, error } = await supabaseAdmin.auth.admin.createUser({
            email,
            password,
            email_confirm: true // Auto-confirm the email
        })

        if (error) {
            console.error('Error creating user:', error)
            throw new Error(error.message)
        }

        return { success: true, user: data.user }
    } catch (error: any) {
        return { success: false, error: error.message }
    }
}

// Alle user-bezogenen Tabellen, Kinder vor Eltern (Fremdschluessel).
// Muss identisch zu USER_TABLES in der Chefansicht-App bleiben
// (supabase/functions/chef-admin/index.ts) — Web und App loeschen dasselbe.
const USER_TABLES = [
    // Rechnungen per Mail (0015): nur Verweise, keine Fremdschlüssel; das gespeicherte Postfach-Passwort muss mit dem Konto weg.
    'mail_inbox',
    'mail_scan_state',
    'mail_senders',
    'mail_connection',
    'pending_receipts',
    'receipt_items',
    'product_aliases',
    'products',
    'fun_group_expenses',
    'fun_income_entries',
    'fun_groups',
    'fun_accounts_v2',
    'account_transactions',
    'budget_logs',
    'expenses',
    'fixed_costs',
    'accounts',
    'settings',
    'income_sources',
] as const

/** Loescht alle Daten eines Users, laesst den Account selbst stehen. */
async function wipeUserData(userId: string) {
    // Bonbilder offener Kassenbons (Storage) zuerst — die Zeilen dazu verschwinden gleich mit.
    await removeAllReceiptImages(userId).catch((e) => console.warn('Bonbilder löschen:', e))
    // Freundschaft und Teilungen zuerst beenden: sonst zeigt die Kopie des Freundes auf eine gelöschte Ausgabe.
    await endUserSharing(supabaseAdmin, userId)
    // Nacheinander, nicht parallel: die Reihenfolge Kinder-vor-Eltern haelt nur so.
    for (const table of USER_TABLES) {
        const { error } = await supabaseAdmin.from(table).delete().eq('user_id', userId)
        // Eine Tabelle, die es (noch) nicht gibt, darf den Reset nicht kippen.
        if (error && error.code !== '42P01') {
            throw new Error(`${table}: ${error.message}`)
        }
    }
}

export async function deleteUserData(userId: string) {
    try {
        await assertAdmin()

        // 1. Delete all related data
        await wipeUserData(userId)

        // 2. Delete the user from Auth
        const { error } = await supabaseAdmin.auth.admin.deleteUser(userId)

        if (error) {
            console.error('Error deleting auth user:', error)
            throw new Error(error.message)
        }

        return { success: true }
    } catch (error: any) {
        console.error('Delete user failed:', error)
        return { success: false, error: error.message }
    }
}

export async function resetUserData(userId: string) {
    try {
        await assertAdmin()

        // Delete all data but KEEP the user
        await wipeUserData(userId)

        return { success: true }
    } catch (error: any) {
        console.error('Reset user failed:', error)
        return { success: false, error: error.message }
    }
}

import fs from 'fs/promises'
import path from 'path'

export async function getSchemaDiagram() {
    try {
        await assertAdmin()

        const schemaPath = path.join(process.cwd(), 'src', 'db', 'schema.ts')
        const content = await fs.readFile(schemaPath, 'utf-8')

        // Simple Regex parsing for Drizzle schema
        // This is a basic parser and might need adjustment if schema style changes significantly
        const tableRegex = /export const (\w+) = pgTable\('(\w+)', \{([\s\S]*?)\}\);/g

        let mermaidCode = 'erDiagram\n'
        let match;

        // Standard User definition (since it's auth.users and not in schema file usually)
        mermaidCode += `
    USERS ||--o{ EXPENSES : "has"
    USERS ||--o{ FIXED_COSTS : "has"
    USERS ||--o{ ACCOUNTS : "has"
    USERS ||--o{ SETTINGS : "has"
    USERS ||--o{ INCOME_SOURCES : "has"
    USERS ||--o{ BUDGET_LOGS : "logs"

    USERS {
        uuid id PK
        string email
    }
`

        while ((match = tableRegex.exec(content)) !== null) {
            const tableName = match[2].toUpperCase()
            const body = match[3]

            mermaidCode += `    ${tableName} {\n`

            const columnRegex = /(\w+): \w+\('(\w+)'/g
            let colMatch;
            while ((colMatch = columnRegex.exec(body)) !== null) {
                const colName = colMatch[2]
                // Simple type inference (could be improved)
                let type = 'string'
                if (colName.includes('id')) type = 'uuid/serial'
                if (colName.includes('amount')) type = 'numeric'
                if (colName.includes('date') || colName.includes('at')) type = 'timestamp'

                // Mark PK/FK
                let suffix = ''
                if (colName === 'id') suffix = ' PK'
                if (colName === 'user_id') suffix = ' FK'

                mermaidCode += `        ${type} ${colName}${suffix}\n`
            }
            mermaidCode += `    }\n`
        }

        return { success: true, diagram: mermaidCode }
    } catch (error: any) {
        console.error('Schema parsing failed:', error)
        return { success: false, error: error.message }
    }
}
