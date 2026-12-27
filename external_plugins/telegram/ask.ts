import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { pidAlive } from './pid.js'

export type AskOption = { label: string; description?: string }
export type AskQuestion = {
  question: string
  header?: string
  options: AskOption[]
  multiSelect: boolean
}
export type Answers = Record<string, string>
export type Button = { text: string; data: string }

export const ASK_ID_RE = /^[0-9a-f]{8}$/
const MAX_TEXT = 4000

export function parseQuestions(toolInput: unknown): AskQuestion[] {
  const raw = (toolInput as { questions?: unknown } | null)?.questions
  if (!Array.isArray(raw)) return []
  const out: AskQuestion[] = []
  for (const q of raw) {
    if (!q || typeof q.question !== 'string' || !Array.isArray(q.options)) continue
    const options: AskOption[] = []
    for (const o of q.options) {
      if (o && typeof o.label === 'string') {
        options.push({ label: o.label, ...(typeof o.description === 'string' ? { description: o.description } : {}) })
      }
    }
    if (!options.length) continue
    out.push({
      question: q.question,
      ...(typeof q.header === 'string' ? { header: q.header } : {}),
      options,
      multiSelect: q.multiSelect === true,
    })
  }
  return out
}

const markerPath = (dir: string) => join(dir, 'ask-enabled')
const requestDir = (dir: string) => join(dir, 'ask')
const requestPath = (dir: string, id: string) => join(requestDir(dir), `${id}.request.json`)
const answerPath = (dir: string, id: string) => join(requestDir(dir), `${id}.answer.json`)

export function enableAsk(dir: string, pid: number = process.pid): void {
  mkdirSync(requestDir(dir), { recursive: true, mode: 0o700 })
  writeFileSync(markerPath(dir), String(pid), { mode: 0o600 })
}

export function disableAsk(dir: string, pid: number = process.pid): void {
  try {
    if (parseInt(readFileSync(markerPath(dir), 'utf8'), 10) === pid) rmSync(markerPath(dir))
  } catch {}
}

export function askEnabled(dir: string): boolean {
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

export function writeRequest(dir: string, id: string, questions: AskQuestion[]): void {
  mkdirSync(requestDir(dir), { recursive: true, mode: 0o700 })
  writeAtomic(requestPath(dir, id), { questions })
}

export function requestExists(dir: string, id: string): boolean {
  try {
    readFileSync(requestPath(dir, id))
    return true
  } catch {
    return false
  }
}

export function pendingRequestIds(dir: string): string[] {
  try {
    return readdirSync(requestDir(dir))
      .filter(f => f.endsWith('.request.json'))
      .map(f => f.slice(0, -'.request.json'.length))
      .filter(id => ASK_ID_RE.test(id))
  } catch {
    return []
  }
}

export function readRequest(dir: string, id: string): AskQuestion[] {
  try {
    return parseQuestions(JSON.parse(readFileSync(requestPath(dir, id), 'utf8')))
  } catch {
    return []
  }
}

export function writeAnswer(dir: string, id: string, answers: Answers): void {
  writeAtomic(answerPath(dir, id), { answers })
}

export function readAnswer(dir: string, id: string): Answers | undefined {
  try {
    const parsed = JSON.parse(readFileSync(answerPath(dir, id), 'utf8')) as { answers?: Answers }
    return parsed.answers
  } catch {
    return undefined
  }
}

export function clearAsk(dir: string, id: string): void {
  for (const p of [requestPath(dir, id), answerPath(dir, id)]) rmSync(p, { force: true })
}

export function allowOutput(toolInput: Record<string, unknown>, answers: Answers): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow', updatedInput: { ...toolInput, answers } },
    },
  })
}

export function answerLabel(q: AskQuestion, selected: Iterable<number>): string {
  const picked = new Set(selected)
  return q.options.filter((_, i) => picked.has(i)).map(o => o.label).join(', ')
}

export function questionText(q: AskQuestion, index: number, total: number): string {
  const head = q.header ? `${q.header} (${index + 1}/${total})` : `Question ${index + 1}/${total}`
  const lines = q.options.filter(o => o.description).map(o => `• ${o.label} — ${o.description}`)
  const hint = q.multiSelect ? '\n\nSelect all that apply, then tap Done.' : ''
  return `❓ ${head}\n\n${q.question}${lines.length ? `\n\n${lines.join('\n')}` : ''}${hint}`.slice(0, MAX_TEXT)
}

export function questionButtons(
  id: string,
  qi: number,
  q: AskQuestion,
  selected: ReadonlySet<number>,
): Button[][] {
  const rows = q.options.map((o, oi) => [{
    text: q.multiSelect ? `${selected.has(oi) ? '☑' : '☐'} ${o.label}` : o.label,
    data: `ask:${id}:${qi}:${oi}`,
  }])
  if (q.multiSelect) rows.push([{ text: '✅ Done', data: `ask:${id}:${qi}:d` }])
  return rows
}

export type AskRelayDeps = {
  send: (chatId: string, text: string, buttons: Button[][]) => Promise<number>
  edit: (chatId: string, messageId: number, text: string, buttons: Button[][]) => void
  finish: (id: string, answers: Answers) => void
}

type SentMessage = { chatId: string; messageId: number }

type OpenAsk = {
  questions: AskQuestion[]
  selected: Set<number>[]
  answers: Answers
  messages: SentMessage[][]
}

export class AskRelay {
  private open = new Map<string, OpenAsk>()

  constructor(private deps: AskRelayDeps) {}

  has(id: string): boolean {
    return this.open.has(id)
  }

  ids(): string[] {
    return [...this.open.keys()]
  }

  async start(id: string, questions: AskQuestion[], chatIds: string[]): Promise<boolean> {
    const ask: OpenAsk = {
      questions,
      selected: questions.map(() => new Set<number>()),
      answers: {},
      messages: questions.map(() => []),
    }
    this.open.set(id, ask)
    for (let qi = 0; qi < questions.length; qi++) {
      const q = questions[qi]!
      const text = questionText(q, qi, questions.length)
      const buttons = questionButtons(id, qi, q, ask.selected[qi]!)
      for (const chatId of chatIds) {
        try {
          ask.messages[qi]!.push({ chatId, messageId: await this.deps.send(chatId, text, buttons) })
        } catch {}
      }
    }
    if (ask.messages.every(m => m.length > 0)) return true
    this.open.delete(id)
    return false
  }

  press(id: string, qi: number, action: number | 'done'): string {
    const ask = this.open.get(id)
    const q = ask?.questions[qi]
    if (!ask || !q || q.question in ask.answers) return 'This question is no longer open.'
    const selected = ask.selected[qi]!

    if (action === 'done') {
      if (!q.multiSelect) return 'This question is no longer open.'
      if (selected.size === 0) return 'Select at least one option first.'
      return this.answer(id, ask, qi, answerLabel(q, selected))
    }
    const option = q.options[action]
    if (!option) return 'This choice is no longer available.'
    if (!q.multiSelect) return this.answer(id, ask, qi, option.label)

    if (selected.has(action)) selected.delete(action)
    else selected.add(action)
    const text = questionText(q, qi, ask.questions.length)
    const buttons = questionButtons(id, qi, q, selected)
    for (const m of ask.messages[qi]!) this.deps.edit(m.chatId, m.messageId, text, buttons)
    return option.label
  }

  drop(id: string): void {
    const ask = this.open.get(id)
    if (!ask) return
    this.open.delete(id)
    ask.questions.forEach((q, qi) => {
      if (q.question in ask.answers) return
      const text = `${questionText(q, qi, ask.questions.length)}\n\n⌛ closed`
      for (const m of ask.messages[qi]!) this.deps.edit(m.chatId, m.messageId, text, [])
    })
  }

  private answer(id: string, ask: OpenAsk, qi: number, label: string): string {
    const q = ask.questions[qi]!
    ask.answers[q.question] = label
    const text = `${questionText(q, qi, ask.questions.length)}\n\n✅ ${label}`
    for (const m of ask.messages[qi]!) this.deps.edit(m.chatId, m.messageId, text, [])
    if (ask.questions.every(x => x.question in ask.answers)) {
      this.open.delete(id)
      this.deps.finish(id, ask.answers)
    }
    return label
  }
}
