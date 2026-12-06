import { describe, expect, it } from 'vitest'
import { markdownUrlTransform, normalizeHref, safeExternalHref } from './links'

describe('normalizeHref', () => {
  it('adds https to an address written without a scheme', () => {
    expect(normalizeHref('www.example.com/x')).toBe('https://www.example.com/x')
    expect(normalizeHref('www.example.com/api/v1')).toBe('https://www.example.com/api/v1')
    expect(normalizeHref('api.io/docs')).toBe('https://api.io/docs')
    expect(normalizeHref('example.com/path?a=1#top')).toBe('https://example.com/path?a=1#top')
    expect(normalizeHref('docs.example.io')).toBe('https://docs.example.io')
    expect(normalizeHref('example.com:8080/x')).toBe('https://example.com:8080/x')
    expect(normalizeHref('//cdn.example.com/a')).toBe('https://cdn.example.com/a')
  })

  it('blocks relative /api and /api/ links', () => {
    for (const href of [
      '/api',
      '/api/',
      '/api/document?profile=a&path=%2Fx.html',
      '/api?probe=1',
      '/%61pi/document',
      '///api/document',
      './api/document',
      'api/document',
      '/x/../api/document',
    ]) {
      expect(normalizeHref(href), href).toBeUndefined()
    }
  })

  it('leaves links with a scheme, hash links, mentions and mail alone', () => {
    for (const href of ['https://example.com', 'http://example.com/a', 'mailto:a@example.com', 'tel:+33123', '#media:2', '#section', 'hermes-mention:iris', 'file:///tmp/a.md']) {
      expect(normalizeHref(href)).toBe(href)
    }
  })

  it('never turns a local path or a file name into a web link', () => {
    for (const href of ['/Users/test/notes.md', './notes.md', '../a/b.html', '~/projects/a.md', 'notes.md', 'build.sh', 'src/lib/a.ts', 'README.md', 'docs/index.html']) {
      expect(normalizeHref(href)).toBe(href)
    }
  })

  it('passes through an empty or missing href', () => {
    expect(normalizeHref(undefined)).toBeUndefined()
    expect(normalizeHref('')).toBe('')
  })
})

describe('markdownUrlTransform and safeExternalHref', () => {
  it('allows http, https, mailto, and internal #media: / #bot: link anchors', () => {
    expect(markdownUrlTransform('https://example.com/docs', 'href')).toBe('https://example.com/docs')
    expect(markdownUrlTransform('http://example.com/a', 'href')).toBe('http://example.com/a')
    expect(markdownUrlTransform('www.example.com/x', 'href')).toBe('https://www.example.com/x')
    expect(markdownUrlTransform('mailto:a@example.com', 'href')).toBe('mailto:a@example.com')
    expect(markdownUrlTransform('#media:0', 'href')).toBe('#media:0')
    expect(markdownUrlTransform('#bot:iris', 'href')).toBe('#bot:iris')
    expect(markdownUrlTransform('https://example.com/pic.png', 'src')).toBe('https://example.com/pic.png')
  })

  it('rejects dangerous schemes, /api/ paths, and non-link internal anchors', () => {
    for (const url of [
      'irc://irc.example.com/chan',
      'ircs://irc.example.com/chan',
      'xmpp:user@example.com',
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/png;base64,aaaa',
      'blob:http://127.0.0.1:4330/1234',
      'file:///etc/passwd',
      'tel:+33123',
      '/api',
      '/api/document?profile=a&path=/x.html',
      './api/document',
      '#section',
      'mailto:',
    ]) {
      expect(markdownUrlTransform(url, 'href'), url).toBe('')
      expect(safeExternalHref(url, 'http://127.0.0.1:4330'), url).toBeUndefined()
    }
    expect(markdownUrlTransform('#media:0', 'src')).toBe('')
    expect(markdownUrlTransform('#bot:iris', 'src')).toBe('')
    expect(markdownUrlTransform('mailto:a@example.com', 'src')).toBe('')
    expect(safeExternalHref('http://127.0.0.1:4330/api/document', 'http://127.0.0.1:4330')).toBeUndefined()
  })
})
