import { describe, expect, it } from 'vitest'
import {
  AVATAR_DATA_URL_MAX_CHARS,
  AVATAR_RAW_MAX_BYTES,
  AvatarImageError,
  detectImageBytesMime,
  processAvatarFile,
  sanitizeAvatarImage,
} from './avatar-image'
import { mergeLibraryWithCurrent } from './avatar-library'

const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
])
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

describe('avatar-image validation', () => {
  it('detects allowed raster magic bytes and rejects svg and plain text', () => {
    expect(detectImageBytesMime(WEBP_BYTES)).toBe('image/webp')
    expect(detectImageBytesMime(PNG_BYTES)).toBe('image/png')
    expect(detectImageBytesMime(JPEG_BYTES)).toBe('image/jpeg')
    expect(detectImageBytesMime(GIF_BYTES)).toBe('image/gif')
    expect(detectImageBytesMime(SVG_BYTES)).toBeNull()
    expect(detectImageBytesMime(new TextEncoder().encode('hello world'))).toBeNull()
  })

  it('sanitizes custom avatar image values strictly against CSP and XSS rules', () => {
    const valid = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA='
    expect(sanitizeAvatarImage(valid)).toBe(valid)
    expect(sanitizeAvatarImage('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=')
    // Reject SVG, remote URLs, javascript URLs, blob URLs, malformed strings, and oversized payloads
    expect(sanitizeAvatarImage('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeUndefined()
    expect(sanitizeAvatarImage('https://example.com/avatar.png')).toBeUndefined()
    expect(sanitizeAvatarImage('http://127.0.0.1/avatar.png')).toBeUndefined()
    expect(sanitizeAvatarImage('javascript:alert(1)')).toBeUndefined()
    expect(sanitizeAvatarImage('blob:http://127.0.0.1:4330/123')).toBeUndefined()
    expect(sanitizeAvatarImage(`data:image/webp;base64,${'A'.repeat(AVATAR_DATA_URL_MAX_CHARS)}`)).toBeUndefined()
    expect(sanitizeAvatarImage(null)).toBeUndefined()
    expect(sanitizeAvatarImage(42)).toBeUndefined()
  })

  it('rejects oversized uploads and disguised SVG files before decoding', async () => {
    const svgAsPng = new Blob([SVG_BYTES], { type: 'image/png' })
    await expect(processAvatarFile(svgAsPng)).rejects.toThrow(AvatarImageError)
    await expect(processAvatarFile(svgAsPng)).rejects.toMatchObject({ code: 'avatar_unsupported_format' })

    const fakeLarge = {
      size: AVATAR_RAW_MAX_BYTES + 1,
      type: 'image/png',
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as Blob
    await expect(processAvatarFile(fakeLarge)).rejects.toMatchObject({ code: 'avatar_file_too_large' })
  })

  it('surfaces a synced custom image in library list when missing locally', () => {
    const synced = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA='
    const merged = mergeLibraryWithCurrent([], synced)
    expect(merged).toHaveLength(1)
    expect(merged[0].dataUrl).toBe(synced)
    expect(mergeLibraryWithCurrent(merged, synced)).toHaveLength(1)
  })
})
