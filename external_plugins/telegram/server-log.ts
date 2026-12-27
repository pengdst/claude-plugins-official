import { appendFileSync, chmodSync, renameSync, statSync } from 'fs'

export const MAX_SERVER_LOG_BYTES = 1_000_000

/** CappedFile appends text to one file, mode 600, and keeps a single rotated copy at `<path>.1`. */
export class CappedFile {
  constructor(
    private path: string,
    private maxBytes = MAX_SERVER_LOG_BYTES,
  ) {}

  append(text: string): void {
    try {
      const size = statSync(this.path, { throwIfNoEntry: false })?.size ?? 0
      if (size >= this.maxBytes) renameSync(this.path, `${this.path}.1`)
      appendFileSync(this.path, text, { mode: 0o600 })
      chmodSync(this.path, 0o600)
    } catch {}
  }
}

/** CappedLog is a CappedFile whose every write starts with an ISO timestamp. */
export class CappedLog {
  private file: CappedFile

  constructor(
    path: string,
    maxBytes = MAX_SERVER_LOG_BYTES,
    private now: () => Date = () => new Date(),
  ) {
    this.file = new CappedFile(path, maxBytes)
  }

  write(text: string): void {
    this.file.append(`${this.now().toISOString()} ${text}`)
  }
}

/** copyStderrTo makes every write to process.stderr also go to the log. */
export function copyStderrTo(log: CappedLog): void {
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    log.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString())
    return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stderr.write
}

export const POLL_STALL_MS = 60_000

/** PollWatchdog reports a getUpdates request that has not returned for too long, once per stall. */
export class PollWatchdog {
  private startedAt?: number
  private reported = false

  constructor(private stallMs = POLL_STALL_MS) {}

  begin(now: number): void {
    this.startedAt = now
    this.reported = false
  }

  end(now: number): string | undefined {
    const recovered = this.reported && this.startedAt !== undefined
      ? `telegram channel: getUpdates returned after ${Math.round((now - this.startedAt!) / 1000)}s\n`
      : undefined
    this.startedAt = undefined
    this.reported = false
    return recovered
  }

  check(now: number): string | undefined {
    if (this.startedAt === undefined || this.reported || now - this.startedAt <= this.stallMs) return undefined
    this.reported = true
    return `telegram channel: getUpdates has not returned for ${Math.round((now - this.startedAt) / 1000)}s\n`
  }
}

export const GET_UPDATES_TIMEOUT_MS = 45_000

type Call = (method: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>

/** guardGetUpdates aborts a getUpdates request after timeoutMs and reports stalls through write; other methods pass through untouched. */
export function guardGetUpdates(
  watchdog: PollWatchdog,
  write: (text: string) => void,
  timeoutMs = GET_UPDATES_TIMEOUT_MS,
  now: () => number = Date.now,
) {
  return async (prev: Call, method: string, payload: unknown, signal?: AbortSignal) => {
    if (method !== 'getUpdates') return prev(method, payload, signal)
    const timeout = AbortSignal.timeout(timeoutMs)
    watchdog.begin(now())
    try {
      return await prev(method, payload, signal ? AbortSignal.any([signal, timeout]) : timeout)
    } finally {
      const recovered = watchdog.end(now())
      if (recovered) write(recovered)
    }
  }
}
