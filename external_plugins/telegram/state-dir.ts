import { homedir } from 'os'
import { join } from 'path'

export const STATE_DIR = process.env.TELEGRAM_STATE_DIR
  ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'channels', 'telegram')

export const PID_FILE = join(STATE_DIR, 'bot.pid')
export const PROGRESS_FILE = join(STATE_DIR, 'progress.jsonl')
export const PINNED_FILE = join(STATE_DIR, 'pinned.json')
export const SESSION_FILE = join(STATE_DIR, 'session.json')
export const SERVER_LOG_FILE = join(STATE_DIR, 'server.log')
export const INBOUND_LOG_FILE = join(STATE_DIR, 'inbound.jsonl')
