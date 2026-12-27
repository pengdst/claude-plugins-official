import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'child_process'
import { mkdtempSync, renameSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  AskRelay,
  allowOutput,
  answerLabel,
  askEnabled,
  clearAsk,
  disableAsk,
  enableAsk,
  parseQuestions,
  pendingRequestIds,
  questionButtons,
  readAnswer,
  readRequest,
  writeAnswer,
  writeRequest,
  type AskQuestion,
  type Answers,
  type Button,
} from './ask.js'

const single: AskQuestion = {
  question: 'Which db?',
  header: 'Database',
  options: [{ label: 'pg', description: 'Postgres' }, { label: 'mysql' }],
  multiSelect: false,
}
const multi: AskQuestion = {
  question: 'Which features?',
  options: [{ label: 'a' }, { label: 'b' }, { label: 'c' }],
  multiSelect: true,
}

describe('parseQuestions', () => {
  test('keeps well-formed questions', () => {
    expect(parseQuestions({ questions: [single, multi] })).toEqual([single, multi])
  })

  test('drops malformed questions and options without throwing', () => {
    const parsed = parseQuestions({
      questions: [
        null,
        { question: 1, options: [] },
        { question: 'no options', options: [] },
        { question: 'ok', options: [{ label: 'x' }, { nope: true }, null] },
      ],
    })
    expect(parsed).toEqual([{ question: 'ok', options: [{ label: 'x' }], multiSelect: false }])
    expect(parseQuestions(undefined)).toEqual([])
    expect(parseQuestions({ questions: 'x' })).toEqual([])
  })
})

describe('answers', () => {
  test('answerLabel joins selected labels in option order', () => {
    expect(answerLabel(multi, [2, 0])).toBe('a, c')
  })

  test('allowOutput merges answers into the original tool input', () => {
    const out = JSON.parse(allowOutput({ questions: [single] }, { 'Which db?': 'pg' }))
    expect(out.hookSpecificOutput).toEqual({
      hookEventName: 'PermissionRequest',
      decision: {
        behavior: 'allow',
        updatedInput: { questions: [single], answers: { 'Which db?': 'pg' } },
      },
    })
  })
})

describe('questionButtons', () => {
  test('single select is one row per option', () => {
    const rows = questionButtons('deadbeef', 1, single, new Set())
    expect(rows.map(r => r[0]!.text)).toEqual(['pg', 'mysql'])
    expect(rows[1]![0]!.data).toBe('ask:deadbeef:1:1')
  })

  test('multi select shows toggles and a Done row', () => {
    const rows = questionButtons('deadbeef', 0, multi, new Set([1]))
    expect(rows.map(r => r[0]!.text)).toEqual(['☐ a', '☑ b', '☐ c', '✅ Done'])
    expect(rows[3]![0]!.data).toBe('ask:deadbeef:0:d')
  })
})

describe('ask files', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ask-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  test('marker counts only while its pid is alive', () => {
    expect(askEnabled(dir)).toBe(false)
    enableAsk(dir)
    expect(askEnabled(dir)).toBe(true)
    disableAsk(dir, process.pid + 1)
    expect(askEnabled(dir)).toBe(true)
    disableAsk(dir)
    expect(askEnabled(dir)).toBe(false)
  })

  test('marker with a dead pid is ignored', () => {
    const dead = spawnSync('true').pid!
    enableAsk(dir, dead)
    expect(askEnabled(dir)).toBe(false)
  })

  test('request and answer round trip, clearAsk removes both', () => {
    writeRequest(dir, 'abcdef01', [single])
    expect(pendingRequestIds(dir)).toEqual(['abcdef01'])
    expect(readRequest(dir, 'abcdef01')).toEqual([single])
    expect(readAnswer(dir, 'abcdef01')).toBeUndefined()
    writeAnswer(dir, 'abcdef01', { 'Which db?': 'pg' })
    expect(readAnswer(dir, 'abcdef01')).toEqual({ 'Which db?': 'pg' })
    clearAsk(dir, 'abcdef01')
    expect(pendingRequestIds(dir)).toEqual([])
    expect(readAnswer(dir, 'abcdef01')).toBeUndefined()
  })

  test('ignores request files whose name is not a request id', () => {
    writeRequest(dir, 'abcdef01', [single])
    renameSync(join(dir, 'ask', 'abcdef01.request.json'), join(dir, 'ask', 'notanid.request.json'))
    expect(pendingRequestIds(dir)).toEqual([])
  })
})

describe('AskRelay', () => {
  type Edit = { chatId: string; messageId: number; text: string; buttons: Button[][] }
  let sent: { chatId: string; text: string }[]
  let edits: Edit[]
  let finished: { id: string; answers: Answers }[]
  let relay: AskRelay

  beforeEach(() => {
    sent = []
    edits = []
    finished = []
    relay = new AskRelay({
      send: async (chatId, text) => {
        sent.push({ chatId, text })
        return sent.length
      },
      edit: (chatId, messageId, text, buttons) => edits.push({ chatId, messageId, text, buttons }),
      finish: (id, answers) => finished.push({ id, answers }),
    })
  })

  test('sends every question to every chat', async () => {
    expect(await relay.start('id', [single, multi], ['1', '2'])).toBe(true)
    expect(sent).toHaveLength(4)
  })

  test('reports failure when a question reached no chat', async () => {
    const failing = new AskRelay({
      send: async () => {
        throw new Error('blocked')
      },
      edit: () => {},
      finish: (id, answers) => finished.push({ id, answers }),
    })
    expect(await failing.start('id', [single], ['1'])).toBe(false)
    expect(failing.has('id')).toBe(false)
  })

  test('single select answers on the first press and closes the buttons everywhere', async () => {
    await relay.start('id', [single], ['1', '2'])
    expect(relay.press('id', 0, 1)).toBe('mysql')
    expect(finished).toEqual([{ id: 'id', answers: { 'Which db?': 'mysql' } }])
    expect(edits).toHaveLength(2)
    expect(edits.every(e => e.buttons.length === 0 && e.text.endsWith('✅ mysql'))).toBe(true)
    expect(relay.has('id')).toBe(false)
  })

  test('multi select toggles then answers on Done', async () => {
    await relay.start('id', [multi], ['1'])
    expect(relay.press('id', 0, 'done')).toBe('Select at least one option first.')
    relay.press('id', 0, 0)
    relay.press('id', 0, 2)
    relay.press('id', 0, 0)
    expect(edits.at(-1)!.buttons.map(r => r[0]!.text)).toEqual(['☐ a', '☐ b', '☑ c', '✅ Done'])
    relay.press('id', 0, 'done')
    expect(finished).toEqual([{ id: 'id', answers: { 'Which features?': 'c' } }])
  })

  test('finishes only once every question is answered', async () => {
    await relay.start('id', [single, multi], ['1'])
    relay.press('id', 0, 0)
    expect(finished).toEqual([])
    relay.press('id', 1, 1)
    relay.press('id', 1, 'done')
    expect(finished[0]!.answers).toEqual({ 'Which db?': 'pg', 'Which features?': 'b' })
  })

  test('ignores presses on unknown, answered or out-of-range choices', async () => {
    await relay.start('id', [single, multi], ['1'])
    expect(relay.press('nope', 0, 0)).toBe('This question is no longer open.')
    expect(relay.press('id', 0, 9)).toBe('This choice is no longer available.')
    relay.press('id', 0, 0)
    expect(relay.press('id', 0, 1)).toBe('This question is no longer open.')
  })

  test('drop closes unanswered questions without finishing', async () => {
    await relay.start('id', [single], ['1'])
    relay.drop('id')
    expect(finished).toEqual([])
    expect(edits[0]!.text.endsWith('⌛ closed')).toBe(true)
    expect(relay.has('id')).toBe(false)
  })
})
