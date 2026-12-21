import { expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, paint, validateDocument } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({
  name: 'Styler Extract Styles QA',
  id: 'qa.figma.styler.4737',
  api: '1.0.0',
  main: 'code.js',
  editorType: ['figma'],
  networkAccess: { allowedDomains: ['none'] },
})

const opacities = [[1, '100%'], [0.8, '80%'], [0.4, '40%'], [0.2, '20%'], [0.1, '10%']] as const

it('#4737 preserves paint style alpha through Styler Extract Styles frame setup and FD roundtrip', async () => {
  const doc = blank('Styler #4737')
  doc.schemaVersion = 4
  const styles: Record<string, { name: string; kind: 'paint'; value: ReturnType<typeof paint>[] }> = {}
  for (const [opacity, label] of opacities) {
    const fill = paint('#ffffff')
    fill.opacity = opacity
    styles[`style-${label}`] = { name: `Light Gradients - Light Mode ${label}`, kind: 'paint', value: [fill] }
  }
  doc.designSystem = { ...emptySystem(), styles }
  const editor = new Editor(doc)
  const messages: unknown[] = []
  try {
    const main = `
      function clone(value) {
        if (!value || typeof value !== 'object') return value
        if (Array.isArray(value)) return value.map(clone)
        const out = {}
        for (const key in value) out[key] = clone(value[key])
        return out
      }
      function changeColor(layer, prop, rgba) {
        const cloned = clone(layer[prop])
        cloned[0].color = { r: rgba[0], g: rgba[1], b: rgba[2] }
        cloned[0].opacity = rgba[3]
        layer[prop] = cloned
      }
      function changeLayoutProps(frame, options) {
        const { layoutMode = 'NONE', layoutAlign = 'MIN', counterAxisSizingMode = 'AUTO',
          horizontalPadding = 0, verticalPadding = 0, itemSpacing = 0 } = options || {}
        frame.layoutMode = layoutMode
        frame.layoutAlign = layoutAlign
        frame.counterAxisSizingMode = counterAxisSizingMode
        frame.horizontalPadding = horizontalPadding
        frame.verticalPadding = verticalPadding
        frame.itemSpacing = itemSpacing
        return frame
      }
      function createFrameLayer(name, parent = figma.currentPage, options) {
        const { color = [1, 1, 1, 1], layoutProps = {}, size = 80, width = size, height = width,
          xPos = 0, yPos = xPos, cornerRadius = 12 } = options || {}
        const layer = figma.createFrame()
        layer.name = name
        if (color) changeColor(layer, 'fills', color)
        layer.x = xPos
        layer.y = yPos
        layer.resize(width, height)
        layer.cornerRadius = cornerRadius
        parent.appendChild(layer)
        changeLayoutProps(layer, layoutProps)
        return layer
      }
      const all = figma.getLocalPaintStyles()
      const main = createFrameLayer('main', undefined, { layoutProps: { layoutMode: 'HORIZONTAL', itemSpacing: 128 } })
      const text = createFrameLayer('text', main, { layoutProps: { layoutMode: 'HORIZONTAL', itemSpacing: 32 } })
      const misc = createFrameLayer('misc', main, { layoutProps: { layoutMode: 'VERTICAL', itemSpacing: 32 } })
      const created = []
      let section = null
      for (const style of all) {
        if (style.type !== 'PAINT') continue
        if (!section) section = createFrameLayer('section', misc, { layoutProps: { layoutMode: 'HORIZONTAL', itemSpacing: 32 } })
        const swatch = createFrameLayer(style.name, section, { size: 80, color: [1, 1, 1, 1] })
        created.push(swatch)
        swatch.fillStyleId = style.id
      }
      const group = figma.group(created, figma.currentPage)
      created.map(layer => layer.parent.parent.appendChild(layer))
      figma.viewport.scrollAndZoomIntoView(created)
      main.remove()
      figma.ui.postMessage({
        stylePaints: all.map(style => style.paints.map(paint => ({ type: paint.type, opacity: paint.opacity }))),
        swatches: created.map(layer => ({
          name: layer.name,
          fills: layer.fills.map(paint => ({ type: paint.type, opacity: paint.opacity })),
          fillStyleId: layer.fillStyleId,
          cornerRadius: layer.cornerRadius,
          width: layer.width,
          height: layer.height,
        })),
      })
      figma.closePlugin('extracted')
    `
    const run = await openPlugin(editor, { manifest, main, ui: null }, { onPostMessage: value => messages.push(value) })
    try {
      expect(run.closeMessage).toBe('extracted')
      const report = messages[0] as {
        stylePaints: Array<Array<{ type: string; opacity: number }>>
        swatches: Array<{ name: string; fills: Array<{ type: string; opacity: number }>; fillStyleId: string; cornerRadius: number; width: number; height: number }>
      }
      expect(report.stylePaints.map(paints => paints[0].opacity)).toEqual([1, 0.8, 0.4, 0.2, 0.1])
      expect(report.swatches).toEqual(opacities.map(([opacity, label]) => ({
        name: `Light Gradients - Light Mode ${label}`,
        fills: [{ type: 'SOLID', opacity }],
        fillStyleId: `style-${label}`,
        cornerRadius: 12,
        width: 80,
        height: 80,
      })))
    } finally { run.close() }

    const saved = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(Object.values(saved.nodes).some(node => node.name === 'main')).toBe(false)
    const swatches = opacities.map(([, label]) => Object.values(saved.nodes).find(node => node.name === `Light Gradients - Light Mode ${label}`))
    expect(swatches.every(Boolean)).toBe(true)
    for (const [index, [opacity, label]] of opacities.entries()) {
      const swatch = swatches[index]!
      expect(swatch.kind).toBe('frame')
      expect(swatch.width).toBe(80)
      expect(swatch.height).toBe(80)
      expect(swatch.radii).toEqual([12, 12, 12, 12])
      expect(swatch.fills).toEqual([expect.objectContaining({ kind: 'solid', color: '#ffffff', opacity })])
      expect(swatch.styleRefs?.fills).toBe(`style-${label}`)
    }
  } finally {
    editor.dispose()
  }
})

it('#4737 keeps axis-sizing compatibility narrow: valid frame values work without layout, invalid values still reject', async () => {
  const editor = new Editor(blank('Axis sizing compatibility'))
  try {
    const messages: unknown[] = []
    const run = await openPlugin(editor, {
      manifest,
      ui: null,
      main: `
        const frame = figma.createFrame()
        frame.resize(80, 80)
        frame.counterAxisSizingMode = 'AUTO'
        frame.primaryAxisSizingMode = 'FIXED'
        let error = null
        try { frame.counterAxisSizingMode = 'GROW' } catch (cause) { error = String(cause.message || cause) }
        figma.ui.postMessage({ mode: frame.layoutMode, size: [frame.width, frame.height], error })
        figma.closePlugin('done')
      `,
    }, { onPostMessage: value => messages.push(value) })
    try {
      expect(messages[0]).toEqual({
        mode: 'NONE',
        size: [80, 80],
        error: expect.stringContaining('counterAxisSizingMode GROW is not available'),
      })
    } finally { run.close() }
  } finally {
    editor.dispose()
  }
})
