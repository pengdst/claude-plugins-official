export const REPLY_EXCERPT_CAP = 120
export const REPLY_CHAIN_MAX_LEVELS = 3

export function excerpt(text: string, cap: number = REPLY_EXCERPT_CAP): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length <= cap ? clean : clean.slice(0, cap - 1) + '…'
}

export type CachedMsg = {
  text: string
  user: string
  ts: string
  reply_to_id: number | null
}

export class MsgCache {
  private map = new Map<string, CachedMsg>()

  constructor(private max = 1000) {}

  put(chatId: string | number, msgId: number, entry: CachedMsg): void {
    this.map.set(`${chatId}:${msgId}`, entry)
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
  }

  get(chatId: string | number, msgId: number): CachedMsg | undefined {
    return this.map.get(`${chatId}:${msgId}`)
  }
}

export type ReplyNode = {
  message_id: number
  text?: string
  caption?: string
  date?: number
  from?: { id?: number; username?: string } | null
  reply_to_message?: ReplyNode | null
}

export function buildReplyChain(
  chatId: string | number,
  replyTo: ReplyNode | undefined | null,
  cache: MsgCache,
): string | undefined {
  if (!replyTo) return undefined
  const parts: string[] = []
  let cur: ReplyNode | undefined = replyTo
  for (let level = 1; level <= REPLY_CHAIN_MAX_LEVELS && cur; level++) {
    const raw =
      cur.text ??
      cur.caption ??
      ('photo' in cur ||
      'video' in cur ||
      'video_note' in cur ||
      'audio' in cur ||
      'voice' in cur ||
      'document' in cur ||
      'sticker' in cur
        ? '(media)'
        : '(no text)')
    const user = cur.from?.username
      ? `@${cur.from.username}`
      : cur.from?.id != null
        ? String(cur.from.id)
        : 'unknown'
    const ts = cur.date ? new Date(cur.date * 1000).toISOString() : ''
    parts.push(`L${level} msg ${cur.message_id} ${user} ${ts}: "${excerpt(raw)}"`)

    cur = cur.reply_to_message ?? parentBeyondTelegramNestingFromCache(chatId, cur.message_id, cache)
  }
  return parts.join(' | ')
}

function parentBeyondTelegramNestingFromCache(
  chatId: string | number,
  msgId: number,
  cache: MsgCache,
): ReplyNode | undefined {
  const parentId = cache.get(chatId, msgId)?.reply_to_id
  if (parentId == null) return undefined
  const parent = cache.get(chatId, parentId)
  if (!parent) return undefined
  return {
    message_id: parentId,
    text: parent.text,
    date: Date.parse(parent.ts) / 1000,
    from: {
      id: /^\d+$/.test(parent.user) ? Number(parent.user) : undefined,
      username: /^\d+$/.test(parent.user) ? undefined : parent.user.replace(/^@/, ''),
    },
  }
}

function stripMetaDelimiters(s: string): string {
  return s.replace(/[<>\[\]\r\n;]/g, '_')
}

function isoDate(d?: number): string {
  return d ? new Date(d * 1000).toISOString() : ''
}

type Loose = Record<string, any>

export function formatForwardOrigin(msg: Record<string, unknown>): string | undefined {
  const o = msg.forward_origin as Loose | undefined
  if (o && typeof o === 'object' && typeof o.type === 'string') {
    switch (o.type) {
      case 'user': {
        const u = (o.sender_user ?? {}) as Loose
        const name = u.username ? `@${u.username}` : (u.first_name ?? 'unknown')
        return stripMetaDelimiters(`forwarded from ${name} (user, ${isoDate(o.date)})`)
      }
      case 'hidden_user':
        return stripMetaDelimiters(
          `forwarded from ${o.sender_user_name ?? 'unknown'} (hidden user, ${isoDate(o.date)})`,
        )
      case 'chat': {
        const c = (o.sender_chat ?? {}) as Loose
        return stripMetaDelimiters(
          `forwarded from ${c.title ?? 'unknown'} (${c.type ?? 'chat'}, ${isoDate(o.date)})`,
        )
      }
      case 'channel': {
        const c = (o.chat ?? {}) as Loose
        const at = c.username ? ` @${c.username}` : ''
        return stripMetaDelimiters(
          `forwarded from ${c.title ?? 'unknown'}${at} (channel, ${isoDate(o.date)})`,
        )
      }
      case 'message': {
        const c = (o.chat ?? {}) as Loose
        return stripMetaDelimiters(
          `forwarded message from ${c.title ?? 'unknown'} (${c.type ?? 'chat'}, ${isoDate(o.date)})`,
        )
      }
      case 'hidden_chat':
        return stripMetaDelimiters(`forwarded from hidden chat (${isoDate(o.date)})`)
    }
  }

  const legacyUser = msg.forward_from as Loose | undefined
  const legacyChat = msg.forward_from_chat as Loose | undefined
  const legacyName = msg.forward_sender_name as string | undefined
  const legacyDate = msg.forward_date as number | undefined
  if (legacyUser && typeof legacyUser === 'object') {
    const name = legacyUser.username
      ? `@${legacyUser.username}`
      : (legacyUser.first_name ?? 'unknown')
    return stripMetaDelimiters(`forwarded from ${name} (user, ${isoDate(legacyDate)})`)
  }
  if (legacyChat && typeof legacyChat === 'object') {
    return stripMetaDelimiters(
      `forwarded from ${legacyChat.title ?? 'unknown'} (${legacyChat.type ?? 'chat'}, ${isoDate(legacyDate)})`,
    )
  }
  if (legacyName) {
    return stripMetaDelimiters(`forwarded from ${legacyName} (hidden user, ${isoDate(legacyDate)})`)
  }
  return undefined
}

export type BatchItem = {
  text: string
  meta: Record<string, string>
  receivedAt?: string
}

export type BatcherOpts = {
  debounceMs: number
  maxBatch: number
  condenseAt: number
  longTextChars: number
  longTextHoldMs: number
  flush: (chatId: string, items: BatchItem[], condensed: boolean) => void
}

type ChatBuffer = { items: BatchItem[]; timer: ReturnType<typeof setTimeout> | null }

export class MessageBatcher {
  private buffers = new Map<string, ChatBuffer>()

  constructor(private opts: BatcherOpts) {}

  add(chatId: string, item: BatchItem): void {
    const b = this.buffers.get(chatId)
    if (!b) {
      if (item.text.length >= this.opts.longTextChars) {
        this.buffers.set(chatId, { items: [item], timer: this.arm(chatId, this.opts.longTextHoldMs) })
        return
      }
      this.opts.flush(chatId, [item], false)
      this.buffers.set(chatId, { items: [], timer: this.arm(chatId) })
      return
    }
    b.items.push(item)
    clearTimeout(b.timer ?? undefined)
    if (b.items.length >= this.opts.maxBatch) {
      this.flushChat(chatId)
      return
    }
    b.timer = this.arm(chatId)
  }

  private arm(chatId: string, ms = this.opts.debounceMs): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => this.flushChat(chatId), ms)
    t.unref?.()
    return t
  }

  flushChat(chatId: string): void {
    const b = this.buffers.get(chatId)
    if (!b) return
    clearTimeout(b.timer ?? undefined)
    this.buffers.delete(chatId)
    if (b.items.length > 0) {
      this.opts.flush(chatId, b.items, b.items.length >= this.opts.condenseAt)
    }
  }

  flushAll(): void {
    for (const chatId of [...this.buffers.keys()]) this.flushChat(chatId)
  }
}

export function composeBatch(
  chatId: string,
  items: BatchItem[],
  condensed: boolean,
): { content: string; meta: Record<string, string> } {
  if (items.length === 1) {
    return { content: items[0]!.text, meta: items[0]!.meta }
  }

  const meta: Record<string, string> = {
    chat_id: chatId,
    message_ids: items
      .map(i => i.meta.message_id ?? '')
      .filter(Boolean)
      .join(','),
    user: [...new Set(items.map(i => i.meta.user).filter(Boolean))].join(','),
    ts: items[items.length - 1]!.meta.ts ?? '',
    batch_size: String(items.length),
  }
  if (condensed) meta.condensed = 'true'

  const lines: string[] = []
  if (condensed) {
    lines.unshift(`[batch of ${items.length} messages — condensed to excerpts]`)
  }
  for (const it of items) {
    const bits: string[] = []
    if (it.meta.reply_chain) bits.push(`reply_chain: ${it.meta.reply_chain}`)
    if (it.meta.forward_origin) bits.push(it.meta.forward_origin)
    if (it.meta.image_path) bits.push(`image_path: ${it.meta.image_path}`)
    if (it.meta.document_path) bits.push(`document_path: ${it.meta.document_path}`)
    if (it.meta.attachment_kind) {
      const a = it.meta
      bits.push(
        `attachment: ${a.attachment_kind}` +
          (a.attachment_name ? ` ${a.attachment_name}` : '') +
          (a.attachment_size ? ` ${a.attachment_size}B` : '') +
          (a.attachment_file_id ? ` file_id=${a.attachment_file_id}` : '') +
          (a.attachment_mime ? ` mime=${a.attachment_mime}` : ''),
      )
    }
    const prefix = `[${it.meta.message_id ?? '?'} ${it.meta.user ?? ''} ${it.meta.ts ?? ''}]`
    const body = condensed ? excerpt(it.text) : it.text
    lines.push(`${prefix}${bits.length ? ` (${bits.join('; ')})` : ''} ${body}`)
  }
  return { content: lines.join('\n\n'), meta }
}

type Location = { latitude: number; longitude: number }
type Venue = { title: string; address: string }

export function describeLocation(location: Location, venue?: Venue): { text: string; meta: Record<string, string> } {
  const coords = `${location.latitude}, ${location.longitude}`
  const meta: Record<string, string> = { latitude: String(location.latitude), longitude: String(location.longitude) }
  if (!venue) return { text: `(location: ${coords})`, meta }
  return {
    text: `(venue: ${venue.title}, ${venue.address} at ${coords})`,
    meta: { ...meta, venue_title: venue.title, venue_address: venue.address },
  }
}
