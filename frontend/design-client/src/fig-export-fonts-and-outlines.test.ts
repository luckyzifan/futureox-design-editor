import { expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { preserveFigLabelBoxes } from './fig-label-boxes'
import { figFontCopy } from './fig-font-copy'
import { export_fig_json, fig_boolean_outline_key_json } from './generated/design-kernel/design_kernel'
import { decodeFig, importFig, retainFigTextBoxes } from './import-fig'
import { applyBundledFigFonts, applyBundledSketchFonts } from './bundled-import-fonts'
import { blank, defaultSizing, defaultTextStyle, node, paint } from './model'

function label(source: string) {
  const d = blank('Copy')
  d.schemaVersion = 44
  const n = node('text', 0, 0, 84.189, 26.4)
  n.text = '编辑文字'
  n.fontSize = 22
  n.textStyle = { ...defaultTextStyle(), wrap: false, lineBoxBaseline: 'sketch-font-leading', lineHeightPixels: 26.4, lineHeight: 1.2 }
  n.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  n.textRuns = [{ start: 0, end: 4, fontSize: 22 }]
  d.nodes[n.id] = n
  d.pages[0].children = [n.id]
  d.designSystem = { ...emptySystem(), fontSources: { [n.id]: { style: source, runs: { 0: source } } } }
  return { d, n }
}

test.each([
  ['Alibaba PuHuiTi-Bold', 'Noto Sans SC', 'Bold'],
  ['Alibaba PuHuiTi Medium', 'Noto Sans SC', 'Medium'],
  ['YouSheBiaoTiHei', 'Noto Sans SC', 'Black'],
  ['DINPro-Regular', 'Inter', 'Regular'],
])('export copy replaces unresolved %s and leaves the source untouched', (name, family, style) => {
  const { d } = label(name)
  const before = JSON.stringify(d)
  expect(figFontCopy(d, 'unrelated')).toBeUndefined()
  const copy = figFontCopy(d, d.pages[0].id)!
  expect(copy.count).toBe(1)
  const bytes = export_fig_json(JSON.stringify(copy.document))
  const text = decodeFig(bytes).data.nodeChanges.find((r: { type: string }) => r.type === 'TEXT')
  expect(text.fontName).toMatchObject({ family, style })
  for (const row of text.textData.styleOverrideTable ?? []) {
    expect(row.fontName ?? text.fontName).toMatchObject({ family, style })
  }
  expect(JSON.stringify(d)).toBe(before)
})

test('the portable copy fits a constrained Han heading without resizing the source or wrapped paragraphs', () => {
  const { d, n } = label('YouSheBiaoTiHei')
  n.width = n.sizing!.maxWidth = 80
  n.height = 27
  n.textStyle!.wrap = true
  const copy = figFontCopy(d)!
  const title = copy.document.nodes[n.id]
  expect(copy.fitted).toBe(1)
  expect([title.fontSize, title.textRuns![0].fontSize]).toEqual([20, 20])
  expect([n.fontSize, n.textRuns![0].fontSize]).toEqual([22, 22])
  const bytes = export_fig_json(JSON.stringify(copy.document))
  const text = decodeFig(bytes).data.nodeChanges.find((r: { type: string }) => r.type === 'TEXT')
  expect(text.fontSize).toBe(20)
  expect(text.textAutoResize).toBe('WIDTH_AND_HEIGHT')
  n.height = 54
  expect(figFontCopy(d)!.fitted).toBe(0)
})

test('explicit file identities, resolved fonts and unfamiliar cuts are not substituted', () => {
  const { d, n } = label('DINPro-Regular')
  const source = d.designSystem!.fontSources![n.id]
  source.digest = 'a'.repeat(40)
  source.runDigests = { 0: 'b'.repeat(40) }
  expect(figFontCopy(d)).toBeUndefined()
  delete source.runDigests
  const copy = figFontCopy(d)!.document
  expect(copy.designSystem!.fontSources![n.id].style).toBe('DINPro-Regular')
  source.resolved = ['DINPro-Regular']
  expect(figFontCopy(d)).toBeUndefined()
  expect(figFontCopy(label('DINPro-Custom').d)).toBeUndefined()
})

test('matching a Sketch face refreshes only the unchanged full-em fallback signature', async () => {
  for (const width of [88, 87]) {
    const { d, n } = label('Barlow-Medium')
    n.width = width
    n.height = 26
    const frame = { width, height: n.height }
    const record = {
      ...frame, frame, signature: structuredClone({ text: n.text, textStyle: n.textStyle, fontSize: n.fontSize, textRuns: n.textRuns }),
    }
    const layouts = { [n.id]: record }
    d.designSystem!.sketchContainers = { textSourceLayouts: layouts }
    await applyBundledSketchFonts(d)
    const matched = layouts[n.id]
    expect([n.width, n.height]).toEqual([width, width === 88 ? 27 : 26])
    expect(matched.frame).toEqual({ width, height: 26 })
    if (width !== 88) {
      expect(matched).toBe(record)
      continue
    }
    expect(matched.height).toBe(27)
    expect(n.textStyle!.weight).toBe(500)
    expect(n.textStyle!.lineBoxBaseline).toBe('figma-pixel-leading')
    expect(n.textStyle!.fontId).not.toBe('default')
    expect(matched.signature.textStyle).toEqual(n.textStyle)
    n.textRuns![0].fontSize = 32
    expect(matched.signature.textRuns![0].fontSize).toBe(22)
  }
})

test('portable Black headings use the explicit FIG face and leave custom runs alone', async () => {
  const { d, n } = label('Noto Sans SC Black')
  n.textStyle!.lineBoxBaseline = 'sketch-fixed-advance'
  n.height = 27
  n.textRuns![0].paragraph = { align: 'center', minimumLineHeight: 26.4, maximumLineHeight: 26.4, indent: 0, spacing: 0 }
  const add = (id: string) => {
    const other = { ...structuredClone(n), id }
    d.nodes[id] = other
    d.pages[0].children.push(id)
    d.designSystem!.fontSources![id] = structuredClone(d.designSystem!.fontSources![n.id])
    return other
  }
  const digest = add('exact'), custom = add('custom'), authored = add('fig'), mixed = add('mixed')
  d.designSystem!.fontSources![digest.id].digest = 'a'.repeat(40)
  custom.textRuns![0].weight = 550
  authored.textStyle!.lineBoxBaseline = 'figma-pixel-leading'
  mixed.textRuns![0].end = 2
  mixed.textRuns!.push({ start: 2, end: 4, weight: 300 })
  const retain = (doc: typeof d) => retainFigTextBoxes(doc)
  await applyBundledFigFonts({ document: d, warnings: [] }, undefined, retain)
  expect(n.textStyle).toMatchObject({ fontId: 'default', weight: 900, lineBoxBaseline: 'figma-pixel-leading' })
  expect(d.designSystem!.fontSources![n.id].resolved).toEqual(['Noto Sans SC Black'])
  for (const untouched of [digest, custom, authored, mixed]) {
    expect(untouched.textStyle!.weight).toBe(400)
    expect(d.designSystem!.fontSources![untouched.id].resolved).toBeUndefined()
  }
})

test('only a single-line, unconstrained full-Han Sketch fallback box adopts the FIG advance', async () => {
  const { d, n } = label('Barlow-Medium')
  const add = (patch: Partial<typeof n>) => {
    const id = 'extra-' + d.pages[0].children.length
    d.nodes[id] = { ...structuredClone(n), ...patch, id }
    d.pages[0].children.push(id)
    d.designSystem!.fontSources![id] = structuredClone(d.designSystem!.fontSources![n.id])
    return d.nodes[id]
  }
  const fitted = add({ width: 88, height: 27 })
  const override = add({ textStyle: { ...n.textStyle!, weight: 700 } })
  const runWeight = add({ textRuns: [{ ...n.textRuns![0], weight: 300 }] })
  const differentBox = add({ width: 87, height: 27 })
  const fixed = add({ sizing: defaultSizing() })
  const wrapped = add({ textStyle: { ...n.textStyle!, wrap: true } })
  const mixed = add({ text: '编辑文字A' })
  const limited = add({ sizing: { ...n.sizing!, maxWidth: 85 } })
  const authored = add({ textStyle: { ...n.textStyle!, lineBoxBaseline: 'figma-pixel-leading' } })
  await applyBundledFigFonts({ document: d, warnings: [] }, undefined, retainFigTextBoxes)
  expect(override.textStyle!.weight).toBe(700)
  expect(runWeight.textStyle!.weight).toBe(400)
  expect(runWeight.textRuns![0].weight).toBe(300)
  expect(mixed.textStyle!.weight).toBe(400)
  for (const item of [n, fitted]) {
    expect(item.textStyle!.weight).toBe(500)
    expect([item.width, item.height]).toEqual([88, 27])
    expect(item.textStyle!.lineBoxBaseline).toBe('figma-pixel-leading')
  }
  for (const item of [fixed, wrapped, mixed, limited, differentBox]) expect(item.textStyle!.lineBoxBaseline).toBe('sketch-font-leading')
  expect([differentBox.width, differentBox.height]).toEqual([87, 27])
  for (const other of [fixed, wrapped, mixed, limited, authored]) expect([other.width, other.height]).toEqual([84.189, 26.4])
})

test.each([false, true])('a verified boolean outline survives reopening and expires on an operand edit, stroke operands %s', stroke => {
  const d = blank('Boolean')
  d.schemaVersion = 44
  const parent = node('vector', 0, 0, 30, 20)
  parent.booleanOperation = 'union'
  parent.fills = [paint('#123456')]
  parent.strokes = []
  parent.vectorGeometry = { fillRule: 'nonzero', fill: [{ move: [0, 0] }, { line: [30, 0] }, { line: [30, 20] }, { line: [0, 20] }, 'close'] }
  const children = [node('rectangle', 0, 0, 20, 20), node('rectangle', 10, 0, 20, 20)]
  for (const child of children) d.nodes[child.id] = child
  parent.children = children.map(child => child.id)
  d.pages[0].children = [parent.id]
  d.nodes[parent.id] = parent
  const key = fig_boolean_outline_key_json(JSON.stringify(parent), JSON.stringify(children))
  expect(key).toBeTruthy()
  const bindings = { figBooleanOutlineKey: key, ...(stroke ? { figBooleanStrokeOperands: 'true' } : {}) }
  d.designSystem = { ...emptySystem(), sketchContainers: { nodeMetadata: { [parent.id]: { bindings } } } }
  const first = importFig(export_fig_json(JSON.stringify(d))).document
  const restored = first.nodes[first.pages[0].children[0]]
  expect(restored.vectorGeometry?.fill).toEqual(parent.vectorGeometry.fill)
  expect(restored.children).toHaveLength(2)
  const records = first.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings: Record<string, string> }>
  expect(records[restored.id].bindings.figBooleanStrokeOperands).toBe(stroke ? 'true' : undefined)
  first.nodes[restored.children[0]].width++
  const changed = decodeFig(export_fig_json(JSON.stringify(first))).data.nodeChanges.find((r: { type: string }) => r.type === 'BOOLEAN_OPERATION')
  expect(changed.fillGeometry).toBeUndefined()
  expect(changed.futureoxBooleanStrokeOperands).toBeUndefined()
})

test('fixed-copy substitution protects editable single-line boxes without changing the hug option', async () => {
  const { d, n } = label('DINPro-Medium')
  n.text = '1234'
  n.width = 48
  n.height = 27
  n.textStyle = { ...defaultTextStyle(), ...n.textStyle, align: 'end', letterSpacing: 2 }
  const before = JSON.stringify(d)
  const copy = figFontCopy(d)
  if (!copy) throw Error('No font substitutions offered')
  expect(copy.labels.size).toBe(1)
  const controller = new AbortController()
  const fixed = await preserveFigLabelBoxes(copy.document, copy.labels, controller.signal)
  const result = fixed.nodes[n.id]
  expect(result).toMatchObject({ text: '1234', width: 48, height: 27, transform: n.transform,
    sizing: { width: 'fixed', height: 'fixed' }, textStyle: { align: 'end', letterSpacing: 0 } })
  expect(result.fontSize).toBeLessThan(n.fontSize)
  expect(result.textRuns?.[0].fontSize).toEqual(result.fontSize)
  expect(copy.document.nodes[n.id].sizing?.width).toBe('hug')
  expect(JSON.stringify(d)).toEqual(before)
  const bytes = export_fig_json(JSON.stringify(fixed))
  const text = decodeFig(bytes).data.nodeChanges.find((r: { type: string }) => r.type === 'TEXT')
  expect(text).toMatchObject({ textAutoResize: 'NONE', textAlignHorizontal: 'RIGHT', size: { x: 48, y: 27 } })
  controller.abort()
  await expect(preserveFigLabelBoxes(copy.document, copy.labels, controller.signal)).rejects.toThrow()
})

test('multiline labels and ranges with their own metrics retain their sizing', () => {
  const { d, n } = label('DINPro-Medium')
  n.text = '1\n23'
  expect(figFontCopy(d)?.labels.size).toBe(0)
  n.text = '1234'
  n.textRuns = [{ start: 0, end: 4, fontSize: 18 }]
  expect(figFontCopy(d)?.labels.size).toBe(0)
})

test('a single word can shrink in a short fixed caption without changing a paragraph', async () => {
  const { d, n } = label('DINPro-Medium')
  delete n.sizing
  n.text = 'TEST'
  n.width = 48
  n.height = 20
  n.textStyle = { ...defaultTextStyle(), ...n.textStyle, wrap: true, verticalAlign: 'center' }
  const copy = figFontCopy(d)!
  expect(copy.labels.size).toBe(1)
  const fixed = await preserveFigLabelBoxes(copy.document, copy.labels, new AbortController().signal)
  expect(fixed.nodes[n.id].fontSize).toBeLessThan(n.fontSize)
  expect(fixed.nodes[n.id].sizing).toBeUndefined()
  expect(fixed.nodes[n.id]).toMatchObject({ width: 48, height: 20, transform: n.transform })
  n.width = 100
  const wide = figFontCopy(d)!
  expect((await preserveFigLabelBoxes(wide.document, wide.labels, new AbortController().signal)).nodes[n.id]).toBe(n)
  n.height = 60
  expect(figFontCopy(d)?.labels.size).toBe(0)
})

test('a portable FIG heading reopens and exports with the same native Black face', async () => {
  const { d, n } = label('YouSheBiaoTiHei')
  n.textStyle!.lineBoxBaseline = 'sketch-fixed-advance'
  n.textStyle!.wrap = true
  n.width = n.sizing!.maxWidth = 80
  n.height = 27
  n.textRuns![0].paragraph = { align: 'center', minimumLineHeight: 26.4, maximumLineHeight: 26.4, spacing: 0, indent: 0 }
  let doc: typeof d = figFontCopy(d)!.document
  for (let cycle = 0; cycle < 2; cycle++) {
    const bytes = export_fig_json(JSON.stringify(doc))
    const wire = decodeFig(bytes).data.nodeChanges.find((row: { type: string }) => row.type === 'TEXT')
    expect(wire.fontName).toMatchObject({ family: 'Noto Sans SC', style: 'Black' })
    doc = (await applyBundledFigFonts(importFig(bytes), undefined, retainFigTextBoxes)).document
    const heading = Object.values(doc.nodes).find(layer => layer.kind === 'text')
    expect(heading?.textStyle).toMatchObject({ weight: 900, lineBoxBaseline: 'figma-pixel-leading' })
    expect([heading?.width, heading?.height]).toEqual([80, 27])
  }
})

test('centered portable captions with a short fixed box keep their original line height and frame', async () => {
  const { d, n } = label('Noto Sans SC Regular')
  delete n.sizing
  n.width = 88
  n.height = 18
  n.textStyle!.wrap = true
  n.textStyle!.verticalAlign = 'center'
  n.textRuns![0].paragraph = { align: 'start', minimumLineHeight: 26.4, maximumLineHeight: 26.4, indent: 0, spacing: 0 }
  const add = (id: string) => {
    const other = { ...structuredClone(n), id }
    d.nodes[id] = other
    d.pages[0].children.push(id)
    d.designSystem!.fontSources![id] = structuredClone(d.designSystem!.fontSources![n.id])
    return other
  }
  const latin = add('latin'), custom = add('custom'), tall = add('tall'), wrapped = add('wrapped'), top = add('top')
  latin.text = 'TEST'
  custom.textRuns![0].weight = 550
  tall.height = 30
  wrapped.text = '编\n文字'
  delete top.textStyle!.verticalAlign
  await applyBundledFigFonts({ document: d, warnings: [] }, undefined, retainFigTextBoxes)
  for (const changed of [n, latin]) {
    expect(changed.textStyle).toMatchObject({ fontId: 'default', weight: 400, lineHeightPixels: 26.4, lineBoxBaseline: 'figma-pixel-leading' })
    expect([changed.width, changed.height]).toEqual([88, 18])
  }
  for (const other of [custom, tall, wrapped, top]) expect(other.textStyle!.lineBoxBaseline).toBe('sketch-font-leading')
})

test('short centered FIG values use Inter leading only after matching the face', async () => {
  const { d, n } = label('Inter-Regular')
  delete n.sizing
  n.height = 18
  n.text = '9.5%'
  n.textStyle!.wrap = true
  n.textStyle!.verticalAlign = 'center'
  n.textRuns![0].paragraph = { align: 'start', minimumLineHeight: 26.4, maximumLineHeight: 26.4, indent: 0, spacing: 0 }
  await applyBundledFigFonts({ document: d, warnings: [] }, undefined, retainFigTextBoxes)
  expect(d.fonts![n.textStyle!.fontId].postscript).toBe('Inter-Regular')
  expect(n.textStyle!.lineBoxBaseline).toBe('figma-pixel-leading')
  const before = structuredClone(n)
  await applyBundledFigFonts({ document: d, warnings: [] }, undefined, retainFigTextBoxes)
  expect(n).toEqual(before)
})
