import { Decompress } from 'fzstd'

const MAX_ZSTD_FRAMES = 1024

export function isFigZstdStream(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false
  if (bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) return true
  return (bytes[0] & 0xf0) === 0x50 && bytes[1] === 0x2a && bytes[2] === 0x4d && bytes[3] === 0x18
}

interface ScannedFrame {
  skippable: boolean
  start: number
  end: number
  hasChecksum: boolean
  expectedChecksum: number
  declared?: number
}

const MASK64 = 0xffffffffffffffffn
const P1 = 11400714785074694791n
const P2 = 14029467366897019727n
const P3 = 1609587929392839161n
const P4 = 9650029242287828579n
const P5 = 2870177450012600261n
const rotl64 = (v: bigint, r: bigint) => ((v << r) | (v >> (64n - r))) & MASK64
const readU32 = (b: Uint8Array, i: number) =>
  BigInt((b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0)
const readU64 = (b: Uint8Array, i: number) => readU32(b, i) | (readU32(b, i + 4) << 32n)

function xxh64Low32(data: Uint8Array): number {
  const len = data.length
  let p = 0
  let h: bigint
  if (len >= 32) {
    let v1 = (P1 + P2) & MASK64
    let v2 = P2
    let v3 = 0n
    let v4 = (0n - P1) & MASK64
    const round = (acc: bigint, input: bigint) => (rotl64((acc + ((input * P2) & MASK64)) & MASK64, 31n) * P1) & MASK64
    const merge = (acc: bigint, val: bigint) => (((acc ^ round(0n, val)) * P1) + P4) & MASK64
    while (p <= len - 32) {
      v1 = round(v1, readU64(data, p)); p += 8
      v2 = round(v2, readU64(data, p)); p += 8
      v3 = round(v3, readU64(data, p)); p += 8
      v4 = round(v4, readU64(data, p)); p += 8
    }
    h = (rotl64(v1, 1n) + rotl64(v2, 7n) + rotl64(v3, 12n) + rotl64(v4, 18n)) & MASK64
    h = merge(h, v1)
    h = merge(h, v2)
    h = merge(h, v3)
    h = merge(h, v4)
  } else {
    h = P5
  }
  h = (h + BigInt(len)) & MASK64
  while (p <= len - 8) {
    const k1 = (rotl64((readU64(data, p) * P2) & MASK64, 31n) * P1) & MASK64
    h = ((rotl64(h ^ k1, 27n) * P1) + P4) & MASK64
    p += 8
  }
  if (p <= len - 4) {
    h = ((rotl64(h ^ ((readU32(data, p) * P1) & MASK64), 23n) * P2) + P3) & MASK64
    p += 4
  }
  while (p < len) {
    h = (rotl64(h ^ ((BigInt(data[p]) * P5) & MASK64), 11n) * P1) & MASK64
    p += 1
  }
  h = ((h ^ (h >> 33n)) * P2) & MASK64
  h = ((h ^ (h >> 29n)) * P3) & MASK64
  h = (h ^ (h >> 32n)) & MASK64
  return Number(h & 0xffffffffn) >>> 0
}

function scanFigZstdFrames(bytes: Uint8Array, limit: number): { frames: ScannedFrame[]; declared?: number } {
  const fail = (why: string): never => { throw new Error(`FIG Zstd ${why}`) }
  if (!bytes.length) fail('帧不完整')
  let at = 0
  const take = (length: number) => {
    if (length < 0 || at + length > bytes.length) fail('帧不完整')
    const start = at; at += length; return start
  }
  const frames: ScannedFrame[] = []
  let totalDeclared = 0n
  let allDeclared = true
  let sawDataFrame = false

  while (at < bytes.length) {
    if (frames.length >= MAX_ZSTD_FRAMES) fail('帧数量超过上限')
    const frameStart = at
    const magicAt = take(4)
    const b0 = bytes[magicAt], b1 = bytes[magicAt + 1], b2 = bytes[magicAt + 2], b3 = bytes[magicAt + 3]
    // Skippable frame: 0x184D2A50..=0x184D2A5F (LE: 50..5F 2A 4D 18)
    if ((b0 & 0xf0) === 0x50 && b1 === 0x2a && b2 === 0x4d && b3 === 0x18) {
      const lenAt = take(4)
      const skipLen = (bytes[lenAt] | (bytes[lenAt + 1] << 8) | (bytes[lenAt + 2] << 16) | (bytes[lenAt + 3] << 24)) >>> 0
      take(skipLen)
      frames.push({ skippable: true, start: frameStart, end: at, hasChecksum: false, expectedChecksum: 0 })
      continue
    }
    if (b0 !== 0x28 || b1 !== 0xb5 || b2 !== 0x2f || b3 !== 0xfd) {
      fail('无效帧魔数或尾随数据')
    }
    sawDataFrame = true
    const flags = bytes[take(1)]
    if (flags & 0x18) fail('保留位无效')
    const hasChecksum = !!(flags & 4)
    const single = !!(flags & 32), sizeFlag = flags >>> 6
    let window = 0
    if (!single) {
      const descriptor = bytes[take(1)], base = 2 ** (10 + (descriptor >>> 3))
      window = base + (base / 8) * (descriptor & 7)
      if (window > limit) fail('历史窗口超限')
    }
    const dictionaryLength = [0, 1, 2, 4][flags & 3]
    const dictionaryAt = take(dictionaryLength)
    for (let i = 0; i < dictionaryLength; i++) if (bytes[dictionaryAt + i]) fail('不支持外部字典')
    const sizeLength = sizeFlag ? [0, 2, 4, 8][sizeFlag] : single ? 1 : 0
    const sizeAt = take(sizeLength)
    let size = 0n
    for (let i = 0; i < sizeLength; i++) size |= BigInt(bytes[sizeAt + i]) << BigInt(i * 8)
    if (sizeLength === 2) size += 256n
    if (size > BigInt(limit)) fail('内容长度超限')
    const declared = sizeLength ? Number(size) : undefined
    if (declared !== undefined) {
      totalDeclared += BigInt(declared)
      if (totalDeclared > BigInt(limit)) fail('内容长度超限')
    } else {
      allDeclared = false
    }
    if (single) window = declared!
    let last = false
    while (!last) {
      const blockAt = take(3)
      const header = bytes[blockAt] | (bytes[blockAt + 1] << 8) | (bytes[blockAt + 2] << 16)
      last = !!(header & 1)
      const type = (header >>> 1) & 3, length = header >>> 3
      if (type === 3) fail('保留块类型无效')
      if (length > Math.min(window, 128 * 1024)) fail('块长度超过窗口')
      take(type === 1 ? 1 : length)
    }
    let expectedChecksum = 0
    if (hasChecksum) {
      const chkAt = take(4)
      expectedChecksum = (bytes[chkAt] | (bytes[chkAt + 1] << 8) | (bytes[chkAt + 2] << 16) | (bytes[chkAt + 3] << 24)) >>> 0
    }
    frames.push({ skippable: false, start: frameStart, end: at, hasChecksum, expectedChecksum, declared })
  }
  if (!sawDataFrame) fail('缺少数据帧')
  return { frames, declared: allDeclared ? Number(totalDeclared) : undefined }
}

/** Preflight single-frame, multi-frame, skippable-frame, and checksummed Zstd streams
 * before fzstd allocates any window. Enforces strict bounds without rejecting valid RFC 8878 streams. */
export function preflightFigZstd(bytes: Uint8Array, limit: number): number | undefined {
  return scanFigZstdFrames(bytes, limit).declared
}

/** Decode a preflighted Zstd stream frame-by-frame, enforcing the total output byte
 * ceiling and verifying RFC 8878 xxHash64 content checksums whenever `flags & 4` is set. */
export function decompressFigZstd(bytes: Uint8Array, limit: number): Uint8Array {
  const { frames } = scanFigZstdFrames(bytes, limit)
  const parts: Uint8Array[] = []
  let total = 0
  for (const frame of frames) {
    if (frame.skippable) continue
    const slice = bytes.subarray(frame.start, frame.end)
    const chunks: Uint8Array[] = []
    let frameLen = 0
    const stream = new Decompress((chunk) => {
      frameLen += chunk.length
      if (total + frameLen > limit) {
        throw new Error('FIG Zstd 实际展开长度超限')
      }
      chunks.push(chunk.slice())
    })
    for (let i = 0; i < slice.length; i += 4096) {
      stream.push(slice.subarray(i, i + 4096), i + 4096 >= slice.length)
    }
    if (frame.declared !== undefined && frameLen !== frame.declared) {
      throw new Error('FIG Zstd 内容长度不符')
    }
    let out: Uint8Array
    if (chunks.length === 0) out = new Uint8Array(0)
    else if (chunks.length === 1) out = chunks[0]
    else {
      out = new Uint8Array(frameLen)
      let pos = 0
      for (const c of chunks) { out.set(c, pos); pos += c.length }
    }
    total += out.length
    if (frame.hasChecksum && xxh64Low32(out) !== frame.expectedChecksum) {
      throw new Error('FIG Zstd 内容校验和不匹配')
    }
    parts.push(out)
  }
  if (parts.length === 0) return new Uint8Array(0)
  if (parts.length === 1) return parts[0]
  const joined = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}
