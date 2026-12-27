#!/usr/bin/env bun
import { appendFileSync, mkdirSync, readFileSync } from 'fs'
import { PID_FILE, PROGRESS_FILE, STATE_DIR } from '../state-dir.js'
import { pidAlive } from '../pid.js'
import { progressLine } from '../progress.js'

try {
  const input = JSON.parse(await Bun.stdin.text()) as Record<string, unknown>
  const line = progressLine(input, Date.now())
  if (line && pidAlive(parseInt(readFileSync(PID_FILE, 'utf8'), 10))) {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
    appendFileSync(PROGRESS_FILE, `${line}\n`, { mode: 0o600 })
  }
} catch {}
