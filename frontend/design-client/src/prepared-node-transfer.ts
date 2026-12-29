import { DIRECT_DOCUMENT_TEXT_UNITS, receiveDocumentText, sendDocumentText, type DocumentText } from './document-text-transfer'
import type { DesignDocument, DesignNode, Paint } from './model'
import { isEmbeddedRasterUri } from './embedded-raster'
import { freezeTrustedJsonDocumentInTasks } from './immutable-document'
import { isRasterReference } from './raster-assets'

const maxRows = 1024
const targetBytes = 320 * 1024
type Prepared = { document: DesignDocument; validatedJson: string }
type WireParts = { parts: string[]; length: number }
type Stream = {
  nodeCount: number; rasterCount?: number; port: MessagePort
  wire?: WireParts
  text?: DocumentText
}

// This is also the upper bound for speculative canvas staging. Keep smaller
// wires intact so the first canvas can still start before all rows arrive.
export const SPECULATIVE_STAGE_CANVAS_MAX_BYTES = DIRECT_DOCUMENT_TEXT_UNITS

// Preserve the actual validated text, including whitespace, number spelling
// and extension fields. Elide only exact, unescaped matches in table order.
// Other encodings or key orders simply keep the original wire.
function splitWire(json: string, assets: Record<string, string>, keys: string[]): WireParts | undefined {
  const parts: string[] = []
  let at = 0
  for (const key of keys) {
    const prefix = '"' + key + '":"'
    const start = json.indexOf(prefix, at)
    const value = start + prefix.length
    if (start < 0 || !json.startsWith(assets[key], value) || json[value + assets[key].length] !== '"') return
    parts.push(json.slice(at, value))
    at = value + assets[key].length
  }
  parts.push(json.slice(at))
  return { parts, length: json.length }
}

// Embedded image and video data is ASCII. Read lengths without serializing a
// second copy of the row. Overrides may contain unrelated property values.
function mediaBytes(row: DesignNode) {
  let total = 0
  function add(paint?: Paint) {
    if (typeof paint?.image === 'string') total += paint.image.length
    if (typeof paint?.video === 'string') total += paint.video.length
  }
  function count(fills: unknown, strokes: unknown) {
    if (Array.isArray(fills)) for (const fill of fills) add(fill)
    if (Array.isArray(strokes)) for (const stroke of strokes) add(stroke?.paint)
  }
  count(row.fills, row.strokes)
  if (row.instance?.overrides) {
    for (const fields of Object.values(row.instance.overrides)) count(fields?.fills, fields?.strokes)
  }
  return total
}

// Keep each authored entry intact. One entry larger than the target always
// travels alone, even when all the other rows in a document are tiny.
function batch<T>(table: Record<string, T>, ids: string[], start: number, limit: number, size: (entry: T) => number) {
  const block: Record<string, T> = Object.create(null)
  let bytes = 0, end = start
  while (end < ids.length && end - start < limit) {
    const id = ids[end], entry = table[id]
    const cost = size(entry)
    if (end !== start && bytes + cost > targetBytes) break
    block[id] = entry
    end++
    bytes += cost
    if (bytes >= targetBytes) break
  }
  return { block, count: end - start }
}

/** A fresh, single-use worker owns the validated graph. Send the root once
 * and allow one batch per receiver credit. The port is outside the document,
 * so authored fields can never select the transport. */
export function postPrepared<T extends Prepared>(result: T, wrap: (value: T) => unknown) {
  const { document, validatedJson } = result
  const { nodes, designSystem } = document
  const ids = Object.keys(nodes)
  const assets = designSystem?.rasterAssets ?? {}
  const keys = Object.keys(assets)
  let assetBytes = 0
  for (const key of keys) assetBytes += assets[key].length
  if (validatedJson.length <= DIRECT_DOCUMENT_TEXT_UNITS && ids.length <= maxRows && assetBytes <= targetBytes) {
    let bytes = assetBytes
    if (validatedJson.length > targetBytes) {
      for (const id of ids) {
        bytes += mediaBytes(nodes[id])
        if (bytes > targetBytes) break
      }
    }
    if (bytes <= targetBytes) {
      self.postMessage(wrap(result))
      return
    }
  }
  const { port1, port2 } = new MessageChannel()
  const rasterCount = keys.length
  const total = rasterCount + ids.length
  const rows = Math.min(maxRows, Math.max(32, Math.floor(targetBytes * ids.length / Math.max(1, validatedJson.length - assetBytes))))
  let offset = 0
  const sendRows = ({ data }: MessageEvent) => {
    if (data !== offset || offset >= total) {
      port1.postMessage(null)
      port1.close()
      return
    }
    if (offset < rasterCount) {
      const { block, count } = batch(assets, keys, offset, maxRows, uri => uri.length)
      port1.postMessage({ offset, rasters: block })
      offset += count
    } else {
      const { block, count } = batch(nodes, ids, offset - rasterCount, rows, mediaBytes)
      port1.postMessage({ offset, block })
      offset += count
    }
    if (offset === total) port1.close()
  }
  const header = { ...result, document: { ...document, nodes: {} } }
  if (rasterCount && designSystem) header.document.designSystem = { ...designSystem, rasterAssets: {} }
  const stream: Stream = { nodeCount: ids.length, rasterCount, port: port2 }
  if (validatedJson.length > DIRECT_DOCUMENT_TEXT_UNITS) {
    // Keep the raster elision even if the remaining vector/text wire is
    // itself too large to clone. No unvalidated header can be staged.
    const wire = assetBytes >= 8 * 1024 * 1024 ? splitWire(validatedJson, assets, keys) : undefined
    header.validatedJson = ''
    if (wire && validatedJson.length - assetBytes <= DIRECT_DOCUMENT_TEXT_UNITS) stream.wire = wire
    else {
      const parts = wire?.parts ?? [validatedJson]
      stream.text = { length: validatedJson.length, fragments: wire?.parts.map(part => part.length) }
      sendDocumentText(port1, parts, () => {
        if (total) port1.onmessage = sendRows
        else port1.close()
      })
    }
  }
  if (!stream.text) port1.onmessage = sendRows
  self.postMessage({ kind: 'prepared-rows', header: wrap(header), stream }, { transfer: [port2] })
}

/** Decode the existing header (including identity and runtime checks) before
 * granting credit. No incomplete graph is published, even after cancellation. */
export function receivePrepared(
  stream: Stream, prepared: Prepared, complete: () => void, reject: (error: Error) => void,
) {
  const { document, validatedJson } = prepared
  const invalid = () => new Error('文档准备分批响应无效')
  if (!stream || !(stream.port instanceof MessagePort) || !Number.isSafeInteger(stream.nodeCount) ||
      stream.nodeCount < 0 || !document.nodes || Array.isArray(document.nodes) ||
      typeof document.nodes !== 'object' || Object.keys(document.nodes).length) throw invalid()
  const { port, nodeCount, rasterCount = 0, text } = stream
  let wire = stream.wire
  const total = rasterCount + nodeCount
  const assets = document.designSystem?.rasterAssets
  if (!Number.isSafeInteger(rasterCount) || rasterCount < 0 || !Number.isSafeInteger(total) || (!total && !text) ||
      (stream.rasterCount === undefined && nodeCount <= maxRows) ||
      (rasterCount && (!assets || typeof assets !== 'object' || Array.isArray(assets) || Object.keys(assets).length))) throw invalid()
  if (text !== undefined) {
    if (wire !== undefined || validatedJson !== '' || !text ||
        (text.fragments !== undefined && text.fragments?.length !== rasterCount + 1)) throw invalid()
  } else if (wire !== undefined) {
    if (validatedJson !== '' || !rasterCount || !wire || !Number.isSafeInteger(wire.length) ||
        wire.length <= SPECULATIVE_STAGE_CANVAS_MAX_BYTES || !Array.isArray(wire.parts) ||
        wire.parts.length !== rasterCount + 1 || typeof wire.parts[0] !== 'string') throw invalid()
  } else if (!validatedJson || typeof validatedJson !== 'string') throw invalid()
  let json = wire ? wire.parts[0] : validatedJson
  const nodes: DesignDocument['nodes'] = Object.create(null)
  const rasters: Record<string, string> = Object.create(null)
  let offset = 0, closed = false, reading = false
  const close = () => {
    closed = true
    port.onmessage = port.onmessageerror = null
    port.close()
  }
  // Permit one block in transit during the bounded freeze. Publish the
  // raster table and its referring nodes only after both streams finish.
  let queued: { block: DesignDocument['nodes'] } | undefined
  const fail = (error: Error) => {
    if (closed) return
    close()
    queued = undefined
    reject(error)
  }
  const publish = () => {
    if (wire && json.length !== wire.length) throw invalid()
    if (rasterCount) {
      if (!document.designSystem) throw invalid()
      document.designSystem.rasterAssets = Object.setPrototypeOf(rasters, Object.prototype)
    }
    if (wire || text) prepared.validatedJson = json
    document.nodes = Object.setPrototypeOf(nodes, Object.prototype)
    close()
    complete()
  }
  const consume = async (block: DesignDocument['nodes']) => {
    reading = true
    try {
      for (;;) {
        if (offset < total) port.postMessage(offset)
        if (!await freezeTrustedJsonDocumentInTasks(block, () => !closed)) throw invalid()
        if (closed) return
        if (queued) {
          block = queued.block
          queued = undefined
          continue
        }
        reading = false
        if (offset === total) publish()
        return
      }
    } catch (error) { fail(error instanceof Error ? error : invalid()) }
  }
  const receiveRows = ({ data }: MessageEvent) => {
    if (closed) return
    try {
      if (queued || data?.offset !== offset || Object.hasOwn(data, 'text')) throw invalid()
      const images = offset < rasterCount
      const block = images ? data.rasters : data.block
      if (!block || typeof block !== 'object' || Array.isArray(block) ||
          Object.hasOwn(data, images ? 'block' : 'rasters')) throw invalid()
      const keys = Object.keys(block)
      if (!keys.length || keys.length > maxRows || offset + keys.length > (images ? rasterCount : total)) throw invalid()
      if (images) {
        for (const key of keys) {
          const uri = block[key]
          if (Object.hasOwn(rasters, key) || !isRasterReference(key) || typeof uri !== 'string' || !isEmbeddedRasterUri(uri)) throw invalid()
          if (wire) {
            const next = wire.parts[offset + 1]
            if (!wire.parts[offset].endsWith('"' + key + '":"') || typeof next !== 'string' || next[0] !== '"' ||
                json.length + uri.length + next.length > wire.length) throw invalid()
            json += uri + next
          }
          rasters[key] = uri
          offset++
        }
        if (offset === total) publish()
        else port.postMessage(offset)
        return
      }
      for (const id of keys) {
        if (Object.hasOwn(nodes, id) || block[id]?.id !== id) throw invalid()
        nodes[id] = block[id]
      }
      offset += keys.length
      if (reading) queued = { block }
      else void consume(block)
    } catch (error) {
      fail(error instanceof Error ? error : invalid())
    }
  }
  const startRows = () => {
    if (!total) { publish(); return }
    port.onmessageerror = () => fail(invalid())
    port.onmessage = receiveRows
    port.postMessage(0)
  }
  if (text) {
    receiveDocumentText(port, text, parts => {
      json = parts[0]
      if (parts.length > 1) wire = { length: text.length, parts }
      startRows()
    }, fail)
  } else startRows()
  return close
}
