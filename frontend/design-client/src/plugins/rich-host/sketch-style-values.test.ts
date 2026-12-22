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

it('repro #4931: Document.selectedLayers reads inner shadows/blurs and saves border, shadow and blur edits through FD', async () => {
  const doc = blank('Issue 4931 style bridge')
  const layer = node('rectangle', 20, 30, 100, 50)
  const border = { ...stroke('#000000'), width: 4 }
  const outer = { ...effect('shadow'), x: 6, y: 2, radius: 8, color: '#000000', opacity: 0.4 }
  const inner = { ...effect('inner-shadow'), x: 5, y: 1, radius: 4, visible: true }
  const blur = { ...effect('blur'), radius: 6, visible: true }
  layer.strokes = [border]
  layer.effects = [outer, inner, blur]
  doc.nodes = { [layer.id]: layer }
  doc.pages[0].children = [layer.id]
  const ed = new Editor(doc)
  try {
    ed.select([layer.id])
    const before = encodeDocumentBinary(ed.authoredDocument)
    const notes = await run(ed, `
      const selectedLayer = sketch.getSelectedDocument().selectedLayers.layers[0]
      const current = selectedLayer.style
      const before = {
        thickness: current.borders[0].thickness,
        outerX: current.shadows[0].x,
        innerX: current.innerShadows[0].x,
        innerIsInner: current.innerShadows[0].isInnerShadow,
        blurRadius: current.blur.radius,
        blurCount: current.blurs.length,
        blurType: current.blurs[0].blurType,
      }
      current.borders[0].thickness = 13
      current.shadows[0].x = 12
      current.innerShadows[0].x = 9
      current.blurs[0].radius = 7
      current.blurs[0].blurType = 'Background'
      sketch.UI.message(JSON.stringify({
        before,
        after: {
          thickness: current.borders[0].thickness,
          outerX: current.shadows[0].x,
          innerX: current.innerShadows[0].x,
          blurRadius: current.blur.radius,
          blurType: current.blur.blurType,
        },
      }))
    `)
    expect(JSON.parse(notes[0])).toEqual({
      before: {
        thickness: 4, outerX: 6, innerX: 5, innerIsInner: true,
        blurRadius: 6, blurCount: 1, blurType: 'Gaussian',
      },
      after: { thickness: 13, outerX: 12, innerX: 9, blurRadius: 7, blurType: 'Background' },
    })
    const live = ed.authoredDocument.nodes[layer.id]
    expect(live.strokes).toEqual([{ ...border, width: 13 }])
    expect(live.effects).toEqual([
      { ...outer, x: 12 },
      { ...inner, x: 9 },
      { ...blur, radius: 7, kind: 'background-blur' },
    ])
    const after = encodeDocumentBinary(ed.authoredDocument)
    expect(after).not.toEqual(before)
    const cold = new Editor(decodeDocumentBinary(after) as DesignDocument)
    try {
      cold.select([layer.id])
      const readback = await run(cold, `sketch.UI.message(JSON.stringify({
        thickness: style.borders[0].thickness,
        outerX: style.shadows[0].x,
        innerX: style.innerShadows[0].x,
        blurRadius: style.blur.radius,
        blurType: style.blur.blurType,
      }))`)
      expect(JSON.parse(readback[0])).toEqual({ thickness: 13, outerX: 12, innerX: 9, blurRadius: 7, blurType: 'Background' })
    } finally { cold.dispose() }
    ed.undo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
    ed.redo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(after)
  } finally { ed.dispose() }
})

it('persists replaced border, shadow, inner-shadow and blur arrays into model effects', async () => {
  const { ed, layer } = setup(null)
  try {
    const notes = await run(ed, `
      style.borders = [
        { color: '#ff0000ff', thickness: 5 },
        { color: '#00ff00ff', thickness: 9 },
      ]
      style.shadows = [{ color: '#11223344', x: 4, y: 5, blur: 6, spread: 1, enabled: true }]
      style.innerShadows = [{ color: '#44556677', x: -2, y: -1, blur: 3, spread: 0, enabled: false }]
      style.blurs = [{ enabled: true, radius: 12, blurType: 'Background' }]
      sketch.UI.message(JSON.stringify({
        thickness: style.borders.map(border => border.thickness),
        shadows: style.shadows.map(item => [item.x, item.y, item.blur, item.spread, item.enabled]),
        inner: style.innerShadows.map(item => [item.x, item.enabled, item.isInnerShadow]),
        blur: style.blurs.map(item => [item.radius, item.enabled, item.blurType]),
      }))
    `)
    expect(JSON.parse(notes[0])).toEqual({
      thickness: [5, 9],
      shadows: [[4, 5, 6, 1, true]],
      inner: [[-2, false, true]],
      blur: [[12, true, 'Background']],
    })
    const next = ed.authoredDocument.nodes[layer.id]
    expect(next.strokes.map(item => item.width)).toEqual([5, 9])
    expect(next.effects.map(item => item.kind)).toEqual(['shadow', 'inner-shadow', 'background-blur'])
    expect(next.effects[0]).toMatchObject({ x: 4, y: 5, radius: 6, spread: 1, visible: true })
    expect(next.effects[1]).toMatchObject({ x: -2, y: -1, radius: 3, visible: false })
    expect(next.effects[2]).toMatchObject({ radius: 12, visible: true })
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
