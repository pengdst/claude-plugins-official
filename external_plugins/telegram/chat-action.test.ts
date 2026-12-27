import { describe, expect, test } from 'bun:test'
import { ChatActionKeepAlive, keepAliveTiming, type ChatAction } from './chat-action.js'

function setup(intervalMs = 10, capMs = 1000) {
  const sent: [string, ChatAction][] = []
  const inner = new ChatActionKeepAlive(async (chatId, action) => {
    sent.push([chatId, action])
  })
  const keepAlive = {
    start: (chatId: string) => inner.start(chatId, { intervalMs, capMs }),
    stop: (chatId: string) => inner.stop(chatId),
    switchTo: (chatId: string, action: ChatAction) => inner.switchTo(chatId, action),
    isRunning: (chatId: string) => inner.isRunning(chatId),
  }
  return { keepAlive, sent }
}

describe('keepAliveTiming', () => {
  test('defaults to a 4s resend and a 10-minute cap', () => {
    expect(keepAliveTiming({})).toEqual({ intervalMs: 4000, capMs: 600_000 })
  })

  test('takes overrides in seconds and ignores invalid values', () => {
    expect(keepAliveTiming({ typingIntervalSeconds: 3, typingMaxSeconds: 120 })).toEqual({ intervalMs: 3000, capMs: 120_000 })
    expect(keepAliveTiming({ typingIntervalSeconds: 0, typingMaxSeconds: -5 })).toEqual({ intervalMs: 4000, capMs: 600_000 })
  })
})

describe('ChatActionKeepAlive', () => {
  test('start sends typing now and keeps resending', async () => {
    const { keepAlive, sent } = setup()
    keepAlive.start('c')
    expect(sent).toEqual([['c', 'typing']])
    await Bun.sleep(35)
    expect(sent.length).toBeGreaterThanOrEqual(3)
    expect(sent.every(s => s[0] === 'c' && s[1] === 'typing')).toBe(true)
    keepAlive.stop('c')
  })

  test('stop ends the loop', async () => {
    const { keepAlive, sent } = setup()
    keepAlive.start('c')
    keepAlive.stop('c')
    const count = sent.length
    await Bun.sleep(30)
    expect(sent.length).toBe(count)
    expect(keepAlive.isRunning('c')).toBe(false)
  })

  test('stops by itself once the cap passes', async () => {
    const { keepAlive, sent } = setup(10, 25)
    keepAlive.start('c')
    await Bun.sleep(60)
    expect(keepAlive.isRunning('c')).toBe(false)
    const count = sent.length
    await Bun.sleep(30)
    expect(sent.length).toBe(count)
  })

  test('a second inbound extends the running loop instead of starting another', async () => {
    const { keepAlive, sent } = setup(10, 60)
    keepAlive.start('c')
    await Bun.sleep(40)
    keepAlive.start('c')
    sent.length = 0
    await Bun.sleep(40)
    expect(keepAlive.isRunning('c')).toBe(true)
    expect(sent.length).toBeLessThanOrEqual(6)
    keepAlive.stop('c')
  })

  test('switchTo changes the action the loop repeats', async () => {
    const { keepAlive, sent } = setup()
    keepAlive.start('c')
    keepAlive.switchTo('c', 'upload_photo')
    sent.length = 0
    await Bun.sleep(25)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.every(s => s[1] === 'upload_photo')).toBe(true)
    keepAlive.stop('c')
  })

  test('loops for different chats are independent', async () => {
    const { keepAlive } = setup()
    keepAlive.start('c')
    keepAlive.start('d')
    keepAlive.stop('c')
    expect(keepAlive.isRunning('c')).toBe(false)
    expect(keepAlive.isRunning('d')).toBe(true)
    keepAlive.stop('d')
  })
})
