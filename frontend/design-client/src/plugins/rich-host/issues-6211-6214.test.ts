import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { clientStorageGet, clientStorageSet, memoryPluginStorage } from './client-storage'
import { PluginApiError } from './errors'
import { mapEffects } from './figma-paints'
import { parseFigmaTextCase } from './figma-session-values'
import { variableBindPath } from './figma-variable-bind'
import { parsePluginManifest } from './manifest'
import { openPlugin } from './runtime'
import { parseFontStyle } from './system-font-style'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function apiErrorCode(run: () => unknown) {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(PluginApiError)
    return (error as PluginApiError).code
  }
  throw new Error('Expected a PluginApiError')
}

it('#6211 rejects prototype keys in direct enum lookups', () => {
  for (const bad of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
    expect(apiErrorCode(() => parseFigmaTextCase(bad))).toBe('unsupported_api')
    expect(apiErrorCode(() => mapEffects([{ type: 'DROP_SHADOW', blendMode: bad }]))).toBe('invalid_value')
    expect(apiErrorCode(() => mapEffects([{ type: 'NOISE', noiseType: bad }]))).toBe('invalid_value')
    expect(apiErrorCode(() => variableBindPath(bad))).toBe('unsupported_api')
    expect(parseFontStyle(bad)).toBeNull()
  }
})

it('#6211 plugin setters throw inside try/catch, preserve prior writes, and never pollute strokePrefs', async () => {
  const current = new Editor(blank('Enum pollution 6211'))
  editors.push(current)
  const run = await openPlugin(current, {
    manifest: parsePluginManifest({
      name: 'Enum pollution 6211', id: 'qa.enum.pollution.6211', api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main: `
      const rect = figma.createRectangle()
      rect.name = 'Kept'
      const text = figma.createText()
      const frame = figma.createFrame()
      frame.layoutMode = 'HORIZONTAL'
      const bads = ['toString', 'constructor', 'valueOf', 'hasOwnProperty']
      const missed = []
      function reject(label, setter) {
        for (const bad of bads) {
          let caught = null
          try { setter(bad) } catch (error) { caught = String(error && error.message || error) }
          if (!caught) missed.push(label + ':' + bad)
        }
      }
      reject('blendMode', value => { rect.blendMode = value })
      reject('strokeCap', value => { rect.strokeCap = value })
      reject('strokeJoin', value => { rect.strokeJoin = value })
      reject('textAlignHorizontal', value => { text.textAlignHorizontal = value })
      reject('textAlignVertical', value => { text.textAlignVertical = value })
      reject('textCase', value => { text.textCase = value })
      reject('layoutMode', value => { frame.layoutMode = value })
      reject('primaryAxisAlignItems', value => { frame.primaryAxisAlignItems = value })
      reject('counterAxisAlignItems', value => { frame.counterAxisAlignItems = value })
      reject('layoutSizingHorizontal', value => { frame.layoutSizingHorizontal = value })
      reject('layoutSizingVertical', value => { frame.layoutSizingVertical = value })
      reject('constraints.horizontal', value => { rect.constraints = { horizontal: value, vertical: 'MIN' } })
      reject('constraints.vertical', value => { rect.constraints = { horizontal: 'MIN', vertical: value } })
      reject('effects.shadowBlendMode', value => { rect.effects = [{ type: 'DROP_SHADOW', blendMode: value }] })
      reject('effects.noiseType', value => { rect.effects = [{ type: 'NOISE', noiseType: value }] })
      if (missed.length) throw new Error('uncaught invalid writes: ' + missed.join(','))
      if (rect.strokes.length !== 0) throw new Error('unexpected synthetic stroke')
      if (rect.strokeCap !== 'NONE' || rect.strokeJoin !== 'MITER')
        throw new Error('stroke preference pollution: ' + rect.strokeCap + '/' + rect.strokeJoin)
      if (rect.blendMode !== 'NORMAL' || frame.layoutMode !== 'HORIZONTAL')
        throw new Error('assignment failure changed working state')
      rect.name = 'Valid after rejects'
      frame.layoutMode = 'VERTICAL'
      text.textCase = 'UPPER'
      figma.closePlugin('ok')
    `,
    ui: null,
  })
  try {
    expect(run.closeMessage).toBe('ok')
    const nodes = Object.values(current.authoredDocument.nodes)
    expect(nodes.find(node => node.name === 'Valid after rejects')?.strokes).toEqual([])
    expect(nodes.find(node => node.kind === 'frame')?.layout?.mode).toBe('vertical')
    expect(nodes.find(node => node.kind === 'text')?.textStyle?.textCase).toBe('upper')
  } finally {
    run.close()
  }
})

it('#6214 clientStorage rejects malformed base64 padding as a structured error and clears staged bytes', () => {
  const storage = memoryPluginStorage()
  const write = (base64: string, part = 0, parts = 1, rawBytes = 1) =>
    clientStorageSet(storage, 'storage.plugin', 'k1', { kind: 'bytes', part, parts, rawBytes, base64 })

  for (const malformed of ['====', 'A===', '=AAA', 'A=AA', 'AB=C', 'AAA', 'AAA$']) {
    let error: unknown
    try { write(malformed) } catch (caught) { error = caught }
    expect(error).toBeInstanceOf(PluginApiError)
    expect((error as PluginApiError).code).toBe('invalid_value')
    expect(clientStorageGet(storage, 'storage.plugin', 'k1')).toEqual({ found: false, value: null })
  }

  write('AQI=', 0, 2, 3)
  expect(() => write('====', 1, 2, 3)).toThrow(PluginApiError)
  expect(clientStorageGet(storage, 'storage.plugin', 'k1')).toEqual({ found: false, value: null })

  write('AQI=', 0, 2, 3)
  write('Aw==', 1, 2, 3)
  expect(clientStorageGet(storage, 'storage.plugin', 'k1')).toEqual({
    found: true, kind: 'bytes', value: null, parts: ['AQI=', 'Aw=='],
  })
})
