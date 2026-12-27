export const MIN_PERMISSION_RELAY_VERSION = '2.1.81'

type Triple = [number, number, number]

export function parseVersion(version: string): Triple | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}

export function supportsPermissionRelay(version: string | undefined): boolean {
  const have = version ? parseVersion(version) : undefined
  const need = parseVersion(MIN_PERMISSION_RELAY_VERSION)!
  if (!have) return false
  for (let i = 0; i < 3; i++) {
    if (have[i]! !== need[i]!) return have[i]! > need[i]!
  }
  return true
}
