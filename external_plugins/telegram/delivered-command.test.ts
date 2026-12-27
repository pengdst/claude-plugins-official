import { describe, expect, test } from 'bun:test'
import { runDeliveredCommand, type SpawnFn } from './delivered-command.js'

const item = (id: string, userId: string) => ({
  text: 'private words',
  meta: { chat_id: 'c1', message_id: id, user: 'someone', user_id: userId, ts: '2026-01-05T10:00:00.000Z' },
  receivedAt: '2026-01-05T10:00:01.000Z',
})

function fakeSpawn() {
  const calls: { command: string; args: string[] }[] = []
  const spawn: SpawnFn = (command, args) => {
    calls.push({ command, args })
    return { on: () => undefined, unref: () => undefined }
  }
  return { calls, spawn }
}

const access = { allowFrom: ['42'], deliveredMessageCommand: ['record-message', '--id', '{message_id}'] }

describe('runDeliveredCommand', () => {
  test('one run per message of an allowed sender, given the message id only', () => {
    const { calls, spawn } = fakeSpawn()
    runDeliveredCommand([item('1', '42'), item('2', '42')], access, () => {}, spawn)
    expect(calls).toEqual([
      { command: 'record-message', args: ['--id', '1'] },
      { command: 'record-message', args: ['--id', '2'] },
    ])
  })

  test('nothing runs for a sender outside the allowlist', () => {
    const { calls, spawn } = fakeSpawn()
    runDeliveredCommand([item('1', '99')], access, () => {}, spawn)
    expect(calls).toEqual([])
  })

  test('nothing runs and nothing is logged when no command is set', () => {
    const { calls, spawn } = fakeSpawn()
    const lines: string[] = []
    runDeliveredCommand([item('1', '42')], { allowFrom: ['42'] }, l => lines.push(l), spawn)
    runDeliveredCommand([item('1', '42')], { allowFrom: ['42'], deliveredMessageCommand: [] }, l => lines.push(l), spawn)
    expect(calls).toEqual([])
    expect(lines).toEqual([])
  })

  test('a command that cannot start is logged and does not throw', () => {
    const lines: string[] = []
    const spawn: SpawnFn = () => {
      throw new Error('ENOENT')
    }
    expect(() => runDeliveredCommand([item('1', '42')], access, l => lines.push(l), spawn)).not.toThrow()
    expect(lines).toEqual(['telegram channel: deliveredMessageCommand: record-message failed to start: ENOENT\n'])
  })

  test('a non-zero exit is logged', () => {
    const lines: string[] = []
    const spawn: SpawnFn = () => ({
      on: (event, listener) => {
        if (event === 'exit') listener(2)
      },
      unref: () => undefined,
    })
    runDeliveredCommand([item('1', '42')], access, l => lines.push(l), spawn)
    expect(lines).toEqual(['telegram channel: deliveredMessageCommand: record-message exited with 2\n'])
  })
})
