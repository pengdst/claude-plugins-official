export type ChatAction =
  | 'typing' | 'upload_photo' | 'upload_document' | 'record_voice' | 'upload_voice' | 'upload_video'
  | 'record_video_note' | 'upload_video_note' | 'choose_sticker' | 'find_location'

export type KeepAliveConfig = { typingKeepAlive?: boolean; typingIntervalSeconds?: number; typingMaxSeconds?: number }

export function keepAliveTiming(c: KeepAliveConfig): { intervalMs: number; capMs: number } {
  return {
    intervalMs: positiveSeconds(c.typingIntervalSeconds, 4) * 1000,
    capMs: positiveSeconds(c.typingMaxSeconds, 600) * 1000,
  }
}

function positiveSeconds(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && value > 0 ? value : fallback
}

type Loop = { timer: ReturnType<typeof setInterval>; deadline: number; action: ChatAction }

export class ChatActionKeepAlive {
  private loops = new Map<string, Loop>()

  constructor(private send: (chatId: string, action: ChatAction) => Promise<unknown>) {}

  start(chatId: string, timing: { intervalMs: number; capMs: number }): void {
    const deadline = Date.now() + timing.capMs
    const loop = this.loops.get(chatId)
    if (loop) {
      loop.deadline = deadline
      loop.action = 'typing'
    } else {
      const timer = setInterval(() => this.tick(chatId), timing.intervalMs)
      this.loops.set(chatId, { timer, deadline, action: 'typing' })
    }
    this.fire(chatId, 'typing')
  }

  switchTo(chatId: string, action: ChatAction): void {
    const loop = this.loops.get(chatId)
    if (loop) loop.action = action
    this.fire(chatId, action)
  }

  stop(chatId: string): void {
    const loop = this.loops.get(chatId)
    if (!loop) return
    clearInterval(loop.timer)
    this.loops.delete(chatId)
  }

  isRunning(chatId: string): boolean {
    return this.loops.has(chatId)
  }

  private tick(chatId: string): void {
    const loop = this.loops.get(chatId)
    if (!loop) return
    if (Date.now() >= loop.deadline) return this.stop(chatId)
    this.fire(chatId, loop.action)
  }

  private fire(chatId: string, action: ChatAction): void {
    void this.send(chatId, action).catch(() => {})
  }
}
