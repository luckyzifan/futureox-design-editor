/** Classify a Sketch admission failure so open can locate a library without guessing. */
export type SketchLibraryGap = {
  kind: 'symbol' | 'style'
  /** A local .sketch library can still be attached. Unread members are not a located absence. */
  canAttach: boolean
}

export type SketchOpenBlock =
  | SketchLibraryGap
  | { kind: 'corrupt' | 'unmapped'; canAttach: false }

export function sketchLibraryGap(error: string): SketchLibraryGap | null {
  const block = sketchOpenBlock(error)
  return block && (block.kind === 'symbol' || block.kind === 'style') ? block : null
}

/** A diagnosis can name the other two failures in order to exclude them. */
function affirms(text: string, phrase: string): boolean {
  let from = 0
  while (from < text.length) {
    const at = text.indexOf(phrase, from)
    if (at < 0) return false
    const before = text.slice(Math.max(0, at - 12), at).toLowerCase()
    if (!/不是\s*$/.test(before) && !/\b(?:not|isn't|is not)\s+(?:a\s+)?$/.test(before)) return true
    from = at + phrase.length
  }
  return false
}

function affirmsEnglish(text: string, pattern: RegExp): boolean {
  const match = pattern.exec(text)
  if (!match) return false
  const before = text.slice(Math.max(0, match.index - 12), match.index).toLowerCase()
  return !/\b(?:not|isn't|is not)\s+(?:a\s+)?$/.test(before)
}

export function sketchOpenBlock(error: string): SketchOpenBlock | null {
  const text = error.trim()
  if (!text) return null
  const symbol =
    affirms(text, '缺失的外部库符号') ||
    affirmsEnglish(text, /missing external(?: library)? symbol|requires an embedded symbol master|embedded symbol master requires/i)
  const style =
    affirms(text, '缺失的外部库样式') ||
    affirmsEnglish(text, /missing external(?: library)? style|shared\s+\w*style\b.*is not embedded/i)
  if (symbol || style) {
    return {
      kind: symbol ? 'symbol' : 'style',
      canAttach: !/未展开|over the current entry limit|beyond the current entry limit|was not expanded|exceeds the current entry limit/i.test(text),
    }
  }
  if (affirms(text, '损坏的覆盖引用') || /could not be resolved/i.test(text)) return { kind: 'corrupt', canAttach: false }
  if (affirms(text, '无法映射的字段') || /no supported editable mapping/i.test(text)) return { kind: 'unmapped', canAttach: false }
  return null
}
