import { afterEach, describe, expect, test } from 'vitest'
import { arrangePatches } from './align-engine'
import { applyBatchRename, planBatchRename } from './batch-rename'
import { prepareBooleanCreate } from './commands/boolean-command'
import { SelectionCommandError } from './commands/selection-command'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { canDeletePage, isProtectedPage } from './fig-document'
import { applyCanvasBoldItalicToggle } from './font-style-toggle'
import { worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { sketchUnionDropOperands } from './layer-drop'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, uid, validateDocument, type DesignDocument, type Matrix } from './model'
import { editMultiEditText, isMultiFrameSelection, multiFrameAlignPatches } from './multi-edit'
import { clearMultiEditVariants, toggleMultiEditVariants } from './multi-edit-variants'
import { removePagesAtomic } from './page-batch-commands'
import { cancelQuadTransform, endQuadTransform, moveQuadCorner, requestQuadTransform } from './quad-transform-session'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { setSketchFlowOverlay, setSketchOverlay, sketchFlowOverlay, sketchOverlay } from './sketch-overlay'
import { writeSketchSourceOverrides } from './sketch-source-overrides'
import { FIGMA_VARIANT_AXIS_ORDER, SKETCH_VARIANT_PROPERTIES, setVariantAxisOrder, variantAxisOrder } from './sketch-variants'
import { syncVariantPropertiesFromName } from './variant-names'

const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) {
    cancelQuadTransform(editor)
    clearMultiEditVariants(editor)
    editor.dispose()
  }
  interfacePreference.reset()
})

// ============================================================================
// #7302 — Sketch Overlay disable cleans instance override actions &
//         Sketch hotspots rejected by union-drop and boolean commands
// ============================================================================
describe('#7302 Sketch overlay instance override cleanup and hotspot boolean rejection', () => {
  test('setSketchOverlay(..., undefined) converts overlay/swap-overlay actions inside instance overrides and cleans flow overlay metadata', () => {
    const doc = blank('OverlayOverrides')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 480)
    home.name = 'Home'
    const modal = node('frame', 360, 0, 200, 160)
    modal.name = 'Modal'
    const otherModal = node('frame', 600, 0, 180, 140)
    otherModal.name = 'OtherModal'
    const master = node('frame', 0, 520, 120, 48)
    master.name = 'CTA'
    master.component = { variants: {}, properties: {} }
    const innerBtn = node('rectangle', 8, 8, 100, 32)
    innerBtn.name = 'Btn'
    innerBtn.fills = [paint('#2563eb')]
    master.children = [innerBtn.id]
    for (const item of [home, modal, otherModal, master, innerBtn]) doc.nodes[item.id] = item
    doc.pages[0].children = [home.id, modal.id, otherModal.id, master.id]
    stampKeys(doc, master.id)

    setSketchOverlay(doc, modal.id, 1)
    setSketchOverlay(doc, otherModal.id, 1)

    const editor = makeEditor(doc)
    editor.change('插入组件实例', draft => {
      const inst1Id = insertInstance(draft, master.id, draft.pages[0].id, { x: 20, y: 20 })
      const inst2Id = insertInstance(draft, master.id, draft.pages[0].id, { x: 20, y: 90 })
      const inst1 = draft.nodes[inst1Id]
      const inst2 = draft.nodes[inst2Id]
      const btnKey = draft.nodes[innerBtn.id].componentKey ?? innerBtn.id
      if (inst1?.instance) {
        inst1.instance.overrides.$root = {
          prototypeInteractions: [
            {
              trigger: 'click',
              actions: [{ kind: 'overlay', target: modal.id, overlayPosition: 'center' }],
              endActions: [
                {
                  kind: 'if',
                  thenActions: [{ kind: 'swap-overlay', target: modal.id, overlayPosition: 'top-left' }],
                  elseActions: [{ kind: 'overlay', target: modal.id, overlayPosition: 'bottom-right' }],
                },
              ],
            },
          ],
        }
        inst1.instance.overrides[btnKey] = {
          prototypeInteractions: [
            { trigger: 'click', actions: [{ kind: 'overlay', target: modal.id, overlayPosition: 'center' }] },
          ],
        }
        setSketchFlowOverlay(draft, inst1, { closeExisting: true })
      }
      if (inst2?.instance) {
        // inst2 opens BOTH modal and otherModal -> its flow overlay metadata must survive.
        inst2.instance.overrides.$root = {
          prototypeInteractions: [
            {
              trigger: 'click',
              actions: [
                { kind: 'overlay', target: modal.id, overlayPosition: 'center' },
                { kind: 'overlay', target: otherModal.id, overlayPosition: 'center' },
              ],
            },
          ],
        }
        setSketchFlowOverlay(draft, inst2, { toggle: true })
      }
    })

    const instances = Object.values(editor.state.doc.nodes).filter(n => !!n.instance && !n.instanceOrigin)
    expect(instances).toHaveLength(2)
    const [inst1Before, inst2Before] = instances

    editor.change('关闭覆盖层', draft => {
      setSketchOverlay(draft, modal.id, undefined)
    })

    const after = editor.state.doc
    expect(sketchOverlay(after, after.nodes[modal.id])).toBeUndefined()
    expect(sketchOverlay(after, after.nodes[otherModal.id])).toBeDefined()

    const inst1After = after.nodes[inst1Before.id]
    const rootInteractions1 = inst1After.instance?.overrides.$root?.prototypeInteractions as Array<{
      actions: Array<{ kind: string; target?: string; overlayPosition?: string }>
      endActions?: Array<{
        thenActions?: Array<{ kind: string; target?: string; overlayPosition?: string }>
        elseActions?: Array<{ kind: string; target?: string; overlayPosition?: string }>
      }>
    }>
    expect(rootInteractions1[0].actions[0]).toEqual({ kind: 'navigate', target: modal.id })
    expect(rootInteractions1[0].endActions?.[0].thenActions?.[0]).toEqual({ kind: 'navigate', target: modal.id })
    expect(rootInteractions1[0].endActions?.[0].elseActions?.[0]).toEqual({ kind: 'navigate', target: modal.id })
    expect(sketchFlowOverlay(after, inst1After)).toBeUndefined()

    const btnKey = after.nodes[innerBtn.id].componentKey ?? innerBtn.id
    const childInteractions1 = inst1After.instance?.overrides[btnKey]?.prototypeInteractions as Array<{
      actions: Array<{ kind: string; target?: string; overlayPosition?: string }>
    }>
    expect(childInteractions1[0].actions[0]).toEqual({ kind: 'navigate', target: modal.id })

    const inst2After = after.nodes[inst2Before.id]
    const rootInteractions2 = inst2After.instance?.overrides.$root?.prototypeInteractions as Array<{
      actions: Array<{ kind: string; target?: string; overlayPosition?: string }>
    }>
    expect(rootInteractions2[0].actions[0]).toEqual({ kind: 'navigate', target: modal.id })
    expect(rootInteractions2[0].actions[1]).toEqual({ kind: 'overlay', target: otherModal.id, overlayPosition: 'center' })
    expect(sketchFlowOverlay(after, inst2After)).toEqual({ toggle: true })

    validateDocument(structuredClone(after))
  })

  test('sketchUnionDropOperands, prepareBooleanCreate, and Editor.group reject Sketch hotspots', () => {
    const doc = blank('HotspotBoolean')
    doc.schemaVersion = 39
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#3b82f6')]
    const hotspot = node('rectangle', 40, 40, 80, 60)
    doc.nodes[rect.id] = rect
    doc.nodes[hotspot.id] = hotspot
    doc.pages[0].children = [rect.id, hotspot.id]
    authorSketchHotspot(doc, hotspot)
    expect(isSketchHotspot(doc, hotspot)).toBe(true)

    // Layer-list auto-union rejects hotspot as dragged or target operand.
    expect(sketchUnionDropOperands(doc, doc.pages[0].id, [hotspot.id], rect.id)).toBeUndefined()
    expect(sketchUnionDropOperands(doc, doc.pages[0].id, [rect.id], hotspot.id)).toBeUndefined()

    // Direct boolean create rejects hotspot under both admission policies.
    for (const policy of ['existing-fill', 'verified-fill'] as const) {
      let caught: unknown
      try {
        prepareBooleanCreate(doc, [hotspot.id, rect.id], { operation: 'union' }, { fresh: true }, policy)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(SelectionCommandError)
      expect((caught as SelectionCommandError).code).toBe('unsupported_boolean_operand')
    }

    // Editor.group boolean commands refuse combining hotspot + shape.
    const editor = makeEditor(doc)
    editor.select([hotspot.id, rect.id])
    const versionBefore = editor.state.version
    for (const op of ['union', 'subtract', 'intersect', 'exclude'] as const) {
      expect(editor.group(false, op)).toMatchObject({ status: 'rejected', code: 'unsupported_boolean_operand' })
    }
    expect(editor.state.version).toBe(versionBefore)
    expect(isSketchHotspot(editor.state.doc, editor.state.doc.nodes[hotspot.id])).toBe(true)
    expect(editor.state.doc.pages[0].children).toEqual([rect.id, hotspot.id])
    validateDocument(structuredClone(editor.state.doc))
  })
})

// ============================================================================
// #7301 — Variant name sync migrates componentVariants.* bindings & axis order
// ============================================================================
describe('#7301 syncVariantPropertiesFromName migrates variant bindings and component-set axis metadata', () => {
  function variantSetWithBindingsFixture() {
    const doc = blank('VariantRename')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    doc.designSystem.collections.col1 = { name: 'UI', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.col1 = 'Default'
    doc.designSystem.variables['var-state'] = {
      name: 'stateVar',
      collection: 'col1',
      kind: 'string',
      values: { Default: 'Hover' },
    }

    const set = node('section', 0, 0, 320, 120)
    set.name = 'Button'
    set.componentSet = true

    const v1 = node('frame', 20, 20, 100, 44)
    v1.name = 'State=Default, Size=Small'
    v1.component = { variants: { State: 'Default', Size: 'Small' }, properties: {} }

    const v2 = node('frame', 160, 20, 100, 44)
    v2.name = 'State=Hover, Size=Small'
    v2.component = { variants: { State: 'Hover', Size: 'Small' }, properties: {} }

    set.children = [v1.id, v2.id]
    doc.nodes[set.id] = set
    doc.nodes[v1.id] = v1
    doc.nodes[v2.id] = v2
    doc.pages[0].children = [set.id]

    setVariantAxisOrder(doc, set, ['State', 'Size'])
    setSketchNodeBinding(
      doc,
      set,
      SKETCH_VARIANT_PROPERTIES,
      JSON.stringify([
        { name: 'State', values: [{ name: 'Default' }, { name: 'Hover' }] },
        { name: 'Size', values: [{ name: 'Small' }] },
      ]),
    )
    return { doc, set, v1, v2 }
  }

  test('Cmd+R batch rename with bound componentVariants.* commits cleanly through Rust WASM and keeps axis order intact', () => {
    const { doc, set, v1, v2 } = variantSetWithBindingsFixture()
    const editor = makeEditor(doc)
    let instId = ''
    editor.change('插入实例并绑定变体轴', draft => {
      instId = insertInstance(draft, v1.id, draft.pages[0].id, { x: 20, y: 180 })
      draft.nodes[instId].bindings = { 'componentVariants.State': 'var-state' }
    })

    const plan = planBatchRename(editor.state.doc, editor.state.page, [v1.id, v2.id], {
      find: 'State=',
      replace: 'Status=',
      tokenSyntax: 'figma',
    })
    const result = editor.change('批量重命名', draft => {
      applyBatchRename(draft, plan)
    })

    expect(result.status).toBe('committed')
    const after = editor.state.doc
    expect(after.nodes[v1.id].component?.variants).toEqual({ Status: 'Default', Size: 'Small' })
    expect(after.nodes[v2.id].component?.variants).toEqual({ Status: 'Hover', Size: 'Small' })
    expect(after.nodes[instId].bindings?.['componentVariants.Status']).toBe('var-state')
    expect(after.nodes[instId].bindings?.['componentVariants.State']).toBeUndefined()
    // Axis order stays ["Status", "Size"] instead of inverting to ["Size", "Status"].
    expect(JSON.parse(readSketchNodeBinding(after, after.nodes[set.id], FIGMA_VARIANT_AXIS_ORDER) ?? '[]')).toEqual([
      'Status',
      'Size',
    ])
    const catalog = JSON.parse(readSketchNodeBinding(after, after.nodes[set.id], SKETCH_VARIANT_PROPERTIES) ?? '[]') as Array<{
      name: string
      values: Array<{ name: string }>
    }>
    expect(catalog.map(entry => entry.name)).toEqual(['Status', 'Size'])
    expect(variantAxisOrder(after, after.nodes[set.id], after.nodes[v1.id].component?.variants ?? {})).toEqual([
      'Status',
      'Size',
    ])
    validateDocument(structuredClone(after))
  })

  test('Cmd+R batch rename without instance bindings updates figmaVariantAxisOrder and sketchVariantProperties cleanly', () => {
    const { doc, set, v1, v2 } = variantSetWithBindingsFixture()
    const editor = makeEditor(doc)

    const plan = planBatchRename(editor.state.doc, editor.state.page, [v1.id, v2.id], {
      find: 'State=',
      replace: 'Status=',
      tokenSyntax: 'figma',
    })
    const result = editor.change('批量重命名', draft => {
      applyBatchRename(draft, plan)
    })

    expect(result.status).toBe('committed')
    const after = editor.state.doc
    expect(variantAxisOrder(after, after.nodes[set.id], after.nodes[v1.id].component?.variants ?? {})).toEqual([
      'Status',
      'Size',
    ])
    const catalog = JSON.parse(readSketchNodeBinding(after, after.nodes[set.id], SKETCH_VARIANT_PROPERTIES) ?? '[]') as Array<{
      name: string
    }>
    expect(catalog.map(entry => entry.name)).toEqual(['Status', 'Size'])
    validateDocument(structuredClone(after))
  })

  test('single-layer rename on a 1-variant set migrates componentVariants.* binding and updates set axis metadata, and batch axis removal drops stale bindings/metadata', () => {
    // 1. Single-layer rename on a 1-variant ComponentSet
    const doc1 = blank('SingleVariantRename')
    doc1.schemaVersion = 39
    doc1.designSystem = emptySystem()
    doc1.designSystem.collections.col1 = { name: 'UI', modes: ['Default'], defaultMode: 'Default' }
    doc1.designSystem.activeModes.col1 = 'Default'
    doc1.designSystem.variables['var-state'] = {
      name: 'stateVar',
      collection: 'col1',
      kind: 'string',
      values: { Default: 'Default' },
    }
    const set1 = node('section', 0, 0, 200, 100)
    set1.name = 'Tag'
    set1.componentSet = true
    const onlyV = node('frame', 20, 20, 100, 44)
    onlyV.name = 'State=Default, Size=Small'
    onlyV.component = { variants: { State: 'Default', Size: 'Small' }, properties: {} }
    set1.children = [onlyV.id]
    doc1.nodes[set1.id] = set1
    doc1.nodes[onlyV.id] = onlyV
    doc1.pages[0].children = [set1.id]
    setVariantAxisOrder(doc1, set1, ['State', 'Size'])
    setSketchNodeBinding(
      doc1,
      set1,
      SKETCH_VARIANT_PROPERTIES,
      JSON.stringify([
        { name: 'State', values: [{ name: 'Default' }] },
        { name: 'Size', values: [{ name: 'Small' }] },
      ]),
    )
    const ed1 = makeEditor(doc1)
    let instId = ''
    ed1.change('插入实例并绑定', draft => {
      instId = insertInstance(draft, onlyV.id, draft.pages[0].id, { x: 20, y: 150 })
      draft.nodes[instId].bindings = { 'componentVariants.State': 'var-state' }
    })

    const r1 = ed1.change('单层重命名变体', draft => {
      draft.nodes[onlyV.id].name = 'Status=Default, Size=Small'
      syncVariantPropertiesFromName(draft, onlyV.id)
    })
    expect(r1.status).toBe('committed')
    expect(ed1.state.doc.nodes[instId].bindings?.['componentVariants.Status']).toBe('var-state')
    expect(ed1.state.doc.nodes[instId].bindings?.['componentVariants.State']).toBeUndefined()
    expect(variantAxisOrder(ed1.state.doc, ed1.state.doc.nodes[set1.id], ed1.state.doc.nodes[onlyV.id].component?.variants ?? {})).toEqual([
      'Status',
      'Size',
    ])
    validateDocument(structuredClone(ed1.state.doc))

    // 2. Batch rename removing an axis across all variants cleans bindings and metadata
    const { doc: doc2, set: set2, v1, v2 } = variantSetWithBindingsFixture()
    v2.name = 'State=Hover, Size=Large'
    v2.component = { variants: { State: 'Hover', Size: 'Large' }, properties: {} }
    const ed2 = makeEditor(doc2)
    let inst2Id = ''
    ed2.change('插入实例并绑定', draft => {
      inst2Id = insertInstance(draft, v1.id, draft.pages[0].id, { x: 20, y: 180 })
      draft.nodes[inst2Id].bindings = { 'componentVariants.State': 'var-state' }
    })
    const dropPlan = planBatchRename(ed2.state.doc, ed2.state.page, [v1.id, v2.id], {
      find: 'State=\\w+, ',
      replace: '',
      useRegex: true,
      tokenSyntax: 'figma',
    })
    // Rename both variants to drop State cleanly in one atomic batch
    const r2 = ed2.change('移除变体轴', draft => {
      draft.nodes[v1.id].name = 'Size=Small'
      syncVariantPropertiesFromName(draft, v1.id)
      draft.nodes[v2.id].name = 'Size=Large'
      syncVariantPropertiesFromName(draft, v2.id)
    })
    expect(dropPlan.entries.length).toBe(2)
    expect(r2.status).toBe('committed')
    expect(ed2.state.doc.nodes[inst2Id].bindings?.['componentVariants.State']).toBeUndefined()
    expect(JSON.parse(readSketchNodeBinding(ed2.state.doc, ed2.state.doc.nodes[set2.id], FIGMA_VARIANT_AXIS_ORDER) ?? '[]')).toEqual(['Size'])
    const catalog2 = JSON.parse(readSketchNodeBinding(ed2.state.doc, ed2.state.doc.nodes[set2.id], SKETCH_VARIANT_PROPERTIES) ?? '[]') as Array<{
      name: string
    }>
    expect(catalog2.map(entry => entry.name)).toEqual(['Size'])
    validateDocument(structuredClone(ed2.state.doc))
  })
})

// ============================================================================
// #7300 — Quad transform deduplicates ancestor+descendant and rejects
//         non-absolute auto-layout flow children
// ============================================================================
describe('#7300 requestQuadTransform deduplication and auto-layout flow rejection', () => {
  test('parent+child dual selection transforms only top ancestor without compounding M^2 on child', () => {
    const doc = blank('QuadDedup')
    const frame = node('frame', 0, 0, 200, 200)
    const child = node('rectangle', 50, 50, 50, 50)
    child.fills = [paint('#facc15')]
    frame.fills = [paint('#3b82f6')]
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([frame.id, child.id])
    expect(requestQuadTransform(editor)).toBe(true)
    moveQuadCorner(editor, 1, { x: 250, y: 0 })
    endQuadTransform(editor)

    const after = editor.state.doc
    const parents = editor.parentMap(after)
    const wmFrame = worldMatrix(after, frame.id, parents)
    const wmChild = worldMatrix(after, child.id, parents)
    expect(wmFrame[0]).toBeCloseTo(1.25, 5)
    expect(wmFrame[2]).toBeCloseTo(-0.25, 5)
    // Child local transform stays untouched; world matrix matches parent once (not 1.5625 / -0.5625).
    expect(after.nodes[child.id].transform).toEqual([1, 0, 0, 1, 50, 50])
    expect(wmChild[0]).toBeCloseTo(1.25, 5)
    expect(wmChild[2]).toBeCloseTo(-0.25, 5)
    validateDocument(structuredClone(after))
  })

  test('auto-layout flow children are rejected alone and in multi-selection, while absolute children and parent frames stay allowed', () => {
    const doc = blank('QuadAutoLayout')
    const al = node('frame', 0, 0, 240, 120)
    al.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const flowChild = node('rectangle', 0, 0, 40, 40)
    flowChild.fills = [paint('#10b981')]
    const absChild = node('rectangle', 140, 20, 40, 40)
    absChild.fills = [paint('#f97316')]
    absChild.sizing = { ...defaultSizing(), absolute: true }
    const freeRect = node('rectangle', 300, 0, 60, 60)
    freeRect.fills = [paint('#6366f1')]
    const lockedRect = node('rectangle', 400, 0, 60, 60)
    lockedRect.locked = true
    al.children = [flowChild.id, absChild.id]
    for (const item of [al, flowChild, absChild, freeRect, lockedRect]) doc.nodes[item.id] = item
    doc.pages[0].children = [al.id, freeRect.id, lockedRect.id]

    const editor = makeEditor(doc)

    // Non-absolute flow child rejected alone.
    editor.select([flowChild.id])
    expect(requestQuadTransform(editor)).toBe(false)

    // Non-absolute flow child rejected atomically in multi-selection.
    editor.select([freeRect.id, flowChild.id])
    expect(requestQuadTransform(editor)).toBe(false)

    // Mixed locked + unlocked selection rejected atomically.
    editor.select([freeRect.id, lockedRect.id])
    expect(requestQuadTransform(editor)).toBe(false)

    // Absolute child inside auto-layout is allowed.
    editor.select([absChild.id])
    expect(requestQuadTransform(editor)).toBe(true)
    cancelQuadTransform(editor)

    // Auto-layout frame + its flow child deduplicates to [al.id] and is allowed.
    editor.select([al.id, flowChild.id])
    expect(requestQuadTransform(editor)).toBe(true)
    cancelQuadTransform(editor)
  })
})

// ============================================================================
// #7299 — editMultiEditText detaches host componentOverrides.<propId> binding
// ============================================================================
describe('#7299 editMultiEditText unbinds componentOverrides.<propId> on direct and nested instances', () => {
  test('batch text edit persists across variable-bound and literal-overridden component instances without snapping back', () => {
    const doc = blank('MultiEditBoundProp')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    doc.designSystem.collections.col1 = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.col1 = 'Default'
    doc.designSystem.variables['var-label'] = {
      name: 'ctaLabel',
      collection: 'col1',
      kind: 'string',
      values: { Default: 'Bound CTA' },
    }

    const button = node('frame', 0, 0, 140, 44)
    button.name = 'Button'
    const label = node('text', 12, 10, 116, 24)
    label.name = 'Label'
    label.text = 'Default'
    label.textStyle = defaultTextStyle()
    button.children = [label.id]
    doc.nodes[button.id] = button
    doc.nodes[label.id] = label
    doc.pages[0].children = [button.id]
    stampKeys(doc, button.id)
    const labelKey = label.componentKey ?? label.id
    button.component = {
      variants: {},
      properties: {
        'prop-label': { name: 'Label', kind: 'text', defaultValue: 'Default', targetKey: labelKey },
      },
    }

    const editor = makeEditor(doc)
    let inst1Id = ''
    let inst2Id = ''
    editor.change('插入实例并配置文本属性与变量绑定', draft => {
      inst1Id = insertInstance(draft, button.id, draft.pages[0].id, { x: 0, y: 80 })
      inst2Id = insertInstance(draft, button.id, draft.pages[0].id, { x: 180, y: 80 })
      const inst1 = draft.nodes[inst1Id]
      const inst2 = draft.nodes[inst2Id]
      if (inst1?.instance) inst1.instance.propertyValues['prop-label'] = 'Custom Prop Value'
      if (inst2) inst2.bindings = { 'componentOverrides.prop-label': 'var-label' }
    })

    const inst1TxtId = editor.state.doc.nodes[inst1Id].children[0]
    const inst2TxtId = editor.state.doc.nodes[inst2Id].children[0]
    expect(editor.state.doc.nodes[inst1TxtId].text).toBe('Custom Prop Value')
    expect(editor.state.doc.nodes[inst2TxtId].text).toBe('Bound CTA')

    const outcome = editMultiEditText(editor, [inst1TxtId, inst2TxtId], 'Multi Edited!')
    expect(outcome.applied).toBe(true)

    const after = editor.state.doc
    expect(after.nodes[inst1TxtId].text).toBe('Multi Edited!')
    expect(after.nodes[inst2TxtId].text).toBe('Multi Edited!')
    expect(after.nodes[inst2Id].bindings?.['componentOverrides.prop-label']).toBeUndefined()
    expect(after.nodes[inst2Id].instance?.propertyValues['prop-label']).toBe('Multi Edited!')
    validateDocument(structuredClone(after))
  })

  test('batch text edit also unbinds nested instance outer override componentOverrides.<propId>', () => {
    const doc = blank('MultiEditNestedBoundProp')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    doc.designSystem.collections.col1 = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.col1 = 'Default'
    doc.designSystem.variables['var-label'] = {
      name: 'ctaLabel',
      collection: 'col1',
      kind: 'string',
      values: { Default: 'Nested Bound' },
    }

    const innerMaster = node('frame', 0, 0, 120, 40)
    innerMaster.name = 'InnerBtn'
    const innerLabel = node('text', 8, 8, 100, 24)
    innerLabel.name = 'Label'
    innerLabel.text = 'Inner'
    innerLabel.textStyle = defaultTextStyle()
    innerMaster.children = [innerLabel.id]
    doc.nodes[innerMaster.id] = innerMaster
    doc.nodes[innerLabel.id] = innerLabel
    doc.pages[0].children = [innerMaster.id]
    stampKeys(doc, innerMaster.id)
    const labelKey = innerLabel.componentKey ?? innerLabel.id
    innerMaster.component = {
      variants: {},
      properties: {
        'prop-inner': { name: 'Label', kind: 'text', defaultValue: 'Inner', targetKey: labelKey },
      },
    }

    const outerMaster = node('frame', 0, 80, 200, 80)
    outerMaster.name = 'Card'
    outerMaster.component = { variants: {}, properties: {} }
    doc.nodes[outerMaster.id] = outerMaster
    doc.pages[0].children.push(outerMaster.id)

    const editor = makeEditor(doc)
    let nestedSlotKey = ''
    let outerInstId = ''
    editor.change('构建嵌套组件实例并绑定外层覆写变量', draft => {
      const nestedInMasterId = insertInstance(draft, innerMaster.id, draft.pages[0].id, { x: 16, y: 16 }, outerMaster.id)
      stampKeys(draft, outerMaster.id)
      nestedSlotKey = draft.nodes[nestedInMasterId].componentKey ?? nestedInMasterId
      outerInstId = insertInstance(draft, outerMaster.id, draft.pages[0].id, { x: 0, y: 200 })
      const outerInst = draft.nodes[outerInstId]
      if (outerInst?.instance) {
        outerInst.instance.overrides[nestedSlotKey] = {
          bindings: { 'componentOverrides.prop-inner': 'var-label' },
        }
      }
    })

    const nestedInstId = editor.state.doc.nodes[outerInstId].children[0]
    const nestedTxtId = editor.state.doc.nodes[nestedInstId].children[0]
    expect(editor.state.doc.nodes[nestedTxtId].text).toBe('Nested Bound')

    const outcome = editMultiEditText(editor, [nestedTxtId], 'Updated Nested!')
    expect(outcome.applied).toBe(true)
    expect(editor.state.doc.nodes[nestedTxtId].text).toBe('Updated Nested!')
    const outerSlotBindings = editor.state.doc.nodes[outerInstId].instance?.overrides[nestedSlotKey]?.bindings as Record<string, string> | undefined
    expect(outerSlotBindings?.['componentOverrides.prop-inner']).toBeUndefined()
    validateDocument(structuredClone(editor.state.doc))
  })
})

// ============================================================================
// #7298 — applyCanvasBoldItalicToggle respects disabledOverrideFields and
//         rejects mixed locked+unlocked text atomically
// ============================================================================
describe('#7298 applyCanvasBoldItalicToggle override lock and atomic locked-selection guards', () => {
  test('blocks Cmd+B / Cmd+I on Sketch symbol instance text when textStyle override is disabled or allowsOverrides is false', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('SymbolStyleLock')
    doc.schemaVersion = 39
    const master = node('frame', 0, 0, 180, 56)
    master.name = 'Badge'
    master.component = { variants: {}, properties: {} }
    const title = node('text', 12, 12, 156, 32)
    title.name = 'Title'
    title.text = 'Hello'
    title.textStyle = { ...defaultTextStyle(), weight: 400, italic: false }
    master.children = [title.id]
    doc.nodes[master.id] = master
    doc.nodes[title.id] = title
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    writeSketchSourceOverrides(doc, master, [
      { _class: 'overrideProperty', overrideName: `${title.id}_stringValue`, canOverride: false },
      { _class: 'overrideProperty', overrideName: `${title.id}_textStyle`, canOverride: false },
    ])

    const editor = makeEditor(doc)
    let instId = ''
    editor.change('插入符号实例', draft => {
      instId = insertInstance(draft, master.id, draft.pages[0].id, { x: 240, y: 0 })
    })
    const instTxtId = editor.state.doc.nodes[instId].children[0]
    const versionBefore = editor.state.version

    expect(applyCanvasBoldItalicToggle(editor, [instTxtId], 'bold', '加粗')).toBe(false)
    expect(applyCanvasBoldItalicToggle(editor, [instTxtId], 'italic', '斜体')).toBe(false)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[instTxtId].textStyle?.weight).toBe(400)
    expect(editor.state.doc.nodes[instTxtId].textStyle?.italic ?? false).toBe(false)
    expect(editor.state.doc.nodes[instTxtId].textRuns).toBeUndefined()
    expect(editor.state.doc.nodes[instId].instance?.overrides).toEqual({})

    // Re-enabling textStyle override allows Cmd+B / Cmd+I again.
    editor.change('允许文本样式覆写', draft => {
      writeSketchSourceOverrides(draft, draft.nodes[master.id], [
        { _class: 'overrideProperty', overrideName: `${title.id}_stringValue`, canOverride: false },
        { _class: 'overrideProperty', overrideName: `${title.id}_textStyle`, canOverride: true },
      ])
    })
    expect(applyCanvasBoldItalicToggle(editor, [instTxtId], 'bold', '加粗')).toBe(true)
    expect(editor.state.doc.nodes[instTxtId].textStyle?.weight).toBe(700)
    validateDocument(structuredClone(editor.state.doc))
  })

  test('atomically rejects mixed locked+unlocked and ancestor-locked+unlocked text selections', () => {
    const doc = blank('MixedLockedText')
    const lockedText = node('text', 0, 0, 120, 32)
    lockedText.text = 'Locked'
    lockedText.locked = true
    lockedText.textStyle = { ...defaultTextStyle(), weight: 400, italic: false }

    const unlockedText = node('text', 0, 50, 120, 32)
    unlockedText.text = 'Unlocked'
    unlockedText.textStyle = { ...defaultTextStyle(), weight: 400, italic: false }

    const lockedGroup = node('frame', 0, 120, 160, 60)
    lockedGroup.locked = true
    const childInLockedGroup = node('text', 10, 10, 120, 32)
    childInLockedGroup.text = 'NestedLocked'
    childInLockedGroup.textStyle = { ...defaultTextStyle(), weight: 400, italic: false }
    lockedGroup.children = [childInLockedGroup.id]

    for (const item of [lockedText, unlockedText, lockedGroup, childInLockedGroup]) doc.nodes[item.id] = item
    doc.pages[0].children = [lockedText.id, unlockedText.id, lockedGroup.id]

    const editor = makeEditor(doc)
    const versionBefore = editor.state.version

    expect(applyCanvasBoldItalicToggle(editor, [lockedText.id, unlockedText.id], 'bold', '加粗')).toBe(false)
    expect(applyCanvasBoldItalicToggle(editor, [lockedText.id, unlockedText.id], 'italic', '斜体')).toBe(false)
    expect(applyCanvasBoldItalicToggle(editor, [childInLockedGroup.id, unlockedText.id], 'bold', '加粗')).toBe(false)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[unlockedText.id].textStyle?.weight).toBe(400)
    expect(editor.state.doc.nodes[unlockedText.id].textStyle?.italic).toBe(false)
  })
})

// ============================================================================
// #7296 — Protected pages (external libraries, Figma internal, Sketch aux)
//         blocked by canDeletePage, Editor.removePage, and removePagesAtomic
// ============================================================================
describe('#7296 protected library, internal, and auxiliary pages cannot be deleted', () => {
  function protectedPagesFixture() {
    const doc = blank('ProtectedPages')
    doc.schemaVersion = 39
    const exploreId = doc.pages[0].id
    doc.pages[0].name = '探索画布'
    const page2Id = uid()
    const page3Id = uid()
    const libPageId = uid()
    const unusedLibPageId = uid()
    const internalPageId = uid()
    const auxPageId = uid()

    const libMaster = node('frame', 0, 0, 120, 40)
    libMaster.name = 'LibBtn'
    libMaster.component = { variants: {}, properties: {} }
    const unusedMaster = node('frame', 0, 0, 80, 40)
    unusedMaster.name = 'UnusedChip'
    unusedMaster.component = { variants: {}, properties: {} }
    doc.nodes[libMaster.id] = libMaster
    doc.nodes[unusedMaster.id] = unusedMaster

    doc.pages.push(
      { id: page2Id, name: 'Page 2', children: [], background: '#ffffff' },
      { id: page3Id, name: 'Page 3', children: [], background: '#ffffff' },
      { id: libPageId, name: 'External Library', children: [libMaster.id], background: '#ffffff' },
      { id: unusedLibPageId, name: 'Unused Library', children: [unusedMaster.id], background: '#ffffff' },
      { id: internalPageId, name: 'Internal Only Canvas', children: [], background: '#ffffff' },
      { id: auxPageId, name: 'Sketch Aux', children: [], background: '#ffffff' },
    )
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        'lib-ext': {
          name: 'External Library',
          version: 1,
          digest: 'digest-lib-ext',
          pageId: libPageId,
          componentIds: [libMaster.id],
          nodeMap: { [libMaster.id]: libMaster.id },
        },
        'lib-unused': {
          name: 'Unused Library',
          version: 1,
          digest: 'digest-lib-unused',
          pageId: unusedLibPageId,
          componentIds: [unusedMaster.id],
          nodeMap: { [unusedMaster.id]: unusedMaster.id },
        },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: [internalPageId] },
        sketchAuxiliaryPages: { [auxPageId]: { kind: 'symbols' } },
      },
    }
    return { doc, exploreId, page2Id, page3Id, libPageId, unusedLibPageId, internalPageId, auxPageId, libMaster }
  }

  test('canDeletePage, Editor.removePage, and removePagesAtomic atomically refuse library, internal, and auxiliary pages', () => {
    const {
      doc, exploreId, page2Id, page3Id, libPageId, unusedLibPageId, internalPageId, auxPageId, libMaster,
    } = protectedPagesFixture()
    const editor = makeEditor(doc)
    let instId = ''
    editor.change('插入外部库实例', draft => {
      instId = insertInstance(draft, libMaster.id, exploreId, { x: 40, y: 40 })
    })

    const cur = editor.state.doc
    expect(isProtectedPage(cur, libPageId)).toBe(true)
    expect(isProtectedPage(cur, unusedLibPageId)).toBe(true)
    expect(isProtectedPage(cur, internalPageId)).toBe(true)
    expect(isProtectedPage(cur, auxPageId)).toBe(true)
    expect(isProtectedPage(cur, page2Id)).toBe(false)

    expect(canDeletePage(cur, libPageId)).toBe(false)
    expect(canDeletePage(cur, unusedLibPageId)).toBe(false)
    expect(canDeletePage(cur, internalPageId)).toBe(false)
    expect(canDeletePage(cur, auxPageId)).toBe(false)
    expect(canDeletePage(cur, page2Id)).toBe(true)

    const pageIdsBefore = cur.pages.map(p => p.id)

    // Batch deletion mixing a normal page with any protected page fails closed atomically.
    expect(removePagesAtomic(editor, [page2Id, libPageId])).toBe(false)
    expect(removePagesAtomic(editor, [page2Id, unusedLibPageId])).toBe(false)
    expect(removePagesAtomic(editor, [page2Id, internalPageId])).toBe(false)
    expect(removePagesAtomic(editor, [page2Id, auxPageId])).toBe(false)

    // Single-page Editor.removePage also blocks every protected page.
    expect(editor.removePage(libPageId)).toBe(false)
    expect(editor.removePage(unusedLibPageId)).toBe(false)
    expect(editor.removePage(internalPageId)).toBe(false)
    expect(editor.removePage(auxPageId)).toBe(false)

    // Nothing was deleted, masters survived, instance stayed attached, libraries remain intact.
    expect(editor.state.doc.pages.map(p => p.id)).toEqual(pageIdsBefore)
    expect(editor.state.doc.nodes[libMaster.id]).toBeDefined()
    expect(editor.state.doc.nodes[instId].instance?.componentId).toBe(libMaster.id)
    expect(editor.state.doc.designSystem?.libraries['lib-ext'].pageId).toBe(libPageId)
    expect(editor.state.doc.designSystem?.libraries['lib-unused'].pageId).toBe(unusedLibPageId)

    // Deleting two normal user pages still works atomically while leaving Explore + protected pages intact.
    expect(removePagesAtomic(editor, [page2Id, page3Id])).toBe(true)
    expect(editor.state.doc.pages.map(p => p.id)).toEqual([
      exploreId,
      libPageId,
      unusedLibPageId,
      internalPageId,
      auxPageId,
    ])
    // Now Explore is the sole remaining visible real page -> cannot be deleted either.
    expect(canDeletePage(editor.state.doc, exploreId)).toBe(false)
    expect(editor.removePage(exploreId)).toBe(false)
    validateDocument(structuredClone(editor.state.doc))
  })
})

// ============================================================================
// #7295 — ComponentSet variants align mutually (not to set border), atomic lock
//         check in multiFrameAlignPatches, and rotated parent frame local alignment
// ============================================================================
describe('#7295 variant mutual alignment, atomic lock check, and rotated frame local alignment', () => {
  test('selecting multiple variants (including via Q) aligns them to union bounds instead of snapping to ComponentSet border (0, 0)', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('VariantAlign')
    const set = node('section', 0, 0, 500, 200)
    set.name = 'Button'
    set.componentSet = true
    const v1 = node('frame', 20, 30, 100, 60)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const v2 = node('frame', 160, 50, 100, 60)
    v2.name = 'State=Hover'
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    const v3 = node('frame', 300, 40, 100, 60)
    v3.name = 'State=Pressed'
    v3.component = { variants: { State: 'Pressed' }, properties: {} }
    set.children = [v1.id, v2.id, v3.id]
    for (const item of [set, v1, v2, v3]) doc.nodes[item.id] = item
    doc.pages[0].children = [set.id]

    const editor = makeEditor(doc)
    editor.select([v1.id])
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([v1.id, v2.id, v3.id])
    expect(isMultiFrameSelection(editor.state.doc, editor.state.selection)).toBe(false)

    // align-hcenter aligns to union center: union x in [20, 400], width 380, center 210 -> x = 160 (NOT ComponentSet center 200).
    const hcenter = arrangePatches(editor.state.doc, editor.state.page, [v1.id, v2.id, v3.id], 'align-hcenter')
    expect(hcenter?.[v1.id]?.transform[4]).toBeCloseTo(160, 5)
    expect(hcenter?.[v3.id]?.transform[4]).toBeCloseTo(160, 5)

    // align-top via command preserves top padding at y = 30 (NOT y = 0).
    await dispatchEditorCommand(editor, 'align-top')
    expect(editor.state.doc.nodes[v1.id].transform[5]).toBeCloseTo(30, 5)
    expect(editor.state.doc.nodes[v2.id].transform[5]).toBeCloseTo(30, 5)
    expect(editor.state.doc.nodes[v3.id].transform[5]).toBeCloseTo(30, 5)

    // align-left aligns to union left x = 20 (NOT x = 0).
    await dispatchEditorCommand(editor, 'align-left')
    expect(editor.state.doc.nodes[v1.id].transform[4]).toBeCloseTo(20, 5)
    expect(editor.state.doc.nodes[v2.id].transform[4]).toBeCloseTo(20, 5)
    expect(editor.state.doc.nodes[v3.id].transform[4]).toBeCloseTo(20, 5)
    validateDocument(structuredClone(editor.state.doc))
  })

  test('variants organized in nested sections inside the same ComponentSet also align mutually', () => {
    const doc = blank('NestedSectionVariants')
    const set = node('section', 0, 0, 500, 200)
    set.componentSet = true
    const subA = node('section', 10, 10, 200, 180)
    const subB = node('section', 240, 10, 200, 180)
    const v1 = node('frame', 20, 30, 100, 60)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const v2 = node('frame', 20, 60, 100, 60)
    v2.name = 'State=Hover'
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    subA.children = [v1.id]
    subB.children = [v2.id]
    set.children = [subA.id, subB.id]
    for (const item of [set, subA, subB, v1, v2]) doc.nodes[item.id] = item
    doc.pages[0].children = [set.id]

    expect(isMultiFrameSelection(doc, [v1.id, v2.id])).toBe(false)
    expect(multiFrameAlignPatches(doc, doc.pages[0].id, [v1.id, v2.id], 'align-top')).toBeNull()
  })

  test('multiFrameAlignPatches rejects locked selections atomically and aligns inside 45-degree rotated frames locally', () => {
    const doc = blank('RotatedMultiFrameAlign')
    const f1 = node('frame', 0, 0, 200, 200)
    const r1 = node('rectangle', 50, 50, 40, 40)
    r1.locked = true
    f1.children = [r1.id]

    const angle = Math.PI / 4
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const f2 = node('frame', 400, 100, 200, 200)
    f2.transform = [cos, sin, -sin, cos, 400, 100] as Matrix
    const r2 = node('rectangle', 50, 50, 40, 40)
    f2.children = [r2.id]

    // Group inside rotated frame to also verify non-direct child local alignment.
    const g2 = node('group', 30, 20, 60, 60)
    const r2Nested = node('rectangle', 20, 30, 40, 40)
    g2.children = [r2Nested.id]
    f2.children.push(g2.id)

    for (const item of [f1, r1, f2, r2, g2, r2Nested]) doc.nodes[item.id] = item
    doc.pages[0].children = [f1.id, f2.id]

    // 1. Mixed locked + unlocked fails closed atomically.
    expect(arrangePatches(doc, doc.pages[0].id, [r1.id, r2.id], 'align-left')).toBeNull()
    expect(multiFrameAlignPatches(doc, doc.pages[0].id, [r1.id, r2.id], 'align-left')).toBeNull()

    // 2. Ancestor-locked parent frame also fails closed atomically.
    r1.locked = false
    f1.locked = true
    expect(arrangePatches(doc, doc.pages[0].id, [r1.id, r2.id], 'align-left')).toBeNull()

    // 3. Unlocked: aligns r2 inside 45-degree rotated f2's local [0, 200] x [0, 200] coordinates.
    f1.locked = false
    const left = arrangePatches(doc, doc.pages[0].id, [r1.id, r2.id], 'align-left')
    expect(left?.[r1.id]?.transform[4]).toBeCloseTo(0, 5)
    expect(left?.[r1.id]?.transform[5]).toBeCloseTo(50, 5)
    expect(left?.[r2.id]?.transform[4]).toBeCloseTo(0, 5)
    expect(left?.[r2.id]?.transform[5]).toBeCloseTo(50, 5)

    const right = arrangePatches(doc, doc.pages[0].id, [r1.id, r2.id], 'align-right')
    expect(right?.[r2.id]?.transform[4]).toBeCloseTo(160, 5)
    expect(right?.[r2.id]?.transform[5]).toBeCloseTo(50, 5)

    const hcenter = arrangePatches(doc, doc.pages[0].id, [r1.id, r2.id], 'align-hcenter')
    expect(hcenter?.[r2.id]?.transform[4]).toBeCloseTo(80, 5)
    expect(hcenter?.[r2.id]?.transform[5]).toBeCloseTo(50, 5)

    const top = arrangePatches(doc, doc.pages[0].id, [r1.id, r2.id], 'align-top')
    expect(top?.[r2.id]?.transform[4]).toBeCloseTo(50, 5)
    expect(top?.[r2.id]?.transform[5]).toBeCloseTo(0, 5)

    const bottom = arrangePatches(doc, doc.pages[0].id, [r1.id, r2.id], 'align-bottom')
    expect(bottom?.[r2.id]?.transform[4]).toBeCloseTo(50, 5)
    expect(bottom?.[r2.id]?.transform[5]).toBeCloseTo(160, 5)

    // 4. Child inside group inside 45-degree rotated frame aligns cleanly to frame local left edge (x = 0 -> group local x = -30).
    const nestedLeft = arrangePatches(doc, doc.pages[0].id, [r1.id, r2Nested.id], 'align-left')
    expect(nestedLeft?.[r2Nested.id]?.transform[4]).toBeCloseTo(-30, 5)
    expect(nestedLeft?.[r2Nested.id]?.transform[5]).toBeCloseTo(30, 5)
  })
})
