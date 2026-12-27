import { describe, expect, jest, test } from 'bun:test'
import {
  describeLocation,
  excerpt,
  MsgCache,
  buildReplyChain,
  formatForwardOrigin,
  MessageBatcher,
  composeBatch,
  type BatchItem,
  type ReplyNode,
} from './context.js'

describe('excerpt', () => {
  test('collapses whitespace', () => {
    expect(excerpt('  a \n\n b  ')).toBe('a b')
  })

  test('caps length including the ellipsis', () => {
    const out = excerpt('x'.repeat(200))
    expect(out.length).toBe(120)
    expect(out.endsWith('…')).toBe(true)
  })
})

describe('MsgCache', () => {
  test('evicts the oldest entry past max', () => {
    const c = new MsgCache(2)
    const e = { text: 't', user: 'u', ts: '', reply_to_id: null }
    c.put(1, 1, e)
    c.put(1, 2, e)
    c.put(1, 3, e)
    expect(c.get(1, 1)).toBeUndefined()
    expect(c.get(1, 3)).toBeDefined()
  })
})

describe('buildReplyChain', () => {
  test('undefined when not a reply', () => {
    expect(buildReplyChain(1, undefined, new MsgCache())).toBeUndefined()
  })

  test('walks nested reply_to_message', () => {
    const chain = buildReplyChain(
      1,
      {
        message_id: 2,
        text: 'second',
        from: { username: 'bob' },
        reply_to_message: { message_id: 1, text: 'first', from: { id: 42 } },
      },
      new MsgCache(),
    )
    expect(chain).toContain('L1 msg 2 @bob')
    expect(chain).toContain('"second"')
    expect(chain).toContain('L2 msg 1 42')
  })

  test('rebuilds deeper levels from the cache, capped at 3', () => {
    const c = new MsgCache()
    c.put(1, 1, { text: 'root', user: '@a', ts: '2026-01-01T00:00:00.000Z', reply_to_id: null })
    c.put(1, 2, { text: 'mid', user: '@a', ts: '2026-01-01T00:00:00.000Z', reply_to_id: 1 })
    c.put(1, 3, { text: 'top', user: '@a', ts: '2026-01-01T00:00:00.000Z', reply_to_id: 2 })
    c.put(1, 4, { text: 'leaf', user: '@a', ts: '2026-01-01T00:00:00.000Z', reply_to_id: 3 })
    const chain = buildReplyChain(1, { message_id: 4, text: 'leaf' }, c)!
    expect(chain.split(' | ')).toHaveLength(3)
    expect(chain).toContain('L3 msg 2')
    expect(chain).not.toContain('msg 1 ')
  })

  test('keeps the sender of cached parents stored as bare usernames or ids', () => {
    const c = new MsgCache()
    c.put(1, 1, { text: 'root', user: 'alice', ts: '2026-01-01T00:00:00.000Z', reply_to_id: null })
    c.put(1, 2, { text: 'mid', user: '42', ts: '2026-01-01T00:00:00.000Z', reply_to_id: 1 })
    c.put(1, 3, { text: 'top', user: 'alice', ts: '2026-01-01T00:00:00.000Z', reply_to_id: 2 })
    const chain = buildReplyChain(1, { message_id: 3, text: 'top', from: { username: 'alice' } }, c)!
    expect(chain).toContain('L2 msg 2 42 ')
    expect(chain).toContain('L3 msg 1 @alice ')
    expect(chain).not.toContain('unknown')
  })

  test('labels media without text', () => {
    const chain = buildReplyChain(1, { message_id: 1, photo: [] } as ReplyNode, new MsgCache())
    expect(chain).toContain('"(media)"')
  })
})

describe('formatForwardOrigin', () => {
  test('user origin', () => {
    const out = formatForwardOrigin({
      forward_origin: { type: 'user', date: 0, sender_user: { username: 'carol' } },
    })
    expect(out).toContain('forwarded from @carol (user')
  })

  test('channel origin', () => {
    const out = formatForwardOrigin({
      forward_origin: { type: 'channel', date: 0, chat: { title: 'News', username: 'news' } },
    })
    expect(out).toContain('forwarded from News @news (channel')
  })

  test('hidden user origin', () => {
    const out = formatForwardOrigin({
      forward_origin: { type: 'hidden_user', date: 0, sender_user_name: 'Anon' },
    })
    expect(out).toContain('Anon (hidden user')
  })

  test('legacy forward_from', () => {
    expect(formatForwardOrigin({ forward_from: { first_name: 'Dan' } })).toContain('forwarded from Dan')
  })

  test('sanitizes delimiters in sender-controlled names', () => {
    const out = formatForwardOrigin({
      forward_origin: { type: 'hidden_user', date: 0, sender_user_name: '<x>[y];\nz' },
    })!
    expect(out).not.toMatch(/[<>\[\];\n]/)
  })

  test('undefined when not forwarded', () => {
    expect(formatForwardOrigin({ text: 'hi' })).toBeUndefined()
  })
})

function item(id: number, text = `m${id}`, extra: Record<string, string> = {}): BatchItem {
  return { text, meta: { message_id: String(id), user: 'u', ts: `t${id}`, ...extra } }
}

describe('MessageBatcher', () => {
  const LONG = 'x'.repeat(3900)

  function setup(debounceMs = 20, maxBatch = 50, condenseAt = 20) {
    const flushes: { chatId: string; items: BatchItem[]; condensed: boolean }[] = []
    const b = new MessageBatcher({
      debounceMs,
      maxBatch,
      condenseAt,
      longTextChars: 3900,
      longTextHoldMs: 2000,
      flush: (chatId, items, condensed) => flushes.push({ chatId, items, condensed }),
    })
    return { b, flushes }
  }

  test('first message flushes instantly, the burst after it batches', () => {
    jest.useFakeTimers()
    const { b, flushes } = setup()
    b.add('c', item(1))
    expect(flushes).toHaveLength(1)
    b.add('c', item(2))
    b.add('c', item(3))
    expect(flushes).toHaveLength(1)
    jest.advanceTimersByTime(20)
    jest.useRealTimers()
    expect(flushes).toHaveLength(2)
    expect(flushes[1]!.items.map(i => i.text)).toEqual(['m2', 'm3'])
  })

  test('a long first message waits and flushes once with the piece that follows', () => {
    jest.useFakeTimers()
    const { b, flushes } = setup(5000)
    b.add('c', item(1, LONG))
    expect(flushes).toHaveLength(0)
    jest.advanceTimersByTime(1000)
    b.add('c', item(2, 'tail'))
    jest.advanceTimersByTime(5000)
    jest.useRealTimers()
    expect(flushes).toHaveLength(1)
    expect(flushes[0]!.items.map(i => i.meta.message_id)).toEqual(['1', '2'])
  })

  test('a short first message still flushes at once', () => {
    const { b, flushes } = setup()
    b.add('c', item(1, 'x'.repeat(3899)))
    expect(flushes).toHaveLength(1)
    b.flushAll()
  })

  test('a long message alone flushes after the hold', () => {
    jest.useFakeTimers()
    const { b, flushes } = setup(5000)
    b.add('c', item(1, LONG))
    jest.advanceTimersByTime(1999)
    expect(flushes).toHaveLength(0)
    jest.advanceTimersByTime(1)
    jest.useRealTimers()
    expect(flushes).toHaveLength(1)
    expect(flushes[0]!.items).toHaveLength(1)
  })

  test('chats are independent', () => {
    const { b, flushes } = setup()
    b.add('a', item(1))
    b.add('b', item(2))
    expect(flushes.map(f => f.chatId)).toEqual(['a', 'b'])
    b.flushAll()
  })

  test('hard flush at maxBatch', () => {
    const { b, flushes } = setup(1000, 3)
    b.add('c', item(0))
    for (let i = 1; i <= 3; i++) b.add('c', item(i))
    expect(flushes).toHaveLength(2)
    expect(flushes[1]!.items).toHaveLength(3)
  })

  test('condenses at threshold', () => {
    const { b, flushes } = setup(1000, 50, 2)
    b.add('c', item(0))
    b.add('c', item(1))
    b.add('c', item(2))
    b.flushAll()
    expect(flushes[1]!.condensed).toBe(true)
  })

  test('flushAll drains pending buffers', () => {
    const { b, flushes } = setup(1000)
    b.add('c', item(1))
    b.add('c', item(2))
    b.flushAll()
    expect(flushes).toHaveLength(2)
  })
})

describe('composeBatch', () => {
  test('single item passes content and meta through unchanged', () => {
    const it = item(1, 'hello', { chat_id: 'c' })
    expect(composeBatch('c', [it], false)).toEqual({ content: 'hello', meta: it.meta })
  })

  test('multiple items get batch meta and prefixed lines', () => {
    const { content, meta } = composeBatch('c', [item(1), item(2)], false)
    expect(meta.batch_size).toBe('2')
    expect(meta.message_ids).toBe('1,2')
    expect(meta.ts).toBe('t2')
    expect(content).toContain('[1 u t1] m1')
    expect(content).toContain('[2 u t2] m2')
  })

  test('keeps per-item reply chain, forward origin and attachment in content', () => {
    const { content } = composeBatch(
      'c',
      [
        item(1, 'a', { reply_chain: 'L1 msg 9 @x : "q"' }),
        item(2, 'b', { forward_origin: 'forwarded from @y (user, )', attachment_kind: 'document', attachment_name: 'f.pdf' }),
      ],
      false,
    )
    expect(content).toContain('reply_chain: L1 msg 9')
    expect(content).toContain('forwarded from @y')
    expect(content).toContain('attachment: document f.pdf')
  })

  test('keeps per-item image and document paths in content', () => {
    const { content } = composeBatch(
      'c',
      [item(1, 'a', { image_path: '/in/p1.jpg,/in/p2.jpg' }), item(2, 'b', { document_path: '/in/d.pdf' })],
      false,
    )
    expect(content).toContain('image_path: /in/p1.jpg,/in/p2.jpg')
    expect(content).toContain('document_path: /in/d.pdf')
  })

  test('condensed batch has a header, excerpts and the flag', () => {
    const { content, meta } = composeBatch('c', [item(1, 'x'.repeat(300)), item(2)], true)
    expect(meta.condensed).toBe('true')
    expect(content.startsWith('[batch of 2 messages')).toBe(true)
    expect(content).not.toContain('x'.repeat(200))
  })
})

describe('describeLocation', () => {
  test('a plain pin carries its coordinates in text and meta', () => {
    expect(describeLocation({ latitude: -6.1754, longitude: 106.8272 })).toEqual({
      text: '(location: -6.1754, 106.8272)',
      meta: { latitude: '-6.1754', longitude: '106.8272' },
    })
  })

  test('a venue adds its title and address', () => {
    expect(describeLocation({ latitude: -6.1754, longitude: 106.8272 }, { title: 'Monas', address: 'Jakarta Pusat' })).toEqual({
      text: '(venue: Monas, Jakarta Pusat at -6.1754, 106.8272)',
      meta: { latitude: '-6.1754', longitude: '106.8272', venue_title: 'Monas', venue_address: 'Jakarta Pusat' },
    })
  })
})
