import { afterEach, describe, expect, jest, test } from 'bun:test'
import { join } from 'path'
import { tmpdir } from 'os'
import { writeFileSync } from 'fs'
import { mkdtempSync } from 'fs'
import type { Api } from 'grammy'
import {
  AlbumBuffer, DOCUMENT_AUTO_DOWNLOAD_BYTES, VIDEO_NOTE_SIZE, sendFile, sendKindForFile, shouldAutoDownloadDocument,
  sayArgs, spokenText, synthesizeVoice, toSticker, toVideoNote, transcribe,
} from './media.js'

describe('shouldAutoDownloadDocument', () => {
  test('accepts supported types within the size cap', () => {
    for (const name of ['a.pdf', 'b.DOCX', 'c.csv', 'd.txt', 'e.json']) {
      expect(shouldAutoDownloadDocument(name, 1024)).toBe(true)
    }
  })

  test('rejects unsupported types', () => {
    expect(shouldAutoDownloadDocument('a.zip', 1024)).toBe(false)
    expect(shouldAutoDownloadDocument('noext', 1024)).toBe(false)
  })

  test('rejects files over the cap or with unknown size', () => {
    expect(shouldAutoDownloadDocument('a.pdf', DOCUMENT_AUTO_DOWNLOAD_BYTES)).toBe(true)
    expect(shouldAutoDownloadDocument('a.pdf', DOCUMENT_AUTO_DOWNLOAD_BYTES + 1)).toBe(false)
    expect(shouldAutoDownloadDocument('a.pdf', undefined)).toBe(false)
    expect(shouldAutoDownloadDocument(undefined, 1024)).toBe(false)
  })
})

describe('AlbumBuffer', () => {
  afterEach(() => jest.useRealTimers())

  test('flushes a group once, after the last item goes quiet', () => {
    jest.useFakeTimers()
    const flushed: number[][] = []
    const albums = new AlbumBuffer<number>(1000, items => flushed.push(items))
    albums.add('g', 1)
    jest.advanceTimersByTime(900)
    albums.add('g', 2)
    jest.advanceTimersByTime(900)
    expect(flushed).toEqual([])
    jest.advanceTimersByTime(100)
    expect(flushed).toEqual([[1, 2]])
  })

  test('keeps groups separate', () => {
    jest.useFakeTimers()
    const flushed: string[][] = []
    const albums = new AlbumBuffer<string>(1000, items => flushed.push(items))
    albums.add('a', 'a1')
    albums.add('b', 'b1')
    albums.add('a', 'a2')
    jest.advanceTimersByTime(1000)
    expect(flushed).toEqual([['b1'], ['a1', 'a2']])
  })
})

describe('transcribe', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  function audioFile(): string {
    const path = join(tmpdir(), `media-test-${Date.now()}.oga`)
    writeFileSync(path, 'fake audio')
    return path
  }

  test('posts the file to the Whisper endpoint and returns trimmed text', async () => {
    let seen: { url: string; auth: string | null; form: FormData } | undefined
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get('Authorization'), form: init.body as FormData }
      return new Response(JSON.stringify({ text: '  hello there \n' }))
    }) as typeof fetch

    expect(await transcribe(audioFile(), 'sk-test', 'en')).toBe('hello there')
    expect(seen!.url).toBe('https://api.openai.com/v1/audio/transcriptions')
    expect(seen!.auth).toBe('Bearer sk-test')
    expect(seen!.form.get('model')).toBe('whisper-1')
    expect(seen!.form.get('language')).toBe('en')
  })

  test('error carries the status only, never the key', async () => {
    globalThis.fetch = (async () => new Response('denied for sk-test', { status: 401 })) as unknown as typeof fetch
    const err = (await transcribe(audioFile(), 'sk-test', 'id').catch(e => e)) as Error
    expect(err.message).toBe('transcription failed: HTTP 401')
  })
})

describe('sendKindForFile', () => {
  test('routes by extension', () => {
    expect(sendKindForFile('/a/b.PNG')).toBe('photo')
    expect(sendKindForFile('/a/b.ogg')).toBe('voice')
    expect(sendKindForFile('/a/b.opus')).toBe('voice')
    expect(sendKindForFile('/a/b.mp3')).toBe('audio')
    expect(sendKindForFile('/a/b.m4a')).toBe('audio')
    expect(sendKindForFile('/a/b.mp4')).toBe('video')
    expect(sendKindForFile('/a/b.pdf')).toBe('document')
    expect(sendKindForFile('/a/b.wav')).toBe('document')
  })
})

describe('sendFile', () => {
  function fakeApi() {
    const calls: [string, unknown, unknown][] = []
    const method = (name: string) => async (_chat: string, file: unknown, opts: unknown) => {
      calls.push([name, file, opts])
      return { message_id: calls.length }
    }
    const api = Object.fromEntries(
      ['sendPhoto', 'sendVoice', 'sendAudio', 'sendVideo', 'sendVideoNote', 'sendSticker', 'sendDocument'].map(n => [n, method(n)]),
    ) as unknown as Api
    return { api, calls }
  }

  test('uses the native method for each kind', async () => {
    const { api, calls } = fakeApi()
    for (const kind of ['photo', 'voice', 'audio', 'video', 'video_note', 'sticker', 'document'] as const) {
      await sendFile(api, 'c', '/tmp/x', kind)
    }
    expect(calls.map(c => c[0])).toEqual([
      'sendPhoto', 'sendVoice', 'sendAudio', 'sendVideo', 'sendVideoNote', 'sendSticker', 'sendDocument',
    ])
    expect(calls[3][2]).toEqual({ supports_streaming: true })
    expect(calls[4][2]).toEqual({ length: VIDEO_NOTE_SIZE })
  })

  test('passes a keyboard removal through with the voice note', async () => {
    const { api, calls } = fakeApi()
    await sendFile(api, 'c', '/tmp/tts.ogg', 'voice', { reply_markup: { remove_keyboard: true } })
    expect(calls[0]).toEqual(['sendVoice', expect.anything(), { reply_markup: { remove_keyboard: true } }])
  })

  test('sends a sticker by file_id when the source is not a path', async () => {
    const { api, calls } = fakeApi()
    await sendFile(api, 'c', 'CAACAgIAAxkBAAI', 'sticker', { reply_parameters: { message_id: 7 } })
    expect(calls[0]).toEqual(['sendSticker', 'CAACAgIAAxkBAAI', { reply_parameters: { message_id: 7 } }])
  })
})

const canRender = Bun.which('ffmpeg') != null && Bun.which('ffprobe') != null
const canSpeak = canRender && Bun.which('say') != null

async function probe(path: string): Promise<string> {
  const proc = Bun.spawn(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'compact=p=0', path])
  return (await new Response(proc.stdout).text()).trim()
}

async function fixture(dir: string, args: string[], name: string): Promise<string> {
  const out = join(dir, name)
  await Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', ...args, out]).exited
  return out
}

describe('text-to-speech settings', () => {
  test('defaults to Damayanti with say defaults', () => {
    expect(sayArgs({}, '/o.aiff', '/t.txt')).toEqual(['-v', 'Damayanti', '-o', '/o.aiff', '-f', '/t.txt'])
    expect(spokenText('Halo', {})).toBe('Halo')
  })

  test('passes the voice and rate, and prefixes the pitch', () => {
    expect(sayArgs({ ttsVoice: 'Damayanti (Enhanced)', ttsRate: 190 }, '/o.aiff', '/t.txt'))
      .toEqual(['-v', 'Damayanti (Enhanced)', '-r', '190', '-o', '/o.aiff', '-f', '/t.txt'])
    expect(spokenText('Halo', { ttsPitch: 48 })).toBe('[[pbas 48]] Halo')
  })

  test('ignores a rate or pitch that is not positive', () => {
    expect(sayArgs({ ttsRate: 0 }, '/o.aiff', '/t.txt')).not.toContain('-r')
    expect(spokenText('Halo', { ttsPitch: -1 })).toBe('Halo')
  })

  test('strips embedded say commands from the spoken text', () => {
    expect(spokenText('a [[rate 500]] b [[[slnc 9000]]] c', { ttsPitch: 44 })).toBe('[[pbas 44]] a [rate 500]] b [slnc 9000]]] c')
    expect(spokenText('[[[[', {})).not.toContain('[[')
  })
})

describe('media conversion', () => {
  test.skipIf(!canSpeak)('synthesizes speech into an opus voice note', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tts-'))
    const out = await synthesizeVoice('Halo, ini uji coba.', { ttsRate: 190, ttsPitch: 44 }, dir)
    expect(await probe(out)).toContain('codec_name=opus')
  })

  test.skipIf(!canRender)('turns any video into a square video note', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vn-'))
    const clip = await fixture(dir, ['-f', 'lavfi', '-i', 'testsrc=size=640x360:duration=2', '-pix_fmt', 'yuv420p'], 'clip.mp4')
    const out = await toVideoNote(clip, dir)
    expect(await probe(out)).toContain(`codec_name=h264|width=${VIDEO_NOTE_SIZE}|height=${VIDEO_NOTE_SIZE}`)
  })

  test.skipIf(!canRender)('turns an image into a 512px webp sticker', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'st-'))
    const img = await fixture(dir, ['-f', 'lavfi', '-i', 'testsrc=size=800x400', '-frames:v', '1'], 'img.png')
    const out = await toSticker(img, dir)
    expect(await probe(out)).toContain('codec_name=webp|width=512|height=512')
  })
})
