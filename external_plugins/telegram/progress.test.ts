import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { FileTail, ProgressView, parseProgressLine, progressLine, type ProgressEvent } from './progress.js'

describe('progressLine', () => {
  test('keeps the fields the server needs', () => {
    const line = progressLine(
      { hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 's', cwd: '/w', transcript_path: '/t', tool_input: { secret: 1 } },
      42,
    )
    expect(JSON.parse(line!)).toEqual({ event: 'PreToolUse', tool: 'Bash', session_id: 's', cwd: '/w', transcript_path: '/t', ts: 42 })
  })

  test('skips telegram tools and unknown events', () => {
    expect(progressLine({ hook_event_name: 'PreToolUse', tool_name: 'mcp__plugin_telegram-gateway_telegram__reply' }, 1)).toBeUndefined()
    expect(progressLine({ hook_event_name: 'PostToolUse', tool_name: 'mcp__telegram__react' }, 1)).toBeUndefined()
    expect(progressLine({ hook_event_name: 'SessionStart' }, 1)).toBeUndefined()
  })

  test('a Stop event carries no tool', () => {
    expect(JSON.parse(progressLine({ hook_event_name: 'Stop', cwd: '/w' }, 1)!).tool).toBeUndefined()
  })
})

describe('parseProgressLine', () => {
  test('round trips a hook line', () => {
    const line = progressLine({ hook_event_name: 'Stop', cwd: '/w', transcript_path: '/t' }, 7)!
    expect(parseProgressLine(line)).toMatchObject({ event: 'Stop', cwd: '/w', transcript_path: '/t', ts: 7 })
  })

  test('drops garbage instead of throwing', () => {
    expect(parseProgressLine('not json')).toBeUndefined()
    expect(parseProgressLine('null')).toBeUndefined()
    expect(parseProgressLine('{"event":"Nope"}')).toBeUndefined()
  })
})

describe('FileTail', () => {
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tail-'))
    file = join(dir, 'progress.jsonl')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  test('starts at the end of an existing file', () => {
    writeFileSync(file, 'old\n')
    const tail = new FileTail(file)
    expect(tail.readNew()).toEqual([])
    appendFileSync(file, 'new\n')
    expect(tail.readNew()).toEqual(['new'])
  })

  test('works when the file appears later and holds back partial lines', () => {
    const tail = new FileTail(file)
    expect(tail.readNew()).toEqual([])
    appendFileSync(file, 'a\nb')
    expect(tail.readNew()).toEqual(['a'])
    appendFileSync(file, 'c\n')
    expect(tail.readNew()).toEqual(['bc'])
  })

  test('truncates only once everything was read and the file is over the cap', () => {
    const tail = new FileTail(file)
    appendFileSync(file, 'aaaa\n')
    tail.truncateIfOver(3)
    expect(statSync(file).size).toBe(5)
    tail.readNew()
    tail.truncateIfOver(100)
    expect(statSync(file).size).toBe(5)
    tail.truncateIfOver(3)
    expect(statSync(file).size).toBe(0)
    appendFileSync(file, 'next\n')
    expect(tail.readNew()).toEqual(['next'])
  })
})

describe('ProgressView', () => {
  let now: number
  let log: string[]
  let view: ProgressView
  const ev = (event: ProgressEvent['event'], tool?: string): ProgressEvent => ({ event, tool, ts: now })
  const advance = async (ms: number) => {
    for (let i = 0; i < 3; i++) await Promise.resolve()
    now += ms
    jest.advanceTimersByTime(ms)
    for (let i = 0; i < 3; i++) await Promise.resolve()
  }

  beforeEach(() => {
    jest.useFakeTimers()
    now = 0
    log = []
    view = new ProgressView({
      send: async (chat, text) => {
        log.push(`send ${chat} ${text.replace(/\n/g, '|')}`)
        return 7
      },
      edit: async (chat, id, text) => {
        log.push(`edit ${chat} ${id} ${text.replace(/\n/g, '|')}`)
      },
      remove: async (chat, id) => {
        log.push(`remove ${chat} ${id}`)
      },
      now: () => now,
    })
  })
  afterEach(() => jest.useRealTimers())

  test('ignores events when no batch was delivered', async () => {
    view.event(ev('PreToolUse', 'Bash'))
    await advance(5000)
    expect(log).toEqual([])
  })

  test('sends one message on the first tool, then edits at most every 1.5s', async () => {
    view.begin('c1')
    view.event(ev('PreToolUse', 'Read'))
    await advance(0)
    expect(log).toEqual(['send c1 Working… (0s)|• Read'])
    view.event(ev('PreToolUse', 'Bash'))
    await advance(1400)
    expect(log).toHaveLength(1)
    await advance(100)
    expect(log[1]).toBe('edit c1 7 Working… (2s)|• Read|• Bash')
    await advance(1500)
    expect(log).toHaveLength(3)
  })

  test('shows only the last few tools', async () => {
    view.begin('c1')
    for (const t of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) view.event(ev('PreToolUse', t))
    await advance(1500)
    expect(log.at(-1)).toContain('• c|• d|• e|• f|• g')
    expect(log.at(-1)).not.toContain('• b')
  })

  test('finish removes the message and stops editing', async () => {
    view.begin('c1')
    view.event(ev('PreToolUse', 'Read'))
    await advance(0)
    await view.finish('c1')
    expect(log.at(-1)).toBe('remove c1 7')
    const before = log.length
    await advance(5000)
    view.event(ev('PreToolUse', 'Bash'))
    await advance(5000)
    expect(log).toHaveLength(before)
  })

  test('Stop with no reply removes the message', async () => {
    view.begin('c1')
    view.event(ev('PreToolUse', 'Read'))
    await advance(0)
    view.event(ev('Stop'))
    await advance(0)
    expect(log.at(-1)).toBe('remove c1 7')
  })

  test('finish for another chat leaves the progress message alone', async () => {
    view.begin('c1')
    view.event(ev('PreToolUse', 'Read'))
    await advance(0)
    await view.finish('c2')
    expect(log).toHaveLength(1)
  })

  test('a new batch in another chat takes over', async () => {
    view.begin('c1')
    view.event(ev('PreToolUse', 'Read'))
    await advance(0)
    view.begin('c2')
    await advance(0)
    expect(log).toContain('remove c1 7')
    view.event(ev('PreToolUse', 'Bash'))
    await advance(0)
    expect(log.at(-1)).toBe('send c2 Working… (0s)|• Bash')
  })

  test('a reply that lands while the first send is in flight still deletes the message', async () => {
    view.begin('c1')
    view.event(ev('PreToolUse', 'Read'))
    await view.finish('c1')
    expect(log).toEqual(['send c1 Working… (0s)|• Read', 'remove c1 7'])
  })
})
