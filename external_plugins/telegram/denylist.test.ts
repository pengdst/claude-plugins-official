import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { englishTermsFor, replaceDenied, languageNote, languageNoteFor, denylistFile, findDenied, loadDenylist, parseDenylist, type DenyEntry } from './denylist.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'denylist-test-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const SAMPLE: DenyEntry[] = [
  { phrase: 'kata sandi', english: 'password' },
  { phrase: 'tahan', english: 'hold' },
]

describe('parseDenylist', () => {
  test('skips comments and blank lines and trims both sides', () => {
    const text = '# header\n\n   kata sandi  |  password  \n# tahan|hold\n'
    expect(parseDenylist(text)).toEqual([{ phrase: 'kata sandi', english: 'password' }])
  })

  test('splits on the first pipe so the English term may contain pipes', () => {
    expect(parseDenylist('tabel|a|b')).toEqual([{ phrase: 'tabel', english: 'a|b' }])
  })

  test('ignores malformed lines', () => {
    const text = 'no pipe here\n|english only\nphrase only|\n|\n   |   \nkata sandi|password'
    expect(parseDenylist(text)).toEqual([{ phrase: 'kata sandi', english: 'password' }])
  })

  test('accepts CRLF line endings', () => {
    expect(parseDenylist('kata sandi|password\r\ntahan|hold\r\n')).toEqual(SAMPLE)
  })

  test('keeps English terms with spaces', () => {
    expect(parseDenylist('nama dns|DNS name')).toEqual([{ phrase: 'nama dns', english: 'DNS name' }])
  })
})

describe('findDenied', () => {
  test('matches whole words only', () => {
    expect(findDenied('tahanan', SAMPLE)).toEqual([])
    expect(findDenied('ditahan', SAMPLE)).toEqual([])
    expect(findDenied('tahan', SAMPLE)).toEqual([SAMPLE[1]])
  })

  test('is case-insensitive', () => {
    expect(findDenied('TAHAN', SAMPLE)).toEqual([SAMPLE[1]])
    expect(findDenied('Kata Sandi', SAMPLE)).toEqual([SAMPLE[0]])
  })

  test('matches multi-word phrases across extra spaces and newlines', () => {
    expect(findDenied('KATA   SANDI', SAMPLE)).toEqual([SAMPLE[0]])
    expect(findDenied('kata\nsandi', SAMPLE)).toEqual([SAMPLE[0]])
  })

  test('treats punctuation as a word boundary', () => {
    expect(findDenied('Tahan.', SAMPLE)).toEqual([SAMPLE[1]])
    expect(findDenied('(tahan)', SAMPLE)).toEqual([SAMPLE[1]])
  })

  test('does not treat Unicode letters, digits or underscore as boundaries', () => {
    expect(findDenied('xtahan', SAMPLE)).toEqual([])
    expect(findDenied('tahané', SAMPLE)).toEqual([])
    expect(findDenied('tahan2', SAMPLE)).toEqual([])
    expect(findDenied('tahan_x', SAMPLE)).toEqual([])
  })

  test('returns each matched entry once, in entry order', () => {
    expect(findDenied('tahan kata sandi, tahan lagi', SAMPLE)).toEqual(SAMPLE)
    expect(findDenied('kata sandi dan tahan', [...SAMPLE].reverse())).toEqual([SAMPLE[1], SAMPLE[0]])
  })

  test('escapes regex metacharacters in phrases', () => {
    const entries = [{ phrase: 'a.b+c', english: 'x' }]
    expect(findDenied('a.b+c', entries)).toEqual(entries)
    expect(findDenied('aXbbc', entries)).toEqual([])
  })

  test('returns empty when nothing matches', () => {
    expect(findDenied('hello world', SAMPLE)).toEqual([])
  })
})

describe('languageNote', () => {
  test('returns correct format for a single entry', () => {
    expect(languageNote([SAMPLE[0]])).toBe('possible translated term: "kata sandi" -> "password"')
  })

  test('returns correct format for multiple entries joined with "; "', () => {
    expect(languageNote(SAMPLE)).toBe('possible translated term: "kata sandi" -> "password"; "tahan" -> "hold"')
  })

  test('returns empty string for empty array', () => {
    expect(languageNote([])).toBe('')
  })
})

describe('loadDenylist', () => {
  test('reads a temp file', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\n')
    expect(loadDenylist(file)).toEqual([SAMPLE[0]])
  })

  test('returns empty for a missing file without throwing', () => {
    expect(loadDenylist(join(dir, 'missing.txt'))).toEqual([])
  })

  test('returns empty for an empty path', () => {
    expect(loadDenylist('')).toEqual([])
  })

  test('sees a rewritten file on the next call', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\n')
    expect(loadDenylist(file)).toEqual([SAMPLE[0]])
    writeFileSync(file, 'tahan|hold\n')
    expect(loadDenylist(file)).toEqual([SAMPLE[1]])
  })

  test('returns empty for an unreadable file without throwing', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\n')
    chmodSync(file, 0o000)
    try {
      expect(loadDenylist(file)).toEqual([])
      expect(loadDenylist(file)).toEqual([])
    } finally {
      chmodSync(file, 0o644)
    }
  })
})

describe('denylistFile', () => {
  test('is off when unset', () => {
    expect(denylistFile({})).toBe('')
  })

  test('is disabled by an empty string', () => {
    expect(denylistFile({ languageDenylistFile: '' })).toBe('')
  })

  test('uses a custom path', () => {
    expect(denylistFile({ languageDenylistFile: '/x/y.txt' })).toBe('/x/y.txt')
  })
})

describe('languageNoteFor', () => {
  test('returns note text when phrases match', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\ntahan|hold\n')
    expect(languageNoteFor('Tahan, kata sandi-nya', { languageDenylistFile: file })).toBe(
      'possible translated term: "kata sandi" -> "password"; "tahan" -> "hold"'
    )
  })

  test('returns empty string when no phrases match', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\n')
    expect(languageNoteFor('use the password field', { languageDenylistFile: file })).toBe('')
  })

  test('returns empty string when config path is empty (disabled)', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\n')
    expect(languageNoteFor('kata sandi', { languageDenylistFile: '' })).toBe('')
  })

  test('returns empty string for a missing file (does not block)', () => {
    expect(languageNoteFor('kata sandi', { languageDenylistFile: join(dir, 'missing.txt') })).toBe('')
  })

  test('returns empty string for an unreadable file (does not block)', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\n')
    chmodSync(file, 0o000)
    try {
      expect(languageNoteFor('kata sandi', { languageDenylistFile: file })).toBe('')
    } finally {
      chmodSync(file, 0o644)
    }
  })

  test('sees a rewritten file on the next call', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\n')
    expect(languageNoteFor('kata sandi', { languageDenylistFile: file })).toBe('possible translated term: "kata sandi" -> "password"')
    writeFileSync(file, 'tahan|hold\n')
    expect(languageNoteFor('tahan', { languageDenylistFile: file })).toBe('possible translated term: "tahan" -> "hold"')
  })
})

describe('server wiring', () => {
  test('reply loads access, calls languageNoteFor, and uses the note', () => {
    const source = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
    const replyStart = source.indexOf("case 'reply': {")
    const returnPos = source.indexOf('return { content: [{ type: \'text\', text: result }] }', replyStart)
    const block = source.slice(replyStart, returnPos)
    const access = block.indexOf('const access = loadAccess()')
    const noteCall = block.indexOf('languageNoteFor(rawText, access)')
    const noteUsage = block.indexOf('${denyNote}')
    expect(replyStart).toBeGreaterThan(-1)
    expect(returnPos).toBeGreaterThan(replyStart)
    expect(access).toBeGreaterThan(-1)
    expect(noteCall).toBeGreaterThan(access)
    expect(noteUsage).toBeGreaterThan(noteCall)
    expect(block.indexOf('assertAllowedLanguage')).toBe(-1)
    expect(block.indexOf('const text = englishTermsFor(rawText')).toBeGreaterThan(-1)
  })

  test('edit_message loads access, calls languageNoteFor, and uses the note', () => {
    const source = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
    const editStart = source.indexOf("case 'edit_message': {")
    const returnPos = source.indexOf('return { content: [{ type: \'text\', text: result }] }', editStart)
    const block = source.slice(editStart, returnPos)
    const access = block.indexOf('const access = loadAccess()')
    const noteCall = block.indexOf('languageNoteFor(args.text as string, access)')
    const noteUsage = block.indexOf('${denyNote}')
    expect(editStart).toBeGreaterThan(-1)
    expect(returnPos).toBeGreaterThan(editStart)
    expect(access).toBeGreaterThan(-1)
    expect(noteCall).toBeGreaterThan(access)
    expect(noteUsage).toBeGreaterThan(noteCall)
  })
})
describe('replaceDenied', () => {
  test('swaps each listed phrase for its English term, whole words only, any case', () => {
    expect(replaceDenied('Kata sandi dan tahanan, tahan ini', SAMPLE)).toBe('password dan tahanan, hold ini')
  })

  test('longer phrases win over their own prefix', () => {
    const entries = [{ phrase: 'layanan', english: 'service' }, { phrase: 'layanan mikro', english: 'microservice' }]
    expect(replaceDenied('layanan mikro dan layanan', entries)).toBe('microservice dan service')
  })

  test('leaves text without listed phrases unchanged', () => {
    expect(replaceDenied('tidak ada yang cocok', SAMPLE)).toBe('tidak ada yang cocok')
  })
})

describe('replaceDenied false-positive guards', () => {
  test('leaves quoted and backticked text untouched', () => {
    expect(replaceDenied('kata sandi "kata sandi" dan `kata sandi`', SAMPLE)).toBe('password "kata sandi" dan `kata sandi`')
  })

  test('skips entries listed as warn-only', () => {
    expect(replaceDenied('tahan dan kata sandi', SAMPLE, ['tahan'])).toBe('tahan dan password')
  })
})

describe('englishTermsFor switch', () => {
  test('returns the text unchanged when languageSwap is false', () => {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, 'kata sandi|password\n')
    expect(englishTermsFor('kata sandi', { languageDenylistFile: file, languageSwap: false })).toBe('kata sandi')
    expect(englishTermsFor('kata sandi', { languageDenylistFile: file })).toBe('password')
  })
})
