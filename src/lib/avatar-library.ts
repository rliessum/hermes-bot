import { sanitizeAvatarImage } from './avatar-image'

export interface AvatarLibraryItem {
  id: string
  mime: string
  bytes: number
  createdAt: string
  url: string
  dataUrl: string
}

const DEMO_STORAGE_KEY = 'hermesbot.demo.avatars.v1'
const DEMO_MAX_ITEMS = 32

function readDemoItems(): AvatarLibraryItem[] {
  try {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const dataUrl = sanitizeAvatarImage((entry as Record<string, unknown>).dataUrl)
      const id = typeof (entry as Record<string, unknown>).id === 'string' ? (entry as Record<string, unknown>).id as string : ''
      if (!dataUrl || !id) return []
      return [{
        id,
        mime: typeof (entry as Record<string, unknown>).mime === 'string' ? (entry as Record<string, unknown>).mime as string : 'image/webp',
        bytes: typeof (entry as Record<string, unknown>).bytes === 'number' ? (entry as Record<string, unknown>).bytes as number : dataUrl.length,
        createdAt: typeof (entry as Record<string, unknown>).createdAt === 'string' ? (entry as Record<string, unknown>).createdAt as string : new Date().toISOString(),
        url: '',
        dataUrl,
      }]
    })
  } catch {
    return []
  }
}

function writeDemoItems(items: AvatarLibraryItem[]) {
  try {
    localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(items.slice(0, DEMO_MAX_ITEMS)))
  } catch {
    // Ignore storage quota errors in demo mode.
  }
}

function simpleHash(value: string): string {
  let h1 = 0xdeadbeef ^ value.length
  let h2 = 0x41c6ce57 ^ value.length
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

function cleanServerItems(raw: unknown): AvatarLibraryItem[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const obj = entry as Record<string, unknown>
    const dataUrl = sanitizeAvatarImage(obj.dataUrl)
    const id = typeof obj.id === 'string' ? obj.id : ''
    if (!dataUrl || !id) return []
    return [{
      id,
      mime: typeof obj.mime === 'string' ? obj.mime : 'image/webp',
      bytes: typeof obj.bytes === 'number' ? obj.bytes : dataUrl.length,
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : '',
      url: typeof obj.url === 'string' ? obj.url : '',
      dataUrl,
    }]
  })
}

export async function loadAvatarLibrary(demo: boolean): Promise<AvatarLibraryItem[]> {
  if (demo) return readDemoItems()
  const response = await fetch('/api/avatars', { credentials: 'same-origin', cache: 'no-store' })
  if (!response.ok) return []
  const body = await response.json().catch(() => ({}))
  return cleanServerItems(body.items)
}

export async function uploadAvatarImage(dataUrl: string, demo: boolean): Promise<AvatarLibraryItem> {
  const clean = sanitizeAvatarImage(dataUrl)
  if (!clean) throw new Error('unsupported_media_type')
  if (demo) {
    const existing = readDemoItems()
    const id = `demo-${simpleHash(clean)}`
    const found = existing.find((item) => item.id === id)
    if (found) return found
    const item: AvatarLibraryItem = {
      id,
      mime: clean.slice(5, clean.indexOf(';')),
      bytes: Math.floor(((clean.length - clean.indexOf(',') - 1) * 3) / 4),
      createdAt: new Date().toISOString(),
      url: '',
      dataUrl: clean,
    }
    writeDemoItems([item, ...existing])
    return item
  }
  const response = await fetch('/api/avatars', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ dataUrl: clean }),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(String(body.error || response.status))
  const [item] = cleanServerItems([body.item])
  if (!item) throw new Error('invalid_avatar_response')
  return item
}

export async function deleteAvatarImage(id: string, demo: boolean): Promise<void> {
  if (demo) {
    writeDemoItems(readDemoItems().filter((item) => item.id !== id))
    return
  }
  const response = await fetch(`/api/avatars/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  })
  if (!response.ok && response.status !== 404) {
    const body = await response.json().catch(() => ({}))
    throw new Error(String(body.error || response.status))
  }
}

/** Ensures a bot's synced custom image from another Mac appears selectable even if not in this Mac's local library yet. */
export function mergeLibraryWithCurrent(items: AvatarLibraryItem[], currentImage?: string): AvatarLibraryItem[] {
  const clean = sanitizeAvatarImage(currentImage)
  if (!clean) return items
  if (items.some((item) => item.dataUrl === clean)) return items
  return [
    {
      id: `synced-${simpleHash(clean)}`,
      mime: clean.slice(5, clean.indexOf(';')),
      bytes: Math.floor(((clean.length - clean.indexOf(',') - 1) * 3) / 4),
      createdAt: '',
      url: '',
      dataUrl: clean,
    },
    ...items,
  ]
}
