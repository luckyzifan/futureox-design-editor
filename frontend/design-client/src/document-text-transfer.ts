import { documentCapacity, utf8Bytes } from './document-capacity'
import { detachStandaloneBuffer } from './replace-root-document-id'

// Below this many UTF-16 code units the existing direct clone can still
// stage the canvas. Above it, allow one bounded block per receiver credit.
export const DIRECT_DOCUMENT_TEXT_UNITS = 32 * 1024 * 1024
export type DocumentText = { length: number; fragments?: number[] }
const chunkUnits = 512 * 1024
const invalid = () => new Error('文档准备分批文本无效')

// A wire with shared raster URIs omitted may have many tiny fragments.
// Pack across boundaries without first joining a document-sized string.
export function sendDocumentText(port: MessagePort, parts: string[], complete: () => void, separateParts = false) {
  const encoder = new TextEncoder()
  let at = 0, index = 0, offset = 0
  port.onmessage = ({ data }) => {
    if (data?.at !== at) {
      port.postMessage(null)
      port.close()
      return
    }
    let text = ''
    while (index < parts.length && text.length < chunkUnits) {
      const part = parts[index]
      const end = Math.min(part.length, offset + chunkUnits - text.length)
      text += part.slice(offset, end)
      if (end === part.length) {
        index++; offset = 0
        // Decode inline images independently so adjacent Unicode text
        // cannot widen their ASCII backing strings in the receiver.
        if (separateParts) break
      } else offset = end
    }
    // Transferring ownership avoids Chromium retaining large serialized
    // strings. UTF-8 would replace a lone surrogate (including half a
    // split pair), so use a bounded string clone for those blocks.
    if ((text as string & { isWellFormed?(): boolean }).isWellFormed?.()) {
      const bytes = encoder.encode(text)
      port.postMessage({ at, text: bytes }, [bytes.buffer])
    } else port.postMessage({ at, text })
    at += text.length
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
  partition?: { lengths: number[]; validateBlock: (index: number, offset: number, text: string) => void },
) {
  const limit = documentCapacity().documentBytes
  const { length, fragments } = description
  if (!Number.isSafeInteger(length) || length > limit ||
      (fragments !== undefined && (!Array.isArray(fragments) || fragments.length < 2))) throw invalid()
  // A local partition keeps every unit. Wire fragments account for ASCII
  // data omitted and delivered later in the raster table.
  const lengths = partition?.lengths ?? fragments ?? [length]
  let total = 0
  for (const size of lengths) {
    if (!Number.isSafeInteger(size) || size <= 0) throw invalid()
    total += size
    if (total > length) throw invalid()
  }
  if (partition && (fragments || total !== length)) throw invalid()
  if (total <= DIRECT_DOCUMENT_TEXT_UNITS || (fragments && total === length)) throw invalid()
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
      const expected = Math.min(chunkUnits, partition ? lengths[parts.length] - part.length : total - at)
      let text: string, bytes: number
      try {
        if (data?.at !== at || Object.keys(data).length !== 2) throw invalid()
        if (block instanceof Uint8Array) {
          bytes = block.byteLength
          if (!(block.buffer instanceof ArrayBuffer) || block.buffer.byteLength !== bytes ||
              bytes < expected || bytes > 3 * expected) throw invalid()
          try { text = decoder.decode(block) } catch { throw invalid() }
          if (text.length !== expected) throw invalid()
        } else if (typeof block === 'string' && block.length === expected) {
          text = block
          bytes = utf8Bytes(block)
        } else throw invalid()
      } finally {
        // The decoder is synchronous. Retire the private transfer before
        // granting another credit or delivering an error to the caller.
        if (block instanceof Uint8Array) detachStandaloneBuffer(block)
      }
      // A pair split across two string blocks costs four UTF-8 bytes,
      // while each isolated half was counted as a three-byte replacement.
      const first = text.charCodeAt(0), last = text.charCodeAt(text.length - 1)
      if (previousHigh && first >= 0xdc00 && first <= 0xdfff) bytes -= 2
      previousHigh = last >= 0xd800 && last <= 0xdbff
      minimumBytes += bytes - expected
      if (minimumBytes > limit) {
        port.onmessage = port.onmessageerror = null
        fail(new Error(`DOCUMENT_RESOURCE_LIMIT: streamed document exceeds the ${limit}-byte allowance`), true)
        return
      }
      partition?.validateBlock(parts.length, part.length, text)
      for (let offset = 0; offset < text.length;) {
        const end = Math.min(text.length, offset + lengths[parts.length] - part.length)
        part += text.slice(offset, end)
        offset = end
        if (part.length === lengths[parts.length]) { parts.push(part); part = '' }
      }
      at += text.length
      if (at < total) port.postMessage({ at })
      else {
        port.onmessage = port.onmessageerror = null
        complete(parts)
      }
    } catch (error) { fail(error instanceof Error ? error : invalid()) }
  }
  port.postMessage({ at })
}
