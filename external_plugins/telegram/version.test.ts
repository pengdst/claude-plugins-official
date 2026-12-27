import { describe, expect, test } from 'bun:test'
import { parseVersion, supportsPermissionRelay } from './version.js'

describe('parseVersion', () => {
  test('reads major.minor.patch and ignores suffixes', () => {
    expect(parseVersion('2.1.284')).toEqual([2, 1, 284])
    expect(parseVersion('v2.1.81-beta.1')).toEqual([2, 1, 81])
  })

  test('rejects non-versions', () => {
    expect(parseVersion('latest')).toBeUndefined()
    expect(parseVersion('')).toBeUndefined()
  })
})

describe('supportsPermissionRelay', () => {
  test('accepts the minimum and anything newer', () => {
    expect(supportsPermissionRelay('2.1.81')).toBe(true)
    expect(supportsPermissionRelay('2.1.284')).toBe(true)
    expect(supportsPermissionRelay('2.2.0')).toBe(true)
    expect(supportsPermissionRelay('3.0.0')).toBe(true)
  })

  test('rejects older versions', () => {
    expect(supportsPermissionRelay('2.1.80')).toBe(false)
    expect(supportsPermissionRelay('2.0.999')).toBe(false)
    expect(supportsPermissionRelay('1.9.99')).toBe(false)
  })

  test('rejects missing or unparseable versions', () => {
    expect(supportsPermissionRelay(undefined)).toBe(false)
    expect(supportsPermissionRelay('unknown')).toBe(false)
  })
})
