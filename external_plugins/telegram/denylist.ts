import { readFileSync } from 'fs'

export type DenyEntry = { phrase: string; english: string }


const reportedUnreadable = new Set<string>()

export function parseDenylist(text: string): DenyEntry[] {
  const entries: DenyEntry[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const bar = line.indexOf('|')
    if (bar === -1) continue
    const phrase = line.slice(0, bar).trim()
    const english = line.slice(bar + 1).trim()
    if (phrase === '' || english === '') continue
    entries.push({ phrase, english })
  }
  return entries
}

export function findDenied(text: string, entries: DenyEntry[]): DenyEntry[] {
  return entries.filter(e => phraseRegex(e.phrase).test(text))
}

function phraseRegex(phrase: string): RegExp {
  const body = phrase
    .split(/\s+/)
    .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+')
  return new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'iu')
}

export function languageNote(found: DenyEntry[]): string {
  const pairs = found.map(e => `"${e.phrase}" -> "${e.english}"`).join('; ')
  return found.length ? `possible translated term: ${pairs}` : ''
}

export function denylistFile(c: { languageDenylistFile?: string }): string {
  if (c.languageDenylistFile === '') return ''
  return c.languageDenylistFile || ''
}

export function loadDenylist(file: string): DenyEntry[] {
  if (file === '') return []
  try {
    return parseDenylist(readFileSync(file, 'utf8'))
  } catch {
    if (!reportedUnreadable.has(file)) {
      reportedUnreadable.add(file)
      process.stderr.write(`telegram channel: language denylist not readable, replies are not checked: ${file}\n`)
    }
    return []
  }
}

export function languageNoteFor(text: string, c: { languageDenylistFile?: string }): string {
  const found = findDenied(text, loadDenylist(denylistFile(c)))
  return found.length ? languageNote(found) : ''
}

const QUOTED = /(```[\s\S]*?```|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”)/

export function replaceDenied(text: string, entries: DenyEntry[], skip: string[] = []): string {
  const skipped = new Set(skip.map(s => s.toLowerCase()))
  const swap = [...entries]
    .filter(e => !skipped.has(e.phrase.toLowerCase()))
    .sort((a, b) => b.phrase.length - a.phrase.length)
  return text
    .split(QUOTED)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : swap.reduce((t, e) => t.replace(new RegExp(phraseRegex(e.phrase).source, 'giu'), () => e.english), part),
    )
    .join('')
}

export function englishTermsFor(text: string, c: { languageDenylistFile?: string; languageSwapSkip?: string[]; languageSwap?: boolean }): string {
  if (c.languageSwap === false) return text
  return replaceDenied(text, loadDenylist(denylistFile(c)), c.languageSwapSkip ?? [])
}
