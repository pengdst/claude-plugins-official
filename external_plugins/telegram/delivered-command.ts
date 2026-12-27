import { spawn as nodeSpawn } from 'node:child_process'
import type { BatchItem } from './context.js'

export type SpawnFn = (command: string, args: string[], options: { stdio: 'ignore'; detached: true }) => {
  on(event: 'error' | 'exit', listener: (arg: unknown) => void): unknown
  unref(): void
}

export type DeliveredCommandConfig = {
  allowFrom: string[]
  deliveredMessageCommand?: string[]
}

/** runDeliveredCommand runs the configured command once per delivered message of an allowlisted sender, detached and without waiting; it never throws. */
export function runDeliveredCommand(
  items: BatchItem[],
  access: DeliveredCommandConfig,
  log: (line: string) => void,
  spawn: SpawnFn = nodeSpawn as unknown as SpawnFn,
): void {
  const [command, ...args] = access.deliveredMessageCommand ?? []
  if (!command) return
  for (const item of items) {
    const id = item.meta.message_id
    if (id === undefined || !access.allowFrom.includes(String(item.meta.user_id))) continue
    const failed = (err: unknown) =>
      log(`telegram channel: deliveredMessageCommand: ${command} failed to start: ${(err as Error).message}\n`)
    try {
      const child = spawn(command, args.map(arg => arg.replaceAll('{message_id}', id)), { stdio: 'ignore', detached: true })
      child.on('error', failed)
      child.on('exit', code => {
        if (code !== 0 && code !== null) log(`telegram channel: deliveredMessageCommand: ${command} exited with ${code}\n`)
      })
      child.unref()
    } catch (err) {
      failed(err)
    }
  }
}
