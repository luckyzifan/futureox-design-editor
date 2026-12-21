import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, effect, node, stroke, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { initializeKernelModule } from '../../kernel/module'
import { openPlugin, pluginBundleFromZip } from './index'

await initializeKernelModule(readFileSync(new URL('../../../public/kernel/design_kernel_bg.wasm', import.meta.url)))

const root = 'styles.sketchplugin/Contents/Sketch/'
async function run(ed: Editor, script: string) {
  const notices: string[] = []
  const bundle = await pluginBundleFromZip(zipSync({
    [root + 'manifest.json']: strToU8(JSON.stringify({
      name: 'Style test', identifier: 'local.sketch.style-value-test',
      commands: [{ name: 'Run', script: 'main.js', identifier: 'run' }],
    })),
    [root + 'main.js']: strToU8(`function onRun() {
      const sketch = require('sketch')
      const style = sketch.getSelectedDocument().selectedLayers.layers[0].style
      ${script}
    }`),
  }))
  const host = await openPlugin(ed, bundle, { command: 'run', onNotify: msg => notices.push(msg) })
  host.close()
  return notices
}

function setup(blur: 'blur' | 'background-blur' | null) {
  const doc = blank('Sketch style test')
  const layer = node('rectangle', 20, 30, 100, 50)
  const firstStroke = { ...stroke('#003366'), width: 4, cap: 'round' as const, dash: '3,5' }
  const secondStroke = { ...stroke('#663300'), width: 7, align: 'inside' as const }
  const outer = { ...effect('shadow'), x: 6, y: 3, radius: 8, showShadowBehindNode: false }
  const inner = { ...effect('inner-shadow'), x: -3, y: 1, radius: 4, visible: false }
  const blurEffect = blur ? { ...effect(blur), radius: 11, visible: false } : null
  layer.strokes = [firstStroke, secondStroke]
  layer.effects = blurEffect ? [outer, blurEffect, inner] : [outer, inner]
  const control = node('rectangle', 120, 30, 50, 50)
  doc.nodes = { [layer.id]: layer, [control.id]: control }
  doc.pages[0].children = [layer.id, control.id]
  const ed = new Editor(doc)
  ed.select([layer.id])
  return { ed, layer, outer, inner, blurEffect, firstStroke, secondStroke, control }
}

it.each([
  ['blur', 'Gaussian'],
  ['background-blur', 'Background'],
  [null, null],
] as const)('reads existing Sketch inner shadow and %s without modifying authored style', async (kind, blurType) => {
  const { ed, inner } = setup(kind)
  try {
    const before = encodeDocumentBinary(ed.authoredDocument)
    const notes = await run(ed, `
      const blur = style.blurs[0]
      sketch.UI.message(JSON.stringify({
        shadow: style.innerShadows[0].isInnerShadow,
        shadowEnabled: style.innerShadows[0].enabled,
        x: style.innerShadows[0].x,
        outer: style.shadows[0].isInnerShadow,
        blurs: style.blurs.length, type: blur?.blurType ?? null,
        radius: style.blur?.radius ?? null, blurEnabled: blur?.enabled ?? null,
        thickness: style.borders.map(b => b.thickness),
      }))
    `)
    expect(notes).toHaveLength(1)
    expect(JSON.parse(notes[0])).toEqual({
      shadow: true, shadowEnabled: false, x: inner.x, outer: false,
      blurs: kind ? 1 : 0, type: blurType, radius: kind ? 11 : null,
      blurEnabled: kind ? false : null, thickness: [4, 7],
    })
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
    expect(ed.canUndo).toBe(false)
  } finally { ed.dispose() }
})

it('commits indexed border thickness and shadow fields without repainting or replacing adjacent entries', async () => {
  const { ed, layer, outer, inner, blurEffect, firstStroke, secondStroke, control } = setup('blur')
  try {
    const before = encodeDocumentBinary(ed.authoredDocument)
    const notes = await run(ed, `
      const border = style.borders[1], outer = style.shadows[0], inner = style.innerShadows[0]
      border.thickness = 13
      outer.x = 12
      outer.y = -2
      inner.blur = 7
      inner.enabled = true
      sketch.UI.message([border.thickness, outer.x, outer.y, inner.blur, inner.enabled].join(','))
    `)
    expect(notes).toEqual(['13,12,-2,7,true'])
    const next = ed.authoredDocument.nodes[layer.id]
    expect(next.strokes).toEqual([firstStroke, { ...secondStroke, width: 13 }])
    expect(next.effects).toEqual([{ ...outer, x: 12, y: -2 }, blurEffect, { ...inner, radius: 7, visible: true }])
    expect(ed.authoredDocument.nodes[control.id]).toEqual(control)
    const after = encodeDocumentBinary(ed.authoredDocument)
    const cold = new Editor(decodeDocumentBinary(after) as DesignDocument)
    try {
      cold.select([layer.id])
      const readback = await run(cold, `sketch.UI.message([style.borders[1].thickness, style.shadows[0].x, style.shadows[0].y, style.innerShadows[0].blur, style.innerShadows[0].enabled].join(','))`)
      expect(readback).toEqual(notes)
    } finally { cold.dispose() }
    ed.undo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
    expect(ed.canUndo).toBe(false)
    ed.redo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(after)
  } finally { ed.dispose() }
})

it('does not queue rejected negative widths and non-finite shadow offsets', async () => {
  const { ed } = setup(null)
  try {
    const before = encodeDocumentBinary(ed.authoredDocument)
    const notes = await run(ed, `
      let rejected = 0;
      try { style.borders[0].thickness = -1 } catch (_) { rejected++ }
      try { style.shadows[0].x = Infinity } catch (_) { rejected++ }
      sketch.UI.message(String(rejected))
    `)
    expect(notes).toEqual(['2'])
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
    expect(ed.canUndo).toBe(false)
  } finally { ed.dispose() }
})
