export const DOWNLOAD_RETRY_WAITS_MS = [1000, 3000, 9000]

const sleepMs = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function withRetries<T>(
  attempt: () => Promise<T>,
  waitsMs: number[] = DOWNLOAD_RETRY_WAITS_MS,
  sleep: (ms: number) => Promise<void> = sleepMs,
): Promise<T> {
  for (const wait of waitsMs) {
    try {
      return await attempt()
    } catch {
      await sleep(wait)
    }
  }
  return attempt()
}

export function withFailureNote(text: string, failedFileIds: string[]): string {
  if (failedFileIds.length === 0) return text
  const count = failedFileIds.length
  const note = `(${count} ${count === 1 ? 'attachment' : 'attachments'} could not be downloaded: ${failedFileIds.join(', ')})`
  return `${text}\n${note}`
}
