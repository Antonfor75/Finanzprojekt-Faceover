import { supabaseAdmin } from '@/utils/supabase/admin'
import type { ConnectionRow, InboxRow, InboxStore } from './types'

// Service-Rolle: auth.uid() ist NULL, darum wird user_id überall ausdrücklich gesetzt und gefiltert.

function fail(op: string, error: { code?: string } | null): never {
    // Nie error.message loggen/werfen (kann Daten enthalten): nur Vorgang und Code.
    throw new Error(`mail store ${op} failed${error?.code ? ` (${error.code})` : ''}`)
}

type InboxDbRow = {
    id: string; user_id: string; message_id: string; folder: string; uid: number | string; uidvalidity: string
    from_address: string; from_name: string | null; subject: string | null; received_at: string; has_pdf: boolean
    matched_rule: InboxRow['matchedRule']; status: InboxRow['status']; fetch_attempts: number
}

function toInboxRow(r: InboxDbRow): InboxRow {
    return {
        id: r.id, userId: r.user_id, messageId: r.message_id, folder: r.folder, uid: Number(r.uid),
        uidValidity: r.uidvalidity, fromAddress: r.from_address, fromName: r.from_name,
        subject: r.subject ?? '', receivedAt: new Date(r.received_at), hasPdf: r.has_pdf,
        matchedRule: r.matched_rule, status: r.status, fetchAttempts: r.fetch_attempts,
    }
}

export function createInboxStore(): InboxStore {
    const db = supabaseAdmin
    return {
        async getConnection(userId) {
            const { data, error } = await db.from('mail_connection').select('*').eq('user_id', userId).maybeSingle()
            if (error) fail('getConnection', error)
            if (!data) return null
            return {
                userId: data.user_id, host: data.imap_host, port: data.imap_port, username: data.username,
                passwordEnc: data.password_enc, enabled: data.enabled,
                lastScanAt: data.last_scan_at ? new Date(data.last_scan_at) : null,
            } satisfies ConnectionRow
        },
        async saveConnection(row) {
            const { error } = await db.from('mail_connection').upsert({
                user_id: row.userId, imap_host: row.host, imap_port: row.port, username: row.username,
                password_enc: row.passwordEnc, enabled: row.enabled, last_error: null,
                updated_at: new Date().toISOString(),
            }, { onConflict: 'user_id' })
            if (error) fail('saveConnection', error)
        },
        async markScan(userId, at, err) {
            const { error } = await db.from('mail_connection')
                .update({ last_scan_at: at.toISOString(), last_error: err }).eq('user_id', userId)
            if (error) fail('markScan', error)
        },
        async markScanError(userId, err) {
            const { error } = await db.from('mail_connection').update({ last_error: err }).eq('user_id', userId)
            if (error) fail('markScanError', error)
        },
        async listUsersWithConnection() {
            const { data, error } = await db.from('mail_connection').select('user_id').eq('enabled', true)
            if (error) fail('listUsersWithConnection', error)
            return (data ?? []).map(r => r.user_id as string)
        },
        async getState(userId, folder) {
            const { data, error } = await db.from('mail_scan_state').select('uidvalidity,last_uid')
                .eq('user_id', userId).eq('folder', folder).maybeSingle()
            if (error) fail('getState', error)
            return data ? { uidValidity: data.uidvalidity, lastUid: Number(data.last_uid) } : null
        },
        async setState(userId, folder, uidValidity, lastUid) {
            const { error } = await db.from('mail_scan_state').upsert({
                user_id: userId, folder, uidvalidity: uidValidity, last_uid: lastUid,
                updated_at: new Date().toISOString(),
            }, { onConflict: 'user_id,folder' })
            if (error) fail('setState', error)
        },
        async listSenderPatterns(userId) {
            const { data, error } = await db.from('mail_senders').select('pattern').eq('user_id', userId)
            if (error) fail('listSenderPatterns', error)
            return (data ?? []).map(r => r.pattern as string)
        },
        async addSender(userId, pattern, label, source) {
            const { error } = await db.from('mail_senders').upsert(
                { user_id: userId, pattern, label, source },
                { onConflict: 'user_id,pattern', ignoreDuplicates: true },
            )
            if (error) fail('addSender', error)
        },
        async upsertMarker(row) {
            const { data, error } = await db.from('mail_inbox').upsert({
                user_id: row.userId, message_id: row.messageId, folder: row.folder, uid: row.uid,
                uidvalidity: row.uidValidity, from_address: row.fromAddress, from_name: row.fromName,
                subject: row.subject, received_at: row.receivedAt.toISOString(), has_pdf: row.hasPdf,
                matched_rule: row.matchedRule,
            }, { onConflict: 'user_id,message_id', ignoreDuplicates: true }).select('id')
            if (error) fail('upsertMarker', error)
            return data && data.length > 0 ? 'neu' : 'vorhanden'
        },
        async listOpen(userId, limit) {
            const { data, error } = await db.from('mail_inbox').select('*').eq('user_id', userId)
                .eq('status', 'offen').order('received_at', { ascending: true }).limit(limit)
            if (error) fail('listOpen', error)
            return (data ?? []).map(r => toInboxRow(r as InboxDbRow))
        },
        async getMarker(userId, id) {
            const { data, error } = await db.from('mail_inbox').select('*').eq('user_id', userId).eq('id', id).maybeSingle()
            if (error) fail('getMarker', error)
            return data ? toInboxRow(data as InboxDbRow) : null
        },
        async setStatus(userId, id, status) {
            const { error } = await db.from('mail_inbox').update({
                status, completed_at: status === 'abgeschlossen' ? new Date().toISOString() : null,
            }).eq('user_id', userId).eq('id', id)
            if (error) fail('setStatus', error)
        },
        async bumpAttempts(userId, id) {
            const { data, error } = await db.from('mail_inbox').select('fetch_attempts')
                .eq('user_id', userId).eq('id', id).maybeSingle()
            if (error) fail('bumpAttempts', error)
            if (!data) return
            const { error: e2 } = await db.from('mail_inbox').update({ fetch_attempts: data.fetch_attempts + 1 })
                .eq('user_id', userId).eq('id', id)
            if (e2) fail('bumpAttempts', e2)
        },
        async deleteCompletedBefore(cutoff) {
            const { data, error } = await db.from('mail_inbox').delete()
                .eq('status', 'abgeschlossen').lt('completed_at', cutoff.toISOString()).select('id')
            if (error) fail('deleteCompletedBefore', error)
            return data?.length ?? 0
        },
    }
}
