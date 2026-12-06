import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensurePreviewImage, ensureVideoPoster, findBinary, posterSeek, videoDemuxer } from './video-poster.mjs'

describe('video poster', () => {
  it('seeks to one second, or ten percent of a short clip', () => {
    expect(posterSeek(28 * 60)).toBe(1)
    expect(posterSeek(4)).toBeCloseTo(0.4)
    expect(posterSeek(0)).toBe(1)
  })

  it('finds ffmpeg on PATH or under Homebrew', () => {
    const found = findBinary('ffmpeg', { PATH: '' })
    if (found) expect(found).toMatch(/ffmpeg$/)
    else expect(found).toBe('')
  })

  it('maps extensions to strict demuxers and passes -protocol_whitelist file', async () => {
    expect(videoDemuxer('/tmp/a.mp4')).toBe('mov,mp4,m4a,3gp,3g2,mj2')
    expect(videoDemuxer('/tmp/a.mov')).toBe('mov,mp4,m4a,3gp,3g2,mj2')
    expect(videoDemuxer('/tmp/a.m4v')).toBe('mov,mp4,m4a,3gp,3g2,mj2')
    expect(videoDemuxer('/tmp/a.webm')).toBe('matroska,webm')
    expect(videoDemuxer('/tmp/playlist.m3u8')).toBe('')

    const dir = mkdtempSync(path.join(os.tmpdir(), 'hermesbot-poster-flags-'))
    try {
      const seen = []
      const webm = await ensureVideoPoster('/video/clip.webm', { size: 10, mtimeMs: 1 }, {
        cacheDir: dir,
        ffmpeg: '/opt/homebrew/bin/ffmpeg',
        ffprobe: '/opt/homebrew/bin/ffprobe',
        exec: async (bin, args) => {
          seen.push({ bin, args })
          if (args.includes('-show_entries')) return { code: 0, out: '5\n' }
          writeFileSync(args.at(-1), Buffer.alloc(64, 1))
          return { code: 0, out: '' }
        },
      })
      expect(webm.ok).toBe(true)
      expect(seen).toHaveLength(2)
      for (const call of seen) {
        const pwIdx = call.args.indexOf('-protocol_whitelist')
        expect(pwIdx).toBeGreaterThanOrEqual(0)
        expect(call.args[pwIdx + 1]).toBe('file')
        const fmtIdx = call.args.indexOf('-f')
        expect(fmtIdx).toBeGreaterThanOrEqual(0)
        expect(call.args[fmtIdx + 1]).toBe('matroska,webm')
      }

      const refused = await ensureVideoPoster('/video/playlist.m3u8', { size: 10, mtimeMs: 1 }, {
        cacheDir: dir,
        ffmpeg: '/opt/homebrew/bin/ffmpeg',
        ffprobe: '/opt/homebrew/bin/ffprobe',
      })
      expect(refused).toEqual({ ok: false, reason: 'unsupported_format' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('extracts a real poster from tests/fixtures/video.mp4 and scrubs HERMESBOT_VAULT_TOKEN from child env', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hermesbot-poster-real-'))
    const previous = process.env.HERMESBOT_VAULT_TOKEN
    process.env.HERMESBOT_VAULT_TOKEN = 'secret-vault-token'
    try {
      const fakeFfmpeg = path.join(dir, 'fake-ffmpeg.mjs')
      const envOut = path.join(dir, 'seen-env.txt')
      writeFileSync(fakeFfmpeg, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(envOut)}, String(process.env.HERMESBOT_VAULT_TOKEN ?? 'UNSET'))
writeFileSync(process.argv.at(-1), Buffer.alloc(64, 7))
`, { mode: 0o755 })
      chmodSync(fakeFfmpeg, 0o755)
      const stubbed = await ensureVideoPoster('/video/env-check.mp4', { size: 12, mtimeMs: 3 }, {
        cacheDir: dir,
        ffmpeg: fakeFfmpeg,
        ffprobe: '',
      })
      expect(stubbed.ok).toBe(true)
      expect(readFileSync(envOut, 'utf8')).toBe('UNSET')

      if (findBinary('ffmpeg')) {
        const fixture = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'tests', 'fixtures', 'video.mp4')
        const real = await ensureVideoPoster(fixture, {}, { cacheDir: path.join(dir, 'real-cache') })
        expect(real.ok).toBe(true)
        expect(readFileSync(real.file).length).toBeGreaterThan(32)
      }
    } finally {
      if (previous === undefined) delete process.env.HERMESBOT_VAULT_TOKEN
      else process.env.HERMESBOT_VAULT_TOKEN = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a cached frame and does not run ffmpeg again', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hermesbot-poster-'))
    let ran = 0
    const exec = async (_bin, args) => {
      ran += 1
      if (args.includes('-show_entries')) return { code: 0, out: '1680\n' }
      writeFileSync(args.at(-1), Buffer.alloc(64, 1))
      return { code: 0, out: '' }
    }
    const first = await ensureVideoPoster('/Volumes/Renders/video/capcut/1112.mov', { size: 9, mtimeMs: 3 }, {
      cacheDir: dir,
      ffmpeg: '/opt/homebrew/bin/ffmpeg',
      ffprobe: '/opt/homebrew/bin/ffprobe',
      exec,
    })
    expect(first.ok).toBe(true)
    expect(first.duration).toBe(1680)
    expect(readFileSync(first.file).length).toBe(64)
    const again = await ensureVideoPoster('/Volumes/Renders/video/capcut/1112.mov', { size: 9, mtimeMs: 3 }, {
      cacheDir: dir,
      ffmpeg: '/opt/homebrew/bin/ffmpeg',
      ffprobe: '/opt/homebrew/bin/ffprobe',
      exec,
    })
    expect(again.file).toBe(first.file)
    expect(ran).toBe(2)
  })

  it('retries the first frame when the one-second grab fails', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hermesbot-poster-retry-'))
    const seeks = []
    const file = await ensureVideoPoster('/video/a.mov', { size: 4, mtimeMs: 8 }, {
      cacheDir: dir,
      ffmpeg: '/opt/homebrew/bin/ffmpeg',
      ffprobe: '',
      exec: async (_bin, args) => {
        const at = args[args.indexOf('-ss') + 1]
        seeks.push(at)
        if (at === '0') writeFileSync(args.at(-1), Buffer.alloc(40, 2))
        return { code: at === '0' ? 0 : 1, out: '' }
      },
    })
    expect(seeks).toEqual(['1', '0'])
    expect(file.ok).toBe(true)
  })

  it('stays playable when ffmpeg is missing', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hermesbot-poster-none-'))
    const result = await ensureVideoPoster('/video/a.mov', { size: 1, mtimeMs: 1 }, {
      cacheDir: dir,
      ffmpeg: '',
      ffprobe: '',
    })
    expect(result).toEqual({ ok: false, reason: 'no_ffmpeg' })
  })

  it('leaves a jpeg as itself and converts heic when asked', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hermesbot-still-'))
    const jpeg = path.join(dir, 'still.jpg')
    writeFileSync(jpeg, 'jpeg')
    const same = await ensurePreviewImage(jpeg, { size: 4, mtimeMs: 1, contentType: 'image/jpeg' }, { cacheDir: dir })
    expect(same).toMatchObject({ ok: true, file: jpeg, contentType: 'image/jpeg' })
    const heic = path.join(dir, 'photo.heic')
    writeFileSync(heic, 'heic')
    const converted = await ensurePreviewImage(heic, { size: 4, mtimeMs: 2, contentType: 'image/heic' }, {
      cacheDir: dir,
      sips: '/usr/bin/sips',
      ffmpeg: '',
      exec: async (_bin, args) => {
        writeFileSync(args.at(-1), Buffer.alloc(48, 3))
        return { code: 0, out: '' }
      },
    })
    expect(converted.ok).toBe(true)
    expect(converted.contentType).toBe('image/jpeg')
    expect(converted.file).not.toBe(heic)
  })
})
