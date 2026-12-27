import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  PERMISSION_CALLBACK_RE,
  PermissionRelay,
  PromptWatch,
  clearPermissionRequest,
  decisionOutput,
  describePermission,
  describeTool,
  disablePermissionRelay,
  enablePermissionRelay,
  findSession,
  permissionRelayEnabled,
  permissionRequestIds,
  readPermissionAnswer,
  readPermissionRequest,
  redact,
  suggestionLabel,
  writePermissionAnswer,
  writePermissionRequest,
  type PermissionRequest,
  type PermissionSuggestion,
} from './permission.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'perm-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const ADD_DIR: PermissionSuggestion = { type: 'addDirectories', directories: ['/work/proj'], destination: 'session' }
const SET_ACCEPT: PermissionSuggestion = { type: 'setMode', mode: 'acceptEdits', destination: 'session' }
const SET_AUTO: PermissionSuggestion = { type: 'setMode', mode: 'auto', destination: 'session' }
const ADD_RULE: PermissionSuggestion = {
  type: 'addRules',
  rules: [{ toolName: 'Bash', ruleContent: 'git status:*' }],
  behavior: 'allow',
  destination: 'localSettings',
}

describe('suggestionLabel', () => {
  test('renders each suggestion type from its own content', () => {
    expect(suggestionLabel(ADD_DIR)).toBe('Yes, and always allow access to proj (this session)')
    expect(suggestionLabel(SET_ACCEPT)).toBe('Yes, and allow all edits (this session)')
    expect(suggestionLabel(SET_AUTO)).toBe('Yes, and switch to auto mode (this session)')
    expect(suggestionLabel(ADD_RULE)).toBe("Yes, and don't ask again for Bash(git status:*) (this project, local)")
  })

  test('never flattens a type it does not know', () => {
    expect(suggestionLabel({ type: 'somethingNew' })).toBe('Yes, and apply somethingNew change')
    expect(suggestionLabel({ type: 'setMode', mode: 'futureMode' })).toBe('Yes, and switch to futureMode mode')
    expect(suggestionLabel({ type: 'removeDirectories', directories: ['/a/b'], destination: 'userSettings' })).toBe(
      'Yes, and remove access to b (all projects)',
    )
  })
})

describe('describePermission', () => {
  const session = { name: 'orchestrator', status: 'waiting', kind: 'interactive' }

  test('offers exactly the remember options the prompt carries', () => {
    const none = describePermission({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' } }, session, 7)
    expect(none.remember).toEqual([])
    const some = describePermission(
      { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' }, permission_suggestions: [ADD_DIR, SET_AUTO] },
      session,
      7,
    )
    expect(some.remember).toEqual([
      'Yes, and always allow access to proj (this session)',
      'Yes, and switch to auto mode (this session)',
    ])
    expect(some.details).toContain('Remember options:\n1. Yes, and always allow access to proj')
  })

  test('tags the session by name, falls back to the id prefix, and marks subagents', () => {
    expect(describePermission({ session_id: 'abcdef123456', tool_name: 'Bash' }, session, 1).session).toBe('orchestrator')
    expect(describePermission({ session_id: 'abcdef123456', tool_name: 'Bash' }, undefined, 1).session).toBe('abcdef12')
    expect(describePermission({ session_id: 's', tool_name: 'Bash', agent_type: 'Explore' }, session, 1).agent).toBe('Explore')
  })
})

describe('decisionOutput', () => {
  test('allow, deny and remember produce the hook decision JSON', () => {
    const suggestions = [ADD_DIR, SET_AUTO]
    expect(JSON.parse(decisionOutput('allow', suggestions))).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    })
    expect(JSON.parse(decisionOutput('deny', suggestions)).hookSpecificOutput.decision).toEqual({
      behavior: 'deny',
      message: 'Denied from Telegram by the user',
    })
    expect(JSON.parse(decisionOutput(1, suggestions)).hookSpecificOutput.decision).toEqual({
      behavior: 'allow',
      updatedPermissions: [SET_AUTO],
    })
  })
})

describe('redact', () => {
  test('hides tokens, keys and credentials', () => {
    const cases = [
      '123456789:AAFakeFakeFakeFakeFakeFakeFakeFake',
      'sk-fakefakefakefakefake1234',
      'ghp_FAKEfakeFAKEfakeFAKEfake1234',
      'xoxb-1234567890-fakefake',
      'AKIAFAKEFAKEFAKEFAKE',
      'eyJfakefakefake.eyJfakefakefake.fakefakefake',
      'Bearer fakefakefakefake',
    ]
    for (const secret of cases) {
      expect(redact(`curl -H "x: ${secret}" https://example.com`)).not.toContain(secret)
    }
  })

  test('hides secret-looking assignments and flags but keeps the rest of the command', () => {
    expect(redact('API_TOKEN=abc123 SECRET_KEY="a b c" npm run build')).toBe('API_TOKEN=[hidden] SECRET_KEY=[hidden] npm run build')
    expect(redact('mycli --password hunter2 --verbose')).toBe('mycli --password [hidden] --verbose')
    expect(redact('git clone https://user:pw@host/repo.git')).toBe('git clone https://[credentials]@host/repo.git')
  })

  test('hides private key blocks, emails, phone numbers and long opaque strings', () => {
    expect(redact('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----')).toBe('[private key]')
    expect(redact('mail alice@example.com now')).toBe('mail [email] now')
    expect(redact('call +62 812 3456 7890 or 081234567890')).toBe('call [number] or [number]')
    expect(redact('hash 3f786850e387550fdab836ed7e6dc881de23001b')).toBe('hash [hidden]')
  })

  test('leaves ordinary commands, paths and dates alone', () => {
    const plain = 'git log --since 2026-10-05 -- /Users/dev/shop/docs/projects/app && bun test 118'
    expect(redact(plain)).toBe(plain)
  })
})

describe('describeTool', () => {
  test('Bash shows the redacted command', () => {
    expect(describeTool('Bash', { command: 'deploy TOKEN=abc123 now', description: 'Deploy' }).summary).toBe('$ deploy TOKEN=[hidden] now')
  })

  test('file writes show the path and never the content', () => {
    const d = describeTool('Write', { file_path: '/p/a.txt', content: 'top secret body' })
    expect(d.summary).toBe('/p/a.txt')
    expect(d.details).toContain('content: [15 chars not shown]')
    expect(d.details).not.toContain('top secret body')
  })

  test('other tools list argument names and sizes only, values only in details', () => {
    const d = describeTool('mcp__slack__send', { channel: 'C1', message: 'hello alice@example.com' })
    expect(d.summary).toBe('channel (2 chars), message (23 chars)')
    expect(d.details).toContain('message: hello [email]')
  })

  test('WebFetch drops the query string', () => {
    expect(describeTool('WebFetch', { url: 'https://a.test/p?key=fake' }).summary).toBe('https://a.test/p?…')
  })

  test('long commands are truncated', () => {
    expect(describeTool('Bash', { command: 'x'.repeat(2000) }).summary.length).toBeLessThanOrEqual(300)
  })
})

describe('findSession and PromptWatch', () => {
  test('finds a session by id and reads its name and status', () => {
    writeFileSync(join(dir, '1.json'), JSON.stringify({ sessionId: 'a', name: 'one', status: 'busy', kind: 'interactive' }))
    writeFileSync(join(dir, '2.json'), JSON.stringify({ sessionId: 'b', name: 'two', status: 'waiting', kind: 'interactive' }))
    writeFileSync(join(dir, '3.json.tmp'), 'not json')
    expect(findSession('b', dir)).toEqual({ name: 'two', status: 'waiting', kind: 'interactive' })
    expect(findSession('missing', dir)).toBeUndefined()
    expect(findSession('a', join(dir, 'nope'))).toBeUndefined()
  })

  test('resolved once the session leaves the waiting state', () => {
    const watch = new PromptWatch(10_000)
    const rec = (status: string) => ({ name: 'n', status, kind: 'interactive' })
    expect(watch.poll(rec('busy'), 100)).toBe('pending')
    expect(watch.poll(rec('waiting'), 600)).toBe('pending')
    expect(watch.poll(rec('waiting'), 1100)).toBe('pending')
    expect(watch.poll(rec('busy'), 1600)).toBe('resolved')
  })

  test('resolved after the grace period when no dialog ever showed', () => {
    const watch = new PromptWatch(10_000)
    expect(watch.poll({ name: 'n', status: 'busy', kind: 'interactive' }, 9_999)).toBe('pending')
    expect(watch.poll({ name: 'n', status: 'busy', kind: 'interactive' }, 10_000)).toBe('resolved')
  })

  test('headless sessions stay pending until answered', () => {
    const watch = new PromptWatch(10)
    expect(watch.poll(undefined, 60_000)).toBe('pending')
    expect(watch.poll({ name: 'n', status: 'busy', kind: 'sdk' }, 60_000)).toBe('pending')
  })
})

describe('request protocol', () => {
  const request: PermissionRequest = { pid: process.pid, session: 's', tool: 'Bash', summary: '$ ls', details: '$ ls', remember: ['Yes, and x'] }

  test('round-trips a request and an answer', () => {
    writePermissionRequest(dir, 'aaaaaaaa', request)
    expect(permissionRequestIds(dir)).toEqual(['aaaaaaaa'])
    expect(readPermissionRequest(dir, 'aaaaaaaa')).toEqual(request)
    expect(readPermissionAnswer(dir, 'aaaaaaaa')).toBeUndefined()
    writePermissionAnswer(dir, 'aaaaaaaa', 0)
    expect(readPermissionAnswer(dir, 'aaaaaaaa')).toBe(0)
    clearPermissionRequest(dir, 'aaaaaaaa')
    expect(permissionRequestIds(dir)).toEqual([])
    expect(readPermissionAnswer(dir, 'aaaaaaaa')).toBeUndefined()
  })

  test('the marker follows the live server pid only', () => {
    expect(permissionRelayEnabled(dir)).toBe(false)
    enablePermissionRelay(dir)
    expect(permissionRelayEnabled(dir)).toBe(true)
    disablePermissionRelay(dir, process.pid + 1)
    expect(permissionRelayEnabled(dir)).toBe(true)
    disablePermissionRelay(dir)
    expect(permissionRelayEnabled(dir)).toBe(false)
  })

  test('callback data parses allow, deny, more and a remember index', () => {
    expect(PERMISSION_CALLBACK_RE.exec('perm:0a1b2c3d:allow')?.[2]).toBe('allow')
    expect(PERMISSION_CALLBACK_RE.exec('perm:0a1b2c3d:2')?.[2]).toBe('2')
    expect(PERMISSION_CALLBACK_RE.exec('perm:zzzzz:allow')).toBeNull()
  })
})

describe('PermissionRelay', () => {
  type Call = [string, string, number, string?]
  function setup(chats: string[] = ['c1', 'c2']) {
    const calls: Call[] = []
    const texts: string[] = []
    const buttons: { text: string; data: string }[][][] = []
    let next = 100
    const make = () =>
      new PermissionRelay(dir, {
        chatIds: () => chats,
        send: async (chatId, text, b) => {
          texts.push(text)
          buttons.push(b)
          calls.push(['send', chatId, ++next])
          return next
        },
        edit: async (chatId, messageId, text) => {
          calls.push(['edit', chatId, messageId, text])
        },
        remove: async (chatId, messageId) => {
          calls.push(['remove', chatId, messageId])
        },
      })
    return { relay: make(), make, calls, texts, buttons }
  }
  const request = (extra: Partial<PermissionRequest> = {}): PermissionRequest => ({
    pid: process.pid,
    session: 'orchestrator',
    tool: 'Bash',
    summary: '$ ls',
    details: '$ ls\nfull',
    remember: ['Yes, and always allow access to proj (this session)', 'Yes, and switch to auto mode (this session)'],
    ...extra,
  })

  test('forwards once to every chat with buttons built from the prompt options', async () => {
    const { relay, calls, texts, buttons } = setup()
    writePermissionRequest(dir, 'aaaaaaaa', request())
    await relay.scan()
    await relay.scan()
    expect(calls.filter(c => c[0] === 'send')).toHaveLength(2)
    expect(texts[0]).toBe('🔐 orchestrator\nBash\n$ ls')
    expect(buttons[0].map(row => row.map(b => b.text))).toEqual([
      ['✅ Allow', '❌ Deny'],
      ['Yes, and always allow access to proj (this session)'],
      ['Yes, and switch to auto mode (this session)'],
      ['See more'],
    ])
    expect(buttons[0].flat().map(b => b.data)).toEqual([
      'perm:aaaaaaaa:allow',
      'perm:aaaaaaaa:deny',
      'perm:aaaaaaaa:0',
      'perm:aaaaaaaa:1',
      'perm:aaaaaaaa:more',
    ])
  })

  test('a prompt without suggestions gets only Allow, Deny and See more', async () => {
    const { relay, buttons } = setup(['c1'])
    writePermissionRequest(dir, 'bbbbbbbb', request({ remember: [] }))
    await relay.scan()
    expect(buttons[0].map(row => row.map(b => b.text))).toEqual([['✅ Allow', '❌ Deny'], ['See more']])
  })

  test('deletes the messages as soon as the request is gone, whichever way it was resolved', async () => {
    const { relay, calls } = setup()
    writePermissionRequest(dir, 'aaaaaaaa', request())
    await relay.scan()
    clearPermissionRequest(dir, 'aaaaaaaa')
    await relay.scan()
    expect(calls.filter(c => c[0] === 'remove')).toEqual([
      ['remove', 'c1', 101],
      ['remove', 'c2', 102],
    ])
    await relay.scan()
    expect(calls.filter(c => c[0] === 'remove')).toHaveLength(2)
  })

  test('a restarted server adopts forwarded requests instead of sending them again', async () => {
    const { relay, make, calls } = setup(['c1'])
    writePermissionRequest(dir, 'aaaaaaaa', request())
    await relay.scan()
    const restarted = make()
    await restarted.scan()
    expect(calls.filter(c => c[0] === 'send')).toHaveLength(1)
    clearPermissionRequest(dir, 'aaaaaaaa')
    await restarted.scan()
    expect(calls.filter(c => c[0] === 'remove')).toEqual([['remove', 'c1', 101]])
  })

  test('a request whose hook died is dropped and its messages deleted', async () => {
    const { relay, calls } = setup(['c1'])
    writePermissionRequest(dir, 'aaaaaaaa', request())
    await relay.scan()
    writePermissionRequest(dir, 'aaaaaaaa', request({ pid: 2 ** 22 + 12345 }))
    await relay.scan()
    expect(permissionRequestIds(dir)).toEqual([])
    expect(calls.filter(c => c[0] === 'remove')).toEqual([['remove', 'c1', 101]])
  })

  test('with no allowlisted chat the request is cleared so the hook falls back to the pane', async () => {
    const { relay, calls } = setup([])
    writePermissionRequest(dir, 'aaaaaaaa', request())
    await relay.scan()
    expect(permissionRequestIds(dir)).toEqual([])
    expect(calls).toEqual([])
  })

  test('a button press writes one answer and later presses report gone', async () => {
    const { relay } = setup()
    writePermissionRequest(dir, 'aaaaaaaa', request())
    expect(await relay.press('aaaaaaaa', 'allow')).toBe('answered')
    expect(readPermissionAnswer(dir, 'aaaaaaaa')).toBe('allow')
    expect(await relay.press('aaaaaaaa', 'deny')).toBe('gone')
    expect(readPermissionAnswer(dir, 'aaaaaaaa')).toBe('allow')
    expect(await relay.press('ffffffff', 'allow')).toBe('gone')
  })

  test('a remember index the prompt never offered is rejected', async () => {
    const { relay } = setup()
    writePermissionRequest(dir, 'aaaaaaaa', request())
    expect(await relay.press('aaaaaaaa', 5)).toBe('gone')
    expect(readPermissionAnswer(dir, 'aaaaaaaa')).toBeUndefined()
    expect(await relay.press('aaaaaaaa', 1)).toBe('answered')
  })

  test('See more shows the details with the same choices and no further See more', async () => {
    const { relay, calls } = setup(['c1'])
    writePermissionRequest(dir, 'aaaaaaaa', request())
    expect(await relay.expand('aaaaaaaa', 'c1', 55)).toBe(true)
    expect(calls).toEqual([['edit', 'c1', 55, '🔐 orchestrator\nBash\n$ ls\nfull']])
    expect(await relay.expand('ffffffff', 'c1', 55)).toBe(false)
  })
})

describe('permission hook', () => {
  const hookPath = join(import.meta.dir, 'hooks', 'permission.ts')
  const input = JSON.stringify({
    session_id: 'sess-1',
    tool_name: 'Bash',
    tool_input: { command: 'touch x TOKEN=abc123' },
    permission_suggestions: [ADD_DIR, SET_AUTO],
  })

  async function runHook(env: Record<string, string>) {
    const proc = Bun.spawn(['bun', hookPath], {
      stdin: new Blob([input]),
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, TELEGRAM_STATE_DIR: dir, ...env },
    })
    return proc
  }

  async function waitForRequest(): Promise<string> {
    for (let i = 0; i < 100; i++) {
      const [id] = permissionRequestIds(dir)
      if (id) return id
      await Bun.sleep(50)
    }
    throw new Error('hook never wrote a request')
  }

  test('does nothing, so the pane dialog works as usual, when the server is not running', async () => {
    const proc = await runHook({})
    expect(await new Response(proc.stdout).text()).toBe('')
    expect(await proc.exited).toBe(0)
    expect(permissionRequestIds(dir)).toEqual([])
  })

  test('writes a redacted request and prints the decision once the Telegram answer arrives', async () => {
    enablePermissionRelay(dir)
    const sessions = join(dir, 'sessions')
    mkdirSync(sessions)
    writeFileSync(join(sessions, '1.json'), JSON.stringify({ sessionId: 'sess-1', name: 'shop-desk', status: 'waiting', kind: 'interactive' }))
    const proc = await runHook({ CLAUDE_CONFIG_DIR: dir })
    const id = await waitForRequest()
    const written = readPermissionRequest(dir, id)!
    expect(written.session).toBe('shop-desk')
    expect(written.summary).toBe('$ touch x TOKEN=[hidden]')
    expect(written.remember).toHaveLength(2)
    expect(readFileSync(join(dir, 'perm', `${id}.request.json`), 'utf8')).not.toContain('abc123')
    writePermissionAnswer(dir, id, 1)
    const out = JSON.parse(await new Response(proc.stdout).text())
    expect(out.hookSpecificOutput.decision).toEqual({ behavior: 'allow', updatedPermissions: [SET_AUTO] })
    expect(await proc.exited).toBe(0)
    expect(permissionRequestIds(dir)).toEqual([])
  })

  test('withdraws silently when the prompt is answered in the pane', async () => {
    enablePermissionRelay(dir)
    const sessions = join(dir, 'sessions')
    mkdirSync(sessions)
    const record = join(sessions, '1.json')
    writeFileSync(record, JSON.stringify({ sessionId: 'sess-1', name: 'shop-desk', status: 'waiting', kind: 'interactive' }))
    const proc = await runHook({ CLAUDE_CONFIG_DIR: dir })
    await waitForRequest()
    await Bun.sleep(700)
    writeFileSync(record, JSON.stringify({ sessionId: 'sess-1', name: 'shop-desk', status: 'busy', kind: 'interactive' }))
    expect(await new Response(proc.stdout).text()).toBe('')
    expect(await proc.exited).toBe(0)
    expect(permissionRequestIds(dir)).toEqual([])
  })
})
