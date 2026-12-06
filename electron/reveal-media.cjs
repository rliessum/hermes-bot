const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const REVEAL_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'heif',
  'mp4', 'm4v', 'mov', 'webm',
  'mp3', 'm4a', 'wav', 'ogg', 'opus', 'flac',
  'pdf', 'html', 'htm', 'md', 'markdown', 'txt', 'log',
])

function hasTraversalSegment(value) {
  return value.includes('\0') || value.split(/[\\/]+/).includes('..')
}

/** Only an absolute local file can be revealed; `~/` belongs to this Mac's current user. */
function localMediaPath(value, home = os.homedir()) {
  if (typeof value !== 'string' || !value.trim() || hasTraversalSegment(value)) return null
  const candidate = value.startsWith('~/') ? path.resolve(home, value.slice(2)) : value
  if (!path.isAbsolute(candidate) || hasTraversalSegment(candidate)) return null
  return candidate
}

function revealExtension(file) {
  return REVEAL_EXTENSIONS.has(path.extname(file).slice(1).toLowerCase())
}

function isRegularFile(info) {
  return Boolean(info) && typeof info.isFile === 'function' && info.isFile()
}

/**
 * Reveal an existing media or document file in Finder. Directories, symlinks to disallowed
 * extensions, traversal segments, and any other extension do nothing, so a path named by a
 * page is not an existence check for arbitrary files.
 */
function revealMedia(value, { home = os.homedir(), stat = fs.statSync, realpath = fs.realpathSync, reveal } = {}) {
  const local = localMediaPath(value, home)
  if (!local || typeof reveal !== 'function' || !revealExtension(local)) return false
  let real
  try {
    real = realpath(local)
  } catch {
    return false
  }
  if (typeof real !== 'string' || !path.isAbsolute(real) || hasTraversalSegment(real) || !revealExtension(real)) return false
  let info
  try {
    info = stat(real)
  } catch {
    return false
  }
  if (!isRegularFile(info)) return false
  reveal(real)
  return true
}

module.exports = { localMediaPath, revealMedia, REVEAL_EXTENSIONS }
