import type { ConnectionRow, InboxRow, InboxStore } from './types'

/** In-Memory-InboxStore, nur für Tests. */
export function createFakeStore(): InboxStore & {
    connections: Map<string, ConnectionRow>
    markers: InboxRow[]
    senders: { userId: string; pattern: string; label: string | null; source: string }[]
    scans: { userId: string; at: Date | null; error: string | null }[]
    states: Map<string, { uidValidity: string; lastUid: number }>
} {
    const connections = new Map<string, ConnectionRow>()
    const markers: InboxRow[] = []
    const senders: { userId: string; pattern: string; label: string | null; source: string }[] = []
    const scans: { userId: string; at: Date | null; error: string | null }[] = []
    const states = new Map<string, { uidValidity: string; lastUid: number }>()
    const completedAt = new Map<string, Date>()
    let seq = 0
    const key = (u: string, f: string) => `${u}\u0000${f}`

    return {
        connections, markers, senders, scans, states,
        async getConnection(userId) { return connections.get(userId) ?? null },
        async saveConnection(row) {
            const old = connections.get(row.userId)
            connections.set(row.userId, { ...row, lastScanAt: old?.lastScanAt ?? null })
        },
        async markScan(userId, at, error) {
            scans.push({ userId, at, error })
            const c = connections.get(userId)
            if (c) connections.set(userId, { ...c, lastScanAt: at })
        },
        async markScanError(userId, error) {
            scans.push({ userId, at: null, error })
        },
        async listUsersWithConnection() {
            return [...connections.values()].filter(c => c.enabled).map(c => c.userId)
        },
        async getState(userId, folder) { return states.get(key(userId, folder)) ?? null },
        async setState(userId, folder, uidValidity, lastUid) { states.set(key(userId, folder), { uidValidity, lastUid }) },
        async listSenderPatterns(userId) { return senders.filter(s => s.userId === userId).map(s => s.pattern) },
        async addSender(userId, pattern, label, source) {
            if (senders.some(s => s.userId === userId && s.pattern === pattern)) return
            senders.push({ userId, pattern, label, source })
        },
        async upsertMarker(row) {
            if (markers.some(m => m.userId === row.userId && m.messageId === row.messageId)) return 'vorhanden'
            markers.push({ ...row, id: `m${++seq}`, status: 'offen', fetchAttempts: 0 })
            return 'neu'
        },
        async listOpen(userId, limit) {
            return markers.filter(m => m.userId === userId && m.status === 'offen')
                .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime()).slice(0, limit)
        },
        async getMarker(userId, id) { return markers.find(m => m.userId === userId && m.id === id) ?? null },
        async setStatus(userId, id, status) {
            const m = markers.find(x => x.userId === userId && x.id === id)
            if (!m) return
            m.status = status
            if (status === 'abgeschlossen') completedAt.set(id, new Date())
        },
        async bumpAttempts(userId, id) {
            const m = markers.find(x => x.userId === userId && x.id === id)
            if (m) m.fetchAttempts += 1
        },
        async deleteCompletedBefore(cutoff) {
            let n = 0
            for (let i = markers.length - 1; i >= 0; i--) {
                const at = completedAt.get(markers[i].id)
                if (markers[i].status === 'abgeschlossen' && at && at < cutoff) { markers.splice(i, 1); n++ }
            }
            return n
        },
    }
}
