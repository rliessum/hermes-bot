import http from 'node:http'
import { describe, expect, it, afterEach, vi } from 'vitest'
import { createPushRelay, execSecret } from './push-relay.mjs'
import { fnv1a64Hex, pushAccountId } from './push-account.mjs'

describe('push-account.mjs', () => {
  it('matches the iPhone FNV-1a account id', () => {
    expect(pushAccountId('http://127.0.0.1:9120', 'alice')).toBe(fnv1a64Hex('http://127.0.0.1:9120|alice'))
    expect(pushAccountId('http://127.0.0.1:9120', '')).toBe(fnv1a64Hex('http://127.0.0.1:9120|'))
  })
})

describe('push-relay.mjs', () => {
  /** @type {http.Server | null} */
  let server = null
  const notifications = []

  afterEach(async () => {
    if (server) await new Promise((resolve) => server.close(resolve))
    server = null
    notifications.length = 0
  })

  function startRelay(secret) {
    return new Promise((resolve) => {
      server = http.createServer((request, response) => {
        const auth = request.headers.authorization || ''
        if (auth !== `Bearer ${secret}`) {
          response.writeHead(401)
          response.end('{}')
          return
        }
        const chunks = []
        request.on('data', (chunk) => chunks.push(chunk))
        request.on('end', () => {
          notifications.push(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
          response.writeHead(200, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ ok: true, sent: 1 }))
        })
      })
      server.listen(0, '127.0.0.1', () => resolve(server.address().port))
    })
  }

  it('posts to /v1/notify with clipped preview and skips when the window is in front', async () => {
    const port = await startRelay('relay-secret')
    const relay = createPushRelay({
      relayUrl: `http://127.0.0.1:${port}`,
      secretCommand: [process.execPath],
      readCommand: async () => 'relay-secret',
      debounceMs: 5,
      fetchImpl: fetch,
    })
    relay.setWindowInFront(true)
    relay.enqueue({ accountId: 'acc', slug: 'nova', title: 'Nova', body: 'Line one' })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(notifications).toHaveLength(0)

    relay.setWindowInFront(false)
    relay.enqueue({ accountId: 'acc', slug: 'nova', title: 'Nova', body: `${'word '.repeat(80)}tail` })
    await relay.flushNow('nova')
    expect(notifications).toHaveLength(1)
    expect(notifications[0]).toMatchObject({
      account_id: 'acc',
      slug: 'nova',
      title: 'Nova',
    })
    expect(notifications[0].body.length).toBeLessThanOrEqual(200)
    expect(notifications[0].body).not.toContain('relay-secret')
  })

  it('debounces multiple events for the same slug', async () => {
    const port = await startRelay('second-secret')
    const relay = createPushRelay({
      relayUrl: `http://127.0.0.1:${port}`,
      secretCommand: [process.execPath],
      readCommand: async () => 'second-secret',
      debounceMs: 40,
      fetchImpl: fetch,
    })
    relay.setWindowInFront(false)
    relay.enqueue({ accountId: 'acc', slug: 'orion', title: 'Orion', body: 'first' })
    relay.enqueue({ accountId: 'acc', slug: 'orion', title: 'Orion', body: 'second' })
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(notifications).toHaveLength(1)
    expect(notifications[0].body).toBe('second')
  })

  it('refuses redirects with redirect:error, passes an AbortSignal timeout, and scrubs HERMESBOT_VAULT_TOKEN', async () => {
    let redirectedAuth = null
    const target = http.createServer((req, res) => {
      redirectedAuth = req.headers.authorization || ''
      res.writeHead(200)
      res.end('{}')
    })
    await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve))
    const targetPort = target.address().port

    server = http.createServer((_req, res) => {
      res.writeHead(307, { Location: `http://127.0.0.1:${targetPort}/v1/notify` })
      res.end()
    })
    const relayPort = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

    try {
      const fetchSpy = vi.fn((url, init) => fetch(url, init))
      const relay = createPushRelay({
        relayUrl: `http://127.0.0.1:${relayPort}`,
        secretCommand: [process.execPath],
        readCommand: async () => 'redirect-secret',
        debounceMs: 60_000,
        fetchImpl: fetchSpy,
      })
      relay.enqueue({ accountId: 'acc', slug: 'nova', title: 'Nova', body: 'hello' })
      const res = await relay.flushNow('nova')
      relay.cancelPending()
      expect(res).toEqual({ ok: false, reason: 'network_error' })
      expect(redirectedAuth).toBeNull()
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(fetchSpy.mock.calls[0][1].redirect).toBe('error')
      expect(fetchSpy.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)

      const previous = process.env.HERMESBOT_VAULT_TOKEN
      process.env.HERMESBOT_VAULT_TOKEN = 'vault-token-secret'
      try {
        let seenEnv
        const out = await execSecret(['/bin/echo', 'ok'], 1000, (_cmd, _args, opts, cb) => {
          seenEnv = opts.env
          cb(null, 'ok\n')
        })
        expect(out).toBe('ok')
        expect(seenEnv.HERMESBOT_VAULT_TOKEN).toBeUndefined()
      } finally {
        if (previous === undefined) delete process.env.HERMESBOT_VAULT_TOKEN
        else process.env.HERMESBOT_VAULT_TOKEN = previous
      }
    } finally {
      await new Promise((resolve) => target.close(resolve))
    }
  })
})