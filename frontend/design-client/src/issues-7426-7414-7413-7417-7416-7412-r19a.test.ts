import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  uid,
  validateDocument,
  type DesignDocument,
} from './model'
import { emptySystem } from './design-system'
import { createClip } from './animation'
import { createEditorDesignAutomation } from './automation/index'
import { validateDesignSystemDocument } from './automation/design-system'
import type { AutomationResponse } from './automation/types'
import { addDevMeasure, readDevMeasures } from './dev-measures'
import { createMain, detach, insertInstance, pushInstanceChanges, variantSet } from './components'
import { assignSlot, declareSlot } from './component-slots'
import { readLayerExportOptions, setLayerExportOptions } from './export-metadata'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  prepareSelectionArrangement,
  selectionCommandAdmission,
  SelectionCommandError,
} from './commands/selection-command'
import { smartSelection, smartSelectionForLayer } from './smart-selection'
import { arrangePatches } from './align-engine'
import { interfacePreference } from './interface-preference'
import {
  canReplaceSketchSelection,
  replacementSelection,
  replaceSketchSelection,
  sketchReplacementCandidates,
} from './sketch-replace-selection'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  const api = createEditorDesignAutomation(editor)
  const fence = () => ({
    documentId: editor.state.doc.id,
    session: editor.sessionGeneration,
    expectedRevision: editor.state.version,
  })
  const call = (method: string, params: Record<string, unknown> = {}) =>
    api.execute({ method, params, ...fence() })
  return { editor, api, fence, call }
}

function expectOk(response: AutomationResponse) {
  expect(response.ok, JSON.stringify(response)).toBe(true)
  if (!response.ok) throw new Error(response.error.message)
  return response.result as Record<string, unknown>
}

function expectErr(response: AutomationResponse, code?: string) {
  expect(response.ok, JSON.stringify(response)).toBe(false)
  if (!response.ok && code) expect(response.error.code, JSON.stringify(response)).toBe(code)
}

function buildProtectedPagesFixture() {
  const doc = blank('Protected pages')
  doc.schemaVersion = 38
  const sys = emptySystem()
  doc.designSystem = sys

  const userRect = node('rectangle', 20, 20, 100, 60)
  userRect.name = 'UserRect'
  doc.nodes[userRect.id] = userRect
  doc.pages[0].children.push(userRect.id)

  // 1. External read-only library page
  const libPageId = uid()
  const libMaster = node('frame', 0, 0, 120, 80)
  libMaster.name = 'LibButton'
  libMaster.component = { variants: {}, properties: {} }
  const libText = node('text', 10, 10, 80, 24)
  libText.name = 'LibLabel'
  libText.text = 'Buy'
  libText.textStyle = defaultTextStyle()
  libText.componentKey = 'lib-label'
  const libRect = node('rectangle', 10, 40, 80, 30)
  libRect.name = 'LibBg'
  libRect.componentKey = 'lib-bg'
  libMaster.children = [libText.id, libRect.id]
  doc.nodes[libMaster.id] = libMaster
  doc.nodes[libText.id] = libText
  doc.nodes[libRect.id] = libRect
  doc.pages.push({ id: libPageId, name: 'External Lib', background: '#eeeff3', children: [libMaster.id] })
  sys.libraries['ext-lib'] = {
    name: 'External UI Kit',
    version: 1,
    digest: 'abc123',
    pageId: libPageId,
    componentIds: [libMaster.id],
    nodeMap: { [libMaster.id]: libMaster.id },
  }

  // 2. Figma internal hidden page
  const hiddenPageId = uid()
  const hiddenRect = node('rectangle', 0, 0, 80, 40)
  hiddenRect.name = 'HiddenRect'
  doc.nodes[hiddenRect.id] = hiddenRect
  doc.pages.push({ id: hiddenPageId, name: 'Internal', background: '#eeeff3', children: [hiddenRect.id] })

  // 3. Sketch auxiliary page
  const auxPageId = uid()
  const auxRect = node('rectangle', 0, 0, 80, 40)
  auxRect.name = 'AuxRect'
  doc.nodes[auxRect.id] = auxRect
  doc.pages.push({ id: auxPageId, name: 'Sketch Aux', background: '#eeeff3', children: [auxRect.id] })

  sys.sketchContainers = {
    figDocument: { source: 'figma', internalPages: [hiddenPageId] },
    sketchAuxiliaryPages: { [auxPageId]: 'Symbols Aux' },
  }

  return {
    doc,
    userPageId: doc.pages[0].id,
    userRect,
    libPageId,
    libMaster,
    libText,
    libRect,
    hiddenPageId,
    hiddenRect,
    auxPageId,
    auxRect,
  }
}

describe('Round-19A P1 regressions (#7426, #7414, #7413, #7417, #7416, #7412)', () => {
  describe('#7426: automation/core.ts protected pages, slot moveNodes, bindings, variant rename, page.duplicate dev measures', () => {
    it('blocks page.update/reorder/setCurrent/duplicate/delete and node writes on external library, internal hidden, and Sketch auxiliary pages', () => {
      const f = buildProtectedPagesFixture()
      const { editor, call } = makeEditor(f.doc)
      const before = editor.state.doc

      for (const protectedPageId of [f.libPageId, f.hiddenPageId, f.auxPageId]) {
        expectErr(call('page.update', { id: protectedPageId, patch: { name: 'Hacked' } }), 'protected_page')
        expectErr(call('page.reorder', { id: protectedPageId, index: 0 }), 'protected_page')
        expectErr(call('page.setCurrent', { id: protectedPageId }), 'protected_page')
        expectErr(call('page.duplicate', { id: protectedPageId }), 'protected_page')
        expectErr(call('page.delete', { id: protectedPageId }), 'protected_page')
        expectErr(call('node.create', { kind: 'rectangle', parentId: protectedPageId }), 'protected_page')
      }

      for (const target of [f.libRect, f.libText, f.libMaster, f.hiddenRect, f.auxRect]) {
        expectErr(call('node.update', { ids: [target.id], patch: { name: 'Tampered' } }), 'protected_page')
        expectErr(call('style.set', { ids: [target.id], fills: [paint('#ff0000')] }), 'protected_page')
        expectErr(call('node.delete', { ids: [target.id] }), 'protected_page')
        expectErr(call('node.move', { ids: [target.id], parentId: f.userPageId }), 'protected_page')
      }
      expectErr(call('node.create', { kind: 'rectangle', parentId: f.libMaster.id }), 'protected_page')
      expectErr(call('text.set', { ids: [f.libText.id], text: 'Tampered' }), 'protected_page')

      expect(editor.state.doc).toBe(before)
      expect(editor.state.page).toBe(f.userPageId)
    })

    it('allows node.move to release user-authored slot roots out of slotHost while still blocking generated fallback children', () => {
      const doc = blank('Slot move')
      doc.schemaVersion = 15
      const main = node('frame', 0, 0, 200, 120)
      const host = node('frame', 10, 10, 180, 100)
      host.componentKey = 'body'
      const fallback = node('rectangle', 0, 0, 40, 40)
      const userLayer = node('rectangle', 50, 50, 60, 30)
      userLayer.name = 'SlotChild'
      main.children = [host.id]
      host.children = [fallback.id]
      for (const n of [main, host, fallback, userLayer]) doc.nodes[n.id] = n
      doc.pages[0].children = [main.id, userLayer.id]
      createMain(doc, [main.id], doc.pages[0].id)
      declareSlot(doc, host.id, 'Body', 'body')
      const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 300, y: 0 })

      const { editor, call } = makeEditor(doc)
      expectOk(call('component.assignSlot', { nodeId: instId, slotId: 'body', nodeIds: [userLayer.id] }))
      expect(editor.state.doc.nodes[instId].instance?.slotContents?.body).toEqual([userLayer.id])

      // Moving slot root out onto the page succeeds and clears slotContents
      expectOk(call('node.move', { ids: [userLayer.id], parentId: doc.pages[0].id }))
      expect(editor.state.doc.pages[0].children).toContain(userLayer.id)
      expect(editor.state.doc.nodes[instId].instance?.slotContents).toBeUndefined()
      expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

      // Moving a generated fallback child out still fails closed
      const generatedHost = editor.state.doc.nodes[instId].children[0]
      const generatedFallback = editor.state.doc.nodes[generatedHost].children[0]
      expect(editor.state.doc.nodes[generatedFallback].instanceOrigin).toBeTruthy()
      expectErr(call('node.move', { ids: [generatedFallback], parentId: doc.pages[0].id }), 'instance_structure')

      // Moving an arbitrary node directly into slotHost via node.move still fails closed
      expectErr(call('node.move', { ids: [userLayer.id], parentId: generatedHost }), 'instance_structure')

      // Undo restores the slot assignment cleanly
      expectOk(call('history.undo'))
      expect(editor.state.doc.nodes[instId].instance?.slotContents?.body).toEqual([userLayer.id])
    })

    it('enforces variable/shared-style binding guards in style.set and text.set, syncs variant renames, and rejects blank names', () => {
      const doc = blank('Bindings & variants')
      doc.schemaVersion = 15
      const rect = node('rectangle', 0, 0, 100, 60)
      const txt = node('text', 0, 80, 140, 30)
      txt.text = 'Hello'
      txt.textStyle = defaultTextStyle()
      const v1 = node('frame', 200, 0, 100, 40)
      v1.name = 'State=Primary'
      const v2 = node('frame', 200, 60, 100, 40)
      v2.name = 'State=Secondary'
      for (const n of [rect, txt, v1, v2]) doc.nodes[n.id] = n
      doc.pages[0].children = [rect.id, txt.id, v1.id, v2.id]
      createMain(doc, [v1.id], doc.pages[0].id)
      createMain(doc, [v2.id], doc.pages[0].id)
      variantSet(doc, [v1.id, v2.id], doc.pages[0].id)
      doc.nodes[v1.id].component!.variants = { State: 'Primary' }
      doc.nodes[v1.id].name = 'State=Primary'
      doc.nodes[v2.id].component!.variants = { State: 'Secondary' }
      doc.nodes[v2.id].name = 'State=Secondary'

      const { editor, call } = makeEditor(doc)
      const colId = (expectOk(call('collection.create', { name: 'Tokens', modes: ['Base'] })).operations as Array<{ result: { id: string } }>)[0].result.id
      const colorVar = (expectOk(call('variable.create', { name: 'Primary', collectionId: colId, kind: 'color', values: { Base: '#112233' } })).operations as Array<{ result: { id: string } }>)[0].result.id
      const sizeVar = (expectOk(call('variable.create', { name: 'FontSz', collectionId: colId, kind: 'number', values: { Base: 18 } })).operations as Array<{ result: { id: string } }>)[0].result.id
      const fillStyle = (expectOk(call('style.create', { name: 'BrandFill', kind: 'paint', value: [paint('#334455')] })).operations as Array<{ result: { id: string } }>)[0].result.id
      const textStyle = (expectOk(call('style.create', { name: 'BodyText', kind: 'text', value: defaultTextStyle() })).operations as Array<{ result: { id: string } }>)[0].result.id

      expectOk(call('variable.bind', { nodeId: rect.id, path: 'fills.0.color', variableId: colorVar }))
      expectErr(call('style.set', { ids: [rect.id], fills: [paint('#ff0000')] }), 'bound_property')
      expectOk(call('variable.unbind', { nodeId: rect.id, path: 'fills.0.color' }))
      expectOk(call('style.apply', { nodeId: rect.id, field: 'fills', styleId: fillStyle }))
      expectErr(call('style.set', { ids: [rect.id], fills: [paint('#ff0000')] }), 'shared_style_property')

      expectOk(call('variable.bind', { nodeId: txt.id, path: 'fontSize', variableId: sizeVar }))
      expectErr(call('text.set', { ids: [txt.id], fontSize: 32 }), 'bound_property')
      expectOk(call('variable.unbind', { nodeId: txt.id, path: 'fontSize' }))
      expectOk(call('style.apply', { nodeId: txt.id, field: 'textStyle', styleId: textStyle }))
      expectErr(call('text.set', { ids: [txt.id], fontSize: 32 }), 'shared_style_property')

      // Blank layer name rejected
      expectErr(call('node.update', { ids: [rect.id], patch: { name: '   ' } }), 'invalid_params')
      expectErr(call('node.create', { kind: 'rectangle', patch: { name: '   ' } }), 'invalid_params')

      // Variant rename syncs component.variants and rejects invalid/duplicate names
      expectOk(call('node.update', { ids: [v1.id], patch: { name: 'State=Hover' } }))
      expect(editor.state.doc.nodes[v1.id].name).toBe('State=Hover')
      expect(editor.state.doc.nodes[v1.id].component?.variants).toEqual({ State: 'Hover' })
      expectErr(call('node.update', { ids: [v1.id], patch: { name: 'State=Secondary' } }), 'invalid_operation')
      expectErr(call('node.update', { ids: [v1.id], patch: { name: 'PlainNameWithoutEquals' } }), 'invalid_params')
    })

    it('clones Dev Mode measurement lines when duplicating a page (both populated and empty)', () => {
      const doc = blank('Dev measures')
      const rect = node('rectangle', 10, 10, 100, 50)
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(rect.id)
      const emptyPageId = uid()
      doc.pages.push({ id: emptyPageId, name: 'Empty Specs', background: '#eeeff3', children: [] })

      const { editor, call } = makeEditor(doc)
      editor.change('Add Dev measures', d => {
        addDevMeasure(d, {
          id: 'm1',
          pageId: doc.pages[0].id,
          from: { x: 10, y: 10 },
          to: { x: 110, y: 10 },
        })
        addDevMeasure(d, {
          id: 'm2',
          pageId: emptyPageId,
          from: { x: 0, y: 0 },
          to: { x: 50, y: 0 },
        })
      })

      const res = expectOk(call('page.duplicate', { id: doc.pages[0].id }))
      const dupPageId = (res.operations as Array<{ result: { id: string } }>)[0].result.id
      const measures = readDevMeasures(editor.state.doc)
      const origMeasures = measures.filter(m => m.pageId === doc.pages[0].id)
      const dupMeasures = measures.filter(m => m.pageId === dupPageId)
      expect(origMeasures).toHaveLength(1)
      expect(dupMeasures).toHaveLength(1)
      expect(dupMeasures[0].id).not.toBe(origMeasures[0].id)
      expect(dupMeasures[0].from).toEqual(origMeasures[0].from)
      expect(dupMeasures[0].to).toEqual(origMeasures[0].to)

      // Also verify duplicating an empty page with Dev Mode measures
      const emptyRes = expectOk(call('page.duplicate', { id: emptyPageId }))
      const dupEmptyPageId = (emptyRes.operations as Array<{ result: { id: string } }>)[0].result.id
      expect(readDevMeasures(editor.state.doc).filter(m => m.pageId === dupEmptyPageId)).toHaveLength(1)

      expectOk(call('history.undo'))
      expectOk(call('history.undo'))
      expect(readDevMeasures(editor.state.doc)).toHaveLength(2)
    })
  })

  describe('#7414: automation/design-system.ts protected libraries, locks, extended collection refs, setVariants name sync', () => {
    it('blocks component.defineProperty and font.apply on external library masters and blocks variable.bind/style.apply/font.apply/collection.setNodeMode on locked layers', () => {
      const f = buildProtectedPagesFixture()
      const userText = node('text', 0, 100, 120, 30)
      userText.text = 'Locked Text'
      userText.textStyle = defaultTextStyle()
      userText.locked = true
      f.doc.nodes[userText.id] = userText
      f.doc.pages[0].children.push(userText.id)

      const { editor, call } = makeEditor(f.doc)
      const colId = (expectOk(call('collection.create', { name: 'Theme', modes: ['Light', 'Dark'] })).operations as Array<{ result: { id: string } }>)[0].result.id
      const colorVar = (expectOk(call('variable.create', { name: 'Ink', collectionId: colId, kind: 'color', values: { Light: '#111111', Dark: '#ffffff' } })).operations as Array<{ result: { id: string } }>)[0].result.id
      const textStyle = (expectOk(call('style.create', { name: 'Heading', kind: 'text', value: defaultTextStyle() })).operations as Array<{ result: { id: string } }>)[0].result.id

      const before = editor.state.doc
      // External read-only library blocked
      expectErr(call('component.defineProperty', { nodeId: f.libText.id, kind: 'text', name: 'Injected' }), 'protected_page')
      expectErr(call('font.apply', { nodeIds: [f.libText.id], fontId: 'default', weight: 700 }), 'protected_page')
      expectErr(call('variable.bind', { nodeId: f.libText.id, path: 'fills.0.color', variableId: colorVar }), 'protected_page')
      expectErr(call('style.apply', { nodeId: f.libText.id, field: 'textStyle', styleId: textStyle }), 'protected_page')
      expectErr(call('collection.setNodeMode', { nodeId: f.libMaster.id, collectionId: colId, mode: 'Dark' }), 'protected_page')

      // Locked layer blocked
      expectErr(call('variable.bind', { nodeId: userText.id, path: 'fills.0.color', variableId: colorVar }), 'locked_node')
      expectErr(call('style.apply', { nodeId: userText.id, field: 'textStyle', styleId: textStyle }), 'locked_node')
      expectErr(call('font.apply', { nodeIds: [userText.id], fontId: 'default', weight: 700 }), 'locked_node')
      expectErr(call('collection.setNodeMode', { nodeId: userText.id, collectionId: colId, mode: 'Dark' }), 'locked_node')

      expect(editor.state.doc).toBe(before)

      // Negative control: instantiating an external library component onto the user page still works
      expectOk(call('component.instantiate', { componentId: f.libMaster.id, pageId: f.userPageId, x: 200, y: 100 }))
    })

    it('blocks deleting extended parent collections or variables referenced in extended overrides with invalid_operation before Rust commit', () => {
      const doc = blank('Extended collections')
      doc.schemaVersion = 38
      const sys = emptySystem()
      sys.collections = {
        baseCol: { name: 'Base', modes: ['Light'], defaultMode: 'Light' },
        aliasCol: { name: 'AliasSource', modes: ['Light'], defaultMode: 'Light' },
        extCol: {
          name: 'Brand Ext',
          modes: ['Light'],
          defaultMode: 'Light',
          extendsCollectionId: 'baseCol',
          overrides: {
            vBase: { Light: { alias: 'vAliasTarget' } },
          },
        },
        emptyBase: { name: 'EmptyBase', modes: ['Light'], defaultMode: 'Light' },
        emptyExt: { name: 'EmptyExt', modes: ['Light'], defaultMode: 'Light', extendsCollectionId: 'emptyBase' },
      }
      sys.activeModes = { baseCol: 'Light', aliasCol: 'Light', extCol: 'Light', emptyBase: 'Light', emptyExt: 'Light' }
      sys.variables = {
        vBase: { name: 'bg', collection: 'baseCol', kind: 'color', values: { Light: '#ffffff' } },
        vAliasTarget: { name: 'brandBlue', collection: 'aliasCol', kind: 'color', values: { Light: '#2563eb' } },
      }
      doc.designSystem = sys

      const { editor, call } = makeEditor(doc)
      const before = editor.state.doc

      // Deleting parent collection that is extended by emptyExt must reject with invalid_operation (not commit_failed)
      expectErr(call('collection.delete', { collectionId: 'emptyBase' }), 'invalid_operation')
      // Deleting variable aliased in extCol.overrides must reject with invalid_operation (not commit_failed)
      expectErr(call('variable.delete', { variableId: 'vAliasTarget' }), 'invalid_operation')
      // Deleting variable overridden in extCol.overrides must reject with invalid_operation
      expectErr(call('variable.delete', { variableId: 'vBase' }), 'invalid_operation')
      expect(editor.state.doc).toBe(before)

      // Direct validator also catches dangling extendsCollectionId and missing override alias
      const brokenExt = structuredClone(doc)
      delete brokenExt.designSystem!.collections.emptyBase
      delete brokenExt.designSystem!.activeModes.emptyBase
      expect(() => validateDesignSystemDocument(brokenExt)).toThrow(/Extended parent collection/)

      const brokenAlias = structuredClone(doc)
      delete brokenAlias.designSystem!.variables.vAliasTarget
      expect(() => validateDesignSystemDocument(brokenAlias)).toThrow(/Unknown variable/)
    })

    it('syncs node.name when component.setVariants updates variant values', () => {
      const doc = blank('Variant set sync')
      doc.schemaVersion = 15
      const v1 = node('frame', 0, 0, 100, 40)
      v1.name = 'State=Primary'
      const v2 = node('frame', 120, 0, 100, 40)
      v2.name = 'State=Hover'
      for (const n of [v1, v2]) doc.nodes[n.id] = n
      doc.pages[0].children = [v1.id, v2.id]
      createMain(doc, [v1.id], doc.pages[0].id)
      createMain(doc, [v2.id], doc.pages[0].id)
      variantSet(doc, [v1.id, v2.id], doc.pages[0].id)
      doc.nodes[v1.id].component!.variants = { State: 'Primary' }
      doc.nodes[v1.id].name = 'State=Primary'
      doc.nodes[v2.id].component!.variants = { State: 'Hover' }
      doc.nodes[v2.id].name = 'State=Hover'

      const { editor, call } = makeEditor(doc)
      expectOk(call('component.setVariants', { componentId: v1.id, variants: { State: 'Disabled' } }))
      expect(editor.state.doc.nodes[v1.id].component?.variants).toEqual({ State: 'Disabled' })
      expect(editor.state.doc.nodes[v1.id].name).toBe('State=Disabled')
    })
  })

  describe('#7413: automation/granular.ts & bulk.ts protected pages, text.styleRange unbound, variant rename, blank name, allowsOverrides:false', () => {
    it('blocks granular and bulk writes on protected pages, guards text.styleRange on bound/styled text, syncs variant rename, rejects blank names and allowsOverrides:false', () => {
      const f = buildProtectedPagesFixture()
      const styledText = node('text', 20, 100, 200, 40)
      styledText.name = 'StyledText'
      styledText.text = 'Hello'
      styledText.textStyle = defaultTextStyle()
      const v1 = node('frame', 260, 0, 100, 40)
      v1.name = 'State=Primary'
      const v2 = node('frame', 260, 60, 100, 40)
      v2.name = 'State=Secondary'
      const lockedMaster = node('frame', 400, 0, 160, 60)
      lockedMaster.name = 'NoOverrideCard'
      const masterText = node('text', 10, 10, 120, 30)
      masterText.name = 'Title'
      masterText.text = 'Fixed'
      masterText.textStyle = defaultTextStyle()
      lockedMaster.children = [masterText.id]
      for (const n of [styledText, v1, v2, lockedMaster, masterText]) f.doc.nodes[n.id] = n
      f.doc.pages[0].children.push(styledText.id, v1.id, v2.id, lockedMaster.id)

      createMain(f.doc, [v1.id], f.userPageId)
      createMain(f.doc, [v2.id], f.userPageId)
      variantSet(f.doc, [v1.id, v2.id], f.userPageId)
      f.doc.nodes[v1.id].component!.variants = { State: 'Primary' }
      f.doc.nodes[v1.id].name = 'State=Primary'
      f.doc.nodes[v2.id].component!.variants = { State: 'Secondary' }
      f.doc.nodes[v2.id].name = 'State=Secondary'

      createMain(f.doc, [lockedMaster.id], f.userPageId)
      setSketchNodeBinding(f.doc, f.doc.nodes[lockedMaster.id], 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
      const lockedInstId = insertInstance(f.doc, lockedMaster.id, f.userPageId, { x: 400, y: 120 })

      // Also a normal instance without allowsOverrides:false for negative control
      const normalMaster = node('frame', 600, 0, 160, 60)
      const normalText = node('text', 10, 10, 120, 30)
      normalText.text = 'Editable'
      normalText.textStyle = defaultTextStyle()
      normalMaster.children = [normalText.id]
      f.doc.nodes[normalMaster.id] = normalMaster
      f.doc.nodes[normalText.id] = normalText
      f.doc.pages[0].children.push(normalMaster.id)
      createMain(f.doc, [normalMaster.id], f.userPageId)
      const normalInstId = insertInstance(f.doc, normalMaster.id, f.userPageId, { x: 600, y: 120 })

      const { editor, call } = makeEditor(f.doc)

      // 1. Protected pages rejected across granular & bulk ops
      expectErr(call('node.patch', { ids: [f.libRect.id], patch: { width: 333 } }), 'protected_page')
      expectErr(call('paint.patch', { ids: [f.libRect.id], target: 'fill', paintId: f.libRect.fills[0].id, patch: { color: '#ff0000' } }), 'protected_page')
      expectErr(call('text.replaceRange', { nodeId: f.libText.id, start: 0, end: 3, text: 'No', expectedText: 'Buy' }), 'protected_page')
      expectErr(call('text.styleRange', { nodeId: f.libText.id, start: 0, end: 3, patch: { weight: 700 } }), 'protected_page')
      expectErr(call('node.patch', { ids: [f.hiddenRect.id], patch: { width: 123 } }), 'protected_page')
      expectErr(call('node.patchMany', { targets: [{ nodeId: f.auxRect.id, patch: { width: 123 } }] }), 'protected_page')
      expectErr(call('batch.preflight', { operations: [{ method: 'node.patch', params: { ids: [f.libRect.id], patch: { width: 333 } } }] }), 'protected_page')

      // 2. text.styleRange respects styleRefs.textStyle and variable bindings (fontSize, fills.0.color)
      const colId = (expectOk(call('collection.create', { name: 'Type', modes: ['Base'] })).operations as Array<{ result: { id: string } }>)[0].result.id
      const fsVar = (expectOk(call('variable.create', { name: 'BodySize', collectionId: colId, kind: 'number', values: { Base: 16 } })).operations as Array<{ result: { id: string } }>)[0].result.id
      const colVar = (expectOk(call('variable.create', { name: 'BodyColor', collectionId: colId, kind: 'color', values: { Base: '#222222' } })).operations as Array<{ result: { id: string } }>)[0].result.id
      const tsId = (expectOk(call('style.create', { name: 'Body', kind: 'text', value: defaultTextStyle() })).operations as Array<{ result: { id: string } }>)[0].result.id
      expectOk(call('style.apply', { nodeId: styledText.id, field: 'textStyle', styleId: tsId }))
      expectOk(call('variable.bind', { nodeId: styledText.id, path: 'fontSize', variableId: fsVar }))
      expectOk(call('variable.bind', { nodeId: styledText.id, path: 'fills.0.color', variableId: colVar }))

      expectErr(call('text.styleRange', { nodeId: styledText.id, start: 0, end: 5, patch: { fontSize: 48, color: '#ef4444' } }), 'bound_property')
      expectErr(call('text.styleRange', { nodeId: styledText.id, start: 0, end: 5, patch: { color: '#ef4444' } }), 'bound_property')
      expectErr(call('text.styleRange', { nodeId: styledText.id, start: 0, end: 5, patch: { underline: true } }), 'shared_style_property')
      expectErr(call('text.styleMany', { targets: [{ nodeId: styledText.id, start: 0, end: 5, patch: { fontSize: 48 } }] }), 'bound_property')
      expect(editor.state.doc.nodes[styledText.id].textRuns ?? []).toEqual([])

      // 3. node.patch variant rename sync & blank name rejection
      expectOk(call('node.patch', { ids: [v1.id], patch: { name: 'State=Hover' } }))
      expect(editor.state.doc.nodes[v1.id].name).toBe('State=Hover')
      expect(editor.state.doc.nodes[v1.id].component?.variants).toEqual({ State: 'Hover' })
      expectErr(call('node.patch', { ids: [f.userRect.id], patch: { name: '   ' } }), 'invalid_params')
      expectErr(call('node.patchMany', { targets: [{ nodeId: f.userRect.id, patch: { name: '  ' } }] }), 'invalid_params')

      // 4. allowsOverrides:false blocks all granular edits on instanceOrigin child, and locked is disallowed on any instanceOrigin
      const lockedInstChildId = editor.state.doc.nodes[lockedInstId].children[0]
      expect(editor.state.doc.nodes[lockedInstChildId].instanceOrigin).toBeTruthy()
      expectErr(call('text.replaceRange', { nodeId: lockedInstChildId, start: 0, end: 5, text: 'Mutated', expectedText: 'Fixed' }), 'override_disabled')
      expectErr(call('text.styleRange', { nodeId: lockedInstChildId, start: 0, end: 5, patch: { weight: 700 } }), 'override_disabled')
      expectErr(call('node.patch', { ids: [lockedInstChildId], patch: { width: 222 } }), 'override_disabled')
      expectErr(call('node.patch', { ids: [lockedInstChildId], patch: { width: 222, locked: true } }), 'instance_structure')

      const normalInstChildId = editor.state.doc.nodes[normalInstId].children[0]
      expectErr(call('node.patch', { ids: [normalInstChildId], patch: { locked: true } }), 'instance_structure')
      expectOk(call('text.replaceRange', { nodeId: normalInstChildId, start: 0, end: 8, text: 'Updated', expectedText: 'Editable' }))
      expect(editor.state.doc.nodes[normalInstChildId].text).toBe('Updated')
    })
  })

  describe('#7417: components.ts detach metadata preservation and pushInstanceChanges lock guards', () => {
    it('preserves DISPLAY_P3, svgIncludeId, svgOutlineText, and sketchLayerFlags when detaching an instance', () => {
      const doc = blank('Detach metadata')
      doc.schemaVersion = 15
      const master = node('frame', 0, 0, 120, 80)
      master.name = 'ExportCard'
      master.exportSettings = [{ id: uid(), format: 'svg', scale: 1, suffix: '' }]
      const child = node('text', 10, 10, 100, 30)
      child.text = 'Hello'
      child.exportSettings = [{ id: uid(), format: 'png', scale: 2, suffix: '@2x' }]
      master.children = [child.id]
      doc.nodes[master.id] = master
      doc.nodes[child.id] = child
      doc.pages[0].children.push(master.id)
      createMain(doc, [master.id], doc.pages[0].id)

      setLayerExportOptions(doc, doc.nodes[master.id], 0, {
        colorProfile: 'DISPLAY_P3',
        svgIncludeId: true,
        svgOutlineText: false,
      })
      setSketchNodeBinding(doc, doc.nodes[master.id], 'sketchLayerFlags', JSON.stringify({ resizesContent: false, nameIsFixed: true }))
      setLayerExportOptions(doc, doc.nodes[child.id], 0, { colorProfile: 'DISPLAY_P3' })
      setSketchNodeBinding(doc, doc.nodes[child.id], 'sketchLayerFlags', JSON.stringify({ nameIsFixed: true }))

      const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
      const { editor } = makeEditor(doc)
      const res = editor.change('Detach instance', d => {
        detach(d, instId)
      })
      expect(res.status).toBe('committed')

      const after = editor.state.doc
      const detached = after.nodes[instId]
      expect(detached.instance).toBeUndefined()
      expect(detached.exportSettings).toHaveLength(1)
      expect(readLayerExportOptions(after, detached, 0)).toMatchObject({
        colorProfile: 'DISPLAY_P3',
        svgIncludeId: true,
        svgOutlineText: false,
      })
      expect(JSON.parse(readSketchNodeBinding(after, detached, 'sketchLayerFlags') ?? 'null')).toEqual({
        resizesContent: false,
        nameIsFixed: true,
      })

      const detachedChild = after.nodes[detached.children[0]]
      expect(readLayerExportOptions(after, detachedChild, 0).colorProfile).toBe('DISPLAY_P3')
      expect(JSON.parse(readSketchNodeBinding(after, detachedChild, 'sketchLayerFlags') ?? 'null')).toEqual({
        nameIsFixed: true,
      })
    })

    it('rejects pushing changes onto locked main component children and rejects pushing from a locked instance (outer & nested)', () => {
      const doc = blank('Push locks')
      doc.schemaVersion = 15

      // Inner component with locked child text
      const innerMaster = node('frame', 0, 0, 120, 40)
      const innerText = node('text', 5, 5, 100, 24)
      innerText.text = 'InnerOriginal'
      innerText.componentKey = 'inner-title'
      innerMaster.children = [innerText.id]

      // Outer component containing unlocked child text, locked child text, and nested inner instance
      const outerMaster = node('frame', 0, 100, 220, 140)
      const unlockedTitle = node('text', 10, 10, 180, 24)
      unlockedTitle.text = 'UnlockedOrig'
      unlockedTitle.componentKey = 'unlocked-title'
      const lockedTitle = node('text', 10, 44, 180, 24)
      lockedTitle.text = 'LockedOrig'
      lockedTitle.componentKey = 'locked-title'
      outerMaster.children = [unlockedTitle.id, lockedTitle.id]

      for (const n of [innerMaster, innerText, outerMaster, unlockedTitle, lockedTitle]) doc.nodes[n.id] = n
      doc.pages[0].children.push(innerMaster.id, outerMaster.id)
      createMain(doc, [innerMaster.id], doc.pages[0].id)
      createMain(doc, [outerMaster.id], doc.pages[0].id)

      const nestedInOuter = insertInstance(doc, innerMaster.id, doc.pages[0].id, { x: 10, y: 80 }, outerMaster.id)
      doc.nodes[nestedInOuter].componentKey = 'nested-badge'
      const instId = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 300, y: 100 })

      const { editor } = makeEditor(doc)

      // Override both unlocked and locked children on the instance first, then lock the master child
      const instChildren = editor.state.doc.nodes[instId].children
      const instUnlocked = instChildren.find(cid => editor.state.doc.nodes[cid].instanceOrigin?.source === unlockedTitle.id)!
      const instLocked = instChildren.find(cid => editor.state.doc.nodes[cid].instanceOrigin?.source === lockedTitle.id)!
      const instNested = instChildren.find(cid => editor.state.doc.nodes[cid].instanceOrigin?.source === nestedInOuter)!
      const instNestedText = editor.state.doc.nodes[instNested].children[0]

      editor.update([instUnlocked], { text: 'MutatedUnlocked' })
      editor.update([instLocked], { text: 'MutatedLockedChild' })
      editor.update([instNestedText], { text: 'MutatedNestedChild' })

      // Lock lockedTitle in outerMaster and innerText in innerMaster
      editor.change('Lock master children', d => {
        d.nodes[lockedTitle.id].locked = true
        d.nodes[innerText.id].locked = true
      })

      // 1. Pushing from outer instance fails atomically because lockedTitle is locked
      const lockedChildPush = editor.change('Push onto locked child', d => {
        pushInstanceChanges(d, instId)
      })
      expect(lockedChildPush.status).toBe('rejected')
      expect(editor.state.doc.nodes[lockedTitle.id].text).toBe('LockedOrig')
      expect(editor.state.doc.nodes[unlockedTitle.id].text).toBe('UnlockedOrig')

      // 2. Pushing from nested instance fails atomically because innerText is locked
      const lockedNestedPush = editor.change('Push nested onto locked child', d => {
        pushInstanceChanges(d, instNested)
      })
      expect(lockedNestedPush.status).toBe('rejected')
      expect(editor.state.doc.nodes[innerText.id].text).toBe('InnerOriginal')

      // Unlock master children, then lock the source instance itself
      editor.change('Unlock master children and lock instance', d => {
        d.nodes[lockedTitle.id].locked = false
        d.nodes[innerText.id].locked = false
        d.nodes[instId].locked = true
      })

      // 3. Pushing from locked outer instance or its nested instance fails closed
      const fromLockedInst = editor.change('Push from locked instance', d => {
        pushInstanceChanges(d, instId)
      })
      expect(fromLockedInst.status).toBe('rejected')
      expect(editor.state.doc.nodes[lockedTitle.id].text).toBe('LockedOrig')

      const fromLockedOuterNested = editor.change('Push nested from locked outer', d => {
        pushInstanceChanges(d, instNested)
      })
      expect(fromLockedOuterNested.status).toBe('rejected')
      expect(editor.state.doc.nodes[innerText.id].text).toBe('InnerOriginal')

      // 4. Negative control: unlocking the instance allows pushing changes cleanly
      editor.change('Unlock instance', d => {
        d.nodes[instId].locked = false
      })
      const allowedPush = editor.change('Push unlocked', d => {
        expect(pushInstanceChanges(d, instId)).toBe(true)
      })
      expect(allowedPush.status).toBe('committed')
      expect(editor.state.doc.nodes[lockedTitle.id].text).toBe('MutatedLockedChild')
      expect(editor.state.doc.nodes[unlockedTitle.id].text).toBe('MutatedUnlocked')
    })
  })

  describe('#7416: slotContents grouping/framing/boolean/ungrouping, smartSelectionForLayer absolute auto-layout siblings, read-only lib arrange/smart guards', () => {
    it('allows grouping, framing, boolean-wrapping, and ungrouping user-authored slotContents layers while keeping slotContents synced', () => {
      const doc = blank('Slot wrap')
      doc.schemaVersion = 15
      const main = node('frame', 0, 0, 260, 180)
      const host = node('frame', 10, 10, 240, 160)
      host.componentKey = 'body'
      const fallback = node('rectangle', 0, 0, 30, 30)
      const sa = node('rectangle', 20, 20, 50, 50)
      const sb = node('rectangle', 90, 20, 50, 50)
      const outside = node('rectangle', 0, 220, 40, 40)
      main.children = [host.id]
      host.children = [fallback.id]
      for (const n of [main, host, fallback, sa, sb, outside]) doc.nodes[n.id] = n
      doc.pages[0].children = [main.id, sa.id, sb.id, outside.id]
      createMain(doc, [main.id], doc.pages[0].id)
      declareSlot(doc, host.id, 'Body', 'body')
      const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 320, y: 0 })

      const { editor, call } = makeEditor(doc)
      expectOk(call('component.assignSlot', { nodeId: instId, slotId: 'body', nodeIds: [sa.id, sb.id] }))

      // Admission checks for slot user layers
      expect(selectionCommandAdmission(editor.state.doc, [sa.id, sb.id], 'wrap')).toEqual({ ok: true })
      expect(selectionCommandAdmission(editor.state.doc, [sa.id, sb.id], 'boolean-wrap')).toEqual({ ok: true })
      expect(selectionCommandAdmission(editor.state.doc, [sa.id, sb.id], 'align')).toEqual({ ok: true })
      // Mixing slot root with outside page sibling still rejects
      expect(selectionCommandAdmission(editor.state.doc, [sa.id, outside.id], 'wrap')).toMatchObject({
        ok: false,
        code: 'instance_structure',
      })

      // Group [sa, sb] inside slot via real automation + Rust commit
      const groupRes = expectOk(call('node.group', { ids: [sa.id, sb.id], kind: 'group', name: 'SlotGroup' }))
      const groupId = (groupRes.operations as Array<{ result: { id: string } }>)[0].result.id
      expect(editor.state.doc.nodes[instId].instance?.slotContents?.body).toEqual([groupId])
      expect(editor.state.doc.nodes[groupId].children).toEqual([sa.id, sb.id])
      expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

      // Ungroup back into slot
      expect(selectionCommandAdmission(editor.state.doc, [groupId], 'unwrap')).toEqual({ ok: true })
      expectOk(call('node.ungroup', { ids: [groupId] }))
      expect(editor.state.doc.nodes[instId].instance?.slotContents?.body).toEqual([sa.id, sb.id])
      expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

      // Boolean-wrap [sa, sb] inside slot via real automation + Rust commit
      const boolRes = expectOk(call('vector.boolean.create', { ids: [sa.id, sb.id], operation: 'union' }))
      const boolId = (boolRes.operations as Array<{ result: { id: string } }>)[0].result.id
      expect(editor.state.doc.nodes[instId].instance?.slotContents?.body).toEqual([boolId])
      expect(editor.state.doc.nodes[boolId].children).toEqual([sa.id, sb.id])
    })

    it('detects single-layer smartSelectionForLayer on sizing.absolute:true siblings inside an Auto Layout container', () => {
      const doc = blank('Absolute AL smart selection')
      const stack = node('frame', 0, 0, 400, 300)
      stack.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [16, 16, 16, 16] }
      const flowA = node('rectangle', 0, 0, 80, 30)
      const flowB = node('rectangle', 0, 0, 80, 30)
      const abs1 = node('rectangle', 20, 120, 40, 40)
      const abs2 = node('rectangle', 80, 120, 40, 40)
      const abs3 = node('rectangle', 140, 120, 40, 40)
      for (const a of [abs1, abs2, abs3]) a.sizing = { ...defaultSizing(), absolute: true }
      stack.children = [flowA.id, flowB.id, abs1.id, abs2.id, abs3.id]
      for (const n of [stack, flowA, flowB, abs1, abs2, abs3]) doc.nodes[n.id] = n
      doc.pages[0].children.push(stack.id)

      const { editor } = makeEditor(doc)
      const live = editor.state.doc
      const pageId = live.pages[0].id

      const multi = smartSelection(live, pageId, [abs1.id, abs2.id, abs3.id])
      expect(multi).not.toBeNull()
      const single = smartSelectionForLayer(live, pageId, abs2.id)
      expect(single).not.toBeNull()
      expect(single?.ids.sort()).toEqual([abs1.id, abs2.id, abs3.id].sort())
      expect(single?.gapX).toBeCloseTo(20, 2)

      // Normal flow child inside Auto Layout container still returns null
      expect(smartSelectionForLayer(live, pageId, flowA.id)).toBeNull()
    })

    it('blocks arrangePatches, prepareSelectionArrangement, smartSelection, and smartSelectionForLayer on external read-only library pages', () => {
      const f = buildProtectedPagesFixture()
      const libA = node('rectangle', 10, 200, 40, 40)
      const libB = node('rectangle', 70, 200, 40, 40)
      const libC = node('rectangle', 130, 200, 40, 40)
      for (const n of [libA, libB, libC]) {
        f.doc.nodes[n.id] = n
        f.doc.pages.find(p => p.id === f.libPageId)!.children.push(n.id)
      }

      const { editor } = makeEditor(f.doc)
      const live = editor.state.doc

      expect(arrangePatches(live, f.libPageId, [libA.id, libB.id], 'align-top')).toBeNull()
      expect(arrangePatches(live, f.libPageId, [libA.id, libB.id, libC.id], 'tidy')).toBeNull()
      expect(arrangePatches(live, f.libPageId, [libA.id, libB.id], 'pack-horizontal')).toBeNull()
      expect(() =>
        prepareSelectionArrangement(live, [libA.id, libB.id], 'y', 'start', { fresh: true }),
      ).toThrow(SelectionCommandError)
      expect(smartSelection(live, f.libPageId, [libA.id, libB.id, libC.id])).toBeNull()
      expect(smartSelectionForLayer(live, f.libPageId, libB.id)).toBeNull()
    })
  })

  describe('#7412: sketch-replace-selection.ts cycle exclusion, sketchLayerFlags retention, animated descendant guard, read-only lib block', () => {
    it('excludes self/cyclic components, retains sketchLayerFlags, blocks animated container wipe, and blocks external library pages', () => {
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      const f = buildProtectedPagesFixture()

      // CompA containing rectInsideA; CompB containing an instance of CompA (indirect cycle); CompC independent
      const compA = node('frame', 0, 0, 120, 80)
      compA.name = 'CompA'
      const rectInsideA = node('rectangle', 10, 10, 40, 40)
      rectInsideA.name = 'RectInsideA'
      compA.children = [rectInsideA.id]

      const compB = node('frame', 160, 0, 120, 80)
      compB.name = 'CompB'

      const compC = node('frame', 320, 0, 120, 80)
      compC.name = 'CompC'
      const rectInsideC = node('rectangle', 8, 8, 30, 30)
      compC.children = [rectInsideC.id]

      // Layer with export options + sketchLayerFlags
      const metaRect = node('rectangle', 0, 140, 90, 50)
      metaRect.name = 'MetaRect'
      metaRect.exportSettings = [{ id: uid(), format: 'svg', scale: 1, suffix: '' }]

      // Container with animated child
      const animContainer = node('frame', 160, 140, 140, 80)
      animContainer.name = 'AnimContainer'
      const animChild = node('rectangle', 10, 10, 40, 40)
      animChild.name = 'AnimChild'
      animContainer.children = [animChild.id]

      for (const n of [compA, rectInsideA, compB, compC, rectInsideC, metaRect, animContainer, animChild]) {
        f.doc.nodes[n.id] = n
      }
      f.doc.pages[0].children.push(compA.id, compB.id, compC.id, metaRect.id, animContainer.id)
      createMain(f.doc, [compA.id], f.userPageId)
      createMain(f.doc, [compB.id], f.userPageId)
      createMain(f.doc, [compC.id], f.userPageId)
      insertInstance(f.doc, compA.id, f.userPageId, { x: 10, y: 10 }, compB.id)

      setLayerExportOptions(f.doc, metaRect, 0, {
        colorProfile: 'DISPLAY_P3',
        svgIncludeId: true,
        svgOutlineText: false,
      })
      setSketchNodeBinding(f.doc, metaRect, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))

      f.doc.designSystem!.styles.st_fill_only = {
        name: 'FillOnly',
        kind: 'paint',
        value: [paint('#22c55e')],
      }
      const clip = createClip(f.doc, f.userPageId, [animChild.id])
      f.doc.animations = [clip]

      const { editor } = makeEditor(f.doc)

      // Case 1C: Self-cycle and indirect-cycle candidates excluded
      editor.select([rectInsideA.id])
      const targetInsideA = replacementSelection(editor, 'component')!
      const candidateIds = sketchReplacementCandidates(targetInsideA).map(c => c.id)
      expect(candidateIds).not.toContain(compA.id)
      expect(candidateIds).not.toContain(compB.id)
      expect(candidateIds).toContain(compC.id)
      const directCycleErr = replaceSketchSelection(editor, targetInsideA, compA.id)
      expect(directCycleErr).toBeTruthy()
      expect(directCycleErr).not.toContain('invalid_document')

      // Case 1B: Metadata + sketchLayerFlags preserved when replacing layer with component
      editor.select([metaRect.id])
      const metaTarget = replacementSelection(editor, 'component')!
      expect(replaceSketchSelection(editor, metaTarget, compC.id)).toBeUndefined()
      const afterMeta = editor.state.doc
      expect(afterMeta.nodes[metaRect.id].exportSettings).toHaveLength(1)
      expect(readLayerExportOptions(afterMeta, afterMeta.nodes[metaRect.id], 0)).toMatchObject({
        colorProfile: 'DISPLAY_P3',
        svgIncludeId: true,
        svgOutlineText: false,
      })
      expect(JSON.parse(readSketchNodeBinding(afterMeta, afterMeta.nodes[metaRect.id], 'sketchLayerFlags') ?? 'null')).toEqual({
        allowsOverrides: false,
      })

      // Case 1E: Replacing container with animated child fails closed and preserves animation tracks
      editor.select([animContainer.id])
      const animTarget = replacementSelection(editor, 'component')!
      const animErr = replaceSketchSelection(editor, animTarget, compC.id)
      expect(animErr).toBeTruthy()
      expect(editor.state.doc.nodes[animChild.id]).toBeTruthy()
      expect(editor.state.doc.animations?.[0].tracks).toHaveLength(1)

      // Case 1D: External read-only library page blocked
      editor.switchPage(f.libPageId)
      editor.select([f.libRect.id])
      expect(canReplaceSketchSelection(editor, 'paint')).toBe(false)
      expect(canReplaceSketchSelection(editor, 'component')).toBe(false)
      expect(replacementSelection(editor, 'paint')).toBeUndefined()
      expect(editor.state.doc.nodes[f.libRect.id].styleRefs?.fills).toBeUndefined()
    })
  })
})
