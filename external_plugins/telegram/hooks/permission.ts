#!/usr/bin/env bun
import { STATE_DIR } from '../state-dir.js'
import {
  PromptWatch,
  clearPermissionRequest,
  decisionOutput,
  describePermission,
  findSession,
  newPermissionId,
  permissionRelayEnabled,
  readPermissionAnswer,
  readPermissionRequest,
  writePermissionRequest,
  type HookInput,
} from '../permission.js'

const POLL_MS = 500
const MAX_WAIT_MS = 3500 * 1000

async function main(): Promise<void> {
  const input = JSON.parse(await Bun.stdin.text()) as HookInput
  if (!input.session_id || input.tool_name === 'AskUserQuestion' || !permissionRelayEnabled(STATE_DIR)) return

  const id = newPermissionId()
  const cleanup = () => clearPermissionRequest(STATE_DIR, id)
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      cleanup()
      process.exit(0)
    })
  }

  writePermissionRequest(STATE_DIR, id, describePermission(input, findSession(input.session_id), process.pid))
  const watch = new PromptWatch()
  const started = Date.now()
  try {
    while (Date.now() - started < MAX_WAIT_MS) {
      const choice = readPermissionAnswer(STATE_DIR, id)
      if (choice !== undefined) {
        process.stdout.write(decisionOutput(choice, input.permission_suggestions ?? []))
        return
      }
      if (!readPermissionRequest(STATE_DIR, id) || !permissionRelayEnabled(STATE_DIR)) return
      if (watch.poll(findSession(input.session_id), Date.now() - started) === 'resolved') return
      await Bun.sleep(POLL_MS)
    }
  } finally {
    cleanup()
  }
}

main().catch(() => {})
