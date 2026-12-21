import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import type { DesktopFontData } from '../../desktop'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, type DesignDocument } from '../../model'
import { PLUGIN_LIMITS } from './limits'
import { openPlugin } from './index'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { desktopSystemFontRead, resolvePluginSystemFontRead } from './system-font-source'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const interFace = { id: 'fixture-inter-regular', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
const interBytes = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
const singleFaceBytes = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url)).toString('base64')
const manifest = parsePluginManifest({
  name: 'MixFonts catalog probe', id: 'qa.fonts.catalog.4530', api: '1.0.0', main: 'code.js',
  editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
})

function makeEditor(doc = blank('Font catalog 4530')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function bundleFor(main: string, packaging: 'zip' | 'directory'): Promise<PluginBundle> {
  const entries: Record<string, string> = {
    'manifest.json': JSON.stringify({
      name: 'MixFonts catalog probe', id: 'qa.fonts.catalog.4530', api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    'code.js': main,
  }
  if (packaging === 'zip') {
    return pluginBundleFromZip(zipSync(Object.fromEntries(
      Object.entries(entries).map(([name, text]) => [name, strToU8(text)]),
    )))
  }
  const files: PluginFile[] = Object.entries(entries).map(([name, text]) => ({
    name, webkitRelativePath: name, size: text.length, text: async () => text,
  }))
  return pluginBundleFromFiles(files)
}

describe('installed desktop font catalog for Figma plugins', () => {
  it.each(['zip', 'directory'] as const)('lists an installed catalog font and loads/applies it through a MixFonts-like flow (%s)', async packaging => {
    const current = makeEditor()
    let reads = 0
    const readIds: string[] = []
    const systemFonts = {
      list: async () => [interFace],
      read: async (request: { id: string }) => {
        reads += 1
        readIds.push(request.id)
        return { face: interFace, data: interBytes }
      },
    }
    const main = `
      ;(async () => {
        const availableFonts = await figma.listAvailableFontsAsync()
        const availableFontNames = []
        const fontList = []
        for (const font of availableFonts) {
          availableFontNames.push(font.fontName.family + ' ' + font.fontName.style)
          if (fontList.some(item => item.name === font.fontName.family)) {
            fontList.find(item => item.name === font.fontName.family).styles.push(font.fontName.style)
          } else {
            fontList.push({ name: font.fontName.family, styles: [font.fontName.style] })
          }
        }
        const latin = { family: 'Inter', style: 'Regular' }
        const cjk = { family: 'Noto Sans SC', style: 'Regular' }
        const mixed = figma.createText()
        mixed.name = 'Mixed'
        mixed.characters = 'A中文😀B'
        const ascii = figma.createText()
        ascii.name = 'Ascii'
        ascii.characters = 'ASCII'
        const selectedTextLayers = [mixed, ascii]
        const fonts = [latin, cjk]
        const missedFonts = []
        fonts.forEach(font => {
          const fullName = font.family + ' ' + font.style
          if (!availableFontNames.includes(fullName)) missedFonts.push(fullName)
        })
        let missed = missedFonts
        if (!missed.length) {
          await Promise.all(fonts.map(font => figma.loadFontAsync(font)))
          const regexLatin = /[\\u0000-\\u1EFF\\u2070-\\u218F\\u2C60-\\u2C7F\\uA720\\u2013\\uA7FF\\uAB30\\u2013\\uAB6F\\uFB00\\u2013\\uFB4F\\uFF00\\u2013\\uFFEF\\u1F00-\\u2E7F]+/g
          for (const layer of selectedTextLayers) {
            const text = layer.characters
            layer.fontName = fonts[1]
            let match
            while ((match = regexLatin.exec(text))) {
              layer.setRangeFontName(match.index, match.index + match[0].length, fonts[0])
            }
          }
        }
        figma.ui.postMessage({
          listedInter: availableFontNames.includes('Inter Regular'),
          listedNoto: availableFontNames.includes('Noto Sans SC Regular'),
          shapes: availableFonts.slice(0, 3).map(font => Object.keys(font).concat(Object.keys(font.fontName))),
          interStyles: fontList.find(item => item.name === 'Inter') ? fontList.find(item => item.name === 'Inter').styles : [],
          missed: missed,
          mixedId: mixed.id,
          asciiId: ascii.id,
          mixed: mixed.fontName === figma.mixed,
          asciiFont: ascii.fontName === figma.mixed ? 'mixed' : ascii.fontName,
          asciiRange: ascii.getRangeFontName(0, 5),
          mixedRanges: [mixed.getRangeFontName(0, 1), mixed.getRangeFontName(1, 5), mixed.getRangeFontName(5, 6)],
        })
        figma.closePlugin('done')
      })()
    `
    const posted: unknown[] = []
    const run = await openPlugin(current, await bundleFor(main, packaging), {
      systemFonts,
      onPostMessage: message => posted.push(message),
    })
    expect(run.closeMessage).toBe('done')
    run.close()
    expect(posted).toHaveLength(1)
    const result = posted[0] as Record<string, any>
    expect(result.listedInter).toBe(true)
    expect(result.listedNoto).toBe(true)
    expect(result.shapes).toEqual([
      ['fontName', 'family', 'style'],
      ['fontName', 'family', 'style'],
      ['fontName', 'family', 'style'],
    ])
    expect(result.interStyles).toEqual(['Regular'])
    expect(result.missed).toEqual([])
    expect(result.mixed).toBe(true)
    expect(result.asciiFont).not.toBe('mixed')
    expect(result.asciiFont.family).toMatch(/^Inter/)
    expect(result.asciiRange).toEqual(result.asciiFont)
    expect(result.mixedRanges[0]).toEqual(result.asciiFont)
    expect(result.mixedRanges[1]).toEqual({ family: 'Noto Sans SC', style: 'Regular' })
    expect(result.mixedRanges[2]).toEqual(result.asciiFont)
    expect(reads).toBe(1)
    expect(readIds).toEqual(['fixture-inter-regular'])
    const fontIds = Object.keys(current.state.doc.fonts ?? {})
    expect(fontIds).toHaveLength(1)
    expect(current.state.doc.fonts?.[fontIds[0]].data).toBe(interBytes)
    const reopened = decodeDocumentBinary(encodeDocumentBinary(current.authoredDocument)) as DesignDocument
    const reopenedText = Object.values(reopened.nodes).find(layer => layer.name === 'Ascii')
    expect(reopenedText?.textRuns?.some(run => run.fontId === fontIds[0])).toBe(true)
    expect(Object.keys(reopened.fonts ?? {})).toEqual(fontIds)
  })

  it('deduplicates entries, lists without reading bytes, and leaves a read-only document unchanged', async () => {
    const current = makeEditor()
    const before = encodeDocumentBinary(current.authoredDocument)
    const version = current.state.version
    let lists = 0
    let reads = 0
    const systemFonts = {
      list: async () => {
        lists += 1
        return [
          interFace,
          { ...interFace, id: 'fixture-inter-duplicate' },
          { ...interFace },
          { id: 'bad-empty', family: '  ', style: 'Regular', index: 0 },
          { id: 'noto-copy', family: 'Noto Sans SC', style: 'Regular', index: 0, weight: 400, italic: false },
        ]
      },
      read: async () => { reads += 1; return { face: interFace, data: interBytes } },
    }
    const posted: unknown[] = []
    const run = await openPlugin(current, {
      manifest,
      ui: null,
      main: `
        ;(async () => {
          const first = await figma.listAvailableFontsAsync()
          const second = await figma.listAvailableFontsAsync()
          const names = first.map(font => font.fontName.family + '|' + font.fontName.style)
          figma.ui.postMessage({
            count: first.length,
            unique: new Set(names).size,
            sameSecond: JSON.stringify(first) === JSON.stringify(second),
            inter: names.filter(name => name.indexOf('Inter|') === 0),
            notoRegular: names.filter(name => name === 'Noto Sans SC|Regular').length,
            onlyFontName: first.every(font => Object.keys(font).join(',') === 'fontName' && Object.keys(font.fontName).sort().join(',') === 'family,style'),
          })
          figma.closePlugin('listed')
        })()
      `,
    }, { systemFonts, onPostMessage: message => posted.push(message) })
    expect(run.closeMessage).toBe('listed')
    run.close()
    expect(posted).toHaveLength(1)
    const result = posted[0] as Record<string, any>
    expect(result.count).toBe(result.unique)
    expect(result.sameSecond).toBe(true)
    expect(result.inter).toEqual(['Inter|Regular'])
    expect(result.notoRegular).toBe(1)
    expect(result.onlyFontName).toBe(true)
    expect(lists).toBe(1)
    expect(reads).toBe(0)
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(before)
    expect(current.state.version).toBe(version)
    expect(current.canUndo).toBe(false)
  })

  it('bounds a huge host catalog and keeps it loadable through canonical family/style matching', async () => {
    const current = makeEditor()
    const faces = [
      { id: 'loadable-semi-bold', family: 'Catalog Sans', style: 'SemiBold', index: 0 },
      ...Array.from({ length: PLUGIN_LIMITS.fontCatalogEntries + 300 }, (_, index) => ({
        id: `bulk-${index}`,
        family: `Bulk Family ${String(index).padStart(5, '0')}`,
        style: index % 2 === 0 ? 'SemiBold' : 'Regular',
        index: 0,
      })),
    ]
    let reads = 0
    const systemFonts = {
      list: async () => faces,
      read: async () => { reads += 1; return { face: { id: 'loadable-semi-bold', family: 'Catalog Sans', style: 'Semi Bold', index: 0, weight: 600, italic: false }, data: interBytes } },
    }
    // Inter bytes have a different internal family; use Noto bytes for a loadable face.
    const posted: unknown[] = []
    const run = await openPlugin(current, {
      manifest,
      ui: null,
      main: `
        ;(async () => {
          const fonts = await figma.listAvailableFontsAsync()
          const names = new Set(fonts.map(font => font.fontName.family + '|' + font.fontName.style))
          figma.ui.postMessage({
            count: fonts.length,
            unique: names.size,
            hasCanonical: names.has('Catalog Sans|Semi Bold'),
            hasRaw: names.has('Catalog Sans|SemiBold'),
          })
          figma.closePlugin('bounded')
        })()
      `,
    }, { systemFonts, onPostMessage: message => posted.push(message) })
    expect(run.closeMessage).toBe('bounded')
    run.close()
    expect(posted).toEqual([{
      count: PLUGIN_LIMITS.fontCatalogEntries,
      unique: PLUGIN_LIMITS.fontCatalogEntries,
      hasCanonical: true,
      hasRaw: false,
    }])
    expect(reads).toBe(0)

    // A listed canonical style is loadable by the same matcher.
    const small = makeEditor()
    const catalog = {
      list: async () => [{
        id: 'catalog-semi-bold',
        family: 'Catalog Sans',
        style: 'SemiBold',
        index: 0,
      }],
      read: async (request: { id: string }) => {
        reads += 1
        return {
          face: { id: request.id, family: 'Catalog Sans', style: 'SemiBold', index: 0 },
          data: singleFaceBytes,
        }
      },
    }
    const loadMessages: unknown[] = []
    const loadRun = await openPlugin(small, {
      manifest,
      ui: null,
      main: `
        ;(async () => {
          const fonts = await figma.listAvailableFontsAsync()
          const style = fonts.find(font => font.fontName.family === 'Catalog Sans')?.fontName.style
          let loaded = false
          let error = ''
          try {
            await figma.loadFontAsync({ family: 'Catalog Sans', style })
            const text = figma.createText()
            text.fontName = { family: 'Catalog Sans', style }
            text.characters = 'AB'
            loaded = true
          } catch (failure) { error = String(failure && failure.message || failure) }
          figma.ui.postMessage({ style, loaded, error })
          figma.closePlugin('loaded')
        })()
      `,
    }, { systemFonts: catalog, onPostMessage: message => loadMessages.push(message) })
    expect(loadRun.closeMessage).toBe('loaded')
    loadRun.close()
    expect(loadMessages).toEqual([{ style: 'Semi Bold', loaded: true, error: '' }])
    expect(reads).toBe(1)
    expect(Object.values(small.state.doc.nodes).some(layer => layer.kind === 'text' && layer.text === 'AB')).toBe(true)
  })

  it('preserves extracted .ttc sourceIndex/read.index identity and loads the listed face', async () => {
    const sourceFace = {
      id: 'sys-pingfang-medium', family: 'PingFang SC', style: 'Medium', index: 7, sourceIndex: 7, weight: 500, italic: false,
    }
    const desktopRead: DesktopFontData = {
      font: { ...sourceFace, postscript: 'PingFangSC-Medium' },
      data: singleFaceBytes, index: 0, sourceIndex: 7, extracted: true,
    }
    const converted = desktopSystemFontRead(desktopRead)
    expect(converted).toEqual({
      face: desktopRead.font, data: singleFaceBytes, index: 0, sourceIndex: 7, extracted: true,
    })
    expect(desktopSystemFontRead({ ...desktopRead, index: 7 })).toBeNull()
    if (!converted) throw new Error('desktop font read was rejected')
    expect(resolvePluginSystemFontRead(sourceFace, converted)).toEqual({ face: sourceFace, index: 0 })
    expect(resolvePluginSystemFontRead(sourceFace, {
      face: desktopRead.font, data: singleFaceBytes, index: 0, sourceIndex: 6, extracted: true,
    })).toEqual({ error: expect.stringContaining('source identity') })

    const current = makeEditor()
    let reads = 0
    const posted: unknown[] = []
    const run = await openPlugin(current, {
      manifest,
      ui: null,
      main: `
        ;(async () => {
          const listed = await figma.listAvailableFontsAsync()
          const entry = listed.find(font => font.fontName.family === 'PingFang SC' && font.fontName.style === 'Medium')
          let loaded = false
          let error = ''
          try {
            await figma.loadFontAsync({ family: 'PingFang SC', style: 'Medium' })
            const text = figma.createText()
            text.fontName = { family: 'PingFang SC', style: 'Medium' }
            text.characters = 'AB'
            loaded = true
          } catch (failure) { error = String(failure && failure.message || failure) }
          figma.ui.postMessage({ listed: !!entry, loaded, error })
          figma.closePlugin('ttc')
        })()
      `,
    }, {
      systemFonts: {
        list: async () => [sourceFace],
        read: async () => { reads += 1; return converted },
      },
      onPostMessage: message => posted.push(message),
    })
    expect(run.closeMessage).toBe('ttc')
    run.close()
    expect(posted).toEqual([{ listed: true, loaded: true, error: '' }])
    expect(reads).toBe(1)
    const fontId = 'font:sys:pingfang-sc-medium'
    expect(current.state.doc.fonts?.[fontId].index).toBe(0)
    expect(current.state.doc.fonts?.[fontId].data).toBe(singleFaceBytes)
    const text = Object.values(current.state.doc.nodes).find(layer => layer.kind === 'text')
    expect(text?.textStyle?.fontId).toBe(fontId)
  })

  it('fails closed when the host font catalog rejects', async () => {
    const current = makeEditor()
    const before = encodeDocumentBinary(current.authoredDocument)
    const version = current.state.version
    let reads = 0
    const run = await openPlugin(current, {
      manifest,
      ui: null,
      main: `
        figma.listAvailableFontsAsync().then(function () {
          figma.closePlugin('unexpected')
        }, function (error) {
          figma.closePlugin(String(error && error.message || error))
        })
      `,
    }, {
      systemFonts: {
        list: async () => { throw new Error('host catalog offline') },
        read: async () => { reads += 1; return null },
      },
    })
    expect(run.closeMessage).toContain('host catalog offline')
    run.close()
    expect(reads).toBe(0)
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(before)
    expect(current.state.version).toBe(version)
    expect(current.canUndo).toBe(false)
  })
})
