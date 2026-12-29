import { documentCapacity } from './document-capacity'

// Below this many UTF-16 code units the existing direct clone can still
// stage the canvas. Above it, allow one bounded block per receiver credit.
export const DIRECT_DOCUMENT_TEXT_UNITS = 32 * 1024 * 1024
export type DocumentText = { length: number; fragments?: number[] }
const chunkUnits = 512 * 1024
const invalid = () => new Error('文档准备分批文本无效')

// A wire with shared raster URIs omitted may have many tiny fragments.
// Pack across boundaries without first joining a document-sized string.
export function sendDocumentText(port: MessagePort, parts: string[], complete: () => void) {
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
      if (end === part.length) { index++; offset = 0 }
      else offset = end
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
  port: MessagePort, description: DocumentText, complete: (parts: string[]) => void, fail: (error: Error) => void,
) {
  const limit = documentCapacity().documentBytes
  const { length, fragments } = description
  if (!Number.isSafeInteger(length) || length > limit ||
      (fragments !== undefined && (!Array.isArray(fragments) || fragments.length < 2))) throw invalid()
  const lengths = fragments ?? [length]
  let total = 0
  for (const size of lengths) {
    if (!Number.isSafeInteger(size) || size <= 0) throw invalid()
    total += size
    if (total > length) throw invalid()
  }
  if (total <= DIRECT_DOCUMENT_TEXT_UNITS || (fragments && total === length)) throw invalid()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const parts: string[] = []
  let at = 0, part = ''
  port.onmessageerror = () => fail(invalid())
  port.onmessage = ({ data }) => {
    try {
      if (data?.at !== at || Object.keys(data).length !== 2) throw invalid()
      const expected = Math.min(chunkUnits, total - at)
      const block = data.text
      let text: string
      if (block instanceof Uint8Array) {
        if (block.byteLength < expected || block.byteLength > 3 * expected) throw invalid()
        try { text = decoder.decode(block) } catch { throw invalid() }
      } else if (typeof block === 'string') text = block
      else throw invalid()
      if (text.length !== expected) throw invalid()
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
