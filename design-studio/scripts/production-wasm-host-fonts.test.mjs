import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { before, test } from 'node:test'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const bindings = process.env.DESIGN_WASM_BINDINGS
  ?? path.join(root, 'design-studio/target/production-wasm-host-fonts')
const missingFaces = [
  'YouSheBiaoTiHei',
  'DINPro-Medium',
  'DINPro-Regular',
  'Alibaba PuHuiTi',
  'Alibaba PuHuiTi Regular',
  'Alibaba PuHuiTi Medium',
  'Alibaba PuHuiTi Bold',
  'Barlow-Medium',
  'Helvetica',
]

let kernel
let noto

before(async () => {
  const wasm = await readFile(path.join(bindings, 'design_kernel_bg.wasm'))
  noto = new Uint8Array(await readFile(path.join(root, 'frontend/design-client/public/fonts/NotoSansSC.ttf')))
  kernel = await import(pathToFileURL(path.join(bindings, 'design_kernel.js')).href)
  await kernel.default({ module_or_path: wasm })
})

function zipStore(files) {
  const parts = []
  const central = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name)
    const data = Buffer.from(file.data)
    const checksum = crc32(data) >>> 0
    const local = Buffer.alloc(30 + name.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    name.copy(local, 30)
    parts.push(local, data)
    const header = Buffer.alloc(46 + name.length)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt32LE(checksum, 16)
    header.writeUInt32LE(data.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(offset, 42)
    name.copy(header, 46)
    central.push(header)
    offset += local.length + data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}

function sketchArchive(fontName) {
  const document = Buffer.from(JSON.stringify({
    _class: 'document', pages: [{ _ref: 'pages/p' }],
  }))
  const page = Buffer.from(JSON.stringify({
    _class: 'page', do_objectID: 'p', name: 'p',
    layers: [{
      _class: 'text', do_objectID: 't', name: 'Text', textBehaviour: 2,
      frame: { _class: 'rect', x: 8, y: 4, width: 140, height: 64 },
      attributedString: {
        _class: 'attributedString', string: 'Ag',
        attributes: [{
          _class: 'stringAttribute', location: 0, length: 2,
          attributes: {
            MSAttributedStringFontAttribute: {
              _class: 'fontDescriptor', attributes: { name: fontName, size: 36 },
            },
            MSAttributedStringColorAttribute: {
              _class: 'color', red: 0.067, green: 0.067, blue: 0.067, alpha: 1,
            },
          },
        }],
      },
    }],
  }))
  const meta = Buffer.from(JSON.stringify({ app: 'com.bohemiancoding.sketch3', version: 136 }))
  return zipStore([
    { name: 'meta.json', data: meta },
    { name: 'document.json', data: document },
    { name: 'pages/p.json', data: page },
  ])
}

function imported(fontName) {
  const report = JSON.parse(kernel.import_sketch_json(sketchArchive(fontName)))
  return report.document
}

function open(document) {
  const engine = new kernel.VectorEngine()
  engine.load_font(noto)
  engine.load_document(JSON.stringify(document))
  return engine
}

function paint(engine, document) {
  const options = JSON.stringify({
    pageId: document.pages[0].id, width: 160, height: 72,
    view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'analytic',
  })
  return { rgba: engine.render_rgba(options), png: engine.render_png(options) }
}

function strongDifferences(left, right) {
  assert.equal(left.length, right.length)
  let count = 0
  for (let index = 0; index < left.length; index += 4) {
    if (Math.abs(left[index] - right[index]) > 16
      || Math.abs(left[index + 1] - right[index + 1]) > 16
      || Math.abs(left[index + 2] - right[index + 2]) > 16
      || Math.abs(left[index + 3] - right[index + 3]) > 16) count += 1
  }
  return count
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function ink(bytes) {
  let count = 0
  for (let index = 0; index < bytes.length; index += 4) {
    if (bytes[index] < 250 || bytes[index + 1] < 250 || bytes[index + 2] < 250) count += 1
  }
  return count
}

function faceIds(engine, document) {
  const layout = JSON.parse(engine.text_layout(JSON.stringify(document.nodes.t)))
  return layout.glyphs.map(glyph => glyph.fontId)
}

function sourceName(document) {
  return document.designSystem.sketchContainers.nodeMetadata.t.bindings.sketchSourceFonts
}

function assertNoEmbeddedFonts(document) {
  assert.ok(document.fonts == null || Object.keys(document.fonts).length === 0)
}

test('production wasm render_png uses each installed sketch face', () => {
  const dejavuDocument = imported('DejaVu Sans')
  const arimoDocument = imported('Arimo')
  const missingDocument = imported('YouSheBiaoTiHei')
  assert.equal(dejavuDocument.nodes.t.textStyle.fontId, 'default')
  assertNoEmbeddedFonts(dejavuDocument)
  assert.ok(sourceName(dejavuDocument).includes('DejaVu Sans'))
  const missing = open(missingDocument)
  const dejavu = open(dejavuDocument)
  const arimo = open(arimoDocument)
  try {
    const missingPaint = paint(missing, missingDocument)
    const dejavuPaint = paint(dejavu, dejavuDocument)
    const arimoPaint = paint(arimo, arimoDocument)
    const dejavuFaces = faceIds(dejavu, dejavuDocument)
    const arimoFaces = faceIds(arimo, arimoDocument)
    const unresolvedFaces = faceIds(missing, missingDocument)
    const dejavuVsMissing = strongDifferences(dejavuPaint.rgba, missingPaint.rgba)
    const arimoVsDejavu = strongDifferences(arimoPaint.rgba, dejavuPaint.rgba)
    console.log(JSON.stringify({
      dejavuVsMissing, arimoVsDejavu,
      inkMissing: ink(missingPaint.rgba), inkDejavu: ink(dejavuPaint.rgba), inkArimo: ink(arimoPaint.rgba),
      missingPngBytes: missingPaint.png.length, dejavuPngBytes: dejavuPaint.png.length, arimoPngBytes: arimoPaint.png.length,
      missingPngSha256: sha256(missingPaint.png), dejavuPngSha256: sha256(dejavuPaint.png), arimoPngSha256: sha256(arimoPaint.png),
      missingRgbaSha256: sha256(missingPaint.rgba), dejavuRgbaSha256: sha256(dejavuPaint.rgba), arimoRgbaSha256: sha256(arimoPaint.rgba),
    }))
    assert.ok(ink(dejavuPaint.rgba) > 20)
    assert.ok(dejavuFaces.every(id => id.startsWith('\0host:')), dejavuFaces.join(','))
    assert.ok(arimoFaces.every(id => id.startsWith('\0host:')))
    assert.ok(unresolvedFaces.every(id => id === 'default'))
    assert.notDeepEqual(dejavuFaces, arimoFaces)
    assert.ok(dejavuVsMissing > 20)
    assert.ok(arimoVsDejavu > 20)
    assert.notDeepEqual(Buffer.from(dejavuPaint.png), Buffer.from(missingPaint.png))
    assert.notDeepEqual(Buffer.from(arimoPaint.png), Buffer.from(dejavuPaint.png))
  } finally {
    missing.free()
    dejavu.free()
    arimo.free()
  }
})

test('production wasm drops the previous document face', () => {
  const firstDocument = imported('DejaVu Sans')
  const engine = open(firstDocument)
  const baseline = open(imported('YouSheBiaoTiHei'))
  try {
    const firstPaint = paint(engine, firstDocument)
    const firstFaces = faceIds(engine, firstDocument)
    const secondDocument = imported('Arimo')
    engine.load_document(JSON.stringify(secondDocument))
    const secondPaint = paint(engine, secondDocument)
    const secondFaces = faceIds(engine, secondDocument)
    const thirdDocument = imported('YouSheBiaoTiHei')
    engine.load_document(JSON.stringify(thirdDocument))
    const thirdPaint = paint(engine, thirdDocument)
    const bundled = paint(baseline, thirdDocument)
    assert.ok(firstFaces.every(id => id.startsWith('\0host:')))
    assert.ok(secondFaces.every(id => id.startsWith('\0host:')))
    assert.notDeepEqual(firstFaces, secondFaces)
    assert.ok(strongDifferences(firstPaint.rgba, secondPaint.rgba) > 20)
    assert.deepEqual(Buffer.from(thirdPaint.rgba), Buffer.from(bundled.rgba))
    assert.deepEqual(Buffer.from(thirdPaint.png), Buffer.from(bundled.png))
    assert.ok(faceIds(engine, thirdDocument).every(id => id === 'default'))
  } finally {
    engine.free()
    baseline.free()
  }
})

test('missing sketch faces stay on the bundled font and sketch export keeps their names', () => {
  const baselineDocument = imported('YouSheBiaoTiHei')
  const baseline = open(baselineDocument)
  try {
    const bundled = paint(baseline, baselineDocument)
    for (const name of missingFaces) {
      const document = imported(name)
      const engine = open(document)
      try {
        const painted = paint(engine, document)
        assert.ok(faceIds(engine, document).every(id => id === 'default'), name)
        assert.ok(ink(painted.rgba) > 20, name)
        assert.deepEqual(Buffer.from(painted.rgba), Buffer.from(bundled.rgba), name)
        assert.deepEqual(Buffer.from(painted.png), Buffer.from(bundled.png), name)
        const exported = kernel.export_sketch_json(JSON.stringify(document))
        assert.ok(exported.length < 100_000, name)
        const reopened = JSON.parse(kernel.import_sketch_json(exported)).document
        assertNoEmbeddedFonts(reopened)
        assert.ok(sourceName(document).includes(name), name)
        assert.ok(sourceName(reopened).includes(name), name)
        const resolved = open(reopened)
        try {
          assert.ok(faceIds(resolved, reopened).every(id => id === 'default'), name)
          assert.deepEqual(Buffer.from(paint(resolved, reopened).png), Buffer.from(bundled.png), name)
        } finally {
          resolved.free()
        }
      } finally {
        engine.free()
      }
    }
  } finally {
    baseline.free()
  }
})
