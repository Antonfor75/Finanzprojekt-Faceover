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

export async function GET(request: NextRequest) {
    return respond(request, await handleMailInbox('open', { authHeader: request.headers.get('authorization'), body: null }, deps()))
}
