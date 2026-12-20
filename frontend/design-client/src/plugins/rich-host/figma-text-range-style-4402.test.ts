import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { parsePluginManifest } from './manifest'
import { openPlugin, type PluginController } from './runtime'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function bundle(main: string) {
  return {
    manifest: parsePluginManifest({
      name: 'Text range style probe', id: 'text.range.style.probe', api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

async function runProbe(editor: Editor, main: string): Promise<{ run: PluginController; result: Record<string, any> }> {
  const posted: unknown[] = []
  const run = await openPlugin(editor, bundle(main), { onPostMessage: message => posted.push(message) })
  expect(run.closed).toBe(true)
  expect(run.closeMessage).toBe('done')
  expect(posted).toHaveLength(1)
  return { run, result: posted[0] as Record<string, any> }
}

it('reads and writes full-range fill/text style ids and rejects partial-range style ids atomically', async () => {
  const current = new Editor(blank('Text range styles'))
  editors.push(current)
  const before = current.authoredDocument
  const { run, result } = await runProbe(current, `
    ;(async function () {
      const paintStyle = figma.createPaintStyle()
      paintStyle.name = 'Brand'
      paintStyle.paints = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]
      const textStyle = figma.createTextStyle()
      textStyle.name = 'Body'
      textStyle.fontSize = 18
      textStyle.fontName = { family: 'Noto Sans SC', style: 'Regular' }
      const text = figma.createText()
      text.characters = 'Hello'
      const initial = {
        fill: text.getRangeFillStyleId(0, 5),
        text: text.getRangeTextStyleId(1, 4),
        nodeFill: text.fillStyleId,
        nodeText: text.textStyleId,
      }
      text.setRangeFillStyleId(0, 5, paintStyle.id)
      text.setRangeTextStyleId(0, 5, textStyle.id)
      const applied = {
        fill: text.getRangeFillStyleId(0, 5),
        text: text.getRangeTextStyleId(1, 4),
        nodeFill: text.fillStyleId,
        nodeText: text.textStyleId,
      }
      let partialFill = ''
      try { text.setRangeFillStyleId(0, 2, paintStyle.id) } catch (error) { partialFill = String(error.message) }
      let partialText = ''
      try { text.setRangeTextStyleId(1, 3, '') } catch (error) { partialText = String(error.message) }
      let asyncFill = ''
      await text.setRangeFillStyleIdAsync(0, 5, paintStyle.id).then(
        function () { asyncFill = 'ok' },
        function (error) { asyncFill = String(error.message) },
      )
      figma.ui.postMessage({
        textId: text.id,
        paintId: paintStyle.id,
        textStyleId: textStyle.id,
        initial,
        applied,
        partialFill,
        partialText,
        asyncFill,
      })
      figma.closePlugin('done')
    })()
  `)
  try {
    expect(result.initial).toEqual({ fill: '', text: '', nodeFill: '', nodeText: '' })
    expect(result.applied).toEqual({
      fill: result.paintId,
      text: result.textStyleId,
      nodeFill: result.paintId,
      nodeText: result.textStyleId,
    })
    expect(result.partialFill).toMatch(/partial-range shared style ids/i)
    expect(result.partialText).toMatch(/partial-range shared style ids/i)
    expect(result.asyncFill).toBe('ok')
    const stored = current.state.doc.nodes[result.textId]
    expect(stored.styleRefs).toMatchObject({ fills: result.paintId, textStyle: result.textStyleId })
    expect(stored.fontSize).toBe(18)
    expect(current.undo()?.status).toBe('committed')
    expect(current.authoredDocument).toEqual(before)
  } finally { run.close() }
})

it('exposes figma.mixed as a Symbol and reports mixed text run properties', async () => {
  const current = new Editor(blank('Mixed text probe'))
  editors.push(current)
  const { run, result } = await runProbe(current, `
    const text = figma.createText()
    text.characters = 'Hello'
    text.fontSize = 16
    text.setRangeFontSize(0, 2, 24)
    const mixed = figma.mixed
    figma.ui.postMessage({
      textId: text.id,
      mixedType: typeof mixed,
      nodeSizeMixed: text.fontSize === mixed,
      rangeSize: text.getRangeFontSize(0, 1),
      rangeDefault: text.getRangeFontSize(2, 3),
      rangeFontName: text.getRangeFontName(0, 1),
      fillStyle: text.getRangeFillStyleId(0, 5),
    })
    figma.closePlugin('done')
  `)
  try {
    expect(result.mixedType).toBe('symbol')
    expect(result.nodeSizeMixed).toBe(true)
    expect(result.rangeSize).toBe(24)
    expect(result.rangeDefault).toBe(16)
    expect(result.rangeFontName).toEqual({ family: 'Noto Sans SC', style: 'Regular' })
    expect(result.fillStyle).toBe('')
  } finally { run.close() }
})
