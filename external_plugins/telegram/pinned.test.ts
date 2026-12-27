import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  PINNED_UPDATE_INTERVAL_MS,
  pinnedIntervalMs,
  PinnedStatus,
  loadPinnedIds,
  parseSessionSnapshot,
  readSessionSnapshot,
  renderPinned,
  renderUsage,
  savePinnedIds,
} from './pinned.js'

const snapshotJson = JSON.stringify({
  model: 'claude-sonnet-5',
  cwd: '/Users/x/shopfront',
  version: '2.1.284',
  context: { tokens: 381000, window: 1000000, percent: 38.1 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 11, resetsAt: '2026-10-03T16:30:00.000Z' },
    { kind: 'seven_day', percentUsed: 39, resetsAt: '2026-10-05T00:00:00.000Z' },
  ],
})

describe('parseSessionSnapshot', () => {
  test('reads context, rate limits, model, cwd and version', () => {
    expect(parseSessionSnapshot(snapshotJson)).toEqual({
      model: 'claude-sonnet-5',
      cwd: '/Users/x/shopfront',
      version: '2.1.284',
      context: { tokens: 381000, window: 1000000, percent: 38.1 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 11, resetsAt: '2026-10-03T16:30:00.000Z' },
        { kind: 'seven_day', percentUsed: 39, resetsAt: '2026-10-05T00:00:00.000Z' },
      ],
    })
  })

  test('drops malformed parts and rejects a partly written file', () => {
    expect(parseSessionSnapshot('{"model":"m","context":{"tokens":1},"rateLimits":[{"kind":5},{"kind":"x","percentUsed":2}]}')).toEqual({
      model: 'm',
      cwd: undefined,
      version: undefined,
      rateLimits: [{ kind: 'x', percentUsed: 2, resetsAt: undefined }],
    })
    expect(parseSessionSnapshot(snapshotJson.slice(0, 40))).toBeUndefined()
  })
})

describe('readSessionSnapshot', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pin-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  test('reads the snapshot file, and a missing file yields nothing', () => {
    const path = join(dir, 'session.json')
    writeFileSync(path, snapshotJson)
    expect(readSessionSnapshot(path)?.context?.window).toBe(1000000)
    expect(readSessionSnapshot(join(dir, 'nope'))).toBeUndefined()
  })
})

describe('renderPinned and renderUsage', () => {
  const now = new Date('2026-10-03T12:00:00.000Z')
  const snapshot = parseSessionSnapshot(snapshotJson)!
  const reset = (iso: string, sameDay: boolean) => {
    const at = new Date(iso)
    const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    return sameDay ? time : `${at.toLocaleDateString('en-GB', { weekday: 'short' })} ${time}`
  }
  const fiveHourReset = reset('2026-10-03T16:30:00.000Z', true)
  const sevenDayReset = reset('2026-10-05T00:00:00.000Z', false)

  test('puts the usage numbers on the first line so the collapsed pin shows them', () => {
    expect(renderPinned(snapshot, now)).toBe(
      [
        '📌 ctx 38% · 5h 11% · 7d 39%',
        'Context: 381.0k / 1M',
        `Resets: 5h ${fiveHourReset} · 7d ${sevenDayReset}`,
        'shopfront · claude-sonnet-5 · CC 2.1.284',
      ].join('\n'),
    )
  })

  test('usage lists each number with its reset, and says so when there are none', () => {
    expect(renderUsage(snapshot, now)).toBe(
      ['📊 Usage', 'Context: 38% (381.0k / 1M)', `5h: 11% ↺ ${fiveHourReset}`, `7d: 39% ↺ ${sevenDayReset}`].join('\n'),
    )
    expect(renderUsage({ rateLimits: [] }, now)).toBe('📊 Usage\nNo usage reported yet.')
    expect(renderPinned({ rateLimits: [] }, now)).toBe('📌 No usage yet')
  })
})

describe('pinned ids', () => {
  test('round trip through disk, missing file is empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pin-'))
    const path = join(dir, 'pinned.json')
    expect(loadPinnedIds(path)).toEqual({})
    savePinnedIds(path, { '1': 5 })
    expect(loadPinnedIds(path)).toEqual({ '1': 5 })
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('PinnedStatus', () => {
  let now: number
  let log: string[]
  let saved: Record<string, number>[]
  let editError: Error | undefined
  let logged: string[]
  let pinError: Error | undefined
  const make = (ids: Record<string, number> = {}) =>
    new PinnedStatus(ids, {
      send: async (chat, text) => {
        log.push(`send ${chat} ${text}`)
        return 100
      },
      edit: async (chat, id, text) => {
        if (editError) throw editError
        log.push(`edit ${chat} ${id} ${text}`)
      },
      pin: async (chat, id) => {
        if (pinError) throw pinError
        log.push(`pin ${chat} ${id}`)
      },
      save: ids => saved.push({ ...ids }),
      now: () => now,
      log: message => logged.push(message),
    })
  const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }

  beforeEach(() => {
    jest.useFakeTimers()
    now = 1_000_000
    log = []
    saved = []
    editError = undefined
    logged = []
    pinError = undefined
  })
  afterEach(() => jest.useRealTimers())

  test('first update sends, pins and persists the id', async () => {
    const s = make()
    s.update(['1'], 'A')
    await settle()
    expect(log).toEqual(['send 1 A', 'pin 1 100'])
    expect(saved).toEqual([{ '1': 100 }])
  })

  test('later updates edit the persisted message in place', async () => {
    const s = make({ '1': 55 })
    s.update(['1'], 'A')
    await settle()
    expect(log).toEqual(['edit 1 55 A', 'pin 1 55'])
    expect(saved).toEqual([])
  })

  test('updates inside the interval are coalesced into one trailing edit', async () => {
    const s = make({ '1': 55 })
    s.update(['1'], 'A')
    await settle()
    now += 10_000
    s.update(['1'], 'B')
    s.update(['1'], 'C')
    await settle()
    expect(log).toEqual(['edit 1 55 A', 'pin 1 55'])
    now += PINNED_UPDATE_INTERVAL_MS - 10_000
    jest.advanceTimersByTime(PINNED_UPDATE_INTERVAL_MS - 10_000)
    await settle()
    expect(log).toEqual(['edit 1 55 A', 'pin 1 55', 'edit 1 55 C'])
  })

  test('identical text is not re-sent', async () => {
    const s = make({ '1': 55 })
    s.update(['1'], 'A')
    await settle()
    now += PINNED_UPDATE_INTERVAL_MS
    s.update(['1'], 'A')
    await settle()
    expect(log).toEqual(['edit 1 55 A', 'pin 1 55'])
  })

  test('a stored message that is no longer pinned is pinned once after the first edit', async () => {
    const s = make({ '1': 55 })
    s.update(['1'], 'A')
    await settle()
    now += PINNED_UPDATE_INTERVAL_MS
    s.update(['1'], 'B')
    await settle()
    expect(log).toEqual(['edit 1 55 A', 'pin 1 55', 'edit 1 55 B'])
  })

  test('already-pinned is ignored, other pin errors are logged', async () => {
    pinError = new Error('Bad Request: message is already pinned')
    make({ '1': 55 }).update(['1'], 'A')
    await settle()
    expect(logged).toEqual([])
    pinError = new Error('Forbidden: not enough rights')
    make({ '2': 56 }).update(['2'], 'A')
    await settle()
    expect(logged).toEqual(['pinned status pin failed in 2: Forbidden: not enough rights'])
  })

  test('a deleted pinned message is replaced and the new id saved', async () => {
    editError = new Error('Bad Request: message to edit not found')
    const s = make({ '1': 55 })
    s.update(['1'], 'A')
    await settle()
    expect(log).toEqual(['send 1 A', 'pin 1 100'])
    expect(saved).toEqual([{ '1': 100 }])
  })

  test('other edit failures do not spawn a duplicate', async () => {
    editError = new Error('network down')
    const s = make({ '1': 55 })
    s.update(['1'], 'A')
    await settle()
    expect(log).toEqual([])
    expect(logged).toEqual(['pinned status edit failed in 1: network down'])
  })

  test('not-modified counts as success and still pins once', async () => {
    editError = new Error('Bad Request: message is not modified')
    const s = make({ '1': 55 })
    s.update(['1'], 'A')
    await settle()
    expect(log).toEqual(['pin 1 55'])
    expect(saved).toEqual([])
  })

  test('each chat gets its own pinned message', async () => {
    const s = make()
    s.update(['1', '2'], 'A')
    await settle()
    expect(log.filter(l => l.startsWith('send'))).toEqual(['send 1 A', 'send 2 A'])
  })
})

describe('pinnedIntervalMs', () => {
  test('defaults to 30s and takes an override in seconds', () => {
    expect(pinnedIntervalMs({})).toBe(PINNED_UPDATE_INTERVAL_MS)
    expect(pinnedIntervalMs({ pinnedIntervalSeconds: 10 })).toBe(10_000)
    expect(pinnedIntervalMs({ pinnedIntervalSeconds: 0 })).toBe(PINNED_UPDATE_INTERVAL_MS)
  })
})
