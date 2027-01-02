import { base64Blocks } from './prepared-base64-blocks'
import { measureStyleImages, planStyleImages } from './prepared-style-images'
import { planSketchImages, sketchImageBlocks, sketchImageReader, type SketchImageBlocks, type SketchImages } from './prepared-sketch-images'
import { inlineFontReader, DIRECT_FONT_UNITS, planInlineFonts, type InlineFont } from './prepared-inline-fonts'
import { inlineImageReader, planInlineImages, rowImageReader, type InlineImage } from './prepared-inline-images'
import { DIRECT_DOCUMENT_TEXT_UNITS, DIRECT_IMAGE_UNITS, ROW_MEDIA_BYTES as targetBytes, receiveDocumentText, sendDocumentText, type DocumentText } from './document-text-transfer'
import { documentCapacity, utf8Bytes } from './document-capacity'
import { detachArrayBuffer, detachStandaloneBuffer } from './replace-root-document-id'
import type { DesignDocument, DesignNode, Paint } from './model'
import { EMBEDDED_RASTER_PREFIXES, isEmbeddedRasterUri } from './embedded-raster'
import { freezeTrustedJsonDocumentInTasks, immutableDocument } from './immutable-document'
import { isRasterReference } from './raster-assets'

const maxRows = 1024
const rasterEncoder = new TextEncoder()
const rasterDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
// Remember at most the preceding transfer, never individual rows or paints.
// A reader must not keep old tables alive or inspect mutable caller data.
let lastSketchImages: WeakRef<Record<string, string>> | undefined
let lastRasters: WeakRef<Record<string, string>> | undefined
let lastRows: WeakRef<DesignDocument['nodes']> | undefined
// Keep only the published strings and their numeric index, never the
// reader, its closures or the preceding document.
let lastInline: WeakMap<DesignDocument['nodes'], ReturnType<typeof inlineImageReader>['reuse']> | undefined
let lastFonts: WeakRef<NonNullable<DesignDocument['fonts']>> | undefined

function previousTable<T extends object>(reference?: WeakRef<T>) {
  const table = reference?.deref()
  return table && immutableDocument(table) ? reference : undefined
}

type Prepared = { document: DesignDocument; validatedJson: string }
type WireParts = { parts: string[]; length: number }
type Stream = {
  nodeCount: number; rasterCount?: number; port: MessagePort
  wire?: WireParts
  text?: DocumentText
  sketchImages?: SketchImages
  inlineFonts?: InlineFont[]
  inlineImages?: InlineImage[]
  inlineFragment?: number
}

// This is also the upper bound for speculative canvas staging. Keep smaller
// wires intact for early canvas staging unless a face requires chunking.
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

// Charge the actual wire entry after masking. A row still over the target
// travels alone, even when all the other rows in a document are tiny.
function batch<T>(
  table: Record<string, T>, ids: string[], start: number, limit: number, size: (entry: T) => number,
  masked?: ReadonlyMap<string, T>,
) {
  const block: Record<string, T> = Object.create(null)
  let bytes = 0, end = start
  while (end < ids.length && end - start < limit) {
    const id = ids[end], entry = masked?.get(id) ?? table[id]
    const cost = size(entry)
    if (end !== start && bytes + cost > targetBytes) break
    block[id] = entry
    end++
    bytes += cost
    if (bytes >= targetBytes) break
  }
  return { block, count: end - start }
}

// Keep the validated text and speculative image plans out of the row
// credit handler's closure once the header and text have been sent.
function planTransfer({ document, validatedJson }: Prepared, ids: string[], assets: Record<string, string>, keys: string[]) {
  const { nodes, designSystem } = document
  let assetBytes = 0
  for (const key of keys) assetBytes += assets[key].length
  const large = validatedJson.length > DIRECT_DOCUMENT_TEXT_UNITS
  const omitRasters = large ? assetBytes >= 8 * 1024 * 1024 : assetBytes > DIRECT_IMAGE_UNITS
  const rasterWire = omitRasters ? splitWire(validatedJson, assets, keys) : undefined
  const residual = validatedJson.length - (rasterWire ? assetBytes : 0)
  // Check the full catalogue before either the direct or compact reply
  // can duplicate font payloads alongside the validated text.
  const fonts = document.fonts && residual > DIRECT_FONT_UNITS
    ? planInlineFonts(rasterWire?.parts ?? [validatedJson], document.fonts, targetBytes, residual <= DIRECT_DOCUMENT_TEXT_UNITS) : undefined
  const needsText = residual > DIRECT_DOCUMENT_TEXT_UNITS || !!fonts
  const direct = !large && !needsText && ids.length <= maxRows && assetBytes <= targetBytes
  // A short Sketch reply can duplicate both archived images in the header
  // and inline paints in the rows. Use row sizes only to rule out a scan.
  let rowBytes = 0
  if (!needsText && (direct || residual > DIRECT_IMAGE_UNITS) && residual > targetBytes) {
    const cutoff = residual > DIRECT_IMAGE_UNITS ? DIRECT_IMAGE_UNITS : targetBytes
    for (const id of ids) {
      rowBytes += mediaBytes(nodes[id])
      if (rowBytes > cutoff) break
    }
  }
  const containers = designSystem?.sketchContainers
  const styles = needsText || residual > DIRECT_IMAGE_UNITS ? measureStyleImages(designSystem?.styles) : undefined
  // Count large styles in the scan estimates even when the archive, rows
  // and styles each fit within the direct allowance by themselves.
  const styleUnits = styles?.large ?? 0
  function planImages(wire: WireParts | undefined, allowance: number) {
    const source = wire?.parts ?? [validatedJson]
    const sketchThreshold = needsText ? targetBytes : Math.max(targetBytes, allowance - rowBytes - styleUnits)
    const sketch = containers && residual > (needsText ? targetBytes : DIRECT_IMAGE_UNITS)
      ? planSketchImages(source, containers.sketchAssetImageBytes, sketchThreshold) : undefined
    let archiveUnits = 0
    if (sketch) for (const key in sketch.lengths) archiveUnits += sketch.lengths[key]
    const remaining = needsText ? 0 : Math.max(0, allowance - archiveUnits)
    const inlineLimit = Math.max(0, remaining - styleUnits)
    const mixedThumbnails = styles?.pairable && rowBytes + styles.pairable > DIRECT_IMAGE_UNITS
    const paints = !inlineLimit || rowBytes > inlineLimit || mixedThumbnails
      ? planInlineImages(source, nodes, ids, inlineLimit, archiveUnits, styles) : undefined
    const inline = planStyleImages(source, styles, paints, remaining)
    return { source, wire, sketch, inline, streamText: needsText || archiveUnits > allowance || !!inline }
  }

  let plan = planImages(rasterWire, DIRECT_IMAGE_UNITS)
  // A short FD can duplicate both a shared table and inline images without
  // either crossing the limit alone. Only retry an otherwise cloned reply:
  // a raster gap can separate paints that already stream together.
  if (!plan.streamText && !omitRasters && assetBytes && residual > DIRECT_IMAGE_UNITS &&
      (containers?.sketchAssetImageBytes || assetBytes + rowBytes + styleUnits > DIRECT_IMAGE_UNITS)) {
    const split = splitWire(validatedJson, assets, keys)
    if (split) {
      const mixed = planImages(split, DIRECT_IMAGE_UNITS - assetBytes)
      // Without inline paints, Sketch and the raster table already share
      // payloads on receipt. Preserve early canvas staging for that case.
      if (mixed.inline) plan = mixed
    }
  }
  return { ...plan, fonts, assetBytes, direct: direct && !plan.streamText && assetBytes + rowBytes <= targetBytes }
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
  const { direct, assetBytes, source, wire, sketch, inline, streamText, fonts } = planTransfer(result, ids, assets, keys)
  if (direct) {
    self.postMessage(wrap(result))
    return
  }
  // Keep only the masked rows in the credit handler after sending text.
  const inlineRows = inline?.rows
  const { port1, port2 } = new MessageChannel()
  const rasterCount = keys.length
  const total = rasterCount + ids.length
  const rows = Math.min(maxRows, Math.max(32, Math.floor(targetBytes * ids.length / Math.max(1, validatedJson.length - assetBytes))))
  let offset = 0, rasterAt = 0
  const sendRows = ({ data }: MessageEvent) => {
    const credited = rasterAt
      ? data?.offset === offset && data.at === rasterAt && data.buffer instanceof ArrayBuffer && data.buffer.byteLength === targetBytes
      : data === offset
    if (!credited || offset >= total) {
      port1.postMessage(null)
      port1.close()
      return
    }
    if (offset < rasterCount) {
      const key = keys[offset], uri = assets[key]
      if (uri.length > targetBytes) {
        // Validated data URIs are ASCII. Transfer only the credited slice,
        // keeping the same table offset until the last byte of this entry.
        const end = Math.min(uri.length, rasterAt + targetBytes)
        // Reuse the buffer returned with each credit. Only a short tail
        // needs a different allocation, so it never carries stale bytes.
        const size = end - rasterAt
        if (rasterAt && size < targetBytes) detachArrayBuffer(data.buffer)
        const bytes = rasterAt && size === targetBytes ? new Uint8Array(data.buffer) : new Uint8Array(size)
        const { read, written } = rasterEncoder.encodeInto(uri.slice(rasterAt, end), bytes)
        if (read !== size || written !== size) {
          port1.postMessage(null)
          port1.close()
          return
        }
        port1.postMessage({ offset, rasterChunk: { key, length: uri.length, at: rasterAt, bytes } }, [bytes.buffer])
        if (end < uri.length) { rasterAt = end; return }
        rasterAt = 0
        offset++
      } else {
        const { block, count } = batch(assets, keys, offset, maxRows, uri => uri.length)
        port1.postMessage({ offset, rasters: block })
        offset += count
      }
    } else {
      const { block, count } = batch(nodes, ids, offset - rasterCount, rows, mediaBytes, inlineRows)
      port1.postMessage({ offset, block })
      offset += count
    }
    if (offset === total) port1.close()
  }
  const header = { ...result, document: { ...document, nodes: {} } }
  if (rasterCount && designSystem) header.document.designSystem = { ...designSystem, rasterAssets: {} }
  const stream: Stream = { nodeCount: ids.length, rasterCount, port: port2 }
  if (wire || streamText) {
    header.validatedJson = ''
    if (wire && !streamText) stream.wire = wire
    else {
      const system = header.document.designSystem
      const containers = system?.sketchContainers
      if (sketch && system && containers) {
        header.document.designSystem = { ...system, sketchContainers: { ...containers, sketchAssetImageBytes: {} } }
        stream.sketchImages = sketch
      }
      if (inline?.styles && header.document.designSystem) {
        header.document.designSystem = { ...header.document.designSystem, styles: inline.styles }
      }
      if (fonts) {
        header.document.fonts = fonts.fonts
        stream.inlineFonts = fonts.slots
      }
      if (inline) stream.inlineImages = inline.slots
      if (inline && wire) stream.inlineFragment = inline.isolated.start
      stream.text = { length: validatedJson.length, fragments: wire?.parts.map(part => part.length) }
      sendDocumentText(port1, inline?.parts ?? source, () => {
        if (total) port1.onmessage = sendRows
        else port1.close()
      }, inline?.isolated, fonts)
    }
  }
  if (!stream.text) port1.onmessage = sendRows
  self.postMessage({ kind: 'prepared-rows', header: wrap(header), stream }, { transfer: [port2] })
}

// Match the payload only. Keep the incoming MIME type, using a constant
// header so it cannot retain the first decoded raster block.
function rasterReader(shared: SketchImageBlocks, length: number, first: string, table?: SketchImageBlocks) {
  const header = EMBEDDED_RASTER_PREFIXES.find(value => first.startsWith(value))
  if (!header) return
  const slices: string[] | undefined = table ? [] : undefined
  const read = shared(length, header, 'raster', slices)
  if (!read) return
  let compare: ReturnType<SketchImageBlocks>
  return (piece: string, at: number) => {
    const last = at + piece.length === length
    const payload = at ? piece : piece.slice(header.length)
    const local = read(payload, last)
    if (!slices || (last && local !== undefined)) return local
    // The first credit matched a paint or archive member. Stream its exact
    // slices into the table comparison without flattening the joined prefix.
    // A first-credit miss still goes through the previous-document check.
    if (!at && local !== undefined) compare = table?.(length, header, 'inline')
    // A mismatch may follow a matching slice in this same credit. In that
    // case compare the entire incoming piece exactly once.
    if (local !== undefined && compare) for (const slice of slices) compare(slice, false)
    slices.length = 0
    return local ?? compare?.(payload, last)
  }
}

// A slice of the previous URI would keep its entire backing string alive
// in the new document. Only a late mismatch needs this copy. Every matched
// credit before it was a full block of validated ASCII.
async function copyRasterPrefix(previous: string, length: number, active: () => boolean) {
  const bytes = new Uint8Array(targetBytes)
  let prefix = ''
  try {
    for (let at = 0; at < length; at += targetBytes) {
      if (at && at % (4 * targetBytes) === 0) {
        // Keep this worker transport independent of the canvas scheduling
        // module so loading the canvas does not pull in the importer.
        const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
        await (scheduler?.yield?.() ?? new Promise<void>(resolve => setTimeout(resolve, 0)))
        if (!active()) return
      }
      const { read, written } = rasterEncoder.encodeInto(previous.slice(at, at + targetBytes), bytes)
      if (read !== targetBytes || written !== targetBytes) throw new Error('文档准备分批响应无效')
      prefix += rasterDecoder.decode(bytes)
    }
    return prefix
  } finally { detachStandaloneBuffer(bytes) }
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
  let remainingRasterBytes = rasterCount ? documentCapacity().documentBytes : 0
  if (text !== undefined) {
    if (wire !== undefined || validatedJson !== '' || !text ||
        (text.fragments !== undefined && text.fragments?.length !== rasterCount + 1)) throw invalid()
  } else if (wire !== undefined) {
    if (validatedJson !== '' || !rasterCount || !wire || !Number.isSafeInteger(wire.length) ||
        !Array.isArray(wire.parts) ||
        wire.parts.length !== rasterCount + 1 || wire.length > remainingRasterBytes) throw invalid()
    let units = 0
    for (const part of wire.parts) {
      if (typeof part !== 'string') throw invalid()
      units += part.length
      if (units > DIRECT_DOCUMENT_TEXT_UNITS) throw invalid()
    }
    if (wire.length <= DIRECT_DOCUMENT_TEXT_UNITS && wire.length - units <= DIRECT_IMAGE_UNITS) throw invalid()
    // Each omitted URI is ASCII. Only scan the retained text when three
    // bytes per UTF-16 unit could exceed the host's document allowance.
    if (wire.length + 2 * units > remainingRasterBytes) {
      let bytes = wire.length - units
      for (const part of wire.parts) {
        bytes += utf8Bytes(part)
        if (bytes > remainingRasterBytes) throw invalid()
      }
    }
    remainingRasterBytes = wire.length - units
  } else if (!validatedJson || typeof validatedJson !== 'string') throw invalid()
  const containers = document.designSystem?.sketchContainers
  // A native FD may mix inline paints and raster references without a
  // Sketch archive. Compare raster credits against those same paint blocks.
  const shareText = [stream.sketchImages, stream.inlineImages, rasterCount].filter(Boolean).length >= 2
  const shared = shareText ? sketchImageBlocks()
    : !text && rasterCount && containers?.sketchAssetImageBytes ? sketchImageBlocks(containers.sketchAssetImageBytes) : undefined
  const sketch = stream.sketchImages === undefined ? undefined : sketchImageReader(
    stream.sketchImages, containers?.sketchAssetImageBytes, text, targetBytes, previousTable(lastSketchImages), shared,
  )
  const previousRows = nodeCount ? previousTable(lastRows) : undefined
  let inline: ReturnType<typeof inlineImageReader> | undefined
  if (stream.inlineImages !== undefined) {
    if (!text || text.length > documentCapacity().documentBytes) throw invalid()
    const fragment = stream.inlineFragment
    let length = text.length
    if (text.fragments !== undefined) {
      if (!Array.isArray(text.fragments) || fragment === undefined || !Number.isSafeInteger(fragment) ||
          fragment < 0 || fragment >= text.fragments.length) throw invalid()
      length = text.fragments[fragment]
      if (length > text.length) throw invalid()
    } else if (fragment !== undefined) throw invalid()
    inline = inlineImageReader(stream.inlineImages, length, nodeCount, fragment ?? 0, (ordinal, hint) => {
      const prior = previousRows?.deref()
      const index = prior && lastInline?.get(prior)
      if (!index) return
      const match = index.byHint.get(hint)
      return index.images[match !== undefined && match >= 0 ? match : ordinal]
    }, sketch?.imageUnits, shared, document.designSystem?.styles)
  } else if (stream.inlineFragment !== undefined) throw invalid()
  const fonts = stream.inlineFonts === undefined ? undefined : inlineFontReader(
    stream.inlineFonts, document.fonts, text, targetBytes, previousTable(lastFonts),
  )
  let json = wire ? wire.parts[0] : validatedJson
  const nodes: DesignDocument['nodes'] = Object.create(null)
  const rowImages = rowImageReader(stream.inlineImages?.some(slot => !slot.style) ?? false)
  const rasters: Record<string, string> = Object.create(null)
  let offset = 0, closed = false, reading = false
  // Pasting across documents can give the same image several raster keys,
  // even in a file with unrelated inline paints or a Sketch archive.
  const tableBlocks = rasterCount > 1 ? base64Blocks() : undefined
  const previous = rasterCount ? previousTable(lastRasters) : undefined
  let partial: { key: string; length: number; at: number; uri: string; read?: ReturnType<typeof rasterReader> } | undefined
  const close = () => {
    closed = true
    rowImages.clear()
    partial = undefined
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
    const members = sketch?.finish()
    if (members && containers) containers.sketchAssetImageBytes = members
    if (fonts) document.fonts = fonts.finish()
    inline?.publishStyles()
    if (wire || text) prepared.validatedJson = json
    document.nodes = Object.setPrototypeOf(nodes, Object.prototype)
    lastSketchImages = members && new WeakRef(members)
    lastRasters = rasterCount ? new WeakRef(rasters) : undefined
    lastRows = nodeCount ? new WeakRef(nodes) : undefined
    lastInline = inline && new WeakMap([[nodes, inline.reuse]])
    lastFonts = fonts && document.fonts ? new WeakRef(document.fonts) : undefined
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
  let copying = false
  const receiveRows = (event: MessageEvent) => {
    const { data } = event
    if (closed) return
    try {
      if (copying || queued || data?.offset !== offset || Object.keys(data).length !== 2) throw invalid()
      const images = offset < rasterCount
      let block = images ? data.rasters : data.block
      const chunked = Object.hasOwn(data, 'rasterChunk')
      if (chunked) {
        const chunk = data.rasterChunk
        if (!images || !chunk || Object.keys(chunk).length !== 4) throw invalid()
        const { key, length, at, bytes } = chunk
        if (typeof key !== 'string' || !isRasterReference(key) || Object.hasOwn(rasters, key) ||
            !Number.isSafeInteger(length) || length <= targetBytes || length > remainingRasterBytes ||
            (partial && (partial.key !== key || partial.length !== length)) || at !== (partial?.at ?? 0) ||
            !(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer) ||
            bytes.byteLength !== bytes.buffer.byteLength || bytes.byteLength !== Math.min(targetBytes, length - at)) throw invalid()
        // A non-ASCII code point would make byte credits diverge from URI offsets.
        const piece = rasterDecoder.decode(bytes)
        if (piece.length !== bytes.byteLength) throw invalid()
        // Only an exact match so far can still refer to a full prior image.
        // On divergence withhold credit, then resume this same slice against
        // the independent prefix. Do not queue or copy ordinary rows.
        const prefix = partial?.uri
        if (prefix !== undefined && prefix.length === length && !prefix.startsWith(piece, at)) {
          if (!/^[A-Za-z0-9+/=]+$/.test(piece)) throw invalid()
          copying = true
          void copyRasterPrefix(prefix, at, () => !closed).then(owned => {
            copying = false
            if (closed || owned === undefined) { detachStandaloneBuffer(bytes); return }
            partial = { key, length, at, uri: owned }
            receiveRows(event)
          }, error => {
            detachStandaloneBuffer(bytes)
            fail(error instanceof Error ? error : invalid())
          })
          return
        }
        const next = at + piece.length
        if (next < length) port.postMessage({ offset, at: next, buffer: bytes.buffer }, [bytes.buffer])
        else detachStandaloneBuffer(bytes)
        if (at ? !/^[A-Za-z0-9+/=]+$/.test(piece) : !isEmbeddedRasterUri(piece)) throw invalid()
        let uri = piece, read = partial?.read
        if (prefix !== undefined) {
          const match = read?.(piece, at)
          // A complete local match already includes the MIME prefix. Keep
          // verified partial credits on a miss, including a changed last byte.
          if (prefix.length === length) uri = prefix
          else if (match !== undefined && next === length) uri = match
          else uri = prefix + (match ?? piece)
        } else {
          // Comparing the old URI can flatten a whole multi-block image.
          // Prefer verified slices already owned by the opening document.
          read = shared && rasterReader(shared, length, piece, tableBlocks)
          const local = read?.(piece, at)
          if (local !== undefined) uri = local
          else {
            read = undefined
            const table = previous?.deref()
            const candidate = table && Object.hasOwn(table, key) ? table[key] : undefined
            if (typeof candidate === 'string' && candidate.length === length && candidate.startsWith(piece)) uri = candidate
            else {
              const compare = tableBlocks?.(length, '', 'inline')
              if (compare) {
                compare(piece, false)
                read = (part, start) => compare(part, start + part.length === length)
              }
            }
          }
        }
        if (next < length) {
          partial = { key, length, at: next, uri, read }
          return
        }
        partial = undefined
        block = { [key]: uri }
      } else if (partial) throw invalid()
      if (!block || typeof block !== 'object' || Array.isArray(block)) throw invalid()
      const keys = Object.keys(block)
      if (!keys.length || keys.length > maxRows || offset + keys.length > (images ? rasterCount : total)) throw invalid()
      if (images) {
        // Single-block images arrive as independent strings on every reopen.
        // Keep validation and accounting on the incoming bytes. Only an exact
        // match from the preceding immutable table or this transfer may
        // supply the storage.
        const table = chunked ? undefined : previous?.deref()
        const single = chunked ? undefined : tableBlocks
        let blockBytes = 0
        for (const key of keys) {
          const incoming = block[key]
          if (Object.hasOwn(rasters, key) || !isRasterReference(key) || typeof incoming !== 'string') throw invalid()
          blockBytes += incoming.length
          remainingRasterBytes -= incoming.length
          if (remainingRasterBytes < 0 || (!chunked && (blockBytes > targetBytes || !isEmbeddedRasterUri(incoming)))) throw invalid()
          const local = !chunked && shared ? rasterReader(shared, incoming.length, incoming)?.(incoming, 0) : undefined
          const candidate = table && Object.hasOwn(table, key) ? table[key] : undefined
          const uri = local ?? (candidate === incoming ? candidate : single?.(incoming.length, '', 'inline')?.(incoming, true) ?? incoming)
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
      const prior = previousRows?.deref()
      for (const id of keys) {
        if (Object.hasOwn(nodes, id) || block[id]?.id !== id) throw invalid()
        inline?.restore(block[id], offset - rasterCount)
        const before = prior && Object.hasOwn(prior, id) ? prior[id] : undefined
        rowImages.reuse(block[id], before)
        nodes[id] = block[id]
        offset++
      }
      if (reading) queued = { block }
      else void consume(block)
    } catch (error) {
      const bytes = data?.rasterChunk?.bytes
      if (bytes instanceof Uint8Array) detachStandaloneBuffer(bytes)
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
      inline?.assemble(parts)
      json = parts[0]
      if (parts.length > 1) {
        wire = { length: text.length, parts }
        remainingRasterBytes = text.length - parts.reduce((sum, part) => sum + part.length, 0)
      }
      startRows()
    }, fail, inline, fonts, sketch)
  } else startRows()
  return close
}
