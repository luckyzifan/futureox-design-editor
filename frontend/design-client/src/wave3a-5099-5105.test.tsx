// @vitest-environment jsdom
import { strToU8, zipSync } from 'fflate'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { Layers } from './Layers'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './plugins/rich-host'
import { PLUGIN_API_COVERAGE } from './plugins/rich-host/coverage'
import { resolveShortcut, type ShortcutContext, type ShortcutPlatform } from './shortcut-profiles'
import { sketchActualSizePreviewActive } from './sketch-actual-size-preview'
import { setSketchNodeBinding } from './sketch-node-bindings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | undefined
let mount: HTMLDivElement | undefined

function makeEditor(doc: DesignDocument = blank('Wave 3A Test')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function makeFolderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name: name.split('/').pop() || name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

beforeEach(() => {
  interfacePreference.reset()
  localStorage.clear()
  mount = document.createElement('div')
  document.body.appendChild(mount)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  mount?.remove()
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

describe('#5099 Sketch actual-size preview trigger release & UK QWERTY conflict', () => {
  it('restores original camera only when the rebound trigger key is released, ignoring modifier release and repeats', async () => {
    interfacePreference.set({
      uiMode: 'sketch',
      shortcutOverrides: { 'preview-actual-size': 'Mod+Shift+J' },
    })
    const editor = makeEditor()
    editor.setViewportSize(800, 600)
    editor.setViewFromCommand({ x: 40, y: 20, zoom: 2 })
    const beforeView = { ...editor.effectiveView() }
    const ctx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }

    const down = new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', metaKey: true, shiftKey: true, cancelable: true })
    expect(await dispatchEditorShortcut(editor, down, ctx)).toBe(true)
    expect(sketchActualSizePreviewActive(editor)).toBe(true)
    expect(editor.effectiveView().zoom).toBe(1)

    // Key repeat keeps preview active without clobbering saved camera.
    const repeat = new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', metaKey: true, shiftKey: true, repeat: true, cancelable: true })
    expect(await dispatchEditorShortcut(editor, repeat, ctx)).toBe(true)
    expect(sketchActualSizePreviewActive(editor)).toBe(true)

    // Releasing Shift before J must NOT prematurely exit preview.
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', code: 'ShiftLeft', metaKey: true }))
    expect(sketchActualSizePreviewActive(editor)).toBe(true)
    expect(editor.effectiveView().zoom).toBe(1)

    // Releasing J restores the original 200% camera.
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'j', code: 'KeyJ', metaKey: true }))
    expect(sketchActualSizePreviewActive(editor)).toBe(false)
    expect(editor.effectiveView()).toEqual(beforeView)

    // Blur and Escape also restore cleanly when rebound.
    const down2 = new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', metaKey: true, shiftKey: true, cancelable: true })
    expect(await dispatchEditorShortcut(editor, down2, ctx)).toBe(true)
    window.dispatchEvent(new Event('blur'))
    expect(sketchActualSizePreviewActive(editor)).toBe(false)
    expect(editor.effectiveView()).toEqual(beforeView)
  })

  it('keeps Backquote free for preview-actual-size in Sketch + figma-like + uk-qwerty across mac/windows/linux while preserving Figma UK toggle-ui', () => {
    const platforms: ShortcutPlatform[] = ['mac', 'windows', 'linux']
    for (const platform of platforms) {
      const sketchMixed: ShortcutContext = {
        uiMode: 'sketch',
        profile: 'figma-like',
        profileExplicit: true,
        keyboardLayout: 'uk-qwerty',
        platform,
      }
      const key = platform === 'mac' ? '§' : '`'
      const previewEvent = { key, code: 'Backquote', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false }
      expect(resolveShortcut(previewEvent, sketchMixed)?.command, platform).toBe('preview-actual-size')
      const modBackslash = { key: '\\', code: 'Backslash', ctrlKey: platform !== 'mac', metaKey: platform === 'mac', altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false }
      expect(resolveShortcut(modBackslash, sketchMixed)?.command, platform).toBe('toggle-ui')

      // Figma UI keeps its native UK QWERTY toggle-ui on Backquote.
      const figmaUk: ShortcutContext = {
        uiMode: 'figma',
        profile: 'figma-like',
        keyboardLayout: 'uk-qwerty',
        platform,
      }
      expect(resolveShortcut(previewEvent, figmaUk)?.command, `figma-${platform}`).toBe('toggle-ui')
    }
  })
})

describe('#5101 Sketch debug source maps under Contents/Resources', () => {
  const sketchManifest = JSON.stringify({
    name: 'Rename It Like',
    identifier: 'qa.sketch.rename-it-5101',
    version: '4.5.4',
    commands: [{ name: 'Rename Layers', identifier: 'rename', script: 'command.js' }],
  })

  function buildBundleEntries(extraResources: Record<string, Uint8Array>) {
    const entries: Record<string, Uint8Array> = {
      'Rename-It.sketchplugin/Contents/Sketch/manifest.json': strToU8(sketchManifest),
      'Rename-It.sketchplugin/Contents/Sketch/command.js': strToU8('function onRun() {}'),
      'Rename-It.sketchplugin/Contents/Resources/webview.js': strToU8('console.log("ok")'),
      ...extraResources,
    }
    return entries
  }

  function makeSourceMapBytes(approxBytes: number): Uint8Array {
    const pad = 'A'.repeat(Math.max(0, approxBytes - 80))
    return strToU8(JSON.stringify({ version: 3, sources: ['webpack:///src/index.js'], names: [], mappings: pad }))
  }

  it.each(['zip', 'folder'] as const)('excludes verified JS v3 source maps from the 2 MiB runtime budget while keeping runtime resources accessible (%s)', async mode => {
    const mapBytes = makeSourceMapBytes(450_000)
    const entries = buildBundleEntries({
      'Rename-It.sketchplugin/Contents/Resources/a.js.map': mapBytes,
      'Rename-It.sketchplugin/Contents/Resources/b.js.map': mapBytes,
      'Rename-It.sketchplugin/Contents/Resources/c.js.map': mapBytes,
      'Rename-It.sketchplugin/Contents/Resources/d.js.map': mapBytes,
      'Rename-It.sketchplugin/Contents/Resources/e.js.map': mapBytes,
      'Rename-It.sketchplugin/Contents/Resources/f.js.map': mapBytes,
      'Rename-It.sketchplugin/Contents/Resources/config.json': strToU8('{"ok":true}'),
    })
    const bundle = mode === 'zip'
      ? pluginBundleFromZip(zipSync(entries))
      : await pluginBundleFromFiles(makeFolderFiles(entries))
    expect(bundle.sketchResources?.has('webview.js')).toBe(true)
    expect(bundle.sketchResources?.has('config.json')).toBe(true)
    expect(bundle.sketchResources?.has('a.js.map')).toBe(false)
  })

  it.each(['zip', 'folder'] as const)('still rejects disguised non-v3 .js.map files and oversized runtime assets (%s)', async mode => {
    const fakeMap = new Uint8Array(2_200_000).fill(65)
    const fakeEntries = buildBundleEntries({
      'Rename-It.sketchplugin/Contents/Resources/disguised.js.map': fakeMap,
    })
    if (mode === 'zip') {
      expect(() => pluginBundleFromZip(zipSync(fakeEntries))).toThrow(/limited to 32 images and 2 MiB total/)
    } else {
      await expect(pluginBundleFromFiles(makeFolderFiles(fakeEntries))).rejects.toThrow(/limited to 32 images and 2 MiB total/)
    }

    const hugeRuntime = new Uint8Array(2_100_000).fill(66)
    const runtimeEntries = buildBundleEntries({
      'Rename-It.sketchplugin/Contents/Resources/runtime.bin': hugeRuntime,
    })
    if (mode === 'zip') {
      expect(() => pluginBundleFromZip(zipSync(runtimeEntries))).toThrow(/limited to 32 images and 2 MiB total/)
    } else {
      await expect(pluginBundleFromFiles(makeFolderFiles(runtimeEntries))).rejects.toThrow(/limited to 32 images and 2 MiB total/)
    }
  })
})

describe('#5102 Sketch sidebar filter Esc ignores closed details workspace-actions-menu', () => {
  it('closes filter popover on Escape when closed details mounts role="menu", but yields when a menu/dialog is open', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sidebar Esc')
    const r = node('rectangle', 0, 0, 80, 40)
    doc.nodes[r.id] = r
    doc.pages[0].children.push(r.id)
    const editor = makeEditor(doc)

    // Simulate the persistent closed <details class="workspace-actions"> mounting role="menu".
    const hostDetails = document.createElement('details')
    hostDetails.className = 'workspace-actions'
    const menu = document.createElement('div')
    menu.className = 'workspace-actions-menu'
    menu.setAttribute('role', 'menu')
    hostDetails.appendChild(menu)
    document.body.appendChild(hostDetails)

    root = createRoot(mount!)
    await act(async () => { root!.render(<Layers editor={editor} />) })

    const details = mount!.querySelector<HTMLDetailsElement>('.sketch-layer-filters')!
    const summary = details.querySelector<HTMLElement>('summary')!
    await act(async () => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    const shapePill = mount!.querySelector<HTMLButtonElement>('.sketch-layer-filter-pill[data-layer-filter="shape"]')!
    await act(async () => {
      shapePill.focus()
      shapePill.click()
    })
    expect(shapePill.getAttribute('aria-pressed')).toBe('true')

    // Closed <details> menu must NOT block Escape from closing the filter popover.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(details.open).toBe(false)
    expect(document.activeElement).toBe(summary)

    // When the outer menu IS actually open, Escape must NOT close the filter popover.
    await act(async () => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
      hostDetails.open = true
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(details.open).toBe(true)
  })
})

describe('#5104 PageNode.backgrounds write rejection and coverage parity', () => {
  it.each(['zip', 'folder'] as const)('rejects non-strict writes to PageNode.backgrounds without mutating page, history, or FD (%s)', async mode => {
    const doc = blank('Page backgrounds RO')
    doc.pages[0].background = '#336699'
    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const beforeVersion = editor.state.version
    const entries: Record<string, Uint8Array> = {
      'manifest.json': strToU8(JSON.stringify({
        name: 'Page BG RO Probe',
        id: 'qa.page-bg-ro.5104',
        api: '1.0.0',
        main: 'code.js',
        editorType: ['figma'],
        networkAccess: { allowedDomains: ['none'] },
      })),
      // Intentionally non-strict JS mode to verify setter throws instead of silently succeeding.
      'code.js': strToU8(`
        var before = figma.currentPage.backgrounds
        var writeError = 'silent_success'
        try {
          figma.currentPage.backgrounds = []
        } catch (err) {
          writeError = String(err && err.message || err)
        }
        var after = figma.currentPage.backgrounds
        figma.ui.postMessage({ before: before, after: after, writeError: writeError })
        figma.closePlugin('done')
      `),
    }
    const bundle = mode === 'zip'
      ? pluginBundleFromZip(zipSync(entries))
      : await pluginBundleFromFiles(makeFolderFiles(entries))
    const posted: unknown[] = []
    const run = await openPlugin(editor, bundle, { onPostMessage: msg => posted.push(msg) })
    run.close()
    const out = posted[0] as Record<string, any>
    expect(out.writeError).toContain('unsupported_api')
    expect(out.after).toEqual(out.before)
    expect(out.before[0].type).toBe('SOLID')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.canUndo).toBe(false)

    // Cold reopen preserves original page background projection.
    const revived = makeEditor(validateDocument(decodeDocumentBinary(beforeBytes)) as DesignDocument)
    expect(revived.state.doc.pages[0].background).toBe('#336699')
  })

  it('lists PageNode.backgrounds separately in coverage catalog without claiming no other nodes expose backgrounds', () => {
    const pageRow = PLUGIN_API_COVERAGE.find(row => row.api === 'PageNode.backgrounds')
    const groupRow = PLUGIN_API_COVERAGE.find(row => row.api === 'GroupNode.backgrounds')
    expect(pageRow?.status).toBe('partial')
    expect(groupRow?.notes).toContain('PageNode')
  })
})

describe('#5105 Sketch native bitmap classification (Image / MSBitmapLayer)', () => {
  const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='

  it.each(['zip', 'folder'] as const)('classifies only sketchSourceBitmap-marked rectangles as Image / MSBitmapLayer while keeping ordinary image rectangles as ShapePath / MSShapeGroup (%s)', async mode => {
    const doc = blank('Sketch Bitmap Classification')
    const artboard = node('frame', 0, 0, 300, 200)
    artboard.name = 'Artboard'
    const bitmap = node('rectangle', 10, 10, 80, 60)
    bitmap.name = 'Hero Bitmap'
    bitmap.fills = [{ ...paint('#000000'), kind: 'image', image: TINY_PNG, fit: 'stretch' }]
    setSketchNodeBinding(doc, bitmap, 'sketchSourceBitmap', 'true')

    const ordinary = node('rectangle', 110, 10, 80, 60)
    ordinary.name = 'Image Filled Rect'
    ordinary.fills = [{ ...paint('#000000'), kind: 'image', image: TINY_PNG, fit: 'stretch' }]

    artboard.children = [bitmap.id, ordinary.id]
    doc.nodes[artboard.id] = artboard
    doc.nodes[bitmap.id] = bitmap
    doc.nodes[ordinary.id] = ordinary
    doc.pages[0].children = [artboard.id]

    // Verify marker survives cold FD binary roundtrip.
    const coldDoc = validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc))) as DesignDocument
    const editor = makeEditor(coldDoc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const beforeVersion = editor.state.version

    const entries: Record<string, Uint8Array> = {
      'SelectPlus.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify({
        name: 'SelectPlus Bitmap Witness',
        identifier: 'qa.sketch.selectplus.5105',
        version: '1.0.0',
        commands: [{ name: 'Inspect Bitmaps', identifier: 'inspect-bitmaps', script: 'command.js' }],
      })),
      'SelectPlus.sketchplugin/Contents/Sketch/command.js': strToU8(`
        var sketch = require('sketch')
        function onRun(context) {
          var doc = sketch.getSelectedDocument()
          var page = doc.selectedPage
          var modern = {}
          var legacy = {}
          var nativePage = context.document.currentPage()
          var layers = nativePage.children()
          var bitmapIds = []
          var shapeIds = []
          for (var i = 0; i < layers.count(); i++) {
            var l = layers.objectAtIndex(i)
            var name = String(l.name())
            legacy[name] = {
              className: String(l.className()),
              isBitmap: Boolean(l.isKindOfClass(MSBitmapLayer)),
              isShape: Boolean(l.isKindOfClass(MSShapeGroup)),
            }
            if (l.isKindOfClass(MSBitmapLayer)) bitmapIds.push(name)
            if (l.isKindOfClass(MSShapeGroup)) shapeIds.push(name)
          }
          function walk(list) {
            for (var j = 0; j < list.length; j++) {
              modern[list[j].name] = list[j].type
              if (list[j].layers) walk(list[j].layers)
            }
          }
          walk(page.layers)
          console.log(JSON.stringify({ m: modern, b: bitmapIds, s: shapeIds }))
          console.log(JSON.stringify(legacy))
        }
      `),
    }
    const bundle = mode === 'zip'
      ? pluginBundleFromZip(zipSync(entries))
      : await pluginBundleFromFiles(makeFolderFiles(entries))
    const run = await openPlugin(editor, bundle, { command: 'inspect-bitmaps' })
    const summary = JSON.parse(run.logs[0])
    const legacy = JSON.parse(run.logs[1])
    run.close()

    expect(summary.m['Hero Bitmap']).toBe('Image')
    expect(summary.m['Image Filled Rect']).toBe('ShapePath')
    expect(legacy['Hero Bitmap']).toEqual({ className: 'MSBitmapLayer', isBitmap: true, isShape: false })
    expect(legacy['Image Filled Rect']).toEqual({ className: 'MSShapeGroup', isBitmap: false, isShape: true })
    expect(summary.b).toEqual(['Hero Bitmap'])
    expect(summary.s).toEqual(['Image Filled Rect'])

    // Read-only classification leaves document, bytes, and history untouched.
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.canUndo).toBe(false)
  })
})
