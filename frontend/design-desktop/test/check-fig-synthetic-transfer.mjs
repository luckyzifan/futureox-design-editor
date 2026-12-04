// Exercise an unmodified export with Sketch 238420's independent FIG reader.
// This is not a Figma Desktop test. To keep exactly those synthetic bytes for
// a later Figma import, set FIG_SYNTHETIC_OUT to a new .fig path. --unicode
// includes one extra page of size controls for #1763.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import init, { export_fig_json } from '../../design-client/src/generated/design-kernel/design_kernel.js'

const client = createRequire(new URL('../../design-client/package.json', import.meta.url))
const { unzipSync, inflateSync } = client('fflate')
const { decodeBinarySchema, compileSchema } = client('kiwi-schema')
const tool = process.env.SKETCHTOOL
assert.ok(tool, 'Set SKETCHTOOL to Sketch 2026.4.1')
assert.match(execFileSync(tool, ['--version'], { encoding: 'utf8' }), /2026\.4\.1 \(238420\)/)
const output = process.env.FIG_SYNTHETIC_OUT
if (output) assert.ok(path.isAbsolute(output) && output.endsWith('.fig'))
const digest = b => createHash('sha256').update(b).digest('hex')

// Four hand-picked colors in a 2 x 2 PNG. No source document or user content.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP46OD2bYstg3r70eLLUwAuWQasQ5XE3wAAAABJRU5ErkJggg==', 'base64')
const fill = color => [{ kind: 'solid', color, visible: true, opacity: 1 }]
const layer = (id, kind, x, y, width, height, fields) => ({
  id, kind, name: id, transform: [1,0,0,1,x,y], width, height, children: [], fills: [], ...fields,
})
const layers = [
  layer('Ranges', 'text', 0, 0, 412, 60, { text: 'A🙂e\u0301Z', fontSize: 32, fills: fill('#212e48'),
    textStyle: { fontId: 'default', weight: 520.75, variations: [{ tag: 'wdth', value: 97.25 }] },
    textRuns: [{ start: 1, end: 3, weight: 450.5, variations: [{ tag: 'GRAD', value: 0.25 }] },
      { start: 3, end: 5, variations: [] }, { start: 5, end: 6, fontSize: 40 }] }),
  layer('Weights', 'text', 0, 78, 412, 60, { text: 'One Two Three', fontSize: 32, fills: fill('#1d3cac'),
    textStyle: { fontId: 'default', weight: 520.75 },
    textRuns: [{ start: 4, end: 7, weight: 450.5 }, { start: 8, end: 13, weight: 700 }] }),
  layer('Raster', 'rectangle', 0, 170, 64, 64, { fills: [
    { kind: 'image', color: '#ffffff', image: 'data:image/png;base64,' + png.toString('base64') },
  ] }),
  layer('Switch', 'frame', 120, 174, 140, 54, { componentSet: true, children: ['On','Off'] }),
  ...['On','Off'].map((value, i) => layer(value, 'frame', 8+66*i, 8, 56, 38, {
    fills: fill(i ? '#607692' : '#16af85'), component: { properties: {}, variants: { Mode: value } },
  })),
  layer('Linked', 'frame', 310, 182, 56, 38, { instance: { componentId: 'On', propertyValues: {}, overrides: {} } }),
]
const doc = { id: 'synthetic', schemaVersion: 38, name: 'FutureoxSynthetic',
  pages: [{ id: 'main', name: 'Samples', background: '#f4f4f4', children: ['Ranges','Weights','Raster','Switch','Linked'] }],
  nodes: Object.fromEntries(layers.map(n => [n.id, n])),
}
const sizes = [32,34,36,40]
const controls = process.argv.includes('--unicode') ? [
  ['ASCII', ['A','B','CD','E']], ['BMP', ['A','B','e\u0301','Z']], ['UTF16', ['A','🙂','e\u0301','Z']],
] : []
if (controls.length) {
  doc.pages.push({ id: 'characters', name: 'Font sizes', background: '#f4f4f4', children: controls.map(([name]) => name) })
  for (const [y, [name, segments]] of controls.entries()) {
    const textRuns = segments.map((part, i) => {
      const start = segments.slice(0, i).join('').length
      return { start, end: start + part.length, fontSize: sizes[i] }
    }).slice(1)
    doc.nodes[name] = layer(name, 'text', 0, y*86, 260, 80, { text: segments.join(''),
      fills: fill('#212e48'), fontSize: sizes[0], textRuns })
  }
}
const bytes = name => readFile(new URL('../../design-client/public/' + name, import.meta.url))
await init({ module_or_path: await bytes('kernel/design_kernel_bg.wasm') })
const fig = export_fig_json(JSON.stringify(doc), undefined, await bytes('fonts/NotoSansSC.ttf'))
const archive = unzipSync(fig), canvas = Buffer.from(archive['canvas.fig'])
// Compile only the schema from the just-generated synthetic sample.
const end = 16 + canvas.readUInt32LE(12)
const codec = compileSchema(decodeBinarySchema(inflateSync(canvas.subarray(16, end))))
const rows = codec.decodeMessage(inflateSync(canvas.subarray(end + 4))).nodeChanges
const named = (all, name) => {
  const matches = all.filter(n => n.name === name)
  assert.equal(matches.length, 1, name)
  return matches[0]
}
const ranges = named(rows, 'Ranges')
assert.equal(named(rows, 'Switch').isStateGroup, true)
assert.deepEqual(named(rows, 'Linked').symbolData.symbolID, named(rows, 'Mode=On').guid)
assert.deepEqual(ranges.textData.characterStyleIDs, [0,1,1,2,2,3])
const nonWeight = row => row.fontVariations?.filter(a => a.axisName !== 'wght').map(a => [a.axisName, a.value])
assert.deepEqual(nonWeight(ranges), [['wdth',97.25]])
assert.deepEqual(ranges.textData.styleOverrideTable.map(nonWeight), [[['GRAD',0.25]], [], undefined])
for (const [name, parts] of controls) {
  const row = named(rows, name)
  assert.deepEqual(row.textData.characterStyleIDs, parts.flatMap((s,i) => Array(s.length).fill(i)))
  assert.deepEqual([row.fontSize, ...row.textData.styleOverrideTable.map(r => r.fontSize)], sizes)
}
const image = Buffer.from(named(rows, 'Raster').fillPaints[0].image.hash).toString('hex')
assert.deepEqual(Buffer.from(archive['images/' + image]), png)
if (output) await writeFile(output, fig, { flag: 'wx', mode: 0o600 })
console.log('PASS authored FIG image, instance link and range IDs', { bytes: fig.length, sha256: digest(fig) })
const weights = named(rows,'Weights')
console.log('Exported weights without source axes', [weights, ...weights.textData.styleOverrideTable].map(row =>
  [row.fontName?.style, row.fontVariations?.find(a => a.axisName === 'wght')?.value ?? null]))

const scratch = await createTestScratch('fig-transfer-')
try {
  const file = path.join(scratch.root, 'Synthetic.fig'), converted = path.join(scratch.root, 'Synthetic.sketch')
  await writeFile(file, fig)
  const offline = (exe, ...args) => execFileSync('/usr/bin/sandbox-exec',
    ['-p','(version 1)(allow default)(deny network*)', exe, ...args],
    { timeout: 90000, env: scratch.environment() })
  offline(path.join(path.dirname(tool), 'fig2sketch'), file, converted)
  offline(tool, 'migrate', converted)
  assert.deepEqual(await readFile(file), Buffer.from(fig))
  const zip = unzipSync(await readFile(converted))
  const read = key => JSON.parse(Buffer.from(zip[key]))
  const pages = read('document.json').pages.map(p => read(p._ref + '.json'))
  assert.equal(pages.length, doc.pages.length)
  const nodes = pages[0].layers
  const set = named(nodes, 'Switch'), link = named(nodes, 'Linked')
  assert.equal(link._class, 'symbolInstance')
  assert.deepEqual(set.layers.map(n => n._class), ['symbolMaster','symbolMaster'])
  assert.equal(link.symbolID, named(set.layers, 'Switch/On').symbolID)
  assert.notEqual(link.symbolID, named(set.layers, 'Switch/Off').symbolID)
  const raster = named(nodes, 'Raster').style.fills.find(p => p.image)
  assert.deepEqual(Buffer.from(zip[raster.image._ref]), png)
  for (const n of layers.filter(l => l.kind === 'text'))
    assert.equal(named(nodes, n.name).attributedString.string, n.text)
  console.log('PASS Sketch text strings, image bytes, component sources and instance link')
  // Report these independently. A matching source link does not prove that
  // the converted group is an editable Variant Set or that axes survived.
  const spans = (name, page = 0) => named(pages[page].layers, name).attributedString.attributes.map(r => {
    const font = r.attributes.MSAttributedStringFontAttribute.attributes
    return [r.location, r.length, font.name, font.size, font.variation ?? null]
  })
  console.log('Observed in Sketch', { variantSet: set.groupBehavior === 3,
    ranges: spans('Ranges'), weights: spans('Weights') })
  for (const [name, parts] of controls) {
    const observed = spans(name, 1).flatMap(([,length,,size]) => Array(length).fill(size))
    const expected = parts.flatMap((s,i) => Array(s.length).fill(sizes[i]))
    if (name !== 'UTF16') assert.deepEqual(observed, expected, name)
    console.log('Font sizes by UTF-16 index', name, { observed, expected })
  }
} finally { await scratch.remove() }
