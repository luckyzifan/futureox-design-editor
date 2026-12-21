/** HarfBuzz/OpenType feature syntax shared by model validation and the inspector.
 * Mirrors `harfrust::Feature::from_str`: an optional +/- prefix, a 1..4 character
 * ASCII tag (optionally quoted and padded with ASCII whitespace), optional cluster
 * indices (`[start]`, `[start:end]`, `[start:]`, `[]`), and an optional numeric or
 * on/off value. The kernel validates the same grammar through harfrust. */
export const MAX_OPENTYPE_FEATURE_LENGTH = 32

export type ParsedOpenTypeFeature = { tag: string; enabled: boolean }

const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r'
const isTagChar = (ch: string) => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_'

export function parseOpenTypeFeature(raw: string): ParsedOpenTypeFeature | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  let i = 0
  let value = 1
  if (raw[i] === '-' || raw[i] === '+') {
    value = raw[i] === '-' ? 0 : 1
    i++
  }
  const skipSpace = () => { while (i < raw.length && isSpace(raw[i])) i++ }
  skipSpace()
  const quote = raw[i] === "'" || raw[i] === '"' ? raw[i++] : undefined
  const tagStart = i
  while (i < raw.length && isTagChar(raw[i])) i++
  const tag = raw.slice(tagStart, i)
  if (!tag.length || tag.length > 4) return null
  if (quote) {
    if (raw[i] !== quote) return null
    i++
  }
  skipSpace()
  if (raw[i] === '[') {
    i++
    const readInt = (): { ok: true; value?: number } | { ok: false } => {
      const start = i
      if (raw[i] === '+' || raw[i] === '-') i++
      const digits = i
      while (i < raw.length && raw[i] >= '0' && raw[i] <= '9') i++
      if (i === digits) {
        i = start
        return { ok: true }
      }
      const parsed = Number(raw.slice(start, i))
      if (!Number.isSafeInteger(parsed) || parsed < -2147483648 || parsed > 2147483647) return { ok: false }
      return { ok: true, value: parsed }
    }
    const start = readInt()
    if (!start.ok) return null
    if (raw[i] === ':' || raw[i] === ';') {
      i++
      const end = readInt()
      if (!end.ok) return null
    }
    if (raw[i] !== ']') return null
    i++
  }
  let hadEqual = false
  if (raw[i] === '=') {
    hadEqual = true
    i++
  }
  let parsedValue: number | undefined
  const numberStart = i
  if (raw[i] === '+' || raw[i] === '-') i++
  const digits = i
  while (i < raw.length && raw[i] >= '0' && raw[i] <= '9') i++
  if (i > digits) {
    const parsed = Number(raw.slice(numberStart, i))
    if (!Number.isSafeInteger(parsed) || parsed < -2147483648 || parsed > 2147483647) return null
    parsedValue = parsed
  } else {
    i = numberStart
    while (i < raw.length && isSpace(raw[i])) i++
    const boolStart = i
    while (i < raw.length && ((raw[i] >= 'a' && raw[i] <= 'z') || (raw[i] >= 'A' && raw[i] <= 'Z'))) i++
    const word = raw.slice(boolStart, i).toLowerCase()
    if (word === 'on') parsedValue = 1
    else if (word === 'off') parsedValue = 0
    else i = boolStart
  }
  if (hadEqual && parsedValue === undefined) return null
  if (parsedValue !== undefined) value = parsedValue
  skipSpace()
  if (i !== raw.length) return null
  return { tag, enabled: value !== 0 }
}

/** Kernel text-style features also cap each entry at 32 printable ASCII bytes. */
export function validOpenTypeFeature(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_OPENTYPE_FEATURE_LENGTH &&
    /^[\x21-\x7e]+$/.test(raw) && parseOpenTypeFeature(raw) !== null
}
