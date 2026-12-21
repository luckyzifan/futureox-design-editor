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

// XXH64 (RFC 8878 content checksum) on pairs of unsigned 32-bit words.
// The per-byte BigInt version forced one heap BigInt allocation per byte;
// 16-bit limb multiplication keeps every intermediate below 2^53.
const P1L = 0x85ebca87, P1H = 0x9e3779b1
const P2L = 0x27d4eb4f, P2H = 0xc2b2ae3d
const P3L = 0x9e3779f9, P3H = 0x165667b1
const P4L = 0xc2b2ae63, P4H = 0x85ebca77
const P5L = 0x165667c5, P5H = 0x27d4eb2f
type U64 = [number, number]

const add64 = (aL: number, aH: number, bL: number, bH: number): U64 => {
  const sum = aL + bL
  return [sum >>> 0, (aH + bH + (sum > 0xffffffff ? 1 : 0)) >>> 0]
}
const mul32 = (a: number, b: number): U64 => {
  const a0 = a & 0xffff, a1 = a >>> 16
  const b0 = b & 0xffff, b1 = b >>> 16
  const p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1
  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff)
  return [
    (((mid & 0xffff) << 16) | (p00 & 0xffff)) >>> 0,
    ((mid >>> 16) + (p01 >>> 16) + (p10 >>> 16) + p11) >>> 0,
  ]
}
const mul64 = (aL: number, aH: number, bL: number, bH: number): U64 => {
  const [lo, hi0] = mul32(aL, bL)
  const hi = (hi0 + Math.imul(aL, bH) + Math.imul(aH, bL)) >>> 0
  return [lo, hi]
}
const rotl64 = (lo: number, hi: number, r: number): U64 => [
  ((lo << r) | (hi >>> (32 - r))) >>> 0,
  ((hi << r) | (lo >>> (32 - r))) >>> 0,
]
const xorShiftRight = (lo: number, hi: number, r: number): U64 => {
  if (r === 32) return [(lo ^ hi) >>> 0, hi >>> 0]
  if (r > 32) return [(lo ^ (hi >>> (r - 32))) >>> 0, hi >>> 0]
  return [(lo ^ ((lo >>> r) | (hi << (32 - r)))) >>> 0, (hi ^ (hi >>> r)) >>> 0]
}
const u32 = (b: Uint8Array, i: number) =>
  (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0
const readU64 = (b: Uint8Array, i: number): U64 => [u32(b, i), u32(b, i + 4)]
const round64 = (accL: number, accH: number, inputL: number, inputH: number): U64 => {
  const [pL, pH] = mul64(inputL, inputH, P2L, P2H)
  const [sL, sH] = add64(accL, accH, pL, pH)
  const [rL, rH] = rotl64(sL, sH, 31)
  return mul64(rL, rH, P1L, P1H)
}
const merge64 = (h: U64, value: U64): U64 => {
  const [rL, rH] = round64(0, 0, value[0], value[1])
  const [mL, mH] = mul64((h[0] ^ rL) >>> 0, (h[1] ^ rH) >>> 0, P1L, P1H)
  return add64(mL, mH, P4L, P4H)
}

export function xxh64Low32(data: Uint8Array): number {
  const len = data.length
  let p = 0
  let h: U64
  if (len >= 32) {
    let v1 = add64(P1L, P1H, P2L, P2H)
    let v2: U64 = [P2L, P2H]
    let v3: U64 = [0, 0]
    let v4: U64 = [(-P1L) >>> 0, (~P1H) >>> 0]
    while (p <= len - 32) {
      let [l, hi] = readU64(data, p); v1 = round64(v1[0], v1[1], l, hi); p += 8
      ;[l, hi] = readU64(data, p); v2 = round64(v2[0], v2[1], l, hi); p += 8
      ;[l, hi] = readU64(data, p); v3 = round64(v3[0], v3[1], l, hi); p += 8
      ;[l, hi] = readU64(data, p); v4 = round64(v4[0], v4[1], l, hi); p += 8
    }
    const a = rotl64(v1[0], v1[1], 1)
    const b = rotl64(v2[0], v2[1], 7)
    const c = rotl64(v3[0], v3[1], 12)
    const d = rotl64(v4[0], v4[1], 18)
    const ab = add64(a[0], a[1], b[0], b[1])
    const cd = add64(c[0], c[1], d[0], d[1])
    h = add64(ab[0], ab[1], cd[0], cd[1])
    h = merge64(h, v1)
    h = merge64(h, v2)
    h = merge64(h, v3)
    h = merge64(h, v4)
  } else {
    h = [P5L, P5H]
  }
  h = add64(h[0], h[1], len >>> 0, Math.floor(len / 0x1_0000_0000))
  while (p <= len - 8) {
    const [l, hi] = readU64(data, p)
    const k1 = round64(0, 0, l, hi)
    const r = rotl64((h[0] ^ k1[0]) >>> 0, (h[1] ^ k1[1]) >>> 0, 27)
    const m = mul64(r[0], r[1], P1L, P1H)
    h = add64(m[0], m[1], P4L, P4H)
    p += 8
  }
  if (p <= len - 4) {
    const [mL, mH] = mul64(u32(data, p), 0, P1L, P1H)
    const r = rotl64((h[0] ^ mL) >>> 0, (h[1] ^ mH) >>> 0, 23)
    const m = mul64(r[0], r[1], P2L, P2H)
    h = add64(m[0], m[1], P3L, P3H)
    p += 4
  }
  while (p < len) {
    const [mL, mH] = mul64(data[p], 0, P5L, P5H)
    const r = rotl64((h[0] ^ mL) >>> 0, (h[1] ^ mH) >>> 0, 11)
    h = mul64(r[0], r[1], P1L, P1H)
    p += 1
  }
  let x = xorShiftRight(h[0], h[1], 33)
  h = mul64(x[0], x[1], P2L, P2H)
  x = xorShiftRight(h[0], h[1], 29)
  h = mul64(x[0], x[1], P3L, P3H)
  x = xorShiftRight(h[0], h[1], 32)
  return x[0] >>> 0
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
    const declaredOut = frame.declared !== undefined ? new Uint8Array(frame.declared) : undefined
    const chunks: Uint8Array[] = []
    let written = 0
    let frameLen = 0
    const stream = new Decompress((chunk) => {
      frameLen += chunk.length
      if (total + frameLen > limit) {
        throw new Error('FIG Zstd 实际展开长度超限')
      }
      if (declaredOut !== undefined) {
        if (frameLen > declaredOut.length) throw new Error('FIG Zstd 内容长度不符')
        declaredOut.set(chunk, written)
        written += chunk.length
      } else {
        chunks.push(chunk.slice())
      }
    })
    for (let i = 0; i < slice.length; i += 4096) {
      stream.push(slice.subarray(i, i + 4096), i + 4096 >= slice.length)
    }
    if (frame.declared !== undefined && frameLen !== frame.declared) {
      throw new Error('FIG Zstd 内容长度不符')
    }
    let out: Uint8Array
    if (declaredOut !== undefined) out = declaredOut
    else if (chunks.length === 0) out = new Uint8Array(0)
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
