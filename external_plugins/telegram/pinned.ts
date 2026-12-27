import { readFileSync, renameSync, writeFileSync } from 'fs'
import { basename } from 'path'

export const PINNED_UPDATE_INTERVAL_MS = 30_000

export function pinnedIntervalMs(c: { pinnedIntervalSeconds?: number }): number {
  const s = c.pinnedIntervalSeconds
  return typeof s === 'number' && s > 0 ? s * 1000 : PINNED_UPDATE_INTERVAL_MS
}

export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string }
export type SessionSnapshot = {
  model?: string
  cwd?: string
  version?: string
  context?: { tokens: number; window: number; percent: number }
  rateLimits: RateLimit[]
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const optionalString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export function parseSessionSnapshot(raw: string): SessionSnapshot | undefined {
  let o: Record<string, unknown>
  try {
    o = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!o || typeof o !== 'object') return undefined
  const c = o.context as Record<string, unknown> | undefined
  const context =
    c && isNumber(c.tokens) && isNumber(c.window) && isNumber(c.percent)
      ? { tokens: c.tokens, window: c.window, percent: c.percent }
      : undefined
  const rateLimits = (Array.isArray(o.rateLimits) ? o.rateLimits : [])
    .filter((r): r is Record<string, unknown> => !!r && typeof r.kind === 'string' && isNumber(r.percentUsed))
    .map(r => ({ kind: r.kind as string, percentUsed: r.percentUsed as number, resetsAt: optionalString(r.resetsAt) }))
  return {
    model: optionalString(o.model),
    cwd: optionalString(o.cwd),
    version: optionalString(o.version),
    ...(context ? { context } : {}),
    rateLimits,
  }
}

export function readSessionSnapshot(path: string): SessionSnapshot | undefined {
  try {
    return parseSessionSnapshot(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`
}

const LIMIT_LABELS: Record<string, string> = { five_hour: '5h', seven_day: '7d' }
const limitLabel = (kind: string) => LIMIT_LABELS[kind] ?? kind

export function formatReset(iso: string | undefined, now: Date): string {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return at.toDateString() === now.toDateString()
    ? time
    : `${at.toLocaleDateString('en-GB', { weekday: 'short' })} ${time}`
}

function usageLines(s: SessionSnapshot, now: Date): string[] {
  const lines: string[] = []
  if (s.context) {
    lines.push(`Context: ${Math.round(s.context.percent)}% (${formatTokens(s.context.tokens)} / ${formatTokens(s.context.window)})`)
  }
  for (const r of s.rateLimits) {
    const reset = formatReset(r.resetsAt, now)
    lines.push(`${limitLabel(r.kind)}: ${Math.round(r.percentUsed)}%${reset ? ` ↺ ${reset}` : ''}`)
  }
  return lines
}

export function renderPinned(s: SessionSnapshot, now: Date = new Date()): string {
  const summary = [
    ...(s.context ? [`ctx ${Math.round(s.context.percent)}%`] : []),
    ...s.rateLimits.map(r => `${limitLabel(r.kind)} ${Math.round(r.percentUsed)}%`),
  ]
  const lines = [summary.length ? `📌 ${summary.join(' · ')}` : '📌 No usage yet']
  if (s.context) lines.push(`Context: ${formatTokens(s.context.tokens)} / ${formatTokens(s.context.window)}`)
  const resets = s.rateLimits
    .map(r => ({ label: limitLabel(r.kind), at: formatReset(r.resetsAt, now) }))
    .filter(r => r.at)
    .map(r => `${r.label} ${r.at}`)
  if (resets.length) lines.push(`Resets: ${resets.join(' · ')}`)
  const about = [s.cwd ? basename(s.cwd) || s.cwd : undefined, s.model, s.version ? `CC ${s.version}` : undefined].filter(Boolean)
  if (about.length) lines.push(about.join(' · '))
  return lines.join('\n')
}

export function renderUsage(s: SessionSnapshot, now: Date = new Date()): string {
  const lines = usageLines(s, now)
  return lines.length ? `📊 Usage\n${lines.join('\n')}` : '📊 Usage\nNo usage reported yet.'
}

export function loadPinnedIds(path: string): Record<string, number> {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'number')) as Record<string, number>
  } catch {
    return {}
  }
}

export function savePinnedIds(path: string, ids: Record<string, number>): void {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(ids), { mode: 0o600 })
  renameSync(tmp, path)
}

export type PinnedStatusDeps = {
  send: (chatId: string, text: string) => Promise<number>
  edit: (chatId: string, messageId: number, text: string) => Promise<unknown>
  pin: (chatId: string, messageId: number) => Promise<unknown>
  save: (ids: Record<string, number>) => void
  now: () => number
  log: (message: string) => void
}

const GONE_RE = /not found|can't be edited|MESSAGE_ID_INVALID/i

export class PinnedStatus {
  private lastRun = -Infinity
  private lastText = new Map<string, string>()
  private pinnedThisProcess = new Set<string>()
  private queued?: { chatIds: string[]; text: string }
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private ids: Record<string, number>,
    private deps: PinnedStatusDeps,
  ) {}

  update(chatIds: string[], text: string, intervalMs = PINNED_UPDATE_INTERVAL_MS): void {
    this.queued = { chatIds, text }
    const wait = this.lastRun + intervalMs - this.deps.now()
    if (wait <= 0) {
      void this.run()
      return
    }
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        void this.run()
      }, wait)
      this.timer.unref?.()
    }
  }

  private async run(): Promise<void> {
    const job = this.queued
    if (!job) return
    this.queued = undefined
    this.lastRun = this.deps.now()
    await Promise.all(job.chatIds.map(chatId => this.apply(chatId, job.text)))
  }

  private async apply(chatId: string, text: string): Promise<void> {
    if (this.lastText.get(chatId) === text) return
    const existing = this.ids[chatId]
    if (existing !== undefined) {
      try {
        await this.deps.edit(chatId, existing, text)
        this.lastText.set(chatId, text)
        await this.pinOnce(chatId, existing)
        return
      } catch (err) {
        const msg = errorMessage(err)
        if (/not modified/i.test(msg)) {
          this.lastText.set(chatId, text)
          await this.pinOnce(chatId, existing)
          return
        }
        if (!GONE_RE.test(msg)) {
          this.deps.log(`pinned status edit failed in ${chatId}: ${msg}`)
          return
        }
      }
    }
    try {
      const id = await this.deps.send(chatId, text)
      this.ids[chatId] = id
      this.lastText.set(chatId, text)
      this.deps.save(this.ids)
      this.pinnedThisProcess.add(chatId)
      await this.pin(chatId, id)
    } catch (err) {
      this.deps.log(`pinned status send failed in ${chatId}: ${errorMessage(err)}`)
    }
  }

  private async pinOnce(chatId: string, messageId: number): Promise<void> {
    if (this.pinnedThisProcess.has(chatId)) return
    this.pinnedThisProcess.add(chatId)
    await this.pin(chatId, messageId)
  }

  private async pin(chatId: string, messageId: number): Promise<void> {
    try {
      await this.deps.pin(chatId, messageId)
    } catch (err) {
      const msg = errorMessage(err)
      if (!/already pinned/i.test(msg)) this.deps.log(`pinned status pin failed in ${chatId}: ${msg}`)
    }
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
