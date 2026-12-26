import { afterEach, describe, expect, test, vi } from 'vitest'
import { ALL_ASSETS_CONFLICT_REASON, planAllAssets } from './all-assets-plan'
import { encodeAllAssetTask, runAllAssets } from './all-assets-run'
import { createEditorDesignAutomation } from './automation/index'
import { collectDocumentShaders } from './automation/shaders'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import type { ExportSession } from './export'
import { setLayerExportOptions } from './export-metadata'
import { apply, bounds, boxPoints, worldMatrix } from './geometry'
import { blank, defaultLayout, effect, node, paint, uid, validateDocument } from './model'
import { encodePngDataUri } from './png-rgba'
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

describe('Issue #7482: component instance presets, batch JPEG 100%/lossless WebP precedence, and ancestor slice insertion', () => {
  test('planAllAssets includes local component instances inheriting master presets and explicitly overridden instance sublayers while excluding unoverridden internal sublayers', () => {
    const doc = blank('Instance Assets 7482')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const componentsPageId = doc.pages[0].id
    doc.pages[0].name = 'Components'
    const screensPageId = uid()

    const master = node('frame', 0, 0, 24, 24)
    master.name = 'Icon/Home'
    master.fills = [paint('#0f172a')]
    master.exportSettings = [{ id: 'home-2x', format: 'png', scale: 2, suffix: '@2x' }]

    const glyph = node('rectangle', 4, 4, 16, 16)
    glyph.name = 'Glyph'
    glyph.fills = [paint('#ffffff')]

    const badge = node('ellipse', 14, 2, 8, 8)
    badge.name = 'InternalBadge'
    badge.fills = [paint('#ef4444')]
    // Master internal child has a preset; un-overridden instances must NOT auto-explode internal sublayers.
    badge.exportSettings = [{ id: 'badge-internal', format: 'png', scale: 1, suffix: '' }]

    master.children = [glyph.id, badge.id]
    doc.nodes = { [master.id]: master, [glyph.id]: glyph, [badge.id]: badge }
    doc.pages[0].children = [master.id]
    doc.pages.push({ id: screensPageId, name: 'Screens', children: [], background: '#ffffff' })
    validateDocument(doc)

    const editor = new Editor(doc)
    disposers.push(() => editor.dispose())

    editor.select([master.id])
    const masterId = editor.createComponent()
    expect(masterId).toBeTruthy()
    expect(editor.switchPage(screensPageId)).toBe(true)
    const instId = editor.insertComponent(masterId!, { x: 40, y: 40 })
    expect(instId).toBeTruthy()

    const instNode = editor.state.doc.nodes[instId!]
    expect(instNode.exportSettings).toHaveLength(1)
    expect(instNode.instance?.overrides?.$root?.exportSettings).toBeUndefined()

    // Add an explicit export preset override on the materialized Glyph sublayer via real Editor mutation.
    const glyphSub = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.name === 'Glyph',
    )
    const badgeSub = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.name === 'InternalBadge',
    )
    expect(glyphSub).toBeDefined()
    expect(badgeSub).toBeDefined()

    editor.updateProperties([glyphSub!.id], target => {
      target.exportSettings = [{ id: 'glyph-override-svg', format: 'svg', scale: 1, suffix: '' }]
    }, '添加实例子层导出预设')
    validateDocument(editor.state.doc)

    // Page scope on Screens must list the inherited instance preset AND the overridden sublayer preset,
    // while keeping the un-overridden internal badge sublayer excluded.
    const screensPlan = planAllAssets(editor.state.doc, { scope: 'page', pageId: screensPageId, revision: 1 })
    expect(screensPlan.tasks.map(t => ({ nodeId: t.nodeId, path: t.path, format: t.format, scale: t.scale, executable: t.executable }))).toEqual([
      { nodeId: instId, path: 'Icon/Home@2x.png', format: 'png', scale: 2, executable: true },
      { nodeId: glyphSub!.id, path: 'Glyph.svg', format: 'svg', scale: 1, executable: true },
    ])
    expect(screensPlan.tasks.some(t => t.nodeId === badgeSub!.id)).toBe(false)

    // Document scope includes master on Components page and instance on Screens page, cleanly disambiguated.
    const docPlan = planAllAssets(editor.state.doc, { scope: 'document', pageId: screensPageId, revision: 1 })
    expect(docPlan.tasks.map(t => ({ pageId: t.pageId, nodeId: t.nodeId, path: t.path }))).toEqual([
      { pageId: componentsPageId, nodeId: masterId, path: 'Components/Icon/Home@2x.png' },
      { pageId: componentsPageId, nodeId: badge.id, path: 'InternalBadge.png' },
      { pageId: screensPageId, nodeId: instId, path: 'Screens/Icon/Home@2x.png' },
      { pageId: screensPageId, nodeId: glyphSub!.id, path: 'Glyph.svg' },
    ])

    // Clearing the sublayer override removes it from the plan immediately.
    editor.updateProperties([glyphSub!.id], target => {
      target.exportSettings = []
    }, '移除实例子层导出预设')
    const afterClear = planAllAssets(editor.state.doc, { scope: 'page', pageId: screensPageId, revision: 2 })
    expect(afterClear.tasks.map(t => t.nodeId)).toEqual([instId])

    // Placing a second instance with the same name on Screens preserves #7415 same-page collision contract.
    const secondInstId = editor.insertComponent(masterId!, { x: 120, y: 40 })
    expect(secondInstId).toBeTruthy()
    const collisionPlan = planAllAssets(editor.state.doc, { scope: 'document', pageId: screensPageId, revision: 3 })
    const screensPaths = collisionPlan.tasks.filter(t => t.pageId === screensPageId).map(t => t.path)
    expect(screensPaths).toEqual(['Screens/Icon/Home@2x.png', 'Screens/Icon/Home@2x.png'])
  })

  test('planAllAssets still excludes un-overridden external library instances while including overridden sublayers', () => {
    const doc = blank('External Lib 7482')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const userPageId = doc.pages[0].id
    const extPageId = uid()

    const extMaster = node('frame', 0, 0, 32, 32)
    extMaster.name = 'LibIcon'
    extMaster.component = { variants: {}, properties: {} }
    extMaster.exportSettings = [{ id: 'ext-png', format: 'png', scale: 1, suffix: '' }]
    const extChild = node('rectangle', 4, 4, 24, 24)
    extChild.name = 'LibShape'
    extChild.componentKey = 'lib_shape'
    extMaster.children = [extChild.id]

    doc.nodes = { [extMaster.id]: extMaster, [extChild.id]: extChild }
    doc.pages.push({ id: extPageId, name: 'External Kit', children: [extMaster.id], background: '#ffffff' })
    doc.designSystem.libraries = {
      'ext-kit': {
        name: 'External Kit',
        version: 1,
        digest: 'd-ext',
        pageId: extPageId,
        componentIds: [extMaster.id],
        nodeMap: { [extMaster.id]: extMaster.id },
      },
    }
    stampKeys(doc, extMaster.id)
    const instId = insertInstance(doc, extMaster.id, userPageId, { x: 0, y: 0 })
    validateDocument(doc)

    const editor = new Editor(doc)
    disposers.push(() => editor.dispose())
    const subNode = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === 'lib_shape',
    )
    expect(subNode).toBeDefined()

    // Un-overridden external library instance root stays excluded (#7314).
    expect(planAllAssets(editor.state.doc, { scope: 'page', pageId: userPageId, revision: 1 }).tasks).toHaveLength(0)

    // Explicitly overriding an instance sublayer's exportSettings includes that sublayer.
    editor.updateProperties([subNode!.id], target => {
      target.exportSettings = [{ id: 'sub-svg', format: 'svg', scale: 1, suffix: '' }]
    })
    const plan = planAllAssets(editor.state.doc, { scope: 'page', pageId: userPageId, revision: 2 })
    expect(plan.tasks.map(t => ({ nodeId: t.nodeId, path: t.path }))).toEqual([
      { nodeId: subNode!.id, path: 'LibShape.svg' },
    ])
  })

  test('encodeAllAssetTask honors batch JPEG 100% and lossless WebP over per-row 50%/55% options while falling back when rasterOptions is omitted', async () => {
    const doc = blank('Batch Options 7482')
    doc.schemaVersion = 10
    const card = node('rectangle', 0, 0, 80, 60)
    card.name = 'Photo'
    card.fills = [paint('#3b82f6')]
    card.exportSettings = [
      { id: 'row-jpg', format: 'jpeg', scale: 1, suffix: '' },
      { id: 'row-webp', format: 'webp', scale: 1, suffix: '-w' },
    ]
    doc.nodes = { [card.id]: card }
    doc.pages[0].children = [card.id]
    setLayerExportOptions(doc, card, 0, { jpegQuality: 50 })
    setLayerExportOptions(doc, card, 1, { webpLossless: false, webpQuality: 55 })
    validateDocument(doc)

    const plan = planAllAssets(doc, { scope: 'page', pageId: doc.pages[0].id, revision: 1 })
    const jpgTask = plan.tasks.find(t => t.settingId === 'row-jpg')!
    const webpTask = plan.tasks.find(t => t.settingId === 'row-webp')!

    const tinyPngDataUri = encodePngDataUri(2, 2, new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 255, 255,
    ]))
    const tinyPngBytes = Uint8Array.from(atob(tinyPngDataUri.slice('data:image/png;base64,'.length)), ch => ch.charCodeAt(0))

    const recorded: Array<{ format: string; jpegQuality: number | undefined }> = []
    const session: ExportSession = {
      exportImage: vi.fn(async (_pageId, format, _scale, _colorOutput, _target, runOptions) => {
        const opts = typeof runOptions === 'object' ? runOptions : undefined
        recorded.push({ format, jpegQuality: opts?.jpegQuality })
        const bytes = format === 'png' ? tinyPngBytes : new Uint8Array([1, 2, 3, 4])
        const mime = format === 'png' ? 'image/png' : format === 'jpeg' ? 'image/jpeg' : 'image/webp'
        return { name: `out.${format}`, blob: new Blob([bytes], { type: mime }), width: 2, height: 2, scale: 1 }
      }),
      exportPdfVector: vi.fn() as unknown as ExportSession['exportPdfVector'],
      exportRasterBatch: vi.fn() as unknown as ExportSession['exportRasterBatch'],
      dispose: vi.fn(),
    }

    // 1. Batch panel default / restored values (JPEG 100%, lossless WebP checked) MUST override per-row 50% / 55%.
    const batchDefault = { jpegQuality: 100, jpegMatteColor: '#ffffff', webpLossless: true, webpQuality: 90 }
    await encodeAllAssetTask(jpgTask, doc, new AbortController().signal, 'srgb', session, undefined, batchDefault)
    await encodeAllAssetTask(webpTask, doc, new AbortController().signal, 'srgb', session, undefined, batchDefault)
    expect(recorded).toEqual([
      { format: 'jpeg', jpegQuality: 100 },
      { format: 'webp', jpegQuality: undefined },
    ])

    // 2. Batch panel lossy values (JPEG 78%, lossy WebP 72%) route through PNG transcode with batch values.
    recorded.length = 0
    const batchLossy = { jpegQuality: 78, jpegMatteColor: '#ffffff', webpLossless: false, webpQuality: 72 }
    await encodeAllAssetTask(jpgTask, doc, new AbortController().signal, 'srgb', session, undefined, batchLossy)
    await encodeAllAssetTask(webpTask, doc, new AbortController().signal, 'srgb', session, undefined, batchLossy)
    expect(recorded).toEqual([
      { format: 'png', jpegQuality: 78 },
      { format: 'png', jpegQuality: undefined },
    ])

    // 3. Programmatic call omitting rasterOptions still respects per-row 50% JPEG and 55% lossy WebP.
    recorded.length = 0
    await encodeAllAssetTask(jpgTask, doc, new AbortController().signal, 'srgb', session)
    await encodeAllAssetTask(webpTask, doc, new AbortController().signal, 'srgb', session)
    expect(recorded).toEqual([
      { format: 'png', jpegQuality: 50 },
      { format: 'png', jpegQuality: undefined },
    ])
  })

  test('createSliceFromLayer inserts slices inside the nearest non-Auto-Layout non-boolean ancestor artboard and rejects slice-on-slice', () => {
    const doc = blank('Slice Ancestor 7482')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id

    const artboard = node('frame', 100, 200, 500, 400)
    artboard.name = 'Screen Artboard'

    const autoStack = node('frame', 24, 32, 300, 120)
    autoStack.name = 'Horizontal Stack'
    autoStack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [10, 10, 10, 10] }
    const itemA = node('rectangle', 0, 0, 60, 40)
    itemA.name = 'Chip A'
    const itemB = node('rectangle', 0, 0, 80, 40)
    itemB.name = 'Chip B'
    itemB.exportSettings = [{ id: 'chip-b', format: 'png', scale: 2, suffix: '@2x' }]
    autoStack.children = [itemA.id, itemB.id]

    const boolVec = node('vector', 20, 180, 120, 80)
    boolVec.name = 'Boolean Vector'
    boolVec.booleanOperation = 'union'
    const opRect = node('rectangle', 10, 15, 50, 40)
    opRect.name = 'Bool Operand'
    const opCircle = node('ellipse', 35, 20, 40, 40)
    opCircle.name = 'Bool Second Operand'
    boolVec.children = [opRect.id, opCircle.id]

    const outerStack = node('frame', 200, 180, 180, 120)
    outerStack.name = 'Outer Vertical Stack'
    outerStack.layout = { ...defaultLayout(), mode: 'vertical', gap: 8, padding: [12, 12, 12, 12] }
    const nestedBool = node('vector', 0, 0, 90, 50)
    nestedBool.name = 'Nested Boolean'
    nestedBool.booleanOperation = 'subtract'
    const nestedOp = node('rectangle', 8, 6, 40, 30)
    nestedOp.name = 'Nested Bool Operand'
    nestedBool.children = [nestedOp.id]
    outerStack.children = [nestedBool.id]

    artboard.children = [autoStack.id, boolVec.id, outerStack.id]

    // Root-level Auto Layout stack with no enclosing artboard must still fall back to page root.
    const rootStack = node('frame', 700, 50, 200, 100)
    rootStack.name = 'Root Stack'
    rootStack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [8, 8, 8, 8] }
    const rootStackChild = node('rectangle', 0, 0, 44, 32)
    rootStackChild.name = 'Root Stack Child'
    rootStack.children = [rootStackChild.id]

    for (const n of [artboard, autoStack, itemA, itemB, boolVec, opRect, opCircle, outerStack, nestedBool, nestedOp, rootStack, rootStackChild]) {
      doc.nodes[n.id] = n
    }
    doc.pages[0].children = [artboard.id, rootStack.id]
    validateDocument(doc)

    const editor = new Editor(doc)
    disposers.push(() => editor.dispose())

    const worldBox = (id: string) => {
      const currentDoc = editor.state.doc
      const currentNode = currentDoc.nodes[id]
      const m = worldMatrix(currentDoc, id, editor.parentMap(currentDoc))
      return bounds(boxPoints({ x: 0, y: 0, width: currentNode.width, height: currentNode.height }).map(p => apply(m, p)))
    }

    // 1. Auto Layout child inside Artboard -> slice is placed inside Artboard right after autoStack, matching world bounds.
    const expectedItemB = worldBox(itemB.id)
    const stackSliceId = createSliceFromLayer(editor, itemB.id)
    expect(stackSliceId).toBeTruthy()
    expect(editor.state.doc.nodes[artboard.id].children).toContain(stackSliceId)
    expect(editor.state.doc.nodes[autoStack.id].children).not.toContain(stackSliceId)
    expect(editor.state.doc.pages.find(p => p.id === pageId)!.children).not.toContain(stackSliceId)
    expect(worldBox(stackSliceId!)).toEqual(expectedItemB)

    // Moving the Artboard moves both the layer and its slice together in lockstep.
    editor.updateProperties([artboard.id], target => {
      target.transform[4] += 50
      target.transform[5] += 30
    })
    expect(worldBox(stackSliceId!)).toEqual(worldBox(itemB.id))

    // 2. Boolean vector operand inside Artboard -> slice is placed inside Artboard, not page root or boolean operands.
    const expectedOpRect = worldBox(opRect.id)
    const boolVecSliceId = createSliceFromLayer(editor, opRect.id)
    expect(boolVecSliceId).toBeTruthy()
    expect(editor.state.doc.nodes[artboard.id].children).toContain(boolVecSliceId)
    expect(editor.state.doc.nodes[boolVec.id].children).not.toContain(boolVecSliceId)
    expect(editor.state.doc.pages.find(p => p.id === pageId)!.children).not.toContain(boolVecSliceId)
    expect(worldBox(boolVecSliceId!)).toEqual(expectedOpRect)

    // 3. Multi-level (Boolean inside Auto Layout inside Artboard) walks up to nearest non-Auto-Layout Artboard.
    const expectedNestedOp = worldBox(nestedOp.id)
    const nestedSliceId = createSliceFromLayer(editor, nestedOp.id)
    expect(nestedSliceId).toBeTruthy()
    expect(editor.state.doc.nodes[artboard.id].children).toContain(nestedSliceId)
    expect(editor.state.doc.nodes[outerStack.id].children).not.toContain(nestedSliceId)
    expect(editor.state.doc.nodes[nestedBool.id].children).not.toContain(nestedSliceId)
    expect(editor.state.doc.pages.find(p => p.id === pageId)!.children).not.toContain(nestedSliceId)
    expect(worldBox(nestedSliceId!)).toEqual(expectedNestedOp)

    // 4. Root-level Auto Layout child with no enclosing artboard falls back cleanly to page root.
    const expectedRootChild = worldBox(rootStackChild.id)
    const rootSliceId = createSliceFromLayer(editor, rootStackChild.id)
    expect(rootSliceId).toBeTruthy()
    expect(editor.state.doc.pages.find(p => p.id === pageId)!.children).toContain(rootSliceId)
    expect(editor.state.doc.nodes[rootStack.id].children).not.toContain(rootSliceId)
    expect(worldBox(rootSliceId!)).toEqual(expectedRootChild)

    // 5. Creating a slice from an existing slice is rejected cleanly with zero mutations.
    const versionBefore = editor.state.version
    const nodeCountBefore = Object.keys(editor.state.doc.nodes).length
    expect(slicePlacementBlocked(editor.state.doc, stackSliceId!)).toBe(true)
    expect(createSliceFromLayer(editor, stackSliceId!)).toBeUndefined()
    expect(editor.state.version).toBe(versionBefore)
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(nodeCountBefore)

    validateDocument(editor.state.doc)
  })
})
