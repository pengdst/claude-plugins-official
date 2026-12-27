#!/usr/bin/env bun
import { randomBytes } from 'crypto'
import { STATE_DIR } from '../state-dir.js'
import {
  allowOutput,
  askEnabled,
  clearAsk,
  parseQuestions,
  readAnswer,
  requestExists,
  writeRequest,
} from '../ask.js'

const POLL_MS = 500
const MAX_WAIT_MS = 3500 * 1000

async function main(): Promise<void> {
  const input = JSON.parse(await Bun.stdin.text()) as { tool_input?: Record<string, unknown> }
  const toolInput = input.tool_input ?? {}
  const questions = parseQuestions(toolInput)
  if (!questions.length || !askEnabled(STATE_DIR)) return

  const id = randomBytes(4).toString('hex')
  const cleanup = () => clearAsk(STATE_DIR, id)
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      cleanup()
      process.exit(0)
    })
  }

  writeRequest(STATE_DIR, id, questions)
  const deadline = Date.now() + MAX_WAIT_MS
  try {
    while (Date.now() < deadline) {
      const answers = readAnswer(STATE_DIR, id)
      if (answers) {
        process.stdout.write(allowOutput(toolInput, answers))
        return
      }
      if (!requestExists(STATE_DIR, id) || !askEnabled(STATE_DIR)) return
      await Bun.sleep(POLL_MS)
    }
  } finally {
    cleanup()
  }
}

main().catch(() => {})
