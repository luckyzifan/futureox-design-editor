import type { sketchImageReader } from './prepared-sketch-images'
import type { InlineFont, inlineFontReader } from './prepared-inline-fonts'
import { documentCapacity, utf8Bytes } from './document-capacity'
import { detachStandaloneBuffer } from './replace-root-document-id'

// Below this many UTF-16 code units the existing direct clone can still
// stage the canvas. Above it, allow one bounded block per receiver credit.
export const DIRECT_DOCUMENT_TEXT_UNITS = 32 * 1024 * 1024
// Sending the same images in the JSON and again in a table or row
// would exceed the direct limit for these bytes alone.
export const DIRECT_IMAGE_UNITS = DIRECT_DOCUMENT_TEXT_UNITS / 2
export const ROW_MEDIA_BYTES = 320 * 1024
// Bound the number of descriptors and credits for thumbnail collections.
// Four images above this floor cannot share a single ordinary media batch.
export const IMAGE_COLLECTION_FLOOR = ROW_MEDIA_BYTES / 4
export type DocumentText = { length: number; fragments?: number[] }
const chunkUnits = 512 * 1024
const invalid = () => new Error('文档准备分批文本无效')

// Derive continuation sizes from the validated span on both peers. The
// sender cannot request a larger block or move the end of a face.
function fontCredit(slot: InlineFont | undefined, at: number) {
  if (!slot || at < slot.start) return 0
  return slot.chunked ? Math.min(chunkUnits, slot.start + slot.length - at) : slot.length
}

// A medium ASCII image and the small JSON gap following it can share
// one credit. Both peers derive the boundary from the validated spans.
// Never pair a continuation, a partial gap or a credited font.
function pairedGap(index: number, offset: number, size: number, gap: number, untilFont: number) {
  return index % 2 === 1 && !offset && size <= ROW_MEDIA_BYTES && gap <= 16 * 1024 &&
    size + gap <= Math.min(chunkUnits, untilFont) ? gap : 0
}

// A wire with shared raster URIs omitted may have many tiny fragments.
// Pack across boundaries without first joining a document-sized string.
export function sendDocumentText(
  port: MessagePort, parts: string[], complete: () => void, isolated?: { start: number; end: number },
  fonts?: { slots: InlineFont[]; payloads: string[] },
) {
  const encoder = new TextEncoder()
  let at = 0, index = 0, offset = 0, nextFont = 0
  port.onmessage = ({ data }) => {
    if (data?.at !== at) {
      port.postMessage(null)
      port.close()
      return
    }
    const font = fonts?.slots[nextFont]
    const faceUnits = fontCredit(font, at)
    const untilFont = (font?.start ?? Infinity) - at
    const limit = faceUnits || Math.min(chunkUnits, untilFont)
    const gap = isolated && index >= isolated.start && index < isolated.end
      ? pairedGap(index - isolated.start, offset, parts[index].length, parts[index + 1]?.length, untilFont) : 0
    let text = ''
    while (index < parts.length && text.length < limit) {
      const part = parts[index]
      const end = Math.min(part.length, offset + limit - text.length)
      text += part.slice(offset, end)
      if (end === part.length) {
        index++; offset = 0
        // Decode inline images independently so adjacent Unicode text
        // cannot widen their ASCII backing strings in the receiver.
        if (isolated && index >= isolated.start && index <= isolated.end) break
      } else offset = end
    }
    // Transferring ownership avoids Chromium retaining large serialized
    // strings. UTF-8 would replace a lone surrogate (including half a
    // split pair), so use a bounded string clone for those blocks.
    if (faceUnits && font && fonts) {
      // Send the already-validated, one-byte face instead of cloning all
      // fonts in the header or widening it with adjacent Unicode JSON.
      const from = at - font.start
      port.postMessage({ at, font: fonts.payloads[nextFont].slice(from, from + faceUnits) })
      if (from + faceUnits === font.length) nextFont++
    } else if (gap) {
      const suffix = parts[index++]
      if ((suffix as string & { isWellFormed?(): boolean }).isWellFormed?.()) {
        // Encode separately: joining first widens the entire ASCII image.
        const tail = encoder.encode(suffix)
        const bytes = new Uint8Array(text.length + tail.length)
        const { read, written } = encoder.encodeInto(text, bytes)
        if (read !== text.length || written !== text.length) { port.postMessage(null); port.close(); return }
        bytes.set(tail, text.length)
        port.postMessage({ at, text: bytes }, [bytes.buffer])
      } else port.postMessage({ at, text: text + suffix })
    } else if ((text as string & { isWellFormed?(): boolean }).isWellFormed?.()) {
      const bytes = encoder.encode(text)
      port.postMessage({ at, text: bytes }, [bytes.buffer])
    } else port.postMessage({ at, text })
    at += text.length + gap
    if (index === parts.length) {
      port.onmessage = null
      complete()
    }
  }
}

// Validate transport bounds before decoding, then exact code-unit counts.
// A leading U+FEFF in any block is part of the original source.
export function receiveDocumentText(
  port: MessagePort, description: DocumentText, complete: (parts: string[]) => void, fail: (error: Error, overBudget?: true) => void,
  partition?: {
    fragment: number; lengths: number[]
    validateBlock: (index: number, offset: number, text: string) => string | undefined
  },
  fonts?: ReturnType<typeof inlineFontReader>,
  sketch?: ReturnType<typeof sketchImageReader>,
) {
  const limit = documentCapacity().documentBytes
  const { length, fragments } = description
  if (!Number.isSafeInteger(length) || length > limit ||
      (fragments !== undefined && (!Array.isArray(fragments) || fragments.length < 2))) throw invalid()
  // A local partition keeps every unit. Wire fragments account for ASCII
  // data omitted and delivered later in the raster table.
  let lengths = fragments ?? [length]
  let total = 0
  for (const size of lengths) {
    if (!Number.isSafeInteger(size) || size <= 0) throw invalid()
    total += size
    if (total > length) throw invalid()
  }
  if (fragments && total === length) throw invalid()
  const append = sketch?.read
  // Only the fragment containing the node table needs isolated image
  // blocks. Pack the other gaps between elided raster values as usual.
  let start = 0, end = 0, inlineUnits = 0
  if (partition) {
    const { fragment, lengths: inner } = partition
    if (!Number.isSafeInteger(fragment) || fragment < 0 || fragment >= lengths.length ||
        inner.some(n => !Number.isSafeInteger(n) || n <= 0) ||
        inner.reduce((sum, n) => sum + n, 0) !== lengths[fragment]) throw invalid()
    for (let i = 0; i < fragment; i++) start += lengths[i]
    end = start + lengths[fragment]
    // Count only the isolated image payloads. A Sketch table in this
    // fragment must be disjoint, even before the first credit is issued.
    let cursor = 0
    for (let i = 1; i < inner.length; i += 2) {
      cursor += inner[i - 1]
      if (sketch?.fragment === fragment && cursor < sketch.end && cursor + inner[i] > sketch.start) throw invalid()
      cursor += inner[i]
      inlineUnits += inner[i]
    }
    lengths = lengths.slice()
    lengths.splice(fragment, 1, ...inner)
  }
  // Only a mixed inline paint stream can also charge the exact ASCII
  // span reserved for later raster credits on a short reply.
  const imageUnits = (sketch?.imageUnits ?? 0) + inlineUnits
  if (total <= DIRECT_DOCUMENT_TEXT_UNITS && !fonts?.hasChunkedFace && imageUnits <= DIRECT_IMAGE_UNITS) {
    const rasterUnits = length - total
    if (!inlineUnits || length > DIRECT_DOCUMENT_TEXT_UNITS || rasterUnits > DIRECT_IMAGE_UNITS ||
        imageUnits + rasterUnits <= DIRECT_IMAGE_UNITS) throw invalid()
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const parts: string[] = []
  // Count at least one byte for each outstanding UTF-16 unit, including
  // any elided ASCII raster data. Charge only the extra bytes as they arrive.
  let minimumBytes = length, previousHigh = false
  let at = 0, part = ''
  port.onmessageerror = () => fail(invalid())
  port.onmessage = ({ data }) => {
    try {
      const block = data?.text
      const local = at >= start && at < end ? partition : undefined
      const remaining = local ? lengths[parts.length] - part.length : (at < start ? start : total) - at
      const font = fonts?.current()
      const faceUnits = fontCredit(font, at)
      const untilFont = (font?.start ?? Infinity) - at
      const gap = local ? pairedGap(parts.length - local.fragment, part.length, remaining, lengths[parts.length + 1], untilFont) : 0
      const expected = faceUnits || Math.min(chunkUnits, remaining + gap, untilFont)
      if (expected <= 0 || expected > remaining + gap) throw invalid()
      let text: string, bytes: number, suffix = ''
      try {
        if (data?.at !== at || Object.keys(data).length !== 2) throw invalid()
        if (faceUnits) {
          if (typeof data.font !== 'string' || data.font.length !== expected) throw invalid()
          text = data.font
          bytes = expected // ASCII checked below before any subsequent credit
        } else if (block instanceof Uint8Array) {
          bytes = block.byteLength
          if (!(block.buffer instanceof ArrayBuffer) || block.buffer.byteLength !== bytes ||
              bytes < expected || bytes > 3 * expected) throw invalid()
          // Decode at the ASCII byte boundary so Unicode in the gap
          // cannot widen the image string retained by the paint.
          try {
            text = decoder.decode(gap ? block.subarray(0, remaining) : block)
            if (gap) suffix = decoder.decode(block.subarray(remaining))
          } catch { throw invalid() }
          if (text.length !== expected - gap || suffix.length !== gap) throw invalid()
        } else if (typeof block === 'string' && block.length === expected) {
          text = gap ? block.slice(0, remaining) : block
          if (gap) suffix = block.slice(remaining)
          bytes = utf8Bytes(block)
        } else throw invalid()
      } finally {
        // The decoder is synchronous. Retire the private transfer before
        // granting another credit or delivering an error to the caller.
        if (block instanceof Uint8Array) detachStandaloneBuffer(block)
      }
      // A pair split across two string blocks costs four UTF-8 bytes,
      // while each isolated half was counted as a three-byte replacement.
      const ending = suffix || text
      const first = text.charCodeAt(0), last = ending.charCodeAt(ending.length - 1)
      if (previousHigh && first >= 0xdc00 && first <= 0xdfff) bytes -= 2
      previousHigh = last >= 0xd800 && last <= 0xdbff
      minimumBytes += bytes - expected
      if (minimumBytes > limit) {
        port.onmessage = port.onmessageerror = null
        fail(new Error(`DOCUMENT_RESOURCE_LIMIT: streamed document exceeds the ${limit}-byte allowance`), true)
        return
      }
      const fontBlock = fonts?.read(text, faceUnits > 0, part)
      if (fontBlock) text = fontBlock.block
      const match = local?.validateBlock(parts.length - local.fragment, part.length, text)
      for (let offset = 0; offset < text.length;) {
        const end = Math.min(text.length, offset + lengths[parts.length] - part.length)
        const piece = text.slice(offset, end)
        if (append) {
          const length = part.length + piece.length
          part = append(at + offset, piece, part)
          if (part.length !== length) throw invalid()
        } else part += piece
        if (fontBlock?.joined !== undefined) {
          if (fontBlock.joined.length !== part.length) throw invalid()
          part = fontBlock.joined
        }
        offset = end
        if (part.length === lengths[parts.length]) {
          // Release the incoming image as soon as the last block matches,
          // before accumulating the rest of a large document.
          if (match !== undefined && match.length !== part.length) throw invalid()
          parts.push(match ?? part)
          part = ''
        }
      }
      if (gap && local) {
        fonts?.read(suffix, false)
        local.validateBlock(parts.length - local.fragment, 0, suffix)
        const tail = append ? append(at + text.length, suffix, '') : suffix
        if (tail.length !== suffix.length) throw invalid()
        parts.push(tail)
      }
      at += expected
      if (at < total) port.postMessage({ at })
      else {
        port.onmessage = port.onmessageerror = null
        complete(parts)
      }
    } catch (error) { fail(error instanceof Error ? error : invalid()) }
  }
  port.postMessage({ at })
}
