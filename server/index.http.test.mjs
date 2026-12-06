import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBinary } from './video-poster.mjs'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const SESSION_ID = 'testsessionid0123456789abcd'

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
    probe.on('error', reject)
  })
}

async function waitReady(port, logRef) {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error(`server did not start: ${logRef()}`)
}

describe('local routes require a real session', () => {
  let appPort
  let child
  let mockGateway
  let mockVault
  let vaultLogoutCalls = 0
  let loginMode = 'html'
  let log = ''
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hermesbot-http-'))
  const credMarker = path.join(dir, 'cred-cleared')
  const videoRoot = path.join(dir, 'videos')

  beforeAll(async () => {
    mkdirSync(videoRoot, { recursive: true })
    copyFileSync(path.join(ROOT, 'tests', 'fixtures', 'video.mp4'), path.join(videoRoot, 'clip.mp4'))

    mockGateway = http.createServer((request, response) => {
      if (request.url === '/api/auth/providers') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        response.end('{"providers":["basic"]}')
        return
      }
      if (request.url === '/auth/password-login') {
        if (loginMode === 'huge') {
          response.writeHead(200, { 'Content-Type': 'application/json' })
          const chunk = Buffer.alloc(1024 * 1024, 97)
          let sent = 0
          const pump = () => {
            while (sent <= 65 && !response.destroyed) {
              sent += 1
              if (!response.write(chunk)) {
                response.once('drain', pump)
                return
              }
            }
            if (!response.destroyed) response.end()
          }
          pump()
          return
        }
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': 'hermes_session=upstream1; Path=/; HttpOnly',
        })
        response.end('{"ok":true}')
        return
      }
      response.writeHead(404, { 'Content-Type': 'application/json' })
      response.end('{"error":"not_found"}')
    })
    const gatewayPort = await listen(mockGateway)

    mockVault = http.createServer((request, response) => {
      if (request.url === '/admin/v1/logout' && request.method === 'POST') {
        vaultLogoutCalls += 1
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end('{"ok":true}')
        return
      }
      response.writeHead(404)
      response.end('{}')
    })
    const vaultPort = await listen(mockVault)
    const vaultTokenFile = path.join(dir, 'vault.token')
    writeFileSync(vaultTokenFile, 'vault-admin-token-0123456789abcdef')

    const configPath = path.join(dir, 'config.json')
    writeFileSync(configPath, JSON.stringify({ computerPanel: { enabled: true } }))

    const preload = path.join(dir, 'preload.cjs')
    writeFileSync(preload, `const fs = require('node:fs')
globalThis.__hermesBotSessionPersistence = {
  load: () => ${JSON.stringify(JSON.stringify([{ id: SESSION_ID, kind: 'local', expiresAt: Date.now() + 86_400_000 }]))},
  save: () => {},
}
globalThis.__hermesBotCredentialStore = {
  load: () => '',
  save: () => {},
  clear: () => { fs.writeFileSync(${JSON.stringify(credMarker)}, 'cleared') },
}
`)
    appPort = await freePort()
    child = spawn(process.execPath, ['--require', preload, 'server/index.mjs'], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        // This harness keeps an isolated home. Do not publish Auto into the live shared settings file.
        HERMESBOT_SKIP_AUTO_PUBLISH: '1',
        TMPDIR: os.tmpdir(),
        NODE_ENV: 'production',
        PORT: String(appPort),
        BROWSER_VAULT_PORT: String(vaultPort),
        HERMESBOT_VAULT_TOKEN_FILE: vaultTokenFile,
        HERMESBOT_NO_PRIVATE: '1',
        HERMESBOT_CONFIG: configPath,
        HERMESBOT_VIDEO_ROOTS: videoRoot,
        // Non-loopback env fallback must be ignored by config pinning and server/index.mjs.
        HERMESBOT_COMPUTER_CDP_ORIGIN: 'http://192.168.1.50:9222',
        HERMES_ORIGIN: `http://127.0.0.1:${gatewayPort}`,
        OMLX_ORIGIN: 'http://127.0.0.1:9',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (chunk) => { log += chunk })
    child.stderr.on('data', (chunk) => { log += chunk })
    await waitReady(appPort, () => log)
  }, 15_000)

  afterAll(async () => {
    child?.kill('SIGKILL')
    await new Promise((resolve) => mockGateway?.close(resolve))
    await new Promise((resolve) => mockVault?.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })

  it('rejects a forged hermes cookie on local-disk routes, model probe, browser turn and computer panel', async () => {
    const forged = { cookie: 'hermes_x=1', origin: `http://127.0.0.1:${appPort}` }
    const paths = [
      ['/api/conv-cache/boot?profile=nova', 'GET'],
      ['/api/conv-cache/replica?profile=nova', 'GET'],
      ['/api/conv-cache/selection', 'PUT'],
      ['/api/avatars', 'GET'],
      ['/api/avatars', 'POST'],
      ['/api/media?profile=orion&path=/tmp/slide.png', 'GET'],
      ['/api/video?profile=orion&path=/tmp/clip.mp4', 'GET'],
      ['/api/video/poster?profile=orion&path=/tmp/clip.mp4', 'GET'],
      ['/api/media/locate?profile=orion&name=clip.mp4', 'GET'],
      ['/api/model-probe', 'POST'],
      ['/api/browser-turn', 'GET'],
      ['/api/computer-panel/status?bot=orion', 'GET'],
      ['/api/computer-panel/stream?bot=orion', 'GET'],
      ['/api/computer-panel/control?bot=orion', 'GET'],
      ['/api/computer-panel/pages?bot=orion', 'GET'],
      ['/api/computer-panel/pages', 'POST'],
      ['/api/computer-panel/remote?bot=orion', 'GET'],
      ['/api/computer-panel/remote', 'POST'],
      ['/api/compaction', 'GET'],
      ['/api/compaction', 'PUT'],
    ]
    for (const [pathname, method] of paths) {
      const response = await fetch(`http://127.0.0.1:${appPort}${pathname}`, { method, headers: forged })
      expect(response.status, pathname).toBe(401)
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    }
    const unknown = await fetch(`http://127.0.0.1:${appPort}/api/inconnu`)
    expect(unknown.status).toBe(404)
    expect(unknown.headers.get('content-type')).toContain('application/json')
    expect(unknown.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await unknown.json()).toEqual({ error: 'not_found' })
  })

  it('requires a local Origin on PUT /api/conv-cache/*', async () => {
    const base = `http://127.0.0.1:${appPort}`
    const auth = { cookie: `hermesbot_session=${SESSION_ID}`, 'content-type': 'application/json' }
    const body = JSON.stringify({ profile: 'nova' })

    const missingOrigin = await fetch(`${base}/api/conv-cache/selection`, { method: 'PUT', headers: auth, body })
    expect(missingOrigin.status).toBe(403)
    expect(await missingOrigin.json()).toEqual({ error: 'forbidden_origin' })

    const foreignOrigin = await fetch(`${base}/api/conv-cache/selection`, {
      method: 'PUT',
      headers: { ...auth, origin: 'http://evil.example' },
      body,
    })
    expect(foreignOrigin.status).toBe(403)
    expect(await foreignOrigin.json()).toEqual({ error: 'forbidden_origin' })

    const validOrigin = await fetch(`${base}/api/conv-cache/selection`, {
      method: 'PUT',
      headers: { ...auth, origin: base },
      body,
    })
    expect(validOrigin.status).toBe(200)
    expect(await validOrigin.json()).toEqual({ ok: true })
  })

  it('validates origin, magic bytes, and size limits on /api/avatars and serves uploaded WebP images', async () => {
    const base = `http://127.0.0.1:${appPort}`
    const auth = { cookie: `hermesbot_session=${SESSION_ID}`, 'content-type': 'application/json' }
    const webp = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
      0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
      0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0x00,
    ])
    const webpDataUrl = `data:image/webp;base64,${webp.toString('base64')}`
    const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`
    const forgedPngDataUrl = `data:image/png;base64,${Buffer.from('<svg></svg>').toString('base64')}`

    // Foreign or missing Origin is rejected on POST
    const noOrigin = await fetch(`${base}/api/avatars`, { method: 'POST', headers: auth, body: JSON.stringify({ dataUrl: webpDataUrl }) })
    expect(noOrigin.status).toBe(403)
    const badOrigin = await fetch(`${base}/api/avatars`, { method: 'POST', headers: { ...auth, origin: 'http://evil.example' }, body: JSON.stringify({ dataUrl: webpDataUrl }) })
    expect(badOrigin.status).toBe(403)

    // SVG and forged MIME are rejected
    const svgRes = await fetch(`${base}/api/avatars`, { method: 'POST', headers: { ...auth, origin: base }, body: JSON.stringify({ dataUrl: svgDataUrl }) })
    expect(svgRes.status).toBe(415)
    const forgedRes = await fetch(`${base}/api/avatars`, { method: 'POST', headers: { ...auth, origin: base }, body: JSON.stringify({ dataUrl: forgedPngDataUrl }) })
    expect(forgedRes.status).toBe(415)

    // Oversized body is rejected with 413
    const huge = `data:image/webp;base64,${Buffer.concat([webp, Buffer.alloc(40 * 1024)]).toString('base64')}`
    const hugeRes = await fetch(`${base}/api/avatars`, { method: 'POST', headers: { ...auth, origin: base }, body: JSON.stringify({ dataUrl: huge }) })
    expect(hugeRes.status).toBe(413)

    // Valid upload succeeds, lists, serves immutable binary with nosniff, and deletes
    const created = await fetch(`${base}/api/avatars`, { method: 'POST', headers: { ...auth, origin: base }, body: JSON.stringify({ dataUrl: webpDataUrl }) })
    expect(created.status).toBe(201)
    const { item } = await created.json()
    expect(item.mime).toBe('image/webp')
    expect(item.dataUrl).toBe(webpDataUrl)

    const listRes = await fetch(`${base}/api/avatars`, { headers: { cookie: `hermesbot_session=${SESSION_ID}` } })
    expect(listRes.status).toBe(200)
    const { items } = await listRes.json()
    expect(items.some((entry) => entry.id === item.id)).toBe(true)

    const imgRes = await fetch(`${base}${item.url}`, { headers: { cookie: `hermesbot_session=${SESSION_ID}` } })
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers.get('content-type')).toBe('image/webp')
    expect(imgRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(imgRes.headers.get('cache-control')).toContain('immutable')

    const delBadOrigin = await fetch(`${base}${item.url}`, { method: 'DELETE', headers: { cookie: `hermesbot_session=${SESSION_ID}`, origin: 'http://evil.example' } })
    expect(delBadOrigin.status).toBe(403)

    const delRes = await fetch(`${base}${item.url}`, { method: 'DELETE', headers: { cookie: `hermesbot_session=${SESSION_ID}`, origin: base } })
    expect(delRes.status).toBe(200)
    const afterDel = await fetch(`${base}${item.url}`, { headers: { cookie: `hermesbot_session=${SESSION_ID}` } })
    expect(afterDel.status).toBe(404)
  })

  it('refuses unauthenticated POST /api/auth/logout before touching vault or credentialStore', async () => {
    const base = `http://127.0.0.1:${appPort}`
    vaultLogoutCalls = 0
    rmSync(credMarker, { force: true })

    for (const headers of [
      { origin: base },
      { origin: base, cookie: 'hermes_x=1' },
    ]) {
      const res = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers })
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'unauthenticated' })
    }
    expect(vaultLogoutCalls).toBe(0)
    expect(existsSync(credMarker)).toBe(false)
  })

  it('allows only GET and PUT on /api/ui-layout', async () => {
    const base = `http://127.0.0.1:${appPort}`
    const auth = { cookie: `hermesbot_session=${SESSION_ID}`, origin: base, 'content-type': 'application/json' }
    expect((await fetch(`${base}/api/ui-layout`)).status).toBe(200)
    for (const method of ['HEAD', 'POST', 'DELETE']) {
      const res = await fetch(`${base}/api/ui-layout`, { method, headers: auth })
      expect(res.status, method).toBe(405)
    }
    const put = await fetch(`${base}/api/ui-layout`, {
      method: 'PUT',
      headers: auth,
      body: JSON.stringify({ sectionOrder: ['team'], rosterOrder: {} }),
    })
    expect(put.status).toBe(200)
  })

  it('enforces JSON content-type + nosniff on proxyJson and handleLogin, caps login upstream, and sets form-action none', async () => {
    const base = `http://127.0.0.1:${appPort}`
    const providers = await fetch(`${base}/api/auth/providers`)
    expect(providers.status).toBe(200)
    expect(providers.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(providers.headers.get('x-content-type-options')).toBe('nosniff')

    loginMode = 'html'
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    })
    expect(login.status).toBe(200)
    expect(login.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(login.headers.get('x-content-type-options')).toBe('nosniff')

    loginMode = 'huge'
    const oversized = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    })
    expect(oversized.status).toBe(502)

    if (existsSync(path.join(ROOT, 'dist', 'index.html'))) {
      const page = await fetch(`${base}/`)
      expect(page.headers.get('content-security-policy')).toContain("form-action 'none'")
    }

    if (findBinary('ffmpeg')) {
      const poster = await fetch(`${base}/api/video/poster?${new URLSearchParams({ profile: 'orion', path: path.join(videoRoot, 'clip.mp4') })}`, {
        headers: { cookie: `hermesbot_session=${SESSION_ID}` },
      })
      expect(poster.status).toBe(200)
      expect(poster.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox; frame-ancestors 'none'")
      expect(poster.headers.get('cross-origin-resource-policy')).toBe('same-origin')
      expect(poster.headers.get('referrer-policy')).toBe('no-referrer')
    }
  })

  it('drops unpinned HERMESBOT_COMPUTER_CDP_ORIGIN and returns JSON 503 on stream failure before SSE headers', async () => {
    const base = `http://127.0.0.1:${appPort}`
    const stream = await fetch(`${base}/api/computer-panel/stream?bot=orion`, {
      headers: { cookie: `hermesbot_session=${SESSION_ID}` },
    })
    expect(stream.status).toBe(503)
    expect(stream.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await stream.json()).toEqual({ error: 'chrome_unconfigured' })
  })

  it('compaction writes: foreign origin refused, a malformed setting refused before any call to Hermes', async () => {
    const origin = `http://127.0.0.1:${appPort}`
    const headers = { cookie: `hermesbot_session=${SESSION_ID}`, 'content-type': 'application/json' }
    const body = JSON.stringify({ mode: 'manual', gauge: 0.5, profiles: ['nova'] })
    expect((await fetch(`${origin}/api/compaction`, { method: 'PUT', headers: { ...headers, origin: 'http://evil.example' }, body })).status).toBe(403)
    const none = await fetch(`${origin}/api/compaction`, { method: 'PUT', headers: { ...headers, origin }, body })
    expect(none.status).not.toBe(403)
    for (const bad of [{ mode: 'x', gauge: 0.5, profiles: ['nova'] }, { mode: 'manual', gauge: 5, profiles: ['nova'] }, { mode: 'manual', gauge: 0.5, profiles: ['../x'] }]) {
      expect((await fetch(`${origin}/api/compaction`, { method: 'PUT', headers: { ...headers, origin }, body: JSON.stringify(bad) })).status).toBe(400)
    }
  })

  it('skips local videoRoots lookup and passes remote=true in /api/media/locate when connected to a remote gateway', async () => {
    const remoteDir = mkdtempSync(path.join(os.tmpdir(), 'hermesbot-remote-gw-'))
    const localVideoRoot = path.join(remoteDir, 'local-videos')
    mkdirSync(localVideoRoot, { recursive: true })
    const localClip = path.join(localVideoRoot, 'only-local.mp4')
    writeFileSync(localClip, 'local-bytes')

    const gatewayHits = []
    const remoteGateway = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      gatewayHits.push({ method: req.method, pathname: url.pathname, path: url.searchParams.get('path') })
      if (url.pathname === '/api/fs/default-cwd') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ cwd: localVideoRoot }))
        return
      }
      if (url.pathname === '/api/files/stream' && req.method === 'HEAD') {
        res.writeHead(404)
        res.end()
        return
      }
      if (url.pathname === '/api/files/stream') {
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '12' })
        res.end('remote-bytes')
        return
      }
      res.writeHead(404)
      res.end()
    })
    const gwPort = await listen(remoteGateway)
    const preload = path.join(remoteDir, 'preload.cjs')
    writeFileSync(preload, `globalThis.__hermesBotSessionPersistence = {
  load: () => ${JSON.stringify(JSON.stringify([{ id: SESSION_ID, kind: 'cookie', cookieHeader: 'hermes_session=1', expiresAt: Date.now() + 86_400_000 }]))},
  save: () => {},
}
`)
    const port = await freePort()
    const remoteChild = spawn(process.execPath, ['--require', preload, 'server/index.mjs'], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: remoteDir,
        HERMESBOT_SKIP_AUTO_PUBLISH: '1',
        TMPDIR: os.tmpdir(),
        NODE_ENV: 'production',
        PORT: String(port),
        HERMESBOT_NO_PRIVATE: '1',
        HERMESBOT_CONFIG: path.join(remoteDir, 'missing.json'),
        HERMESBOT_VIDEO_ROOTS: localVideoRoot,
        HERMES_SSH_HOST: 'remote-mac.local',
        HERMES_ORIGIN: `http://127.0.0.1:${gwPort}`,
        OMLX_ORIGIN: 'http://127.0.0.1:9',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let childLog = ''
    remoteChild.stdout.on('data', (c) => { childLog += c })
    remoteChild.stderr.on('data', (c) => { childLog += c })
    try {
      await waitReady(port, () => childLog)
      const videoRes = await fetch(`http://127.0.0.1:${port}/api/video?${new URLSearchParams({ profile: 'orion', path: localClip })}`, {
        headers: { cookie: `hermesbot_session=${SESSION_ID}` },
      })
      expect(videoRes.status).toBe(200)
      expect(await videoRes.text()).toBe('remote-bytes')

      const locateRes = await fetch(`http://127.0.0.1:${port}/api/media/locate?${new URLSearchParams({ profile: 'orion', name: 'only-local.mp4' })}`, {
        headers: { cookie: `hermesbot_session=${SESSION_ID}` },
      })
      expect(locateRes.status).toBe(200)
      expect(await locateRes.json()).toEqual({ path: '', state: 'not_found' })
      expect(gatewayHits.some((hit) => hit.method === 'HEAD' && hit.pathname === '/api/files/stream')).toBe(true)
    } finally {
      remoteChild.kill('SIGKILL')
      await new Promise((resolve) => remoteGateway.close(resolve))
      rmSync(remoteDir, { recursive: true, force: true })
    }
  })
})
