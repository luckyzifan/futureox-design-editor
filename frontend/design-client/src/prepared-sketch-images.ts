import type { DocumentText } from './document-text-transfer'

// Sketch keeps original archive members independently of paints. The whole
// compact table lies in one fragment, even when shared rasters are elided.
export type SketchImages = { fragment: number; start: number; lengths: Record<string, number> }
const marker = '"sketchAssetImageBytes":{'
const invalid = () => new Error('文档准备分批 Sketch 图片无效')
const table = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const member = (key: string) => key.startsWith('images/') && key.length <= 4096
const prefix = (key: string, first: boolean) => (first ? marker : '",') + JSON.stringify(key) + ':"'

function base64(piece: string, remaining: number) {
  const pad = piece.indexOf('=')
  return !/[^A-Za-z0-9+/=]/.test(piece) &&
    (pad < 0 || (remaining - pad <= 2 && /^=+$/.test(piece.slice(pad))))
}

// Compare against the validated source without stringifying the image data.
// Noncompact, reordered or otherwise different representations keep the
// ordinary header. Even individually small images can add up to a large table.
export function planSketchImages(source: string[], images: unknown, threshold: number): SketchImages | undefined {
  if (!table(images)) return
  const keys = Object.keys(images)
  let bytes = 0
  for (const key of keys) {
    const value = images[key]
    if (!member(key) || typeof value !== 'string' || !value.length || value.length % 4) return
    bytes += value.length
  }
  if (bytes <= threshold) return
  for (const [fragment, text] of source.entries()) {
    const start = text.indexOf(marker)
    if (start < 0) continue
    const lengths: Record<string, number> = Object.create(null)
    let at = start
    for (const key of keys) {
      const head = prefix(key, at === start)
      if (!text.startsWith(head, at)) return
      at += head.length
      const value = images[key] as string
      if (!text.startsWith(value, at) || !base64(value, value.length)) return
      lengths[key] = value.length
      at += value.length
    }
    if (text.startsWith('"}', at)) return { fragment, start, lengths }
    return
  }
}

// Match delimiters and names across arbitrary credit boundaries. Keep only
// slices of individual decoded blocks, never a slice of a flattened document.
export function sketchImageReader(
  plan: SketchImages, placeholder: unknown, text: DocumentText | undefined, threshold: number,
) {
  if (!text || !plan || Object.keys(plan).length !== 3 || !table(placeholder) || Object.keys(placeholder).length ||
      !table(plan.lengths) || !Number.isSafeInteger(plan.fragment) || plan.fragment < 0 ||
      !Number.isSafeInteger(plan.start) || plan.start < 0) throw invalid()
  const sizes = text.fragments ?? [text.length]
  if (plan.fragment >= sizes.length) throw invalid()
  const keys = Object.keys(plan.lengths)
  let bytes = 0, end = plan.start + 2
  for (const [i, key] of keys.entries()) {
    const size = plan.lengths[key]
    if (!member(key) || !Number.isSafeInteger(size) || size <= 0 || size % 4) throw invalid()
    bytes += size
    end += prefix(key, i === 0).length + size
    if (end > sizes[plan.fragment]) throw invalid()
  }
  if (bytes <= threshold) throw invalid()
  const images: Record<string, string> = {}
  let at = plan.start
  for (let i = 0; i < plan.fragment; i++) at += sizes[i]
  let index = 0, head = prefix(keys[0], true), value = '', padding = false
  return {
    read(offset: number, block: string) {
      while (head || index < keys.length) {
        const from = at - offset
        if (from >= block.length) return
        if (from < 0) throw invalid()
        if (head) {
          const count = Math.min(head.length, block.length - from)
          if (!block.startsWith(head.slice(0, count), from)) throw invalid()
          head = head.slice(count)
          at += count
          continue
        }
        const key = keys[index], remaining = plan.lengths[key] - value.length
        const piece = block.slice(from, from + remaining)
        if (!base64(piece, remaining) || (padding && piece !== '=')) throw invalid()
        padding = piece.endsWith('=')
        at += piece.length
        value += piece
        if (piece.length === remaining) {
          images[key] = value
          value = ''
          padding = false
          head = ++index < keys.length ? prefix(keys[index], false) : '"}'
        }
      }
    },
    finish() {
      if (head || index !== keys.length) throw invalid()
      return images
    },
  }
}
