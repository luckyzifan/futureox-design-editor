import vm from 'node:vm'
import { decodePngRgba } from '../../animation-export'
import { createTestDom } from '../../test-dom'
import { unzipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint } from '../../model'
import { openPlugin } from './runtime'
import { buildSketchPluginBundle } from './sketch-plugin'
import { detectCocoaScriptObjCSyntax } from './sketch-syntax'

function lastMessage(messages: Array<Record<string, unknown>>, type: string) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].type === type) return messages[i]
  }
  return undefined
}

async function loadAdaptedRecursiveExport() {
  const mod = await import(new URL('../../../../design-desktop/src/sketch-catalog-adaptations.mjs', import.meta.url).href)
  return {
    script: mod.ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT as string,
    manifestId: mod.SKETCH_RECURSIVE_EXPORT_MANIFEST_ID as string,
  }
}

describe('#5214 Sketch RecursiveExport restricted JS adaptation and layer.exportFormats parity', () => {
  it('opens the RecursiveExport UI, plans flat/nested/plain trees from exportFormats, exports real SVG/PNG bytes without mutating the document, and closes cleanly', async () => {
    const { script, manifestId } = await loadAdaptedRecursiveExport()
    expect(detectCocoaScriptObjCSyntax(script)).toBeNull()

    const doc = blank('RecursiveExport UI')
    doc.schemaVersion = 8
    const card = node('frame', 0, 0, 200, 120)
    card.name = 'Card'
    const header = node('group', 0, 0, 200, 60)
    header.name = 'Header'
    const logo = node('rectangle', 10, 10, 32, 32)
    logo.name = 'Logo'
    logo.fills = [paint('#0d99ff')]
    logo.exportSettings = [
      { id: 'exp-svg', format: 'svg', scale: 1, suffix: '' },
      { id: 'exp-svg-alt', format: 'svg', scale: 1, suffix: '-icon' },
      { id: 'exp-png', format: 'png', scale: 2, suffix: '@2x' },
    ]
    const bg = node('rectangle', 0, 0, 200, 120)
    bg.name = 'Background'
    bg.fills = [paint('#ffffff')]

    header.children = [logo.id]
    card.children = [bg.id, header.id]
    doc.nodes[card.id] = card
    doc.nodes[header.id] = header
    doc.nodes[logo.id] = logo
    doc.nodes[bg.id] = bg
    doc.pages[0].children.push(card.id)

    const editor = new Editor(doc)
    editor.select([card.id])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const messages: Array<Record<string, unknown>> = []
    const notices: string[] = []

    const bundle = buildSketchPluginBundle(
      {
        name: 'RecursiveExport',
        identifier: manifestId,
        version: '1.0',
        commands: [
          {
            script: 'script.js',
            name: 'RecursiveExport',
            handlers: { run: 'onRun' },
            identifier: 'com.bohemiancoding.sketch.runscriptidentifier',
          },
        ],
      },
      new Map([['script.js', script]]),
    )

    try {
      const run = await openPlugin(editor, bundle, {
        command: 'com.bohemiancoding.sketch.runscriptidentifier',
        onPostMessage: value => {
          if (value && typeof value === 'object') messages.push(value as Record<string, unknown>)
        },
        onNotify: message => notices.push(message),
      })
      try {
        expect(run.closed).toBe(false)
        expect(run.ui?.title).toBe('RecursiveExport')
        expect(run.ui?.width).toBe(460)
        expect(run.ui?.height).toBe(520)
        expect(run.ui?.html).toContain('RecursiveExport')

        // Verify the inline UI script itself is valid JS.
        const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(run.ui?.html ?? '')
        expect(scriptMatch?.[1]).toBeTruthy()
        new vm.Script(scriptMatch![1])

        // 1. Ready publishes initial flat plan using layer exportFormats presets.
        await run.deliver({ type: 'ready' })
        const flatPlan = lastMessage(messages, 'plan')
        expect(flatPlan).toMatchObject({
          scope: 'selection',
          structure: 'flat',
          includeFallback: false,
          presetCount: 3,
          items: [
            { path: 'Card-Header-Logo.svg', fileFormat: 'svg', scale: '1x', fromPreset: true },
            { path: 'Card-Header-Logo-icon.svg', fileFormat: 'svg', scale: '1x', fromPreset: true },
            { path: 'Card-Header-Logo@2x.png', fileFormat: 'png', scale: '2x', fromPreset: true },
          ],
        })

        // 2. Nested structure produces parent/sub/layer paths.
        await run.deliver({ type: 'plan', options: { scope: 'selection', structure: 'nested', includeFallback: false } })
        const nestedPlan = lastMessage(messages, 'plan')
        expect(nestedPlan?.items).toEqual([
          { path: 'Card/Header/Logo.svg', fileFormat: 'svg', scale: '1x', fromPreset: true },
          { path: 'Card/Header/Logo-icon.svg', fileFormat: 'svg', scale: '1x', fromPreset: true },
          { path: 'Card/Header/Logo@2x.png', fileFormat: 'png', scale: '2x', fromPreset: true },
        ])

        // 3. Plain structure produces basename-only paths.
        await run.deliver({ type: 'plan', options: { scope: 'selection', structure: 'plain', includeFallback: false } })
        const plainPlan = lastMessage(messages, 'plan')
        expect(plainPlan?.items).toEqual([
          { path: 'Logo.svg', fileFormat: 'svg', scale: '1x', fromPreset: true },
          { path: 'Logo-icon.svg', fileFormat: 'svg', scale: '1x', fromPreset: true },
          { path: 'Logo@2x.png', fileFormat: 'png', scale: '2x', fromPreset: true },
        ])

        // 4. The CPU fallback renders real SVG and PNG bytes without a mounted
        // renderer Worker and without mutating the document.
        await run.deliver({ type: 'export', options: { scope: 'selection', structure: 'nested', includeFallback: false } })
        await vi.waitFor(() => {
          expect(messages.some(m => m.type === 'export-complete')).toBe(true)
        }, { timeout: 10_000 })

        const exportedItems = messages.filter(m => m.type === 'export-item')
        expect(exportedItems.length).toBe(3)

        const svgItem = exportedItems.find(m => m.path === 'Card/Header/Logo.svg')
        const svgAltItem = exportedItems.find(m => m.path === 'Card/Header/Logo-icon.svg')
        expect(svgItem).toBeTruthy()
        expect(svgAltItem).toBeTruthy()
        const svgBytes = Buffer.from((svgItem!.chunks as string[])[0], 'base64')
        const svgAltBytes = Buffer.from((svgAltItem!.chunks as string[])[0], 'base64')
        expect(svgBytes.toString('utf8')).toContain('<svg')
        expect(svgAltBytes.toString('utf8')).toContain('<svg')
        const pngItem = exportedItems.find(m => m.path === 'Card/Header/Logo@2x.png')
        expect(pngItem).toBeTruthy()
        const pngBytes = Buffer.concat((pngItem!.chunks as string[]).map(chunk => Buffer.from(chunk, 'base64')))
        const png = decodePngRgba(pngBytes)
        expect([png.width, png.height]).toEqual([64, 64])
        expect(Array.from(png.rgba.slice((32 * 64 + 32) * 4, (32 * 64 + 32) * 4 + 4))).toEqual([13, 153, 255, 255])

        // Verify the embedded UI's pure-JS buildZip produces a real valid ZIP archive.
        const ui = createTestDom(run.ui?.html ?? '', { runScripts: 'outside-only' })
        try {
          const sandbox = ui.window as unknown as Record<string, unknown>
          Object.assign(sandbox, { Uint8Array, Uint32Array, DataView, TextEncoder, atob: (s: string) => Buffer.from(s, 'base64').toString('binary'), postMessage() {} })
          vm.runInContext(scriptMatch![1], ui.getInternalVMContext())
          const buildZip = sandbox.buildZip as (files: Array<{ path: string; bytes: Uint8Array }>) => Uint8Array
          const zipBytes = buildZip([
            { path: 'Card/Header/Logo.svg', bytes: new Uint8Array(svgBytes) },
            { path: 'Card/Header/Logo-icon.svg', bytes: new Uint8Array(svgAltBytes) },
            { path: 'Card/Header/Logo@2x.png', bytes: new Uint8Array(pngBytes) },
          ])
          const extracted = unzipSync(zipBytes)
          expect(Object.keys(extracted).sort()).toEqual(['Card/Header/Logo-icon.svg', 'Card/Header/Logo.svg', 'Card/Header/Logo@2x.png'])
          expect(Buffer.from(extracted['Card/Header/Logo.svg']).toString('utf8')).toBe(svgBytes.toString('utf8'))
          expect(Buffer.from(extracted['Card/Header/Logo@2x.png'])).toEqual(pngBytes)
        } finally { ui.window.close() }

        const complete = lastMessage(messages, 'export-complete')
        expect(complete).toMatchObject({ count: 3, skipped: 0 })
        expect(notices).toContain('Exported 3 files')

        // Document stays untouched (zero layer-renaming side effects).
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
        expect(editor.canUndo).toBe(false)

        // 5. Close button message terminates cleanly.
        await run.deliver({ type: 'close' })
        await vi.waitFor(() => {
          expect(run.closed).toBe(true)
        })
      } finally {
        run.close()
      }
    } finally {
      editor.dispose()
    }
  })

  it('auto-enables fallback export mode on documents with no preset exportFormats and exposes layer.exportFormats read/write', async () => {
    const { script, manifestId } = await loadAdaptedRecursiveExport()
    const doc = blank('Plain Selection')
    const rect = node('rectangle', 0, 0, 48, 48)
    rect.name = 'Swatch'
    rect.fills = [paint('#d7373f')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)

    const editor = new Editor(doc)
    editor.select([rect.id])
    const messages: Array<Record<string, unknown>> = []

    const bundle = buildSketchPluginBundle(
      {
        name: 'RecursiveExport',
        identifier: manifestId,
        version: '1.0',
        commands: [{ script: 'script.js', name: 'RecursiveExport', handlers: { run: 'onRun' }, identifier: 'run' }],
      },
      new Map([['script.js', script]]),
    )
    try {
      const run = await openPlugin(editor, bundle, {
        command: 'run',
        onPostMessage: value => {
          if (value && typeof value === 'object') messages.push(value as Record<string, unknown>)
        },
      })
      try {
        await run.deliver({ type: 'ready' })
        const plan = lastMessage(messages, 'plan')
        expect(plan).toMatchObject({
          scope: 'selection',
          includeFallback: true,
          presetCount: 0,
          items: [{ path: 'Swatch.png', fileFormat: 'png', scale: '1x', fromPreset: false }],
        })
        await run.deliver({ type: 'close' })
        await vi.waitFor(() => expect(run.closed).toBe(true))
      } finally { run.close() }
    } finally {
      editor.dispose()
    }

    // Verify layer.exportFormats getter and setter in sketch-plugin.ts.
    const rwEditor = new Editor(blank('ExportFormats RW'))
    const box = node('rectangle', 0, 0, 40, 40)
    box.name = 'Box'
    rwEditor.change('add box', d => {
      d.nodes[box.id] = box
      d.pages[0].children.push(box.id)
    })
    rwEditor.select([box.id])
    const rwBundle = buildSketchPluginBundle(
      {
        name: 'ExportFormatCheck',
        identifier: 'test.export.formats',
        version: '1.0',
        commands: [{ script: 'index.js', name: 'Check', handler: 'onRun', identifier: 'run' }],
      },
      new Map([
        [
          'index.js',
          `
            const sketch = require('sketch');
            function onRun() {
              const doc = sketch.getSelectedDocument();
              const layer = doc.selectedLayers.layers[0];
              layer.exportFormats = [
                { fileFormat: 'png', size: '2x', suffix: '@2x' },
                { fileFormat: 'svg', size: '1x', suffix: '' },
              ];
              const read = layer.exportFormats;
              if (read.length !== 2 || read[0].fileFormat !== 'png' || read[0].size !== '2x' || read[0].suffix !== '@2x' || read[1].fileFormat !== 'svg') {
                throw new Error('Unexpected exportFormats roundtrip: ' + JSON.stringify(read));
              }
            }
            module.exports = { onRun };
          `,
        ],
      ]),
    )
    try {
      const rwRun = await openPlugin(rwEditor, rwBundle, { command: 'run' })
      rwRun.close()
      expect(rwEditor.authoredDocument.nodes[box.id].exportSettings).toHaveLength(2)
      expect(rwEditor.authoredDocument.nodes[box.id].exportSettings?.[0]).toMatchObject({
        format: 'png',
        scale: 2,
        suffix: '@2x',
      })
      expect(rwEditor.authoredDocument.nodes[box.id].exportSettings?.[1]).toMatchObject({
        format: 'svg',
      })
    } finally {
      rwEditor.dispose()
    }
  })
})
