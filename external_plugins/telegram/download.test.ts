import { describe, expect, test } from 'bun:test'
import { withFailureNote, withRetries } from './download.js'

describe('withRetries', () => {
  test('retries after 1 s, 3 s and 9 s, then returns the first success', async () => {
    const waits: number[] = []
    let calls = 0
    const result = await withRetries(
      async () => {
        if (++calls < 4) throw new Error('getFile network error')
        return 'ok'
      },
      undefined,
      async ms => void waits.push(ms),
    )
    expect(result).toBe('ok')
    expect(calls).toBe(4)
    expect(waits).toEqual([1000, 3000, 9000])
  })

  test('throws the last error once all retries fail', async () => {
    let calls = 0
    const waits: number[] = []
    await expect(
      withRetries(
        async () => {
          throw new Error(`failure ${++calls}`)
        },
        undefined,
        async ms => void waits.push(ms),
      ),
    ).rejects.toThrow('failure 4')
    expect(waits).toEqual([1000, 3000, 9000])
  })

  test('does not wait when the first attempt succeeds', async () => {
    const waits: number[] = []
    expect(await withRetries(async () => 1, undefined, async ms => void waits.push(ms))).toBe(1)
    expect(waits).toEqual([])
  })
})

describe('withFailureNote', () => {
  test('leaves the text alone when nothing failed', () => {
    expect(withFailureNote('(album: 2 photos)', [])).toBe('(album: 2 photos)')
  })

  test('adds one line naming the file id of a failed attachment', () => {
    expect(withFailureNote('(album: 4 photos)', ['AgAD1'])).toBe(
      '(album: 4 photos)\n(1 attachment could not be downloaded: AgAD1)',
    )
  })

  test('lists several failed ids', () => {
    expect(withFailureNote('x', ['a', 'b'])).toBe('x\n(2 attachments could not be downloaded: a, b)')
  })
})
