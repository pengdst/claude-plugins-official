import { describe, expect, test } from 'bun:test'
import {
  MAX_RICH_BLOCKS,
  TRUNCATED_NOTE,
  editRich,
  looksLikeMarkdown,
  markdownToRichBlocks,
  parseInline,
  sendRich,
  splitRichMarkdown,
  toMarkdownV2Fallback,
  type RichApi,
} from './rich.js'

function fakeApi(failures: { rich?: boolean; markdownV2?: boolean; editRich?: boolean; editMarkdownV2?: boolean } = {}) {
  const calls: { method: string; args: unknown[] }[] = []
  let nextId = 100
  const api: RichApi = {
    raw: {
      async sendRichMessage(payload) {
        calls.push({ method: 'sendRichMessage', args: [payload] })
        if (failures.rich) throw Object.assign(new Error('Bad Request: secret text'), { error_code: 400, description: 'Bad Request: method not found' })
        return { message_id: nextId++ }
      },
      async editMessageText(payload) {
        calls.push({ method: 'raw.editMessageText', args: [payload] })
        if (failures.editRich) throw new Error('boom')
        return true
      },
    },
    async sendMessage(chatId, text, other) {
      calls.push({ method: 'sendMessage', args: [chatId, text, other] })
      if (failures.markdownV2 && other?.parse_mode === 'MarkdownV2') throw Object.assign(new Error('x'), { error_code: 400, description: "Bad Request: can't parse entities" })
      return { message_id: nextId++ }
    },
    async editMessageText(chatId, messageId, text, other) {
      calls.push({ method: 'editMessageText', args: [chatId, messageId, text, other] })
      if (failures.editMarkdownV2 && other?.parse_mode === 'MarkdownV2') throw new Error('parse')
      return true
    },
  }
  return { api, calls }
}

const TABLE = '| Name | Qty |\n|:--|--:|\n| **apple** | 3 |\n| pear |'

describe('markdownToRichBlocks', () => {
  test('table: header row, alignment, inline bold, ragged rows padded', () => {
    expect(markdownToRichBlocks(TABLE)).toEqual([
      {
        type: 'table',
        is_bordered: true,
        cells: [
          [
            { text: 'Name', is_header: true, align: 'left', valign: 'middle' },
            { text: 'Qty', is_header: true, align: 'right', valign: 'middle' },
          ],
          [
            { text: { type: 'bold', text: 'apple' }, align: 'left', valign: 'middle' },
            { text: '3', align: 'right', valign: 'middle' },
          ],
          [
            { text: 'pear', align: 'left', valign: 'middle' },
            { align: 'right', valign: 'middle' },
          ],
        ],
      },
    ])
  })

  test('table with centered column and no alignment', () => {
    const [table] = markdownToRichBlocks('| a | b |\n|:-:|---|\n| 1 | 2 |')
    expect(table).toMatchObject({ cells: [[{ align: 'center' }, { align: 'left' }], [{ align: 'center' }, { align: 'left' }]] })
  })

  test('every table cell carries align and valign', () => {
    const [table] = markdownToRichBlocks('| a | b | c |\n|---|:-:|--:|\n| 1 |\n| 2 | 3 | 4 |') as any[]
    for (const cell of table.cells.flat()) {
      expect(['left', 'center', 'right']).toContain(cell.align)
      expect(cell.valign).toBe('middle')
    }
    expect(table.cells[1][1]).toEqual({ align: 'center', valign: 'middle' })
  })

  test('headings carry their size', () => {
    const blocks = markdownToRichBlocks('# one\n\n### three\n\n###### six')
    expect(blocks.map(block => (block as any).size)).toEqual([1, 3, 6])
    expect(blocks[1]).toEqual({ type: 'heading', text: 'three', size: 3 })
  })

  test('nested lists and task items', () => {
    expect(markdownToRichBlocks('- one\n  - nested\n- [ ] todo\n- [x] done')).toEqual([
      {
        type: 'list',
        items: [
          { blocks: [{ type: 'paragraph', text: 'one' }, { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: 'nested' }] }] }] },
          { blocks: [{ type: 'paragraph', text: 'todo' }], has_checkbox: true, },
          { blocks: [{ type: 'paragraph', text: 'done' }], has_checkbox: true, is_checked: true },
        ],
      },
    ])
  })

  test('ordered lists number their items', () => {
    expect(markdownToRichBlocks('1. a\n2. b')).toEqual([
      {
        type: 'list',
        items: [
          { type: '1', value: 1, blocks: [{ type: 'paragraph', text: 'a' }] },
          { type: '1', value: 2, blocks: [{ type: 'paragraph', text: 'b' }] },
        ],
      },
    ])
  })

  test('ordered items serialise to type, value and blocks only', () => {
    const [list] = markdownToRichBlocks('3. a\n4) b') as any[]
    expect(list.items).toEqual([
      { type: '1', value: 3, blocks: [{ type: 'paragraph', text: 'a' }] },
      { type: '1', value: 4, blocks: [{ type: 'paragraph', text: 'b' }] },
    ])
  })

  test('unordered items carry only blocks and task flags', () => {
    const [list] = markdownToRichBlocks('- a\n- [x] b') as any[]
    expect(list.items).toEqual([
      { blocks: [{ type: 'paragraph', text: 'a' }] },
      { blocks: [{ type: 'paragraph', text: 'b' }], has_checkbox: true, is_checked: true },
    ])
  })

  test('ordered inside unordered and unordered inside ordered', () => {
    const [outer, second] = markdownToRichBlocks('- bullet\n  1. one\n  2. two\n\n1. first\n   - nested') as any[]
    expect(outer.items[0].blocks[1].items.map((item: any) => [item.type, item.value])).toEqual([['1', 1], ['1', 2]])
    expect(outer.items[0].type).toBeUndefined()
    expect(second.items[0]).toMatchObject({ type: '1', value: 1 })
    expect(second.items[0].blocks[1].items[0]).toEqual({ blocks: [{ type: 'paragraph', text: 'nested' }] })
  })

  test('no emitted list item has a label key', () => {
    const blocks = markdownToRichBlocks('1. a\n2. b\n   - c\n\n- d\n  1. e\n\n> - q\n\n<details><summary>s</summary>\n\n3. f\n\n</details>')
    const keys: string[] = []
    const walk = (value: unknown) => {
      if (Array.isArray(value)) return value.forEach(walk)
      if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
          keys.push(key)
          walk(inner)
        }
      }
    }
    walk(JSON.parse(JSON.stringify(blocks)))
    expect(keys).not.toContain('label')
    expect(keys).toContain('value')
  })

  test('code fence keeps its language and content verbatim', () => {
    expect(markdownToRichBlocks('```go\nfmt.Println("**x**")\n```')).toEqual([{ type: 'pre', text: 'fmt.Println("**x**")', language: 'go' }])
    expect(markdownToRichBlocks('```\nplain')).toEqual([{ type: 'pre', text: 'plain' }])
  })

  test('details body is parsed recursively', () => {
    expect(markdownToRichBlocks('<details><summary>More</summary>\n\n## Inner\n\n- a\n\n</details>\n\nafter')).toEqual([
      {
        type: 'details',
        summary: 'More',
        blocks: [
          { type: 'heading', text: 'Inner', size: 2 },
          { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: 'a' }] }] },
        ],
      },
      { type: 'paragraph', text: 'after' },
    ])
  })

  test('nested details close at the matching tag', () => {
    const [outer] = markdownToRichBlocks('<details><summary>A</summary>\n<details><summary>B</summary>\nx\n</details>\n</details>')
    expect((outer as any).blocks[0]).toMatchObject({ type: 'details', summary: 'B' })
  })

  test('blockquote joins consecutive lines and divider is a block', () => {
    expect(markdownToRichBlocks('> a\n> b\n\n---')).toEqual([
      { type: 'blockquote', blocks: [{ type: 'paragraph', text: 'a\nb' }] },
      { type: 'divider' },
    ])
  })

  test('paragraph lines are joined with a newline', () => {
    expect(markdownToRichBlocks('one\ntwo\n\nthree')).toEqual([
      { type: 'paragraph', text: 'one\ntwo' },
      { type: 'paragraph', text: 'three' },
    ])
  })

  test('a table with more than 20 columns degrades to pre', () => {
    const cols = Array.from({ length: 21 }, (_, i) => `c${i}`)
    const source = `| ${cols.join(' | ')} |\n|${cols.map(() => '---').join('|')}|\n| ${cols.join(' | ')} |`
    expect(markdownToRichBlocks(source)).toEqual([{ type: 'pre', text: source }])
  })

  test('block count over the limit is truncated with a note', () => {
    const blocks = markdownToRichBlocks(Array.from({ length: 600 }, (_, i) => `p${i}`).join('\n\n'))
    expect(blocks).toHaveLength(MAX_RICH_BLOCKS)
    expect(blocks[blocks.length - 1]).toEqual({ type: 'paragraph', text: TRUNCATED_NOTE })
    expect(blocks[MAX_RICH_BLOCKS - 2]).toEqual({ type: 'paragraph', text: `p${MAX_RICH_BLOCKS - 2}` })
  })

  test('text over the character limit is truncated', () => {
    const blocks = markdownToRichBlocks(`${'a'.repeat(20000)}\n\n${'b'.repeat(20000)}`)
    expect(blocks).toHaveLength(2)
    expect(blocks[1]).toEqual({ type: 'paragraph', text: TRUNCATED_NOTE })
  })

  test('list items count toward the character limit', () => {
    const source = Array.from({ length: 4 }, () => `1. ${'x'.repeat(9000)}`).join('\n\nbreak\n\n')
    const blocks = markdownToRichBlocks(source) as any[]
    expect(blocks.filter(block => block.type === 'list')).toHaveLength(3)
    expect(blocks[blocks.length - 1]).toEqual({ type: 'paragraph', text: TRUNCATED_NOTE })
  })

  test('unrecognised input stays plain text and never throws', () => {
    expect(markdownToRichBlocks('| not a table\n<details broken')).toEqual([{ type: 'paragraph', text: '| not a table\n<details broken' }])
    expect(markdownToRichBlocks('')).toEqual([])
    expect(() => markdownToRichBlocks('*'.repeat(5000) + '_'.repeat(5000))).not.toThrow()
  })
})

describe('parseInline', () => {
  test('styles', () => {
    expect(parseInline('a **b** *c* _d_ ~~e~~ `f` ||g||')).toEqual([
      'a ',
      { type: 'bold', text: 'b' },
      ' ',
      { type: 'italic', text: 'c' },
      ' ',
      { type: 'italic', text: 'd' },
      ' ',
      { type: 'strikethrough', text: 'e' },
      ' ',
      { type: 'code', text: 'f' },
      ' ',
      { type: 'spoiler', text: 'g' },
    ])
  })

  test('backslash escapes and snake_case stay literal', () => {
    expect(parseInline('\\*not italic\\* snake_case_name 2 * 3')).toBe('*not italic* snake_case_name 2 * 3')
  })

  test('code is not parsed inside', () => {
    expect(parseInline('`**x**`')).toEqual({ type: 'code', text: '**x**' })
  })

  test('http, https and tg links become url nodes', () => {
    expect(parseInline('[a](https://x.io/p?q=1)')).toEqual({ type: 'url', text: 'a', url: 'https://x.io/p?q=1' })
    expect(parseInline('[a](tg://user?id=1)')).toEqual({ type: 'url', text: 'a', url: 'tg://user?id=1' })
  })

  test('a javascript: link becomes plain text', () => {
    expect(JSON.stringify(parseInline('[click](javascript:alert)'))).not.toContain('url')
    expect(parseInline('[click](javascript:alert)')).toBe('click')
  })

  test('nested styles inside bold', () => {
    expect(parseInline('**a *b* c**')).toEqual({ type: 'bold', text: ['a ', { type: 'italic', text: 'b' }, ' c'] })
  })
})

describe('splitRichMarkdown', () => {
  test('keeps a table, a code fence and a details block whole', () => {
    const fence = '```\n' + 'x\n\ny\n'.repeat(3) + '```'
    const details = '<details><summary>S</summary>\n\na\n\nb\n\n</details>'
    const parts = splitRichMarkdown(['intro', TABLE, fence, details, 'outro'].join('\n\n'), 40, 400)
    expect(parts.some(part => part.includes(TABLE))).toBe(true)
    expect(parts.some(part => part.includes(fence))).toBe(true)
    expect(parts.some(part => part.includes(details))).toBe(true)
    expect(parts.length).toBeGreaterThan(1)
  })

  test('splits by block count', () => {
    const source = Array.from({ length: 10 }, (_, i) => `p${i}`).join('\n\n')
    expect(splitRichMarkdown(source, 30000, 4).map(part => part.split('\n\n').length)).toEqual([4, 4, 2])
  })

  test('short text is one part and each part converts to the same blocks', () => {
    expect(splitRichMarkdown(TABLE)).toEqual([TABLE])
    const source = Array.from({ length: 50 }, (_, i) => `p${i}`).join('\n\n')
    const parts = splitRichMarkdown(source, 30000, 10)
    expect(parts.flatMap(markdownToRichBlocks)).toEqual(markdownToRichBlocks(source))
  })
})

describe('toMarkdownV2Fallback', () => {
  test('escapes special characters', () => {
    expect(toMarkdownV2Fallback('a_b (c) 1.5 - d! #tag')).toBe('a\\_b \\(c\\) 1\\.5 \\- d\\! \\#tag')
  })

  test('renders styles, links and headings', () => {
    expect(toMarkdownV2Fallback('# Title.\n\n**b** _i_ ~~s~~ `c` [l](https://x.io/a_b)')).toBe(
      '*Title\\.*\n\n*b* _i_ ~s~ `c` [l](https://x.io/a_b)',
    )
  })

  test('puts a table in a monospace block with aligned columns', () => {
    expect(toMarkdownV2Fallback(TABLE)).toBe('```\nName  | Qty\n------+----\napple |   3\npear  |\n```')
  })

  test('escapes backticks and backslashes inside code blocks', () => {
    expect(toMarkdownV2Fallback('```sh\necho `x` \\n\n```')).toBe('```sh\necho \\`x\\` \\\\n\n```')
  })

  test('renders lists, task items, quotes and details', () => {
    expect(toMarkdownV2Fallback('- a\n  - b\n- [x] c\n\n> q\n\n<details><summary>S</summary>\n\nbody\n\n</details>')).toBe(
      '• a\n  • b\n☑ c\n\n>q\n\n*S*\n\nbody',
    )
  })

  test('prints ordered markers and bullets', () => {
    expect(toMarkdownV2Fallback('3. a\n4. b\n   - c\n\n- d\n  1. e')).toBe('3\\. a\n4\\. b\n  • c\n\n• d\n  1\\. e')
  })
})

describe('sendRich', () => {
  const log = () => {
    const lines: string[] = []
    return { lines, write: (line: string) => void lines.push(line) }
  }

  test('sends blocks with reply parameters, markup and thread', async () => {
    const { api, calls } = fakeApi()
    const logger = log()
    const markup = { inline_keyboard: [] }
    const ids = await sendRich(api, '42', TABLE, { replyTo: 7, replyMarkup: markup, threadId: 9 }, logger.write)
    expect(ids).toEqual([100])
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('sendRichMessage')
    expect(calls[0].args[0]).toEqual({
      chat_id: '42',
      rich_message: { blocks: markdownToRichBlocks(TABLE) },
      reply_parameters: { message_id: 7 },
      reply_markup: markup,
      message_thread_id: 9,
    })
    expect(logger.lines).toEqual([])
  })

  test('falls back to MarkdownV2 when the rich call throws, logging only code and description', async () => {
    const { api, calls } = fakeApi({ rich: true })
    const logger = log()
    const ids = await sendRich(api, '42', 'secret table\n\n' + TABLE, { replyTo: 7 }, logger.write)
    expect(ids).toEqual([100])
    expect(calls.map(call => call.method)).toEqual(['sendRichMessage', 'sendMessage'])
    expect(calls[1].args[1]).toBe(toMarkdownV2Fallback('secret table\n\n' + TABLE))
    expect(calls[1].args[2]).toEqual({ reply_parameters: { message_id: 7 }, parse_mode: 'MarkdownV2' })
    expect(logger.lines).toEqual(['telegram channel: rich send failed (400 Bad Request: method not found), resending as MarkdownV2\n'])
    expect(logger.lines.join('')).not.toContain('secret')
  })

  test('falls back to plain text when MarkdownV2 throws too', async () => {
    const { api, calls } = fakeApi({ rich: true, markdownV2: true })
    const logger = log()
    const ids = await sendRich(api, '42', 'hello *world*', { replyTo: 7 }, logger.write)
    expect(ids).toEqual([100])
    expect(calls.map(call => call.method)).toEqual(['sendRichMessage', 'sendMessage', 'sendMessage'])
    expect(calls[2].args).toEqual(['42', 'hello *world*', { reply_parameters: { message_id: 7 } }])
    expect(logger.lines).toHaveLength(2)
    expect(logger.lines[1]).toContain("400 Bad Request: can't parse entities")
  })

  test('the fallback splits long text under 4096 and puts the markup on the last message', async () => {
    const { api, calls } = fakeApi({ rich: true })
    const markup = { inline_keyboard: [] }
    const long = Array.from({ length: 6 }, (_, i) => `${i}${'x'.repeat(1500)}`).join('\n\n')
    const ids = await sendRich(api, '42', long, { replyMarkup: markup }, () => {})
    const sends = calls.filter(call => call.method === 'sendMessage')
    expect(ids).toHaveLength(sends.length)
    expect(sends.length).toBeGreaterThan(1)
    for (const send of sends) expect((send.args[1] as string).length).toBeLessThanOrEqual(4096)
    expect((sends[sends.length - 1].args[2] as any).reply_markup).toBe(markup)
    expect((sends[0].args[2] as any).reply_markup).toBeUndefined()
  })

  test('throws when plain text fails as well', async () => {
    const { api } = fakeApi({ rich: true })
    api.sendMessage = async () => {
      throw new Error('down')
    }
    await expect(sendRich(api, '42', 'x', {}, () => {})).rejects.toThrow('down')
  })
})

describe('editRich', () => {
  test('edits with rich_message blocks', async () => {
    const { api, calls } = fakeApi()
    expect(await editRich(api, '42', 5, TABLE, () => {})).toBe(5)
    expect(calls).toEqual([
      { method: 'raw.editMessageText', args: [{ chat_id: '42', message_id: 5, rich_message: { blocks: markdownToRichBlocks(TABLE) } }] },
    ])
  })

  test('falls back to MarkdownV2 and then plain text', async () => {
    const first = fakeApi({ editRich: true })
    const lines: string[] = []
    await editRich(first.api, '42', 5, 'a_b', line => void lines.push(line))
    expect(first.calls.map(call => call.method)).toEqual(['raw.editMessageText', 'editMessageText'])
    expect(first.calls[1].args).toEqual(['42', 5, 'a\\_b', { parse_mode: 'MarkdownV2' }])
    expect(lines).toHaveLength(1)

    const second = fakeApi({ editRich: true, editMarkdownV2: true })
    await editRich(second.api, '42', 5, 'a_b', () => {})
    expect(second.calls.map(call => call.method)).toEqual(['raw.editMessageText', 'editMessageText', 'editMessageText'])
    expect(second.calls[2].args).toEqual(['42', 5, 'a_b'])
  })
})

describe('looksLikeMarkdown', () => {
  test('detects each marker', () => {
    expect(looksLikeMarkdown('this is **bold** text')).toBe(true)
    expect(looksLikeMarkdown('| a | b |\n|---|---|\n| 1 | 2 |')).toBe(true)
    expect(looksLikeMarkdown('## Title')).toBe(true)
    expect(looksLikeMarkdown('###### Deep')).toBe(true)
    expect(looksLikeMarkdown('```\ncode\n```')).toBe(true)
    expect(looksLikeMarkdown('run `bun test` now')).toBe(true)
  })

  test('keeps plain sentences as text', () => {
    expect(looksLikeMarkdown('Total is 3 * 4 = 12')).toBe(false)
    expect(looksLikeMarkdown('choose a | b')).toBe(false)
    expect(looksLikeMarkdown('#hashtag and #### nospace')).toBe(false)
    expect(looksLikeMarkdown('one **unclosed bold')).toBe(false)
    expect(looksLikeMarkdown('hello')).toBe(false)
  })

  test('a list alone stays text, with another marker it is markdown', () => {
    expect(looksLikeMarkdown('- one\n- two\n1. three')).toBe(false)
    expect(looksLikeMarkdown('- one\n- **two**')).toBe(true)
  })
})
