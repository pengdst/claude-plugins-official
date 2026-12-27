import { closeSync, openSync, readSync, statSync, writeFileSync } from 'fs'

export const MAX_PROGRESS_BYTES = 256 * 1024
export const EDIT_INTERVAL_MS = 1500
const VISIBLE_TOOLS = 5
const SKIPPED_TOOL_PREFIXES = ['mcp__plugin_telegram-gateway_', 'mcp__telegram__']
const EVENTS = new Set(['PreToolUse', 'PostToolUse', 'Stop'])

export type ProgressEvent = {
  event: 'PreToolUse' | 'PostToolUse' | 'Stop'
  tool?: string
  session_id?: string
  cwd?: string
  transcript_path?: string
  ts: number
}

export function progressLine(input: Record<string, unknown>, now: number): string | undefined {
  const event = input.hook_event_name
  const tool = typeof input.tool_name === 'string' ? input.tool_name : undefined
  if (typeof event !== 'string' || !EVENTS.has(event)) return undefined
  if (tool && SKIPPED_TOOL_PREFIXES.some(p => tool.startsWith(p))) return undefined
  return JSON.stringify({
    event,
    tool,
    session_id: input.session_id,
    cwd: input.cwd,
    transcript_path: input.transcript_path,
    ts: now,
  })
}

export function parseProgressLine(line: string): ProgressEvent | undefined {
  try {
    const parsed = JSON.parse(line) as Partial<ProgressEvent> | null
    if (!parsed || typeof parsed.event !== 'string' || !EVENTS.has(parsed.event)) return undefined
    return {
      event: parsed.event,
      tool: typeof parsed.tool === 'string' ? parsed.tool : undefined,
      session_id: typeof parsed.session_id === 'string' ? parsed.session_id : undefined,
      cwd: typeof parsed.cwd === 'string' ? parsed.cwd : undefined,
      transcript_path: typeof parsed.transcript_path === 'string' ? parsed.transcript_path : undefined,
      ts: typeof parsed.ts === 'number' ? parsed.ts : 0,
    }
  } catch {
    return undefined
  }
}

function fileSize(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

export class FileTail {
  private offset: number
  private partial = ''

  constructor(private path: string) {
    this.offset = fileSize(path)
  }

  readNew(): string[] {
    const size = fileSize(this.path)
    if (size < this.offset) {
      this.offset = 0
      this.partial = ''
    }
    if (size === this.offset) return []
    const buf = Buffer.alloc(size - this.offset)
    const fd = openSync(this.path, 'r')
    try {
      readSync(fd, buf, 0, buf.length, this.offset)
    } finally {
      closeSync(fd)
    }
    this.offset = size
    const lines = (this.partial + buf.toString('utf8')).split('\n')
    this.partial = lines.pop() ?? ''
    return lines.filter(Boolean)
  }

  truncateIfOver(maxBytes: number): void {
    if (this.offset < maxBytes || fileSize(this.path) !== this.offset) return
    writeFileSync(this.path, '')
    this.offset = 0
    this.partial = ''
  }
}

export type ProgressViewDeps = {
  send: (chatId: string, text: string) => Promise<number>
  edit: (chatId: string, messageId: number, text: string) => Promise<unknown>
  remove: (chatId: string, messageId: number) => Promise<unknown>
  now: () => number
}

type ActiveWork = {
  chatId: string
  startedAt: number
  tools: string[]
  messageId?: number
  sending?: Promise<void>
  timer?: ReturnType<typeof setTimeout>
}

export class ProgressView {
  private active?: ActiveWork

  constructor(private deps: ProgressViewDeps) {}

  begin(chatId: string): void {
    if (this.active?.chatId === chatId) return
    if (this.active) void this.finish(this.active.chatId)
    this.active = { chatId, startedAt: this.deps.now(), tools: [] }
  }

  event(ev: ProgressEvent): void {
    const work = this.active
    if (!work) return
    if (ev.event === 'Stop') {
      void this.finish(work.chatId)
      return
    }
    if (ev.event === 'PreToolUse' && ev.tool) work.tools = [...work.tools, ev.tool].slice(-VISIBLE_TOOLS)
    if (!work.messageId && !work.sending) void this.flush(work)
  }

  async finish(chatId: string): Promise<void> {
    const work = this.active
    if (!work || work.chatId !== chatId) return
    this.active = undefined
    clearTimeout(work.timer)
    await work.sending
    if (work.messageId) await this.deps.remove(chatId, work.messageId).catch(() => {})
  }

  private render(work: ActiveWork): string {
    const seconds = Math.max(0, Math.round((this.deps.now() - work.startedAt) / 1000))
    const lines = work.tools.map(t => `• ${t}`)
    return [`Working… (${seconds}s)`, ...lines].join('\n')
  }

  private async flush(work: ActiveWork): Promise<void> {
    if (this.active !== work) return
    const text = this.render(work)
    if (work.messageId) {
      await this.deps.edit(work.chatId, work.messageId, text).catch(() => {})
    } else {
      work.sending = this.deps.send(work.chatId, text).then(
        id => {
          work.messageId = id
        },
        () => {},
      )
      await work.sending
      work.sending = undefined
    }
    if (this.active !== work) return
    work.timer = setTimeout(() => void this.flush(work), EDIT_INTERVAL_MS)
  }
}
