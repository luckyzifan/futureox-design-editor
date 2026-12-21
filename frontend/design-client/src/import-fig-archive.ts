import { documentCapacity, WASM_ADDRESS_BYTES } from './document-capacity'
import { assertImportInputBytes } from './import-input-policy'
import { localizedRuntimeError } from './runtime-error-i18n'
import { Inflate } from 'fflate'

/** One zip member still cannot inflate past this ceiling. Issue #1362's
 * canvas.fig and every embedded image are each under it; only their sum is not. */
export const FIG_ARCHIVE_ENTRY_LIMIT = 64 * 1024 * 1024
/** Matches the native kiwi inflater (`decompress_to_vec_with_limit` 256 MiB). */
export const FIG_KIWI_DATA_CEILING = 256 * 1024 * 1024
/** Optional display-name metadata in `meta.json`; oversized metadata is validated but not retained. */
export const FIG_META_JSON_LIMIT = 64 * 1024
const ARCHIVE_TOTAL_FLOOR = 16 * 1024 * 1024
const ENTRY_LIMIT = 4096

/** Recognized 8-byte Figma Kiwi canvas stream headers across the Figma product family. */
export const FIG_CANVAS_HEADERS: readonly string[] = [
  'fig-kiwi',
  'fig-jam.',
  'fig-deck',
  'fig-buzz',
  'fig-site',
]

export function isFigCanvasHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false
  let s = ''
  for (let i = 0; i < 8; i++) s += String.fromCharCode(bytes[i])
  return FIG_CANVAS_HEADERS.includes(s)
}

/** Native `sketch::archive::total_bytes_for`: trusted memory, clamped to the
 * wasm32 address ceiling. Not a fixed 64 MiB product quota. */
export function figArchiveBudget(memoryBytes = documentCapacity().memoryBytes) {
  if (!Number.isSafeInteger(memoryBytes) || memoryBytes < 16) throw localizedRuntimeError('FIG 归档预算无效')
  const total = Math.min(WASM_ADDRESS_BYTES, Math.max(ARCHIVE_TOTAL_FLOOR, memoryBytes))
  return {
    total,
    entry: FIG_ARCHIVE_ENTRY_LIMIT,
    metaBytes: FIG_META_JSON_LIMIT,
    kiwiData: Math.min(FIG_KIWI_DATA_CEILING, total),
  }
}
function budgetLabel(bytes: number) {
  return bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MiB` : `${bytes} 字节`
}
const RATIO_LIMIT = 200
const SMALL_ENTRY = 4096
const fail = (reason: string): never => { throw localizedRuntimeError(`无效 FIG 归档：${reason}`) }
// Slicing-by-8 CRC32 tables: the same polynomial and bit-exact result as the
// byte-at-a-time loop, consuming eight input bytes per recurrence.
const crcTables: Uint32Array[] = []
{
  const first = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0)
    first[n] = c >>> 0
  }
  crcTables.push(first)
  for (let k = 1; k < 8; k++) {
    const previous = crcTables[k - 1], next = new Uint32Array(256)
    for (let n = 0; n < 256; n++) next[n] = (previous[n] >>> 8) ^ first[previous[n] & 255]
    crcTables.push(next)
  }
}
function crcUpdate(crc: number, data: Uint8Array) {
  const t0 = crcTables[0], t1 = crcTables[1], t2 = crcTables[2], t3 = crcTables[3]
  const t4 = crcTables[4], t5 = crcTables[5], t6 = crcTables[6], t7 = crcTables[7]
  const length = data.length
  let at = 0
  while (at + 8 <= length) {
    const one = (crc ^ (data[at] | data[at + 1] << 8 | data[at + 2] << 16 | data[at + 3] << 24)) >>> 0
    const two = (data[at + 4] | data[at + 5] << 8 | data[at + 6] << 16 | data[at + 7] << 24) >>> 0
    crc = t7[one & 255] ^ t6[(one >>> 8) & 255] ^ t5[(one >>> 16) & 255] ^ t4[one >>> 24] ^
      t3[two & 255] ^ t2[(two >>> 8) & 255] ^ t1[(two >>> 16) & 255] ^ t0[two >>> 24]
    at += 8
  }
  while (at < length) {
    crc = (crc >>> 8) ^ t0[(crc ^ data[at]) & 255]
    at++
  }
  return crc
}
/** Streaming raw DEFLATE with an exact compressed endpoint and a caller-owned sink. */
export function inflateFigDeflate(bytes: Uint8Array, limit: number, onData: (chunk: Uint8Array) => void): void {
  if (!bytes.length || !Number.isSafeInteger(limit) || limit < 0 || limit > FIG_KIWI_DATA_CEILING)
    fail('DEFLATE 数据或展开预算无效')
  let size = 0
  const stream = new Inflate(chunk => {
    size += chunk.length
    if (size > limit) fail('DEFLATE 实际展开长度超限')
    onData(chunk)
  })
  // Small input increments bound transient decoder output before our callback.
  for (let offset = 0; offset < bytes.length; offset += 1024)
    stream.push(bytes.subarray(offset, offset + 1024), offset + 1024 >= bytes.length)
  // fflate 0.8.3's public final flag only marks input completion, not BFINAL.
  // Its pinned streaming state retains one byte iff the endpoint is not byte-aligned.
  // Fail closed if that internal contract changes; never accept a truncated stream
  // or a valid DEFLATE stream followed by undeclared compressed payload.
  const state = stream as unknown as { s?: { f?: number; l?: unknown; p?: number; i?: number }; p?: Uint8Array }
  if (!state.s || state.s.f !== 1 || state.s.i !== 1 ||
      (state.s.l !== null && state.s.l !== undefined) || !Number.isInteger(state.s.p) ||
      state.s.p! < 0 || state.s.p! > 7 || !(state.p instanceof Uint8Array) ||
      state.p.length !== (state.s.p ? 1 : 0)) fail('DEFLATE 结束标记或压缩边界无效')
}
interface Entry {
  name: string
  canonicalName: string
  rawName: Uint8Array
  directory: boolean
  flags: number
  method: number
  crc: number
  compressed: number
  expanded: number
  local: number
  start: number
  zip64Descriptor: boolean
}

/** Strict, bounded ZIP admission (ZIP32 + bounded ZIP64 v45 extras + prefix offset).
 * Archive paths are data, never filesystem paths. */
export function figArchive(bytes: Uint8Array, budget = figArchiveBudget()): Record<string, Uint8Array> {
  assertImportInputBytes(bytes.length)
  const files: Record<string, Uint8Array> = Object.create(null)
  if (isFigCanvasHeader(bytes)) {
    files['canvas.fig'] = bytes
    return files
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const bound = (at: number, length: number, end = bytes.length) => {
    if (at < 0 || length < 0 || at + length > end) fail('数据截断或范围无效')
  }
  const u16 = (at: number) => { bound(at, 2); return view.getUint16(at, true) }
  const u32 = (at: number) => { bound(at, 4); return view.getUint32(at, true) }
  const u64 = (at: number) => {
    bound(at, 8)
    const lo = view.getUint32(at, true)
    const hi = view.getUint32(at + 4, true)
    const n = hi * 0x100000000 + lo
    if (!Number.isSafeInteger(n)) fail('ZIP64 偏移或长度超出安全范围')
    return n
  }
  // EOCD search is bounded by the ZIP32 comment-length field, not an unbounded scan.
  let eocd = -1
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65535); at--) {
    if (u32(at) === 0x06054b50 && at + 22 + u16(at + 20) === bytes.length) {
      eocd = at
      break
    }
  }
  if (eocd < 0) fail('缺少 ZIP32 目录尾记录')
  let count = u16(eocd + 10), centralSize = u32(eocd + 12), central = u32(eocd + 16)
  if (u16(eocd + 4) || u16(eocd + 6) || (count !== 0xffff && u16(eocd + 8) !== count)) fail('不支持多磁盘 ZIP')
  let directoryEnd = eocd
  // Bounded ZIP64 EOCD locator (20 bytes right before ZIP32 EOCD) when ZIP64 sentinels are present.
  if (count === 0xffff || centralSize === 0xffffffff || central === 0xffffffff) {
    if (eocd < 20 || u32(eocd - 20) !== 0x07064b50) fail('不支持缺少定位记录的 ZIP64')
    if (u32(eocd - 16) !== 0 || u32(eocd - 4) !== 1) fail('不支持多磁盘 ZIP64')
    const z64Offset = u64(eocd - 12)
    bound(z64Offset, 56, eocd - 20)
    if (u32(z64Offset) !== 0x06064b50) fail('ZIP64 目录尾签名无效')
    const z64Disk = u32(z64Offset + 16), z64CdDisk = u32(z64Offset + 20)
    const z64EntriesDisk = u64(z64Offset + 24), z64EntriesTotal = u64(z64Offset + 32)
    if (z64Disk !== 0 || z64CdDisk !== 0 || z64EntriesDisk !== z64EntriesTotal) fail('不支持多磁盘 ZIP64')
    count = z64EntriesTotal
    centralSize = u64(z64Offset + 40)
    central = u64(z64Offset + 48)
    directoryEnd = z64Offset
  }
  if (count > ENTRY_LIMIT) fail(`文件数量超过 ${ENTRY_LIMIT}`)
  const physicalCentral = directoryEnd - centralSize
  const prefix = physicalCentral - central
  if (physicalCentral < 0 || prefix < 0) fail('中央目录范围不一致')
  bound(physicalCentral, centralSize, directoryEnd)

  interface Zip64Extra { expanded?: number; compressed?: number; local?: number }
  const parseExtra = (
    at: number,
    length: number,
    needExpanded: boolean,
    needCompressed: boolean,
    needLocal: boolean,
  ): Zip64Extra => {
    const end = at + length
    bound(at, length)
    let z64: Zip64Extra | undefined
    while (at < end) {
      bound(at, 4, end)
      const id = u16(at), size = u16(at + 2)
      at += 4
      bound(at, size, end)
      if (id === 1) {
        if (z64) fail('重复的 ZIP64 扩展字段')
        z64 = {}
        let pos = at
        const zEnd = at + size
        if (needExpanded) {
          if (pos + 8 > zEnd) fail('ZIP64 扩展字段缺少展开长度')
          z64.expanded = u64(pos); pos += 8
        }
        if (needCompressed) {
          if (pos + 8 > zEnd) fail('ZIP64 扩展字段缺少压缩长度')
          z64.compressed = u64(pos); pos += 8
        }
        if (needLocal) {
          if (pos + 8 > zEnd) fail('ZIP64 扩展字段缺少本地偏移')
          z64.local = u64(pos); pos += 8
        }
        // Standard ZIP64 extra fields on single-disk archives are 64-bit quantities (multiples of 8).
        const rem = zEnd - pos
        if (rem % 8 !== 0 || rem > 24) {
          fail('ZIP64 扩展字段长度无效')
        }
      }
      at += size
    }
    if ((needExpanded || needCompressed || needLocal) && !z64) {
      fail('ZIP64 哨兵缺少 0x0001 扩展字段')
    }
    return z64 ?? {}
  }

  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const explicit = new Set<string>(), directories = new Set<string>(), regular = new Set<string>()
  const entries: Entry[] = []
  let at = physicalCentral, declaredTotal = 0, nameBytes = 0
  for (let index = 0; index < count; index++) {
    bound(at, 46, directoryEnd)
    if (u32(at) !== 0x02014b50) fail('中央目录签名无效')
    const flags = u16(at + 8), method = u16(at + 10)
    const crc = u32(at + 16)
    let compressed = u32(at + 20), expanded = u32(at + 24)
    const nameLength = u16(at + 28), extraLength = u16(at + 30), commentLength = u16(at + 32)
    let local = u32(at + 42)
    const attributes = u32(at + 38), kind = (attributes >>> 16) & 0xf000
    const versionNeeded = u16(at + 6)
    if (versionNeeded > 45 || u16(at + 34)) fail('不支持 ZIP 版本或磁盘')
    if (method !== 0 && method !== 8) fail('不支持压缩方法')
    // Only the descriptor/UTF-8 bits and DEFLATE compression-level hints are supported.
    if (flags & ~(0x0808 | (method === 8 ? 6 : 0))) fail('不支持加密或 ZIP 标志')
    bound(at + 46, nameLength + extraLength + commentLength, directoryEnd)
    const needExpanded = expanded === 0xffffffff
    const needCompressed = compressed === 0xffffffff
    const needLocal = local === 0xffffffff
    const z64 = parseExtra(at + 46 + nameLength, extraLength, needExpanded, needCompressed, needLocal)
    if (needExpanded) expanded = z64.expanded!
    if (needCompressed) compressed = z64.compressed!
    if (needLocal) local = z64.local!
    // Bound path bookkeeping too: ancestor collision checks retain prefix strings.
    nameBytes += nameLength
    if (nameLength > 4096 || nameBytes > 1024 * 1024) fail('路径长度预算超限')
    const rawName = bytes.subarray(at + 46, at + 46 + nameLength)
    let name = ''
    try { name = decoder.decode(rawName) } catch { fail('文件名不是有效 UTF-8') }
    if (!name || /[\\:\x00]/.test(name) || name.startsWith('/')) fail('不安全的路径')
    // Normalize a single leading `./` prefix commonly written by `zip -r ./` while
    // keeping inner `./` and `..` path traversal segments rejected.
    const normalized = name.startsWith('./') ? name.slice(2) : name
    if (!normalized) fail('不安全的路径')
    const directory = normalized.endsWith('/'), key = directory ? normalized.slice(0, -1) : normalized
    const parts = key.split('/')
    if (parts.length > 64) fail('路径层级超过 64')
    if (parts.some(part => !part || part === '.' || part === '..')) fail('不安全的路径段')
    if (kind !== 0 && kind !== 0x8000 && kind !== 0x4000) fail('不支持符号链接或特殊文件')
    if ((kind === 0x4000 || (attributes & 16)) && !directory) fail('目录属性与路径不符')
    if (kind === 0x8000 && directory) fail('文件属性与路径不符')
    if (explicit.has(key) || (directory ? regular.has(key) : directories.has(key))) fail('重复路径或文件目录冲突')
    explicit.add(key)
    for (let i = 1; i < parts.length; i++) {
      const ancestor = parts.slice(0, i).join('/')
      if (regular.has(ancestor)) fail('文件不能作为父目录')
      directories.add(ancestor)
    }
    if (directory) directories.add(key)
    else regular.add(key)
    const isCanvas = !directory && key.toLowerCase() === 'canvas.fig'
    const entryCap = isCanvas ? Math.max(budget.entry, budget.kiwiData) : budget.entry
    if (directory && expanded !== 0) fail('目录包含文件内容')
    if (method === 0 && compressed !== expanded) fail('存储条目长度不一致')
    if (expanded > entryCap) fail(`单个条目展开超过 ${budgetLabel(entryCap)}`)
    if (!isCanvas && expanded > SMALL_ENTRY && expanded > compressed * RATIO_LIMIT) fail('展开比例超过 200')
    declaredTotal += expanded
    if (declaredTotal > budget.total) fail(`展开超过 ${budgetLabel(budget.total)}`)
    entries.push({
      name,
      canonicalName: key,
      rawName,
      directory,
      flags,
      method,
      crc,
      compressed,
      expanded,
      local: local + prefix,
      start: 0,
      zip64Descriptor: needExpanded || needCompressed || versionNeeded >= 45,
    })
    at += 46 + nameLength + extraLength + commentLength
  }
  if (at !== directoryEnd) fail('中央目录条目数或长度不符')
  // Exact local-record coverage prevents aliasing, overlap, hidden records and truncation.
  entries.sort((a, b) => a.local - b.local)
  let end = prefix
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i], local = entry.local, next = entries[i + 1]?.local ?? physicalCentral
    if (local !== end) fail('本地记录存在空隙或重叠')
    bound(local, 30, next)
    if (u32(local) !== 0x04034b50 || u16(local + 4) > 45 || u16(local + 6) !== entry.flags || u16(local + 8) !== entry.method)
      fail('本地记录与中央目录不符')
    const nameLength = u16(local + 26), extraLength = u16(local + 28)
    bound(local + 30, nameLength + extraLength, next)
    if (nameLength !== entry.rawName.length || entry.rawName.some((v, n) => bytes[local + 30 + n] !== v)) fail('本地文件名不符')
    const localCrc = u32(local + 14), localComp = u32(local + 18), localExp = u32(local + 22)
    const localZ64 = parseExtra(local + 30 + nameLength, extraLength, localExp === 0xffffffff, localComp === 0xffffffff, false)
    entry.start = local + 30 + nameLength + extraLength
    bound(entry.start, entry.compressed, next)
    const payloadEnd = entry.start + entry.compressed
    const resolvedLocalComp = localComp === 0xffffffff ? localZ64.compressed! : localComp
    const resolvedLocalExp = localExp === 0xffffffff ? localZ64.expanded! : localExp
    const localValues = [localCrc, resolvedLocalComp, resolvedLocalExp]
    const values = [entry.crc, entry.compressed, entry.expanded]
    for (let n = 0; n < values.length; n++) {
      const value = localValues[n]
      if (entry.flags & 8 ? value !== 0 && value !== values[n] : value !== values[n]) fail('本地 CRC 或长度不符')
    }
    end = payloadEnd
    if (entry.flags & 8) {
      // Match against the next record boundary, disambiguating CRC == signature and 32 vs 64-bit descriptors.
      const gap = next - payloadEnd
      if (gap === 16 || gap === 12) {
        const signed = gap === 16
        bound(payloadEnd, gap, next)
        if (signed && u32(payloadEnd) !== 0x08074b50) fail('数据描述符签名无效')
        const descriptor = payloadEnd + (signed ? 4 : 0)
        for (let n = 0; n < values.length; n++) if (u32(descriptor + n * 4) !== values[n]) fail('数据描述符 CRC 或长度不符')
        end = next
      } else if (entry.zip64Descriptor && (gap === 24 || gap === 20)) {
        const signed = gap === 24
        bound(payloadEnd, gap, next)
        if (signed && u32(payloadEnd) !== 0x08074b50) fail('数据描述符签名无效')
        const descriptor = payloadEnd + (signed ? 4 : 0)
        if (u32(descriptor) !== entry.crc || u64(descriptor + 4) !== entry.compressed || u64(descriptor + 12) !== entry.expanded) {
          fail('数据描述符 CRC 或长度不符')
        }
        end = next
      } else {
        fail('数据描述符长度无效')
      }
    }
    if (end !== next) fail('压缩条目边界不一致')
  }
  if (end !== physicalCentral) fail('本地记录与中央目录边界不符')
  let total = 0
  for (const entry of entries) {
    const lowerName = entry.canonicalName.toLowerCase()
    const isCanvas = !entry.directory && lowerName === 'canvas.fig'
    const isMeta = !entry.directory && lowerName === 'meta.json'
    const isImage = !entry.directory && lowerName.startsWith('images/')
    const entryCap = isCanvas ? Math.max(budget.entry, budget.kiwiData) : budget.entry
    const retain = isCanvas || isImage || (isMeta && entry.expanded <= (budget.metaBytes ?? FIG_META_JSON_LIMIT))
    const content = retain && entry.method !== 0 ? new Uint8Array(entry.expanded) : undefined
    let size = 0, crc = 0xffffffff
    const consume = (chunk: Uint8Array) => {
      size += chunk.length
      total += chunk.length
      if (size > entry.expanded || size > entryCap) fail('实际展开长度超限')
      if (total > budget.total) fail(`展开超过 ${budgetLabel(budget.total)}`)
      if (!isCanvas && size > SMALL_ENTRY && size > entry.compressed * RATIO_LIMIT) fail('实际展开比例超过 200')
      crc = crcUpdate(crc, chunk)
      content?.set(chunk, size - chunk.length)
    }
    const data = bytes.subarray(entry.start, entry.start + entry.compressed)
    if (entry.method === 0) consume(data)
    else inflateFigDeflate(data, entry.expanded, consume)
    if (size !== entry.expanded || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) fail('实际长度或 CRC 校验失败')
    if (retain) {
      const payload = content ?? data.slice()
      if (isCanvas) {
        files['canvas.fig'] = payload
      } else if (isMeta) {
        files['meta.json'] = payload
      } else if (isImage) {
        const rest = entry.canonicalName.slice(7)
        files[`images/${rest}`] = payload
      }
    }
  }
  if (!files['canvas.fig']) fail('缺少 canvas.fig')
  return files
}
