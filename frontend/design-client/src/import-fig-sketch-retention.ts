import type { DesignDocument, TextParagraph } from './model'

export type SketchLineBoxBaseline = 'nearest-point' | 'sketch-font-leading' | 'sketch-fixed-advance'

export type RetainedFigMeta = {
  lineBoxBaselines: Map<string, SketchLineBoxBaseline>
  fallbackWeights: Map<string, number>
  sketchBackdropEffects: Map<string, number[]>
}

function emptyRetained(): RetainedFigMeta {
  return {
    lineBoxBaselines: new Map(),
    fallbackWeights: new Map(),
    sketchBackdropEffects: new Map(),
  }
}

function validGuidKey(key: string): boolean {
  return key.length <= 40 && key.includes(':')
}

export function parseRetainedFigMeta(files: Record<string, Uint8Array>, futureoxArchive: boolean): RetainedFigMeta {
  const out = emptyRetained()
  const meta = files['meta.json']
  if (!futureoxArchive || !meta || meta.byteLength > 64 * 1024) return out
  let parsed: Record<string, unknown> | null = null
  try {
    const value = JSON.parse(new TextDecoder().decode(meta))
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>
    }
  } catch {
    return out
  }
  if (!parsed) return out

  const rawBaselines = parsed.futureox_text_line_box_baselines
  if (rawBaselines && typeof rawBaselines === 'object' && !Array.isArray(rawBaselines)) {
    for (const [key, value] of Object.entries(rawBaselines as Record<string, unknown>).slice(0, 512)) {
      if (!validGuidKey(key)) continue
      if (value === 'nearest-point' || value === 'sketch-font-leading' || value === 'sketch-fixed-advance') {
        out.lineBoxBaselines.set(key, value)
      }
    }
  }

  const rawWeights = parsed.futureox_text_fallback_weights
  if (rawWeights && typeof rawWeights === 'object' && !Array.isArray(rawWeights)) {
    for (const [key, value] of Object.entries(rawWeights as Record<string, unknown>).slice(0, 512)) {
      if (!validGuidKey(key)) continue
      if (typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 1000) {
        out.fallbackWeights.set(key, value)
      }
    }
  }

  const rawBackdrops = parsed.futureox_sketch_backdrop_effects
  if (rawBackdrops && typeof rawBackdrops === 'object' && !Array.isArray(rawBackdrops)) {
    for (const [key, value] of Object.entries(rawBackdrops as Record<string, unknown>).slice(0, 512)) {
      if (!validGuidKey(key) || !Array.isArray(value)) continue
      const indices: number[] = []
      for (const item of value.slice(0, 32)) {
        if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && item < 32 && !indices.includes(item)) {
          indices.push(item)
        }
      }
      if (indices.length) out.sketchBackdropEffects.set(key, indices)
    }
  }

  return out
}

export function hasFiniteFigMaxWidth(record: { maxSize?: { value?: { x?: unknown } } } | null | undefined): boolean {
  const x = record?.maxSize?.value?.x
  return typeof x === 'number' && Number.isFinite(x) && x >= 0.01 && x < 1e7
}

function expandUtf16StyleIds(text: string, ids: readonly number[]): readonly number[] {
  if (!ids.length || ids.length >= text.length) return ids
  const expanded: number[] = []
  let count = 0
  for (const ch of text) {
    if (count === ids.length) break
    const id = ids[count++]
    expanded.push(id)
    if (ch.length === 2) expanded.push(id)
  }
  return count === ids.length ? expanded : ids
}

function isParagraphStart(text: string, start: number): boolean {
  if (start === 0) return true
  if (start < 0 || start > text.length) return false
  const prev = text[start - 1]
  return prev === '\n' || prev === '\r' || prev === '\u2028' || prev === '\u2029'
}

export function applyRetainedFigMeta(
  doc: DesignDocument,
  records: Map<string, Record<string, unknown>>,
  ids: Map<string, string>,
  futureoxArchive: boolean,
  retained: RetainedFigMeta,
) {
  if (!futureoxArchive) return

  for (const [key, indices] of retained.sketchBackdropEffects) {
    const nodeId = ids.get(key)
    const node = nodeId ? doc.nodes[nodeId] : undefined
    if (!node || !Array.isArray(node.effects)) continue
    for (const idx of indices) {
      const effect = node.effects[idx]
      if (effect && effect.kind === 'background-blur' && !effect.gradientBlur) {
        effect.sketchBackdrop = true
      }
    }
  }

  for (const [key, weight] of retained.fallbackWeights) {
    const nodeId = ids.get(key)
    const node = nodeId ? doc.nodes[nodeId] : undefined
    const style = node?.textStyle
    if (!node || node.kind !== 'text' || !style || style.fontId !== 'default') continue
    const runs = node.textRuns ?? []
    const singleUnresolved = runs.every(
      run =>
        (!run.fontId || run.fontId === 'default') &&
        (run.weight === undefined || Math.abs(run.weight - style.weight) < 1e-6),
    )
    if (!singleUnresolved) continue
    style.weight = weight
    for (const run of runs) delete run.weight
  }

  let restoredParagraph = false
  for (const key of retained.lineBoxBaselines.keys()) {
    const nodeId = ids.get(key)
    const node = nodeId ? doc.nodes[nodeId] : undefined
    const record = records.get(key)
    if (!node || node.kind !== 'text' || !node.textRuns?.length || !record) continue
    const td = record.textData as { characterStyleIDs?: unknown; styleOverrideTable?: unknown } | undefined
    if (!td || !Array.isArray(td.characterStyleIDs) || !Array.isArray(td.styleOverrideTable)) continue
    const styleIds = expandUtf16StyleIds(node.text, td.characterStyleIDs as number[])
    const styleTable = new Map<number, Record<string, unknown>>()
    for (const entry of td.styleOverrideTable) {
      if (entry && typeof entry === 'object' && typeof (entry as { styleID?: unknown }).styleID === 'number') {
        styleTable.set((entry as { styleID: number }).styleID, entry as Record<string, unknown>)
      }
    }
    const baseStyle = node.textStyle
    const layerAlign = baseStyle?.align ?? 'start'
    const layerSpacing = baseStyle?.paragraphSpacing ?? 0
    const layerIndent = baseStyle?.paragraphIndent ?? 0
    for (const run of node.textRuns) {
      if (!isParagraphStart(node.text, run.start)) continue
      const styleId = styleIds[run.start]
      if (typeof styleId !== 'number' || styleId === 0) continue
      const entry = styleTable.get(styleId)
      const lh = entry?.lineHeight as { units?: unknown; value?: unknown } | undefined
      if (!lh || lh.units !== 'PIXELS' || typeof lh.value !== 'number') continue
      if (!Number.isFinite(lh.value) || lh.value <= 0 || lh.value > 10000) continue
      const pixels = lh.value
      if (run.paragraph) {
        run.paragraph.minimumLineHeight = pixels
        run.paragraph.maximumLineHeight = pixels
      } else {
        const paragraph: TextParagraph = {
          align: layerAlign,
          minimumLineHeight: pixels,
          maximumLineHeight: pixels,
          spacing: layerSpacing,
          indent: layerIndent,
        }
        run.paragraph = paragraph
      }
      delete run.lineHeight
      restoredParagraph = true
    }
  }
  if (restoredParagraph && doc.schemaVersion < 20) {
    doc.schemaVersion = 20
  }
}
