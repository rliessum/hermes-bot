import './test-dom'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { APPROVED_MAIL_INSTRUCTION } from '../lib/mail'
import type { Bot, ChatMessage } from '../types'
import { AgentNote, MessageList, autoRouteModel, autoRoutesByMessage, autoRouteTitle, currentAutoRoute } from './MessageList'
import { installTestDom } from './test-dom'

const bot = (extra: Partial<Bot> = {}): Bot => ({
  slug: 'demo', name: 'Demo', role: 'Helper', section: 'Team', sectionId: 'team', model: 'local',
  status: 'idle', preview: '', timestamp: null, unread: 0, hidden: false, ...extra,
})

const at = '2026-11-16T00:00:00.000Z'
const message = (extra: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role' | 'content'>): ChatMessage => ({ createdAt: at, ...extra })

const approved = [
  '```hermes-mail-approved',
  'Id: m1',
  'From: Bot <bot@exemple.test>',
  'To: a@exemple.test',
  'Subject: Bonjour',
  '',
  'Corps',
  '```',
].join('\n')

function list(extra: Partial<Parameters<typeof MessageList>[0]> = {}) {
  return createElement(MessageList, {
    bot: bot(),
    bots: [],
    messages: [],
    streaming: '',
    streamKey: '',
    running: false,
    activity: '',
    workText: '',
    loading: false,
    onSuggestion: () => true,
    onOpenDocument: () => undefined,
    onOpenBot: () => undefined,
    ...extra,
  })
}

const noteText = [
  'Link: https://x.com/example/status/1',
  '',
  'Text:',
  '```',
  'Wire sent.',
  '```',
  '',
  'MEDIA:/tmp/picture.png',
  '',
  '```hermes-mail',
  'Id: m1',
  'From: Bot <bot@exemple.test>',
  'To: a@exemple.test',
  'Subject: Secret',
  '',
  'Hello there',
  '```',
  '',
  approved,
].join('\n')

describe('MessageList', () => {
  it('renders a streaming local reply as plain text and markdown once it is finished', () => {
    const streaming = renderToStaticMarkup(list({ streamReply: true, streaming: '**not bold**', streamKey: 'live', running: true }))
    expect(streaming).toContain('stream-plain')
    expect(streaming).toContain('**not bold**')
    expect(streaming).toContain('aria-hidden="true"')
    expect(streaming).not.toContain('<strong>')
    const done = renderToStaticMarkup(list({
      streamReply: true,
      messages: [message({ id: 'a', role: 'assistant', content: '**bold**' })],
    }))
    expect(done).toContain('<strong>bold</strong>')
    expect(done).not.toContain('stream-plain')
  })

  it('shows an approved-mail receipt only in a user message and hides the model instruction', () => {
    const user = renderToStaticMarkup(list({
      messages: [message({ id: 'u', role: 'user', content: `${APPROVED_MAIL_INSTRUCTION}\n\n${approved}` })],
    }))
    expect(user).toContain('mail-note')
    expect(user).toContain('Bonjour, à a@exemple.test')
    expect(user).not.toContain(APPROVED_MAIL_INSTRUCTION)
    const assistant = renderToStaticMarkup(list({
      messages: [message({ id: 'a', role: 'assistant', content: approved })],
    }))
    expect(assistant).not.toContain('mail-note')
    expect(assistant).not.toContain('Bonjour, à a@exemple.test')
    expect(assistant).toContain('<pre>')
  })

  it('renders a hermes-mail card even when the bot wrapped it in a text fence', () => {
    const content = [
      'Voici le mail, carte pour validation :',
      '',
      '````text',
      '````hermes-mail',
      'Id: sefrax-dec1',
      'Draft-Id: 221',
      'From: Alex Rivera <alex@example.com>',
      'To: Sefrax Team <contact@sefrax.com>',
      'Cc:',
      'Subject: Re: Want to buy a slot for my link',
      'Reply-Label: Anton (Sefrax)',
      'In-Reply-To: <m1@exemple.test>',
      'References: <m0@exemple.test>',
      '',
      'Hi Anton,',
      '',
      'Confirmed: we start on December 1, 2026.',
      '',
      'Best,',
      'Alex',
      '````',
      '````',
    ].join('\n')
    const html = renderToStaticMarkup(list({
      messages: [message({ id: 'a', role: 'assistant', content })],
    }))
    expect(html).toContain('mail-card')
    expect(html).toContain('Alex Rivera &lt;alex@example.com&gt;')
    expect(html).toContain('Hi Anton,')
    expect(html).not.toContain('````hermes-mail')
    expect(html).not.toContain('````text')
  })

  it('does not turn a data url into an image', () => {
    const html = renderToStaticMarkup(list({
      messages: [message({ id: 'a', role: 'assistant', content: 'Look ![Shot](data:image/png;base64,aaaa)' })],
    }))
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href=')
    expect(html).toContain('Shot')
  })

  it('allows only http, https, mailto, #media:, and #bot: in Markdown links and images', () => {
    const content = [
      '[Safe](https://example.com/docs)',
      '[Bare](www.example.com/x)',
      '[Mail](mailto:a@example.com)',
      '@iris',
      'MEDIA:/tmp/photo.png',
      '[ApiDoc](/api/document?profile=demo&path=/tmp/x.html)',
      '[ApiExact](/api)',
      '[Irc](irc://irc.example.com/chan)',
      '[Ircs](ircs://irc.example.com/chan)',
      '[Xmpp](xmpp:user@example.com)',
      '[Js](javascript:alert(1))',
      '[Data](data:text/html,<script>alert(1)</script>)',
      '[Blob](blob:http://127.0.0.1:4330/1234)',
      '[File](file:///etc/passwd)',
      '![SafeImg](https://example.com/pic.png)',
      '![ApiImg](/api/document?path=/tmp/x.html)',
      '![FileImg](file:///etc/passwd)',
    ].join(' ')
    const html = renderToStaticMarkup(list({
      bots: [bot({ slug: 'iris', name: 'Iris' })],
      messages: [message({ id: 'a', role: 'assistant', content })],
    }))
    expect(html).toContain('href="https://example.com/docs"')
    expect(html).toContain('href="https://www.example.com/x"')
    expect(html).toContain('href="mailto:a@example.com"')
    expect(html).toContain('href="https://example.com/pic.png"')
    expect(html).toContain('mention-chip')
    expect(html).toContain('/api/media?')
    for (const forbidden of ['/api/document', 'href="/api"', 'irc:', 'ircs:', 'xmpp:', 'javascript:', 'data:', 'blob:', 'file:']) {
      expect(html).not.toContain(forbidden)
    }
    for (const label of ['ApiDoc', 'ApiExact', 'Irc', 'Ircs', 'Xmpp', 'Js', 'Data', 'Blob', 'File', 'ApiImg', 'FileImg']) {
      expect(html).toContain(`<span>${label}</span>`)
    }
  })

  it('renders a note between bots without a mail card or a tweet card, media kept', () => {
    const html = renderToStaticMarkup(createElement(AgentNote, {
      message: message({
        id: 'note',
        role: 'user',
        content: '',
        agent: { kind: 'reply', from: 'alpha', to: 'beta', text: noteText },
      }),
      profile: 'demo',
      initiallyOpen: true,
      onOpenImages: () => undefined,
      onOpenDocument: () => undefined,
    }))
    expect(html).toContain('Hello there')
    expect(html).toContain('Wire sent.')
    expect(html).not.toContain('mail-card')
    expect(html).not.toContain('mail-note')
    expect(html).not.toContain('tweet-card')
    // Files a bot cites in a reply to another bot stay viewable (product rule), through /api/media only.
    expect(html).not.toContain('file://')
  })

  it('announces a local reply once, when streaming finishes, not on each token', async () => {
    const { container } = installTestDom()
    const root = createRoot(container as unknown as Element)
    const render = (streaming: string, messages: ChatMessage[] = [], streamKey = 'live') => act(async () => {
      root.render(list({ streamReply: true, streaming, streamKey, messages, running: Boolean(streaming) }))
    })
    await render('tok-1')
    await render('tok-1 tok-2')
    const region = () => container.querySelector('.visually-hidden')
    expect(region()?.getAttribute('aria-live')).toBe('polite')
    expect(region()?.textContent).toBe('')
    expect(container.textContent).toContain('tok-1 tok-2')
    await render('', [message({ id: 'live', role: 'assistant', content: 'FULL-REPLY' })], '')
    expect(region()?.textContent).toBe('FULL-REPLY')
    await act(async () => { root.unmount() })
  })

  it('shows a calm empty state before the first message', () => {
    const html = renderToStaticMarkup(list({ loading: false, messages: [] }))
    expect(html).toContain('chat-empty')
    expect(html).toContain('Demo')
    expect(html).toContain('Helper')
  })

  it('styles a failed outbound message in the meta and bubble', () => {
    const html = renderToStaticMarkup(list({
      messages: [message({ id: 'f', role: 'user', content: 'Hello', failed: true })],
    }))
    expect(html).toContain('is-failed')
    expect(html).toMatch(/sendFailed|Échec|Failed to send/i)
  })

  it('does not announce a reply that was already finished when the list opened', async () => {
    const { container } = installTestDom()
    const root = createRoot(container as unknown as Element)
    await act(async () => {
      root.render(list({
        streamReply: true,
        messages: [message({ id: 'a', role: 'assistant', content: 'Already there' })],
      }))
    })
    expect(container.querySelector('.visually-hidden')?.textContent).toBe('')
    await act(async () => { root.unmount() })
  })
})

describe('Auto routing labels', () => {
  const route = { mode: 'auto' as const, category: 'code', chosen: 'openrouter/moonshot/kimi-k2.8', reason: 'best score for code' }
  const free = { mode: 'auto-free' as const, category: 'chat', chosen: 'nvidia/llama-4', reason: 'free tier' }

  it('names the short model and keeps category and reason for the tooltip', () => {
    expect(autoRouteModel(route)).toBe('Kimi K2.8 · OpenRouter')
    expect(autoRouteTitle(route)).toBe('openrouter/moonshot/kimi-k2.8 · code · best score for code')
  })

  it('maps each reply to the pick of the user turn before it, skipping milestones', () => {
    const messages = [
      message({ id: 'u1', role: 'user', content: 'a', autoRoute: route }),
      message({ id: 'p1', role: 'assistant', content: 'step', progress: true }),
      message({ id: 'a1', role: 'assistant', content: 'done' }),
      message({ id: 'u2', role: 'user', content: 'b' }),
      message({ id: 'a2', role: 'assistant', content: 'plain' }),
    ]
    const { replies, answered } = autoRoutesByMessage(messages)
    expect(replies.get('a1')).toBe(route)
    expect(replies.has('p1')).toBe(false)
    expect(replies.has('a2')).toBe(false)
    expect(answered.has('u1')).toBe(true)
    expect(currentAutoRoute(messages)).toBeUndefined()
    expect(currentAutoRoute(messages.slice(0, 2))).toBe(route)
  })

  const renderLive = async (extra: Partial<Parameters<typeof MessageList>[0]>) => {
    const { container } = installTestDom()
    const root = createRoot(container as unknown as Element)
    await act(async () => { root.render(list(extra)) })
    const labels = Array.from(container.querySelectorAll('.working-auto-route, .message-auto-route')).map((node) => ({
      className: node.getAttribute('class'), text: node.textContent, title: node.getAttribute('title'),
    }))
    await act(async () => { root.unmount() })
    return labels
  }

  it('shows the routed model on the working line while the bot works', async () => {
    const labels = await renderLive({
      running: true,
      messages: [message({ id: 'u1', role: 'user', content: 'Hello', autoRoute: route })],
    })
    // Shown once: on the working line, not again on the user bubble.
    expect(labels).toHaveLength(1)
    expect(labels[0].className).toBe('working-auto-route')
    expect(labels[0].text).toContain('Kimi K2.8 · OpenRouter')
    expect(labels[0].title).toContain('best score for code')
  })

  it('keeps a small label on the finished answer, not on the question', () => {
    const html = renderToStaticMarkup(list({
      messages: [
        message({ id: 'u1', role: 'user', content: 'Hello', autoRoute: free }),
        message({ id: 'a1', role: 'assistant', content: 'Hi' }),
      ],
    }))
    expect(html).not.toContain('working-auto-route')
    expect(html.match(/class="message-auto-route"/g)?.length).toBe(1)
    expect(html).toMatch(/message-assistant[\s\S]*message-auto-route[\s\S]*Llama 4 · NVIDIA/)
  })

  it('shows the fallback model on the working line and under the finished answer', async () => {
    const answeredBy = {
      chosen: 'cursor/composer-2.5', provider: 'cursor', model: 'cursor/composer-2.5', fallback: true as const,
      fromModel: 'netprojects--Inkling-2-Lite-MLX-4-8bit', reason: 'HTTP 409',
    }
    const messages = [
      message({ id: 'u1', role: 'user', content: 'Hello', answeredBy }),
      message({ id: 'a1', role: 'assistant', content: 'Hi', answeredBy }),
    ]
    const live = await renderLive({ running: true, messages: messages.slice(0, 1) })
    expect(live).toHaveLength(1)
    expect(live[0].className).toBe('working-auto-route')
    expect(live[0].text).toContain('Composer 2.5 · Cursor (secours)')
    const html = renderToStaticMarkup(list({ running: false, messages }))
    expect(html.match(/class="message-auto-route"/g)?.length).toBe(1)
    expect(html).toContain('Composer 2.5 · Cursor (secours)')
    expect(html).not.toContain('working-auto-route')
  })

  it('shows no label outside Auto mode', async () => {
    const labels = await renderLive({
      running: true,
      messages: [message({ id: 'u1', role: 'user', content: 'Hello' }), message({ id: 'a1', role: 'assistant', content: 'Hi' })],
    })
    expect(labels).toHaveLength(0)
  })
})

describe('progress steps', () => {
  const user = message({ id: 'u', role: 'user', content: 'Go' })
  const first = message({ id: 'p1', role: 'assistant', content: 'Je regarde.', progress: true })
  const second = message({ id: 'p2', role: 'assistant', content: 'J’écris.', progress: true })
  const answer = message({ id: 'a', role: 'assistant', content: 'Terminé.' })

  it('shows only the latest step while the turn runs, then stays collapsed', async () => {
    const { container } = installTestDom()
    const root = createRoot(container as unknown as Element)
    const view = (running: boolean, messages: ChatMessage[]) => list({ running, messages, progressInThread: true })
    await act(async () => { root.render(view(true, [user, first, second])) })
    expect(container.querySelector('.progress-live')?.textContent).toBe('J’écris.')
    expect(container.querySelector('.progress-toggle')).toBeNull()
    expect(container.querySelector('.progress-stack')).toBeNull()
    expect(container.textContent).not.toContain('Je regarde.')

    await act(async () => { root.render(view(false, [user, first, second, answer])) })
    const toggle = container.querySelector('.progress-toggle')
    expect(toggle?.textContent).toContain('Afficher 2 étapes')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.progress-line, .progress-live, .progress-stack')).toBeNull()
    expect(container.textContent).toContain('Terminé.')
    expect(container.textContent).not.toContain('Je regarde.')

    await act(async () => { toggle?.click() })
    expect(container.querySelectorAll('.progress-line').length).toBe(2)
    expect(container.querySelector('.progress-toggle')?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { container.querySelector('.progress-toggle')?.click() })
    expect(container.querySelector('.progress-line')).toBeNull()
    await act(async () => { root.unmount() })
  })

  it('replays a raw tool transcript as one collapsed step and never the script', async () => {
    const rush = readFileSync(new URL('../../tests/fixtures/tool-transcript-rush.txt', import.meta.url), 'utf8')
    const { container } = installTestDom()
    const root = createRoot(container as unknown as Element)
    const view = (running: boolean, messages: ChatMessage[], streaming = '') => list({
      running, messages, streaming, progressInThread: true,
    })
    await act(async () => { root.render(view(true, [user], rush)) })
    expect(container.textContent).not.toMatch(/\[Tool|python3|sha256|block_until/)
    expect(container.querySelector('.progress-live')?.textContent).toContain('Find 25–31 min vlog masters')

    await act(async () => { root.render(view(false, [user, message({ id: 'a', role: 'assistant', content: rush })])) })
    expect(container.textContent).toContain('joueurs en rond')
    expect(container.textContent).not.toMatch(/\[Tool|python3|sha256|block_until/)
    const toggle = container.querySelector('.progress-toggle')
    expect(toggle?.textContent).toContain('Afficher 1 étape')
    await act(async () => { toggle?.click() })
    expect(container.textContent).toContain('Commande lancée : Find 25–31 min vlog masters')
    await act(async () => { root.unmount() })
  })
})
