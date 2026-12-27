import { writeFileSync } from 'fs'
import { basename, extname, isAbsolute, join } from 'path'
import { InputFile, type Api } from 'grammy'
import type { ChatAction } from './chat-action.js'

export const DOCUMENT_AUTO_DOWNLOAD_BYTES = 10 * 1024 * 1024
const DOCUMENT_EXTENSIONS = new Set(['.pdf', '.docx', '.csv', '.txt', '.json'])

export function shouldAutoDownloadDocument(name: string | undefined, size: number | undefined): boolean {
  if (!name || size == null || size > DOCUMENT_AUTO_DOWNLOAD_BYTES) return false
  return DOCUMENT_EXTENSIONS.has(extname(name).toLowerCase())
}

type Group<T> = { items: T[]; timer: ReturnType<typeof setTimeout> }

export class AlbumBuffer<T> {
  private groups = new Map<string, Group<T>>()

  constructor(
    private waitMs: number,
    private flush: (items: T[]) => void,
  ) {}

  add(groupId: string, item: T): void {
    const g = this.groups.get(groupId)
    if (g) clearTimeout(g.timer)
    const items = g ? [...g.items, item] : [item]
    const timer = setTimeout(() => {
      this.groups.delete(groupId)
      this.flush(items)
    }, this.waitMs)
    timer.unref?.()
    this.groups.set(groupId, { items, timer })
  }
}

export async function transcribe(path: string, apiKey: string, language: string): Promise<string> {
  const form = new FormData()
  form.append('file', Bun.file(path), basename(path))
  form.append('model', 'whisper-1')
  form.append('language', language)
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  })
  if (!res.ok) throw new Error(`transcription failed: HTTP ${res.status}`)
  const body = (await res.json()) as { text?: string }
  return (body.text ?? '').trim()
}

export type SendKind = 'photo' | 'voice' | 'audio' | 'video' | 'video_note' | 'sticker' | 'document'

const KIND_BY_EXTENSION: Record<string, SendKind> = {
  '.jpg': 'photo', '.jpeg': 'photo', '.png': 'photo', '.gif': 'photo', '.webp': 'photo',
  '.ogg': 'voice', '.oga': 'voice', '.opus': 'voice',
  '.mp3': 'audio', '.m4a': 'audio',
  '.mp4': 'video',
}

export function sendKindForFile(path: string): SendKind {
  return KIND_BY_EXTENSION[extname(path).toLowerCase()] ?? 'document'
}

export const UPLOAD_ACTION: Record<SendKind, ChatAction> = {
  photo: 'upload_photo',
  voice: 'upload_voice',
  audio: 'upload_document',
  video: 'upload_video',
  video_note: 'upload_video_note',
  sticker: 'choose_sticker',
  document: 'upload_document',
}

export const VIDEO_NOTE_SIZE = 384

type SendOptions = { reply_parameters?: { message_id: number }; reply_markup?: { remove_keyboard: true } }

export async function sendFile(api: Api, chatId: string, source: string, kind: SendKind, opts: SendOptions = {}): Promise<number> {
  const file = new InputFile(source)
  switch (kind) {
    case 'photo': return (await api.sendPhoto(chatId, file, opts)).message_id
    case 'voice': return (await api.sendVoice(chatId, file, opts)).message_id
    case 'audio': return (await api.sendAudio(chatId, file, opts)).message_id
    case 'video': return (await api.sendVideo(chatId, file, { supports_streaming: true, ...opts })).message_id
    case 'video_note': return (await api.sendVideoNote(chatId, file, { length: VIDEO_NOTE_SIZE, ...opts })).message_id
    case 'sticker': return (await api.sendSticker(chatId, isAbsolute(source) ? file : source, opts)).message_id
    case 'document': return (await api.sendDocument(chatId, file, opts)).message_id
  }
}

export type TtsConfig = { ttsVoice?: string; ttsRate?: number; ttsPitch?: number }

export function sayArgs(c: TtsConfig, aiff: string, textFile: string): string[] {
  const rate = positive(c.ttsRate)
  return ['-v', c.ttsVoice || 'Damayanti', ...(rate ? ['-r', String(rate)] : []), '-o', aiff, '-f', textFile]
}

export function spokenText(text: string, c: TtsConfig): string {
  const safe = text.replace(/\[{2,}/g, '[')
  const pitch = positive(c.ttsPitch)
  return pitch ? `[[pbas ${pitch}]] ${safe}` : safe
}

function positive(value: number | undefined): number | undefined {
  return typeof value === 'number' && value > 0 ? value : undefined
}

export async function synthesizeVoice(text: string, c: TtsConfig, outDir: string): Promise<string> {
  const textFile = join(outDir, 'tts.txt')
  const aiff = join(outDir, 'tts.aiff')
  const ogg = join(outDir, 'tts.ogg')
  writeFileSync(textFile, spokenText(text, c))
  await run('say', sayArgs(c, aiff, textFile))
  await ffmpeg(['-i', aiff, '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '-ar', '48000', ogg])
  return ogg
}

export async function toVideoNote(input: string, outDir: string): Promise<string> {
  const out = join(outDir, 'video_note.mp4')
  await ffmpeg([
    '-i', input, '-t', '60',
    '-vf', `crop='min(iw,ih)':'min(iw,ih)',scale=${VIDEO_NOTE_SIZE}:${VIDEO_NOTE_SIZE}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out,
  ])
  return out
}

export async function toSticker(input: string, outDir: string): Promise<string> {
  const out = join(outDir, 'sticker.webp')
  await ffmpeg([
    '-i', input, '-frames:v', '1',
    '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
    '-c:v', 'libwebp', '-quality', '80', out,
  ])
  return out
}

function ffmpeg(args: string[]): Promise<void> {
  return run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args])
}

async function run(cmd: string, args: string[]): Promise<void> {
  const proc = Bun.spawn([cmd, ...args], { stdout: 'ignore', stderr: 'pipe' })
  const code = await proc.exited
  if (code !== 0) throw new Error(`${cmd} failed (${code}): ${(await new Response(proc.stderr).text()).trim()}`)
}
