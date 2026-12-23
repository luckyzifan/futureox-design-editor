import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as picking from '../../kernel/picking'
import { Editor } from '../../engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function largeLayoutDocument(count = 1000): DesignDocument {
  const doc = blank('Design system .italia - UI Kit Italia - source')
  doc.schemaVersion = 42
  const page = doc.pages[0]
  for (let index = 0; index < count; index++) {
    let item
    if (index % 4 === 0) {
      item = node('frame', index * 10, index * 4, 200, 80)
      item.layout = { ...defaultLayout(), mode: 'vertical', gap: 4, padding: [4, 4, 4, 4] }
      item.sizing = { ...defaultSizing(), height: 'hug' }
    } else if (index % 4 === 1) {
      item = node('text', index * 10, index * 4, 120, 24)
      item.text = `Text ${index}`
      item.textStyle = defaultTextStyle()
    } else if (index % 4 === 2) {
      item = node('rectangle', index * 10, index * 4, 24, 24)
      item.fills = [paint('#d7373f')]
    } else {
      item = node('ellipse', index * 10, index * 4, 12, 12)
    }
    doc.nodes[item.id] = item
    page.children.push(item.id)
  }
  return doc
}

const interFace = { id: 'fixture-inter', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
const interBytes = readFileSync(resolve(process.cwd(), 'public/fonts/inter/Inter-Regular.ttf')).toString('base64')
const never = <T>() => new Promise<T>(() => {})

describe('plugin runtime cancellation and large-document commits (#5316, #5318, #5321)', () => {
  it('aborts a pending font lookup while starting a plugin instead of leaving the run hanging', async () => {
    const editor = makeEditor(blank('Abort plugin startup'))
    const bundle: PluginBundle = {
      manifest: parsePluginManifest({
        name: 'Hanging font plugin', id: 'local.hanging.font.start', api: '1.0.0', main: 'code.js', editorType: ['figma'],
        networkAccess: { allowedDomains: ['none'] },
      }),
      main: `
        ;(async function () {
          await figma.loadFontAsync({ family: 'Inter', style: 'Regular' })
          figma.createRectangle().name = 'must-not-commit'
          figma.closePlugin('late')
        })()
      `,
      ui: null,
    }
    let listed = false
    const abort = new AbortController()
    const pending = openPlugin(editor, bundle, {
      signal: abort.signal,
      systemFonts: {
        list: () => { listed = true; return never() },
        read: async () => null,
      },
    })
    await vi.waitFor(() => expect(listed).toBe(true))
    abort.abort()
    const outcome = await Promise.race([
      pending.then(() => 'resolved', error => error),
      new Promise(resolve => setTimeout(() => resolve('timed-out'), 250)),
    ])
    expect(outcome).not.toBe('resolved')
    expect(outcome).not.toBe('timed-out')
    expect(outcome).toMatchObject({ name: 'AbortError' })
    expect(Object.values(editor.authoredDocument.nodes).some(item => item.name === 'must-not-commit')).toBe(false)
  })

  it('cancels a pending UI message font lookup promptly on Stop without a late mutation', async () => {
    const editor = makeEditor(blank('Abort plugin message'))
    const bundle: PluginBundle = {
      manifest: parsePluginManifest({
        name: 'Hanging UI plugin', id: 'local.hanging.font.ui', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
        networkAccess: { allowedDomains: ['none'] },
      }),
      main: `
        figma.showUI(__html__, { width: 300, height: 200 })
        figma.ui.onmessage = async () => {
          await figma.loadFontAsync({ family: 'Inter', style: 'Regular' })
          figma.createRectangle().name = 'must-not-commit-late'
          figma.closePlugin('late')
        }
      `,
      ui: '<!doctype html><p>Hanging UI</p>',
    }
    let listed = false
    const abort = new AbortController()
    const run = await openPlugin(editor, bundle, {
      signal: abort.signal,
      systemFonts: {
        list: () => { listed = true; return never() },
        read: async () => null,
      },
    })
    const delivery = run.deliver({ type: 'create' })
    await vi.waitFor(() => expect(listed).toBe(true))
    abort.abort()
    const outcome = await Promise.race([
      Promise.resolve(delivery).then(() => 'resolved', error => error),
      new Promise(resolve => setTimeout(() => resolve('timed-out'), 250)),
    ])
    expect(outcome).not.toBe('resolved')
    expect(outcome).not.toBe('timed-out')
    expect(Object.values(editor.authoredDocument.nodes).some(item => item.name === 'must-not-commit-late')).toBe(false)
    run.close()
  })

  it('keeps nested draft patches isolated from the published snapshot when a plugin fails', async () => {
    const doc = blank('Nested draft rollback')
    const text = node('text', 10, 20, 120, 24)
    text.text = 'Keep style'
    text.textStyle = { ...defaultTextStyle(), lineHeight: 18 }
    doc.nodes[text.id] = text
    doc.pages[0].children.push(text.id)
    const originalStyle = text.textStyle
    const editor = makeEditor(doc)
    const bundle: PluginBundle = {
      manifest: parsePluginManifest({
        name: 'Nested draft rollback', id: 'local.nested.rollback', api: '1.0.0', main: 'code.js', editorType: ['figma'],
        networkAccess: { allowedDomains: ['none'] },
      }),
      main: `
        const target = figma.getNodeById(${JSON.stringify(text.id)})
        target.lineHeight = { unit: 'PIXELS', value: 33 }
        // A read synchronizes the queued draft before the plugin fails.
        figma.getNodeById(${JSON.stringify(text.id)})
        throw new Error('nested draft failed')
      `,
      ui: null,
    }
    await expect(openPlugin(editor, bundle)).rejects.toThrow('nested draft failed')
    expect(editor.authoredDocument.nodes[text.id].textStyle).toBe(originalStyle)
    expect(editor.authoredDocument.nodes[text.id].textStyle?.lineHeight).toBe(18)
    expect(editor.canUndo).toBe(false)
  })

  it('#5321 large layout-heavy Name My Color commits output with bounded draft layout work', async () => {
    const doc = largeLayoutDocument()
    const rect = node('rectangle', 637.5, 558.56, 25, 42.42)
    rect.name = 'Adobe-6'
    rect.fills = [paint('#d7373f')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const manifest = {
      name: 'Name My Color',
      identifier: 'com.carlosflrg.name-my-color',
      version: '1.0',
      compatibleVersion: '3',
      bundleVersion: 1,
      commands: [{ name: 'Name your fill!', identifier: 'name-fill', script: 'script.js', handlers: { run: 'onRun' } }],
    }
    const script = `
const sketch = require('sketch')
const UI = require('sketch/ui')
const document = sketch.getSelectedDocument()
const selectedLayers = document.selectedLayers
if (selectedLayers.length === 0) {
  UI.message('Please select a layer')
} else {
  selectedLayers.forEach(function (layer) {
    const paints = layer.style.fills
    const item = paints && paints[0]
    if (!item || !item.color) throw new Error('Selected layer has no fill color')
    const colorLayer = item.color
    const colorHex = colorLayer.substring(0, colorLayer.length - 2).toLowerCase()
    layer.name = layer.name + 'Red'
    const x = layer.frame.x
    const y = layer.frame.y
    const h = layer.frame.height
    const hexLabel = new sketch.Text({
      parent: layer.parent, frame: layer.frame, text: colorHex, name: colorHex, fixedWidth: 0,
      style: { alignment: 0, verticalAlignment: 3, kerning: 0, lineHeight: 22, paragraphSpacing: 0, textColor: '#333333', fontSize: 18, fontFamily: 'Lato', fontWeight: '9', borders: [] },
    })
    hexLabel.frame.x = x
    hexLabel.frame.y = y + h + 31
    const nameLabel = new sketch.Text({
      parent: layer.parent, frame: layer.frame, text: 'Red', name: 'Red', fixedWidth: 0,
      style: { alignment: 0, verticalAlignment: 3, kerning: 0, lineHeight: 18, paragraphSpacing: 0, textColor: '#999999', fontSize: 15, fontFamily: 'Lato', fontWeight: '9', borders: [] },
    })
    nameLabel.frame.x = x
    nameLabel.frame.y = y + h + 11
  })
}
UI.message('Color Named')
`
    const bundle = buildSketchPluginBundle(manifest, new Map([['script.js', script]]))
    const originalLayout = picking.kernelLayout
    const calls: Array<readonly unknown[]> = []
    vi.spyOn(picking, 'kernelLayout').mockImplementation((...args) => {
      calls.push(args)
      return originalLayout(...args)
    })
    const notices: string[] = []
    const started = performance.now()
    const run = await openPlugin(editor, bundle, { command: 'name-fill', onNotify: message => notices.push(message) })
    run.close()
    expect(notices).toContain('Color Named')
    expect(run.closed).toBe(true)
    expect(editor.authoredDocument.nodes[rect.id].name).toBe('Adobe-6Red')
    const labels = Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'text' && item.name !== 'Text 1')
    expect(labels.some(item => item.name === 'Red' && item.text === 'Red')).toBe(true)
    expect(labels.some(item => item.name === '#d7373f' && item.text === '#d7373f')).toBe(true)
    // Large direct page edits should not re-run the full document layout for
    // every read or commit; any island solve must still be an incremental one.
    expect(calls.every(call => call[1] !== undefined)).toBe(true)
    expect(calls.length).toBeLessThanOrEqual(1)
    expect(performance.now() - started).toBeLessThan(5000)
  }, 15000)

  it('#5318 official Conditional Plugin runs on a large document and commits all rectangles', async () => {
    const editor = makeEditor(largeLayoutDocument())
    const root = resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219/figma/create-rects-shapes')
    const manifest = parsePluginManifest(JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8')))
    const { compilePluginTypeScript } = await import(new URL('../../../../design-desktop/src/plugin-source.mjs', import.meta.url).href) as {
      compilePluginTypeScript: (source: string) => Promise<string>
    }
    const main = await compilePluginTypeScript(readFileSync(resolve(root, 'code.ts'), 'utf8'))
    const originalLayout = picking.kernelLayout
    let layoutCalls = 0
    vi.spyOn(picking, 'kernelLayout').mockImplementation((...args) => {
      layoutCalls += 1
      return originalLayout(...args)
    })
    const before = Object.keys(editor.authoredDocument.nodes).length
    const run = await openPlugin(editor, { manifest, main, ui: null })
    run.close()
    expect(run.closed).toBe(true)
    expect(Object.keys(editor.authoredDocument.nodes).length).toBe(before + 5)
    expect(Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'rectangle' && item.fills.some(fill => fill.color.toLowerCase() === '#ff8000'))).toHaveLength(5)
    expect(layoutCalls).toBeLessThanOrEqual(1)
  }, 15000)
})
