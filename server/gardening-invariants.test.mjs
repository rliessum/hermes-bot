import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import configModule from './config.cjs'
import { defaultVideoRoots } from './video-stream.mjs'
import revealMediaModule from '../electron/reveal-media.cjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function walkFiles(dir, { skipDirs = new Set(['node_modules', '__pycache__', '.git', 'dist', 'release']) } = {}) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full, { skipDirs }))
    else out.push(full)
  }
  return out
}

function extractObjectKeys(source, constName) {
  const start = source.indexOf(`const ${constName}`)
  if (start < 0) throw new Error(`Missing const ${constName}`)
  const open = source.indexOf('{', start)
  let depth = 0
  let end = -1
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) { end = i; break }
    }
  }
  if (end < 0) throw new Error(`Unterminated object for ${constName}`)
  const body = source.slice(open + 1, end).replace(/\/\/[^\n]*/g, '')
  const keys = []
  const re = /(?:^|[{,\s])([a-z0-9]+)\s*:/gm
  for (const match of body.matchAll(re)) keys.push(match[1])
  return keys.sort()
}

function extractStringSet(source, constName) {
  const match = source.match(new RegExp(`const ${constName}\\s*=\\s*new Set\\(\\[([\\s\\S]*?)\\]\\)`))
  if (!match) throw new Error(`Missing Set ${constName}`)
  return [...match[1].matchAll(/'([a-z0-9]+)'/g)].map((m) => m[1]).sort()
}

export function findDisallowedAdoptableCookieUsages(serverIndexSource) {
  const allowedContexts = new Set([
    'adoptableCookieHeader',
    'hermesFetch',
    'handleSharedSettings',
    'handleDocument',
    'server',
  ])
  const lines = serverIndexSource.split(/\r?\n/)
  let currentFn = 'top-level'
  const violations = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const fnMatch = line.match(/^(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/)
    if (fnMatch) currentFn = fnMatch[1]
    else if (/^const server = http\.createServer/.test(line)) currentFn = 'server'
    if (line.includes('adoptableCookieHeader') && !allowedContexts.has(currentFn)) {
      violations.push({ line: i + 1, fn: currentFn, text: line.trim() })
    }
  }
  return violations
}

// Browser Vault keychain runs in its own LaunchAgent process outside the HermesBot app env.
const CHILD_ENV_EXCEPTIONS = new Set([
  'server/browser-vault/keychain.mjs',
])

export function checkServerChildProcessEnv(relPath, source) {
  if (!source.includes('node:child_process')) return null
  if (CHILD_ENV_EXCEPTIONS.has(relPath)) return null
  const usesChildEnv = /childEnv\s*\(/.test(source)
  const usesExplicitMinimalEnv = /env\s*:\s*\{\s*PATH\s*:/.test(source)
  if (!usesChildEnv && !usesExplicitMinimalEnv) {
    return `${relPath} spawns a child process without childEnv() from server/child-env.mjs (or an explicit minimal env allowlist)`
  }
  return null
}

export function findSuppressionComments(relPath, source) {
  const hits = []
  const lines = source.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    if (/@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable/.test(lines[i])) {
      hits.push(`${relPath}:${i + 1}: ${lines[i].trim()}`)
    }
  }
  return hits
}

describe('repo gardening invariants', () => {
  it('never uses adoptableCookieHeader in local-disk or unallowed route handlers', () => {
    const source = readFileSync(path.join(ROOT, 'server', 'index.mjs'), 'utf8')
    const violations = findDisallowedAdoptableCookieUsages(source)
    expect(
      violations,
      'Use browserSession(request) instead of adoptableCookieHeader(request) on route handlers',
    ).toEqual([])
  })

  it('scrubs child process env with childEnv() across every server/ child_process caller', () => {
    const files = walkFiles(path.join(ROOT, 'server'))
      .filter((f) => /\.(mjs|cjs)$/.test(f) && !/\.test\./.test(f))
    const violations = []
    for (const file of files) {
      const rel = path.relative(ROOT, file)
      const err = checkServerChildProcessEnv(rel, readFileSync(file, 'utf8'))
      if (err) violations.push(err)
    }
    expect(violations).toEqual([])
  })

  it('keeps media, document, reveal, and default video root allowlists identical across server, client, and Electron', () => {
    const serverSource = readFileSync(path.join(ROOT, 'server', 'index.mjs'), 'utf8')
    const clientSource = readFileSync(path.join(ROOT, 'src', 'lib', 'media.ts'), 'utf8')

    const serverMedia = extractObjectKeys(serverSource, 'MEDIA_TYPES')
    const serverDocs = extractObjectKeys(serverSource, 'DOCUMENT_TYPES')
    const serverAll = [...new Set([...serverMedia, ...serverDocs])].sort()

    const clientPlayable = extractObjectKeys(clientSource, 'PLAYABLE')
    const clientTextDocs = extractStringSet(clientSource, 'TEXT_DOCUMENTS')
    const clientAll = [...new Set([...clientPlayable, ...clientTextDocs])].sort()

    const revealAll = [...revealMediaModule.REVEAL_EXTENSIONS].sort()

    expect(clientAll, 'src/lib/media.ts PLAYABLE + TEXT_DOCUMENTS drifted from server/index.mjs').toEqual(serverAll)
    expect(revealAll, 'electron/reveal-media.cjs REVEAL_EXTENSIONS drifted from server/index.mjs').toEqual(serverAll)

    const fakeHome = '/tmp/hermesbot-roots-parity'
    const configRoots = configModule.loadConfig({ env: { HERMESBOT_NO_PRIVATE: '1' }, home: fakeHome }).videoRoots
    expect(configRoots, 'server/config.cjs videoRoots drifted from server/video-stream.mjs defaultVideoRoots').toEqual(
      defaultVideoRoots(fakeHome),
    )
  })

  it('keeps hermes-plugins/ and hermes-plugins-test/ source trees synchronized', () => {
    const prodRoot = path.join(ROOT, 'hermes-plugins')
    const testRoot = path.join(ROOT, 'hermes-plugins-test')
    const snapshot = (base) => {
      const map = new Map()
      for (const file of walkFiles(base)) {
        if (file.endsWith('.pyc') || path.basename(file) === '.DS_Store') continue
        const rel = path.relative(base, file)
        const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
        map.set(rel, digest)
      }
      return map
    }
    const prod = snapshot(prodRoot)
    const mirror = snapshot(testRoot)
    const diffs = []
    for (const [rel, hash] of prod) {
      if (!mirror.has(rel)) diffs.push(`missing in hermes-plugins-test: ${rel}`)
      else if (mirror.get(rel) !== hash) diffs.push(`content differs: ${rel}`)
    }
    for (const rel of mirror.keys()) {
      if (!prod.has(rel)) diffs.push(`missing in hermes-plugins: ${rel}`)
    }
    expect(diffs).toEqual([])
  })

  it('contains no dead eslint-disable or TypeScript suppression comments in non-test source files', () => {
    const roots = ['server', 'electron', 'src'].map((d) => path.join(ROOT, d))
    const hits = []
    for (const dir of roots) {
      for (const file of walkFiles(dir)) {
        if (!/\.(mjs|cjs|ts|tsx)$/.test(file) || /\.test\./.test(file)) continue
        if (!statSync(file).isFile()) continue
        const rel = path.relative(ROOT, file)
        hits.push(...findSuppressionComments(rel, readFileSync(file, 'utf8')))
      }
    }
    expect(hits, 'Remove stale eslint-disable or @ts-* suppressions and fix the underlying type/code').toEqual([])
  })
})
