import './test-dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import type { Bot } from '../types'
import { getAppConfig, setAppConfig } from '../lib/app-config'
import { BotAvatar } from './BotAvatar'
import { LiveAvatar } from './LiveAvatar'
import { MessageList } from './MessageList'
import { installTestDom } from './test-dom'

const VALID_WEBP = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA='
const VALID_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const makeBot = (extra: Partial<Bot> = {}): Bot => ({
  slug: 'orion',
  name: 'Orion',
  role: 'Helper',
  section: 'Team',
  sectionId: 'sec-team',
  model: 'local',
  status: 'idle',
  preview: '',
  timestamp: null,
  unread: 0,
  hidden: false,
  avatar: { color: '#3B82C4', shape: 'squircle' },
  ...extra,
})

describe('BotAvatar, LiveAvatar, and MessageList custom image behavior', () => {
  it('renders a valid custom image, rejects unsafe URLs, and falls back to SVG when img load errors', () => {
    const { container, DomEvent } = installTestDom()
    const root = createRoot(container as unknown as Element)
    try {
      act(() => {
        root.render(createElement(BotAvatar, { bot: makeBot({ avatar: { color: '#3B82C4', shape: 'cloud', image: VALID_WEBP } }), size: 48 }))
      })
      const img = container.querySelector('.bot-avatar-image')
      expect(img).not.toBeNull()
      expect(img?.tagName).toBe('IMG')
      expect(img?.getAttribute('src')).toBe(VALID_WEBP)
      expect(container.querySelector('svg')).toBeNull()
      expect(container.querySelector('.bot-avatar')?.className).toContain('has-image')

      // Simulate broken image decode/load -> automatic fallback to SVG shape
      act(() => {
        img?.dispatchEvent(new DomEvent('error'))
      })
      expect(container.querySelector('.bot-avatar-image')).toBeNull()
      expect(container.querySelector('svg')).not.toBeNull()

      // Unsafe remote URL or SVG data URL never renders an <img>
      act(() => {
        root.render(createElement(BotAvatar, { bot: makeBot({ avatar: { color: '#3B82C4', shape: 'cloud', image: 'https://evil.example/x.png' } }) }))
      })
      expect(container.querySelector('.bot-avatar-image')).toBeNull()
      expect(container.querySelector('svg')).not.toBeNull()

      act(() => {
        root.render(createElement(BotAvatar, { bot: makeBot({ avatar: { color: '#3B82C4', shape: 'cloud', image: 'data:image/svg+xml;base64,PHN2Zz4=' } }) }))
      })
      expect(container.querySelector('.bot-avatar-image')).toBeNull()
      expect(container.querySelector('svg')).not.toBeNull()
    } finally {
      act(() => root.unmount())
    }
  })

  it('keeps custom image visible with breathing halo while working instead of swapping to animated webp overlay', () => {
    const { container } = installTestDom()
    const root = createRoot(container as unknown as Element)
    const prev = getAppConfig()
    setAppConfig({ ...prev, animatedBots: ['orion'] })
    try {
      const workingWithImage = makeBot({ status: 'working', avatar: { color: '#3B82C4', shape: 'squircle', image: VALID_WEBP } })
      act(() => {
        root.render(createElement(LiveAvatar, { bot: workingWithImage, size: 72 }))
      })
      expect(container.querySelector('.live-avatar-halo')).not.toBeNull()
      expect(container.querySelector('.live-avatar-motion')).toBeNull()
      expect(container.querySelector('.bot-avatar-image')?.getAttribute('src')).toBe(VALID_WEBP)
      expect(container.querySelector('.live-avatar')?.className).toContain('has-custom-image')
    } finally {
      act(() => {
        setAppConfig(prev)
        root.unmount()
      })
    }
  })

  it('re-renders agent note avatars in MessageList when a bot custom avatar image changes', () => {
    const { container } = installTestDom()
    const root = createRoot(container as unknown as Element)
    const nova = makeBot({ slug: 'nova', name: 'Nova' })
    const messages = [{
      id: 'm1',
      role: 'system' as const,
      content: '',
      createdAt: '2026-11-16T00:00:00.000Z',
      agent: { kind: 'message' as const, from: 'orion', fromName: 'Orion', to: 'nova', text: 'Status check' },
    }]
    const renderList = (orion: Bot) => createElement(MessageList, {
      bot: nova,
      bots: [nova, orion],
      messages,
      streaming: '',
      streamKey: '',
      running: false,
      activity: '',
      workText: '',
      loading: false,
      onSuggestion: () => true,
      onOpenDocument: () => undefined,
      onOpenBot: () => undefined,
    })
    try {
      act(() => { root.render(renderList(makeBot({ avatar: { color: '#3B82C4', shape: 'squircle' } }))) })
      expect(container.querySelector('.agent-note-name')).not.toBeNull()
      expect(container.querySelector('.agent-note-name')?.querySelector('.bot-avatar-image')).toBeNull()

      // Update Orion's custom image without changing slug, name, shape, or color
      act(() => { root.render(renderList(makeBot({ avatar: { color: '#3B82C4', shape: 'squircle', image: VALID_WEBP } }))) })
      expect(container.querySelector('.agent-note-name')?.querySelector('.bot-avatar-image')?.getAttribute('src')).toBe(VALID_WEBP)

      // Swap to another custom image
      act(() => { root.render(renderList(makeBot({ avatar: { color: '#3B82C4', shape: 'squircle', image: VALID_PNG } }))) })
      expect(container.querySelector('.agent-note-name')?.querySelector('.bot-avatar-image')?.getAttribute('src')).toBe(VALID_PNG)

      // Revert back to shape
      act(() => { root.render(renderList(makeBot({ avatar: { color: '#3B82C4', shape: 'squircle' } }))) })
      expect(container.querySelector('.agent-note-name')?.querySelector('.bot-avatar-image')).toBeNull()
    } finally {
      act(() => root.unmount())
    }
  })
})
