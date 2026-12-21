import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { DesktopFontData } from '../../desktop'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin, parsePluginManifest } from './index'
import { desktopSystemFontRead, resolvePluginSystemFontRead } from './system-font-source'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const singleFace = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url)).toString('base64')
const manifest = parsePluginManifest({ name: 'Collection font', id: 'qa.collection.font', api: '1.0.0', main: 'code.js' })
const sourceFace = {
  id: 'sys-pingfang-medium', family: 'PingFang SC', style: 'Medium', index: 5, sourceIndex: 5, weight: 500, italic: false,
}
describe('plugin system font collection reads (#4453)', () => {
  it.each([
    ['PingFang SC', 'Medium'],
    ['Helvetica Neue', 'Bold'],
  ])('loads a sourceIndex>0 extracted collection face: %s %s', async (family, style) => {
    const editor = new Editor(blank('Collection font'))
    editors.push(editor)
    const face = { ...sourceFace, id: `sys-${family}-${style}`, family, style, index: 7, sourceIndex: 7, weight: 700 }
    const run = await openPlugin(editor, {
      manifest,
      ui: null,
      main: `
        figma.loadFontAsync({ family: ${JSON.stringify(family)}, style: ${JSON.stringify(style)} }).then(function () {
          const text = figma.createText()
          text.fontName = { family: ${JSON.stringify(family)}, style: ${JSON.stringify(style)} }
          text.characters = 'AB'
          figma.closePlugin('loaded')
        }, function (error) { figma.closePlugin('failed: ' + error.message) })
      `,
    }, {
      systemFonts: {
        list: async () => [face],
        read: async () => ({ face: { ...face, index: 7 }, data: singleFace, index: 0, sourceIndex: 7, extracted: true }),
      },
    })
    expect(run.closeMessage).toBe('loaded')
    run.close()
    const text = Object.values(editor.state.doc.nodes).find(node => node.kind === 'text')!
    const fontId = text.textStyle?.fontId
    expect(fontId).toBe(`font:sys:${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${style.toLowerCase()}`)
    expect(editor.state.doc.fonts?.[fontId!].index).toBe(0)
  })

  it('rejects an extracted read that keeps the source collection index', async () => {
    const editor = new Editor(blank('Bad index'))
    editors.push(editor)
    const run = await openPlugin(editor, {
      manifest,
      ui: null,
      main: `
        figma.loadFontAsync({ family: 'PingFang SC', style: 'Medium' }).then(function () {
          figma.closePlugin('unexpected')
        }, function (error) { figma.closePlugin('failed: ' + error.message) })
      `,
    }, {
      systemFonts: {
        list: async () => [sourceFace],
        read: async () => ({ face: sourceFace, data: singleFace, index: 5, sourceIndex: 5, extracted: true }),
      },
    })
    expect(run.closeMessage).toContain('Extracted system font face index must be 0')
    expect(Object.keys(editor.state.doc.fonts ?? {})).toEqual([])
    run.close()
  })

  it('rejects a read whose face identity does not match the catalog face', async () => {
    const editor = new Editor(blank('Identity'))
    editors.push(editor)
    const run = await openPlugin(editor, {
      manifest,
      ui: null,
      main: `
        figma.loadFontAsync({ family: 'PingFang SC', style: 'Medium' }).then(function () {
          figma.closePlugin('unexpected')
        }, function (error) { figma.closePlugin('failed: ' + error.message) })
      `,
    }, {
      systemFonts: {
        list: async () => [sourceFace],
        read: async () => ({ face: { ...sourceFace, id: 'other-face' }, data: singleFace, index: 0, sourceIndex: 5, extracted: true }),
      },
    })
    expect(run.closeMessage).toContain('identity does not match')
    run.close()
  })

  it('keeps desktop read.index and fails closed when an extracted response misstates it', () => {
    const read: DesktopFontData = {
      font: { ...sourceFace, postscript: 'PingFangSC-Medium' },
      data: singleFace, index: 0, sourceIndex: 5, extracted: true,
    }
    expect(desktopSystemFontRead(read)).toEqual({
      face: read.font, data: singleFace, index: 0, sourceIndex: 5, extracted: true,
    })
    expect(desktopSystemFontRead({ ...read, index: 5 })).toBeNull()
    expect(resolvePluginSystemFontRead(sourceFace, {
      face: read.font, data: singleFace, index: 0, sourceIndex: 5, extracted: true,
    })).toEqual({ face: sourceFace, index: 0 })
    expect(resolvePluginSystemFontRead(sourceFace, {
      face: read.font, data: singleFace, sourceIndex: 4, index: 0, extracted: true,
    })).toEqual({ error: expect.stringContaining('source identity') })
  })
})
