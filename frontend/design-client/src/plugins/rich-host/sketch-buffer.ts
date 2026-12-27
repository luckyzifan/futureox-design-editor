// Pure-JS, zero-authority, bounded `buffer` / `node:buffer` shim for isolated
// Sketch plugins inside QuickJS (#4922). Allocations are strictly capped at
// 1 MiB and always zero-initialized so uninitialized memory is never exposed.
export const SKETCH_BUFFER_SHIM = `
function __createSketchBuffer() {
  const MAX_BUFFER_BYTES = 1024 * 1024
  const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const BASE64_REV = new Int16Array(128).fill(-1)
  for (let i = 0; i < BASE64_CHARS.length; i++) BASE64_REV[BASE64_CHARS.charCodeAt(i)] = i
  BASE64_REV[45] = 62 // '-'
  BASE64_REV[95] = 63 // '_'

  function normalizeEncoding(enc) {
    if (enc == null || enc === '') return 'utf8'
    const lower = String(enc).toLowerCase()
    if (lower === 'utf8' || lower === 'utf-8') return 'utf8'
    if (lower === 'ascii') return 'ascii'
    if (lower === 'latin1' || lower === 'binary') return 'latin1'
    if (lower === 'hex') return 'hex'
    if (lower === 'base64') return 'base64'
    if (lower === 'base64url') return 'base64url'
    if (lower === 'utf16le' || lower === 'utf-16le' || lower === 'ucs2' || lower === 'ucs-2') return 'utf16le'
    return null
  }

  function assertLength(len) {
    if (typeof len !== 'number' || !Number.isFinite(len) || len < 0 || Math.floor(len) !== len) {
      throw new RangeError('Invalid buffer length: ' + String(len))
    }
    if (len > MAX_BUFFER_BYTES) {
      throw new RangeError('Buffer size exceeds host limit of ' + MAX_BUFFER_BYTES + ' bytes')
    }
    return len
  }

  function utf8Encode(str) {
    const out = []
    for (let i = 0; i < str.length; i++) {
      let cp = str.charCodeAt(i)
      if (cp >= 0xd800 && cp <= 0xdbff) {
        if (i + 1 < str.length) {
          const lo = str.charCodeAt(i + 1)
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00)
            i++
          } else {
            cp = 0xfffd
          }
        } else {
          cp = 0xfffd
        }
      } else if (cp >= 0xdc00 && cp <= 0xdfff) {
        cp = 0xfffd
      }
      if (cp < 0x80) {
        out.push(cp)
      } else if (cp < 0x800) {
        out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
      } else if (cp < 0x10000) {
        out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
      } else {
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
      }
      if (out.length > MAX_BUFFER_BYTES) throw new RangeError('Buffer size exceeds host limit')
    }
    return Uint8Array.from(out)
  }

  function utf8WriteBounded(str, target, offset, maxBytes) {
    let written = 0
    for (let i = 0; i < str.length; i++) {
      let cp = str.charCodeAt(i)
      if (cp >= 0xd800 && cp <= 0xdbff) {
        if (i + 1 < str.length) {
          const lo = str.charCodeAt(i + 1)
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00)
            i++
          } else {
            cp = 0xfffd
          }
        } else {
          cp = 0xfffd
        }
      } else if (cp >= 0xdc00 && cp <= 0xdfff) {
        cp = 0xfffd
      }
      const need = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
      if (written + need > maxBytes) break
      if (need === 1) {
        target[offset + written] = cp
      } else if (need === 2) {
        target[offset + written] = 0xc0 | (cp >> 6)
        target[offset + written + 1] = 0x80 | (cp & 0x3f)
      } else if (need === 3) {
        target[offset + written] = 0xe0 | (cp >> 12)
        target[offset + written + 1] = 0x80 | ((cp >> 6) & 0x3f)
        target[offset + written + 2] = 0x80 | (cp & 0x3f)
      } else {
        target[offset + written] = 0xf0 | (cp >> 18)
        target[offset + written + 1] = 0x80 | ((cp >> 12) & 0x3f)
        target[offset + written + 2] = 0x80 | ((cp >> 6) & 0x3f)
        target[offset + written + 3] = 0x80 | (cp & 0x3f)
      }
      written += need
    }
    return written
  }

  function utf8Decode(bytes, start, end) {
    let out = ''
    let i = start
    while (i < end) {
      const b0 = bytes[i++]
      if (b0 < 0x80) {
        out += String.fromCharCode(b0)
      } else if (b0 >= 0xc2 && b0 <= 0xdf) {
        if (i < end && (bytes[i] & 0xc0) === 0x80) {
          const b1 = bytes[i++]
          out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f))
        } else {
          out += '\\uFFFD'
        }
      } else if (b0 >= 0xe0 && b0 <= 0xef) {
        const lower1 = b0 === 0xe0 ? 0xa0 : 0x80
        const upper1 = b0 === 0xed ? 0x9f : 0xbf
        if (i < end && bytes[i] >= lower1 && bytes[i] <= upper1) {
          const b1 = bytes[i++]
          if (i < end && (bytes[i] & 0xc0) === 0x80) {
            const b2 = bytes[i++]
            out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f))
          } else {
            out += '\\uFFFD'
          }
        } else {
          out += '\\uFFFD'
        }
      } else if (b0 >= 0xf0 && b0 <= 0xf4) {
        const lower1 = b0 === 0xf0 ? 0x90 : 0x80
        const upper1 = b0 === 0xf4 ? 0x8f : 0xbf
        if (i < end && bytes[i] >= lower1 && bytes[i] <= upper1) {
          const b1 = bytes[i++]
          if (i < end && (bytes[i] & 0xc0) === 0x80) {
            const b2 = bytes[i++]
            if (i < end && (bytes[i] & 0xc0) === 0x80) {
              const b3 = bytes[i++]
              const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000
              out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
            } else {
              out += '\\uFFFD'
            }
          } else {
            out += '\\uFFFD'
          }
        } else {
          out += '\\uFFFD'
        }
      } else {
        out += '\\uFFFD'
      }
    }
    return out
  }

  function assertOffset(buf, offset, byteLength) {
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset + byteLength > buf.length) {
      throw new RangeError('Attempt to access memory outside buffer bounds')
    }
    return offset
  }

  function encodeString(str, encoding) {
    const enc = normalizeEncoding(encoding)
    if (!enc) throw new TypeError('Unknown encoding: ' + String(encoding))
    if (enc === 'utf8') return utf8Encode(str)
    if (enc === 'ascii' || enc === 'latin1') {
      assertLength(str.length)
      const out = new Uint8Array(str.length)
      for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff
      return out
    }
    if (enc === 'utf16le') {
      assertLength(str.length * 2)
      const out = new Uint8Array(str.length * 2)
      for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i)
        out[i * 2] = code & 0xff
        out[i * 2 + 1] = (code >> 8) & 0xff
      }
      return out
    }
    if (enc === 'hex') {
      const pairs = Math.floor(str.length / 2)
      assertLength(pairs)
      const out = new Uint8Array(pairs)
      let len = 0
      for (let i = 0; i + 1 < str.length; i += 2) {
        const byte = parseInt(str.slice(i, i + 2), 16)
        if (Number.isNaN(byte)) break
        out[len++] = byte
      }
      return len === pairs ? out : out.subarray(0, len)
    }
    const clean = str.replace(/[^A-Za-z0-9+/_-]/g, '')
    const out = []
    let acc = 0, bits = 0
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i)
      const val = code < 128 ? BASE64_REV[code] : -1
      if (val < 0) continue
      acc = (acc << 6) | val
      bits += 6
      if (bits >= 8) {
        bits -= 8
        out.push((acc >> bits) & 0xff)
        if (out.length > MAX_BUFFER_BYTES) throw new RangeError('Buffer size exceeds host limit')
      }
    }
    return Uint8Array.from(out)
  }

  function decodeBytes(bytes, encoding, start, end) {
    const enc = normalizeEncoding(encoding)
    if (!enc) throw new TypeError('Unknown encoding: ' + String(encoding))
    const s = Math.max(0, Math.min(bytes.length, start | 0))
    const e = Math.max(s, Math.min(bytes.length, end === undefined ? bytes.length : end | 0))
    if (enc === 'utf8') return utf8Decode(bytes, s, e)
    if (enc === 'ascii') {
      let out = ''
      for (let i = s; i < e; i++) out += String.fromCharCode(bytes[i] & 0x7f)
      return out
    }
    if (enc === 'latin1') {
      let out = ''
      for (let i = s; i < e; i++) out += String.fromCharCode(bytes[i])
      return out
    }
    if (enc === 'utf16le') {
      let out = ''
      for (let i = s; i + 1 < e; i += 2) out += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8))
      return out
    }
    if (enc === 'hex') {
      let out = ''
      for (let i = s; i < e; i++) out += bytes[i].toString(16).padStart(2, '0')
      return out
    }
    let out = ''
    for (let i = s; i < e; i += 3) {
      const b0 = bytes[i]
      const has1 = i + 1 < e
      const has2 = i + 2 < e
      const b1 = has1 ? bytes[i + 1] : 0
      const b2 = has2 ? bytes[i + 2] : 0
      const n = (b0 << 16) | (b1 << 8) | b2
      out += BASE64_CHARS[(n >> 18) & 63]
      out += BASE64_CHARS[(n >> 12) & 63]
      out += has1 ? BASE64_CHARS[(n >> 6) & 63] : (enc === 'base64url' ? '' : '=')
      out += has2 ? BASE64_CHARS[n & 63] : (enc === 'base64url' ? '' : '=')
    }
    return enc === 'base64url' ? out.replace(/\\+/g, '-').replace(/\\//g, '_') : out
  }

  function wrapView(u8) {
    Object.setPrototypeOf(u8, Buffer.prototype)
    return u8
  }

  class Buffer extends Uint8Array {
    constructor(arg, encodingOrOffset, length) {
      if (typeof arg === 'number') {
        super(assertLength(arg))
      } else if (typeof arg === 'string') {
        const bytes = encodeString(arg, encodingOrOffset)
        super(bytes.length)
        this.set(bytes)
      } else if (arg instanceof ArrayBuffer) {
        const off = encodingOrOffset ? Math.max(0, encodingOrOffset | 0) : 0
        const len = length !== undefined ? assertLength(length) : assertLength(arg.byteLength - off)
        super(arg, off, len)
      } else if (ArrayBuffer.isView(arg)) {
        assertLength(arg.byteLength)
        super(arg.byteLength)
        this.set(new Uint8Array(arg.buffer, arg.byteOffset, arg.byteLength))
      } else if (arg && typeof arg === 'object' && arg.type === 'Buffer' && Array.isArray(arg.data)) {
        assertLength(arg.data.length)
        super(arg.data.length)
        for (let i = 0; i < arg.data.length; i++) this[i] = arg.data[i] & 0xff
      } else if (arg && typeof arg.length === 'number') {
        assertLength(arg.length)
        super(arg.length)
        for (let i = 0; i < arg.length; i++) this[i] = arg[i] & 0xff
      } else {
        throw new TypeError('First argument must be a string, Buffer, ArrayBuffer, Array, or array-like object')
      }
    }

    static isBuffer(obj) {
      return obj instanceof Buffer
    }

    static isEncoding(encoding) {
      return normalizeEncoding(encoding) !== null
    }

    static byteLength(value, encoding) {
      if (typeof value === 'string') return encodeString(value, encoding).length
      if (ArrayBuffer.isView(value)) return value.byteLength
      if (value instanceof ArrayBuffer) return value.byteLength
      throw new TypeError('The "string" argument must be of type string or an instance of Buffer or ArrayBuffer')
    }

    static from(value, encodingOrOffset, length) {
      if (typeof value === 'string') return new Buffer(value, encodingOrOffset)
      if (value instanceof ArrayBuffer) return new Buffer(value, encodingOrOffset, length)
      if (ArrayBuffer.isView(value) || (value && typeof value === 'object')) return new Buffer(value)
      throw new TypeError('The first argument must be one of type string, Buffer, ArrayBuffer, Array, or Array-like Object')
    }

    static alloc(size, fill, encoding) {
      const buf = new Buffer(assertLength(size))
      if (fill !== undefined && size > 0) buf.fill(fill, 0, size, encoding)
      return buf
    }

    static allocUnsafe(size) {
      return new Buffer(assertLength(size))
    }

    static allocUnsafeSlow(size) {
      return new Buffer(assertLength(size))
    }

    static concat(list, totalLength) {
      if (!Array.isArray(list)) throw new TypeError('"list" argument must be an Array of Buffers')
      let total = 0
      if (totalLength === undefined) {
        for (let i = 0; i < list.length; i++) total += list[i].length
      } else {
        total = assertLength(totalLength)
      }
      assertLength(total)
      const out = Buffer.alloc(total)
      let pos = 0
      for (let i = 0; i < list.length && pos < total; i++) {
        const item = list[i]
        const copyLen = Math.min(item.length, total - pos)
        out.set(item.subarray(0, copyLen), pos)
        pos += copyLen
      }
      return out
    }

    static compare(a, b) {
      if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) {
        throw new TypeError('Arguments must be Buffer or Uint8Array instances')
      }
      if (a === b) return 0
      const len = Math.min(a.length, b.length)
      for (let i = 0; i < len; i++) {
        if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
      }
      return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1)
    }

    toString(encoding, start, end) {
      return decodeBytes(this, encoding, start, end)
    }

    toJSON() {
      return { type: 'Buffer', data: Array.from(this) }
    }

    write(str, offset, length, encoding) {
      let off = 0, len = this.length, enc = 'utf8'
      if (typeof offset === 'string') {
        enc = offset
      } else if (typeof length === 'string') {
        off = Math.max(0, offset | 0)
        enc = length
      } else {
        if (offset !== undefined) off = Math.max(0, offset | 0)
        if (length !== undefined) len = Math.max(0, length | 0)
        if (encoding !== undefined) enc = encoding
      }
      const encNorm = normalizeEncoding(enc)
      if (!encNorm) throw new TypeError('Unknown encoding: ' + String(enc))
      if (off >= this.length || len <= 0) return 0
      const maxBytes = Math.min(len, this.length - off)
      const text = String(str)
      if (encNorm === 'utf8') return utf8WriteBounded(text, this, off, maxBytes)
      const encoded = encodeString(text, encNorm)
      let count = Math.min(encoded.length, maxBytes)
      if (encNorm === 'utf16le') count = count & ~1
      this.set(encoded.subarray(0, count), off)
      return count
    }

    slice(start, end) {
      return wrapView(Uint8Array.prototype.subarray.call(this, start, end))
    }

    subarray(start, end) {
      return wrapView(Uint8Array.prototype.subarray.call(this, start, end))
    }

    copy(target, targetStart, sourceStart, sourceEnd) {
      const ts = Math.max(0, targetStart | 0)
      const ss = Math.max(0, sourceStart | 0)
      const se = sourceEnd === undefined ? this.length : Math.min(this.length, Math.max(ss, sourceEnd | 0))
      const count = Math.min(se - ss, Math.max(0, target.length - ts))
      if (count <= 0) return 0
      target.set(this.subarray(ss, ss + count), ts)
      return count
    }

    equals(other) {
      return Buffer.compare(this, other) === 0
    }

    compare(other, targetStart, targetEnd, sourceStart, sourceEnd) {
      const a = this.subarray(sourceStart || 0, sourceEnd === undefined ? this.length : sourceEnd)
      const b = other.subarray(targetStart || 0, targetEnd === undefined ? other.length : targetEnd)
      return Buffer.compare(a, b)
    }

    fill(value, offset, end, encoding) {
      let off = 0, stop = this.length, enc = encoding
      if (typeof offset === 'string') { enc = offset }
      else {
        if (offset !== undefined) off = Math.max(0, offset | 0)
        if (typeof end === 'string') enc = end
        else if (end !== undefined) stop = Math.min(this.length, Math.max(off, end | 0))
      }
      if (off >= stop) return this
      if (typeof value === 'number') {
        super.fill(value & 0xff, off, stop)
        return this
      }
      const pattern = typeof value === 'string'
        ? encodeString(value, enc)
        : (value instanceof Uint8Array ? value : Uint8Array.of(0))
      if (!pattern.length) {
        super.fill(0, off, stop)
        return this
      }
      for (let i = off; i < stop; i++) this[i] = pattern[(i - off) % pattern.length]
      return this
    }

    indexOf(value, byteOffset, encoding) {
      let off = typeof byteOffset === 'number' ? byteOffset : 0
      const enc = typeof byteOffset === 'string' ? byteOffset : encoding
      if (off < 0) off = Math.max(0, this.length + off)
      if (typeof value === 'number') return Uint8Array.prototype.indexOf.call(this, value & 0xff, off)
      const needle = typeof value === 'string' ? encodeString(value, enc) : (value instanceof Uint8Array ? value : null)
      if (!needle) return -1
      if (needle.length === 0) return Math.min(off, this.length)
      for (let i = off; i <= this.length - needle.length; i++) {
        let match = true
        for (let j = 0; j < needle.length; j++) {
          if (this[i + j] !== needle[j]) { match = false; break }
        }
        if (match) return i
      }
      return -1
    }

    includes(value, byteOffset, encoding) {
      return this.indexOf(value, byteOffset, encoding) !== -1
    }

    readUInt8(offset = 0) { assertOffset(this, offset, 1); return this[offset] }
    readInt8(offset = 0) { assertOffset(this, offset, 1); const v = this[offset]; return v & 0x80 ? v - 0x100 : v }
    readUInt16BE(offset = 0) { assertOffset(this, offset, 2); return (this[offset] << 8) | this[offset + 1] }
    readUInt16LE(offset = 0) { assertOffset(this, offset, 2); return this[offset] | (this[offset + 1] << 8) }
    readInt16BE(offset = 0) { const v = this.readUInt16BE(offset); return v & 0x8000 ? v - 0x10000 : v }
    readInt16LE(offset = 0) { const v = this.readUInt16LE(offset); return v & 0x8000 ? v - 0x10000 : v }
    readUInt32BE(offset = 0) { assertOffset(this, offset, 4); return (((this[offset] << 24) | (this[offset + 1] << 16) | (this[offset + 2] << 8) | this[offset + 3]) >>> 0) }
    readUInt32LE(offset = 0) { assertOffset(this, offset, 4); return (((this[offset + 3] << 24) | (this[offset + 2] << 16) | (this[offset + 1] << 8) | this[offset]) >>> 0) }
    readInt32BE(offset = 0) { assertOffset(this, offset, 4); return (this[offset] << 24) | (this[offset + 1] << 16) | (this[offset + 2] << 8) | this[offset + 3] }
    readInt32LE(offset = 0) { assertOffset(this, offset, 4); return (this[offset + 3] << 24) | (this[offset + 2] << 16) | (this[offset + 1] << 8) | this[offset] }
    writeUInt8(value, offset = 0) { assertOffset(this, offset, 1); this[offset] = value & 0xff; return offset + 1 }
    writeInt8(value, offset = 0) { assertOffset(this, offset, 1); this[offset] = value & 0xff; return offset + 1 }
    writeUInt16BE(value, offset = 0) { assertOffset(this, offset, 2); this[offset] = (value >> 8) & 0xff; this[offset + 1] = value & 0xff; return offset + 2 }
    writeUInt16LE(value, offset = 0) { assertOffset(this, offset, 2); this[offset] = value & 0xff; this[offset + 1] = (value >> 8) & 0xff; return offset + 2 }
    writeInt16BE(value, offset = 0) { return this.writeUInt16BE(value, offset) }
    writeInt16LE(value, offset = 0) { return this.writeUInt16LE(value, offset) }
    writeUInt32BE(value, offset = 0) {
      assertOffset(this, offset, 4)
      this[offset] = (value >>> 24) & 0xff; this[offset + 1] = (value >>> 16) & 0xff
      this[offset + 2] = (value >>> 8) & 0xff; this[offset + 3] = value & 0xff
      return offset + 4
    }
    writeUInt32LE(value, offset = 0) {
      assertOffset(this, offset, 4)
      this[offset] = value & 0xff; this[offset + 1] = (value >>> 8) & 0xff
      this[offset + 2] = (value >>> 16) & 0xff; this[offset + 3] = (value >>> 24) & 0xff
      return offset + 4
    }
    writeInt32BE(value, offset = 0) { return this.writeUInt32BE(value, offset) }
    writeInt32LE(value, offset = 0) { return this.writeUInt32LE(value, offset) }
  }

  Buffer.poolSize = 8192
  return Object.freeze({
    Buffer: Buffer,
    SlowBuffer: Buffer,
    INSPECT_MAX_BYTES: 50,
    kMaxLength: MAX_BUFFER_BYTES,
    constants: Object.freeze({ MAX_LENGTH: MAX_BUFFER_BYTES, MAX_STRING_LENGTH: MAX_BUFFER_BYTES }),
  })
}
`
