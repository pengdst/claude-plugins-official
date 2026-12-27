export type RichText =
  | string
  | RichText[]
  | { type: 'bold' | 'italic' | 'strikethrough' | 'spoiler' | 'code'; text: RichText }
  | { type: 'url'; text: RichText; url: string }

export type RichCell = {
  text?: RichText
  is_header?: true
  align: 'left' | 'center' | 'right'
  valign: 'middle'
}

export type RichListItem = {
  blocks: InputRichBlock[]
  has_checkbox?: true
  is_checked?: true
  type?: '1'
  value?: number
}

export type InputRichBlock =
  | { type: 'paragraph'; text: RichText }
  | { type: 'heading'; text: RichText; size: number }
  | { type: 'pre'; text: string; language?: string }
  | { type: 'divider' }
  | { type: 'list'; items: RichListItem[] }
  | { type: 'blockquote'; blocks: InputRichBlock[] }
  | { type: 'table'; cells: RichCell[][]; is_bordered?: boolean; caption?: RichText }
  | { type: 'details'; summary: RichText; blocks: InputRichBlock[]; is_open?: boolean }
  | { type: 'footer'; text: RichText }

export const MAX_RICH_CHARS = 32768
export const MAX_RICH_BLOCKS = 500
export const MAX_TABLE_COLUMNS = 20
export const TRUNCATED_NOTE = '… (truncated)'
const CHUNK_CHARS = 30000
const CHUNK_BLOCKS = 400
const MAX_NESTING = 12
const MARKDOWN_V2_LIMIT = 4096
const ESCAPABLE = /[!-\/:-@\[-`{-~]/
const SAFE_URL = /^(https?|tg):\/\/\S+$/i
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/y
const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*$/
const DIVIDER = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/
const LIST_LINE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TASK = /^\[( |x|X)\]\s+(.*)$/
const DETAILS_OPEN = /^\s*<details(\s+open)?\s*>/i
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

type Entry = { raw: string; blocks: InputRichBlock[] }

function isAlphanumeric(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char)
}

function findClosing(text: string, marker: string, from: number): number {
  for (let k = from; k < text.length; k++) {
    if (text[k] === '\\') {
      k++
      continue
    }
    if (text[k] === '`') {
      const end = text.indexOf('`', k + 1)
      if (end > 0) k = end
      continue
    }
    if (!text.startsWith(marker, k)) continue
    if (marker.length === 1 && text[k + 1] === marker) {
      k++
      continue
    }
    if (marker === '_' && isAlphanumeric(text[k + 1])) continue
    return k
  }
  return -1
}

const EMPHASIS: [string, 'bold' | 'italic' | 'strikethrough' | 'spoiler'][] = [
  ['**', 'bold'],
  ['~~', 'strikethrough'],
  ['||', 'spoiler'],
  ['*', 'italic'],
  ['_', 'italic'],
]

/** parseInline converts inline markdown (bold, italic, strike, code, links, spoiler, backslash escapes) to RichText. */
export function parseInline(source: string): RichText {
  const parts: RichText[] = []
  let text = ''
  const flush = () => {
    if (text) parts.push(text)
    text = ''
  }
  let i = 0
  outer: while (i < source.length) {
    const char = source[i]
    if (char === '\\' && i + 1 < source.length && ESCAPABLE.test(source[i + 1])) {
      text += source[i + 1]
      i += 2
      continue
    }
    if (char === '`') {
      const end = source.indexOf('`', i + 1)
      if (end > i + 1) {
        flush()
        parts.push({ type: 'code', text: source.slice(i + 1, end) })
        i = end + 1
        continue
      }
    }
    if (char === '[') {
      LINK.lastIndex = i
      const match = LINK.exec(source)
      if (match) {
        flush()
        const label = parseInline(match[1])
        parts.push(SAFE_URL.test(match[2]) ? { type: 'url', text: label, url: match[2] } : label)
        i += match[0].length
        continue
      }
    }
    for (const [marker, type] of EMPHASIS) {
      if (!source.startsWith(marker, i)) continue
      if (marker === '_' && isAlphanumeric(source[i - 1])) continue
      const end = findClosing(source, marker, i + marker.length)
      if (end < 0) continue
      const inner = source.slice(i + marker.length, end)
      if (!inner || /^\s|\s$/.test(inner)) continue
      flush()
      parts.push({ type, text: parseInline(inner) })
      i = end + marker.length
      continue outer
    }
    text += char
    i++
  }
  flush()
  if (parts.length === 0) return ''
  return parts.length === 1 ? parts[0] : parts
}

function splitRow(line: string): string[] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  const cells: string[] = []
  let cell = ''
  for (let k = 0; k < row.length; k++) {
    if (row[k] === '\\' && row[k + 1] === '|') {
      cell += '\\|'
      k++
    } else if (row[k] === '|') {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += row[k]
    }
  }
  cells.push(cell.trim())
  return cells
}

function isTableStart(lines: string[], i: number): boolean {
  const header = lines[i]
  const delimiter = lines[i + 1]
  if (header === undefined || delimiter === undefined) return false
  if (!header.includes('|') || !delimiter.includes('|') || !DELIMITER_ROW.test(delimiter)) return false
  return splitRow(header).length === splitRow(delimiter).length
}

function isBlockStart(lines: string[], i: number): boolean {
  const line = lines[i]
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    DIVIDER.test(line) ||
    /^\s*>/.test(line) ||
    DETAILS_OPEN.test(line) ||
    LIST_LINE.test(line) ||
    isTableStart(lines, i)
  )
}

function cellText(text: string): { text?: RichText } {
  return text ? { text: parseInline(text) } : {}
}

function parseTable(lines: string[], start: number): { block: InputRichBlock; next: number } {
  const header = splitRow(lines[start])
  const aligns = splitRow(lines[start + 1]).map((cell): RichCell['align'] =>
    cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : 'left',
  )
  let next = start + 2
  const body: string[][] = []
  while (next < lines.length && lines[next].trim() && lines[next].includes('|')) body.push(splitRow(lines[next++]))
  const columns = Math.max(header.length, ...body.map(row => row.length))
  if (columns > MAX_TABLE_COLUMNS) {
    return { block: { type: 'pre', text: lines.slice(start, next).join('\n') }, next }
  }
  const placement = (column: number) => ({ align: aligns[column] ?? 'left', valign: 'middle' as const })
  const pad = (row: string[]) => Array.from({ length: columns }, (_, column) => row[column] ?? '')
  const cells: RichCell[][] = [
    pad(header).map((text, column) => ({ ...cellText(text), is_header: true as const, ...placement(column) })),
    ...body.map(row => pad(row).map((text, column) => ({ ...cellText(text), ...placement(column) }))),
  ]
  return { block: { type: 'table', cells, is_bordered: true }, next }
}

type ListLine = { indent: number; ordered: boolean; number: number; text: string }

function parseListLine(line: string): ListLine | undefined {
  const match = LIST_LINE.exec(line.replace(/\t/g, '    '))
  if (!match) return undefined
  const ordered = /\d/.test(match[2])
  return { indent: match[1].length, ordered, number: ordered ? parseInt(match[2], 10) : 0, text: match[3] }
}

function listMarker(item: RichListItem): string {
  return item.value === undefined ? '•' : `${item.value}.`
}

function listItem(line: ListLine, value: number | undefined, children: ListLine[], depth: number): RichListItem {
  const task = TASK.exec(line.text)
  const item: RichListItem = {
    blocks: [{ type: 'paragraph', text: parseInline(task ? task[2] : line.text) }],
  }
  if (task) {
    item.has_checkbox = true
    if (task[1] !== ' ') item.is_checked = true
  }
  if (value !== undefined) {
    item.type = '1'
    item.value = value
  }
  if (children.length) item.blocks.push(...listBlocks(children, depth + 1))
  return item
}

function listBlocks(lines: ListLine[], depth: number): InputRichBlock[] {
  const base = Math.min(...lines.map(line => line.indent))
  const groups: { ordered: boolean; entries: { line: ListLine; children: ListLine[] }[] }[] = []
  for (const line of lines) {
    const group = groups[groups.length - 1]
    const last = group?.entries[group.entries.length - 1]
    if (last && line.indent >= base + 2 && depth < MAX_NESTING) {
      last.children.push(line)
      continue
    }
    if (!group || group.ordered !== line.ordered) groups.push({ ordered: line.ordered, entries: [] })
    groups[groups.length - 1].entries.push({ line, children: [] })
  }
  return groups.map(group => ({
    type: 'list' as const,
    items: group.entries.map((entry, index) =>
      listItem(entry.line, group.ordered ? group.entries[0].line.number + index : undefined, entry.children, depth),
    ),
  }))
}

function parseDetails(lines: string[], start: number, depth: number): { entry: Entry; next: number } {
  const text = lines.slice(start).join('\n')
  const open = DETAILS_OPEN.exec(text)!
  let position = open[0].length
  const summary = /^\s*<summary>([\s\S]*?)<\/summary>/i.exec(text.slice(position))
  position += summary?.[0].length ?? 0
  const tags = /<details(?:\s+open)?\s*>|<\/details>/gi
  tags.lastIndex = position
  let level = 1
  let bodyEnd = text.length
  let consumedEnd = text.length
  for (let tag = tags.exec(text); tag; tag = tags.exec(text)) {
    level += tag[0].startsWith('</') ? -1 : 1
    if (level === 0) {
      bodyEnd = tag.index
      consumedEnd = tag.index + tag[0].length
      break
    }
  }
  const consumed = text.slice(0, consumedEnd).split('\n').length
  const body = text.slice(position, bodyEnd).split('\n')
  const blocks = depth < MAX_NESTING ? scan(body, depth + 1).flatMap(entry => entry.blocks) : plainParagraphs(body)
  const block: InputRichBlock = {
    type: 'details',
    summary: parseInline((summary?.[1] ?? 'Details').replace(/\s*\n\s*/g, ' ').trim() || 'Details'),
    blocks,
    ...(open[1] ? { is_open: true } : {}),
  }
  return { entry: { raw: lines.slice(start, start + consumed).join('\n'), blocks: [block] }, next: start + consumed }
}

function plainParagraphs(lines: string[]): InputRichBlock[] {
  const text = lines.join('\n').trim()
  return text ? [{ type: 'paragraph', text }] : []
}

function closesFence(line: string, opening: string): boolean {
  const closing = line.trim()
  return closing.length >= opening.length && closing === opening[0].repeat(closing.length)
}

function scan(lines: string[], depth: number): Entry[] {
  const entries: Entry[] = []
  const add = (start: number, end: number, ...blocks: InputRichBlock[]) =>
    entries.push({ raw: lines.slice(start, end).join('\n'), blocks })
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const fence = FENCE.exec(line)
    if (fence) {
      let end = i + 1
      const body: string[] = []
      while (end < lines.length && !closesFence(lines[end], fence[1])) body.push(lines[end++])
      const next = Math.min(end + 1, lines.length)
      add(i, next, { type: 'pre', text: body.join('\n'), ...(fence[2] ? { language: fence[2] } : {}) })
      i = next
      continue
    }
    if (DETAILS_OPEN.test(line)) {
      const { entry, next } = parseDetails(lines, i, depth)
      entries.push(entry)
      i = next
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      add(i, i + 1, { type: 'heading', text: parseInline(heading[2]), size: heading[1].length })
      i++
      continue
    }
    if (DIVIDER.test(line)) {
      add(i, i + 1, { type: 'divider' })
      i++
      continue
    }
    if (isTableStart(lines, i)) {
      const { block, next } = parseTable(lines, i)
      add(i, next, block)
      i = next
      continue
    }
    if (/^\s*>/.test(line)) {
      let end = i
      const inner: string[] = []
      while (end < lines.length && /^\s*>/.test(lines[end])) inner.push(lines[end++].replace(/^\s*> ?/, ''))
      const blocks = depth < MAX_NESTING ? scan(inner, depth + 1).flatMap(entry => entry.blocks) : plainParagraphs(inner)
      add(i, end, { type: 'blockquote', blocks })
      i = end
      continue
    }
    if (LIST_LINE.test(line)) {
      let end = i
      const items: ListLine[] = []
      while (end < lines.length) {
        const item = parseListLine(lines[end])
        if (!item || DIVIDER.test(lines[end])) break
        items.push(item)
        end++
      }
      add(i, end, ...listBlocks(items, depth))
      i = end
      continue
    }
    let end = i + 1
    while (end < lines.length && lines[end].trim() && !isBlockStart(lines, end)) end++
    add(i, end, { type: 'paragraph', text: parseInline(lines.slice(i, end).join('\n')) })
    i = end
  }
  return entries
}

function splitLines(markdown: string): string[] {
  return markdown.replace(/\r\n?/g, '\n').split('\n')
}

function safeScan(markdown: string): Entry[] {
  try {
    return scan(splitLines(markdown), 0)
  } catch {
    return [{ raw: markdown, blocks: [{ type: 'paragraph', text: markdown }] }]
  }
}

function textLength(text: RichText): number {
  if (typeof text === 'string') return text.length
  if (Array.isArray(text)) return text.reduce((sum, part) => sum + textLength(part), 0)
  return textLength(text.text)
}

function countBlocks(block: InputRichBlock): number {
  switch (block.type) {
    case 'list':
      return 1 + block.items.reduce((sum, item) => sum + item.blocks.reduce((inner, child) => inner + countBlocks(child), 0), 0)
    case 'blockquote':
    case 'details':
      return 1 + block.blocks.reduce((sum, child) => sum + countBlocks(child), 0)
    default:
      return 1
  }
}

function countChars(block: InputRichBlock): number {
  switch (block.type) {
    case 'paragraph':
    case 'footer':
      return textLength(block.text)
    case 'heading':
      return textLength(block.text)
    case 'pre':
      return block.text.length
    case 'divider':
      return 0
    case 'list':
      return block.items.reduce(
        (sum, item) => sum + listMarker(item).length + item.blocks.reduce((inner, child) => inner + countChars(child), 0),
        0,
      )
    case 'blockquote':
      return block.blocks.reduce((sum, child) => sum + countChars(child), 0)
    case 'table':
      return block.cells.reduce((sum, row) => sum + row.reduce((inner, cell) => inner + textLength(cell.text ?? ''), 0), 0)
    case 'details':
      return textLength(block.summary) + block.blocks.reduce((sum, child) => sum + countChars(child), 0)
  }
}

function enforceLimits(blocks: InputRichBlock[]): InputRichBlock[] {
  const kept: InputRichBlock[] = []
  let blocksLeft = MAX_RICH_BLOCKS - 1
  let charsLeft = MAX_RICH_CHARS - TRUNCATED_NOTE.length
  for (const block of blocks) {
    const blockCount = countBlocks(block)
    const charCount = countChars(block)
    if (blockCount <= blocksLeft && charCount <= charsLeft) {
      kept.push(block)
      blocksLeft -= blockCount
      charsLeft -= charCount
      continue
    }
    if (block.type === 'pre' && blocksLeft >= 1 && charsLeft > 0) kept.push({ ...block, text: block.text.slice(0, charsLeft) })
    kept.push({ type: 'paragraph', text: TRUNCATED_NOTE })
    return kept
  }
  return kept
}

/** markdownToRichBlocks converts markdown (tables, headings, lists, code, details, quotes, inline styles) to Bot API rich blocks within the rich message limits. It never throws. */
export function markdownToRichBlocks(markdown: string): InputRichBlock[] {
  return enforceLimits(safeScan(markdown).flatMap(entry => entry.blocks))
}

/** splitRichMarkdown splits markdown on top-level block boundaries so each part converts to one rich message under the limits. */
export function splitRichMarkdown(markdown: string, maxChars = CHUNK_CHARS, maxBlocks = CHUNK_BLOCKS): string[] {
  const entries = safeScan(markdown)
  if (entries.length === 0) return [markdown]
  const parts: string[] = []
  let current: string[] = []
  let chars = 0
  let blocks = 0
  for (const entry of entries) {
    const entryChars = entry.blocks.reduce((sum, block) => sum + countChars(block), 0)
    const entryBlocks = entry.blocks.reduce((sum, block) => sum + countBlocks(block), 0)
    if (current.length && (chars + entryChars > maxChars || blocks + entryBlocks > maxBlocks)) {
      parts.push(current.join('\n\n'))
      current = []
      chars = 0
      blocks = 0
    }
    current.push(entry.raw)
    chars += entryChars
    blocks += entryBlocks
  }
  parts.push(current.join('\n\n'))
  return parts
}

function escapeMarkdownV2(text: string): string {
  return text.replace(/[_*\[\]()~`>#+\-=|{}.!\\]/g, '\\$&')
}

function plainText(text: RichText): string {
  if (typeof text === 'string') return text
  if (Array.isArray(text)) return text.map(plainText).join('')
  return plainText(text.text)
}

function inlineMarkdownV2(text: RichText): string {
  if (typeof text === 'string') return escapeMarkdownV2(text)
  if (Array.isArray(text)) return text.map(inlineMarkdownV2).join('')
  const inner = inlineMarkdownV2(text.text)
  switch (text.type) {
    case 'bold':
      return `*${inner}*`
    case 'italic':
      return `_${inner}_`
    case 'strikethrough':
      return `~${inner}~`
    case 'spoiler':
      return `||${inner}||`
    case 'code':
      return `\`${plainText(text.text).replace(/[`\\]/g, '\\$&')}\``
    case 'url':
      return `[${inner}](${text.url.replace(/[)\\]/g, '\\$&')})`
  }
}

function fenced(text: string, language?: string): string {
  const safeLanguage = language && /^[\w+#.-]+$/.test(language) ? language : ''
  return `\`\`\`${safeLanguage}\n${text.replace(/[`\\]/g, '\\$&')}\n\`\`\``
}

function tableText(cells: RichCell[][]): string {
  const rows = cells.map(row => row.map(cell => plainText(cell.text ?? '').replace(/\s*\n\s*/g, ' ')))
  const widths = rows[0].map((_, column) => Math.max(1, ...rows.map(row => [...row[column]].length)))
  const align = (value: string, column: number, kind?: string) => {
    const gap = widths[column] - [...value].length
    if (kind === 'right') return ' '.repeat(gap) + value
    if (kind === 'center') return ' '.repeat(Math.floor(gap / 2)) + value + ' '.repeat(gap - Math.floor(gap / 2))
    return value + ' '.repeat(gap)
  }
  const render = (row: string[], rowIndex: number) =>
    row.map((value, column) => align(value, column, cells[rowIndex][column].align)).join(' | ').trimEnd()
  const lines = rows.map(render)
  lines.splice(1, 0, widths.map(width => '-'.repeat(width)).join('-+-'))
  return lines.join('\n')
}

function blockMarkdownV2(block: InputRichBlock): string {
  switch (block.type) {
    case 'paragraph':
    case 'footer':
      return inlineMarkdownV2(block.text)
    case 'heading':
      return `*${escapeMarkdownV2(plainText(block.text))}*`
    case 'pre':
      return fenced(block.text, block.language)
    case 'divider':
      return '──────────'
    case 'list':
      return block.items
        .map(item => {
          const marker = item.has_checkbox ? (item.is_checked ? '☑' : '☐') : escapeMarkdownV2(listMarker(item))
          return `${marker} ${item.blocks.map(blockMarkdownV2).join('\n').replace(/\n/g, '\n  ')}`
        })
        .join('\n')
    case 'blockquote':
      return block.blocks
        .map(blockMarkdownV2)
        .join('\n\n')
        .split('\n')
        .map(line => `>${line}`)
        .join('\n')
    case 'table':
      return block.cells.length ? fenced(tableText(block.cells)) : ''
    case 'details':
      return [`*${escapeMarkdownV2(plainText(block.summary))}*`, ...block.blocks.map(blockMarkdownV2)].join('\n\n')
  }
}

/** toMarkdownV2Fallback renders the same markdown as a safe MarkdownV2 message: text escaped, tables and code in monospace blocks. */
export function toMarkdownV2Fallback(markdown: string): string {
  return safeScan(markdown)
    .flatMap(entry => entry.blocks.map(blockMarkdownV2))
    .filter(Boolean)
    .join('\n\n')
}

type FallbackPiece = { markdownV2?: string; plain: string }

function fallbackPieces(markdown: string, limit: number): FallbackPiece[] {
  const pieces: FallbackPiece[] = []
  let current: { markdownV2: string[]; plain: string[] } | undefined
  const close = () => {
    if (current) pieces.push({ markdownV2: current.markdownV2.join('\n\n'), plain: current.plain.join('\n\n') })
    current = undefined
  }
  for (const entry of safeScan(markdown)) {
    const rendered = entry.blocks.map(blockMarkdownV2).filter(Boolean).join('\n\n')
    if (!rendered) continue
    if (rendered.length > limit) {
      close()
      pieces.push({ plain: entry.raw })
      continue
    }
    if (current && current.markdownV2.join('\n\n').length + 2 + rendered.length > limit) close()
    current ??= { markdownV2: [], plain: [] }
    current.markdownV2.push(rendered)
    current.plain.push(entry.raw)
  }
  close()
  return pieces.length ? pieces : [{ plain: markdown }]
}

function splitPlain(text: string, limit: number): string[] {
  const parts: string[] = []
  let rest = text
  while (rest.length > limit) {
    const newline = rest.lastIndexOf('\n', limit)
    const cut = newline > limit / 2 ? newline : limit
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n+/, '')
  }
  if (rest) parts.push(rest)
  return parts.length ? parts : [text]
}

/** RichApi is the part of grammy's bot.api that sendRich and editRich use; raw carries the Bot API 10.5 methods grammy has no types for. */
export interface RichApi {
  raw: {
    sendRichMessage(payload: Record<string, unknown>): Promise<{ message_id: number }>
    editMessageText(payload: Record<string, unknown>): Promise<unknown>
  }
  sendMessage(chatId: string, text: string, other?: Record<string, unknown>): Promise<{ message_id: number }>
  editMessageText(chatId: string, messageId: number, text: string, other?: Record<string, unknown>): Promise<unknown>
}

export type RichSendOptions = { replyTo?: number; replyMarkup?: unknown; threadId?: number }

function describeFailure(err: unknown): string {
  const { error_code: code, description } = (err ?? {}) as { error_code?: unknown; description?: unknown }
  if (typeof code === 'number' && typeof description === 'string') return `${code} ${description}`
  return err instanceof Error ? err.name : 'unknown error'
}

/** sendRich sends markdown as a rich message and returns the sent message ids; when Telegram rejects it, it resends as MarkdownV2 and then as plain text, logging only the error code and description. */
export async function sendRich(
  api: RichApi,
  chatId: string,
  markdown: string,
  options: RichSendOptions,
  log: (line: string) => void,
): Promise<number[]> {
  try {
    const sent = await api.raw.sendRichMessage({
      chat_id: chatId,
      rich_message: { blocks: markdownToRichBlocks(markdown) },
      ...(options.replyTo != null ? { reply_parameters: { message_id: options.replyTo } } : {}),
      ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
      ...(options.threadId != null ? { message_thread_id: options.threadId } : {}),
    })
    return [sent.message_id]
  } catch (err) {
    log(`telegram channel: rich send failed (${describeFailure(err)}), resending as MarkdownV2\n`)
  }
  const ids: number[] = []
  const pieces = fallbackPieces(markdown, MARKDOWN_V2_LIMIT)
  for (const [index, piece] of pieces.entries()) {
    const replyTo = index === 0 && options.replyTo != null ? { reply_parameters: { message_id: options.replyTo } } : {}
    const markup = index === pieces.length - 1 && options.replyMarkup ? { reply_markup: options.replyMarkup } : {}
    const thread = options.threadId != null ? { message_thread_id: options.threadId } : {}
    if (piece.markdownV2 !== undefined) {
      try {
        const sent = await api.sendMessage(chatId, piece.markdownV2, { ...replyTo, ...markup, ...thread, parse_mode: 'MarkdownV2' })
        ids.push(sent.message_id)
        continue
      } catch (err) {
        log(`telegram channel: MarkdownV2 fallback failed (${describeFailure(err)}), resending as plain text\n`)
      }
    }
    const parts = splitPlain(piece.plain, MARKDOWN_V2_LIMIT)
    for (const [partIndex, part] of parts.entries()) {
      const first = partIndex === 0 ? replyTo : {}
      const last = partIndex === parts.length - 1 ? markup : {}
      ids.push((await api.sendMessage(chatId, part, { ...first, ...last, ...thread })).message_id)
    }
  }
  return ids
}

/** editRich edits a message into a rich message and returns its id; when Telegram rejects it, it edits with MarkdownV2 and then plain text. */
export async function editRich(
  api: RichApi,
  chatId: string,
  messageId: number,
  markdown: string,
  log: (line: string) => void,
): Promise<number> {
  try {
    await api.raw.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      rich_message: { blocks: markdownToRichBlocks(markdown) },
    })
    return messageId
  } catch (err) {
    log(`telegram channel: rich edit failed (${describeFailure(err)}), editing as MarkdownV2\n`)
  }
  try {
    await api.editMessageText(chatId, messageId, toMarkdownV2Fallback(markdown), { parse_mode: 'MarkdownV2' })
    return messageId
  } catch (err) {
    log(`telegram channel: MarkdownV2 edit failed (${describeFailure(err)}), editing as plain text\n`)
  }
  await api.editMessageText(chatId, messageId, markdown)
  return messageId
}

const MARKDOWN_BOLD = /\*\*[^*\n]+\*\*/
const MARKDOWN_TABLE_LINE = /^\|.*\|$/m
const MARKDOWN_HEADING = /^#{1,6} /m
const MARKDOWN_FENCE = /^```/m
const MARKDOWN_INLINE_CODE = /`[^`\n]+`/

/** looksLikeMarkdown reports whether text holds bold, a table row, a heading, a code fence or inline code. A list alone does not count. */
export function looksLikeMarkdown(text: string): boolean {
  return MARKDOWN_BOLD.test(text) || MARKDOWN_TABLE_LINE.test(text) || MARKDOWN_HEADING.test(text) || MARKDOWN_FENCE.test(text) || MARKDOWN_INLINE_CODE.test(text)
}
