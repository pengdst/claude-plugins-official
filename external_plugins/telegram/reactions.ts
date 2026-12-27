import type { ReactionTypeEmoji } from 'grammy/types'

type Reaction = ReactionTypeEmoji['emoji']

export const TELEGRAM_REACTIONS = [
  '❤', '👍', '👎', '🔥', '🥰', '👏', '😁', '🤔', '🤯', '😱', '🤬', '😢', '🎉', '🤩', '🤮',
  '💩', '🙏', '👌', '🕊', '🤡', '🥱', '🥴', '😍', '🐳', '❤‍🔥', '🌚', '🌭', '💯', '🤣', '⚡',
  '🍌', '🏆', '💔', '🤨', '😐', '🍓', '🍾', '💋', '🖕', '😈', '😴', '😭', '🤓', '👻', '👨‍💻',
  '👀', '🎃', '🙈', '😇', '😨', '🤝', '✍', '🤗', '🫡', '🎅', '🎄', '☃', '💅', '🤪', '🗿',
  '🆒', '💘', '🙉', '🦄', '😘', '💊', '🙊', '😎', '👾', '🤷‍♂', '🤷', '🤷‍♀', '😡',
] as const satisfies readonly Reaction[]

const ALLOWED = new Set<string>(TELEGRAM_REACTIONS)
const VARIATION_SELECTOR = /️/g

export function toTelegramReaction(emoji: string | undefined): Reaction | undefined {
  if (!emoji) return undefined
  const bare = emoji.trim().replace(VARIATION_SELECTOR, '')
  return ALLOWED.has(bare) ? (bare as Reaction) : undefined
}

export type StageReaction = { emoji?: Reaction; big: boolean }

export function resolveReaction(value: string | undefined, fallback: Reaction | undefined): Reaction | undefined {
  if (value === '') return undefined
  return toTelegramReaction(value) ?? fallback
}

export type ReactionConfig = {
  ackReaction?: string
  ackReactionBig?: boolean
  workingReaction?: string
  workingReactionBig?: boolean
  doneReaction?: string
  doneReactionBig?: boolean
}

export function statusReactions(c: ReactionConfig): Record<'read' | 'working' | 'done', StageReaction> {
  return {
    read: { emoji: resolveReaction(c.ackReaction, '👀'), big: c.ackReactionBig ?? false },
    working: { emoji: resolveReaction(c.workingReaction, '✍'), big: c.workingReactionBig ?? true },
    done: { emoji: resolveReaction(c.doneReaction, undefined), big: c.doneReactionBig ?? false },
  }
}

export class ReactionStatus {
  private pending = new Map<string, Set<number>>()
  private inFlight = new Map<string, Promise<unknown>>()

  constructor(private setReaction: (chatId: string, msgId: number, reaction: StageReaction) => Promise<unknown>) {}

  received(chatId: string, msgId: number, read: StageReaction): void {
    const ids = this.pending.get(chatId) ?? new Set<number>()
    ids.add(msgId)
    this.pending.set(chatId, ids)
    if (read.emoji) this.setInOrder(chatId, msgId, read)
  }

  delivered(chatId: string, msgIds: number[], working: StageReaction): void {
    if (!working.emoji) return
    const ids = this.pending.get(chatId)
    for (const id of msgIds) if (ids?.has(id)) this.setInOrder(chatId, id, working)
  }

  replied(chatId: string, done: StageReaction): void {
    const ids = this.pending.get(chatId)
    if (!ids) return
    this.pending.delete(chatId)
    for (const id of ids) this.setInOrder(chatId, id, done)
  }

  private setInOrder(chatId: string, msgId: number, reaction: StageReaction): void {
    const key = `${chatId}:${msgId}`
    const next = (this.inFlight.get(key) ?? Promise.resolve())
      .then(() => this.setReaction(chatId, msgId, reaction))
      .catch(() => {})
    this.inFlight.set(key, next)
    void next.then(() => {
      if (this.inFlight.get(key) === next) this.inFlight.delete(key)
    })
  }
}
