import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { openPlugin, openPluginParameterDiscovery } from './runtime'
import { buildSketchPluginBundle, parseSketchManifest } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const e of editors.splice(0)) e.dispose()
})

function sketchBundle(id: string, script: string): PluginBundle {
  const manifest = parseSketchManifest({
    name: id,
    identifier: id,
    commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
  })
  return buildSketchPluginBundle(manifest, new Map([['main.js', script]]))
}

describe('open-issues plugin host regressions (#4922, #4928, #4933)', () => {
  it('#4922 provides bounded pure-JS buffer / node:buffer module for Sketch plugins', async () => {
    const doc = blank('Buffer test')
    const text = node('text', 10, 10, 120, 24)
    text.text = 'hello world'
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([text.id])

    const bundle = sketchBundle('com.test.case-converter', `
      const { Buffer: Buf1 } = require('buffer')
      const { Buffer: Buf2 } = require('node:buffer')
      const sketch = require('sketch')
      function onRun() {
        const b = Buf1.from('hello world', 'utf8')
        const hex = b.toString('hex')
        const roundtrip = Buf2.from(hex, 'hex').toString('utf8')
        const b64 = Buffer.from(roundtrip).toString('base64')
        const decoded = Buffer.from(b64, 'base64').toString('utf8')
        let oversizedBlocked = false
        try { Buffer.alloc(2 * 1024 * 1024) } catch (_) { oversizedBlocked = true }
        const sel = sketch.getSelectedDocument().selectedLayers.layers
        sel[0].text = decoded.toUpperCase() + ':' + String(oversizedBlocked)
      }
      module.exports = onRun
    `)
    const run = await openPlugin(editor, bundle, { command: 'run' })
    run.close()
    expect(editor.authoredDocument.nodes[text.id].text).toBe('HELLO WORLD:true')
  })

  it('#4928 Toggle Greyscale supports Style.BlendingMode.Color, getParentArtboard, locked creation, and Run-2 toggle off without unlocking user-locked layers', async () => {
    const doc = blank('Greyscale test')
    const artboard = node('frame', 0, 0, 200, 150)
    artboard.name = 'Card'
    const child = node('rectangle', 20, 20, 80, 40)
    child.name = 'Button'
    const userLocked = node('rectangle', 10, 10, 30, 30)
    userLocked.name = 'UserLocked'
    userLocked.locked = true
    artboard.children = [child.id, userLocked.id]
    doc.nodes[artboard.id] = artboard
    doc.nodes[child.id] = child
    doc.nodes[userLocked.id] = userLocked
    doc.pages[0].children = [artboard.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([child.id])

    const toggleScript = `
      const sketch = require('sketch')
      const { ShapePath, Style } = sketch
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const sel = doc.selectedLayers.layers[0]
        const artboard = sel.type === 'Artboard' ? sel : sel.getParentArtboard()
        if (!artboard) throw new Error('missing artboard')
        const existing = artboard.layers.find(l => l.name === 'Greyscale Overlay')
        if (existing) {
          existing.remove()
          return
        }
        new ShapePath({
          name: 'Greyscale Overlay',
          parent: artboard,
          frame: { x: 0, y: 0, width: artboard.frame.width, height: artboard.frame.height },
          style: {
            blendingMode: Style.BlendingMode.Color,
            fills: [{ color: '#000000' }],
          },
          locked: true,
        })
      }
      module.exports = onRun
    `
    const greyscaleBundle = sketchBundle('com.kevin.toggle-greyscale', toggleScript)

    // Run 1: selecting child resolves parent artboard & creates locked Color-blend overlay
    const run1 = await openPlugin(editor, greyscaleBundle, { command: 'run', storageScope: 'sketch:toggle-greyscale' })
    run1.close()
    const overlays = editor.authoredDocument.nodes[artboard.id].children
      .map(id => editor.authoredDocument.nodes[id])
      .filter(n => n.name === 'Greyscale Overlay')
    expect(overlays).toHaveLength(1)
    expect(overlays[0].blend).toBe('color')
    expect(overlays[0].locked).toBe(true)

    // Another plugin MUST NOT be able to remove Toggle Greyscale's locked overlay
    const otherBundle = sketchBundle('com.other.plugin', `
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const artboard = doc.selectedLayers.layers[0].getParentArtboard()
        artboard.layers.find(l => l.name === 'Greyscale Overlay').remove()
      }
      module.exports = onRun
    `)
    await expect(openPlugin(editor, otherBundle, { command: 'run', storageScope: 'sketch:other-plugin' }))
      .rejects.toThrow(/locked/i)
    expect(editor.authoredDocument.nodes[overlays[0].id]).toBeDefined()

    // Toggle Greyscale itself MUST NOT be able to remove a pre-existing user-locked layer
    const attackUserLocked = sketchBundle('com.kevin.toggle-greyscale', `
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const artboard = doc.selectedLayers.layers[0].getParentArtboard()
        artboard.layers.find(l => l.name === 'UserLocked').remove()
      }
      module.exports = onRun
    `)
    await expect(openPlugin(editor, attackUserLocked, { command: 'run', storageScope: 'sketch:toggle-greyscale' }))
      .rejects.toThrow(/locked/i)
    expect(editor.authoredDocument.nodes[userLocked.id]).toBeDefined()

    // Run 2 of Toggle Greyscale removes its own locked overlay cleanly
    const run2 = await openPlugin(editor, greyscaleBundle, { command: 'run', storageScope: 'sketch:toggle-greyscale' })
    run2.close()
    expect(editor.authoredDocument.nodes[overlays[0].id]).toBeUndefined()
    expect(editor.authoredDocument.nodes[userLocked.id]).toBeDefined()
  })

  it('#4933 allows hidden showUI({ visible: false }) during parameter discovery (Capital) while rejecting visible UI and writes', async () => {
    const doc = blank('Capital discovery')
    const editor = new Editor(doc)
    editors.push(editor)

    const bundle: PluginBundle = {
      manifest: parsePluginManifest({
        name: 'Capital',
        id: 'figma.sample.capital',
        api: '1.0.0',
        main: 'code.js',
        ui: 'ui.html',
        editorType: ['figma'],
        parameters: [{ name: 'Country', key: 'country' }],
      }),
      ui: '<script>/* hidden country fetcher */</script>',
      main: `
        figma.showUI(__html__, { visible: false })
        const countriesPromise = new Promise(resolve => {
          figma.ui.onmessage = msg => {
            if (Array.isArray(msg)) resolve(msg)
          }
        })
        figma.parameters.on('input', async ({ query, result }) => {
          const list = await countriesPromise
          const matches = list
            .filter(c => c.name.toLowerCase().includes(query.toLowerCase()))
            .map(c => ({ name: c.name, data: c.capital }))
          result.setSuggestions(matches)
        })
      `,
    }

    const openedUis: Array<{ visible: boolean; closed?: boolean }> = []
    const discovery = await openPluginParameterDiscovery(editor, bundle, {
      onUi: ui => openedUis.push({ visible: ui.visible, closed: ui.closed }),
    })
    try {
      expect(openedUis).toEqual([{ visible: false, closed: undefined }])
      const pending = discovery.suggest('country', 'Fra')
      // Simulate hidden UI fetching countries and posting them back asynchronously
      setTimeout(() => {
        void discovery.deliver([
          { name: 'France', capital: 'Paris' },
          { name: 'Brazil', capital: 'Brasilia' },
        ])
      }, 15)
      const found = await pending
      expect(found.suggestions).toEqual([{ name: 'France', data: 'Paris' }])
    } finally {
      discovery.close()
    }

    // Visible UI during parameter discovery MUST remain rejected
    const visibleBundle: PluginBundle = {
      ...bundle,
      main: `figma.showUI(__html__, { visible: true })`,
    }
    await expect(openPluginParameterDiscovery(editor, visibleBundle))
      .rejects.toThrow(/hidden UI|unsupported_api/i)
  })
})
