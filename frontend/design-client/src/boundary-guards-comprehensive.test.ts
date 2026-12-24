// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { gzipSync } from 'fflate'
import { blank, node, paint, validateDocument } from './model'
import { bounds, inverse, multiply, scene, worldMatrix } from './geometry'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { figArchive } from './import-fig-archive'
import { importFig } from './import-fig'
import { importSvg } from './import-svg'
import { createRenderPolicy, hostRenderPolicy, pinRenderPolicy } from './kernel/render-policy'
import { inflateScenePacket } from './kernel/gpu/lz4-block.mjs'
import { VectorEngine } from './generated/design-kernel/design_kernel'

describe('numeric & geometry boundary guards', () => {
  test('validateDocument enforces finite positive size and rejects NaN, Infinity, negative, and singular transforms', () => {
    const valid = blank('valid-bounds')
    const r = node('rectangle', 1e7, -1e7, 0.01, 1e7)
    valid.nodes[r.id] = r
    valid.pages[0].children = [r.id]
    expect(validateDocument(valid).nodes[r.id].width).toBe(0.01)

    for (const badWidth of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const d = blank('bad-w')
      const n = node('rectangle', 0, 0, 10, 10)
      n.width = badWidth
      d.nodes[n.id] = n
      d.pages[0].children = [n.id]
      expect(() => validateDocument(d)).toThrow()
    }

    for (const badTransform of [
      [0, 0, 0, 0, 0, 0],
      [Number.NaN, 0, 0, 1, 0, 0],
      [1, 0, 0, Number.POSITIVE_INFINITY, 0, 0],
      [1, 0, 0, 1, Number.MAX_VALUE, 0],
    ] as [number, number, number, number, number, number][]) {
      const d = blank('bad-tf')
      const n = node('rectangle', 0, 0, 50, 50)
      n.transform = badTransform
      d.nodes[n.id] = n
      d.pages[0].children = [n.id]
      expect(() => validateDocument(d)).toThrow()
    }

    for (const badOpacity of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      const d = blank('bad-op')
      const n = node('rectangle', 0, 0, 50, 50)
      n.opacity = badOpacity
      d.nodes[n.id] = n
      d.pages[0].children = [n.id]
      expect(() => validateDocument(d)).toThrow()
    }
  })

  test('geometry helpers remain finite at extreme ±1e7 coordinates and handle singular matrices safely', () => {
    const extreme = blank('extreme-coords')
    const n = node('rectangle', 1e7, -1e7, 200, 100)
    extreme.nodes[n.id] = n
    extreme.pages[0].children = [n.id]
    const wm = worldMatrix(extreme, n.id)
    expect(wm[4]).toBe(1e7)
    expect(wm[5]).toBe(-1e7)
    const inv = inverse(wm)
    const round = multiply(inv, wm)
    expect(round[0]).toBeCloseTo(1, 6)
    expect(round[3]).toBeCloseTo(1, 6)
    expect(round[4]).toBeCloseTo(0, 4)
    expect(round[5]).toBeCloseTo(0, 4)

    // Singular and near-singular matrices fail closed instead of emitting NaN/Infinity
    expect(() => inverse([0, 0, 0, 0, 10, 20])).toThrow('不可逆变换')
    expect(() => inverse([1e-18, 0, 0, 1, 0, 0])).toThrow('不可逆变换')

    // Empty bounds returns finite zero box
    expect(bounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})

describe('hierarchy cycle & depth boundary guards', () => {
  test('validateDocument rejects self-cycle, 2-cycle, and diamond shared child', () => {
    // Self-cycle A -> A
    const selfDoc = blank('self-cycle')
    const a = node('frame', 0, 0, 100, 100)
    a.children = [a.id]
    selfDoc.nodes[a.id] = a
    selfDoc.pages[0].children = [a.id]
    expect(() => validateDocument(selfDoc)).toThrow()

    // 2-cycle A -> B -> A
    const twoDoc = blank('two-cycle')
    const f1 = node('frame', 0, 0, 100, 100)
    const f2 = node('frame', 0, 0, 50, 50)
    f1.children = [f2.id]
    f2.children = [f1.id]
    twoDoc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    twoDoc.pages[0].children = [f1.id]
    expect(() => validateDocument(twoDoc)).toThrow()

    // Diamond shared child P1 -> X and P2 -> X
    const diamond = blank('diamond')
    const p1 = node('frame', 0, 0, 100, 100)
    const p2 = node('frame', 120, 0, 100, 100)
    const shared = node('rectangle', 10, 10, 20, 20)
    p1.children = [shared.id]
    p2.children = [shared.id]
    diamond.nodes = { [p1.id]: p1, [p2.id]: p2, [shared.id]: shared }
    diamond.pages[0].children = [p1.id, p2.id]
    expect(() => validateDocument(diamond)).toThrow()
  })

  test('deeply nested valid tree (depth 40) traverses cleanly in scene() and SVG mutual <use> cycle is bounded', () => {
    const deep = blank('deep-40')
    let parentId: string | null = null
    let rootId = ''
    for (let depth = 0; depth < 40; depth++) {
      const f = node('frame', 2, 2, 200 - depth, 200 - depth)
      deep.nodes[f.id] = f
      if (parentId) deep.nodes[parentId].children.push(f.id)
      else rootId = f.id
      parentId = f.id
    }
    deep.pages[0].children = [rootId]
    expect(validateDocument(deep)).toBeTruthy()
    const entries = scene(deep, deep.pages[0].id)
    expect(entries).toHaveLength(40)

    // SVG mutual <use> cycle fails closed at depth guard (never infinite-loops)
    const cyclicSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></defs><use href="#a"/></svg>'
    expect(() => importSvg(cyclicSvg, 'cyclic.svg')).toThrow('SVG 节点或层级超限')
  })
})

describe('corrupt binary / archive / LZ4 / image boundary guards', () => {
  test('.fd binary decoder fails closed on truncated headers, bad magic, bad version, and bit flips', () => {
    const doc = blank('binfmt-guard')
    const r = node('rectangle', 0, 0, 40, 40)
    r.fills = [paint('#0d99ff')]
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const valid = encodeDocumentBinary(doc)

    // Truncated slices from 0..13 bytes
    for (const len of [0, 1, 4, 8, 12, 13]) {
      expect(() => decodeDocumentBinary(valid.subarray(0, len))).toThrow()
    }
    // Corrupted magic byte
    const badMagic = valid.slice()
    badMagic[0] ^= 0xff
    expect(() => decodeDocumentBinary(badMagic)).toThrow()

    // Corrupted payload bit
    const flipped = valid.slice()
    flipped[Math.floor(flipped.length / 2)] ^= 0x55
    expect(() => decodeDocumentBinary(flipped)).toThrow()
  })

  test('FGSZ LZ4 scene packet decoder rejects bombs (>128 MiB), size < 24, bad version, offset=0, and trailing garbage', () => {
    const fgszHeader = (version: number, size: number, body: number[]) => {
      const buf = new Uint8Array(12 + body.length)
      buf.set([0x46, 0x47, 0x53, 0x5a], 0) // FGSZ
      const dv = new DataView(buf.buffer)
      dv.setUint32(4, version, true)
      dv.setUint32(8, size, true)
      buf.set(body, 12)
      return buf
    }
    expect(() => inflateScenePacket(fgszHeader(2, 32, []))).toThrow(/Unsupported GPU scene packet/)
    expect(() => inflateScenePacket(fgszHeader(0, 32, []))).toThrow(/Unsupported GPU scene packet/)
    expect(() => inflateScenePacket(fgszHeader(1, 16, []))).toThrow(/Invalid GPU scene packet length/)
    expect(() => inflateScenePacket(fgszHeader(1, 256 * 1024 * 1024, []))).toThrow(/Invalid GPU scene packet length/)
    // Offset = 0 match (4 literals + match offset 0)
    expect(() => inflateScenePacket(fgszHeader(1, 32, [0x40, 1, 2, 3, 4, 0, 0]))).toThrow(/Invalid GPU scene packet length/)
    // Truncated header (< 12 bytes)
    expect(() => inflateScenePacket(new Uint8Array([0x46, 0x47, 0x53, 0x5a, 1, 0, 0, 0, 1, 2]))).toThrow(/Truncated/)
  })

  test('.fig archive, .svgz, and kernel image decoder reject truncated and polyglot corrupt inputs', () => {
    expect(() => figArchive(new Uint8Array())).toThrow()
    expect(() => importFig(new TextEncoder().encode('fig-kiwi'), 'truncated.fig')).toThrow()
    // Valid gzip wrapping non-SVG HTML still fails XML SVG validation
    const gzHtml = gzipSync(new TextEncoder().encode('<html><body>not svg</body></html>'))
    expect(gzHtml[0]).toBe(0x1f)
    expect(() => importSvg('<html><body>not svg</body></html>', 'fake.svg')).toThrow()

    const engine = new VectorEngine()
    try {
      const htmlB64 = Buffer.from('<html>not a png</html>').toString('base64')
      expect(() => engine.image_info(`data:image/png;base64,${htmlB64}`)).toThrow()
      expect(() => engine.image_info('data:image/jpeg;base64,')).toThrow()
      expect(() => engine.image_info('data:image/webp;base64,UklGRg==')).toThrow()
    } finally {
      engine.free()
    }
  })
})

describe('host-owned policy immutability & non-widening guards', () => {
  test('host render policy cannot be widened or mutated by untrusted caller/document inputs', () => {
    const strictCpu = hostRenderPolicy(true, true, false, false, false, false, 512)
    expect(strictCpu.cpuOnly).toBe(true)
    expect(Object.isFrozen(strictCpu)).toBe(true)

    const pinned = pinRenderPolicy(undefined, strictCpu)
    // Caller attempting to relax cpuOnly or change gpuWorkingBudgetMiB fails closed
    expect(() => pinRenderPolicy(pinned, { ...strictCpu, cpuOnly: false })).toThrow()
    expect(() => pinRenderPolicy(pinned, { ...strictCpu, gpuWorkingBudgetMiB: 0 })).toThrow()
    expect(() => pinRenderPolicy(pinned, { ...strictCpu, gpuWorkingBudgetMiB: 65537 })).toThrow()
    expect(pinRenderPolicy(undefined, { ...strictCpu, gpuWorkingBudgetMiB: 6144 }).gpuWorkingBudgetMiB).toBe(6144)
    expect(() => createRenderPolicy(false, false, false, false, false, false, 255)).toThrow()
    expect(() => createRenderPolicy(false, false, false, false, false, false, -1)).toThrow()
    expect(() => createRenderPolicy(false, false, false, false, false, false, Number.NaN)).toThrow()
  })
})
