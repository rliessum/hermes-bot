const hits = new Map()
const dedupe = new Map()

function sweepHits(now) {
  for (const [entryKey, bucket] of hits) {
    const active = bucket.filter((expiresAt) => expiresAt > now)
    if (active.length) hits.set(entryKey, active)
    else hits.delete(entryKey)
  }
}

function sweepDedupe(now) {
  for (const [entryKey, expiresAt] of dedupe) {
    if (expiresAt <= now) dedupe.delete(entryKey)
  }
}

export function rateLimit(key, { windowMs = 60_000, max = 20, now = Date.now() } = {}) {
  sweepHits(now)
  const recent = hits.get(key) || []
  if (recent.length >= max) return false
  recent.push(now + windowMs)
  hits.set(key, recent)
  return true
}

export function dedupeRecent(key, { windowMs = 60_000, now = Date.now() } = {}) {
  sweepDedupe(now)
  const expiresAt = dedupe.get(key)
  if (expiresAt !== undefined && expiresAt > now) return false
  dedupe.set(key, now + windowMs)
  return true
}

export function rateLimitSizes() {
  return { hits: hits.size, dedupe: dedupe.size }
}

export function resetRateLimitState() {
  hits.clear()
  dedupe.clear()
}