import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { CappedLog, PollWatchdog, guardGetUpdates } from './server-log.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-log-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('CappedLog', () => {
  test('appends each write with an ISO timestamp, readable by the owner only', () => {
    const path = join(dir, 'server.log')
    const log = new CappedLog(path, 1000, () => new Date('2026-11-18T14:00:00.000Z'))
    log.write('one\n')
    log.write('two\n')
    expect(readFileSync(path, 'utf8')).toBe('2026-11-18T14:00:00.000Z one\n2026-11-18T14:00:00.000Z two\n')
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  test('moves the full file to .1 and starts a new one', () => {
    const path = join(dir, 'server.log')
    const log = new CappedLog(path, 50)
    log.write('a'.repeat(60) + '\n')
    log.write('fresh\n')
    expect(readFileSync(`${path}.1`, 'utf8')).toContain('aaaa')
    expect(readFileSync(path, 'utf8')).toContain('fresh')
    expect(readFileSync(path, 'utf8')).not.toContain('aaaa')
  })

  test('keeps only one rotated copy', () => {
    const path = join(dir, 'server.log')
    const log = new CappedLog(path, 10)
    for (const word of ['first', 'second', 'third']) log.write(`${word} line that is long\n`)
    expect(readFileSync(`${path}.1`, 'utf8')).toContain('second')
    expect(existsSync(`${path}.2`)).toBe(false)
  })

  test('does not throw when the directory is missing', () => {
    expect(() => new CappedLog(join(dir, 'missing', 'server.log')).write('x\n')).not.toThrow()
  })
})

describe('PollWatchdog', () => {
  test('is silent while a request is within the limit or nothing is in flight', () => {
    const watchdog = new PollWatchdog(60_000)
    expect(watchdog.check(1_000_000)).toBeUndefined()
    watchdog.begin(0)
    expect(watchdog.check(60_000)).toBeUndefined()
  })

  test('reports a stall once, then reports the recovery', () => {
    const watchdog = new PollWatchdog(60_000)
    watchdog.begin(0)
    expect(watchdog.check(61_000)).toContain('has not returned for 61s')
    expect(watchdog.check(71_000)).toBeUndefined()
    expect(watchdog.end(130_000)).toContain('returned after 130s')
  })

  test('a request that returns in time leaves no recovery line', () => {
    const watchdog = new PollWatchdog(60_000)
    watchdog.begin(0)
    expect(watchdog.end(30_000)).toBeUndefined()
  })

  test('a new request starts a new stall window', () => {
    const watchdog = new PollWatchdog(60_000)
    watchdog.begin(0)
    watchdog.check(61_000)
    watchdog.end(62_000)
    watchdog.begin(62_000)
    expect(watchdog.check(100_000)).toBeUndefined()
    expect(watchdog.check(123_000)).toContain('has not returned')
  })
})

describe('guardGetUpdates', () => {
  const slowCall = (ms: number) => (_method: string, _payload: unknown, signal?: AbortSignal) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve('done'), ms)
      signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new Error('aborted'))
      })
    })

  test('aborts a getUpdates that outlasts the timeout', async () => {
    const guard = guardGetUpdates(new PollWatchdog(), () => {}, 20)
    await expect(guard(slowCall(200), 'getUpdates', {})).rejects.toThrow('aborted')
  })

  test('does not cut another call that outlasts the timeout', async () => {
    const guard = guardGetUpdates(new PollWatchdog(), () => {}, 20)
    await expect(guard(slowCall(80), 'sendDocument', {})).resolves.toBe('done')
  })

  test('passes the caller signal to other calls unchanged', async () => {
    const guard = guardGetUpdates(new PollWatchdog(), () => {}, 20)
    const own = new AbortController().signal
    let seen: AbortSignal | undefined
    await guard(async (_m, _p, signal) => void (seen = signal), 'sendPhoto', {}, own)
    expect(seen).toBe(own)
  })

  test('a getUpdates that returns in time is left alone', async () => {
    const guard = guardGetUpdates(new PollWatchdog(), () => {}, 200)
    await expect(guard(slowCall(10), 'getUpdates', {})).resolves.toBe('done')
  })
})
