import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,paint,stroke,effect,defaultLayout,validateDocument} from '../../model'
import {defaultColorSettings} from '../../color'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {localSketchSmallTiff} from './sketch-small-tiff'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
function fixture(){const d=blank('local TIFF'),r=node('rectangle',100,40,100,100);d.nodes[r.id]=r;d.pages[0].children=[r.id];return {d,r}}
/** Minimal uncompressed RGBA/8-bit TIFF IFD decoder (little & big endian) to verify
 * actual exported pixel alpha centroids without external dependencies. */
function decodeTiffAlphaCentroid(bytes: Uint8Array): { width: number; height: number; cx: number; cy: number; alphaSum: number } {
  const le = bytes[0] === 0x49 && bytes[1] === 0x49
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d
  if (!le && !be) throw new Error('Not a TIFF buffer')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(view.getUint16(2, le)).toBe(42)
  const ifdOffset = view.getUint32(4, le)
  const entryCount = view.getUint16(ifdOffset, le)
  let width = 0, height = 0, samplesPerPixel = 4, compression = 1
  let stripOffsets: number[] = [], stripByteCounts: number[] = []
  const readValues = (type: number, count: number, valueOffset: number) => {
    const size = type === 3 ? 2 : type === 4 ? 4 : 1
    const base = count * size <= 4 ? valueOffset : view.getUint32(valueOffset, le)
    const out: number[] = []
    for (let i = 0; i < count; i++) {
      out.push(type === 3 ? view.getUint16(base + i * 2, le) : type === 4 ? view.getUint32(base + i * 4, le) : bytes[base + i])
    }
    return out
  }
  for (let i = 0; i < entryCount; i++) {
    const pos = ifdOffset + 2 + i * 12
    const tag = view.getUint16(pos, le)
    const type = view.getUint16(pos + 2, le)
    const count = view.getUint32(pos + 4, le)
    const vals = readValues(type, count, pos + 8)
    if (tag === 256) width = vals[0]
    else if (tag === 257) height = vals[0]
    else if (tag === 259) compression = vals[0]
    else if (tag === 273) stripOffsets = vals
    else if (tag === 277) samplesPerPixel = vals[0]
    else if (tag === 279) stripByteCounts = vals
  }
  expect(compression).toBe(1)
  expect(samplesPerPixel).toBe(4)
  const rgba = new Uint8Array(width * height * 4)
  let dst = 0
  for (let i = 0; i < stripOffsets.length; i++) {
    const slice = bytes.subarray(stripOffsets[i], stripOffsets[i] + stripByteCounts[i])
    rgba.set(slice, dst)
    dst += slice.byteLength
  }
  let alphaSum = 0, wx = 0, wy = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3]
      if (!a) continue
      alphaSum += a
      wx += (x + 0.5) * a
      wy += (y + 0.5) * a
    }
  }
  return { width, height, cx: alphaSum ? wx / alphaSum : width / 2, cy: alphaSum ? wy / alphaSum : height / 2, alphaSum }
}

test('local TIFF is an actual byte buffer and does not mutate authored state',()=>{
 const {d,r}=fixture();const before=JSON.stringify(d),bytes=localSketchSmallTiff(d,r.id,1.28)
 expect([[73,73,42,0],[77,77,0,42]]).toContainEqual([...bytes.slice(0,4)]);expect(bytes.byteLength).toBeGreaterThan(128*128*4);expect(JSON.stringify(d)).toBe(before)
})
test.each(['oversize','nan','unknown','text','image','scaled','bound','grid','managed color','mask','too many nodes'] as const)('unsupported local TIFF fails safely: %s',kind=>{
 const {d,r}=fixture();let id=r.id,scale:unknown=1
 if(kind==='oversize')scale=3
 if(kind==='nan')scale=NaN
 if(kind==='unknown')id='missing'
 if(kind==='text')r.kind='text'
 if(kind==='image')r.fills=[{...paint('#ff0000'),kind:'image',image:'resource'}]
 if(kind==='scaled')r.transform=[2,0,0,1,100,40]
 if(kind==='bound')r.bindings={opacity:'var'}
 if(kind==='grid')r.layout={...defaultLayout(),mode:'grid'}
 if(kind==='managed color')d.colorManagement=defaultColorSettings()
 if(kind==='mask')r.mask=true
 if(kind==='too many nodes'){r.kind='group';r.fills=[];r.children=Array.from({length:64},()=>{const n=node('rectangle',0,0,1,1);d.nodes[n.id]=n;return n.id})}
 const before=JSON.stringify(d);expect(()=>localSketchSmallTiff(d,id,scale)).toThrow();expect(JSON.stringify(d)).toBe(before)
})
test('local TIFF supports resource-free strokes, gradients, boolean operations, local shadows, frames and lines (#5780)', () => {
  // Stroked asymmetric group (heavy stroke on left bar, thin dot on right)
  const doc = blank('Styled TIFF')
  doc.schemaVersion = 43
  const g = node('group', 20, 30, 100, 100)
  g.fills = []
  const left = node('rectangle', 0, 0, 20, 100)
  left.fills = [{ ...paint('#2244aa'), kind: 'linear', stops: [{ offset: 0, color: '#2244aa' }, { offset: 1, color: '#88ccff' }] }]
  left.strokes = [stroke('#111827', 4)]
  left.effects = [{ ...effect('shadow'), radius: 4, x: 0, y: 2 }]
  const bar = node('line', 0, 80, 100, 1)
  bar.strokes = [stroke('#111827', 4)]
  g.children = [left.id, bar.id]
  doc.nodes[g.id] = g; doc.nodes[left.id] = left; doc.nodes[bar.id] = bar
  doc.pages[0].children = [g.id]
  const before = JSON.stringify(doc)
  const tiff = localSketchSmallTiff(doc, g.id, 1)
  const decoded = decodeTiffAlphaCentroid(tiff)
  expect(decoded.width).toBe(100)
  expect(decoded.height).toBe(100)
  expect(decoded.alphaSum).toBeGreaterThan(0)
  expect(decoded.cx).toBeLessThan(35)
  expect(JSON.stringify(doc)).toBe(before)

  // Boolean subtract shape (left-heavy L cutout)
  const boolDoc = blank('Boolean TIFF')
  boolDoc.schemaVersion = 43
  const shape = node('vector', 0, 0, 100, 100)
  shape.fills = [paint('#334155')]
  shape.booleanOperation = 'subtract'
  const base = node('rectangle', 0, 0, 100, 100)
  base.fills = [paint('#334155')]
  const cutout = node('rectangle', 40, 0, 60, 60)
  cutout.fills = [paint('#334155')]
  shape.children = [base.id, cutout.id]
  boolDoc.nodes[shape.id] = shape; boolDoc.nodes[base.id] = base; boolDoc.nodes[cutout.id] = cutout
  boolDoc.pages[0].children = [shape.id]
  const boolDecoded = decodeTiffAlphaCentroid(localSketchSmallTiff(boolDoc, shape.id, 1))
  expect(boolDecoded.cx).toBeLessThan(45)
  expect(boolDecoded.cy).toBeGreaterThan(55)

  // Pattern/shader/backdrop effects still fail closed
  const { d, r } = fixture()
  r.effects = [effect('background-blur')]
  expect(() => localSketchSmallTiff(d, r.id, 1)).toThrow()
  r.effects = []
  r.strokes = [{ ...stroke('#000000', 2), paint: { ...paint('#000000'), kind: 'image', image: 'res' } }]
  expect(() => localSketchSmallTiff(d, r.id, 1)).toThrow()
})

test('Magic Aligner-style synchronous TIFF export aligns stroked, rotated and axis-constrained selections with exact FD undo/redo (#5780)', async () => {
  const plugin = buildSketchPluginBundle(
    {
      name: 'Magic Aligner Fixture',
      identifier: 'qa.magic.aligner.5780',
      commands: [
        { identifier: 'alignBoth', name: 'Align Both', script: 'cmd.js', handler: 'alignBoth' },
        { identifier: 'alignX', name: 'Align X', script: 'cmd.js', handler: 'alignX' },
      ],
    },
    new Map([['cmd.js', `
      const sketch = require('sketch')
      function centroidShift(buf, width, height) {
        const le = buf[0] === 0x49 && buf[1] === 0x49
        const u16 = off => le ? (buf[off] | (buf[off + 1] << 8)) : ((buf[off] << 8) | buf[off + 1])
        const u32 = off => le
          ? (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0
          : ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0
        const ifd = u32(4), entries = u16(ifd)
        let w = 0, h = 0, offsets = [], counts = []
        const vals = (type, count, voff) => {
          const sz = type === 3 ? 2 : type === 4 ? 4 : 1
          const base = count * sz <= 4 ? voff : u32(voff)
          const out = []
          for (let i = 0; i < count; i++) out.push(type === 3 ? u16(base + i * 2) : type === 4 ? u32(base + i * 4) : buf[base + i])
          return out
        }
        for (let i = 0; i < entries; i++) {
          const p = ifd + 2 + i * 12, tag = u16(p), type = u16(p + 2), count = u32(p + 4)
          if (tag === 256) w = vals(type, count, p + 8)[0]
          else if (tag === 257) h = vals(type, count, p + 8)[0]
          else if (tag === 273) offsets = vals(type, count, p + 8)
          else if (tag === 279) counts = vals(type, count, p + 8)
        }
        let sum = 0, wx = 0, wy = 0, row = 0, col = 0
        for (let s = 0; s < offsets.length; s++) {
          for (let o = offsets[s]; o < offsets[s] + counts[s]; o += 4) {
            const a = buf[o + 3]
            if (a) { sum += a; wx += (col + 0.5) * a; wy += (row + 0.5) * a }
            if (++col === w) { col = 0; row++ }
          }
        }
        return {
          dx: sum ? Math.round((w / 2 - wx / sum) * (width / w)) : 0,
          dy: sum ? Math.round((h / 2 - wy / sum) * (height / h)) : 0,
        }
      }
      function align(axis) {
        const layers = sketch.getSelectedDocument().selectedLayers.layers
        for (const layer of layers) {
          const prevRot = layer.transform.rotation
          if (prevRot !== 0) layer.transform.rotation = 0
          const buf = sketch.export(layer, { formats: 'tiff', output: false, scales: 1 })
          if (!Buffer.isBuffer(buf)) throw new Error('expected synchronous TIFF Buffer')
          const shift = centroidShift(buf, layer.frame.width, layer.frame.height)
          if (axis === 'both' || axis === 'x') layer.frame.x += shift.dx
          if (axis === 'both' || axis === 'y') layer.frame.y += shift.dy
          if (prevRot !== 0) layer.transform.rotation = prevRot
        }
      }
      module.exports = { alignBoth: () => align('both'), alignX: () => align('x') }
    `]]),
  )

  const doc = blank('Magic Aligner')
  const g = node('group', 100, 100, 100, 100)
  g.fills = []
  // Rotate group by 30° around center to verify rotation reset + restore
  const rad = -30 * Math.PI / 180
  const c = Math.cos(rad), s = Math.sin(rad)
  g.transform = [c, s, -s, c, 150 - (50 * c - 50 * s), 150 - (50 * s + 50 * c)]
  const bar = node('rectangle', 0, 0, 20, 100)
  bar.fills = [paint('#0d99ff')]
  bar.strokes = [stroke('#111827', 2)]
  g.children = [bar.id]
  doc.nodes[g.id] = g; doc.nodes[bar.id] = bar
  doc.pages[0].children = [g.id]

  const editor = new Editor(doc)
  editor.select([g.id])
  const before = encodeDocumentBinary(editor.authoredDocument)
  const beforeTx = editor.authoredDocument.nodes[g.id].transform[4]
  const beforeTy = editor.authoredDocument.nodes[g.id].transform[5]
  try {
    const run = await openPlugin(editor, plugin, { command: 'alignX' })
    run.close()
    const after = editor.authoredDocument.nodes[g.id]
    // Rotation preserved at 30° and shifted along +X only (left-heavy bar moves right to center)
    const rotDeg = Math.atan2(-after.transform[1], after.transform[0]) * 180 / Math.PI
    expect(rotDeg).toBeCloseTo(30, 4)
    expect(after.transform[4]).toBeGreaterThan(beforeTx + 20)
    expect(after.transform[5]).toBeCloseTo(beforeTy, 4)
    const fd = encodeDocumentBinary(editor.authoredDocument)
    expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(fd)))).toEqual(fd)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(fd)
  } finally {
    editor.dispose()
  }
})
