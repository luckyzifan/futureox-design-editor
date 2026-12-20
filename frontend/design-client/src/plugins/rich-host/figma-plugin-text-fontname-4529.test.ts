import { readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultTextStyle, node, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const interFace = { id: 'fixture-inter-regular', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
const interBytes = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
const manifest = parsePluginManifest({
  name: 'MixFonts text font name probe', id: 'qa.text.fontname.4529', api: '1.0.0', main: 'code.js',
  editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
})

function makeEditor(doc = blank('Text fontName 4529')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

it('reports the effective run font for uniform runs and figma.mixed for differing ranges, including after cold reopen', async () => {
  const current = makeEditor()
  let reads = 0
  const systemFonts = {
    list: async () => [interFace],
    read: async () => { reads += 1; return { face: interFace, data: interBytes } },
  }
  const main = `
    ;(async () => {
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' })
      const mixed = figma.createText()
      mixed.name = 'Mixed'
      mixed.characters = 'A中文😀B'
      mixed.fontSize = 24
      mixed.fontName = { family: 'Noto Sans SC', style: 'Regular' }
      mixed.setRangeFontName(0, 1, { family: 'Inter', style: 'Regular' })
      mixed.setRangeFontName(5, 6, { family: 'Inter', style: 'Regular' })
      const ascii = figma.createText()
      ascii.name = 'Ascii'
      ascii.characters = 'ASCII'
      ascii.fontName = { family: 'Noto Sans SC', style: 'Regular' }
      ascii.setRangeFontName(0, 5, { family: 'Inter', style: 'Regular' })
      const show = value => value === figma.mixed ? 'mixed' : value
      figma.ui.postMessage({
        mixedId: mixed.id,
        asciiId: ascii.id,
        mixed: mixed.fontName === figma.mixed,
        mixedWhole: show(mixed.getRangeFontName(0, mixed.characters.length)),
        mixedA: mixed.getRangeFontName(0, 1),
        mixedMid: mixed.getRangeFontName(1, 5),
        mixedB: mixed.getRangeFontName(5, 6),
        mixedSegments: mixed.getStyledTextSegments(['fontName']).map(segment => ({
          start: segment.start, end: segment.end, fontName: segment.fontName,
        })),
        asciiNode: show(ascii.fontName),
        asciiWhole: ascii.getRangeFontName(0, 5),
        asciiRanges: [0, 1, 2, 3, 4].map(index => ascii.getRangeFontName(index, index + 1)),
        asciiSegments: ascii.getStyledTextSegments(['fontName']).map(segment => ({
          start: segment.start, end: segment.end, fontName: segment.fontName,
        })),
      })
      figma.closePlugin('done')
    })()
  `
  const posted: unknown[] = []
  const run = await openPlugin(current, { manifest, main, ui: null }, {
    systemFonts,
    onPostMessage: message => posted.push(message),
  })
  expect(run.closeMessage).toBe('done')
  expect(reads).toBe(1)
  expect(posted).toHaveLength(1)
  const first = posted[0] as Record<string, any>
  run.close()
  const interFamily = first.asciiNode.family
  expect(interFamily).toMatch(/^Inter/)
  expect(first.mixed).toBe(true)
  expect(first.mixedWhole).toBe('mixed')
  expect(first.mixedA).toEqual(first.asciiNode)
  expect(first.mixedB).toEqual(first.asciiNode)
  expect(first.mixedMid).toEqual({ family: 'Noto Sans SC', style: 'Regular' })
  expect(first.mixedSegments.map((segment: any) => [segment.start, segment.end, segment.fontName])).toEqual([
    [0, 1, first.asciiNode],
    [1, 5, { family: 'Noto Sans SC', style: 'Regular' }],
    [5, 6, first.asciiNode],
  ])
  expect(first.asciiNode).toEqual({ family: interFamily, style: 'Regular' })
  expect(first.asciiNode).not.toEqual({ family: 'Noto Sans SC', style: 'Regular' })
  expect(first.asciiWhole).toEqual(first.asciiNode)
  expect(first.asciiRanges).toEqual(Array.from({ length: 5 }, () => first.asciiNode))
  expect(first.asciiSegments).toEqual([
    { start: 0, end: 5, fontName: first.asciiNode },
  ])
  expect(Object.values(current.state.doc.nodes).filter(layer => layer.kind === 'text').length).toBe(2)
  expect(Object.keys(current.state.doc.fonts ?? {})).toHaveLength(1)

  const reopened = decodeDocumentBinary(encodeDocumentBinary(current.authoredDocument)) as DesignDocument
  const cold = makeEditor(reopened)
  const coldMessages: unknown[] = []
  const coldRead = await openPlugin(cold, {
    manifest,
    main: `
      const mixed = figma.getNodeById(${JSON.stringify(first.mixedId)})
      const ascii = figma.getNodeById(${JSON.stringify(first.asciiId)})
      figma.ui.postMessage({
        mixed: mixed.fontName === figma.mixed,
        mixedWhole: mixed.getRangeFontName(0, mixed.characters.length) === figma.mixed ? 'mixed' : 'unexpected',
        asciiNode: ascii.fontName,
        asciiWhole: ascii.getRangeFontName(0, 5),
      })
      figma.closePlugin('reopened')
    `,
    ui: null,
  }, { systemFonts, onPostMessage: message => coldMessages.push(message) })
  expect(coldRead.closeMessage).toBe('reopened')
  coldRead.close()
  expect(coldMessages).toEqual([{
    mixed: true,
    mixedWhole: 'mixed',
    asciiNode: first.asciiNode,
    asciiWhole: first.asciiNode,
  }])
})

it('clears run font overrides on whole-node fontName writes while preserving other range styles', async () => {
  const current = makeEditor()
  const systemFonts = {
    list: async () => [interFace],
    read: async () => ({ face: interFace, data: interBytes }),
  }
  const posted: unknown[] = []
  const run = await openPlugin(current, {
    manifest,
    ui: null,
    main: `
      ;(async () => {
        await figma.loadFontAsync({ family: 'Inter', style: 'Regular' })
        const text = figma.createText()
        text.characters = 'ABCD'
        text.fontName = { family: 'Noto Sans SC', style: 'Regular' }
        text.setRangeFontName(1, 3, { family: 'Inter', style: 'Regular' })
        text.setRangeFills(1, 3, [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }])
        const before = text.fontName === figma.mixed
        text.fontName = { family: 'Noto Sans SC', style: 'Bold' }
        figma.ui.postMessage({
          before,
          nodeFont: text.fontName,
          whole: text.getRangeFontName(0, 4),
          left: text.getRangeFontName(0, 1),
          middle: text.getRangeFontName(1, 3),
          right: text.getRangeFontName(3, 4),
          middleFill: text.getRangeFills(1, 3),
        })
        figma.closePlugin('done')
      })()
    `,
  }, { systemFonts, onPostMessage: message => posted.push(message) })
  expect(run.closeMessage).toBe('done')
  run.close()
  expect(posted).toHaveLength(1)
  const result = posted[0] as Record<string, any>
  expect(result.before).toBe(true)
  expect(result.nodeFont).toEqual({ family: 'Noto Sans SC', style: 'Bold' })
  expect(result.whole).toEqual(result.nodeFont)
  expect(result.left).toEqual(result.nodeFont)
  expect(result.middle).toEqual(result.nodeFont)
  expect(result.right).toEqual(result.nodeFont)
  expect(result.middleFill[0]).toMatchObject({ type: 'SOLID', color: { r: 1, g: 0, b: 0 } })
  const stored = Object.values(current.state.doc.nodes).find(layer => layer.kind === 'text')
  expect(stored?.textRuns?.every(run => run.fontId === undefined && run.weight === undefined)).toBe(true)
  expect(stored?.textRuns?.some(run => run.color === '#ff0000')).toBe(true)
})

it('uses canonical italic style names and respects layer-level italic for empty runs', async () => {
  const doc = blank('Italic font names')
  const italicBase = node('text', 0, 0, 120, 40)
  italicBase.name = 'Layer italic'
  italicBase.text = 'Italic layer'
  italicBase.textStyle = { ...defaultTextStyle(), italic: true }
  doc.nodes[italicBase.id] = italicBase
  doc.pages[0].children.push(italicBase.id)
  const current = makeEditor(doc)
  const posted: unknown[] = []
  const run = await openPlugin(current, {
    manifest,
    ui: null,
    main: `
      const layerItalic = figma.getNodeById(${JSON.stringify(italicBase.id)})
      const text = figma.createText()
      text.characters = 'Hello'
      text.fontName = { family: 'Noto Sans SC', style: 'Italic' }
      const italicNode = text.fontName
      const italicRange = text.getRangeFontName(0, 5)
      text.setRangeFontName(0, 5, { family: 'Noto Sans SC', style: 'Bold Italic' })
      figma.ui.postMessage({
        italicNode,
        italicRange,
        boldItalicNode: text.fontName,
        boldItalicRange: text.getRangeFontName(0, 5),
        layerItalicNode: layerItalic.fontName,
        layerItalicRange: layerItalic.getRangeFontName(0, 3),
      })
      figma.closePlugin('done')
    `,
  }, { onPostMessage: message => posted.push(message) })
  expect(run.closeMessage).toBe('done')
  run.close()
  expect(posted).toEqual([{
    italicNode: { family: 'Noto Sans SC', style: 'Italic' },
    italicRange: { family: 'Noto Sans SC', style: 'Italic' },
    boldItalicNode: { family: 'Noto Sans SC', style: 'Bold Italic' },
    boldItalicRange: { family: 'Noto Sans SC', style: 'Bold Italic' },
    layerItalicNode: { family: 'Noto Sans SC', style: 'Italic' },
    layerItalicRange: { family: 'Noto Sans SC', style: 'Italic' },
  }])
})
