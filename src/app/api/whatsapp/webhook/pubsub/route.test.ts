import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({
  processWebhook: vi.fn(),
  afterCallbacks: [] as (() => Promise<void> | void)[],
}))

vi.mock('next/server', () => ({
  after: (cb: () => Promise<void> | void) => {
    h.afterCallbacks.push(cb)
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, init }),
  },
}))

vi.mock('@/lib/whatsapp/process-webhook', () => ({
  processWebhook: h.processWebhook,
}))

import { POST } from './route'

function encodePubSub(payload: unknown): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
  return JSON.stringify({
    message: { data, messageId: 'msg-123' },
    subscription: 'projects/uniq-187911/subscriptions/wa_webhook_wacrm',
  })
}

describe('POST /api/whatsapp/webhook/pubsub', () => {
  const originalSecret = process.env.PUBSUB_PUSH_SECRET

  beforeEach(() => {
    h.processWebhook.mockReset()
    h.afterCallbacks.length = 0
    process.env.PUBSUB_PUSH_SECRET = 'test-pubsub-secret'
  })

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.PUBSUB_PUSH_SECRET
    } else {
      process.env.PUBSUB_PUSH_SECRET = originalSecret
    }
  })

  it('returns 503 when PUBSUB_PUSH_SECRET is not configured', async () => {
    delete process.env.PUBSUB_PUSH_SECRET
    const req = new Request('https://example.com/api/whatsapp/webhook/pubsub?token=any', {
      method: 'POST',
      body: encodePubSub({ entry: [] }),
    })

    const res = (await POST(req)) as unknown as { body: unknown; init?: { status?: number } }
    expect(res.init?.status).toBe(503)
    expect(h.processWebhook).not.toHaveBeenCalled()
  })

  it('returns 401 when token is missing or invalid', async () => {
    const req = new Request('https://example.com/api/whatsapp/webhook/pubsub?token=wrong', {
      method: 'POST',
      body: encodePubSub({ entry: [] }),
    })

    const res = (await POST(req)) as unknown as { body: unknown; init?: { status?: number } }
    expect(res.init?.status).toBe(401)
    expect(h.processWebhook).not.toHaveBeenCalled()
  })

  it('returns 400 when message.data is missing or invalid base64 JSON', async () => {
    const reqMissing = new Request(
      'https://example.com/api/whatsapp/webhook/pubsub?token=test-pubsub-secret',
      {
        method: 'POST',
        body: JSON.stringify({ message: {} }),
      },
    )
    const res1 = (await POST(reqMissing)) as unknown as { init?: { status?: number } }
    expect(res1.init?.status).toBe(400)

    const badData = Buffer.from('not-json', 'utf8').toString('base64')
    const reqBadJson = new Request(
      'https://example.com/api/whatsapp/webhook/pubsub?token=test-pubsub-secret',
      {
        method: 'POST',
        body: JSON.stringify({ message: { data: badData } }),
      },
    )
    const res2 = (await POST(reqBadJson)) as unknown as { init?: { status?: number } }
    expect(res2.init?.status).toBe(400)
  })

  it('decodes base64 Meta payload and processes it via after() with query token', async () => {
    const metaPayload = { entry: [{ id: 'waba-1', changes: [] }] }
    const req = new Request(
      'https://example.com/api/whatsapp/webhook/pubsub?token=test-pubsub-secret',
      {
        method: 'POST',
        body: encodePubSub(metaPayload),
      },
    )

    const res = (await POST(req)) as unknown as { body: unknown; init?: { status?: number } }
    expect(res.init?.status).toBe(200)
    expect(h.afterCallbacks).toHaveLength(1)

    await h.afterCallbacks[0]()
    expect(h.processWebhook).toHaveBeenCalledWith(metaPayload)
  })

  it('accepts secret via x-pubsub-secret header', async () => {
    const metaPayload = { entry: [{ id: 'waba-2', changes: [] }] }
    const req = new Request('https://example.com/api/whatsapp/webhook/pubsub', {
      method: 'POST',
      headers: { 'x-pubsub-secret': 'test-pubsub-secret' },
      body: encodePubSub(metaPayload),
    })

    const res = (await POST(req)) as unknown as { init?: { status?: number } }
    expect(res.init?.status).toBe(200)
    await h.afterCallbacks[0]()
    expect(h.processWebhook).toHaveBeenCalledWith(metaPayload)
  })
})
