// Top-level domains a scheme-less web address may end in. A short list on purpose: `notes.md` or
// `build.sh` look like hosts too, and must never become links to the web.
const TLDS = 'com|org|net|io|ai|app|dev|co|fr|eu|de|uk|us|ca|es|it|nl|be|ch|info|me|tv|xyz|gg|cloud|tech|so|ly|fm|gov|edu'
const WEB_ADDRESS = new RegExp(`^(?:www\\.[a-z0-9-]+(?:\\.[a-z0-9-]+)*|(?:[a-z0-9-]+\\.)+(?:${TLDS}))(?::\\d{1,5})?(?:[/?#]|$)`, 'i')
const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const INTERNAL_ANCHOR = /^#(?:media:\d+|bot:[^\s]+)$/

function isApiPathname(pathname: string): boolean {
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return true
  }
  const normalized = decoded.replace(/^\/+/, '/')
  return normalized === '/api' || normalized.startsWith('/api/')
}

function isRelativeApiHref(value: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z0-9.-]+:\d{1,5}(?:[/?#]|$)/i.test(value)) return false
  if (value.startsWith('//')) return !/^\/\/[^/\s]+\.[a-z]{2,}/i.test(value) && /^\/\/+api(?:[/?#]|$)/i.test(value)
  try {
    const resolved = new URL(value.replace(/\\/g, '/'), 'https://hermesbot.local/')
    return resolved.origin === 'https://hermesbot.local' && isApiPathname(resolved.pathname)
  } catch {
    return /^\/+api(?:[/?#]|$)/i.test(value)
  }
}

/**
 * The href to render for a link in a bot message. An address written without its scheme
 * (`www.example.com/x`, `example.com/path`, `//example.com`) gets `https://`, so it does not
 * resolve against the app's own origin. Relative `/api` links are blocked so clicking a Markdown
 * link cannot open `/api/document` in a top-level browser tab.
 */
export function normalizeHref(href: string | undefined): string | undefined {
  if (!href) return href
  const value = href.trim()
  if (!value) return href
  if (isRelativeApiHref(value)) return undefined
  if (value.startsWith('#') || value.startsWith('/') && !value.startsWith('//') || value.startsWith('.') || value.startsWith('~')) return href
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z0-9.-]+:\d{1,5}(?:[/?#]|$)/i.test(value)) return href
  if (value.startsWith('//')) return /^\/\/[^/\s]+\.[a-z]{2,}/i.test(value) ? `https:${value}` : href
  return WEB_ADDRESS.test(value) ? `https://${value}` : href
}

/** External Markdown href (`http:`, `https:`, `mailto:`), or `undefined` when disallowed. */
export function safeExternalHref(href: string | undefined, appOrigin = typeof location !== 'undefined' ? location.origin : ''): string | undefined {
  const normalized = normalizeHref(href)?.trim()
  if (!normalized) return undefined
  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch {
    return undefined
  }
  if (!SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return undefined
  if (parsed.protocol === 'mailto:') return parsed.pathname ? normalized : undefined
  if (!parsed.hostname) return undefined
  if (appOrigin && parsed.origin === appOrigin && isApiPathname(parsed.pathname)) return undefined
  return normalized
}

/**
 * ReactMarkdown `urlTransform`: allows only `http:`, `https:`, `mailto:`, and internal
 * `#media:` / `#bot:` link anchors; everything else (`irc:`, `ircs:`, `xmpp:`, `javascript:`,
 * `data:`, `blob:`, `file:`, `/api/...`, arbitrary relative paths) becomes `''`.
 */
export function markdownUrlTransform(url: string, key?: string): string {
  const value = url.trim()
  if (!value) return ''
  if (key !== 'src' && INTERNAL_ANCHOR.test(value)) return value
  if (key === 'src' && /^mailto:/i.test(value)) return ''
  return safeExternalHref(value) ?? ''
}
