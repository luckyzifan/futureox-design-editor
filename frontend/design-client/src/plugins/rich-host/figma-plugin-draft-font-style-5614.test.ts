import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const regular = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
const medium = readFileSync(new URL('../../../public/fonts/inter/Inter-Medium.ttf', import.meta.url)).toString('base64')
const faces = [
  { id: 'inter-regular', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false, data: regular },
  { id: 'inter-medium', family: 'Inter', style: 'Medium', index: 0, weight: 500, italic: false, data: medium },
]
const systemFonts = {
  list: async () => faces.map(({ data: _data, ...face }) => face),
  read: async ({ id }: { id: string }) => {
    const face = faces.find(item => item.id === id)
    return face ? {
      face: { id: face.id, family: face.family, style: face.style, index: face.index, weight: face.weight, italic: face.italic },
      data: face.data,
    } : null
  },
}

function bundle(main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Issue 5614 synthetic design system', id: 'local.test.5614', api: '1.0.0', main: 'code.js', ui: 'ui.html',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: '<p>Issue 5614</p>',
  }
}

const main = `
figma.showUI(__html__, { width: 360, height: 240 })
figma.ui.onmessage = async (msg) => {
  if (msg.type === 'generate') {
    const nodes = []
    const mediumFace = { family: 'Inter', style: 'Medium' }
    const regularFace = { family: 'Inter', style: 'Regular' }
    await figma.loadFontAsync(mediumFace)
    const colors = [{ r: 1, g: 0, b: 0 }, { r: 0, g: 0, b: 1 }]
    for (let colorIndex = 0; colorIndex < colors.length; colorIndex++) {
      for (let shadeIndex = 0; shadeIndex < 11; shadeIndex++) {
        const frame = figma.createFrame()
        frame.resize(120, 60)
        frame.cornerRadius = 12
        frame.fills = [{ type: 'SOLID', color: colors[colorIndex] }]
        frame.x = shadeIndex * 130
        frame.y = colorIndex * 80
        const label = figma.createText()
        label.characters = 'Color ' + colorIndex + '-' + shadeIndex
        label.fontSize = 12
        label.fontName = mediumFace
        label.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]
        frame.appendChild(label)
        label.x = (frame.width - label.width) / 2
        label.y = (frame.height - label.height) / 2
        const paint = figma.createPaintStyle()
        paint.name = 'Palette/' + colorIndex + '-' + shadeIndex
        paint.paints = frame.fills
        nodes.push(frame)
      }
    }
    const headingSizes = [48, 36, 28, 24, 20, 16]
    for (let index = 0; index < headingSizes.length; index++) {
      await figma.loadFontAsync(regularFace)
      const text = figma.createText()
      text.characters = 'H' + (index + 1)
      text.fontSize = headingSizes[index]
      text.y = index * 80
      text.fontName = mediumFace
      const textStyle = figma.createTextStyle()
      textStyle.name = 'Type/H' + (index + 1)
      textStyle.fontSize = headingSizes[index]
      textStyle.fontName = mediumFace
      text.textStyleId = textStyle.id
      nodes.push(text)
    }
    for (const [label, size] of [['Paragraph', 16], ['Small', 14]]) {
      await figma.loadFontAsync(regularFace)
      const text = figma.createText()
      text.characters = label
      text.fontSize = size
      text.fontName = regularFace
      const textStyle = figma.createTextStyle()
      textStyle.name = 'Type/' + label
      textStyle.fontSize = size
      textStyle.fontName = regularFace
      text.textStyleId = textStyle.id
      nodes.push(text)
    }
    for (const node of nodes) figma.currentPage.appendChild(node)
    figma.currentPage.selection = nodes
    figma.closePlugin('generated')
  }
  if (msg.type === 'missing-font') {
    const text = figma.createText()
    text.characters = 'Pending'
    await figma.loadFontAsync({ family: 'Missing Font', style: 'Regular' })
    text.fontName = { family: 'Missing Font', style: 'Regular' }
    figma.closePlugin('unreachable')
  }
  if (msg.type === 'rollback') {
    await figma.loadFontAsync({ family: 'Inter', style: 'Regular' })
    const text = figma.createText()
    text.characters = 'Draft'
    text.fontName = { family: 'Inter', style: 'Regular' }
    const textStyle = figma.createTextStyle()
    textStyle.name = 'Rollback/Text'
    textStyle.fontSize = 20
    textStyle.fontName = { family: 'Inter', style: 'Regular' }
    text.textStyleId = textStyle.id
    const paint = figma.createPaintStyle()
    paint.name = 'Rollback/Paint'
    paint.paints = [{ type: 'SOLID', color: { r: 0, g: 0.5, b: 1 } }]
    figma.currentPage.appendChild(text)
    let missing = ''
    try {
      await figma.loadFontAsync({ family: 'Missing Font', style: 'Regular' })
      text.fontName = { family: 'Missing Font', style: 'Regular' }
    } catch (error) {
      missing = String(error && error.message || error)
    }
    throw new Error('abort after missing font: ' + missing)
  }
}
`

describe('issue 5614 plugin draft pending fonts with text styles', () => {
  it('commits a paint palette and typography text styles atomically, preserving selection, FD reopen, undo and redo', async () => {
    const editor = new Editor(blank('Issue 5614 combo'))
    editors.push(editor)
    const run = await openPlugin(editor, bundle(main), { systemFonts })
    try {
      await run.deliver({ type: 'generate' })
    } finally { run.close() }

    const doc = editor.authoredDocument
    const nodes = Object.values(doc.nodes)
    expect(nodes.filter(node => node.kind === 'frame')).toHaveLength(22)
    expect(nodes.filter(node => node.kind === 'text')).toHaveLength(30)
    expect(nodes.filter(node => node.kind === 'text' && node.styleRefs?.textStyle)).toHaveLength(8)
    for (const frame of nodes.filter(node => node.kind === 'frame')) {
      expect(frame.children).toHaveLength(1)
      expect(doc.nodes[frame.children[0]].kind).toBe('text')
    }
    const styles = Object.values(doc.designSystem?.styles ?? {})
    expect(styles.filter(style => style.kind === 'paint')).toHaveLength(22)
    expect(styles.filter(style => style.kind === 'text')).toHaveLength(8)
    expect(Object.keys(doc.fonts ?? {}).sort()).toEqual(['font:sys:inter-medium', 'font:sys:inter-regular'])
    expect(doc.fonts?.['font:sys:inter-regular'].data).toBe(regular)
    expect(doc.fonts?.['font:sys:inter-medium'].data).toBe(medium)
    for (const node of nodes.filter(node => node.kind === 'text' && node.styleRefs?.textStyle)) {
      expect(doc.designSystem?.styles?.[node.styleRefs!.textStyle!].kind).toBe('text')
      expect(doc.fonts?.[node.textStyle!.fontId]).toBeDefined()
    }
    expect(editor.state.selection).toHaveLength(30)
    expect(new Set(editor.state.selection).size).toBe(30)

    const bytes = encodeDocumentBinary(doc)
    const cold = new Editor(validateDocument(decodeDocumentBinary(bytes)) as DesignDocument)
    editors.push(cold)
    const coldDoc = cold.authoredDocument
    expect(Object.keys(coldDoc.nodes)).toHaveLength(52)
    expect(Object.values(coldDoc.designSystem?.styles ?? {}).filter(style => style.kind === 'paint')).toHaveLength(22)
    expect(Object.values(coldDoc.designSystem?.styles ?? {}).filter(style => style.kind === 'text')).toHaveLength(8)
    expect(coldDoc.fonts?.['font:sys:inter-medium'].data).toBe(medium)
    expect(coldDoc.fonts?.['font:sys:inter-regular'].data).toBe(regular)
    for (const node of Object.values(coldDoc.nodes).filter(node => node.kind === 'text' && node.styleRefs?.textStyle)) {
      expect(coldDoc.designSystem?.styles?.[node.styleRefs!.textStyle!].kind).toBe('text')
    }

    editor.undo()
    expect(editor.authoredDocument.nodes).toEqual({})
    expect(editor.authoredDocument.designSystem?.styles ?? {}).toEqual({})
    expect(editor.authoredDocument.fonts).toBeUndefined()
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes)
  })

  it('fails closed without partial nodes, styles, fonts or undo history when a font is missing or the turn aborts', async () => {
    for (const message of ['missing-font', 'rollback'] as const) {
      const editor = new Editor(blank(`Issue 5614 ${message}`))
      editors.push(editor)
      const before = editor.authoredDocument
      const version = editor.state.version
      const run = await openPlugin(editor, bundle(main), { systemFonts })
      try {
        await expect(run.deliver({ type: message })).rejects.toThrow(message === 'missing-font' ? /not installed|font_unavailable/ : /abort after missing font/)
      } finally { run.close() }
      expect(editor.authoredDocument).toBe(before)
      expect(editor.state.version).toBe(version)
      expect(editor.canUndo).toBe(false)
      expect(editor.authoredDocument.nodes).toEqual({})
      expect(editor.authoredDocument.designSystem?.styles ?? {}).toEqual({})
      expect(editor.authoredDocument.fonts).toBeUndefined()
    }
  })
})
