import { afterEach, describe, expect, test } from 'vitest'
import { createEditorDesignAutomation } from './automation'
import { planNodePaste, planPropertyPaste, serializeNodePacket, serializePropertyPacket } from './clipboard-core'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { serializeDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { encodeDocumentBinary } from './kernel/binfmt'
import { blank, effect, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { figmaPluginCloneExtension } from './plugins/rich-host/figma-clone'
import { attachEffectBindings, colorVariableAlphas, effectBindingWrites } from './plugins/rich-host/figma-variable-bind'
import { parsePluginManifest, type PluginBundle } from './plugins/rich-host/manifest'
import { readNodeNavigationReactions, writeNavigationReactions } from './plugins/rich-host/prototype-reactions'
import { openPlugin } from './plugins/rich-host/runtime'
import { createPluginSession } from './plugins/rich-host/session'
import { copyProperties, pasteSelectiveProperties, readProperties } from './property-clipboard'
import { effectivePrototypeInteractions, pruneDemotedFrameTargets, type Interaction } from './prototype'
import { readPrototypeExtendedKey, writePrototypeInteractionKey } from './prototype-key-bindings'

const editors: Editor[] = []
const disposers: Array<() => void> = []

afterEach(() => {
  while (disposers.length) disposers.pop()?.()
  while (editors.length) editors.pop()?.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(serializeDocumentJson(doc))
}

function makeBundle(main: string, id = 'r18d.regression.probe'): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'R18D Regression Probe',
      id,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

async function runQuickJs<T = Record<string, unknown>>(editor: Editor, code: string): Promise<T> {
  const posted: unknown[] = []
  const run = await openPlugin(editor, makeBundle(code), {
    onPostMessage: msg => posted.push(msg),
  })
  try {
    expect(run.closed).toBe(true)
    expect(posted).toHaveLength(1)
    return posted[0] as T
  } finally {
    run.close()
  }
}

function makeProtectedPagesDoc() {
  const doc = blank('Protected Pages 7387')
  doc.schemaVersion = 38
  const system = (doc.designSystem = emptySystem())
  const userPageId = doc.pages[0].id

  const userRect = node('rectangle', 20, 20, 80, 60)
  userRect.name = 'UserRect'
  userRect.fills = [paint('#112233')]

  const srcRed = node('rectangle', 140, 20, 80, 60)
  srcRed.name = 'RedSource'
  srcRed.fills = [paint('#DC2626')]

  // 1. External read-only library page with master component + child
  const libPageId = uid()
  const libMaster = node('frame', 0, 0, 120, 48)
  libMaster.name = 'LibReadOnlyMaster'
  libMaster.fills = [paint('#000000')]
  libMaster.component = { variants: {}, properties: {} }
  const libChild = node('rectangle', 8, 8, 32, 32)
  libChild.name = 'LibMasterChild'
  libChild.fills = [paint('#222222')]
  libMaster.children = [libChild.id]
  doc.pages.push({ id: libPageId, name: 'External Library', children: [libMaster.id], background: '#ffffff' })
  system.libraries['ext-lib'] = {
    name: 'External UI Kit',
    version: 1,
    digest: 'digest-ext',
    componentIds: [libMaster.id],
    nodeMap: { [libMaster.id]: libMaster.id, [libChild.id]: libChild.id },
    pageId: libPageId,
  }

  // 2. Figma internal hidden page
  const figHiddenPageId = uid()
  const figHiddenNode = node('rectangle', 0, 0, 40, 40)
  figHiddenNode.name = 'FigInternalNode'
  figHiddenNode.fills = [paint('#444444')]
  doc.pages.push({ id: figHiddenPageId, name: 'Internal Only Canvas', children: [figHiddenNode.id], background: '#ffffff' })

  // 3. Sketch auxiliary page
  const sketchAuxPageId = uid()
  const sketchAuxNode = node('rectangle', 0, 0, 40, 40)
  sketchAuxNode.name = 'SketchAuxNode'
  sketchAuxNode.fills = [paint('#555555')]
  doc.pages.push({ id: sketchAuxPageId, name: 'Symbols Aux', children: [sketchAuxNode.id], background: '#ffffff' })

  system.sketchContainers = {
    figDocument: { source: 'figma', internalPages: [figHiddenPageId] },
    sketchAuxiliaryPages: { [sketchAuxPageId]: 'Symbols Aux' },
  }

  doc.nodes = {
    [userRect.id]: userRect,
    [srcRed.id]: srcRed,
    [libMaster.id]: libMaster,
    [libChild.id]: libChild,
    [figHiddenNode.id]: figHiddenNode,
    [sketchAuxNode.id]: sketchAuxNode,
  }
  doc.pages[0].children = [userRect.id, srcRed.id]
  stampKeys(doc, libMaster.id)
  const userInstId = insertInstance(doc, libMaster.id, userPageId, { x: 260, y: 20 })
  assertWasmValid(doc)

  return {
    doc,
    userPageId,
    libPageId,
    figHiddenPageId,
    sketchAuxPageId,
    userRect,
    srcRed,
    libMaster,
    libChild,
    figHiddenNode,
    sketchAuxNode,
    userInstId,
  }
}

describe('#7387 Protected page & external read-only library guards in clipboard & plugin.figma.clone', () => {
  test('clipboard.paste and planNodePaste fail closed on external library, Figma internal, and Sketch auxiliary pages', () => {
    const f = makeProtectedPagesDoc()
    const editor = makeEditor(f.doc)
    const api = createEditorDesignAutomation(editor, undefined, [figmaPluginCloneExtension])
    disposers.push(() => api.dispose())

    const nodePacket = serializeNodePacket(editor.authoredDocument, [f.userRect.id])
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const beforeVersion = editor.state.version

    const call = (method: string, params: Record<string, unknown>) =>
      api.execute({
        method,
        params,
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
      })

    for (const protectedPageId of [f.libPageId, f.figHiddenPageId, f.sketchAuxPageId]) {
      expect(() =>
        planNodePaste(editor.authoredDocument, nodePacket, { pageId: protectedPageId, mode: 'inPlace' }),
      ).toThrow(/Protected/i)
      expect(() =>
        planNodePaste(editor.authoredDocument, nodePacket, {
          pageId: protectedPageId,
          mode: 'here',
          position: { x: 10, y: 10 },
        }),
      ).toThrow(/Protected/i)

      const res = call('clipboard.paste', { packet: nodePacket, pageId: protectedPageId, mode: 'inPlace' })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.code).toBe('protected_page')
    }

    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.canUndo).toBe(false)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // Positive control: pasting onto the normal editable user page still succeeds.
    const okRes = call('clipboard.paste', { packet: nodePacket, pageId: f.userPageId, mode: 'inPlace' })
    expect(okRes.ok).toBe(true)
    assertWasmValid(editor.authoredDocument)
  })

  test('clipboard.pasteProperties and planPropertyPaste fail closed on read-only library masters & protected pages, while allowing user instanceOrigin overrides', () => {
    const f = makeProtectedPagesDoc()
    const editor = makeEditor(f.doc)
    const api = createEditorDesignAutomation(editor)
    disposers.push(() => api.dispose())

    const propPacket = serializePropertyPacket(editor.authoredDocument, [f.srcRed.id], 'fills')
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const beforeVersion = editor.state.version

    const call = (method: string, params: Record<string, unknown>) =>
      api.execute({
        method,
        params,
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
      })

    for (const protectedTargetId of [f.libMaster.id, f.libChild.id, f.figHiddenNode.id, f.sketchAuxNode.id]) {
      expect(() => planPropertyPaste(editor.authoredDocument, propPacket, [protectedTargetId])).toThrow(
        /library|Protected/i,
      )
      const res = call('clipboard.pasteProperties', { packet: propPacket, targetIds: [protectedTargetId] })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.code).toBe('protected_page')
    }

    // Atomic batch rejection: editable node + read-only library master must leave both untouched.
    const mixedRes = call('clipboard.pasteProperties', {
      packet: propPacket,
      targetIds: [f.userRect.id, f.libMaster.id],
    })
    expect(mixedRes.ok).toBe(false)
    if (!mixedRes.ok) expect(mixedRes.error.code).toBe('protected_page')
    expect(editor.authoredDocument.nodes[f.libMaster.id].fills[0].color).toBe('#000000')
    expect(editor.authoredDocument.nodes[f.userRect.id].fills[0].color).toBe('#112233')
    expect(editor.state.version).toBe(beforeVersion)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // Positive control: user-page instance's materialized instanceOrigin child still accepts property paste as override.
    const genChild = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === f.userInstId && n.instanceOrigin.source === f.libChild.id,
    )
    expect(genChild).toBeDefined()
    const instRes = call('clipboard.pasteProperties', { packet: propPacket, targetIds: [genChild!.id] })
    expect(instRes.ok).toBe(true)
    expect(editor.authoredDocument.nodes[f.libMaster.id].fills[0].color).toBe('#000000')
    expect(editor.authoredDocument.nodes[f.libChild.id].fills[0].color).toBe('#222222')
    const overrideFills = editor.authoredDocument.nodes[f.userInstId].instance?.overrides[genChild!.instanceOrigin!.key]?.fills as Array<{ color?: string }> | undefined
    expect(overrideFills?.[0]?.color).toBe('#DC2626')
    assertWasmValid(editor.authoredDocument)
  })

  test('plugin.figma.clone fails closed on external library & protected pages via automation and QuickJS, while user instance & instanceOrigin clone still succeed', async () => {
    const f = makeProtectedPagesDoc()
    const editor = makeEditor(f.doc)
    const api = createEditorDesignAutomation(editor, undefined, [figmaPluginCloneExtension])
    disposers.push(() => api.dispose())

    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const call = (method: string, params: Record<string, unknown>) =>
      api.execute({
        method,
        params,
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
      })

    for (const blockedId of [f.libMaster.id, f.libChild.id, f.figHiddenNode.id, f.sketchAuxNode.id]) {
      const res = call('plugin.figma.clone', { id: blockedId })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.code).toBe('protected_page')
    }
    expect(editor.authoredDocument.pages.find(p => p.id === f.libPageId)?.children).toEqual([f.libMaster.id])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // Real QuickJS: cloning external library master fails closed; cloning user-page instance & instanceOrigin child succeeds.
    const quickRes = await runQuickJs<{
      libErr: string
      instCloneId: string
      childCloneId: string
      childCloneParent: string
    }>(
      editor,
      `
        const libMaster = figma.getNodeById(${JSON.stringify(f.libMaster.id)})
        let libErr = ''
        try { libMaster.clone() } catch (e) { libErr = String(e && e.message || e) }
        const inst = figma.getNodeById(${JSON.stringify(f.userInstId)})
        const instClone = inst.clone()
        const childClone = inst.children[0].clone()
        figma.ui.postMessage({
          libErr,
          instCloneId: instClone.id,
          childCloneId: childClone.id,
          childCloneParent: childClone.parent.id,
        })
        figma.closePlugin()
      `,
    )
    expect(quickRes.libErr).toContain('protected_page')
    expect(quickRes.instCloneId).toBeTruthy()
    expect(quickRes.childCloneId).toBeTruthy()
    expect(quickRes.childCloneParent).toBe(f.userPageId)
    expect(editor.authoredDocument.pages.find(p => p.id === f.libPageId)?.children).toEqual([f.libMaster.id])
    assertWasmValid(editor.authoredDocument)
  })
})

describe('#7386 colorVariableAlphas extended collections, effect offsetX/offsetY bindings, and gridStyleDelete lock guard', () => {
  test('colorVariableAlphas resolves extended variable collection overrides (both default and non-default modes, plus aliases) and prevents opacity double-multiplication in QuickJS', async () => {
    const doc = blank('Extended Color Alpha 7386')
    doc.schemaVersion = 15
    const system = (doc.designSystem = emptySystem())
    system.collections.base_col = {
      name: 'Primitives',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    system.collections.ext_col = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'base_col',
      overrides: {
        var_col: {
          Light: 'color(srgb 0.145 0.388 0.922 / 0.25)',
          Dark: 'color(srgb 0.145 0.388 0.922 / 0.4)',
        },
      },
    }
    system.activeModes = { base_col: 'Light', ext_col: 'Light' }
    system.variables.var_col = {
      name: 'Primary',
      collection: 'base_col',
      kind: 'color',
      values: { Light: '#2563eb', Dark: '#1d4ed8' },
    }
    system.variables.var_alias = {
      name: 'PrimaryAlias',
      collection: 'base_col',
      kind: 'color',
      values: { Light: { alias: 'var_col' }, Dark: { alias: 'var_col' } },
    }

    // Node selecting ext_col in its own default mode ('Light') while doc activeModes has base_col='Light'
    const extDefaultNode = node('rectangle', 0, 0, 80, 60)
    extDefaultNode.name = 'ExtDefaultModeNode'
    extDefaultNode.variableModes = { ext_col: 'Light' }
    extDefaultNode.fills = [paint('#2563eb')]
    extDefaultNode.bindings = { 'fills.0.color': 'var_col' }

    // Node selecting ext_col in non-default mode ('Dark')
    const extDarkNode = node('rectangle', 100, 0, 80, 60)
    extDarkNode.name = 'ExtDarkModeNode'
    extDarkNode.variableModes = { ext_col: 'Dark' }
    extDarkNode.fills = [paint('#2563eb')]
    extDarkNode.bindings = { 'fills.0.color': 'var_alias' }

    // Child explicitly resetting to base_col inside extDarkNode should shadow outer ext_col
    const extParent = node('frame', 200, 0, 120, 80)
    extParent.variableModes = { ext_col: 'Dark' }
    const baseOverrideChild = node('rectangle', 10, 10, 40, 40)
    baseOverrideChild.variableModes = { base_col: 'Light' }
    baseOverrideChild.fills = [paint('#2563eb')]
    baseOverrideChild.bindings = { 'fills.0.color': 'var_col' }
    extParent.children = [baseOverrideChild.id]

    doc.nodes = {
      [extDefaultNode.id]: extDefaultNode,
      [extDarkNode.id]: extDarkNode,
      [extParent.id]: extParent,
      [baseOverrideChild.id]: baseOverrideChild,
    }
    doc.pages[0].children = [extDefaultNode.id, extDarkNode.id, extParent.id]
    assertWasmValid(doc)

    const defaultModeAlphas = colorVariableAlphas(doc, undefined, 'var_col', extDefaultNode.id, 'srgb')
    expect(defaultModeAlphas?.defaultAlpha).toBeCloseTo(1, 3)
    expect(defaultModeAlphas?.effectiveAlpha).toBeCloseTo(0.25, 3)

    const darkAliasAlphas = colorVariableAlphas(doc, undefined, 'var_alias', extDarkNode.id, 'srgb')
    expect(darkAliasAlphas?.defaultAlpha).toBeCloseTo(1, 3)
    expect(darkAliasAlphas?.effectiveAlpha).toBeCloseTo(0.4, 3)

    const baseShadowAlphas = colorVariableAlphas(doc, undefined, 'var_col', baseOverrideChild.id, 'srgb')
    expect(baseShadowAlphas?.defaultAlpha).toBeCloseTo(1, 3)
    expect(baseShadowAlphas?.effectiveAlpha).toBeCloseTo(1, 3)

    // Real QuickJS roundtrip: writing `node.fills = node.fills` on extDefaultNode must NOT double-multiply opacity!
    const editor = makeEditor(doc)
    const roundtrip = await runQuickJs<{ beforeOpacity: number; afterOpacity: number; resolvedAlpha: number }>(
      editor,
      `
        const n = figma.getNodeById(${JSON.stringify(extDefaultNode.id)})
        const v = figma.variables.getVariableById('var_col')
        const resolved = v.resolveForConsumer(n)
        const beforeOpacity = n.fills[0].opacity
        n.fills = n.fills
        const afterOpacity = n.fills[0].opacity
        figma.ui.postMessage({ beforeOpacity, afterOpacity, resolvedAlpha: resolved.value.a })
        figma.closePlugin()
      `,
    )
    expect(roundtrip.resolvedAlpha).toBeCloseTo(0.25, 2)
    expect(roundtrip.beforeOpacity).toBeCloseTo(0.25, 2)
    expect(roundtrip.afterOpacity).toBeCloseTo(0.25, 2)
    expect(editor.authoredDocument.nodes[extDefaultNode.id].fills[0].opacity).toBeCloseTo(1, 2)
    assertWasmValid(editor.authoredDocument)
  })

  test('effectBindingWrites, attachEffectBindings, session-views, and QuickJS setBoundVariableForEffect support official offsetX/offsetY', async () => {
    const writes = effectBindingWrites(
      [{
        type: 'DROP_SHADOW',
        boundVariables: {
          offsetX: { type: 'VARIABLE_ALIAS', id: 'var_off_x' },
          offsetY: { type: 'VARIABLE_ALIAS', id: 'var_off_y' },
        },
      }],
      undefined,
    )
    expect(writes).toEqual([
      { path: 'effects.0.x', variableId: 'var_off_x' },
      { path: 'effects.0.y', variableId: 'var_off_y' },
    ])

    // Legacy x/y remains supported; conflicting offsetX + x fails closed.
    expect(
      effectBindingWrites([{ type: 'DROP_SHADOW', boundVariables: { x: { type: 'VARIABLE_ALIAS', id: 'var_x' } } }], undefined),
    ).toEqual([{ path: 'effects.0.x', variableId: 'var_x' }])
    expect(() =>
      effectBindingWrites(
        [{
          type: 'DROP_SHADOW',
          boundVariables: {
            offsetX: { type: 'VARIABLE_ALIAS', id: 'var_a' },
            x: { type: 'VARIABLE_ALIAS', id: 'var_b' },
          },
        }],
        undefined,
      ),
    ).toThrow(/conflicts/)

    const attached = attachEffectBindings(
      [{ type: 'DROP_SHADOW', offset: { x: 4, y: 8 } }],
      { 'effects.0.x': 'var_off_x', 'effects.0.y': 'var_off_y' },
    )
    expect(attached[0].boundVariables).toEqual({
      offsetX: { type: 'VARIABLE_ALIAS', id: 'var_off_x' },
      offsetY: { type: 'VARIABLE_ALIAS', id: 'var_off_y' },
    })

    // Full QuickJS end-to-end roundtrip through real Rust WASM Editor
    const doc = blank('Effect Offset Bindings 7386')
    doc.schemaVersion = 15
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Metrics', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes = { c1: 'Default' }
    system.variables.var_ox = { name: 'ShadowX', collection: 'c1', kind: 'number', values: { Default: 6 } }
    system.variables.var_oy = { name: 'ShadowY', collection: 'c1', kind: 'number', values: { Default: 10 } }
    const box = node('rectangle', 0, 0, 100, 100)
    box.effects = [effect('shadow')]
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const out = await runQuickJs<{
      firstBound: Record<string, { type: string; id: string }>
      secondBound: Record<string, { type: string; id: string }>
      offset: { x: number; y: number }
    }>(
      editor,
      `
        const n = figma.getNodeById(${JSON.stringify(box.id)})
        const vx = figma.variables.getVariableById('var_ox')
        const vy = figma.variables.getVariableById('var_oy')
        let fx = { type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 0 }, radius: 8, spread: 0, visible: true, blendMode: 'NORMAL' }
        fx = figma.variables.setBoundVariableForEffect(fx, 'offsetX', vx)
        fx = figma.variables.setBoundVariableForEffect(fx, 'offsetY', vy)
        n.effects = [fx]
        const firstBound = n.effects[0].boundVariables
        n.effects = n.effects
        const secondBound = n.effects[0].boundVariables
        figma.ui.postMessage({ firstBound, secondBound, offset: n.effects[0].offset })
        figma.closePlugin()
      `,
    )
    expect(out.firstBound).toEqual({
      offsetX: { type: 'VARIABLE_ALIAS', id: 'var_ox' },
      offsetY: { type: 'VARIABLE_ALIAS', id: 'var_oy' },
    })
    expect(out.secondBound).toEqual(out.firstBound)
    expect(out.offset).toEqual({ x: 6, y: 10 })
    expect(editor.authoredDocument.nodes[box.id].bindings).toMatchObject({
      'effects.0.x': 'var_ox',
      'effects.0.y': 'var_oy',
    })
    assertWasmValid(editor.authoredDocument)
  })

  test('gridStyleDelete fails closed on direct locked and ancestor-locked frames without stripping styleRefs', async () => {
    const doc = blank('Grid Style Lock 7386')
    doc.schemaVersion = 15
    const system = (doc.designSystem = emptySystem())
    system.styles.st_grid_direct = {
      name: 'Locked Direct Grid',
      kind: 'grid',
      value: [{ axis: 'column', count: 4, gutter: 16, margin: 16, visible: true, color: '#ff0000', opacity: 0.1 }],
    }
    system.styles.st_grid_ancestor = {
      name: 'Locked Ancestor Grid',
      kind: 'grid',
      value: [{ axis: 'column', count: 6, gutter: 12, margin: 12, visible: true, color: '#00ff00', opacity: 0.1 }],
    }
    system.styles.st_grid_free = {
      name: 'Free Grid',
      kind: 'grid',
      value: [{ axis: 'column', count: 8, gutter: 8, margin: 8, visible: true, color: '#0000ff', opacity: 0.1 }],
    }

    const unlockedSibling = node('frame', 0, 0, 200, 120)
    unlockedSibling.styleRefs = { layoutGrids: 'st_grid_direct' }
    const lockedDirect = node('frame', 240, 0, 200, 120)
    lockedDirect.locked = true
    lockedDirect.styleRefs = { layoutGrids: 'st_grid_direct' }

    const lockedParent = node('frame', 0, 160, 240, 160)
    lockedParent.locked = true
    const unlockedChild = node('frame', 16, 16, 120, 80)
    unlockedChild.styleRefs = { layoutGrids: 'st_grid_ancestor' }
    lockedParent.children = [unlockedChild.id]

    const freeFrame = node('frame', 280, 160, 200, 120)
    freeFrame.styleRefs = { layoutGrids: 'st_grid_free' }

    doc.nodes = {
      [unlockedSibling.id]: unlockedSibling,
      [lockedDirect.id]: lockedDirect,
      [lockedParent.id]: lockedParent,
      [unlockedChild.id]: unlockedChild,
      [freeFrame.id]: freeFrame,
    }
    doc.pages[0].children = [unlockedSibling.id, lockedDirect.id, lockedParent.id, freeFrame.id]
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const session = createPluginSession(editor, {
      name: 'Grid Delete Session',
      pluginId: 'r18d.grid.lock',
      uiHtml: null,
    })
    try {
      expect(() => session.call('gridStyleDelete', { id: 'st_grid_direct' })).toThrow(/locked/i)
      try {
        session.call('gridStyleDelete', { id: 'st_grid_direct' })
      } catch (err) {
        expect((err as { code?: string }).code).toBe('locked_node')
      }
      try {
        session.call('gridStyleDelete', { id: 'st_grid_ancestor' })
      } catch (err) {
        expect((err as { code?: string }).code).toBe('locked_node')
      }
      session.flush()
    } finally {
      session.release()
    }

    // Both styles and every referencing frame (including the unlocked sibling) must remain untouched.
    expect(editor.authoredDocument.designSystem?.styles.st_grid_direct).toBeDefined()
    expect(editor.authoredDocument.designSystem?.styles.st_grid_ancestor).toBeDefined()
    expect(editor.authoredDocument.nodes[lockedDirect.id].styleRefs?.layoutGrids).toBe('st_grid_direct')
    expect(editor.authoredDocument.nodes[unlockedSibling.id].styleRefs?.layoutGrids).toBe('st_grid_direct')
    expect(editor.authoredDocument.nodes[unlockedChild.id].styleRefs?.layoutGrids).toBe('st_grid_ancestor')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // Positive control via QuickJS: deleting an unlocked-only grid style still works cleanly.
    const freeRes = await runQuickJs<{ removed: boolean; lockedErr: string }>(
      editor,
      `
        const lockedStyle = figma.getStyleById('st_grid_direct')
        let lockedErr = ''
        try { lockedStyle.remove() } catch (e) { lockedErr = String(e && e.message || e) }
        const freeStyle = figma.getStyleById('st_grid_free')
        freeStyle.remove()
        figma.ui.postMessage({ removed: figma.getStyleById('st_grid_free') === null, lockedErr })
        figma.closePlugin()
      `,
    )
    expect(freeRes.lockedErr).toContain('locked_node')
    expect(freeRes.removed).toBe(true)
    expect(editor.authoredDocument.designSystem?.styles.st_grid_free).toBeUndefined()
    expect(editor.authoredDocument.nodes[freeFrame.id].styleRefs?.layoutGrids).toBeUndefined()
    assertWasmValid(editor.authoredDocument)
  })
})

describe('#7385 Prototype reactions Instant roundtrip, setReactions guards, unified not_found, and transitionDurationVar readback', () => {
  test('transition: null stores durationMs:0 / transitionStyle:none and reads back as null (not SMART_ANIMATE 0.3s)', async () => {
    const doc = blank('Instant Transition 7385')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 200, 200)
    const f2 = node('frame', 240, 0, 200, 200)
    doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [f1.id, f2.id]
    assertWasmValid(doc)

    const parsed = writeNavigationReactions([{
      trigger: { type: 'ON_CLICK' },
      actions: [{ type: 'NODE', destinationId: f2.id, navigation: 'NAVIGATE', transition: null }],
    }])
    expect(parsed[0].actions[0]).toMatchObject({
      kind: 'navigate',
      target: f2.id,
      durationMs: 0,
      transitionStyle: 'none',
    })

    const editor = makeEditor(doc)
    const out = await runQuickJs<{ readBack: Array<{ actions: Array<{ transition: unknown }> }> }>(
      editor,
      `
        (async () => {
          const src = figma.getNodeById(${JSON.stringify(f1.id)})
          await src.setReactionsAsync([{
            trigger: { type: 'ON_CLICK' },
            actions: [{ type: 'NODE', destinationId: ${JSON.stringify(f2.id)}, navigation: 'NAVIGATE', transition: null }],
          }])
          figma.ui.postMessage({ readBack: src.reactions })
          figma.closePlugin()
        })()
      `,
    )
    expect(out.readBack).toHaveLength(1)
    expect(out.readBack[0].actions[0].transition).toBeNull()
    expect(editor.authoredDocument.prototype?.interactions[f1.id]?.[0]?.actions[0]).toMatchObject({
      kind: 'navigate',
      target: f2.id,
      durationMs: 0,
      transitionStyle: 'none',
    })
    assertWasmValid(editor.authoredDocument)
  })

  test('setReactions enforces lock, ancestor lock, instanceOrigin, external read-only library host/target, and unified not_found across all action kinds', () => {
    const f = makeProtectedPagesDoc()
    const lockedSelf = node('frame', 0, 200, 120, 80)
    lockedSelf.locked = true
    const lockedParent = node('frame', 160, 200, 160, 120)
    lockedParent.locked = true
    const unlockedChild = node('rectangle', 10, 10, 60, 40)
    lockedParent.children = [unlockedChild.id]
    const validSrc = node('frame', 360, 200, 120, 80)
    const validDst = node('frame', 520, 200, 120, 80)

    f.doc.nodes[lockedSelf.id] = lockedSelf
    f.doc.nodes[lockedParent.id] = lockedParent
    f.doc.nodes[unlockedChild.id] = unlockedChild
    f.doc.nodes[validSrc.id] = validSrc
    f.doc.nodes[validDst.id] = validDst
    f.doc.pages[0].children.push(lockedSelf.id, lockedParent.id, validSrc.id, validDst.id)
    assertWasmValid(f.doc)

    const editor = makeEditor(f.doc)
    const genChild = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === f.userInstId && n.instanceOrigin.source === f.libChild.id,
    )
    expect(genChild).toBeDefined()
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const session = createPluginSession(editor, {
      name: 'SetReactions Guards',
      pluginId: 'r18d.reactions.guards',
      uiHtml: null,
    })

    const expectSetReactionsCode = (targetNodeId: string, reactions: unknown[], expectedCode: string) => {
      let caught: unknown
      try {
        session.call('setReactions', { id: targetNodeId, reactions })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeDefined()
      expect((caught as { code?: string }).code).toBe(expectedCode)
    }

    const validNav = [{
      trigger: { type: 'ON_CLICK' },
      actions: [{ type: 'NODE', destinationId: validDst.id, navigation: 'NAVIGATE', transition: null }],
    }]

    try {
      // 1. Direct locked node
      expectSetReactionsCode(lockedSelf.id, validNav, 'locked_node')
      // 2. Ancestor locked node
      expectSetReactionsCode(unlockedChild.id, validNav, 'locked_node')
      // 3. Volatile instanceOrigin child
      expectSetReactionsCode(genChild!.id, validNav, 'instance_structure')
      // 4. Host on external read-only library page
      expectSetReactionsCode(f.libMaster.id, validNav, 'protected_page')
      // 5. Destination pointing to external read-only library master
      expectSetReactionsCode(validSrc.id, [{
        trigger: { type: 'ON_CLICK' },
        actions: [{ type: 'NODE', destinationId: f.libMaster.id, navigation: 'NAVIGATE', transition: null }],
      }], 'protected_page')
      // 6. Destination pointing to Figma internal page node inside CONDITIONAL else branch
      expectSetReactionsCode(validSrc.id, [{
        trigger: { type: 'ON_CLICK' },
        actions: [{
          type: 'CONDITIONAL',
          conditionalBlocks: [
            { condition: { type: 'BOOLEAN', value: true }, actions: [{ type: 'BACK' }] },
            { actions: [{ type: 'NODE', destinationId: f.figHiddenNode.id, navigation: 'OVERLAY', transition: null }] },
          ],
        }],
      }], 'protected_page')

      // 7. Unified not_found for every non-navigate node-targeted action + CONDITIONAL + endActions
      const missingId = uid()
      const missingCases: Array<unknown[]> = [
        [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: missingId, navigation: 'OVERLAY', transition: null }] }],
        [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: missingId, navigation: 'SWAP', transition: null }] }],
        [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: missingId, navigation: 'SWAP_WITH', transition: null }] }],
        [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: missingId, navigation: 'SWAP_STATE', transition: null }] }],
        [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: missingId, navigation: 'SCROLL_TO', transition: null }] }],
        [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'UPDATE_MEDIA_RUNTIME', destinationId: missingId, mediaAction: 'PLAY' }] }],
        [{
          trigger: { type: 'ON_CLICK' },
          actions: [{
            type: 'CONDITIONAL',
            conditionalBlocks: [
              { condition: { type: 'BOOLEAN', value: true }, actions: [{ type: 'NODE', destinationId: missingId, navigation: 'OVERLAY', transition: null }] },
            ],
          }],
        }],
        [{
          trigger: { type: 'ON_HOVER', delay: 0 },
          actions: [{ type: 'BACK' }],
          endActions: [{ type: 'NODE', destinationId: missingId, navigation: 'OVERLAY', transition: null }],
        }],
      ]
      for (const reactions of missingCases) {
        expectSetReactionsCode(validSrc.id, reactions, 'not_found')
      }
      session.flush()
    } finally {
      session.release()
    }

    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  test('readNodeNavigationReactions and QuickJS preserve interactions carrying transitionDurationVar / transitionEasingVar', async () => {
    const doc = blank('Transition Var Readback 7385')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.motion = { name: 'Motion', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes = { motion: 'Default' }
    system.variables.vDur = { name: 'SlowDur', collection: 'motion', kind: 'timing', values: { Default: 450 } }
    system.variables.vEase = { name: 'LinEase', collection: 'motion', kind: 'easing', values: { Default: 'linear' } }

    const f1 = node('frame', 0, 0, 200, 200)
    const f2 = node('frame', 240, 0, 200, 200)
    const f3 = node('frame', 480, 0, 200, 200)
    doc.nodes = { [f1.id]: f1, [f2.id]: f2, [f3.id]: f3 }
    doc.pages[0].children = [f1.id, f2.id, f3.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [f1.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'navigate',
            target: f2.id,
            transitionStyle: 'dissolve',
            transitionDurationVar: 'vDur',
            transitionEasingVar: 'vEase',
          }],
        }],
      },
    }
    assertWasmValid(doc)

    const directRead = readNodeNavigationReactions(doc, f1.id)
    expect(directRead).toHaveLength(1)
    expect(directRead[0].actions[0]).toMatchObject({
      type: 'NODE',
      destinationId: f2.id,
      navigation: 'NAVIGATE',
      transition: { type: 'DISSOLVE', duration: 0.45, easing: { type: 'LINEAR' } },
    })

    // Real QuickJS read-append-write must keep the existing transitionDurationVar interaction instead of deleting it.
    const editor = makeEditor(doc)
    const out = await runQuickJs<{ beforeCount: number; afterCount: number; firstTransition: unknown }>(
      editor,
      `
        (async () => {
          const src = figma.getNodeById(${JSON.stringify(f1.id)})
          const existing = src.reactions
          await src.setReactionsAsync([
            ...existing,
            { trigger: { type: 'ON_DRAG' }, actions: [{ type: 'NODE', destinationId: ${JSON.stringify(f3.id)}, navigation: 'NAVIGATE', transition: null }] },
          ])
          const after = src.reactions
          figma.ui.postMessage({
            beforeCount: existing.length,
            afterCount: after.length,
            firstTransition: after[0] && after[0].actions[0] && after[0].actions[0].transition,
          })
          figma.closePlugin()
        })()
      `,
    )
    expect(out.beforeCount).toBe(1)
    expect(out.afterCount).toBe(2)
    expect(out.firstTransition).toEqual({ type: 'DISSOLVE', duration: 0.45, easing: { type: 'LINEAR' } })
    expect(editor.authoredDocument.prototype?.interactions[f1.id]).toHaveLength(2)
    assertWasmValid(editor.authoredDocument)
  })
})

describe('#7395 Instance override extended keys (selective paste + target delete/demote pruning) & plugin readReactions on instances', () => {
  test('pasteSelectiveProperties(interactions) onto materialized instanceOrigin child preserves Cmd+K and F1 extended keys', () => {
    const doc = blank('Selective Paste Child Extended Keys 7395')
    doc.schemaVersion = 42
    const master = node('frame', 0, -240, 120, 48)
    master.component = { variants: {}, properties: {} }
    const masterChild = node('rectangle', 8, 8, 40, 24)
    master.children = [masterChild.id]

    const srcBtn = node('rectangle', 0, 0, 80, 40)
    const frameA = node('frame', 120, 0, 240, 240)
    const frameB = node('frame', 400, 0, 240, 240)
    const frameC = node('frame', 680, 0, 240, 240)
    doc.nodes = {
      [master.id]: master,
      [masterChild.id]: masterChild,
      [srcBtn.id]: srcBtn,
      [frameA.id]: frameA,
      [frameB.id]: frameB,
      [frameC.id]: frameC,
    }
    doc.pages[0].children = [master.id, srcBtn.id, frameA.id, frameB.id, frameC.id]
    stampKeys(doc, master.id)

    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [srcBtn.id]: [
          { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
        ],
      },
    }
    expect(writePrototypeInteractionKey(doc, srcBtn.id, 0, 'Cmd+K')).toBe(true)
    expect(writePrototypeInteractionKey(doc, srcBtn.id, 1, 'F1')).toBe(true)

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 20 }, frameA.id)
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const genChild = Object.values(editor.authoredDocument.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === masterChild.id,
    )
    expect(genChild).toBeDefined()

    const packet = readProperties(copyProperties(editor.authoredDocument, srcBtn.id, 'all'))
    const commit = editor.change('Selective paste interactions onto instance child', draft => {
      pasteSelectiveProperties(draft, [genChild!.id], packet, 'interactions')
    })
    expect(commit.status).toBe('committed')

    const after = editor.authoredDocument
    expect(effectivePrototypeInteractions(after, genChild!.id).map(ev => ev.key)).toEqual(['Cmd+K', 'F1'])
    expect(readPrototypeExtendedKey(after, genChild!.id, 0)).toBe('Cmd+K')
    expect(readPrototypeExtendedKey(after, genChild!.id, 1)).toBe('F1')
    const rawOverride = after.nodes[instId].instance?.overrides[genChild!.instanceOrigin!.key]?.prototypeInteractions as Interaction[]
    expect(rawOverride.map(ev => ev.key)).toEqual(['K', 'Enter'])
    assertWasmValid(after)
  })

  test('deleting or demoting target frame reindexes prototypeExtendedKeys on both instance $root and materialized child overrides', () => {
    const buildInstancePruneDoc = () => {
      const doc = blank('Prune Instance Extended Keys 7395')
      doc.schemaVersion = 42
      const master = node('frame', 0, -240, 120, 48)
      master.component = { variants: {}, properties: {} }
      const masterChild = node('rectangle', 8, 8, 40, 24)
      master.children = [masterChild.id]

      const frameA = node('frame', 0, 0, 240, 240)
      const frameB = node('frame', 280, 0, 240, 240)
      const frameC = node('frame', 560, 0, 240, 240)
      doc.nodes = {
        [master.id]: master,
        [masterChild.id]: masterChild,
        [frameA.id]: frameA,
        [frameB.id]: frameB,
        [frameC.id]: frameC,
      }
      doc.pages[0].children = [master.id, frameA.id, frameB.id, frameC.id]
      stampKeys(doc, master.id)

      const instRootId = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 20 }, frameA.id)
      const instChildOwnerId = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 100 }, frameA.id)
      const childKey = doc.nodes[masterChild.id].componentKey || masterChild.id

      doc.nodes[instRootId].instance!.overrides.$root = {
        prototypeInteractions: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
          { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
        ],
      }
      expect(writePrototypeInteractionKey(doc, instRootId, 1, 'Cmd+K')).toBe(true)

      doc.nodes[instChildOwnerId].instance!.overrides[childKey] = {
        prototypeInteractions: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
          { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
        ],
      }
      assertWasmValid(doc)

      const editor = makeEditor(doc)
      const genChild = Object.values(editor.authoredDocument.nodes).find(
        n => n.instanceOrigin?.owner === instChildOwnerId && n.instanceOrigin.source === masterChild.id,
      )
      expect(genChild).toBeDefined()
      const setupCommit = editor.change('Write child override extended key', draft => {
        expect(writePrototypeInteractionKey(draft, genChild!.id, 1, 'Cmd+K')).toBe(true)
      })
      expect(setupCommit.status).toBe('committed')
      expect(effectivePrototypeInteractions(editor.authoredDocument, instRootId).map(e => e.key ?? null)).toEqual([null, 'Cmd+K'])
      expect(effectivePrototypeInteractions(editor.authoredDocument, genChild!.id).map(e => e.key ?? null)).toEqual([null, 'Cmd+K'])
      return { editor, frameB, frameC, instRootId, genChildId: genChild!.id }
    }

    // Case 1: Deleting frameB triggers prunePrototypeReferences
    const delCase = buildInstancePruneDoc()
    delCase.editor.select([delCase.frameB.id])
    delCase.editor.remove()
    expect(effectivePrototypeInteractions(delCase.editor.authoredDocument, delCase.instRootId).map(e => e.key)).toEqual(['Cmd+K'])
    expect(effectivePrototypeInteractions(delCase.editor.authoredDocument, delCase.genChildId).map(e => e.key)).toEqual(['Cmd+K'])
    expect(readPrototypeExtendedKey(delCase.editor.authoredDocument, delCase.instRootId, 0)).toBe('Cmd+K')
    expect(readPrototypeExtendedKey(delCase.editor.authoredDocument, delCase.instRootId, 1)).toBeUndefined()
    expect(readPrototypeExtendedKey(delCase.editor.authoredDocument, delCase.genChildId, 0)).toBe('Cmd+K')
    expect(readPrototypeExtendedKey(delCase.editor.authoredDocument, delCase.genChildId, 1)).toBeUndefined()
    assertWasmValid(delCase.editor.authoredDocument)

    // Case 2: Demoting frameB triggers pruneDemotedFrameTargets
    const demoteCase = buildInstancePruneDoc()
    const demoteCommit = demoteCase.editor.change('Demote frameB', draft => {
      draft.nodes[demoteCase.frameB.id].kind = 'group'
      pruneDemotedFrameTargets(draft, [demoteCase.frameB.id])
    })
    expect(demoteCommit.status).toBe('committed')
    expect(effectivePrototypeInteractions(demoteCase.editor.authoredDocument, demoteCase.instRootId).map(e => e.key)).toEqual(['Cmd+K'])
    expect(effectivePrototypeInteractions(demoteCase.editor.authoredDocument, demoteCase.genChildId).map(e => e.key)).toEqual(['Cmd+K'])
    expect(readPrototypeExtendedKey(demoteCase.editor.authoredDocument, demoteCase.instRootId, 0)).toBe('Cmd+K')
    expect(readPrototypeExtendedKey(demoteCase.editor.authoredDocument, demoteCase.genChildId, 0)).toBe('Cmd+K')
    assertWasmValid(demoteCase.editor.authoredDocument)
  })

  test('plugin readReactions (readNodeNavigationReactions + QuickJS) returns instance $root overrides, child overrides, and inherited master reactions', async () => {
    const doc = blank('Plugin Read Instance Reactions 7395')
    doc.schemaVersion = 42
    const master = node('frame', 0, -240, 120, 48)
    master.component = { variants: {}, properties: {} }
    const masterChild = node('rectangle', 8, 8, 40, 24)
    master.children = [masterChild.id]

    const frameA = node('frame', 0, 0, 240, 240)
    const frameB = node('frame', 280, 0, 240, 240)
    const frameC = node('frame', 560, 0, 240, 240)
    doc.nodes = {
      [master.id]: master,
      [masterChild.id]: masterChild,
      [frameA.id]: frameA,
      [frameB.id]: frameB,
      [frameC.id]: frameC,
    }
    doc.pages[0].children = [master.id, frameA.id, frameB.id, frameC.id]
    stampKeys(doc, master.id)

    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [master.id]: [
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
        ],
        [masterChild.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
        ],
      },
    }
    expect(writePrototypeInteractionKey(doc, master.id, 0, 'F5')).toBe(true)

    const instInheritedId = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 20 }, frameA.id)
    const instRootOverrideId = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 80 }, frameA.id)
    const instChildOverrideId = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 140 }, frameA.id)

    doc.nodes[instRootOverrideId].instance!.overrides.$root = {
      prototypeInteractions: [
        { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
      ],
    }
    expect(writePrototypeInteractionKey(doc, instRootOverrideId, 0, 'Cmd+K')).toBe(true)

    const childKey = doc.nodes[masterChild.id].componentKey || masterChild.id
    doc.nodes[instChildOverrideId].instance!.overrides[childKey] = {
      prototypeInteractions: [
        { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
      ],
    }
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const genChildOverride = Object.values(editor.authoredDocument.nodes).find(
      n => n.instanceOrigin?.owner === instChildOverrideId && n.instanceOrigin.source === masterChild.id,
    )
    const genChildInherited = Object.values(editor.authoredDocument.nodes).find(
      n => n.instanceOrigin?.owner === instInheritedId && n.instanceOrigin.source === masterChild.id,
    )
    expect(genChildOverride).toBeDefined()
    expect(genChildInherited).toBeDefined()

    const writeChildKey = editor.change('Write F1 on child override', draft => {
      expect(writePrototypeInteractionKey(draft, genChildOverride!.id, 0, 'F1')).toBe(true)
    })
    expect(writeChildKey.status).toBe('committed')

    // Direct host helper checks
    expect(readNodeNavigationReactions(editor.authoredDocument, instInheritedId)).toMatchObject([
      { trigger: { type: 'ON_KEY_DOWN', keyCodes: [116] }, actions: [{ destinationId: frameB.id, transition: null }] },
    ])
    expect(readNodeNavigationReactions(editor.authoredDocument, genChildInherited!.id)).toMatchObject([
      { trigger: { type: 'ON_CLICK' }, actions: [{ destinationId: frameB.id, transition: null }] },
    ])
    expect(readNodeNavigationReactions(editor.authoredDocument, instRootOverrideId)).toMatchObject([
      { trigger: { type: 'ON_KEY_DOWN', keyCodes: [91, 75] }, actions: [{ destinationId: frameC.id, transition: null }] },
    ])
    expect(readNodeNavigationReactions(editor.authoredDocument, genChildOverride!.id)).toMatchObject([
      { trigger: { type: 'ON_KEY_DOWN', keyCodes: [112] }, actions: [{ destinationId: frameC.id, transition: null }] },
    ])

    // Real QuickJS checks (`node.reactions`)
    const quickOut = await runQuickJs<{
      inherited: Array<Record<string, unknown>>
      childInherited: Array<Record<string, unknown>>
      rootOverride: Array<Record<string, unknown>>
      childOverride: Array<Record<string, unknown>>
    }>(
      editor,
      `
        const inherited = figma.getNodeById(${JSON.stringify(instInheritedId)}).reactions
        const childInherited = figma.getNodeById(${JSON.stringify(instInheritedId)}).children[0].reactions
        const rootOverride = figma.getNodeById(${JSON.stringify(instRootOverrideId)}).reactions
        const childOverride = figma.getNodeById(${JSON.stringify(instChildOverrideId)}).children[0].reactions
        figma.ui.postMessage({ inherited, childInherited, rootOverride, childOverride })
        figma.closePlugin()
      `,
    )
    expect(quickOut.inherited).toMatchObject([
      { trigger: { type: 'ON_KEY_DOWN', keyCodes: [116] }, actions: [{ destinationId: frameB.id, transition: null }] },
    ])
    expect(quickOut.childInherited).toMatchObject([
      { trigger: { type: 'ON_CLICK' }, actions: [{ destinationId: frameB.id, transition: null }] },
    ])
    expect(quickOut.rootOverride).toMatchObject([
      { trigger: { type: 'ON_KEY_DOWN', keyCodes: [91, 75] }, actions: [{ destinationId: frameC.id, transition: null }] },
    ])
    expect(quickOut.childOverride).toMatchObject([
      { trigger: { type: 'ON_KEY_DOWN', keyCodes: [112] }, actions: [{ destinationId: frameC.id, transition: null }] },
    ])
  })
})
