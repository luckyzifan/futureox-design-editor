// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAppMenuBarModel } from '../../app-menu-bar'
import type { DesktopBridge } from '../../desktop'
import { Editor } from '../../engine'
import { interfacePreference } from '../../interface-preference'
import { blank, node, paint, stroke, type DesignDocument } from '../../model'
import { handleSketchPluginCommand } from '../../sketch-plugin-command-router'
import { acceptedDeclaredPlugins, PLUGIN_HOST_EDITOR_TYPES } from '../catalog'
import { PluginPanel } from '../PluginPanel'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { openPlugin } from './runtime'
import { buildSketchPluginBundle } from './sketch-plugin'
import { createAdaptedSketchNameMyColorBundle } from './sketch-name-my-color-adapted'
import { ADAPTED_SKETCH_SELECT_SIMILAR_COMMANDS, createAdaptedSketchSelectSimilarBundle } from './sketch-select-similar-adapted'
import { createAdaptedSketchSymbolsSorterBundle } from './sketch-symbols-sorter-adapted'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeFigmaBundle(name: string, main: string, extraManifest: Record<string, unknown> = {}): PluginBundle {
  const manifest = parsePluginManifest({
    name,
    id: `test.${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}`,
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    ...extraManifest,
  })
  return { manifest, main, ui: null }
}

function makeUuid(index: number) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
}

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument = blank('Wave 1 Test')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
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
  vi.restoreAllMocks()
})

describe('#5043 acceptedDeclaredPlugins raises cap to 64 matching desktop host', () => {
  it('accepts >32 enabled local plugins without dropping trailing entries and filters FigJam/DevMode cleanly', () => {
    const raw = Array.from({ length: 40 }, (_, i) => ({
      grant: makeUuid(i + 1),
      manifestText: JSON.stringify({
        name: `Plugin ${String(i + 1).padStart(2, '0')}`,
        id: `com.example.p${i + 1}`,
        api: '1.0.0',
        main: 'code.js',
        editorType: i === 0 ? ['figjam'] : i === 1 ? ['dev'] : ['figma'],
      }),
    }))
    const all = acceptedDeclaredPlugins(raw, PLUGIN_HOST_EDITOR_TYPES)
    expect(all).toHaveLength(40)
    expect(all[all.length - 1].name).toBe('Plugin 40')

    const figmaOnly = acceptedDeclaredPlugins(raw, 'figma')
    expect(figmaOnly).toHaveLength(38)
    expect(figmaOnly[figmaOnly.length - 1].name).toBe('Plugin 40')
  })
})

describe('#5016 & #5018 PluginPanel remove entry, Show Plugins Folder, and wildcard network notice', () => {
  it('exposes Remove button on installed rows, Show Plugins Folder in footer/menu, and surfaces wildcard domain warnings', async () => {
    const editor = makeEditor()
    const pluginsList = [
      {
        grant: makeUuid(1),
        id: 'com.example.comp-page',
        name: 'Component Page',
        displayName: 'Component Page',
        manifestText: JSON.stringify({ name: 'Component Page', id: 'com.example.comp-page', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
      },
    ]
    const removedGrants: string[] = []
    let showFolderCalls = 0
    let noticeListener: ((notice: { kind: 'network-blocked' | 'network-wildcard-unsupported' | 'message-rejected' | 'download-saved' | 'download-cancelled' | 'download-rejected' | 'dismiss-host'; filename?: string }) => void) | null = null

    const desktop = {
      plugins: {
        list: async () => ({ status: 'ok' as const, plugins: [...pluginsList] }),
        pick: async () => ({ status: 'cancelled' as const }),
        remove: async ({ grant }: { grant: string }) => {
          removedGrants.push(grant)
          const idx = pluginsList.findIndex(p => p.grant === grant)
          if (idx >= 0) pluginsList.splice(idx, 1)
          return { status: 'ok' as const, removed: true }
        },
        showFolder: async () => {
          showFolderCalls += 1
          return { status: 'ok' as const }
        },
        read: async () => ({ status: 'ok' as const, files: {} }),
        openUi: async () => ({ status: 'ok' as const }),
        postUi: async () => ({ status: 'ok' as const }),
        closeUi: async () => ({ status: 'ok' as const }),
        resizeUi: async () => ({ status: 'ok' as const }),
        setUiVisible: async () => ({ status: 'ok' as const }),
        onUiMessage: () => () => {},
        onUiClosed: () => () => {},
        onUiNotice: (cb: typeof noticeListener) => { noticeListener = cb; return () => { noticeListener = null } },
        onLaunch: () => () => {},
      },
    } as unknown as DesktopBridge

    root = createRoot(mount!)
    await act(async () => {
      root!.render(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />)
    })
    await act(async () => {
      await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-remove-com.example.comp-page"]')).toBeTruthy())
    })

    // Show Plugins Folder button in footer works.
    const showBtn = document.querySelector<HTMLButtonElement>('[data-testid="plugin-show-folder"]')!
    expect(showBtn).toBeTruthy()
    await act(async () => { showBtn.click() })
    expect(showFolderCalls).toBe(1)

    // Remove button deletes the plugin and updates the list.
    const removeBtn = document.querySelector<HTMLButtonElement>('[data-testid="plugin-remove-com.example.comp-page"]')!
    await act(async () => { removeBtn.click() })
    await act(async () => {
      await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-remove-com.example.comp-page"]')).toBeNull())
    })
    expect(removedGrants).toEqual([makeUuid(1)])

    // Wildcard notice surfaces explicit unsupported wildcard warning in panel.
    await act(async () => { noticeListener?.({ kind: 'network-wildcard-unsupported' }) })
    expect(document.body.textContent).toContain('allowedDomains (["*"])')

    // Figma app menu model & command router expose Show Plugins Folder in Figma layout.
    const figmaPluginsMenu = buildAppMenuBarModel('figma').find(menu => menu.id === 'plugins')!
    expect(figmaPluginsMenu.items.some(item => item.type === 'command' && item.command === 'sketch-show-plugins-folder')).toBe(true)
    const handled = handleSketchPluginCommand('sketch-show-plugins-folder', {
      editor,
      desktop,
      uiMode: 'figma',
      setMenu: () => {},
      setPluginPanelView: () => {},
      setPluginLaunch: () => {},
      pluginLaunchToken: { current: 0 },
    })
    expect(handled).toBe(true)
    await vi.waitFor(() => expect(showFolderCalls).toBe(2))
  })
})

describe('#5028 Sketch document.sketchObject.documentData().selectedOverrides()', () => {
  it('returns empty list for plain text selections and real instance#node descriptors for selected instance descendants', async () => {
    const doc = blank('Case Converter')
    const txt = node('text', 10, 10, 120, 24)
    txt.text = 'hello world'
    const master = node('frame', 0, 100, 160, 48)
    master.name = 'Button'
    master.component = { variants: {}, description: '', properties: {} }
    const label = node('text', 8, 8, 100, 20)
    label.name = 'Label'
    label.text = 'click me'
    master.children = [label.id]
    doc.nodes[txt.id] = txt
    doc.nodes[master.id] = master
    doc.nodes[label.id] = label
    doc.pages[0].children = [txt.id, master.id]
    const editor = makeEditor(doc)

    // Create a real instance via Figma API or Sketch SymbolMaster.createNewInstance
    editor.select([txt.id])
    const bundle = buildSketchPluginBundle(
      {
        name: 'Case Converter Probe',
        identifier: 'test.case.converter',
        commands: [
          { name: 'Upper', identifier: 'upper', script: 'main.js', handler: 'onRun' },
          { name: 'Inspect Overrides', identifier: 'inspect', script: 'main.js', handler: 'inspectOverrides' },
        ],
      },
      new Map([[
        'main.js',
        `const sketch = require('sketch');
        exports.onRun = function() {
          const doc = sketch.getSelectedDocument();
          const overrides = doc.sketchObject.documentData().selectedOverrides();
          const directOverrides = doc.documentData().selectedOverrides();
          if (overrides.count() !== 0 || directOverrides.count() !== 0) throw new Error('unexpected overrides');
          for (const layer of doc.selectedLayers.layers) {
            if (layer.type === 'Text') layer.text = layer.text.toUpperCase();
          }
        };
        exports.inspectOverrides = function() {
          const doc = sketch.getSelectedDocument();
          const master = doc.getSymbols()[0];
          const inst = master.createNewInstance();
          const child = inst.layers && inst.layers[0];
          if (!child) throw new Error('missing instance child');
          doc.selectedLayers = [child];
          const overrides = doc.sketchObject.documentData().selectedOverrides();
          sketch.UI.message(JSON.stringify({ count: overrides.count(), first: String(overrides.objectAtIndex(0)), instId: inst.id, childId: child.id }));
        };`,
      ]]),
    )

    const runUpper = await openPlugin(editor, bundle, { command: 'upper' })
    expect(editor.state.doc.nodes[txt.id].text).toBe('HELLO WORLD')
    runUpper.close()
    editor.undo()
    expect(editor.state.doc.nodes[txt.id].text).toBe('hello world')
    editor.redo()
    expect(editor.state.doc.nodes[txt.id].text).toBe('HELLO WORLD')

    const notes: string[] = []
    const runInspect = await openPlugin(editor, bundle, { command: 'inspect', onNotify: m => notes.push(m) })
    const info = JSON.parse(notes.at(-1)!)
    expect(info.count).toBe(1)
    expect(info.first).toBe(`${info.instId}#${info.childId}`)
    runInspect.close()
  })
})

describe('#5053 Package-scoped read-only NSData.dataWithContentsOfFile & NSJSONSerialization', () => {
  it('reads Contents/Sketch/manifest.json and package JSON safely while refusing outside paths', async () => {
    const editor = makeEditor()
    const bundle = buildSketchPluginBundle(
      {
        name: 'Symbol Spacer',
        identifier: 'com.novemberfive.symbol-spacer',
        version: '0.1.3',
        commands: [{ name: 'Probe', identifier: 'probe', script: 'main.js', handler: 'onRun' }],
      },
      new Map([
        ['config.json', JSON.stringify({ spacing: 16 })],
        [
          'main.js',
          `exports.onRun = function(context) {
            const folder = context.scriptPath.stringByDeletingLastPathComponent();
            const manifestPath = folder.stringByAppendingPathComponent('manifest.json');
            const data = NSData.dataWithContentsOfFile(manifestPath);
            const manifest = NSJSONSerialization.JSONObjectWithData_options_error(data, 0, null);
            const cfgData = NSData.dataWithContentsOfFile(folder + '/config.json');
            const cfg = NSJSONSerialization.JSONObjectWithData_options_error(cfgData, 0, null);
            const blockedAbs = NSData.dataWithContentsOfFile('/etc/passwd');
            const blockedTrav = NSData.dataWithContentsOfFile('Contents/Sketch/../../secret.json');
            const existsManifest = NSFileManager.defaultManager().fileExistsAtPath(manifestPath);
            const existsOutside = NSFileManager.defaultManager().fileExistsAtPath('/etc/passwd');
            context.document.showMessage(JSON.stringify({
              folder: String(folder),
              version: manifest && manifest.version,
              identifier: manifest && manifest.identifier,
              spacing: cfg && cfg.spacing,
              blockedAbs,
              blockedTrav,
              existsManifest,
              existsOutside,
            }));
          };`,
        ],
      ]),
    )
    const notes: string[] = []
    const run = await openPlugin(editor, bundle, { command: 'probe', onNotify: m => notes.push(m) })
    expect(JSON.parse(notes.at(-1)!)).toEqual({
      folder: 'Contents/Sketch',
      version: '0.1.3',
      identifier: 'com.novemberfive.symbol-spacer',
      spacing: 16,
      blockedAbs: null,
      blockedTrav: null,
      existsManifest: true,
      existsOutside: false,
    })
    run.close()
  })
})

describe('#5017 Sketch Symbols Sorter restricted JS adaptation & AppKit fail-closed guard', () => {
  it('keeps raw NSView failing closed while adapted Symbols Sorter enforces page guards, cancel, sort, groups, and undo', async () => {
    const doc = blank('Symbols Doc')
    doc.pages[0].name = 'Symbols'
    const s1 = node('frame', 300, 200, 100, 40); s1.name = 'Icon/Zap'; s1.component = { variants: {}, description: '', properties: {} }
    const s2 = node('frame', 0, 0, 80, 40); s2.name = 'Button/Primary'; s2.component = { variants: {}, description: '', properties: {} }
    const s3 = node('frame', 50, 50, 90, 40); s3.name = 'Button/Primary'; s3.component = { variants: {}, description: '', properties: {} }
    doc.nodes[s1.id] = s1; doc.nodes[s2.id] = s2; doc.nodes[s3.id] = s3
    doc.pages[0].children = [s1.id, s2.id, s3.id]
    const editor = makeEditor(doc)
    const beforeBytes = JSON.stringify(editor.authoredDocument)

    // Raw NSView still fails closed with unsupported_api.
    const rawNsView = buildSketchPluginBundle(
      { name: 'Raw AppKit', identifier: 'test.nsview', commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }] },
      new Map([['main.js', 'exports.onRun = function() { NSView.alloc().init(); }']]),
    )
    await expect(openPlugin(editor, rawNsView, { command: 'run' })).rejects.toThrow(/NSView/)
    expect(JSON.stringify(editor.authoredDocument)).toBe(beforeBytes)

    // Adapted plugin: cancelling prompt makes zero document mutations.
    const adapted = createAdaptedSketchSymbolsSorterBundle()
    const cancelled = await openPlugin(editor, adapted, {
      command: 'sort-symbols',
      onPromptInput: async () => ({ cancelled: true }),
    })
    expect(JSON.stringify(editor.authoredDocument)).toBe(beforeBytes)
    cancelled.close()

    // Adapted plugin: confirming order & spacing sorts Symbols by "/" group and repositions cleanly.
    const answers = ['Ascending (A-Z)', '40,60']
    let answerIdx = 0
    const sorted = await openPlugin(editor, adapted, {
      command: 'sort-symbols',
      onPromptInput: async () => ({ cancelled: false, value: answers[answerIdx++] }),
    })
    sorted.close()
    const page = editor.state.doc.pages[0]
    expect(page.children).toEqual([s2.id, s3.id, s1.id])
    // Button group on row 0 (y=0), Icon group on row 1 (y = 40 + 60 = 100).
    expect(editor.state.doc.nodes[s2.id].transform[4]).toBe(0)
    expect(editor.state.doc.nodes[s2.id].transform[5]).toBe(0)
    expect(editor.state.doc.nodes[s3.id].transform[4]).toBe(120) // 80 + 40
    expect(editor.state.doc.nodes[s1.id].transform[5]).toBe(100) // 40 + 60

    // Undo restores original bytes identically.
    editor.undo()
    expect(JSON.stringify(editor.authoredDocument)).toBe(beforeBytes)
  })
})

describe('#5045 Name My Color restricted JS adaptation & missing onRun fail-closed guard', () => {
  it('still rejects legacy scripts without exported onRun while adapted Name My Color names fills and borders cleanly', async () => {
    const doc = blank('Name Colors')
    const rRed = node('rectangle', 10, 20, 60, 40)
    rRed.fills = [paint('#ff0000')]
    rRed.strokes = [{ ...stroke(), width: 2, paint: paint('#0000ff') }]
    doc.nodes[rRed.id] = rRed
    doc.pages[0].children = [rRed.id]
    const editor = makeEditor(doc)
    editor.select([rRed.id])
    const beforeBytes = JSON.stringify(editor.authoredDocument)

    // Legacy script without exported onRun MUST still fail closed and keep canUndo false.
    const legacyNoHandler = buildSketchPluginBundle(
      { name: 'Legacy No Export', identifier: 'test.legacy.no.onrun', commands: [{ name: 'Run', identifier: 'run', script: 'script.js', handlers: { run: 'onRun' } }] },
      new Map([['script.js', 'const x = 1 + 1;']]),
    )
    await expect(openPlugin(editor, legacyNoHandler, { command: 'run' })).rejects.toThrow(
      'Sketch command handler "onRun" was not exported by script.js',
    )
    expect(editor.canUndo).toBe(false)
    expect(JSON.stringify(editor.authoredDocument)).toBe(beforeBytes)

    // Adapted Name My Color: name-fill generates Red + #ff0000 labels.
    const adapted = createAdaptedSketchNameMyColorBundle()
    const fillRun = await openPlugin(editor, adapted, { command: 'name-fill' })
    fillRun.close()
    const fillTexts = Object.values(editor.state.doc.nodes).filter(n => n.kind === 'text').map(n => n.text)
    expect(fillTexts).toEqual(expect.arrayContaining(['Red', '#ff0000']))

    // Undo restores original state byte-identically.
    editor.undo()
    expect(JSON.stringify(editor.authoredDocument)).toBe(beforeBytes)

    // Adapted Name My Color: name-border generates Blue + #0000ff labels.
    const borderRun = await openPlugin(editor, adapted, { command: 'name-border' })
    borderRun.close()
    const borderTexts = Object.values(editor.state.doc.nodes).filter(n => n.kind === 'text').map(n => n.text)
    expect(borderTexts).toEqual(expect.arrayContaining(['Blue', '#0000ff']))
  })
})

describe('#5070 Select Similar Layers 33-command restricted JS adaptation & CocoaScript guard', () => {
  it('exposes all 33 commands across 11 criteria x 3 scopes without mutating FD bytes, while keeping ObjC fail-closed', async () => {
    expect(ADAPTED_SKETCH_SELECT_SIMILAR_COMMANDS).toHaveLength(33)

    const doc = blank('Select Similar')
    const boardA = node('frame', 0, 0, 300, 300); boardA.name = 'Board A'
    const boardB = node('frame', 400, 0, 300, 300); boardB.name = 'Board B'
    const r1 = node('rectangle', 10, 10, 40, 40); r1.name = 'Tag'; r1.fills = [paint('#ff0000')]; r1.opacity = 0.5; r1.strokes = [{ ...stroke(), width: 4, paint: paint('#112233') }]
    const r2 = node('rectangle', 70, 10, 40, 40); r2.name = 'Other'; r2.fills = [paint('#ff0000')]; r2.opacity = 0.5; r2.strokes = [{ ...stroke(), width: 4, paint: paint('#112233') }]
    const r3 = node('rectangle', 10, 10, 40, 40); r3.name = 'Tag'; r3.fills = [paint('#ff0000')]; r3.opacity = 1; r3.strokes = [{ ...stroke(), width: 2, paint: paint('#445566') }]
    const t1 = node('text', 10, 80, 80, 20); t1.name = 'Title'; t1.text = 'Hello'; t1.fontSize = 18
    const t2 = node('text', 10, 110, 80, 20); t2.name = 'Sub'; t2.text = 'World'; t2.fontSize = 18
    boardA.children = [r1.id, r2.id, t1.id, t2.id]
    boardB.children = [r3.id]
    for (const n of [boardA, boardB, r1, r2, r3, t1, t2]) doc.nodes[n.id] = n
    doc.pages[0].children = [boardA.id, boardB.id]
    const editor = makeEditor(doc)
    const beforeBytes = JSON.stringify(editor.authoredDocument)

    // CocoaScript Objective-C selector syntax MUST remain fail-closed.
    const rawCocoa = buildSketchPluginBundle(
      { name: 'Raw Select Similar', identifier: 'test.cocoascript', commands: [{ name: 'Run', identifier: 'run', script: 'script.cocoascript', handler: 'onRun' }] },
      new Map([['script.cocoascript', 'function onRun(ctx) { var cls = [selectedLayer class]; }']]),
    )
    await expect(openPlugin(editor, rawCocoa, { command: 'run' })).rejects.toThrow(/Objective-C selector syntax/)
    expect(JSON.stringify(editor.authoredDocument)).toBe(beforeBytes)

    const adapted = createAdaptedSketchSelectSimilarBundle()
    // 1. Same fill color in same artboard -> r1 + r2 only (excludes r3 on boardB).
    editor.select([r1.id])
    const artboardRun = await openPlugin(editor, adapted, { command: 'select-fill-color-artboard' })
    artboardRun.close()
    expect(new Set(editor.state.selection)).toEqual(new Set([r1.id, r2.id]))

    // 2. Same fill color on same page -> r1 + r2 + r3.
    editor.select([r1.id])
    const pageRun = await openPlugin(editor, adapted, { command: 'select-fill-color-page' })
    pageRun.close()
    expect(new Set(editor.state.selection)).toEqual(new Set([r1.id, r2.id, r3.id]))

    // 3. Same layer name on same page -> r1 + r3.
    editor.select([r1.id])
    const nameRun = await openPlugin(editor, adapted, { command: 'select-layer-name-page' })
    nameRun.close()
    expect(new Set(editor.state.selection)).toEqual(new Set([r1.id, r3.id]))

    // 4. Same border thickness on same page -> r1 + r2 (4px), excludes r3 (2px).
    editor.select([r1.id])
    const thickRun = await openPlugin(editor, adapted, { command: 'select-border-thickness-page' })
    thickRun.close()
    expect(new Set(editor.state.selection)).toEqual(new Set([r1.id, r2.id]))

    // 5. Same font & size in same artboard -> t1 + t2.
    editor.select([t1.id])
    const fontRun = await openPlugin(editor, adapted, { command: 'select-font-and-size-artboard' })
    fontRun.close()
    expect(new Set(editor.state.selection)).toEqual(new Set([t1.id, t2.id]))

    // Strictly selection-only: ZERO FD document byte mutations & no undo entry created.
    expect(JSON.stringify(editor.authoredDocument)).toBe(beforeBytes)
    expect(editor.canUndo).toBe(false)
  })
})

describe('#5072 Figma PaintStyle strokeStyleId preserves per-node stroke geometry', () => {
  it('preserves align, dash, join, and heterogeneous dual-stroke widths across style binding, color update, unbind, FD reload, and undo/redo', async () => {
    const doc = blank('Chroma Stroke Fidelity')
    const single = node('rectangle', 0, 0, 120, 80)
    single.name = 'SingleStyled'
    single.strokes = [{
      ...stroke(),
      width: 7,
      align: 'inside',
      dash: '4 3',
      join: 'bevel',
      cap: 'square',
      paint: paint('#00aa44'),
    }]
    const dual = node('rectangle', 160, 0, 120, 80)
    dual.name = 'DualHeterogeneous'
    dual.strokes = [
      { ...stroke(), width: 7, align: 'inside', dash: '4 3', join: 'bevel', paint: paint('#00aa44') },
      { ...stroke(), width: 3, align: 'outside', dash: '2 2', join: 'miter', paint: paint('#cc2244') },
    ]
    const otherSingle = node('rectangle', 320, 0, 120, 80)
    otherSingle.name = 'OtherGeometry'
    otherSingle.strokes = [{
      ...stroke(),
      width: 2,
      align: 'outside',
      dash: '',
      join: 'miter',
      paint: paint('#00aa44'),
    }]
    doc.nodes[single.id] = single
    doc.nodes[dual.id] = dual
    doc.nodes[otherSingle.id] = otherSingle
    doc.pages[0].children = [single.id, dual.id, otherSingle.id]
    const editor = makeEditor(doc)

    // 1. Chroma-style extraction: create paint-only PaintStyles and assign strokeStyleId.
    const extract = await openPlugin(editor, makeFigmaBundle('Chroma Extract', `
      const single = figma.getNodeById(${JSON.stringify(single.id)})
      const other = figma.getNodeById(${JSON.stringify(otherSingle.id)})
      const dual = figma.getNodeById(${JSON.stringify(dual.id)})

      const singleStyle = figma.createPaintStyle()
      singleStyle.name = 'Green Stroke'
      singleStyle.paints = single.strokes
      single.strokeStyleId = singleStyle.id
      other.strokeStyleId = singleStyle.id

      const dualStyle = figma.createPaintStyle()
      dualStyle.name = 'Dual Stroke'
      dualStyle.paints = dual.strokes
      dual.strokeStyleId = dualStyle.id

      figma.closePlugin(JSON.stringify({ singleStyleId: singleStyle.id, dualStyleId: dualStyle.id }))
    `))
    const { singleStyleId, dualStyleId } = JSON.parse(extract.closeMessage!)
    extract.close()

    // PaintStyles must stay paint-only (no synthesized style.strokes!).
    expect(editor.authoredDocument.designSystem?.styles[singleStyleId]?.strokes).toBeUndefined()
    expect(editor.authoredDocument.designSystem?.styles[dualStyleId]?.strokes).toBeUndefined()

    // Single node preserves 7px inside, dash "4 3", bevel, square.
    const resolvedSingle = editor.state.doc.nodes[single.id]
    expect(resolvedSingle.styleRefs?.strokes).toBe(singleStyleId)
    expect(resolvedSingle.strokes).toHaveLength(1)
    expect(resolvedSingle.strokes[0]).toMatchObject({ width: 7, align: 'inside', dash: '4 3', join: 'bevel', cap: 'square' })
    expect(resolvedSingle.strokes[0].paint.color).toBe('#00aa44')

    // Other node sharing the same PaintStyle keeps its own 2px outside miter geometry.
    const resolvedOther = editor.state.doc.nodes[otherSingle.id]
    expect(resolvedOther.styleRefs?.strokes).toBe(singleStyleId)
    expect(resolvedOther.strokes[0]).toMatchObject({ width: 2, align: 'outside', dash: '', join: 'miter' })

    // Dual node keeps BOTH distinct stroke widths (7px & 3px) and per-stroke geometry!
    const resolvedDual = editor.state.doc.nodes[dual.id]
    expect(resolvedDual.styleRefs?.strokes).toBe(dualStyleId)
    expect(resolvedDual.strokes).toHaveLength(2)
    expect(resolvedDual.strokes[0]).toMatchObject({ width: 7, align: 'inside', dash: '4 3', join: 'bevel' })
    expect(resolvedDual.strokes[1]).toMatchObject({ width: 3, align: 'outside', dash: '2 2', join: 'miter' })

    // 2. Updating PaintStyle color updates BOTH linked nodes while keeping each node's geometry intact.
    const recolor = await openPlugin(editor, makeFigmaBundle('Recolor PaintStyle', `
      const s = figma.getStyleById(${JSON.stringify(singleStyleId)})
      s.paints = [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 1 } }]
      figma.closePlugin('ok')
    `))
    recolor.close()
    expect(editor.state.doc.nodes[single.id].strokes[0]).toMatchObject({ width: 7, align: 'inside', dash: '4 3', join: 'bevel' })
    expect(editor.state.doc.nodes[single.id].strokes[0].paint.color).toBe('#3366ff')
    expect(editor.state.doc.nodes[otherSingle.id].strokes[0]).toMatchObject({ width: 2, align: 'outside', dash: '', join: 'miter' })
    expect(editor.state.doc.nodes[otherSingle.id].strokes[0].paint.color).toBe('#3366ff')

    // 3. Cold FD JSON reopen preserves exact geometry and style links.
    const reopened = makeEditor(JSON.parse(JSON.stringify(editor.authoredDocument)) as DesignDocument)
    expect(reopened.state.doc.nodes[single.id].strokes[0]).toMatchObject({ width: 7, align: 'inside', dash: '4 3', join: 'bevel' })
    expect(reopened.state.doc.nodes[single.id].strokes[0].paint.color).toBe('#3366ff')
    expect(reopened.state.doc.nodes[dual.id].strokes[0].width).toBe(7)
    expect(reopened.state.doc.nodes[dual.id].strokes[1].width).toBe(3)

    // 4. Unbinding strokeStyleId retains the updated #3366ff color AND original geometry, with clean undo/redo.
    const unbind = await openPlugin(editor, makeFigmaBundle('Unbind Stroke', `
      const n = figma.getNodeById(${JSON.stringify(single.id)})
      n.strokeStyleId = ''
      figma.closePlugin('unbound')
    `))
    unbind.close()
    expect(editor.state.doc.nodes[single.id].styleRefs?.strokes).toBeUndefined()
    expect(editor.state.doc.nodes[single.id].strokes[0]).toMatchObject({ width: 7, align: 'inside', dash: '4 3', join: 'bevel' })
    expect(editor.state.doc.nodes[single.id].strokes[0].paint.color).toBe('#3366ff')

    editor.undo()
    expect(editor.state.doc.nodes[single.id].styleRefs?.strokes).toBe(singleStyleId)
    expect(editor.state.doc.nodes[single.id].strokes[0]).toMatchObject({ width: 7, align: 'inside', dash: '4 3', join: 'bevel' })
    editor.redo()
    expect(editor.state.doc.nodes[single.id].styleRefs?.strokes).toBeUndefined()
    expect(editor.state.doc.nodes[single.id].strokes[0].paint.color).toBe('#3366ff')
  })
})
