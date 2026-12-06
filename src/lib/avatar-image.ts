export const AVATAR_RAW_MAX_BYTES = 10 * 1024 * 1024
export const AVATAR_TARGET_PX = 256
export const AVATAR_ENCODE_MAX_CHARS = 32_768
export const AVATAR_DATA_URL_MAX_CHARS = 48_000
const MAX_DIMENSION = 16_384

const ALLOWED_DATA_URL_RE = /^data:image\/(?:webp|png|jpeg|gif);base64,[A-Za-z0-9+/]+={0,2}$/

export type AvatarImageErrorCode =
  | 'avatar_file_too_large'
  | 'avatar_unsupported_format'
  | 'avatar_decode_failed'
  | 'avatar_encode_too_large'

export class AvatarImageError extends Error {
  constructor(public code: AvatarImageErrorCode, message: string = code) {
    super(message)
    this.name = 'AvatarImageError'
  }
}

export type RasterMime = 'image/webp' | 'image/png' | 'image/jpeg' | 'image/gif'

/** Detects supported raster image formats from magic bytes only. Never allows SVG or HTML. */
export function detectImageBytesMime(bytes: Uint8Array): RasterMime | null {
  if (bytes.length < 6) return null
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  return null
}

/**
 * Validates a persisted or incoming custom avatar image URL.
 * Allows only bounded raster base64 data URLs (`webp`, `png`, `jpeg`, `gif`).
 * Rejects SVG, remote URLs (`http:`, `https:`), `javascript:`, `file:`, `blob:`, and oversized strings.
 */
export function sanitizeAvatarImage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > AVATAR_DATA_URL_MAX_CHARS) return undefined
  if (!ALLOWED_DATA_URL_RE.test(trimmed)) return undefined
  return trimmed
}

interface DecodedSource {
  source: CanvasImageSource
  width: number
  height: number
  release: () => void
}

async function decodeImage(blob: Blob): Promise<DecodedSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob)
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      }
    } catch {
      // Fall through to HTMLImageElement fallback.
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new AvatarImageError('avatar_decode_failed')
  }
  const objectUrl = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new AvatarImageError('avatar_decode_failed'))
      el.src = objectUrl
    })
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => URL.revokeObjectURL(objectUrl),
    }
  } catch (error) {
    URL.revokeObjectURL(objectUrl)
    throw error instanceof AvatarImageError ? error : new AvatarImageError('avatar_decode_failed')
  }
}

function encodeCanvas(source: DecodedSource, targetPx: number, mime: 'image/webp' | 'image/png', quality?: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = targetPx
  canvas.height = targetPx
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new AvatarImageError('avatar_decode_failed')
  const side = Math.min(source.width, source.height)
  const sx = Math.floor((source.width - side) / 2)
  const sy = Math.floor((source.height - side) / 2)
  ctx.clearRect(0, 0, targetPx, targetPx)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source.source, sx, sy, side, side, 0, 0, targetPx, targetPx)
  return canvas.toDataURL(mime, quality)
}

/**
 * Validates real raster magic bytes, center square-crops, strips EXIF via canvas re-draw,
 * and encodes to a bounded WebP (256x256 q=0.85 default) data URL safe for `ui_meta` and `/api/avatars`.
 */
export async function processAvatarFile(file: Blob & { type?: string }): Promise<string> {
  if (!file || file.size === 0) throw new AvatarImageError('avatar_unsupported_format')
  if (file.size > AVATAR_RAW_MAX_BYTES) throw new AvatarImageError('avatar_file_too_large')
  if (file.type && /svg/i.test(file.type)) throw new AvatarImageError('avatar_unsupported_format')

  const raw = new Uint8Array(await file.arrayBuffer())
  const mime = detectImageBytesMime(raw)
  if (!mime) throw new AvatarImageError('avatar_unsupported_format')

  const decoded = await decodeImage(new Blob([raw], { type: mime }))
  try {
    if (
      !Number.isFinite(decoded.width) || !Number.isFinite(decoded.height)
      || decoded.width <= 0 || decoded.height <= 0
      || decoded.width > MAX_DIMENSION || decoded.height > MAX_DIMENSION
    ) {
      throw new AvatarImageError('avatar_decode_failed')
    }

    const attempts: Array<{ px: number; mime: 'image/webp' | 'image/png'; quality?: number }> = [
      { px: AVATAR_TARGET_PX, mime: 'image/webp', quality: 0.85 },
      { px: AVATAR_TARGET_PX, mime: 'image/webp', quality: 0.72 },
      { px: 192, mime: 'image/webp', quality: 0.76 },
      { px: 128, mime: 'image/webp', quality: 0.76 },
      { px: 128, mime: 'image/png' },
    ]
    for (const attempt of attempts) {
      const candidate = encodeCanvas(decoded, attempt.px, attempt.mime, attempt.quality)
      // Browsers without WebP encoder fall back to PNG; only accept PNG fallback on the final attempt or if within cap.
      if (attempt.mime === 'image/webp' && !candidate.startsWith('data:image/webp;base64,')) continue
      if (candidate.length <= AVATAR_ENCODE_MAX_CHARS) {
        const clean = sanitizeAvatarImage(candidate)
        if (clean) return clean
      }
    }
    throw new AvatarImageError('avatar_encode_too_large')
  } finally {
    decoded.release()
  }
}
