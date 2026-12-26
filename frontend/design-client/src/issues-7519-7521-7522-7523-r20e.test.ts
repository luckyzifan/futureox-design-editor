import { afterEach, describe, expect, test } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { collectExportablePdfFrames, exportFramesToPdfBook } from './export-frames-pdf'
import {
  applyFigmaVectorOperation,
  canDeleteAndHealSelection,
  canSplitVector,
  deleteAndHealSelection,
  figmaVectorOperationTarget,
  joinFigmaVectorEndpoints,
  previewFigmaVectorOperation,
  replaceVectorPaths,
  smoothJoinSelection,
  splitVectorSelection,
} from './figma-vector-menu'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, uid, validateDocument, type DesignDocument, type Network } from './model'
import {
  addPrototypeFlow,
  defaultPrototypeNavigateTarget,
  defaultPrototypeStart,
  prototypeFlowsOnPage,
  removePrototypeFlow,
  topLevelPrototypeTargets,
  updatePrototypeFlow,
} from './prototype-flows'
import { worldGuides } from './ruler-guides'
import { canManageAssets, copyAssets, removeAssets } from './sketch-asset-actions'
import { describeAssets, editableAsset, editSwatches, renameAssets } from './sketch-assets'
import { createSketchSwatch } from './sketch-swatch'

const savedPreference = interfacePreference.getSnapshot()
afterEach(() => {
  interfacePreference.set(savedPreference)
})

function openChainNetwork(): Network {
  return {
    vertices: [
      { id: 'a1', x: 0, y: 0 },
      { id: 'a2', x: 50, y: 20 },
      { id: 'a3', x: 100, y: 0 },
      { id: 'a4', x: 150, y: 20 },
    ],
    edges: [
      { id: 'e1', from: 'a1', to: 'a2' },
      { id: 'e2', from: 'a2', to: 'a3' },
      { id: 'e3', from: 'a3', to: 'a4' },
    ],
    fillRule: 'nonzero',
  }
}

function twoSubpathNetwork(): Network {
  return {
    vertices: [
      { id: 'p1', x: 0, y: 0 },
      { id: 'p2', x: 40, y: 0 },
      { id: 'p3', x: 40, y: 40 },
      { id: 'q1', x: 80, y: 0 },
      { id: 'q2', x: 120, y: 0 },
      { id: 'q3', x: 120, y: 40 },
    ],
    edges: [
      { id: 'pe1', from: 'p1', to: 'p2' },
      { id: 'pe2', from: 'p2', to: 'p3' },
      { id: 'qe1', from: 'q1', to: 'q2' },
      { id: 'qe2', from: 'q2', to: 'q3' },
    ],
    fillRule: 'nonzero',
  }
}

function addProtectedPages(doc: DesignDocument) {
  const system = (doc.designSystem ??= emptySystem())
  const libPage = { id: uid(), name: 'External Library', background: '#ffffff', children: [] as string[] }
  const internalPage = { id: uid(), name: 'Internal Canvas', background: '#ffffff', children: [] as string[] }
  const auxPage = { id: uid(), name: 'Sketch Aux', background: '#ffffff', children: [] as string[] }
  doc.pages.push(libPage, internalPage, auxPage)
  system.libraries['ext-lib-1'] = {
    name: 'External Kit',
    version: 1,
    digest: 'digest-1',
    componentIds: [],
    nodeMap: {},
    pageId: libPage.id,
  }
  system.sketchContainers = {
    ...(system.sketchContainers ?? {}),
    figDocument: { source: 'figma', internalPages: [internalPage.id] },
    sketchAuxiliaryPages: { [auxPage.id]: 'symbols' },
  }
  return { libPage, internalPage, auxPage }
}

describe('#7519 Figma vector menu protected-page, readOnly, split repeat, and simplify bindings', () => {
  test.each(['library', 'internal', 'auxiliary'] as const)(
    'blocks all 5 vector menu operations on %s protected page without mutation',
    pageKind => {
      interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
      const doc = blank('Protected vector menu')
      doc.schemaVersion = 42
      const { libPage, internalPage, auxPage } = addProtectedPages(doc)
      const targetPage = pageKind === 'library' ? libPage : pageKind === 'internal' ? internalPage : auxPage

      const openVec = node('vector', 20, 20, 150, 40)
      openVec.network = openChainNetwork()
      const splitVec = node('vector', 20, 100, 120, 40)
      splitVec.network = twoSubpathNetwork()
      doc.nodes[openVec.id] = openVec
      doc.nodes[splitVec.id] = splitVec
      targetPage.children = [openVec.id, splitVec.id]

      const editor = new Editor(doc)
      try {
        editor.set({ page: targetPage.id })
        const before = editor.authoredDocument

        // 1. joinFigmaVectorEndpoints
        editor.select([openVec.id])
        editor.set({ tool: 'vector', editingVertex: 'a4', editingVertices: ['a1', 'a4'] })
        expect(joinFigmaVectorEndpoints(editor)).toBe(false)
        expect(editor.authoredDocument.nodes[openVec.id].network!.edges).toHaveLength(3)

        // 2. smoothJoinSelection
        editor.set({ tool: 'vector', editingVertex: 'a2', editingVertices: ['a2'] })
        expect(smoothJoinSelection(editor)).toBe(false)
        expect(editor.authoredDocument.nodes[openVec.id].network!.curveModes).toBeUndefined()

        // 3. deleteAndHealSelection
        expect(canDeleteAndHealSelection(editor)).toBe(false)
        expect(deleteAndHealSelection(editor)).toBe(false)
        expect(editor.authoredDocument.nodes[openVec.id].network!.vertices).toHaveLength(4)

        // 4. splitVectorSelection & direct replaceVectorPaths
        editor.select([splitVec.id])
        editor.set({ tool: 'select' })
        expect(canSplitVector(editor)).toBe(false)
        expect(splitVectorSelection(editor)).toBe(false)
        expect(replaceVectorPaths(editor, splitVec, [openChainNetwork(), openChainNetwork()], '拆分矢量')).toBe(false)
        expect(editor.authoredDocument.pages.find(p => p.id === targetPage.id)!.children).toHaveLength(2)

        // 5. figmaVectorOperationTarget / preview / apply (offset & simplify)
        editor.select([openVec.id])
        expect(figmaVectorOperationTarget(editor, 'offset')).toBeNull()
        expect(figmaVectorOperationTarget(editor, 'simplify')).toBeNull()
        const syntheticTarget = {
          document: editor.state.doc,
          revision: editor.state.version,
          session: editor.sessionGeneration,
          page: targetPage.id,
          selection: [openVec.id],
          id: openVec.id,
          kind: 'offset' as const,
          defaultValue: 5,
          offsetJoins: true,
        }
        expect(previewFigmaVectorOperation(syntheticTarget, 8, 'round')).toBeUndefined()
        expect(applyFigmaVectorOperation(editor, syntheticTarget, 8, 'round')).toBeUndefined()

        expect(editor.authoredDocument).toBe(before)
        expect(editor.canUndo).toBe(false)
      } finally {
        editor.dispose()
      }
    },
  )

  test('editor.readOnly rejects figmaVectorOperationTarget and all vector menu edits', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('ReadOnly vector')
    const vec = node('vector', 10, 10, 150, 40)
    vec.network = twoSubpathNetwork()
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]

    const roEditor = new Editor(doc)
    roEditor.setMutationRestriction('只读模式', 'file-readonly')
    expect(roEditor.readOnly).toBe(true)
    try {
      roEditor.select([vec.id])
      expect(figmaVectorOperationTarget(roEditor, 'simplify')).toBeNull()
      expect(figmaVectorOperationTarget(roEditor, 'offset')).toBeNull()
      expect(canSplitVector(roEditor)).toBe(false)
      expect(splitVectorSelection(roEditor)).toBe(false)
      expect(smoothJoinSelection(roEditor)).toBe(false)
      roEditor.set({ tool: 'vector', editingVertex: 'p1', editingVertices: ['p1', 'p3'] })
      expect(joinFigmaVectorEndpoints(roEditor)).toBe(false)
      expect(canDeleteAndHealSelection(roEditor)).toBe(false)
      expect(deleteAndHealSelection(roEditor)).toBe(false)
    } finally {
      roEditor.dispose()
    }
  })

  test('splitVectorSelection clears repeat transform from split pieces and undo restores repeat cleanly', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Split repeat')
    doc.schemaVersion = 15
    const vec = node('vector', 40, 40, 120, 40)
    vec.network = twoSubpathNetwork()
    vec.repeat = {
      count: 3,
      translation: { x: 20, y: 0 },
      pivot: { x: 10, y: 10 },
      rotation: 0.2,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]

    const editor = new Editor(doc)
    try {
      editor.select([vec.id])
      const before = editor.authoredDocument
      expect(splitVectorSelection(editor)).toBe(true)
      const after = editor.authoredDocument
      const children = after.pages[0].children.map(id => after.nodes[id])
      expect(children).toHaveLength(2)
      for (const piece of children) {
        expect(piece.repeat).toBeUndefined()
      }
      expect(() => validateDocument(structuredClone(after))).not.toThrow()

      editor.undo()
      expect(editor.authoredDocument).toEqual(before)
      expect(editor.authoredDocument.nodes[vec.id].repeat).toEqual(vec.repeat)
    } finally {
      editor.dispose()
    }
  })

  test('simplify clears stale bindings.width and bindings.height while preserving unrelated paint bindings', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Simplify bindings')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.tokens = { name: 'Tokens', modes: ['m'], defaultMode: 'm' }
    system.activeModes.tokens = 'm'
    system.variables['var-w'] = { name: 'W', kind: 'number', collection: 'tokens', values: { m: 150 } }
    system.variables['var-h'] = { name: 'H', kind: 'number', collection: 'tokens', values: { m: 40 } }
    system.variables['var-c'] = { name: 'Color', kind: 'color', collection: 'tokens', values: { m: '#2563eb' } }

    const vec = node('vector', 0, 0, 150, 40)
    vec.fills = [paint('#2563eb')]
    vec.network = {
      vertices: [
        { id: 'a', x: 0, y: 0 },
        { id: 'm', x: 75, y: 2 },
        { id: 'b', x: 150, y: 0 },
        { id: 'c', x: 150, y: 40 },
        { id: 'd', x: 0, y: 40 },
      ],
      edges: [
        { id: 'e1', from: 'a', to: 'm' },
        { id: 'e2', from: 'm', to: 'b' },
        { id: 'e3', from: 'b', to: 'c' },
        { id: 'e4', from: 'c', to: 'd' },
        { id: 'e5', from: 'd', to: 'a' },
      ],
      fillRule: 'nonzero',
    }
    vec.bindings = { width: 'var-w', height: 'var-h', 'fills.0.color': 'var-c' }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]

    const editor = new Editor(doc)
    try {
      editor.select([vec.id])
      const before = editor.authoredDocument
      const target = figmaVectorOperationTarget(editor, 'simplify')!
      expect(target).not.toBeNull()
      const res = applyFigmaVectorOperation(editor, target, 10)
      expect(res?.status).toBe('committed')
      expect(editor.authoredDocument.nodes[vec.id].bindings).toEqual({ 'fills.0.color': 'var-c' })
      editor.undo()
      expect(editor.authoredDocument).toEqual(before)
      expect(editor.authoredDocument.nodes[vec.id].bindings).toEqual({
        width: 'var-w',
        height: 'var-h',
        'fills.0.color': 'var-c',
      })
    } finally {
      editor.dispose()
    }
  })
})

describe('#7521 Sketch assets foreignSwatches, protected pages, readOnly, and locked/library shared-style protection', () => {
  test('blocks editing, renaming, describing, copying, and removing foreignSwatches and library-collection swatches', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Foreign swatches')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.SketchColors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    system.collections['lib-1/SketchColors'] = { name: 'Lib Colors', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.SketchColors = 'Default'
    system.activeModes['lib-1/SketchColors'] = 'Default'
    system.variables['foreign-swatch-1'] = {
      name: 'Foreign Red',
      collection: 'SketchColors',
      kind: 'color',
      values: { Default: '#ff0000' },
    }
    system.variables['foreign-swatch-wire'] = {
      name: 'Foreign Wired',
      collection: 'SketchColors',
      kind: 'color',
      values: { Default: '#0000ff' },
    }
    system.variables['lib-col-swatch'] = {
      name: 'Lib Col Swatch',
      collection: 'lib-1/SketchColors',
      kind: 'color',
      values: { Default: '#abcdef' },
    }
    system.sketchContainers = {
      foreignSwatches: [
        {
          _class: 'MSImmutableForeignSwatch',
          libraryID: 'EXT-LIB-1',
          remoteSwatchID: 'REMOTE-1',
          localSwatch: { do_objectID: 'foreign-swatch-1' },
        },
        {
          _class: 'MSImmutableForeignSwatch',
          libraryID: 'EXT-LIB-1',
          remoteSwatchID: 'REMOTE-2',
          localSwatch: { do_objectID: 'WIRE-UUID-2' },
        },
      ],
      sketchSwatchVariables: {
        'foreign-swatch-1': 'foreign-swatch-1',
        'foreign-swatch-wire': 'WIRE-UUID-2',
      },
    }

    const editor = new Editor(doc)
    try {
      const base = editor.authoredDocument
      for (const [id, name, color] of [
        ['foreign-swatch-1', 'Foreign Red', '#ff0000'],
        ['foreign-swatch-wire', 'Foreign Wired', '#0000ff'],
        ['lib-col-swatch', 'Lib Col Swatch', '#abcdef'],
      ] as const) {
        const item = { id, name, color }
        expect(editableAsset(base, 'color', id)).toBeUndefined()
        expect(canManageAssets(base, 'color', [item])).toBe(false)
        expect(editSwatches(editor, base, [item], 3, '00ff00')).toBe(false)
        expect(renameAssets(editor, base, 'color', [item], () => 'Hacked')).toBe(false)
        expect(describeAssets(editor, base, 'color', [item], 'hacked')).toBe(false)
        expect(copyAssets(editor, base, 'color', [item])).toBe(false)
        expect(removeAssets(editor, base, 'color', [item])).toBe(false)
      }
      expect(editor.authoredDocument).toBe(base)
      expect(editor.authoredDocument.designSystem?.variables['foreign-swatch-1']?.values.Default).toBe('#ff0000')
      expect(editor.authoredDocument.designSystem?.variables['foreign-swatch-wire']?.values.Default).toBe('#0000ff')
    } finally {
      editor.dispose()
    }
  })

  test('blocks editing/renaming/copying/removing symbols on external library or protected pages, while preserving local section symbol copy', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Protected page symbols')
    doc.schemaVersion = 38
    const { libPage, internalPage, auxPage } = addProtectedPages(doc)

    // External library page symbol NOT listed in lib.componentIds
    const libSym = node('frame', 0, 0, 80, 40)
    libSym.name = 'LibSym'
    libSym.component = { variants: {}, properties: {} }
    doc.nodes[libSym.id] = libSym
    libPage.children.push(libSym.id)

    const internalSym = node('frame', 0, 0, 80, 40)
    internalSym.name = 'InternalSym'
    internalSym.component = { variants: {}, properties: {} }
    doc.nodes[internalSym.id] = internalSym
    internalPage.children.push(internalSym.id)

    const auxSym = node('frame', 0, 0, 80, 40)
    auxSym.name = 'AuxSym'
    auxSym.component = { variants: {}, properties: {} }
    doc.nodes[auxSym.id] = auxSym
    auxPage.children.push(auxSym.id)

    // Negative control: local symbol nested inside a section on normal page 0
    const sec = node('section', 20, 20, 300, 200)
    sec.name = 'Buttons'
    const localSym = node('frame', 10, 10, 80, 40)
    localSym.name = 'LocalSym'
    localSym.component = { variants: {}, properties: {} }
    sec.children = [localSym.id]
    doc.nodes[sec.id] = sec
    doc.nodes[localSym.id] = localSym
    doc.pages[0].children.push(sec.id)

    const editor = new Editor(doc)
    try {
      const base = editor.authoredDocument
      for (const sym of [libSym, internalSym, auxSym]) {
        const item = { id: sym.id, name: sym.name }
        expect(editableAsset(base, 'symbols', sym.id)).toBeUndefined()
        expect(renameAssets(editor, base, 'symbols', [item], () => 'Tampered')).toBe(false)
        expect(describeAssets(editor, base, 'symbols', [item], 'Tampered')).toBe(false)
        expect(copyAssets(editor, base, 'symbols', [item])).toBe(false)
        expect(removeAssets(editor, base, 'symbols', [item])).toBe(false)
      }
      expect(editor.authoredDocument).toBe(base)
      expect(editor.authoredDocument.nodes[libSym.id].name).toBe('LibSym')

      // Negative control: copying a local symbol nested inside a section copies into the same section.
      const resolvedLocal = editableAsset(base, 'symbols', localSym.id)
      expect(resolvedLocal && 'id' in resolvedLocal ? resolvedLocal.id : undefined).toBe(localSym.id)
      expect(copyAssets(editor, base, 'symbols', [{ id: localSym.id, name: 'LocalSym' }])).toBe(true)
      expect(editor.authoredDocument.nodes[sec.id].children).toHaveLength(2)
    } finally {
      editor.dispose()
    }
  })

  test('removeAssets fails closed without mutating locked nodes or external library page nodes referencing local styles or swatches', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Protected style consumers')
    doc.schemaVersion = 38
    const { libPage } = addProtectedPages(doc)
    const system = doc.designSystem!

    system.styles['local-paint-locked'] = { name: 'LockedPaint', kind: 'paint', value: [paint('#00aa88')] }
    system.styles['local-paint-lib'] = { name: 'LibPaint', kind: 'paint', value: [paint('#00aa88')] }
    system.styles['local-text-locked'] = { name: 'LockedText', kind: 'text', value: { ...defaultTextStyle(), fontSize: 22 } }
    system.styles['local-paint-free'] = { name: 'FreePaint', kind: 'paint', value: [paint('#ff8800')] }
    const lockedSwatchId = createSketchSwatch(doc, 'LockedSwatch', '#3366ff')

    const lockedRect = node('rectangle', 0, 0, 80, 60)
    lockedRect.locked = true
    lockedRect.fills = [paint('#111111')]
    lockedRect.styleRefs = { fills: 'local-paint-locked' }
    lockedRect.sketchLayerStyleOverridden = true

    const lockedSwatchRect = node('rectangle', 0, 140, 80, 60)
    lockedSwatchRect.locked = true
    lockedSwatchRect.fills = [paint('#3366ff')]
    lockedSwatchRect.bindings = { 'fills.0.color': lockedSwatchId }

    const lockedText = node('text', 0, 80, 120, 30)
    lockedText.locked = true
    lockedText.text = 'Locked'
    lockedText.styleRefs = { textStyle: 'local-text-locked' }

    const libRect = node('rectangle', 0, 0, 80, 60)
    libRect.fills = [paint('#222222')]
    libRect.styleRefs = { fills: 'local-paint-lib' }
    libRect.sketchLayerStyleOverridden = true
    libPage.children.push(libRect.id)

    const freeRect = node('rectangle', 100, 0, 80, 60)
    freeRect.fills = [paint('#333333')]
    freeRect.styleRefs = { fills: 'local-paint-free' }

    for (const item of [lockedRect, lockedSwatchRect, lockedText, libRect, freeRect]) doc.nodes[item.id] = item
    doc.pages[0].children.push(lockedRect.id, lockedSwatchRect.id, lockedText.id, freeRect.id)

    const editor = new Editor(doc)
    try {
      const base = editor.authoredDocument

      // 1. Style used by locked node -> fail closed
      expect(removeAssets(editor, base, 'layer', [{ id: 'local-paint-locked', name: 'LockedPaint' }])).toBe(false)
      expect(editor.authoredDocument).toBe(base)
      expect(editor.authoredDocument.designSystem?.styles['local-paint-locked']).toBeDefined()
      expect(editor.authoredDocument.nodes[lockedRect.id].styleRefs?.fills).toBe('local-paint-locked')
      expect(editor.authoredDocument.nodes[lockedRect.id].fills[0].color).toBe('#111111')

      // 2. Style used by external library page node -> fail closed
      expect(removeAssets(editor, base, 'layer', [{ id: 'local-paint-lib', name: 'LibPaint' }])).toBe(false)
      expect(editor.authoredDocument).toBe(base)
      expect(editor.authoredDocument.designSystem?.styles['local-paint-lib']).toBeDefined()
      expect(editor.authoredDocument.nodes[libRect.id].styleRefs?.fills).toBe('local-paint-lib')
      expect(editor.authoredDocument.nodes[libRect.id].fills[0].color).toBe('#222222')

      // 3. Text style used by locked node -> fail closed
      expect(removeAssets(editor, base, 'text', [{ id: 'local-text-locked', name: 'LockedText' }])).toBe(false)
      expect(editor.authoredDocument).toBe(base)
      expect(editor.authoredDocument.nodes[lockedText.id].styleRefs?.textStyle).toBe('local-text-locked')

      // 4. Local swatch bound to locked node -> fail closed
      expect(
        removeAssets(editor, base, 'color', [{ id: lockedSwatchId, name: 'LockedSwatch', color: '#3366ff' }]),
      ).toBe(false)
      expect(editor.authoredDocument).toBe(base)
      expect(editor.authoredDocument.designSystem?.variables[lockedSwatchId]).toBeDefined()
      expect(editor.authoredDocument.nodes[lockedSwatchRect.id].bindings?.['fills.0.color']).toBe(lockedSwatchId)

      // 5. Negative control: unlocked normal style still deletes cleanly
      expect(removeAssets(editor, base, 'layer', [{ id: 'local-paint-free', name: 'FreePaint' }])).toBe(true)
      expect(editor.authoredDocument.designSystem?.styles['local-paint-free']).toBeUndefined()
      expect(editor.authoredDocument.nodes[freeRect.id].styleRefs).toBeUndefined()
      expect(editor.authoredDocument.nodes[freeRect.id].fills[0].color).toBe('#ff8800')
    } finally {
      editor.dispose()
    }
  })

  test('editor.readOnly blocks editSwatches, describeAssets, renameAssets, copyAssets, and removeAssets upfront', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('ReadOnly assets')
    doc.schemaVersion = 38
    const swatchId = createSketchSwatch(doc, 'Brand', '#112233')
    doc.designSystem!.styles['paint-1'] = { name: 'Card', kind: 'paint', value: [paint('#445566')] }

    const roEditor = new Editor(doc)
    roEditor.setMutationRestriction('只读模式', 'file-readonly')
    expect(roEditor.readOnly).toBe(true)
    try {
      const snap = roEditor.authoredDocument
      const swatch = { id: swatchId, name: 'Brand', color: '#112233' }
      const style = { id: 'paint-1', name: 'Card' }
      expect(editSwatches(roEditor, snap, [swatch], 3, 'ff00ff')).toBe(false)
      expect(describeAssets(roEditor, snap, 'color', [swatch], 'desc')).toBe(false)
      expect(renameAssets(roEditor, snap, 'color', [swatch], () => 'Brand 2')).toBe(false)
      expect(copyAssets(roEditor, snap, 'color', [swatch])).toBe(false)
      expect(removeAssets(roEditor, snap, 'color', [swatch])).toBe(false)
      expect(copyAssets(roEditor, snap, 'layer', [style])).toBe(false)
      expect(removeAssets(roEditor, snap, 'layer', [style])).toBe(false)
      expect(roEditor.authoredDocument).toBe(snap)
    } finally {
      roEditor.dispose()
    }
  })
})

describe('#7522 Prototype flows protected pages, hidden/component filtering, unique names, and defaultPrototypeStart', () => {
  test('blocks protected pages, excludes hidden frames and component masters, and enforces unique flow names per page', () => {
    const doc = blank('Prototype flows guards')
    doc.schemaVersion = 35
    const { libPage, internalPage, auxPage } = addProtectedPages(doc)
    const page1 = doc.pages[0]

    const libScreen = node('frame', 0, 0, 320, 640); libScreen.name = 'LibScreen'
    const internalScreen = node('frame', 0, 0, 320, 640); internalScreen.name = 'InternalScreen'
    const auxScreen = node('frame', 0, 0, 320, 640); auxScreen.name = 'AuxScreen'
    libPage.children.push(libScreen.id)
    internalPage.children.push(internalScreen.id)
    auxPage.children.push(auxScreen.id)

    const home = node('frame', 0, 0, 320, 640); home.name = 'Home'
    const detail = node('frame', 400, 0, 320, 640); detail.name = 'Detail'
    const hiddenScreen = node('frame', 800, 0, 320, 640); hiddenScreen.name = 'HiddenScreen'; hiddenScreen.visible = false
    const hiddenSection = node('section', 1200, 0, 360, 680); hiddenSection.visible = false
    const hiddenSecFrame = node('frame', 20, 20, 320, 640); hiddenSecFrame.name = 'HiddenSecFrame'
    hiddenSection.children = [hiddenSecFrame.id]
    const buttonMaster = node('frame', 1600, 0, 120, 44); buttonMaster.name = 'ButtonMaster'
    buttonMaster.component = { variants: {}, properties: {} }

    for (const item of [libScreen, internalScreen, auxScreen, home, detail, hiddenScreen, hiddenSection, hiddenSecFrame, buttonMaster]) {
      doc.nodes[item.id] = item
    }
    page1.children = [home.id, detail.id, hiddenScreen.id, hiddenSection.id, buttonMaster.id]

    // 1. Protected pages rejected across targets and all flow mutations
    for (const [page, screen] of [
      [libPage, libScreen],
      [internalPage, internalScreen],
      [auxPage, auxScreen],
    ] as const) {
      expect(topLevelPrototypeTargets(doc, page.id)).toEqual([])
      expect(() => addPrototypeFlow(doc, page.id, screen.id)).toThrow()
      expect(() => updatePrototypeFlow(doc, page.id, 'any', { name: 'X' })).toThrow()
      expect(() => removePrototypeFlow(doc, page.id, 'any')).toThrow()
    }

    // 2. Hidden frames, frames inside hidden sections, and main components excluded from targets and flow creation
    expect(topLevelPrototypeTargets(doc, page1.id).map(n => n.name)).toEqual(['Home', 'Detail'])
    expect(defaultPrototypeNavigateTarget(doc, page1.id, home.id)).toBe(detail.id)
    expect(() => addPrototypeFlow(doc, page1.id, hiddenScreen.id)).toThrow()
    expect(() => addPrototypeFlow(doc, page1.id, hiddenSecFrame.id)).toThrow()
    expect(() => addPrototypeFlow(doc, page1.id, buttonMaster.id)).toThrow()

    // 3. Valid flows commit cleanly, cannot move to hidden/component targets, and reject duplicate names on the same page
    addPrototypeFlow(doc, page1.id, home.id)
    addPrototypeFlow(doc, page1.id, detail.id)
    const flows = prototypeFlowsOnPage(doc, page1.id)
    expect(flows.map(f => f.name)).toEqual(['Flow 1', 'Flow 2'])
    expect(() => updatePrototypeFlow(doc, page1.id, flows[0].id, { startNode: hiddenScreen.id })).toThrow()
    expect(() => updatePrototypeFlow(doc, page1.id, flows[0].id, { startNode: buttonMaster.id })).toThrow()
    expect(() => updatePrototypeFlow(doc, page1.id, flows[0].id, { name: 'Flow 2' })).toThrow()
    expect(() => updatePrototypeFlow(doc, page1.id, flows[0].id, { name: '  Flow 2  ' })).toThrow()
    // Same-flow no-op rename and distinct rename succeed
    expect(() => updatePrototypeFlow(doc, page1.id, flows[0].id, { name: 'Flow 1', description: 'Main entry' })).not.toThrow()
    expect(() => updatePrototypeFlow(doc, page1.id, flows[0].id, { name: 'Onboarding' })).not.toThrow()
    expect(prototypeFlowsOnPage(doc, page1.id).map(f => f.name)).toEqual(['Onboarding', 'Flow 2'])
  })

  test('defaultPrototypeStart skips protected pages, hidden layers, non-frames, and component masters to find first valid visible frame', () => {
    const doc = blank('Default start')
    const system = (doc.designSystem = emptySystem())
    const libPage = doc.pages[0]
    libPage.name = 'Library Page'
    system.libraries['ext-lib'] = {
      name: 'ExtLib',
      version: 1,
      digest: 'd',
      componentIds: [],
      nodeMap: {},
      pageId: libPage.id,
    }

    const notAFrame = node('rectangle', 0, 0, 100, 100)
    notAFrame.name = 'NotAFrame'
    notAFrame.visible = false
    libPage.children = [notAFrame.id]

    const page2 = { id: uid(), name: 'App Screens', background: '#ffffff', children: [] as string[] }
    const hiddenFrame = node('frame', 0, 0, 320, 640); hiddenFrame.name = 'HiddenScreen'; hiddenFrame.visible = false
    const looseRect = node('rectangle', 0, 0, 50, 50); looseRect.name = 'LooseRect'
    const compMaster = node('frame', 100, 0, 120, 40); compMaster.name = 'Master'; compMaster.component = { variants: {}, properties: {} }
    const realScreen = node('frame', 400, 0, 320, 640); realScreen.name = 'RealScreen'
    page2.children = [hiddenFrame.id, looseRect.id, compMaster.id, realScreen.id]
    doc.pages.push(page2)

    for (const item of [notAFrame, hiddenFrame, looseRect, compMaster, realScreen]) doc.nodes[item.id] = item

    expect(defaultPrototypeStart(doc)).toBe(realScreen.id)
    expect(defaultPrototypeStart(doc, undefined, libPage.id)).toBeUndefined()
    expect(defaultPrototypeStart(doc, undefined, page2.id)).toBe(realScreen.id)
  })
})

describe('#7523 Export frames to PDF group recursion/component exclusion and worldGuides protected page editability', () => {
  test('collectExportablePdfFrames includes frames inside top-level groups and excludes pure main component masters while keeping frame instances', async () => {
    const doc = blank('PDF group & components')
    doc.schemaVersion = 10
    const page = doc.pages[0]

    const cardComp = node('frame', 0, 0, 160, 100)
    cardComp.name = 'CardComp'
    cardComp.fills = [paint('#e0f2fe')]
    cardComp.component = { variants: {}, properties: {} }
    const inner = node('rectangle', 10, 10, 40, 40)
    inner.fills = [paint('#0284c7')]
    cardComp.children = [inner.id]

    const section = node('section', 0, 160, 300, 200)
    section.name = 'FlowsSection'
    const sectionedScreen = node('frame', 10, 10, 240, 160)
    sectionedScreen.name = 'SectionedScreen'
    sectionedScreen.fills = [paint('#fef3c7')]
    section.children = [sectionedScreen.id]

    const group = node('group', 340, 160, 300, 200)
    group.name = 'ImportedGroup'
    const groupedScreen = node('frame', 10, 10, 240, 160)
    groupedScreen.name = 'GroupedScreen'
    groupedScreen.fills = [paint('#dcfce7')]
    group.children = [groupedScreen.id]

    const hiddenGroup = node('group', 700, 160, 200, 200)
    hiddenGroup.visible = false
    const hiddenGroupedScreen = node('frame', 0, 0, 160, 120)
    hiddenGroupedScreen.name = 'HiddenGroupedScreen'
    hiddenGroup.children = [hiddenGroupedScreen.id]

    const compSet = node('section', 0, 420, 300, 160)
    compSet.componentSet = true
    const variantFrame = node('frame', 10, 10, 100, 60)
    variantFrame.name = 'VariantA'
    variantFrame.component = { variants: { State: 'A' }, properties: {} }
    compSet.children = [variantFrame.id]

    for (const item of [
      cardComp, inner, section, sectionedScreen, group, groupedScreen, hiddenGroup, hiddenGroupedScreen, compSet, variantFrame,
    ]) {
      doc.nodes[item.id] = item
    }
    page.children = [cardComp.id, section.id, group.id, hiddenGroup.id, compSet.id]
    stampKeys(doc, cardComp.id)
    const instId = insertInstance(doc, cardComp.id, page.id, { x: 220, y: 0 })
    doc.nodes[instId].name = 'CardInstance'

    const frames = collectExportablePdfFrames(doc, { pageId: page.id, order: 'reading-row' })
    const ids = frames.map(f => f.id)
    expect(ids).toContain(groupedScreen.id)
    expect(ids).toContain(sectionedScreen.id)
    expect(ids).toContain(instId)
    expect(ids).not.toContain(cardComp.id)
    expect(ids).not.toContain(variantFrame.id)
    expect(ids).not.toContain(hiddenGroupedScreen.id)
    expect(frames).toHaveLength(3)

    // End-to-end PDF export succeeds for the grouped screen too
    const book = await exportFramesToPdfBook(doc, {
      frameIds: [groupedScreen.id, sectionedScreen.id],
      pageId: page.id,
    })
    expect(book.pageCount).toBe(2)
    expect(book.vectorCount).toBe(2)
  })

  test('worldGuides marks page and node guides editable: false on external library, internal, and auxiliary protected pages', () => {
    const doc = blank('Protected guides')
    doc.schemaVersion = 11
    const { libPage, internalPage, auxPage } = addProtectedPages(doc)
    const normalPage = doc.pages[0]

    const addGuidesToPage = (targetPage: typeof normalPage, prefix: string) => {
      targetPage.guides = [{ id: `${prefix}-page`, axis: 'x', position: 40 }]
      const frame = node('frame', 100, 100, 200, 150)
      frame.guides = [{ id: `${prefix}-frame`, axis: 'y', position: 30 }]
      doc.nodes[frame.id] = frame
      targetPage.children.push(frame.id)
      return frame
    }

    addGuidesToPage(normalPage, 'normal')
    addGuidesToPage(libPage, 'lib')
    addGuidesToPage(internalPage, 'internal')
    addGuidesToPage(auxPage, 'aux')

    // Negative control: normal editable page guides stay editable
    const normalGuides = worldGuides(doc, normalPage.id)
    expect(normalGuides).toHaveLength(2)
    expect(normalGuides.every(g => g.editable)).toBe(true)

    // Protected pages: both page and frame guides must be editable: false
    for (const [page, prefix] of [
      [libPage, 'lib'],
      [internalPage, 'internal'],
      [auxPage, 'aux'],
    ] as const) {
      const guides = worldGuides(doc, page.id)
      expect(guides.map(g => ({ id: g.guide.id, page: g.page, editable: g.editable }))).toEqual([
        { id: `${prefix}-page`, page: true, editable: false },
        { id: `${prefix}-frame`, page: false, editable: false },
      ])
    }
  })
})
