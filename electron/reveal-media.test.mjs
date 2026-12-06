import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const { localMediaPath, revealMedia, REVEAL_EXTENSIONS } = createRequire(import.meta.url)('./reveal-media.cjs')

const file = { isFile: () => true }
const directory = { isFile: () => false }

function fsMock(entries, links = {}) {
  const realpath = (filePath) => {
    const resolved = Object.prototype.hasOwnProperty.call(links, filePath) ? links[filePath] : filePath
    if (!Object.prototype.hasOwnProperty.call(entries, resolved)) {
      const error = new Error('missing')
      error.code = 'ENOENT'
      throw error
    }
    return resolved
  }
  const stat = (filePath) => {
    if (!Object.prototype.hasOwnProperty.call(entries, filePath)) {
      const error = new Error('missing')
      error.code = 'ENOENT'
      throw error
    }
    return entries[filePath]
  }
  return { stat, realpath }
}

describe('revealMedia', () => {
  it('reveals an existing regular file of an allowed type', () => {
    const reveal = vi.fn()
    const io = fsMock({ '/tmp/image.png': file })
    expect(revealMedia('/tmp/image.png', { ...io, reveal })).toBe(true)
    expect(reveal).toHaveBeenCalledWith('/tmp/image.png')
  })

  it('accepts every media and document extension the server serves, in any case', () => {
    const reveal = vi.fn()
    for (const extension of REVEAL_EXTENSIONS) {
      const local = `/tmp/clip.${extension}`
      expect(revealMedia(local, { ...fsMock({ [local]: file }), reveal }), extension).toBe(true)
    }
    expect(revealMedia('/tmp/photo.PNG', { ...fsMock({ '/tmp/photo.PNG': file }), reveal })).toBe(true)
    expect(reveal).toHaveBeenCalledTimes(REVEAL_EXTENSIONS.size + 1)
  })

  it('resolves a home-relative path on this Mac', () => {
    const reveal = vi.fn()
    const local = '/Users/test/Pictures/image.png'
    expect(revealMedia('~/Pictures/image.png', { home: '/Users/test', ...fsMock({ [local]: file }), reveal })).toBe(true)
    expect(reveal).toHaveBeenCalledWith(local)
  })

  it('refuses a directory, a missing file, and anything outside the allowlist', () => {
    const reveal = vi.fn()
    const io = fsMock({
      '/tmp/folder.png': directory,
      '/tmp/notes': directory,
      '/tmp/run.sh': file,
      '/tmp/pic.svg': file,
      '/tmp/noext': file,
    })
    expect(localMediaPath('image.png')).toBeNull()
    expect(revealMedia('image.png', { ...io, reveal })).toBe(false)
    expect(revealMedia('/missing/image.png', { ...io, reveal })).toBe(false)
    expect(revealMedia('/tmp/folder.png', { ...io, reveal })).toBe(false)
    expect(revealMedia('/tmp/notes', { ...io, reveal })).toBe(false)
    expect(revealMedia('/tmp/run.sh', { ...io, reveal })).toBe(false)
    expect(revealMedia('/tmp/pic.svg', { ...io, reveal })).toBe(false)
    expect(revealMedia('/tmp/noext', { ...io, reveal })).toBe(false)
    expect(reveal).not.toHaveBeenCalled()
  })

  it('rejects .. traversal segments and symlinks targeting disallowed extensions', () => {
    const reveal = vi.fn()
    const io = fsMock(
      { '/etc/passwd': file, '/Users/image.png': file, '/tmp/real.png': file },
      { '/tmp/innocent.png': '/etc/passwd', '/tmp/linked.png': '/tmp/real.png' },
    )
    for (const traversal of [
      '/tmp/../image.png',
      '~/../image.png',
      '~/Pictures/../../etc/passwd.png',
      '/tmp/a\\..\\image.png',
    ]) {
      expect(localMediaPath(traversal, '/Users/test'), traversal).toBeNull()
      expect(revealMedia(traversal, { home: '/Users/test', ...io, reveal }), traversal).toBe(false)
    }
    expect(revealMedia('/tmp/innocent.png', { ...io, reveal })).toBe(false)
    expect(reveal).not.toHaveBeenCalled()

    expect(revealMedia('/tmp/linked.png', { ...io, reveal })).toBe(true)
    expect(reveal).toHaveBeenCalledWith('/tmp/real.png')
  })

  it('resolves real filesystem symlinks with default fs.realpathSync', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-reveal-'))
    try {
      const secret = path.join(dir, 'secret.sh')
      const valid = path.join(dir, 'photo.png')
      const badLink = path.join(dir, 'innocent.png')
      const goodLink = path.join(dir, 'alias.png')
      fs.writeFileSync(secret, 'echo nope\n')
      fs.writeFileSync(valid, 'png')
      fs.symlinkSync(secret, badLink)
      fs.symlinkSync(valid, goodLink)

      const reveal = vi.fn()
      expect(revealMedia(badLink, { reveal })).toBe(false)
      expect(reveal).not.toHaveBeenCalled()

      expect(revealMedia(goodLink, { reveal })).toBe(true)
      expect(reveal).toHaveBeenCalledWith(fs.realpathSync(valid))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
