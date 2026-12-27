// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import React, { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createClip, recordKeyframe } from './animation'
import { assignSlot, declareSlot } from './component-slots'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { executeBakePathOffset } from './engine-path-offset'
import { readLayerExportOptions, setLayerExportOptions } from './export-metadata'
import { applyFigmaTextShortcut, exitListOnEmptyParagraph } from './figma-text-shortcuts'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { initializeKernelModule } from './kernel/module'
import { initializePicking, kernelLayout, kernelTextLayout } from './kernel/picking'
import {
  blank,
  defaultLayout,
  defaultLayoutGrid,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { PendingEditContext } from './pending-edit-context'
import { openPlugin, parsePluginManifest, pluginBundleFromZip } from './plugins/rich-host/index'
import { readPluginData } from './plugins/rich-host/plugin-data'
import {
  copyProperties,
  pasteImageAsFill,
  pasteProperties,
  pasteSelectiveProperties,
  readProperties,
} from './property-clipboard'
import { SketchComponentsView } from './SketchComponentsView'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  canCloseSelectionPath,
  canJoinSelectionPaths,
  canOpenSelectionPath,
  canRemoveSketchScissorsSegment,
  canReverseSelectionPath,
  closeSelectionPath,
  openSelectionPath,
  removeSketchScissorsSegment,
  reverseSelectionPath,
} from './sketch-path-commands'
import { applyWholeTextStyle } from './text'
import { CanvasTextEditor } from './TextEditor'
import { TextStylePanel } from './TextStylePanel'
import { ViewControls } from './ViewControls'

await initializeKernelModule(readFileSync(path.resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm')))
await initializePicking()

const editors: Editor[] = []
let root: Root | null = null
let host: HTMLDivElement | null = null

function trackEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

async function mountComponent(element: React.ReactNode): Promise<HTMLDivElement> {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<>{element}</>)
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  return host
}

function addProtectedPagesDoc() {
  const doc = blank('Protected Pages')
  doc.schemaVersion = 44
  const sys = (doc.designSystem = emptySystem())
  const libPageId = uid()
  const internalPageId = uid()
  const auxPageId = uid()

  const libMaster = node('frame', 0, 0, 120, 80)
  libMaster.name = 'LibCard'
  libMaster.component = { variants: {}, properties: {} }
  const libChild = node('rectangle', 10, 10, 60, 40)
  libChild.name = 'LibRect'
  libChild.fills = [paint('#cccccc')]
  libMaster.children = [libChild.id]

  const internalRect = node('rectangle', 0, 0, 50, 50)
  internalRect.name = 'InternalRect'
  internalRect.fills = [paint('#dddddd')]

  const auxRect = node('rectangle', 0, 0, 50, 50)
  auxRect.name = 'AuxRect'
  auxRect.fills = [paint('#eeeeee')]

  doc.nodes[libMaster.id] = libMaster
  doc.nodes[libChild.id] = libChild
  doc.nodes[internalRect.id] = internalRect
  doc.nodes[auxRect.id] = auxRect

  doc.pages.push(
    { id: libPageId, name: 'External Library', background: '#ffffff', children: [libMaster.id] },
    { id: internalPageId, name: 'Internal Only Canvas', background: '#ffffff', children: [internalRect.id] },
    { id: auxPageId, name: 'Sketch Aux', background: '#ffffff', children: [auxRect.id] },
  )
  sys.libraries['ext-lib'] = {
    name: 'External Kit',
    version: 1,
    digest: 'ext-digest-1',
    pageId: libPageId,
    componentIds: [libMaster.id],
    nodeMap: { src1: libMaster.id },
  }
  sys.sketchContainers = {
    figDocument: { source: 'figma', internalPages: [internalPageId] },
    sketchAuxiliaryPages: { [auxPageId]: 'Sketch Aux' },
  }
  return { doc, libPageId, internalPageId, auxPageId, libMaster, libChild, internalRect, auxRect }
}

async function runSketchScript(ed: Editor, script: string): Promise<string[]> {
  const prefix = 'test.sketchplugin/Contents/Sketch/'
  const bundle = await pluginBundleFromZip(zipSync({
    [prefix + 'manifest.json']: strToU8(JSON.stringify({
      name: 'R19F Sketch Style Test',
      identifier: 'local.r19f.sketch-style',
      commands: [{ name: 'Run', script: 'main.js', identifier: 'run' }],
    })),
    [prefix + 'main.js']: strToU8(`function onRun() {\nconst sketch = require('sketch')\n${script}\n}`),
  }))
  const session = await openPlugin(ed, bundle, { command: 'run' })
  const out = [...session.logs]
  session.close()
  return out
}

async function runFigmaScript(ed: Editor, code: string) {
  const bundle = {
    manifest: parsePluginManifest({
      name: 'R19F Figma Grid Test',
      id: 'local.r19f.figma-grid',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
    }),
    main: code,
    ui: null,
  }
  const session = await openPlugin(ed, bundle)
  try {
    return session.closeMessage ? JSON.parse(session.closeMessage) : null
  } finally {
    session.close()
  }
}

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {}
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
    root = null
  }
  host?.remove()
  host = null
  while (editors.length) editors.pop()?.dispose()
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

// ============================================================================
// Issue #7429: Sketch path commands & path offset bake
// ============================================================================
describe('Issue #7429: sketch-path-commands & engine-path-offset guards, slotContents & metadata', () => {
  test('rejects openSelectionPath, scissors, close/reverse/join, and executeBakePathOffset on protected pages and readOnly mode', () => {
    const { doc, libPageId, internalPageId, auxPageId, libChild, internalRect, auxRect } = addProtectedPagesDoc()
    const ed = trackEditor(doc)

    for (const [pageId, target] of [
      [libPageId, libChild],
      [internalPageId, internalRect],
      [auxPageId, auxRect],
    ] as const) {
      ed.set({ page: pageId })
      ed.select([target.id])
      const before = encodeDocumentBinary(ed.authoredDocument)

      expect(canOpenSelectionPath(ed)).toBe(false)
      expect(canCloseSelectionPath(ed)).toBe(false)
      expect(canReverseSelectionPath(ed)).toBe(false)
      expect(canJoinSelectionPaths(ed)).toBe(false)
      expect(openSelectionPath(ed)).toBe(false)
      expect(closeSelectionPath(ed)).toBe(false)
      expect(reverseSelectionPath(ed)).toBe(false)
      expect(canRemoveSketchScissorsSegment(ed, ed.state.doc.nodes[target.id])).toBe(false)
      expect(ed.bakePathOffset(target.id, 6, false)).toBe(false)
      expect(ed.bakePathOffset(target.id, 6, true)).toBe(false)
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
    }

    // Direct executeBakePathOffset also honors readOnly: true on an ordinary page.
    const normalDoc = blank('ReadOnly Offset')
    const rect = node('rectangle', 10, 10, 80, 60)
    normalDoc.nodes[rect.id] = rect
    normalDoc.pages[0].children.push(rect.id)
    const normalEd = trackEditor(normalDoc)
    normalEd.select([rect.id])
    const roOutcome = executeBakePathOffset(
      {
        disposed: false,
        readOnly: true,
        busy: false,
        interactionActive: false,
        doc: normalEd.state.doc,
        page: normalEd.state.page,
        selection: normalEd.state.selection,
        parentMap: d => normalEd.parentMap(d),
        change: (label, fn, sel) => normalEd.change(label, fn, sel),
        setSelectTool: () => normalEd.set({ tool: 'select' }),
      },
      rect.id,
      8,
      true,
    )
    expect(roOutcome.ok).toBe(false)
    expect(Object.keys(normalEd.state.doc.nodes)).toEqual([rect.id])
  })

  test('allows scissors and path offset (createNewLayer=true) on user-authored slotContents shapes while keeping instanceOrigin blocked', () => {
    const doc = blank('Slot Path Ops')
    doc.schemaVersion = 44
    const master = node('frame', 0, 0, 200, 160)
    master.name = 'CardMaster'
    master.component = { variants: {}, properties: {} }
    const slotHostTemplate = node('frame', 10, 10, 180, 140)
    slotHostTemplate.name = 'BodySlot'
    slotHostTemplate.componentKey = 'body-slot'
    const fixedChild = node('rectangle', 10, 10, 30, 20)
    fixedChild.name = 'Badge'
    master.children = [slotHostTemplate.id, fixedChild.id]
    doc.nodes[master.id] = master
    doc.nodes[slotHostTemplate.id] = slotHostTemplate
    doc.nodes[fixedChild.id] = fixedChild
    doc.pages[0].children.push(master.id)
    declareSlot(doc, slotHostTemplate.id, 'Body', 'body')

    const ed = trackEditor(doc)
    const instId = ed.insertComponent(master.id)
    const slotRect = node('rectangle', 20, 20, 60, 40)
    slotRect.name = 'UserSlotRect'
    slotRect.fills = [paint('#3b82f6')]
    const assignRes = ed.change('填充插槽', draft => {
      draft.nodes[slotRect.id] = slotRect
      draft.pages[0].children.push(slotRect.id)
      assignSlot(draft, instId, 'body', [slotRect.id])
    })
    expect(assignRes.status).toBe('committed')

    // Generated instance sublayer (instanceOrigin) stays blocked for scissors.
    const generatedBadge = Object.values(ed.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.name === 'Badge',
    )
    expect(generatedBadge).toBeDefined()
    if (generatedBadge) {
      ed.select([generatedBadge.id])
      expect(canRemoveSketchScissorsSegment(ed, generatedBadge)).toBe(false)
    }

    // User-authored shape inside slotContents is allowed for scissors!
    ed.select([slotRect.id])
    const liveSlotRect = ed.state.doc.nodes[slotRect.id]
    expect(canRemoveSketchScissorsSegment(ed, liveSlotRect)).toBe(true)

    // Path offset bake with createNewLayer=true succeeds and syncs instance.slotContents!
    const offsetOk = ed.bakePathOffset(slotRect.id, 6, true)
    expect(offsetOk).toBe(true)
    const createdId = ed.state.selection[0]
    expect(createdId).not.toBe(slotRect.id)
    const slotRoots = ed.state.doc.nodes[instId].instance?.slotContents?.body ?? []
    expect(slotRoots).toContain(slotRect.id)
    expect(slotRoots).toContain(createdId)
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
    // Reopen binary round-trip preserves both slot items.
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)))
    expect(reopened.nodes[instId].instance?.slotContents?.body).toEqual(slotRoots)

    // Scissors segment removal also commits cleanly on the user slot shape.
    ed.select([slotRect.id])
    const targetNode = ed.state.doc.nodes[slotRect.id]
    expect(canRemoveSketchScissorsSegment(ed, targetNode)).toBe(true)
    const opened = openSelectionPath(ed)
    expect(opened).toBe(true)
    expect(ed.state.doc.nodes[slotRect.id].kind).toBe('vector')
    expect(removeSketchScissorsSegment(ed, ed.state.doc.nodes[slotRect.id], ed.state.doc.nodes[slotRect.id].network?.edges[0]?.id ?? '', 'Path')).toBe(true)
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('executeBakePathOffset(createNewLayer=true) preserves DISPLAY_P3, svgIncludeId, svgOutlineText, and sketchLayerFlags metadata', () => {
    const doc = blank('Offset Metadata')
    doc.schemaVersion = 44
    const src = node('rectangle', 20, 20, 100, 80)
    src.name = 'ExportedRect'
    src.exportSettings = [{ id: uid(), format: 'svg', scale: 1, suffix: '' }]
    doc.nodes[src.id] = src
    doc.pages[0].children.push(src.id)
    setLayerExportOptions(doc, src, 0, {
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
      svgOutlineText: false,
    })
    setSketchNodeBinding(doc, src, 'sketchLayerFlags', JSON.stringify({ nameIsFixed: true }))

    const ed = trackEditor(doc)
    ed.select([src.id])
    expect(ed.bakePathOffset(src.id, 10, true)).toBe(true)

    const bakedId = ed.state.selection[0]
    expect(bakedId).not.toBe(src.id)
    const baked = ed.state.doc.nodes[bakedId]
    expect(baked.exportSettings).toHaveLength(1)
    const bakedOpts = readLayerExportOptions(ed.state.doc, baked, 0)
    expect(bakedOpts.colorProfile).toBe('DISPLAY_P3')
    expect(bakedOpts.svgIncludeId).toBe(true)
    expect(bakedOpts.svgOutlineText).toBe(false)
    expect(readSketchNodeBinding(ed.state.doc, baked, 'sketchLayerFlags')).toBe(JSON.stringify({ nameIsFixed: true }))
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })
})

// ============================================================================
// Issue #7428: property-clipboard locks, protected pages, AL keyframes, componentSet, exportOptions
// ============================================================================
describe('Issue #7428: property-clipboard guards, auto-layout keyframes, componentSet, and exportOptions', () => {
  test('atomically rejects locked layers, locked-ancestor children, and protected pages in pasteProperties, pasteSelectiveProperties, and pasteImageAsFill', () => {
    const { doc, libChild, internalRect, auxRect } = addProtectedPagesDoc()
    const source = node('rectangle', 0, 0, 80, 60)
    source.fills = [paint('#2563eb')]
    const lockedRect = node('rectangle', 100, 0, 80, 60)
    lockedRect.locked = true
    lockedRect.fills = [paint('#111111')]
    const lockedGroup = node('group', 200, 0, 80, 60)
    lockedGroup.locked = true
    const childOfLocked = node('rectangle', 0, 0, 40, 40)
    childOfLocked.fills = [paint('#222222')]
    lockedGroup.children = [childOfLocked.id]
    doc.nodes[source.id] = source
    doc.nodes[lockedRect.id] = lockedRect
    doc.nodes[lockedGroup.id] = lockedGroup
    doc.nodes[childOfLocked.id] = childOfLocked
    doc.pages[0].children.push(source.id, lockedRect.id, lockedGroup.id)

    const packet = readProperties(copyProperties(doc, source.id, 'all'))
    const ed = trackEditor(doc)
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII='

    for (const target of [lockedRect, childOfLocked, libChild, internalRect, auxRect]) {
      const beforeFill = ed.state.doc.nodes[target.id].fills[0]?.color
      expect(ed.change('粘贴属性', d => pasteProperties(d, [target.id], packet)).status).toBe('rejected')
      expect(ed.change('选择性粘贴', d => pasteSelectiveProperties(d, [target.id], packet, 'fills-replace')).status).toBe('rejected')
      expect(ed.change('粘贴图片填充', d => pasteImageAsFill(d, [target.id], tinyPng)).status).toBe('rejected')
      expect(ed.state.doc.nodes[target.id].fills[0]?.color).toBe(beforeFill)
    }
  })

  test('pasteSelectiveProperties("position") skips/rejects Auto Layout flow children without drifting animation keyframes, while allowing absolute children', () => {
    const doc = blank('AL Position Keyframes')
    doc.schemaVersion = 44
    const src = node('rectangle', 200, 150, 40, 40)
    const frame = node('frame', 0, 0, 200, 200)
    frame.layout = { ...defaultLayout(), mode: 'vertical', padding: [16, 16, 16, 16], gap: 8 }
    const flowChild = node('rectangle', 16, 16, 50, 30)
    const absChild = node('rectangle', 10, 10, 30, 30)
    absChild.sizing = { ...defaultSizing(), absolute: true }
    frame.children = [flowChild.id, absChild.id]
    doc.nodes[src.id] = src
    doc.nodes[frame.id] = frame
    doc.nodes[flowChild.id] = flowChild
    doc.nodes[absChild.id] = absChild
    doc.pages[0].children.push(src.id, frame.id)
    const clip = createClip(doc, doc.pages[0].id, [flowChild.id], false)
    flowChild.transform = [1, 0, 0, 1, 0, 0]
    recordKeyframe(doc, clip, [flowChild.id], 0, { kind: 'linear' }, false)
    flowChild.transform = [1, 0, 0, 1, 0, 20]
    recordKeyframe(doc, clip, [flowChild.id], 500, { kind: 'linear' }, false)
    flowChild.transform = [1, 0, 0, 1, 0, 0]
    recordKeyframe(doc, clip, [flowChild.id], 1000, { kind: 'linear' }, false)
    flowChild.transform = [1, 0, 0, 1, 16, 16]
    doc.animations = [clip]

    const packet = readProperties(copyProperties(doc, src.id, 'all'))
    const ed = trackEditor(doc)
    const res = ed.change('粘贴位置', d => pasteSelectiveProperties(d, [flowChild.id], packet, 'position'))
    expect(res.status).toBe('rejected')
    expect(ed.state.doc.nodes[flowChild.id].transform.slice(4)).toEqual([16, 16])
    const track = ed.state.doc.animations?.[0].tracks.find(t => t.nodeId === flowChild.id)
    const kfs = track?.keyframes.map(k => ({
      t: k.timeMs,
      tx: k.value.transform?.[4],
      ty: k.value.transform?.[5],
    }))
    expect(kfs).toEqual([
      { t: 0, tx: 0, ty: 0 },
      { t: 500, tx: 0, ty: 20 },
      { t: 1000, tx: 0, ty: 0 },
    ])

    // Absolute-positioned child inside the same auto-layout frame CAN receive pasted position.
    const absRes = ed.change('粘贴位置', d => pasteSelectiveProperties(d, [absChild.id], packet, 'position'))
    expect(absRes.status).toBe('committed')
    expect(ed.state.doc.nodes[absChild.id].transform.slice(4)).toEqual([200, 150])
  })

  test('pasteSelectiveProperties("layout") forbids writing auto-layout into componentSet and instanceOrigin', () => {
    const doc = blank('ComponentSet Layout Guard')
    doc.schemaVersion = 44
    const src = node('frame', 0, 0, 120, 80)
    src.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const cset = node('frame', 200, 0, 240, 120)
    cset.componentSet = true
    const variant = node('frame', 10, 10, 80, 60)
    variant.component = { variants: { State: 'Default' }, properties: {} }
    const variantChild = node('frame', 5, 5, 40, 40)
    variant.children = [variantChild.id]
    cset.children = [variant.id]
    const plainFrame = node('frame', 500, 0, 100, 100)
    doc.nodes[src.id] = src
    doc.nodes[cset.id] = cset
    doc.nodes[variant.id] = variant
    doc.nodes[variantChild.id] = variantChild
    doc.nodes[plainFrame.id] = plainFrame
    doc.pages[0].children.push(src.id, cset.id, plainFrame.id)

    const ed = trackEditor(doc)
    const instId = ed.insertComponent(variant.id)
    const generatedChild = Object.values(ed.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId)
    expect(generatedChild).toBeDefined()

    const packet = readProperties(copyProperties(ed.state.doc, src.id, 'all'))
    expect(ed.change('粘贴布局', d => pasteSelectiveProperties(d, [cset.id], packet, 'layout')).status).toBe('rejected')
    expect(ed.state.doc.nodes[cset.id].layout).toBeUndefined()

    if (generatedChild) {
      expect(ed.change('粘贴布局', d => pasteSelectiveProperties(d, [generatedChild.id], packet, 'layout')).status).toBe('rejected')
      expect(ed.state.doc.nodes[generatedChild.id].layout).toBeUndefined()
    }

    // Ordinary frame still accepts pasted auto-layout cleanly.
    expect(ed.change('粘贴布局', d => pasteSelectiveProperties(d, [plainFrame.id], packet, 'layout')).status).toBe('committed')
    expect(ed.state.doc.nodes[plainFrame.id].layout?.mode).toBe('horizontal')
  })

  test('copyProperties and pasteProperties preserve exportSettings options (DISPLAY_P3, svgIncludeId, svgOutlineText)', () => {
    const doc = blank('Export Options Clipboard')
    doc.schemaVersion = 44
    const src = node('rectangle', 0, 0, 100, 80)
    src.exportSettings = [{ id: uid(), format: 'svg', scale: 1, suffix: '' }]
    const dst = node('rectangle', 120, 0, 100, 80)
    doc.nodes[src.id] = src
    doc.nodes[dst.id] = dst
    doc.pages[0].children.push(src.id, dst.id)
    setLayerExportOptions(doc, src, 0, {
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
      svgOutlineText: false,
    })

    const encoded = copyProperties(doc, src.id, 'all')
    const packet = readProperties(encoded)
    const ed = trackEditor(doc)
    const res = ed.change('粘贴属性', d => pasteProperties(d, [dst.id], packet))
    expect(res.status).toBe('committed')
    const pasted = ed.state.doc.nodes[dst.id]
    expect(pasted.exportSettings).toHaveLength(1)
    const opts = readLayerExportOptions(ed.state.doc, pasted, 0)
    expect(opts.colorProfile).toBe('DISPLAY_P3')
    expect(opts.svgIncludeId).toBe(true)
    expect(opts.svgOutlineText).toBe(false)
  })
})

// ============================================================================
// Issue #7440: Sketch plugin API style bridge corners, borders/borderOptions, text.style
// ============================================================================
describe('Issue #7440: Sketch plugin API style bridge corners, borders/borderOptions & text.style symmetry', () => {
  test('reads/writes corners.style (Angled/InsideSquare/InsideArc/Rounded/Smooth), borders.position & borderOptions, and text.style / SharedStyle symmetry', async () => {
    const doc = blank('Sketch Style Bridge')
    doc.schemaVersion = 44
    const sys = (doc.designSystem = emptySystem())
    sys.styles['shared-txt'] = {
      kind: 'text',
      name: 'Heading',
      value: {
        ...defaultTextStyle(),
        weight: 700,
        lineHeight: 1.8,
        paragraphSpacing: 20,
        verticalAlign: 'center',
      },
    }

    const angledRect = node('rectangle', 0, 0, 120, 80)
    angledRect.name = 'AngledRect'
    angledRect.radii = [12, 12, 12, 12]
    angledRect.cornerStyle = 'angled'
    angledRect.strokes = [{
      ...stroke('#112233'),
      width: 3,
      align: 'inside',
      cap: 'round',
      join: 'bevel',
      dash: '6,3',
      startMarker: 'arrow',
      endMarker: 'triangle',
    }]

    const txt = node('text', 0, 120, 200, 60)
    txt.name = 'Title'
    txt.text = 'Hello Sketch'
    txt.fontSize = 20
    txt.textStyle = {
      ...defaultTextStyle(),
      weight: 700,
      lineHeight: 1.4,
      lineHeightPixels: 28,
      paragraphSpacing: 14,
      verticalAlign: 'center',
    }

    const txtFromShared = node('text', 0, 200, 200, 60)
    txtFromShared.name = 'TargetText'
    txtFromShared.text = 'Copy Shared'
    txtFromShared.fontSize = 24

    doc.nodes[angledRect.id] = angledRect
    doc.nodes[txt.id] = txt
    doc.nodes[txtFromShared.id] = txtFromShared
    doc.pages[0].children.push(angledRect.id, txt.id, txtFromShared.id)

    const ed = trackEditor(doc)
    const beforeBin = encodeDocumentBinary(ed.authoredDocument)

    const notices = await runSketchScript(ed, `
      const doc = sketch.getSelectedDocument()
      const rect = doc.getLayerWithID(${JSON.stringify(angledRect.id)})
      const txt = doc.getLayerWithID(${JSON.stringify(txt.id)})
      const dst = doc.getLayerWithID(${JSON.stringify(txtFromShared.id)})
      const shared = doc.sharedTextStyles[0]

      const readBefore = {
        cornerStyle: rect.style.corners.style,
        borderPos: rect.style.borders[0].position,
        borderOptions: {
          lineCapStyle: rect.style.borderOptions.lineCapStyle,
          lineJoinStyle: rect.style.borderOptions.lineJoinStyle,
          dashPattern: rect.style.borderOptions.dashPattern,
          startArrowhead: rect.style.borderOptions.startArrowhead,
          endArrowhead: rect.style.borderOptions.endArrowhead,
        },
        textWeight: txt.style.fontWeight,
        textWeightType: typeof txt.style.fontWeight,
        sharedWeight: shared.style.fontWeight,
        sharedWeightType: typeof shared.style.fontWeight,
        textLineHeight: txt.style.lineHeight,
        textParagraphSpacing: txt.style.paragraphSpacing,
        textVerticalAlign: txt.style.verticalAlignment,
      }

      // 1. Cycle through InsideSquare -> InsideArc -> Angled -> Rounded
      rect.style.corners.style = 'InsideSquare'
      const afterInsideSquare = rect.style.corners.style
      rect.style.corners.style = 'InsideArc'
      const afterInsideArc = rect.style.corners.style
      rect.style.corners.style = 'Angled'
      const afterAngled = rect.style.corners.style
      rect.style.corners.style = 'Rounded'
      const afterRounded = rect.style.corners.style

      // 2. Write borders with position + borderOptions
      rect.style.borders = [{ color: '#ff0000ff', thickness: 4, position: 'Outside' }]
      const borderPosAfterArray = rect.style.borders[0].position
      rect.style.borderOptions = {
        lineCapStyle: 'Projecting',
        lineJoinStyle: 'Miter',
        dashPattern: [8, 2],
        startArrowhead: 'FilledCircle',
        endArrowhead: 'OpenSquare',
      }
      const borderOptionsAfter = {
        lineCapStyle: rect.style.borderOptions.lineCapStyle,
        lineJoinStyle: rect.style.borderOptions.lineJoinStyle,
        dashPattern: rect.style.borderOptions.dashPattern,
        startArrowhead: rect.style.borderOptions.startArrowhead,
        endArrowhead: rect.style.borderOptions.endArrowhead,
      }

      // 3. Write text.style fields + copy sharedTextStyle.style
      txt.style.fontWeight = 900
      txt.style.lineHeight = 40
      txt.style.paragraphSpacing = 32
      txt.style.verticalAlignment = 'bottom'
      txt.style.textUnderline = 'single'
      txt.style.textStrikethrough = 'single'
      const textAfter = {
        fontWeight: txt.style.fontWeight,
        lineHeight: txt.style.lineHeight,
        paragraphSpacing: txt.style.paragraphSpacing,
        verticalAlignment: txt.style.verticalAlignment,
        textUnderline: txt.style.textUnderline,
        textStrikethrough: txt.style.textStrikethrough,
      }

      dst.style = shared.style
      const dstAfter = {
        fontWeight: dst.style.fontWeight,
        paragraphSpacing: dst.style.paragraphSpacing,
        verticalAlignment: dst.style.verticalAlignment,
      }

      console.log(JSON.stringify({
        cornerStyle: readBefore.cornerStyle,
        borderPos: readBefore.borderPos,
        borderOptions: readBefore.borderOptions,
      }))
      console.log(JSON.stringify({
        textWeight: readBefore.textWeight,
        textWeightType: readBefore.textWeightType,
        sharedWeight: readBefore.sharedWeight,
        sharedWeightType: readBefore.sharedWeightType,
        textLineHeight: readBefore.textLineHeight,
        textParagraphSpacing: readBefore.textParagraphSpacing,
        textVerticalAlign: readBefore.textVerticalAlign,
      }))
      console.log(JSON.stringify({
        afterInsideSquare,
        afterInsideArc,
        afterAngled,
        afterRounded,
        borderPosAfterArray,
      }))
      console.log(JSON.stringify(borderOptionsAfter))
      console.log(JSON.stringify({ textAfter, dstAfter }))
    `)

    const beforeShape = JSON.parse(notices[0])
    const beforeText = JSON.parse(notices[1])
    const cornersAndPos = JSON.parse(notices[2])
    const borderOptionsAfter = JSON.parse(notices[3])
    const textResults = JSON.parse(notices[4])

    expect(beforeShape).toEqual({
      cornerStyle: 'Angled',
      borderPos: 'Inside',
      borderOptions: {
        lineCapStyle: 'Round',
        lineJoinStyle: 'Bevel',
        dashPattern: [6, 3],
        startArrowhead: 'OpenArrow',
        endArrowhead: 'FilledArrow',
      },
    })
    expect(beforeText).toEqual({
      textWeight: 700,
      textWeightType: 'number',
      sharedWeight: 700,
      sharedWeightType: 'number',
      textLineHeight: 28,
      textParagraphSpacing: 14,
      textVerticalAlign: 'center',
    })
    expect(cornersAndPos).toEqual({
      afterInsideSquare: 'InsideSquare',
      afterInsideArc: 'InsideArc',
      afterAngled: 'Angled',
      afterRounded: 'Rounded',
      borderPosAfterArray: 'Outside',
    })
    expect(borderOptionsAfter).toEqual({
      lineCapStyle: 'Projecting',
      lineJoinStyle: 'Miter',
      dashPattern: [8, 2],
      startArrowhead: 'FilledCircle',
      endArrowhead: 'OpenSquare',
    })
    expect(textResults.textAfter).toEqual({
      fontWeight: 900,
      lineHeight: 40,
      paragraphSpacing: 32,
      verticalAlignment: 'bottom',
      textUnderline: 'single',
      textStrikethrough: 'single',
    })
    expect(textResults.dstAfter).toEqual({
      fontWeight: 700,
      paragraphSpacing: 20,
      verticalAlignment: 'center',
    })

    // Verify authored document persistence & FD binary round-trip
    const liveRect = ed.authoredDocument.nodes[angledRect.id]
    expect(liveRect.cornerStyle).toBeUndefined()
    expect(liveRect.smoothing).toBe(0)
    expect(liveRect.strokes[0]).toMatchObject({
      width: 4,
      align: 'outside',
      cap: 'square',
      join: 'miter',
      dash: '8,2',
      startMarker: 'circle',
      endMarker: 'open-square',
    })
    const liveTxt = ed.authoredDocument.nodes[txt.id]
    expect(liveTxt.textStyle).toMatchObject({
      weight: 900,
      lineHeightPixels: 40,
      paragraphSpacing: 32,
      verticalAlign: 'bottom',
    })
    expect(liveTxt.textRuns?.some(r => r.underline)).toBe(true)
    expect(liveTxt.textRuns?.some(r => r.strikethrough)).toBe(true)
    const liveDst = ed.authoredDocument.nodes[txtFromShared.id]
    expect(liveDst.textStyle).toMatchObject({
      weight: 700,
      lineHeight: 1.8,
      paragraphSpacing: 20,
      verticalAlign: 'center',
    })
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)))
    expect(reopened.nodes[txt.id].textStyle?.weight).toBe(900)
    expect(reopened.nodes[angledRect.id].strokes[0].align).toBe('outside')

    // Single undo reverts cleanly.
    ed.undo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeBin)
  })
})

// ============================================================================
// Issue #7439: Figma plugin API layoutGrid variable bindings
// ============================================================================
describe('Issue #7439: Figma plugin layoutGrid variable bindings & count field', () => {
  test('supports count binding, writes real node.bindings evaluated by Rust WASM kernelLayout, reads Inspector bindings, and shrinks grids without crashing', async () => {
    const doc = blank('Layout Grid Bindings')
    doc.schemaVersion = 44
    const sys = (doc.designSystem = emptySystem())
    sys.collections['col-grid'] = { name: 'Grid Tokens', modes: ['Desktop', 'Mobile'], defaultMode: 'Desktop' }
    sys.activeModes['col-grid'] = 'Desktop'
    sys.variables['var-gutter'] = {
      name: 'gutter',
      kind: 'number',
      collection: 'col-grid',
      values: { Desktop: 24, Mobile: 8 },
    }
    sys.variables['var-count'] = {
      name: 'columns',
      kind: 'number',
      collection: 'col-grid',
      values: { Desktop: 12, Mobile: 4 },
    }

    // Inspector-bound frame with 2 bound grids
    const inspectorFrame = node('frame', 0, 0, 400, 300)
    inspectorFrame.name = 'InspectorBound'
    inspectorFrame.layoutGrids = [
      { ...defaultLayoutGrid(), axis: 'column', count: 12, gutter: 24, margin: 16 },
      { ...defaultLayoutGrid(), axis: 'row', count: 6, gutter: 24, margin: 0 },
    ]
    inspectorFrame.bindings = {
      'layoutGrids.0.gutterSize': 'var-gutter',
      'layoutGrids.1.gutterSize': 'var-gutter',
    }
    inspectorFrame.variableModes = { 'col-grid': 'Mobile' }

    // Plugin-bound target frame
    const pluginFrame = node('frame', 440, 0, 400, 300)
    pluginFrame.name = 'PluginBound'
    pluginFrame.variableModes = { 'col-grid': 'Mobile' }

    doc.nodes[inspectorFrame.id] = inspectorFrame
    doc.nodes[pluginFrame.id] = pluginFrame
    doc.pages[0].children.push(inspectorFrame.id, pluginFrame.id)

    const ed = trackEditor(doc)

    // 1. Read inspector-bound grid from plugin AND bind count + gutterSize on pluginFrame AND shrink inspectorFrame 2 -> 1!
    const res = await runFigmaScript(ed, `
      const insp = figma.getNodeById(${JSON.stringify(inspectorFrame.id)})
      const plug = figma.getNodeById(${JSON.stringify(pluginFrame.id)})
      const vGutter = figma.variables.getVariableById('var-gutter')
      const vCount = figma.variables.getVariableById('var-count')

      const inspGrid0BoundBefore = insp.layoutGrids[0].boundVariables
      const inspGrid1BoundBefore = insp.layoutGrids[1].boundVariables

      // Shrink inspectorFrame from 2 bound grids to 1 bound grid (must unbind layoutGrids.1.* before update!)
      insp.layoutGrids = [insp.layoutGrids[0]]

      // Bind BOTH gutterSize AND official count field on pluginFrame
      let grid = { pattern: 'COLUMNS', alignment: 'STRETCH', count: 12, gutterSize: 24, offset: 16, visible: true }
      grid = figma.variables.setBoundVariableForLayoutGrid(grid, 'gutterSize', vGutter)
      grid = figma.variables.setBoundVariableForLayoutGrid(grid, 'count', vCount)
      plug.layoutGrids = [grid]

      // Invalid count variable range rejects cleanly without poisoning earlier writes
      const badVar = figma.variables.createVariable('badCount', 'col-grid', 'FLOAT')
      badVar.setValueForMode('Desktop', 99)
      let badCountErr = ''
      try {
        figma.variables.setBoundVariableForLayoutGrid(grid, 'count', badVar)
      } catch (e) {
        badCountErr = String(e)
      }

      figma.closePlugin(JSON.stringify({
        inspGrid0BoundBefore,
        inspGrid1BoundBefore,
        inspLenAfter: insp.layoutGrids.length,
        plugBoundAfter: plug.layoutGrids[0].boundVariables,
        badCountErr,
      }))
    `)

    expect(res.inspGrid0BoundBefore).toEqual({ gutterSize: { type: 'VARIABLE_ALIAS', id: 'var-gutter' } })
    expect(res.inspGrid1BoundBefore).toEqual({ gutterSize: { type: 'VARIABLE_ALIAS', id: 'var-gutter' } })
    expect(res.inspLenAfter).toBe(1)
    expect(res.plugBoundAfter).toEqual({
      gutterSize: { type: 'VARIABLE_ALIAS', id: 'var-gutter' },
      count: { type: 'VARIABLE_ALIAS', id: 'var-count' },
    })
    expect(res.badCountErr).toContain('invalid_value')

    // Real node.bindings written; dead pluginStore.layoutGridBindings stays empty!
    expect(ed.authoredDocument.nodes[pluginFrame.id].bindings).toEqual({
      'layoutGrids.0.gutterSize': 'var-gutter',
      'layoutGrids.0.count': 'var-count',
    })
    expect(ed.authoredDocument.nodes[inspectorFrame.id].bindings).toEqual({
      'layoutGrids.0.gutterSize': 'var-gutter',
    })
    expect(readPluginData(ed.authoredDocument).layoutGridBindings).toBeUndefined()

    // Real Rust WASM kernelLayout resolves Mobile mode (gutter=8, count=4) on pluginFrame identically to inspectorFrame!
    const resolved = kernelLayout(ed.authoredDocument)
    expect(resolved.nodes[pluginFrame.id].layoutGrids?.[0].gutter).toBe(8)
    expect(resolved.nodes[pluginFrame.id].layoutGrids?.[0].count).toBe(4)
    expect(resolved.nodes[inspectorFrame.id].layoutGrids?.[0].gutter).toBe(8)

    // Undo restores both inspector grids & bindings cleanly.
    ed.undo()
    expect(ed.authoredDocument.nodes[inspectorFrame.id].layoutGrids).toHaveLength(2)
    expect(ed.authoredDocument.nodes[inspectorFrame.id].bindings).toEqual({
      'layoutGrids.0.gutterSize': 'var-gutter',
      'layoutGrids.1.gutterSize': 'var-gutter',
    })
  })
})

// ============================================================================
// Issue #7437: Text list options validation deadlock & inline Enter crash
// ============================================================================
describe('Issue #7437: Sketch list options shortcuts, TextStylePanel, start number sync & TextEditor Enter exit', () => {
  function makeOrderedSketchListDoc() {
    const doc = blank('Sketch List Options')
    doc.schemaVersion = 44
    const ord = node('text', 20, 20, 260, 120)
    ord.name = 'Ordered'
    ord.text = 'Alpha\nBeta\n'
    ord.fontSize = 18
    ord.textStyle = {
      ...defaultTextStyle(),
      list: 'ordered',
      listStart: 5,
      listNumberStyle: 'roman-upper',
      listPrefix: '(',
      listSuffix: ')',
    }
    const bul = node('text', 20, 180, 260, 80)
    bul.name = 'Bullet'
    bul.text = 'One\nTwo'
    bul.fontSize = 18
    bul.textStyle = {
      ...defaultTextStyle(),
      list: 'bullet',
      listBullet: '▸',
      listPrefix: '[',
      listSuffix: ']',
    }
    doc.nodes[ord.id] = ord
    doc.nodes[bul.id] = bul
    doc.pages[0].children.push(ord.id, bul.id)
    return { doc, ord, bul }
  }

  test('shortcuts, applyWholeTextStyle, and exitListOnEmptyParagraph prune incompatible Sketch list options cleanly', () => {
    const { doc, ord, bul } = makeOrderedSketchListDoc()
    const ed = trackEditor(doc)

    // 1. Toggle off ordered list with shortcut -> succeeds & clears Sketch ordered options
    ed.select([ord.id])
    expect(applyFigmaTextShortcut(ed, 'text-numbered-list')).toBe(true)
    expect(ed.state.doc.nodes[ord.id].textStyle?.list).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listStart).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listNumberStyle).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listPrefix).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listSuffix).toBeUndefined()
    expect(() => validateDocument(ed.state.doc)).not.toThrow()

    // 2. Undo & switch ordered -> bullet via shortcut -> clears listStart/listNumberStyle while keeping prefix/suffix valid
    ed.undo()
    expect(applyFigmaTextShortcut(ed, 'text-bullet-list')).toBe(true)
    expect(ed.state.doc.nodes[ord.id].textStyle?.list).toBe('bullet')
    expect(ed.state.doc.nodes[ord.id].textStyle?.listStart).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listNumberStyle).toBeUndefined()
    expect(() => validateDocument(ed.state.doc)).not.toThrow()

    // 3. Undo & clear via text-list-none
    ed.undo()
    expect(applyFigmaTextShortcut(ed, 'text-list-none')).toBe(true)
    expect(ed.state.doc.nodes[ord.id].textStyle?.list).toBeUndefined()

    // 4. Bullet with custom listBullet -> toggle off & switch to ordered
    ed.select([bul.id])
    expect(applyFigmaTextShortcut(ed, 'text-bullet-list')).toBe(true)
    expect(ed.state.doc.nodes[bul.id].textStyle?.listBullet).toBeUndefined()
    ed.undo()
    expect(applyFigmaTextShortcut(ed, 'text-numbered-list')).toBe(true)
    expect(ed.state.doc.nodes[bul.id].textStyle?.list).toBe('ordered')
    expect(ed.state.doc.nodes[bul.id].textStyle?.listBullet).toBeUndefined()

    // 5. Direct applyWholeTextStyle to undefined and checklist succeeds
    ed.undo()
    ed.undo()
    expect(ed.change('切清单', d => applyWholeTextStyle(d.nodes[ord.id], { list: 'checklist' })).status).toBe('committed')
    expect(ed.state.doc.nodes[ord.id].textStyle?.list).toBe('checklist')
    expect(ed.state.doc.nodes[ord.id].textStyle?.listPrefix).toBeUndefined()
    expect(ed.change('清列表', d => applyWholeTextStyle(d.nodes[bul.id], { list: undefined })).status).toBe('committed')
    expect(ed.state.doc.nodes[bul.id].textStyle?.list).toBeUndefined()

    // 6. exitListOnEmptyParagraph on empty 3rd line passes validateDocument and Rust WASM kernelTextLayout
    const { doc: doc2, ord: ord2 } = makeOrderedSketchListDoc()
    const exited = exitListOnEmptyParagraph(ord2, ord2.text.length)
    expect(exited).toBe(true)
    expect(ord2.textStyle?.list).toBeUndefined()
    expect(ord2.textStyle?.listStart).toBeUndefined()
    expect(ord2.textStyle?.listNumberStyle).toBeUndefined()
    expect(ord2.textStyle?.listPrefix).toBeUndefined()
    expect(ord2.textStyle?.listSuffix).toBeUndefined()
    expect(() => validateDocument(doc2)).not.toThrow()
    expect(() => kernelTextLayout(ord2)).not.toThrow()
  })

  test('TextStylePanel shows listStart as Start Number, syncs reset to 1, switches list types without error, and TextEditor Enter exits empty line cleanly', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { doc, ord } = makeOrderedSketchListDoc()
    const ed = trackEditor(doc)
    ed.select([ord.id])

    const container = await mountComponent(
      <PendingEditContext.Provider value={ed}>
        <TextStylePanel editor={ed} node={ed.state.doc.nodes[ord.id]} ids={[ord.id]} />
      </PendingEditContext.Provider>,
    )

    // Start number reflects listStart=5 (not 1!)
    const startInput = container.querySelector<HTMLInputElement>('input[aria-label="起始编号"]')
    expect(startInput).not.toBeNull()
    expect(startInput?.value).toBe('5')

    // Changing Start Number to 1 clears BOTH listStartOffset and listStart
    await act(async () => {
      if (!startInput) return
      startInput.focus()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(startInput, '1')
      startInput.dispatchEvent(new Event('input', { bubbles: true }))
      startInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(ed.state.doc.nodes[ord.id].textStyle?.listStart).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listStartOffset).toBeUndefined()

    // Undo back to listStart=5 with roman-upper & prefix/suffix, then switch list type to None in Inspector
    await act(async () => {
      ed.undo()
      root?.render(
        <PendingEditContext.Provider value={ed}>
          <TextStylePanel editor={ed} node={ed.state.doc.nodes[ord.id]} ids={[ord.id]} />
        </PendingEditContext.Provider>,
      )
    })
    const listTrigger = container.querySelector<HTMLButtonElement>('[data-testid="data-layer-list-type"]')
    expect(listTrigger).not.toBeNull()
    await act(async () => { listTrigger?.click() })
    const noneOption = [...document.body.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
      .find(opt => opt.dataset.value === '')
    expect(noneOption).toBeDefined()
    await act(async () => { noneOption?.click() })
    expect(ed.state.doc.nodes[ord.id].textStyle?.list).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listStart).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listPrefix).toBeUndefined()
    expect(() => validateDocument(ed.state.doc)).not.toThrow()

    // Inline TextEditor: Enter on empty 3rd line exits list cleanly with ZERO crash
    await act(async () => {
      ed.undo()
      root?.render(
        <PendingEditContext.Provider value={ed}>
          <CanvasTextEditor
            editor={ed}
            document={ed.state.doc}
            node={ed.state.doc.nodes[ord.id]}
            matrix={[1, 0, 0, 1, 20, 20]}
            viewport={{ width: 800, height: 600 }}
            onPreview={() => {}}
            onClose={() => {}}
          />
        </PendingEditContext.Provider>,
      )
    })
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea).not.toBeNull()
    await act(async () => {
      if (!textarea) return
      textarea.focus()
      textarea.setSelectionRange(ord.text.length, ord.text.length)
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    // Finish editing (Escape) commits cleanly with zero validation error
    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listStart).toBeUndefined()
    expect(ed.state.doc.nodes[ord.id].textStyle?.listPrefix).toBeUndefined()
  })
})

// ============================================================================
// Issue #7435: Figma Zoom Menu Outlines Submenu / Flyout
// ============================================================================
describe('Issue #7435: Figma Zoom Menu Outlines flyout submenu and keyboard navigation', () => {
  test('renders Outlines as a submenu flyout with all three toggles side-by-side and ArrowRight/ArrowLeft keyboard navigation', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const ed = trackEditor(blank('Figma Outlines Flyout'))
    const container = await mountComponent(
      <ViewControls editor={ed} size={{ width: 1280, height: 820 }} fit={() => {}} />,
    )

    const details = container.querySelector<HTMLDetailsElement>('details.view-menu')
    expect(details).not.toBeNull()
    await act(async () => {
      if (details) {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      }
    })

    // Outlines is NOT an inline <details>; it's a flyout trigger with aria-haspopup="menu"
    expect(container.querySelector('details.view-outline-options')).toBeNull()
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="view-outline-trigger"]')
    expect(trigger).not.toBeNull()
    expect(trigger?.getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-testid="view-outline-submenu"]')).toBeNull()

    // ArrowRight opens the submenu and focuses the first option
    await act(async () => {
      trigger?.focus()
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    const submenu = container.querySelector<HTMLElement>('[data-testid="view-outline-submenu"]')
    expect(submenu).not.toBeNull()
    expect(submenu?.getAttribute('role')).toBe('menu')

    // All three toggles are rendered simultaneously in the flyout submenu
    const showBtn = submenu?.querySelector<HTMLButtonElement>('[data-testid="view-outline-show"]')
    const hiddenBtn = submenu?.querySelector<HTMLButtonElement>('[data-testid="view-outline-hidden"]')
    const boundsBtn = submenu?.querySelector<HTMLButtonElement>('[data-testid="view-outline-bounds"]')
    expect(showBtn?.getAttribute('role')).toBe('menuitemcheckbox')
    expect(hiddenBtn?.getAttribute('role')).toBe('menuitemcheckbox')
    expect(boundsBtn?.getAttribute('role')).toBe('menuitemcheckbox')
    expect(document.activeElement).toBe(showBtn)

    // Toggle all three options
    await act(async () => { showBtn?.click() })
    expect(ed.state.outlines).toBe(true)
    await act(async () => { hiddenBtn?.click() })
    expect(ed.state.outlineHiddenLayers).toBe(false)
    await act(async () => { boundsBtn?.click() })
    expect(ed.state.outlineObjectBounds).toBe(true)

    // ArrowDown cycles inside submenu; ArrowLeft closes submenu and returns focus to Outlines trigger while parent menu stays open
    await act(async () => {
      showBtn?.focus()
      showBtn?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(hiddenBtn)
    await act(async () => {
      hiddenBtn?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('[data-testid="view-outline-submenu"]')).toBeNull()
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect(details?.open).toBe(true)
  })
})

// ============================================================================
// Issue #7434: Sketch Assets View empty state "Go to Canvas"
// ============================================================================
describe('Issue #7434: Sketch Assets view Components empty state provides "Go to Canvas"', () => {
  test('shows centered empty state with Go to Canvas button when no components exist, hides it for search empty state, and invokes onReturnToCanvas', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('No Components Doc')
    const rect = node('rectangle', 20, 20, 100, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const ed = trackEditor(doc)
    const onReturnToCanvas = vi.fn()
    const searchRef = createRef<HTMLInputElement>()

    const container = await mountComponent(
      <SketchComponentsView
        document={ed.authoredDocument}
        editor={ed}
        category="symbols"
        onCategory={() => {}}
        searchField={searchRef}
        onInsert={() => {}}
        onReturnToCanvas={onReturnToCanvas}
      />,
    )

    const emptyBox = container.querySelector('[data-testid="sketch-asset-empty"]')
    expect(emptyBox).not.toBeNull()
    const goToCanvas = container.querySelector<HTMLButtonElement>('[data-testid="sketch-assets-go-to-canvas"]')
    expect(goToCanvas).not.toBeNull()
    expect(goToCanvas?.textContent).toBe('转到画布')

    await act(async () => { goToCanvas?.click() })
    expect(onReturnToCanvas).toHaveBeenCalledTimes(1)

    // English locale shows "Go to Canvas"
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    expect(container.querySelector('[data-testid="sketch-assets-go-to-canvas"]')?.textContent).toBe('Go to Canvas')

    // Searching with no matches uses search empty state without Go to Canvas button
    const searchInput = container.querySelector<HTMLInputElement>('input.sketch-component-search')
    expect(searchInput).not.toBeNull()
    await act(async () => {
      if (!searchInput) return
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(searchInput, 'nonexistent-xyz')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector('[data-testid="sketch-assets-go-to-canvas"]')).toBeNull()
    expect(container.querySelector('[data-testid="sketch-asset-empty"]')?.textContent).toContain('No matching components')
  })
})

// ============================================================================
// Issue #7433: Sketch Toolbar Zoom Dropdown
// ============================================================================
describe('Issue #7433: Sketch toolbar zoom dropdown has Zoom tool (Z) at top and only zoom actions', () => {
  test('renders Zoom (Z) first followed by official Sketch zoom actions and excludes canvas view settings', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Toolbar Zoom')
    const rect = node('rectangle', 40, 40, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const ed = trackEditor(doc)
    ed.select([rect.id])
    const fitSpy = vi.fn()

    const container = await mountComponent(
      <div className="sketch-window-zoom">
        <ViewControls editor={ed} size={{ width: 1280, height: 820 }} fit={fitSpy} compact />
      </div>,
    )

    const details = container.querySelector<HTMLDetailsElement>('details.view-menu')
    expect(details).not.toBeNull()
    await act(async () => {
      if (details) {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      }
    })

    const body = document.querySelector<HTMLElement>('[data-testid="view-menu-body"]')
    expect(body?.dataset.sketchZoomMenu).toBe('true')
    const buttons = [...(body?.querySelectorAll<HTMLButtonElement>(':scope > button') ?? [])]
    expect(buttons.map(b => b.dataset.testid)).toEqual([
      'sketch-zoom-tool',
      'sketch-zoom-in',
      'sketch-zoom-out',
      'sketch-zoom-actual',
      'sketch-zoom-canvas',
      'sketch-zoom-selection',
      'sketch-zoom-frame',
      'sketch-zoom-center',
    ])

    // Top item is Zoom (Z) and activates zoom tool
    const zoomToolBtn = buttons[0]
    expect(zoomToolBtn.textContent).toContain('缩放')
    expect(zoomToolBtn.querySelector('kbd')?.textContent).toBe('Z')
    await act(async () => { zoomToolBtn.click() })
    expect(ed.state.tool).toBe('zoom')

    // Reopen menu to verify remaining controls and labels
    await act(async () => {
      if (details) {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      }
    })
    const openBody = document.querySelector<HTMLElement>('[data-testid="view-menu-body"]')
    // No canvas view settings mixed in (no checkboxes, no AppSelect, no outlines, no grid/layout/comments/prototyping)
    expect(openBody?.querySelectorAll('input[type="checkbox"]').length).toBe(0)
    expect(openBody?.querySelector('[data-testid="view-toggle-minimap"]')).toBeNull()
    expect(openBody?.querySelector('[data-testid="view-outline-options"]')).toBeNull()
    expect(openBody?.textContent).not.toContain('显示网格')
    expect(openBody?.textContent).not.toContain('显示原型')
    expect(openBody?.textContent).not.toContain('显示评论')
    expect(openBody?.textContent).not.toContain('显示布局')

    // Selection-dependent buttons hide cleanly when selection is cleared (#8098 compact 5-item Sketch menu)
    await act(async () => { ed.select([]) })
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-zoom-selection"]')).toBeNull()
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-zoom-frame"]')).toBeNull()
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-zoom-center"]')).toBeNull()

    // English locale renders official Sketch labels
    await act(async () => { ed.select([rect.id]); interfacePreference.set({ locale: 'en' }) })
    expect(document.querySelector('[data-testid="sketch-zoom-tool"]')?.textContent).toContain('Zoom')
    expect(document.querySelector('[data-testid="sketch-zoom-actual"]')?.textContent).toContain('Actual Size')
    expect(document.querySelector('[data-testid="sketch-zoom-center"]')?.textContent).toContain('Center Selection')
  })
})
