import { describe, expect, test } from 'bun:test'
import { inboundLines } from './inbound-log.js'

const item = (id: string | undefined, text: string, sentAt: string, receivedAt: string) => ({
  text,
  meta: { chat_id: 'c1', ...(id ? { message_id: id } : {}), ts: sentAt },
  receivedAt,
})

describe('inboundLines', () => {
  test('writes one JSON line per message with the three timestamps', () => {
    const out = inboundLines(
      'c1',
      [
        item('13893', 'secret one', '2026-11-18T14:22:59.000Z', '2026-11-18T14:26:49.500Z'),
        item('13894', 'secret two', '2026-11-18T14:24:04.000Z', '2026-11-18T14:26:56.000Z'),
      ],
      '2026-11-18T14:27:01.030Z',
    )
    const lines = out.trimEnd().split('\n').map(l => JSON.parse(l))
    expect(out.endsWith('\n')).toBe(true)
    expect(lines).toEqual([
      { message_id: 13893, chat_id: 'c1', sent_at: '2026-11-18T14:22:59.000Z', received_at: '2026-11-18T14:26:49.500Z', notified_at: '2026-11-18T14:27:01.030Z' },
      { message_id: 13894, chat_id: 'c1', sent_at: '2026-11-18T14:24:04.000Z', received_at: '2026-11-18T14:26:56.000Z', notified_at: '2026-11-18T14:27:01.030Z' },
    ])
  })

  test('never contains the message text', () => {
    expect(inboundLines('c1', [item('1', 'secret text', 'a', 'b')], 'c')).not.toContain('secret')
  })

  test('uses null when the message has no id', () => {
    expect(JSON.parse(inboundLines('c1', [item(undefined, 'x', 'a', 'b')], 'c')).message_id).toBeNull()
  })

  test('is empty for an empty batch', () => {
    expect(inboundLines('c1', [], 'c')).toBe('')
  })
})
