import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, join } from 'path'
import type { Button } from './ask.js'
import { pidAlive } from './pid.js'

export type PermissionSuggestion = { type: string; [key: string]: unknown }
export type PermissionChoice = 'allow' | 'deny' | number

export type HookInput = {
  session_id?: string
  tool_name?: string
  tool_input?: Record<string, unknown>
  permission_suggestions?: PermissionSuggestion[]
  agent_id?: string
  agent_type?: string
}

export type PermissionRequest = {
  pid: number
  session: string
  agent?: string
  tool: string
  summary: string
  details: string
  remember: string[]
}

export type SessionRecord = { name: string; status: string; kind?: string }

const SUMMARY_MAX = 300
const DETAILS_MAX = 1500
const VALUE_MAX = 200
const GRACE_MS = 10_000

const SECRET_NAME = '[A-Za-z0-9_.-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|APIKEY|_KEY)[A-Za-z0-9_.-]*'
const REDACTIONS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key]'],
  [/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '[token]'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[token]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[token]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, '[token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[token]'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[token]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [hidden]'],
  [/(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1[credentials]@'],
  [new RegExp(`\\b(${SECRET_NAME})(\\s*[=:]\\s*)("[^"]*"|'[^']*'|\\S+)`, 'gi'), '$1$2[hidden]'],
  [/(--?(?:token|password|passwd|secret|api-key|apikey|auth|authorization|key|pass|pw)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, '$1[hidden]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/(?<![\w.])(?:\+\d[\d\s().-]{7,}\d|\d{10,}|0\d{2,3}[\s.-]?\d{3,4}[\s.-]?\d{3,5})(?![\w])/g, '[number]'],
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, '[hidden]'],
]

export function redact(text: string): string {
  return REDACTIONS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text)
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

const HIDDEN_KEYS = new Set(['content', 'new_string', 'old_string', 'new_source', 'edits'])

function asText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? ''
}

function showValue(key: string, value: unknown): string {
  if (HIDDEN_KEYS.has(key)) return `[${asText(value).length} chars not shown]`
  return truncate(redact(asText(value)), VALUE_MAX)
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function withoutQuery(url: string): string {
  const q = url.indexOf('?')
  return q === -1 ? url : `${url.slice(0, q)}?…`
}

export function describeTool(tool: string, input: Record<string, unknown>): { summary: string; details: string } {
  const detailLines = Object.entries(input).map(([key, value]) => `${key}: ${showValue(key, value)}`)
  const generic = detailLines.join('\n')
  const path = str(input.file_path) || str(input.notebook_path) || str(input.path)
  switch (tool) {
    case 'Bash': {
      const command = redact(str(input.command))
      const description = str(input.description)
      return {
        summary: truncate(`$ ${command}`, SUMMARY_MAX),
        details: truncate(`$ ${command}${description ? `\n${redact(description)}` : ''}`, DETAILS_MAX),
      }
    }
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
    case 'Read':
      return { summary: truncate(path, SUMMARY_MAX), details: truncate(generic, DETAILS_MAX) }
    case 'Glob':
    case 'Grep':
      return { summary: truncate(redact(str(input.pattern)), SUMMARY_MAX), details: truncate(generic, DETAILS_MAX) }
    case 'WebFetch':
      return { summary: truncate(withoutQuery(str(input.url)), SUMMARY_MAX), details: truncate(generic, DETAILS_MAX) }
    default: {
      const keys = Object.entries(input).map(([key, value]) => `${key} (${asText(value).length} chars)`)
      return { summary: truncate(keys.join(', ') || 'no arguments', SUMMARY_MAX), details: truncate(generic, DETAILS_MAX) }
    }
  }
}

const SCOPE_LABEL: Record<string, string> = {
  session: 'this session',
  localSettings: 'this project, local',
  projectSettings: 'this project',
  userSettings: 'all projects',
}

const MODE_LABEL: Record<string, string> = {
  acceptEdits: 'allow all edits',
  auto: 'switch to auto mode',
  plan: 'switch to plan mode',
  default: 'switch to default mode',
  dontAsk: 'switch to don\'t-ask mode',
  bypassPermissions: 'bypass permissions',
}

function ruleText(rule: unknown): string {
  const r = rule as { toolName?: unknown; ruleContent?: unknown }
  const tool = str(r?.toolName)
  const content = str(r?.ruleContent)
  if (!tool) return truncate(redact(JSON.stringify(rule) ?? ''), 80)
  return content ? `${tool}(${redact(content)})` : tool
}

function dirList(value: unknown): string {
  return (Array.isArray(value) ? value : []).map(d => basename(str(d)) || str(d)).join(', ')
}

export function suggestionLabel(s: PermissionSuggestion): string {
  const scope = SCOPE_LABEL[str(s.destination)]
  const suffix = scope ? ` (${scope})` : ''
  const rules = (Array.isArray(s.rules) ? s.rules : []).map(ruleText).join(', ')
  switch (s.type) {
    case 'addRules':
      return s.behavior === 'allow' || s.behavior === undefined
        ? `Yes, and don't ask again for ${rules}${suffix}`
        : `Yes, and add ${String(s.behavior)} rule for ${rules}${suffix}`
    case 'replaceRules':
      return `Yes, and replace rules with ${rules}${suffix}`
    case 'removeRules':
      return `Yes, and remove rules ${rules}${suffix}`
    case 'addDirectories':
      return `Yes, and always allow access to ${dirList(s.directories)}${suffix}`
    case 'removeDirectories':
      return `Yes, and remove access to ${dirList(s.directories)}${suffix}`
    case 'setMode':
      return `Yes, and ${MODE_LABEL[str(s.mode)] ?? `switch to ${str(s.mode)} mode`}${suffix}`
    default:
      return `Yes, and apply ${s.type} change${suffix}`
  }
}

export function describePermission(input: HookInput, session: SessionRecord | undefined, pid: number): PermissionRequest {
  const tool = input.tool_name ?? 'unknown tool'
  const { summary, details } = describeTool(tool, input.tool_input ?? {})
  const remember = (input.permission_suggestions ?? []).map(suggestionLabel)
  const options = remember.length ? `\n\nRemember options:\n${remember.map((l, i) => `${i + 1}. ${l}`).join('\n')}` : ''
  return {
    pid,
    session: session?.name ?? (input.session_id ?? 'unknown session').slice(0, 8),
    ...(input.agent_type ? { agent: input.agent_type } : {}),
    tool,
    summary,
    details: truncate(details, DETAILS_MAX) + options,
    remember,
  }
}

export function decisionOutput(choice: PermissionChoice, suggestions: PermissionSuggestion[]): string {
  if (choice === 'deny') {
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'deny', message: 'Denied from Telegram by the user' },
      },
    })
  }
  const picked = choice === 'allow' ? undefined : suggestions[choice]
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow', ...(picked ? { updatedPermissions: [picked] } : {}) },
    },
  })
}

export function sessionsDir(): string {
  return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'sessions')
}

export function findSession(sessionId: string, dir: string = sessionsDir()): SessionRecord | undefined {
  let files: string[]
  try {
    files = readdirSync(dir).filter(f => f.endsWith('.json'))
  } catch {
    return undefined
  }
  for (const file of files) {
    try {
      const rec = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>
      if (rec.sessionId === sessionId) {
        return { name: str(rec.name) || sessionId.slice(0, 8), status: str(rec.status), ...(typeof rec.kind === 'string' ? { kind: rec.kind } : {}) }
      }
    } catch {}
  }
  return undefined
}

export class PromptWatch {
  private sawWaiting = false

  constructor(private graceMs: number = GRACE_MS) {}

  poll(record: SessionRecord | undefined, elapsedMs: number): 'pending' | 'resolved' {
    if (!record || record.kind !== 'interactive') return 'pending'
    if (record.status === 'waiting') {
      this.sawWaiting = true
      return 'pending'
    }
    return this.sawWaiting || elapsedMs >= this.graceMs ? 'resolved' : 'pending'
  }
}

const markerPath = (dir: string) => join(dir, 'perm-enabled')
const requestDir = (dir: string) => join(dir, 'perm')
const filePath = (dir: string, id: string, kind: 'request' | 'answer' | 'sent') => join(requestDir(dir), `${id}.${kind}.json`)

export function enablePermissionRelay(dir: string, pid: number = process.pid): void {
  mkdirSync(requestDir(dir), { recursive: true, mode: 0o700 })
  writeFileSync(markerPath(dir), String(pid), { mode: 0o600 })
}

export function disablePermissionRelay(dir: string, pid: number = process.pid): void {
  try {
    if (parseInt(readFileSync(markerPath(dir), 'utf8'), 10) === pid) rmSync(markerPath(dir))
  } catch {}
}

export function permissionRelayEnabled(dir: string): boolean {
  try {
    return pidAlive(parseInt(readFileSync(markerPath(dir), 'utf8'), 10))
  } catch {
    return false
  }
}

function writeAtomic(path: string, body: unknown): void {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 })
  renameSync(tmp, path)
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

export function writePermissionRequest(dir: string, id: string, request: PermissionRequest): void {
  mkdirSync(requestDir(dir), { recursive: true, mode: 0o700 })
  writeAtomic(filePath(dir, id, 'request'), request)
}

export function readPermissionRequest(dir: string, id: string): PermissionRequest | undefined {
  const r = readJson(filePath(dir, id, 'request')) as PermissionRequest | undefined
  return r && typeof r.pid === 'number' && typeof r.tool === 'string' && Array.isArray(r.remember) ? r : undefined
}

export function permissionRequestIds(dir: string): string[] {
  try {
    return readdirSync(requestDir(dir))
      .map(f => /^([0-9a-f]{8})\.request\.json$/.exec(f)?.[1])
      .filter((id): id is string => id !== undefined)
  } catch {
    return []
  }
}

export function writePermissionAnswer(dir: string, id: string, choice: PermissionChoice): void {
  writeAtomic(filePath(dir, id, 'answer'), { choice })
}

export function readPermissionAnswer(dir: string, id: string): PermissionChoice | undefined {
  const choice = (readJson(filePath(dir, id, 'answer')) as { choice?: unknown } | undefined)?.choice
  if (choice === 'allow' || choice === 'deny') return choice
  return typeof choice === 'number' && Number.isInteger(choice) && choice >= 0 ? choice : undefined
}

export function clearPermissionRequest(dir: string, id: string): void {
  rmSync(filePath(dir, id, 'request'), { force: true })
  rmSync(filePath(dir, id, 'answer'), { force: true })
}

type Sent = { chatId: string; messageId: number }

function readSent(dir: string, id: string): Sent[] {
  const sent = readJson(filePath(dir, id, 'sent'))
  return Array.isArray(sent) ? (sent as Sent[]) : []
}

export type PermissionRelayDeps = {
  chatIds: () => string[]
  send: (chatId: string, text: string, buttons: Button[][]) => Promise<number>
  edit: (chatId: string, messageId: number, text: string, buttons: Button[][]) => Promise<unknown>
  remove: (chatId: string, messageId: number) => Promise<unknown>
}

export const PERMISSION_CALLBACK_RE = /^perm:([0-9a-f]{8}):(allow|deny|more|\d{1,2})$/

function permissionText(request: PermissionRequest, body: string): string {
  return `🔐 ${request.session}${request.agent ? ` (${request.agent})` : ''}\n${request.tool}\n${body}`
}

function permissionButtons(id: string, request: PermissionRequest, expanded: boolean): Button[][] {
  return [
    [
      { text: '✅ Allow', data: `perm:${id}:allow` },
      { text: '❌ Deny', data: `perm:${id}:deny` },
    ],
    ...request.remember.map((label, i) => [{ text: truncate(label, 60), data: `perm:${id}:${i}` }]),
    ...(expanded ? [] : [[{ text: 'See more', data: `perm:${id}:more` }]]),
  ]
}

export class PermissionRelay {
  private forwarded = new Map<string, Sent[]>()
  private starting = new Set<string>()

  constructor(
    private dir: string,
    private deps: PermissionRelayDeps,
  ) {}

  async scan(): Promise<void> {
    const ids = permissionRequestIds(this.dir)
    for (const id of ids) {
      const request = readPermissionRequest(this.dir, id)
      if (request && !pidAlive(request.pid)) clearPermissionRequest(this.dir, id)
    }
    const live = new Set(permissionRequestIds(this.dir))
    await Promise.all([...live].map(id => this.forward(id)))
    const orphans = new Set([...this.forwarded.keys(), ...this.sentSidecarIds()])
    await Promise.all([...orphans].filter(id => !live.has(id)).map(id => this.withdraw(id)))
  }

  async press(id: string, choice: PermissionChoice): Promise<'answered' | 'gone'> {
    const request = readPermissionRequest(this.dir, id)
    if (!request || readPermissionAnswer(this.dir, id) !== undefined) return 'gone'
    if (typeof choice === 'number' && choice >= request.remember.length) return 'gone'
    writePermissionAnswer(this.dir, id, choice)
    return 'answered'
  }

  async expand(id: string, chatId: string, messageId: number): Promise<boolean> {
    const request = readPermissionRequest(this.dir, id)
    if (!request) return false
    await this.deps.edit(chatId, messageId, permissionText(request, request.details), permissionButtons(id, request, true))
    return true
  }

  private sentSidecarIds(): string[] {
    try {
      return readdirSync(requestDir(this.dir))
        .map(f => /^([0-9a-f]{8})\.sent\.json$/.exec(f)?.[1])
        .filter((id): id is string => id !== undefined)
    } catch {
      return []
    }
  }

  private async forward(id: string): Promise<void> {
    if (this.forwarded.has(id) || this.starting.has(id)) return
    const known = readSent(this.dir, id)
    if (known.length) {
      this.forwarded.set(id, known)
      return
    }
    const request = readPermissionRequest(this.dir, id)
    if (!request) return
    const chatIds = this.deps.chatIds()
    if (!chatIds.length) {
      clearPermissionRequest(this.dir, id)
      return
    }
    this.starting.add(id)
    try {
      const text = permissionText(request, request.summary)
      const buttons = permissionButtons(id, request, false)
      const sent: Sent[] = []
      await Promise.all(
        chatIds.map(async chatId => {
          try {
            sent.push({ chatId, messageId: await this.deps.send(chatId, text, buttons) })
          } catch {}
        }),
      )
      if (!sent.length) {
        clearPermissionRequest(this.dir, id)
        return
      }
      this.forwarded.set(id, sent)
      writeAtomic(filePath(this.dir, id, 'sent'), sent)
    } finally {
      this.starting.delete(id)
    }
  }

  private async withdraw(id: string): Promise<void> {
    const sent = this.forwarded.get(id) ?? readSent(this.dir, id)
    this.forwarded.delete(id)
    await Promise.all(sent.map(s => this.deps.remove(s.chatId, s.messageId).catch(() => {})))
    rmSync(filePath(this.dir, id, 'sent'), { force: true })
  }
}

export function newPermissionId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, '0')).join('')
}
