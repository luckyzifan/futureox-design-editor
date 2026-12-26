import { afterEach, describe, expect, test } from 'vitest'
import { ALL_ASSETS_CONFLICT_REASON, planAllAssets } from './all-assets-plan'
import { runAllAssets } from './all-assets-run'
import { createEditorDesignAutomation } from './automation/index'
import { collectDocumentShaders } from './automation/shaders'
import { assignSlot, declareSlot } from './component-slots'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { blank, effect, node, paint, uid, validateDocument } from './model'
import { defaultShaderDefinition } from './shader-model'
import { createSliceFromLayer, slicePlacementBlocked } from './slice-from-layer'

const disposers: (() => void)[] = []
afterEach(() => {
  while (disposers.length) disposers.pop()?.()
})

describe('Issue #7431: collectDocumentShaders / shader.list / shader.get isolation and instance counting', () => {
  test('excludes protected pages and foreign/library styles and avoids double-counting instanceOrigin layers', async () => {
    const doc = blank('Shaders 7431')
    doc.schemaVersion = 44
    doc.designSystem = emptySystem()

    // Main visible page with a local component (containing sh_local + a content slot) and 2 instances.
    const comp = node('frame', 0, 0, 120, 80)
    comp.name = 'LocalCard'
    comp.component = { variants: {}, properties: {} }

    const compChild = node('rectangle', 10, 10, 40, 40)
    compChild.name = 'ShaderLayer'
    compChild.componentKey = 'shader_child'
    const shLocal = defaultShaderDefinition('sh_local', 'Local Shader')
    const localFill = paint('#3b82f6', 'shader')
    localFill.opacity = 0.9
    localFill.shader = shLocal
    compChild.fills = [localFill]

    const slotContainer = node('frame', 60, 10, 50, 50)
    slotContainer.name = 'BodySlot'
    slotContainer.componentKey = 'body_slot'
    comp.children = [compChild.id, slotContainer.id]

    const inst1 = node('frame', 200, 0, 120, 80)
    inst1.name = 'Card Instance 1'
    inst1.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }

    const inst2 = node('frame', 360, 0, 120, 80)
    inst2.name = 'Card Instance 2'
    const shOverride = defaultShaderDefinition('sh_override', 'Override Shader')
    const overrideFill = paint('#ef4444', 'shader')
    overrideFill.opacity = 0.9
    overrideFill.shader = shOverride
    inst2.instance = {
      componentId: comp.id,
      overrides: { shader_child: { fills: [overrideFill] } },
      propertyValues: {},
    }

    const slotUserRect = node('rectangle', 0, 0, 24, 24)
    slotUserRect.name = 'UserSlotShader'
    const shSlot = defaultShaderDefinition('sh_slot', 'Slot User Shader')
    slotUserRect.fills = [paint('#10b981', 'shader')]
    slotUserRect.fills[0].shader = shSlot

    // Protected pages: external library, Figma internal hidden, Sketch auxiliary.
    const libPageId = uid()
    const hiddenPageId = uid()
    const auxPageId = uid()

    const libMaster = node('frame', 0, 0, 64, 64)
    libMaster.name = 'ExtLibMaster'
    libMaster.component = { variants: {}, properties: {} }
    const libFill = paint('#6366f1', 'shader')
    libFill.opacity = 0.9
    libFill.shader = defaultShaderDefinition('sh_ext_lib', 'External Lib Shader')
    libMaster.fills = [libFill]

    // Instance of the external library master on the user page must not leak sh_ext_lib.
    const libInst = node('frame', 520, 0, 64, 64)
    libInst.name = 'ExtLibInstance'
    libInst.instance = { componentId: libMaster.id, overrides: {}, propertyValues: {} }

    const hiddenRect = node('rectangle', 0, 0, 40, 40)
    hiddenRect.name = 'HiddenShader'
    hiddenRect.effects = [effect('shader')]
    hiddenRect.effects[0].shader = defaultShaderDefinition('sh_hidden', 'Hidden Page Shader')

    const auxRect = node('rectangle', 0, 0, 40, 40)
    auxRect.name = 'AuxShader'
    auxRect.fills = [paint('#f59e0b', 'shader')]
    auxRect.fills[0].shader = defaultShaderDefinition('sh_aux', 'Aux Page Shader')

    for (const n of [comp, compChild, slotContainer, inst1, inst2, slotUserRect, libMaster, libInst, hiddenRect, auxRect]) {
      doc.nodes[n.id] = n
    }
    doc.pages[0].children = [comp.id, inst1.id, inst2.id, slotUserRect.id, libInst.id]
    doc.pages.push(
      { id: libPageId, name: 'ExtLib', children: [libMaster.id], background: '#ffffff' },
      { id: hiddenPageId, name: 'Internal', children: [hiddenRect.id], background: '#ffffff' },
      { id: auxPageId, name: 'Symbols', children: [auxRect.id], background: '#ffffff' },
    )

    declareSlot(doc, slotContainer.id, 'Body', 'body')

    // Local style + foreign/library styles.
    const localStyleFill = paint('#06b6d4', 'shader')
    localStyleFill.shader = defaultShaderDefinition('sh_local_style', 'Local Style Shader')
    const remoteStyleFill = paint('#8b5cf6', 'shader')
    remoteStyleFill.shader = defaultShaderDefinition('sh_remote_style', 'Remote Namespaced Shader')
    const installedStyleFill = paint('#ec4899', 'shader')
    installedStyleFill.shader = defaultShaderDefinition('sh_installed_style', 'Installed Style Shader')
    const foreignStyleFill = paint('#14b8a6', 'shader')
    foreignStyleFill.shader = defaultShaderDefinition('sh_foreign_style', 'Foreign Style Shader')

    doc.designSystem.styles = {
      st_local_shader: { kind: 'paint', name: 'LocalShaderStyle', value: [localStyleFill] },
      'lib1/st_remote_shader': { kind: 'paint', name: 'RemoteShaderStyle', value: [remoteStyleFill] },
      st_installed_shader: { kind: 'paint', name: 'InstalledShaderStyle', value: [installedStyleFill] },
      st_foreign_shader: { kind: 'paint', name: 'ForeignShaderStyle', value: [foreignStyleFill] },
    }
    doc.designSystem.libraries = {
      lib1: { name: 'ExtLib', version: 1, digest: 'd1', pageId: libPageId, componentIds: [libMaster.id], nodeMap: {} },
    }
    doc.designSystem.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [hiddenPageId] },
      sketchAuxiliaryPages: { [auxPageId]: 'Symbols' },
      sketchInstalledStyles: { st_installed_shader: 'lib1' },
      foreignLayerStyles: [{ localSharedStyle: { do_objectID: 'st_foreign_shader' } }],
    }

    // Boot real Rust WASM Editor to materialize instanceOrigin children, then assign user slot content.
    validateDocument(doc)
    const editor = new Editor(doc)
    disposers.push(() => editor.dispose())
    const assigned = editor.change('assign slot', draft => {
      assignSlot(draft, inst1.id, 'body', [slotUserRect.id])
    })
    expect(assigned.status).toBe('committed')
    validateDocument(editor.state.doc)

    // Sanity check: materialized instanceOrigin layers actually exist in the document.
    const derivedCount = Object.values(editor.state.doc.nodes).filter(n => Boolean(n.instanceOrigin)).length
    expect(derivedCount).toBeGreaterThanOrEqual(4)

    const collected = collectDocumentShaders(editor.state.doc)
    expect(collected.map(entry => ({ id: entry.shader.id, usageCount: entry.usageCount }))).toEqual([
      { id: 'sh_local', usageCount: 1 },
      { id: 'sh_local_style', usageCount: 1 },
      { id: 'sh_override', usageCount: 1 },
      { id: 'sh_slot', usageCount: 1 },
    ])

    const api = createEditorDesignAutomation(editor)
    disposers.push(() => api.dispose())
    const listed = await api.execute({ method: 'shader.list', params: {} })
    expect(listed.ok).toBe(true)
    if (!listed.ok) throw new Error('expected shader.list ok')
    const listedShaders = (listed.result as { shaders: Array<{ id: string; usageCount: number }> }).shaders
    expect(listedShaders.map(s => ({ id: s.id, usageCount: s.usageCount }))).toEqual([
      { id: 'sh_local', usageCount: 1 },
      { id: 'sh_local_style', usageCount: 1 },
      { id: 'sh_override', usageCount: 1 },
      { id: 'sh_slot', usageCount: 1 },
    ])

    for (const leakedId of ['sh_ext_lib', 'sh_hidden', 'sh_aux', 'sh_remote_style', 'sh_installed_style', 'sh_foreign_style']) {
      const got = await api.execute({ method: 'shader.get', params: { id: leakedId } })
      expect(got.ok, leakedId).toBe(false)
      if (!got.ok) expect(got.error.code, leakedId).toBe('not_found')
    }

    const gotLocal = await api.execute({ method: 'shader.get', params: { id: 'sh_local' } })
    expect(gotLocal.ok).toBe(true)
    if (gotLocal.ok) {
      expect((gotLocal.result as { shader: { usageCount: number } }).shader.usageCount).toBe(1)
    }
  })
})

describe('Issue #7415: createSliceFromLayer guards/slots and planAllAssets same-page collision contract', () => {
  test('createSliceFromLayer rejects protected pages, cross-page nodes, readOnly, and derived nodes while allowing user slotContents layers', () => {
    const doc = blank('Slices 7415')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()

    const page1Id = doc.pages[0].id
    const page2Id = uid()
    const libPageId = uid()
    const hiddenPageId = uid()
    const auxPageId = uid()

    // Component with a declared slot + an instance on page 1.
    const comp = node('frame', 0, 0, 160, 120)
    comp.name = 'CardComp'
    comp.component = { variants: {}, properties: {} }

    const derivedLeaf = node('rectangle', 8, 8, 30, 20)
    derivedLeaf.name = 'TemplateBadge'
    derivedLeaf.componentKey = 'badge_key'

    const slotDef = node('frame', 10, 40, 140, 70)
    slotDef.name = 'SlotDef'
    slotDef.componentKey = 'body_slot'
    comp.children = [derivedLeaf.id, slotDef.id]

    const outerInst = node('frame', 200, 50, 160, 120)
    outerInst.name = 'CardInst'
    outerInst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }

    // User-authored slot content: a group containing a child rect, plus a standalone direct slot root.
    const slotGroup = node('group', 5, 6, 80, 40)
    slotGroup.name = 'UserSlotGroup'
    const slotChild = node('rectangle', 4, 4, 32, 24)
    slotChild.name = 'UserSlotChild'
    slotChild.exportSettings = [{ id: 'slot-child-png', format: 'png', scale: 2, suffix: '@2x' }]
    slotGroup.children = [slotChild.id]

    const slotDirect = node('rectangle', 10, 10, 48, 28)
    slotDirect.name = 'UserSlotDirect'
    slotDirect.exportSettings = [{ id: 'slot-direct-png', format: 'png', scale: 1, suffix: '' }]

    // Cross-page and protected-page targets.
    const p2Icon = node('rectangle', 0, 0, 32, 32)
    p2Icon.name = 'Page2Icon'
    const libMaster = node('frame', 0, 0, 48, 48)
    libMaster.name = 'ExtLibMaster'
    libMaster.component = { variants: {}, properties: {} }
    const hiddenLayer = node('rectangle', 0, 0, 20, 20)
    hiddenLayer.name = 'HiddenLayer'
    const auxLayer = node('rectangle', 0, 0, 20, 20)
    auxLayer.name = 'AuxLayer'

    for (const n of [comp, derivedLeaf, slotDef, outerInst, slotGroup, slotChild, slotDirect, p2Icon, libMaster, hiddenLayer, auxLayer]) {
      doc.nodes[n.id] = n
    }
    doc.pages[0].children = [comp.id, outerInst.id, slotGroup.id, slotDirect.id]
    doc.pages.push(
      { id: page2Id, name: 'Page 2', children: [p2Icon.id], background: '#ffffff' },
      { id: libPageId, name: 'ExtLib', children: [libMaster.id], background: '#ffffff' },
      { id: hiddenPageId, name: 'Internal', children: [hiddenLayer.id], background: '#ffffff' },
      { id: auxPageId, name: 'Symbols', children: [auxLayer.id], background: '#ffffff' },
    )
    doc.designSystem.libraries = {
      lib1: { name: 'ExtLib', version: 1, digest: 'd1', pageId: libPageId, componentIds: [libMaster.id], nodeMap: {} },
    }
    doc.designSystem.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [hiddenPageId] },
      sketchAuxiliaryPages: { [auxPageId]: 'Symbols' },
    }

    declareSlot(doc, slotDef.id, 'Body', 'body')
    validateDocument(doc)

    const editor = new Editor(doc)
    disposers.push(() => editor.dispose())
    editor.change('assign slot contents', draft => {
      assignSlot(draft, outerInst.id, 'body', [slotGroup.id, slotDirect.id])
    })
    validateDocument(editor.state.doc)

    const activePageCountBefore = () => editor.state.doc.pages.find(p => p.id === page1Id)?.children.length ?? 0
    const initialCount = activePageCountBefore()

    // 1. Protected pages are blocked by both slicePlacementBlocked and createSliceFromLayer.
    for (const protectedNodeId of [libMaster.id, hiddenLayer.id, auxLayer.id]) {
      expect(slicePlacementBlocked(editor.state.doc, protectedNodeId), protectedNodeId).toBe(true)
      expect(createSliceFromLayer(editor, protectedNodeId), protectedNodeId).toBeUndefined()
    }
    expect(activePageCountBefore()).toBe(initialCount)

    // 2. Cross-page node on Page 2 is rejected while active page is Page 1 (no stray slice on Page 1).
    expect(editor.state.page).toBe(page1Id)
    expect(slicePlacementBlocked(editor.state.doc, p2Icon.id)).toBe(false)
    expect(createSliceFromLayer(editor, p2Icon.id)).toBeUndefined()
    expect(activePageCountBefore()).toBe(initialCount)

    // 3. Derived instanceOrigin node remains blocked.
    const derivedBadge = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInst.id && n.instanceOrigin.key === 'badge_key',
    )
    expect(derivedBadge).toBeDefined()
    if (derivedBadge) {
      expect(slicePlacementBlocked(editor.state.doc, derivedBadge.id)).toBe(true)
      expect(createSliceFromLayer(editor, derivedBadge.id)).toBeUndefined()
    }

    // 4. Read-only editor blocks slice creation even for a valid active-page layer.
    editor.setMutationRestriction('Read-only document')
    expect(createSliceFromLayer(editor, slotDirect.id)).toBeUndefined()
    expect(activePageCountBefore()).toBe(initialCount)
    editor.setMutationRestriction(undefined)

    // 5. User-authored direct slotContents root is allowed and creates a valid top-level page slice.
    expect(slicePlacementBlocked(editor.state.doc, slotDirect.id)).toBe(false)
    const directSliceId = createSliceFromLayer(editor, slotDirect.id)
    expect(directSliceId).toBeTruthy()
    if (directSliceId) {
      const directSlice = editor.state.doc.nodes[directSliceId]
      expect(directSlice?.kind).toBe('slice')
      expect(directSlice?.name).toBe('UserSlotDirect')
      expect(editor.state.doc.pages.find(p => p.id === page1Id)?.children).toContain(directSliceId)
    }
    validateDocument(editor.state.doc)

    // 6. Nested user-authored child inside a container in slotContents is allowed and creates a valid sibling slice inside slotGroup.
    expect(slicePlacementBlocked(editor.state.doc, slotChild.id)).toBe(false)
    const childSliceId = createSliceFromLayer(editor, slotChild.id)
    expect(childSliceId).toBeTruthy()
    if (childSliceId) {
      const childSlice = editor.state.doc.nodes[childSliceId]
      expect(childSlice?.kind).toBe('slice')
      expect(childSlice?.name).toBe('UserSlotChild')
      expect(childSlice?.exportSettings?.[0]?.scale).toBe(2)
      expect(editor.state.doc.nodes[slotGroup.id]?.children).toContain(childSliceId)
    }
    validateDocument(editor.state.doc)
  })

  test('planAllAssets(document) preserves same-page filename collisions when cross-page same-name assets exist', async () => {
    const doc = blank('Assets 7415')
    doc.schemaVersion = 10
    doc.pages[0].name = '页面 1'

    const p1IconA = node('rectangle', 0, 0, 24, 24)
    p1IconA.name = 'Icon'
    p1IconA.fills = [paint('#ef4444')]
    p1IconA.exportSettings = [{ id: 'p1-a', format: 'png', scale: 1, suffix: '' }]

    const p1IconB = node('rectangle', 40, 0, 24, 24)
    p1IconB.name = 'Icon'
    p1IconB.fills = [paint('#3b82f6')]
    p1IconB.exportSettings = [{ id: 'p1-b', format: 'png', scale: 1, suffix: '' }]

    const p2Icon = node('rectangle', 0, 0, 24, 24)
    p2Icon.name = 'Icon'
    p2Icon.fills = [paint('#10b981')]
    p2Icon.exportSettings = [{ id: 'p2-a', format: 'png', scale: 1, suffix: '' }]

    const p3Icon = node('rectangle', 0, 0, 24, 24)
    p3Icon.name = 'Icon'
    p3Icon.fills = [paint('#f59e0b')]
    p3Icon.exportSettings = [{ id: 'p3-a', format: 'png', scale: 1, suffix: '' }]

    const page2Id = uid()
    const page3Id = uid()
    for (const n of [p1IconA, p1IconB, p2Icon, p3Icon]) doc.nodes[n.id] = n
    doc.pages[0].children = [p1IconA.id, p1IconB.id]
    // Page 3 intentionally shares Page 2's name to verify cross-page numbering still works across same-named pages.
    doc.pages.push(
      { id: page2Id, name: 'Page 2', children: [p2Icon.id], background: '#ffffff' },
      { id: page3Id, name: 'Page 2', children: [p3Icon.id], background: '#ffffff' },
    )
    validateDocument(doc)

    const plan = planAllAssets(doc, { scope: 'document', pageId: doc.pages[0].id, revision: 1 })
    const p1Tasks = plan.tasks.filter(t => t.pageId === doc.pages[0].id)
    const p2Tasks = plan.tasks.filter(t => t.pageId === page2Id)
    const p3Tasks = plan.tasks.filter(t => t.pageId === page3Id)

    // Same-page collision on Page 1 MUST remain identical paths (no silent '页面 1-Icon (2).png' rename).
    expect(p1Tasks.map(t => t.path)).toEqual(['页面 1-Icon.png', '页面 1-Icon.png'])
    // Distinct pages with identical page names still get deterministically disambiguated.
    expect(p2Tasks.map(t => t.path)).toEqual(['Page 2-Icon.png'])
    expect(p3Tasks.map(t => t.path)).toEqual(['Page 2-Icon (2).png'])

    const run = await runAllAssets({
      document: doc,
      plan,
      selectedIds: new Set(plan.tasks.map(t => t.id)),
      encoding: 'srgb',
      encode: async () => ({ bytes: new Uint8Array([1, 2, 3, 4]), width: 24, height: 24 }),
    })
    expect(run.counts.conflict).toBe(2)
    expect(run.counts.delivered).toBe(2)
    for (const item of run.items.filter(entry => entry.task.pageId === doc.pages[0].id)) {
      expect(item.status).toBe('conflict')
      expect(item.message).toBe(ALL_ASSETS_CONFLICT_REASON)
    }
    for (const item of run.items.filter(entry => entry.task.pageId !== doc.pages[0].id)) {
      expect(item.status).toBe('delivered')
    }
  })
})
