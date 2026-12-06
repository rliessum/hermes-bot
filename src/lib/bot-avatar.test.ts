import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../types'
import { BOT_CARD_KEY } from './bot-manage'
import { saveBotAvatar } from './bot-profile'
import { createBot, createdBotEntry } from './bot-create'
import { loadRoster, type HermesClient } from './hermes'

const VALID_WEBP = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA='
const VALID_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const sampleBot = (extra: Partial<Bot> = {}): Bot => ({
  slug: 'orion',
  name: 'Orion',
  role: 'Research',
  section: 'Team',
  sectionId: 'sec-team',
  model: 'claude-sonnet',
  status: 'idle',
  preview: '',
  timestamp: null,
  unread: 0,
  hidden: false,
  avatar: { color: '#3B82C4', shape: 'squircle' },
  ...extra,
})

function fakeGateway(initialCard: Record<string, unknown> = {}) {
  const profile = {
    name: 'orion',
    ui_meta: { [BOT_CARD_KEY]: { title: 'Orion', desktopCustomFlag: 'keep-me', ...initialCard } } as Record<string, unknown>,
    ui_meta_revisions: { [BOT_CARD_KEY]: 2 },
  }
  const writes: Array<Record<string, unknown>> = []
  const client = {
    request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'profiles.list') return { profiles: [structuredClone(profile)] }
      if (method === 'profiles.configure') {
        writes.push(structuredClone(params || {}))
        profile.ui_meta = { ...profile.ui_meta, ...(params?.ui_meta as Record<string, unknown>) }
        profile.ui_meta_revisions[BOT_CARD_KEY] += 1
        return { ok: true, applied: { ui_meta: true, ui_meta_revisions: { ...profile.ui_meta_revisions } } }
      }
      return {}
    }),
  }
  return { client, profile, writes }
}

describe('custom avatar ui_meta round-trip and boundary rules', () => {
  it('saves custom image to ui_meta while preserving unknown keys and removes image on revert to shape', async () => {
    const { client, profile, writes } = fakeGateway()
    const bot = sampleBot()

    await saveBotAvatar(client, bot, { color: '#3FA66B', shape: 'cloud', image: VALID_WEBP })
    expect(writes[0]).toMatchObject({
      name: 'orion',
      ui_meta_expected_revisions: { [BOT_CARD_KEY]: 2 },
    })
    const cardAfterSet = profile.ui_meta[BOT_CARD_KEY] as Record<string, unknown>
    expect(cardAfterSet.desktopCustomFlag).toBe('keep-me')
    expect(cardAfterSet.imageKind).toBe('image')
    expect(cardAfterSet.image).toBe(VALID_WEBP)

    await saveBotAvatar(client, { ...bot, avatar: { color: '#3FA66B', shape: 'cloud', image: VALID_WEBP } }, { color: '#3FA66B', shape: 'hex', image: null })
    const cardAfterRevert = profile.ui_meta[BOT_CARD_KEY] as Record<string, unknown>
    expect(cardAfterRevert.desktopCustomFlag).toBe('keep-me')
    expect(cardAfterRevert.imageKind).toBe('shape')
    expect('image' in cardAfterRevert).toBe(false)
    expect(cardAfterRevert.shape).toBe('hex')
  })

  it('refuses SVG and remote URLs in saveBotAvatar', async () => {
    const { client } = fakeGateway()
    await expect(saveBotAvatar(client, sampleBot(), { image: 'data:image/svg+xml;base64,PHN2Zz4=' })).rejects.toThrow('unsupported_media_type')
    await expect(saveBotAvatar(client, sampleBot(), { image: 'https://evil.example/a.png' })).rejects.toThrow('unsupported_media_type')
  })

  it('parses valid ui_meta avatar image in loadRoster and ignores unsafe or shape-mode images', async () => {
    const request = vi.fn(async (method: string) => {
      if (method !== 'profiles.list') return {}
      return {
        profiles: [
          { name: 'orion', ui_meta: { [BOT_CARD_KEY]: { title: 'Orion', imageKind: 'image', image: VALID_WEBP } } },
          { name: 'lyra', ui_meta: { [BOT_CARD_KEY]: { title: 'Lyra', imageKind: 'shape', image: VALID_WEBP } } },
          { name: 'sage', ui_meta: { [BOT_CARD_KEY]: { title: 'Sage', imageKind: 'image', image: 'https://evil.example/pic.png' } } },
          { name: 'nova', ui_meta: { [BOT_CARD_KEY]: { title: 'Nova', imageKind: 'image', image: 'data:image/svg+xml;base64,PHN2Zz4=' } } },
        ],
      }
    })
    const { bots } = await loadRoster({ request } as unknown as HermesClient, async () => [])
    const bySlug = Object.fromEntries(bots.map((item) => [item.slug, item]))
    expect(bySlug.orion.avatar?.image).toBe(VALID_WEBP)
    expect(bySlug.lyra.avatar?.image).toBeUndefined()
    expect(bySlug.sage.avatar?.image).toBeUndefined()
    expect(bySlug.nova.avatar?.image).toBeUndefined()
  })

  it('writes custom image on bot creation and exposes it in optimistic entry', async () => {
    const profiles: Array<Record<string, unknown>> = [{ name: 'default', is_default: true }]
    const writes: Array<Record<string, unknown>> = []
    const client = {
      request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        if (method === 'profiles.create') {
          profiles.push({ name: params?.name, ui_meta: {}, ui_meta_revisions: {} })
          return { ok: true }
        }
        if (method === 'profiles.list') return { profiles }
        if (method === 'profiles.configure') {
          writes.push(structuredClone(params || {}))
          return { ok: true, applied: { ui_meta: true, ui_meta_revisions: { [BOT_CARD_KEY]: 1 } } }
        }
        return {}
      }),
    }
    const draft = { title: 'Pixel', slug: 'pixel', color: '#3B82C4', shape: 'squircle', image: VALID_PNG }
    expect(createdBotEntry(draft).avatar?.image).toBe(VALID_PNG)
    await createBot(client, draft, { wait: async () => undefined, now: () => 1_700 })
    expect(writes[0]).toMatchObject({
      name: 'pixel',
      ui_meta: {
        [BOT_CARD_KEY]: { title: 'Pixel', shape: 'squircle', color: '#3B82C4', imageKind: 'image', image: VALID_PNG, created: 1_700 },
      },
    })
  })
})
