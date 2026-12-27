import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { ReactionStatus, resolveReaction, statusReactions, toTelegramReaction, type StageReaction } from './reactions.js'

describe('toTelegramReaction', () => {
  test('accepts allowed emoji', () => {
    expect(toTelegramReaction('👍')).toBe('👍')
    expect(toTelegramReaction('👨‍💻')).toBe('👨‍💻')
  })

  test('strips the emoji variation selector', () => {
    expect(toTelegramReaction('❤️')).toBe('❤')
    expect(toTelegramReaction('❤️‍🔥')).toBe('❤‍🔥')
  })

  test('rejects emoji Telegram does not accept', () => {
    expect(toTelegramReaction('✅')).toBeUndefined()
    expect(toTelegramReaction('hello')).toBeUndefined()
    expect(toTelegramReaction(undefined)).toBeUndefined()
  })
})

describe('statusReactions', () => {
  test('defaults: 👀 read, big ✍ working, cleared on done', () => {
    expect(statusReactions({})).toEqual({
      read: { emoji: '👀', big: false },
      working: { emoji: '✍', big: true },
      done: { emoji: undefined, big: false },
    })
  })

  test('overrides each stage and its size', () => {
    expect(statusReactions({
      ackReaction: '👌', ackReactionBig: true,
      workingReaction: '👨‍💻', workingReactionBig: false,
      doneReaction: '👍', doneReactionBig: true,
    })).toEqual({
      read: { emoji: '👌', big: true },
      working: { emoji: '👨‍💻', big: false },
      done: { emoji: '👍', big: true },
    })
  })

  test('an empty string turns a stage off', () => {
    expect(statusReactions({ ackReaction: '', workingReaction: '' })).toMatchObject({
      read: { emoji: undefined },
      working: { emoji: undefined },
    })
  })

  test('a non-whitelisted emoji falls back to the default', () => {
    expect(resolveReaction('✅', '✍')).toBe('✍')
    expect(statusReactions({ doneReaction: '✅' }).done.emoji).toBeUndefined()
  })
})

describe('ReactionStatus', () => {
  const READ: StageReaction = { emoji: '👀', big: false }
  const WORKING: StageReaction = { emoji: '✍', big: true }
  const CLEAR: StageReaction = { emoji: undefined, big: false }

  function setup() {
    const calls: [string, number, StageReaction][] = []
    const status = new ReactionStatus(async (chatId, msgId, r) => {
      calls.push([chatId, msgId, r])
    })
    return { status, calls }
  }

  test('moves a message through read, working, cleared', async () => {
    const { status, calls } = setup()
    status.received('c', 1, READ)
    status.delivered('c', [1], WORKING)
    status.replied('c', CLEAR)
    await Bun.sleep(0)
    expect(calls).toEqual([['c', 1, READ], ['c', 1, WORKING], ['c', 1, CLEAR]])
  })

  test('a stage without an emoji is skipped, except done which clears', async () => {
    const { status, calls } = setup()
    status.received('c', 1, CLEAR)
    status.delivered('c', [1], CLEAR)
    status.replied('c', CLEAR)
    await Bun.sleep(0)
    expect(calls).toEqual([['c', 1, CLEAR]])
  })

  test('only marks pending messages as working', async () => {
    const { status, calls } = setup()
    status.received('c', 1, READ)
    status.delivered('c', [1, 99], WORKING)
    status.delivered('other', [1], WORKING)
    await Bun.sleep(0)
    expect(calls.filter(c => c[2] === WORKING)).toEqual([['c', 1, WORKING]])
  })

  test('a reply finishes every pending message in that chat, once', async () => {
    const { status, calls } = setup()
    status.received('c', 1, READ)
    status.received('c', 2, READ)
    status.received('d', 3, READ)
    status.replied('c', CLEAR)
    status.replied('c', CLEAR)
    await Bun.sleep(0)
    expect(calls.filter(c => c[2] === CLEAR)).toEqual([['c', 1, CLEAR], ['c', 2, CLEAR]])
  })

  test('applies updates for one message in call order even when the API answers out of order', async () => {
    const applied: (string | undefined)[] = []
    const status = new ReactionStatus(async (_chatId, _msgId, r) => {
      await Bun.sleep(r.emoji === '👀' ? 30 : 0)
      applied.push(r.emoji)
    })
    status.received('c', 1, READ)
    status.delivered('c', [1], WORKING)
    status.replied('c', CLEAR)
    await Bun.sleep(60)
    expect(applied).toEqual(['👀', '✍', undefined])
  })

  test('a failed update does not block the next one', async () => {
    const applied: (string | undefined)[] = []
    const status = new ReactionStatus(async (_chatId, _msgId, r) => {
      if (r.emoji === '👀') throw new Error('rate limited')
      applied.push(r.emoji)
    })
    status.received('c', 1, READ)
    status.delivered('c', [1], WORKING)
    await Bun.sleep(0)
    await Bun.sleep(0)
    expect(applied).toEqual(['✍'])
  })
})

describe('done_no_reply tool', () => {
  const source = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')

  test('is listed with the handled-without-reply description and chat_id only', () => {
    const start = source.indexOf("name: 'done_no_reply',")
    expect(start).toBeGreaterThan(-1)
    const entry = source.slice(start, source.indexOf("name: '", start + 1))
    expect(entry).toContain('Mark the inbound message as handled without sending a reply: clears the writing status. Use when a message needs no answer.')
    expect(entry).toContain("required: ['chat_id']")
  })

  test('clears the done status behind the allowlist gate and sends nothing', () => {
    const start = source.indexOf("case 'done_no_reply': {")
    expect(start).toBeGreaterThan(-1)
    const block = source.slice(start, source.indexOf("case '", start + 1))
    expect(block).toContain('assertAllowedChat(chat_id)')
    expect(block).toContain('status.replied(chat_id, statusReactions(loadAccess()).done)')
    expect(block).toContain('chatAction.stop(chat_id)')
    expect(block).toContain("return { content: [{ type: 'text', text: 'handled' }] }")
    expect(block).not.toContain('bot.api.')
    expect(block).not.toContain('sendMessage')
  })
})
