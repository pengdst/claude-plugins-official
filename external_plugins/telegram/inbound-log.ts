import type { BatchItem } from './context.js'

export type InboundRecord = {
  message_id: number | null
  chat_id: string
  sent_at: string
  received_at: string
  notified_at: string
}

/** inboundLines returns one JSON line per message in a batch that was handed to Claude Code, without any message text. */
export function inboundLines(chatId: string, items: BatchItem[], notifiedAt: string): string {
  return items
    .map(item => {
      const messageId = Number(item.meta.message_id)
      const record: InboundRecord = {
        message_id: item.meta.message_id !== undefined && Number.isFinite(messageId) ? messageId : null,
        chat_id: chatId,
        sent_at: item.meta.ts ?? '',
        received_at: item.receivedAt ?? '',
        notified_at: notifiedAt,
      }
      return `${JSON.stringify(record)}\n`
    })
    .join('')
}
