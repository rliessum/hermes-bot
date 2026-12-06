import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAvatarStore, detectRasterMime, parseAvatarDataUrl } from './avatars.mjs'
import { exportTemplate } from './bot-profile.mjs'

// Minimal valid raster payloads for boundary testing.
const WEBP_BUF = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
  0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
  0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0x00,
])
const PNG_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])
const JPEG_BUF = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
const GIF_BUF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary')
const SVG_BUF = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8')

const toDataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`

describe('avatar magic bytes and data URL validation', () => {
  it('recognizes webp, png, jpeg, and gif and rejects svg or arbitrary text', () => {
    expect(detectRasterMime(WEBP_BUF)).toBe('image/webp')
    expect(detectRasterMime(PNG_BUF)).toBe('image/png')
    expect(detectRasterMime(JPEG_BUF)).toBe('image/jpeg')
    expect(detectRasterMime(GIF_BUF)).toBe('image/gif')
    expect(detectRasterMime(SVG_BUF)).toBeNull()
    expect(detectRasterMime(Buffer.from('not an image'))).toBeNull()
  })

  it('rejects svg data URLs, forged MIME types, remote URLs, and oversized payloads', () => {
    expect(parseAvatarDataUrl(toDataUrl('image/svg+xml', SVG_BUF)).status).toBe(415)
    // Forged PNG header carrying SVG bytes
    expect(parseAvatarDataUrl(toDataUrl('image/png', SVG_BUF)).status).toBe(415)
    // Mismatched raster MIME (PNG bytes labeled as WebP)
    expect(parseAvatarDataUrl(toDataUrl('image/webp', PNG_BUF)).status).toBe(415)
    // Remote URL
    expect(parseAvatarDataUrl('https://evil.example/avatar.png').status).toBe(415)
    // Oversized WebP
    const huge = Buffer.concat([WEBP_BUF, Buffer.alloc(40 * 1024)])
    expect(parseAvatarDataUrl(toDataUrl('image/webp', huge)).status).toBe(413)
  })
})

describe('createAvatarStore', () => {
  it('saves deduplicated content-addressed avatars with 0600 mode, lists, reads, and removes them', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'hermes-avatars-'))
    try {
      const store = createAvatarStore(dir, { maxItems: 3 })
      const webpUrl = toDataUrl('image/webp', WEBP_BUF)
      const first = await store.saveDataUrl(webpUrl)
      expect(first.item?.mime).toBe('image/webp')
      expect(first.item?.id).toMatch(/^[a-f0-9]{64}\.webp$/)
      expect(first.item?.dataUrl).toBe(webpUrl)

      const fileStat = await stat(path.join(dir, first.item.id))
      expect(fileStat.mode & 0o777).toBe(0o600)

      // Uploading identical bytes deduplicates to the same ID
      const dup = await store.saveDataUrl(webpUrl)
      expect(dup.item?.id).toBe(first.item?.id)

      const png = await store.saveDataUrl(toDataUrl('image/png', PNG_BUF))
      const listed = await store.list()
      expect(listed.map((i) => i.id).sort()).toEqual([first.item.id, png.item.id].sort())

      const loaded = await store.read(first.item.id)
      expect(loaded?.mime).toBe('image/webp')
      expect(loaded?.buffer.equals(WEBP_BUF)).toBe(true)

      // Path traversal IDs are rejected
      expect(await store.read('../etc/passwd')).toBeNull()
      expect(await store.remove('../etc/passwd')).toBe(false)

      expect(await store.remove(first.item.id)).toBe(true)
      expect(await store.read(first.item.id)).toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('prunes oldest files when library exceeds maxItems', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'hermes-avatars-cap-'))
    try {
      const store = createAvatarStore(dir, { maxItems: 2 })
      for (let i = 0; i < 4; i += 1) {
        const buf = Buffer.concat([WEBP_BUF, Buffer.from([i])])
        await store.saveDataUrl(toDataUrl('image/webp', buf))
        await new Promise((r) => setTimeout(r, 15))
      }
      const listed = await store.list()
      expect(listed).toHaveLength(2)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('preserves custom avatar data URI in exportTemplate without false-positive secret redaction', () => {
    const webpUrl = toDataUrl('image/webp', WEBP_BUF)
    const exported = exportTemplate({
      slug: 'orion',
      soul: 'You are Orion.',
      config: { model: { default: 'claude-sonnet' } },
      card: { title: 'Orion', imageKind: 'image', image: webpUrl, api_key: 'sk-secret1234567890' },
    })
    expect(exported.card.image).toBe(webpUrl)
    expect(exported.card.api_key).toBe('[redacted]')
  })
})
