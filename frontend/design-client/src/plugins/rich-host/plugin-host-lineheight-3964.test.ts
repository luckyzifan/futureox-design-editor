import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { kernelTextLayout } from '../../kernel/picking'
import { blank, defaultTextStyle, node } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function editor(document = blank('Issue 3964')) {
  const current = new Editor(document)
  editors.push(current)
  return current
}
function bundle(name: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name,
      id: `local.test.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

describe('Figma plugin range PIXELS lineHeight (#3964)', () => {
  it('keeps absolute PIXELS lineHeight on a mixed-size full text range across getters and layout', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Mixed pixel lineheight', `
      ;(async () => {
        await figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Regular' })
        const t = figma.createText()
        t.name = 'MixedPixelLineHeight'
        t.fontSize = 20
        t.characters = 'A\\nB'
        t.setRangeFontSize(2, 3, 40)
        t.setRangeLineHeight(0, 2, { unit: 'PERCENT', value: 150 })
        const percentControl = t.getRangeLineHeight(0, 2)
        t.setRangeLineHeight(0, 3, { unit: 'PIXELS', value: 44 })
        const segments = t.getStyledTextSegments(['lineHeight', 'fontSize'])
        const range = t.getRangeLineHeight(0, 3)
        const nodeLineHeight = t.lineHeight
        figma.closePlugin(JSON.stringify({ percentControl, segments, range, nodeLineHeight }))
      })()
    `))
    try {
      const result = JSON.parse(run.closeMessage!)
      expect(result.percentControl).toEqual({ unit: 'PERCENT', value: 150 })
      expect(result.range).toEqual({ unit: 'PIXELS', value: 44 })
      expect(result.nodeLineHeight).toEqual({ unit: 'PIXELS', value: 44 })
      expect(result.segments).toEqual([
        { start: 0, end: 2, characters: 'A\n', lineHeight: { unit: 'PIXELS', value: 44 }, fontSize: 20 },
        { start: 2, end: 3, characters: 'B', lineHeight: { unit: 'PIXELS', value: 44 }, fontSize: 40 },
      ])

      const mixed = Object.values(current.state.doc.nodes).find(n => n.name === 'MixedPixelLineHeight')!
      expect(mixed.kind).toBe('text')
      if (mixed.kind !== 'text') throw new Error('expected text node')
      expect(mixed.textStyle?.lineHeightPixels).toBe(44)
      expect(mixed.textStyle?.lineHeightAuto).toBe(false)
      expect(mixed.textRuns?.every(candidate => candidate.lineHeight === undefined)).toBe(true)
      expect(mixed.textRuns?.find(candidate => candidate.start === 2)?.fontSize).toBe(40)

      const laidOut = kernelTextLayout(mixed)
      expect(laidOut.lines).toHaveLength(2)
      expect(laidOut.lines.map(line => line.height)).toEqual([44, 44])
    } finally {
      run.close()
    }
  })

  it('keeps node-level PIXELS lineHeight across mixed-size runs and range edits', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Node pixel lineheight', `
      ;(async () => {
        await figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Regular' })
        const other = figma.createText()
        other.name = 'NodePixelLineHeight'
        other.fontSize = 20
        other.characters = 'XY'
        other.lineHeight = { unit: 'PIXELS', value: 44 }
        other.setRangeFontSize(1, 2, 40)
        const nodeControl = other.lineHeight
        const nodeSegments = other.getStyledTextSegments(['lineHeight', 'fontSize'])
        figma.closePlugin(JSON.stringify({ nodeControl, nodeSegments }))
      })()
    `))
    try {
      const result = JSON.parse(run.closeMessage!)
      expect(result.nodeControl).toEqual({ unit: 'PIXELS', value: 44 })
      expect(result.nodeSegments).toEqual([
        { start: 0, end: 1, characters: 'X', lineHeight: { unit: 'PIXELS', value: 44 }, fontSize: 20 },
        { start: 1, end: 2, characters: 'Y', lineHeight: { unit: 'PIXELS', value: 44 }, fontSize: 40 },
      ])
      const single = Object.values(current.state.doc.nodes).find(n => n.name === 'NodePixelLineHeight')!
      if (single.kind !== 'text') throw new Error('expected text node')
      expect(single.textStyle?.lineHeightPixels).toBe(44)
      expect(kernelTextLayout(single).lines.map(line => line.height)).toEqual([44])
    } finally {
      run.close()
    }
  })

  it('stores partial-range PIXELS lineHeight as a multiplier without changing unrelated runs', async () => {
    const document = blank('Partial pixel lineheight')
    const text = node('text', 0, 0, 100, 40)
    text.name = 'PartialPixelLineHeight'
    text.text = 'A\nB'
    text.fontSize = 20
    text.textStyle = defaultTextStyle()
    text.textRuns = [{ start: 2, end: 3, fontSize: 40 }]
    document.nodes[text.id] = text
    document.pages[0].children = [text.id]
    const current = editor(document)
    const before = current.state.doc, version = current.state.version

    const run = await openPlugin(current, bundle('Partial pixel lineheight', `
      const t = figma.getNodeById('${text.id}')
      t.setRangeLineHeight(0, 2, { unit: 'PIXELS', value: 44 })
      figma.closePlugin('accepted')
    `))
    try {
      expect(run.closeMessage).toBe('accepted')
      expect(current.state.doc).not.toBe(before)
      expect(current.state.version).toBeGreaterThan(version)
      const updated = current.state.doc.nodes[text.id]
      expect(updated.textRuns?.find(candidate => candidate.start === 0)?.lineHeight).toBeCloseTo(44 / 20)
      expect(updated.textRuns?.find(candidate => candidate.start === 2)?.fontSize).toBe(40)
    } finally { run.close() }
  })

  it('keeps full-range AUTO controls and PERCENT/AUTO range reads working', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Lineheight controls', `
      ;(async () => {
        await figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Regular' })
        const t = figma.createText()
        t.name = 'LineHeightControls'
        t.fontSize = 20
        t.characters = 'Hi'
        t.setRangeLineHeight(0, 2, { unit: 'PERCENT', value: 150 })
        const percent = t.getRangeLineHeight(0, 2)
        const percentSegments = t.getStyledTextSegments(['lineHeight'])
        t.setRangeLineHeight(0, 2, { unit: 'AUTO' })
        const auto = t.getRangeLineHeight(0, 2)
        const autoSegments = t.getStyledTextSegments(['lineHeight'])
        const nodeAuto = t.lineHeight
        figma.closePlugin(JSON.stringify({ percent, percentSegments, auto, autoSegments, nodeAuto }))
      })()
    `))
    try {
      const result = JSON.parse(run.closeMessage!)
      expect(result.percent).toEqual({ unit: 'PERCENT', value: 150 })
      expect(result.percentSegments).toEqual([
        { start: 0, end: 2, characters: 'Hi', lineHeight: { unit: 'PERCENT', value: 150 } },
      ])
      expect(result.auto).toEqual({ unit: 'AUTO' })
      expect(result.autoSegments).toEqual([
        { start: 0, end: 2, characters: 'Hi', lineHeight: { unit: 'AUTO' } },
      ])
      expect(result.nodeAuto).toEqual({ unit: 'AUTO' })
      const node = Object.values(current.state.doc.nodes).find(n => n.name === 'LineHeightControls')!
      if (node.kind !== 'text') throw new Error('expected text node')
      expect(node.textStyle?.lineHeightAuto).toBe(true)
      expect(node.textStyle?.lineHeightPixels).toBeUndefined()
    } finally {
      run.close()
    }
  })
})
