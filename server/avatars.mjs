// Shared custom bot avatar library stored in CONFIG.dataDir/avatars.
// Validates raster magic bytes, caps byte size and library count, and writes atomically with 0600 permissions.
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const AVATAR_MAX_BYTES = 32 * 1024
export const AVATAR_BODY_MAX_BYTES = 64 * 1024
export const AVATAR_MAX_ITEMS = 100
export const AVATAR_ID_RE = /^[a-f0-9]{64}\.(?:webp|png|jpg|gif)$/

const DATA_URL_RE = /^data:(image\/(?:webp|png|jpeg|gif));base64,([A-Za-z0-9+/]+={0,2})$/

const MIME_TO_EXT = {
  'image/webp': 'webp',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
}

const EXT_TO_MIME = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
}

/** Detects allowed raster image MIME types from magic bytes only. Never allows SVG or scripts. */
export function detectRasterMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 6) return null
  if (
    buffer.length >= 12
    && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (
    buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  const head6 = buffer.subarray(0, 6).toString('ascii')
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return 'image/gif'
  }
  return null
}

/** Validates and decodes an uploaded avatar data URL, matching declared MIME against real magic bytes. */
export function parseAvatarDataUrl(value, maxBytes = AVATAR_MAX_BYTES) {
  if (typeof value !== 'string') return { error: 'invalid_data_url', status: 400 }
  const match = DATA_URL_RE.exec(value)
  if (!match) return { error: 'unsupported_media_type', status: 415 }
  const [, declaredMime, b64] = match
  // Fast upper-bound byte estimate before allocating full buffer.
  const estimatedBytes = Math.floor((b64.length * 3) / 4)
  if (estimatedBytes > maxBytes + 3) return { error: 'avatar_too_large', status: 413 }
  const buffer = Buffer.from(b64, 'base64')
  if (!buffer.length) return { error: 'invalid_data_url', status: 400 }
  if (buffer.length > maxBytes) return { error: 'avatar_too_large', status: 413 }
  const detectedMime = detectRasterMime(buffer)
  if (!detectedMime || detectedMime !== declaredMime) {
    return { error: 'unsupported_media_type', status: 415 }
  }
  const ext = MIME_TO_EXT[detectedMime]
  const digest = createHash('sha256').update(buffer).digest('hex')
  const id = `${digest}.${ext}`
  return { id, mime: detectedMime, buffer }
}

export function createAvatarStore(dir, { maxBytes = AVATAR_MAX_BYTES, maxItems = AVATAR_MAX_ITEMS } = {}) {
  async function ensure() {
    await mkdir(dir, { recursive: true, mode: 0o700 })
  }

  function filePathFor(id) {
    if (typeof id !== 'string' || !AVATAR_ID_RE.test(id)) return ''
    return path.join(dir, id)
  }

  function itemFor(id, mime, buffer, mtimeMs) {
    return {
      id,
      mime,
      bytes: buffer.length,
      createdAt: new Date(mtimeMs).toISOString(),
      url: `/api/avatars/${id}`,
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
    }
  }

  async function pruneOverflow() {
    const names = await readdir(dir).catch(() => [])
    const entries = []
    for (const name of names) {
      if (!AVATAR_ID_RE.test(name)) continue
      const full = path.join(dir, name)
      const info = await stat(full).catch(() => null)
      if (!info?.isFile()) continue
      entries.push({ full, mtimeMs: info.mtimeMs })
    }
    if (entries.length <= maxItems) return
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const stale of entries.slice(maxItems)) {
      await rm(stale.full, { force: true }).catch(() => {})
    }
  }

  return {
    async list() {
      const names = await readdir(dir).catch(() => [])
      const rows = []
      for (const name of names) {
        if (!AVATAR_ID_RE.test(name)) continue
        const full = path.join(dir, name)
        const info = await stat(full).catch(() => null)
        if (!info?.isFile() || info.size === 0 || info.size > maxBytes) continue
        const buffer = await readFile(full).catch(() => null)
        if (!buffer) continue
        const ext = name.slice(name.lastIndexOf('.') + 1)
        const expectedMime = EXT_TO_MIME[ext]
        if (!expectedMime || detectRasterMime(buffer) !== expectedMime) continue
        rows.push({ mtimeMs: info.mtimeMs, item: itemFor(name, expectedMime, buffer, info.mtimeMs) })
      }
      rows.sort((a, b) => b.mtimeMs - a.mtimeMs || a.item.id.localeCompare(b.item.id))
      return rows.map((row) => row.item)
    },

    async saveDataUrl(dataUrl) {
      const parsed = parseAvatarDataUrl(dataUrl, maxBytes)
      if (parsed.error) return parsed
      await ensure()
      const target = path.join(dir, parsed.id)
      const tmp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      try {
        await writeFile(tmp, parsed.buffer, { mode: 0o600 })
        await rename(tmp, target)
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => {})
        throw error
      }
      await pruneOverflow()
      const info = await stat(target).catch(() => ({ mtimeMs: Date.now() }))
      return { item: itemFor(parsed.id, parsed.mime, parsed.buffer, info.mtimeMs) }
    },

    async read(id) {
      const full = filePathFor(id)
      if (!full) return null
      const info = await stat(full).catch(() => null)
      if (!info?.isFile() || info.size === 0 || info.size > maxBytes) return null
      const buffer = await readFile(full).catch(() => null)
      if (!buffer) return null
      const ext = id.slice(id.lastIndexOf('.') + 1)
      const expectedMime = EXT_TO_MIME[ext]
      if (!expectedMime || detectRasterMime(buffer) !== expectedMime) return null
      return { buffer, mime: expectedMime }
    },

    async remove(id) {
      const full = filePathFor(id)
      if (!full) return false
      const info = await stat(full).catch(() => null)
      if (!info?.isFile()) return false
      await rm(full, { force: true })
      return true
    },
  }
}
