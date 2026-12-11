import { NextResponse, after } from 'next/server'
import { verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import {
  processWebhook,
  type WhatsAppWebhookEntry,
} from '@/lib/whatsapp/process-webhook'

export const maxDuration = 60

interface PubSubPushEnvelope {
  message?: {
    data?: unknown
    messageId?: string
  }
  subscription?: string
}

/**
 * POST /api/whatsapp/webhook/pubsub
 *
 * Receives Meta WhatsApp webhook payloads fanned out via a GCP Pub/Sub
 * push subscription (envelope: `{ message: { data: "<base64>" } }`).
 * Fails closed unless `PUBSUB_PUSH_SECRET` is configured and matched
 * via the `x-pubsub-secret` header or `?token=` query parameter.
 */
export async function POST(request: Request) {
  const expectedSecret = process.env.PUBSUB_PUSH_SECRET?.trim()
  if (!expectedSecret) {
    console.error('[webhook/pubsub] PUBSUB_PUSH_SECRET is not set — rejecting request.')
    return NextResponse.json({ error: 'Pub/Sub webhook not configured' }, { status: 503 })
  }

  const url = new URL(request.url)
  const presentedSecret =
    request.headers.get('x-pubsub-secret') ?? url.searchParams.get('token') ?? ''

  if (!presentedSecret || !verifyTokenMatches(expectedSecret, presentedSecret)) {
    console.warn('[webhook/pubsub] rejected request with invalid secret')
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const rawBody = await readCappedBody(request)
  if (rawBody === null) {
    console.warn('[webhook/pubsub] rejected oversized payload')
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }

  let envelope: PubSubPushEnvelope
  try {
    envelope = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const encodedData = envelope?.message?.data
  if (typeof encodedData !== 'string' || encodedData.length === 0) {
    return NextResponse.json({ error: 'Missing message.data' }, { status: 400 })
  }

  let body: { entry?: WhatsAppWebhookEntry[] }
  try {
    const decoded = Buffer.from(encodedData, 'base64').toString('utf8')
    body = JSON.parse(decoded)
  } catch {
    return NextResponse.json({ error: 'Invalid base64 JSON payload' }, { status: 400 })
  }

  after(async () => {
    try {
      await processWebhook(body)
    } catch (error) {
      console.error('[webhook/pubsub] Error processing webhook:', error)
    }
  })

  return NextResponse.json({ status: 'received' }, { status: 200 })
}
