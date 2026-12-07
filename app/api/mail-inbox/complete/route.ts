import type { NextRequest } from 'next/server'
import { createInboxStore } from '@/lib/mailImport/store'
import { createImapPort } from '@/lib/mailImport/imap'
import { handleMailInbox } from '../handler'
import { getUser, optionsResponse, respond } from '../http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const deps = () => ({ getUser, store: createInboxStore(), port: createImapPort() })

export const OPTIONS = optionsResponse

export async function POST(request: NextRequest) {
    const authHeader = request.headers.get('authorization')
    // Erst anmelden, dann parsen: anonyme Aufrufer sollen keinen Body verarbeiten lassen.
    const body = /^Bearer\s+\S+$/i.test(authHeader ?? '') ? await request.json().catch(() => null) : null
    return respond(request, await handleMailInbox('complete', { authHeader, body }, deps()))
}
