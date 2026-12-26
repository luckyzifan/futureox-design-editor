import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { createEditorDesignAutomation } from './automation'
import * as Components from './components'
import { lintDesignDocument } from './design-ai/design-linter'
import { extractDesignSystemFromCanvas } from './design-ai/design-system-extract'
import { extractMakeKitLibrary } from './design-ai/make-kits'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { readLayerExportOptions, setLayerExportOptions } from './export-metadata'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import {
  blank,
  defaultTextStyle,
  node,
  paint,
  uid,
  validateDocument,
  type DesignDocument,
} from './model'
import { toFigmaExportSettings } from './plugins/rich-host/figma-export-settings'
import { openPlugin, parsePluginManifest, type PluginBundle } from './plugins/rich-host'

const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makePluginBundle(id: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: `R18B ${id}`,
      id: `local.test.r18b.${id}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

async function runFigmaPlugin(editor: Editor, id: string, main: string) {
  const messages: unknown[] = []
  const run = await openPlugin(editor, makePluginBundle(id, main), {
    onPostMessage: msg => messages.push(msg),
  })
  try {
    return { closeMessage: run.closeMessage, messages }
  } finally {
    run.close()
  }
}

// ============================================================================
// #7370 — automation/interactions.ts fail-closed guards
// ============================================================================
describe('#7370 automation interactions enforce lock, instanceOrigin, and protected page guards', () => {
  function setupGuardedDoc() {
    const doc = blank('Guarded Interactions #7370')
    doc.schemaVersion = 42
    const system = emptySystem()
    const mainPage = doc.pages[0]
    const libPageId = uid()
    const hiddenPageId = uid()
    const auxPageId = uid()
    doc.pages.push(
      { id: libPageId, name: 'External Library', children: [], background: '#ffffff' },
      { id: hiddenPageId, name: 'Internal Only Canvas', children: [], background: '#ffffff' },
      { id: auxPageId, name: 'Sketch Symbols Aux', children: [], background: '#ffffff' },
    )
    system.libraries = {
      ext_lib: {
        name: 'External UI Kit',
        version: 1,
        digest: 'sha256-ext-lib',
        pageId: libPageId,
        componentIds: [],
        nodeMap: {},
      },
    }
    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [hiddenPageId] },
      sketchAuxiliaryPages: { [auxPageId]: 'Sketch Symbols Aux' },
    }
    doc.designSystem = system

    const unlockedBtn = node('frame', 20, 20, 120, 44)
    unlockedBtn.name = 'UnlockedBtn'
    const destination = node('frame', 200, 20, 320, 240)
    destination.name = 'Destination'
    const lockedBtn = node('frame', 20, 90, 120, 44)
    lockedBtn.name = 'LockedBtn'
    lockedBtn.locked = true
    const lockedContainer = node('frame', 20, 160, 200, 100)
    lockedContainer.name = 'LockedContainer'
    lockedContainer.locked = true
    const lockedChild = node('rectangle', 10, 10, 60, 32)
    lockedChild.name = 'ChildOfLocked'
    lockedContainer.children = [lockedChild.id]

    const masterComp = node('frame', 20, 300, 120, 44)
    masterComp.name = 'MasterButton'
    masterComp.component = { variants: {}, properties: {} }
    const masterLabel = node('text', 8, 8, 80, 24)
    masterLabel.name = 'MasterLabel'
    masterLabel.text = 'Click'
    masterComp.children = [masterLabel.id]

    const libMaster = node('frame', 0, 0, 120, 44)
    libMaster.name = 'ExtLibMaster'
    libMaster.component = { variants: {}, properties: {} }
    system.libraries.ext_lib.componentIds.push(libMaster.id)

    const hiddenNode = node('frame', 0, 0, 100, 60)
    hiddenNode.name = 'FigInternalNode'
    const auxNode = node('frame', 0, 0, 100, 60)
    auxNode.name = 'SketchAuxNode'

    for (const n of [
      unlockedBtn, destination, lockedBtn, lockedContainer, lockedChild,
      masterComp, masterLabel, libMaster, hiddenNode, auxNode,
    ]) {
      doc.nodes[n.id] = n
    }
    mainPage.children = [unlockedBtn.id, destination.id, lockedBtn.id, lockedContainer.id, masterComp.id]
    doc.pages[1].children = [libMaster.id]
    doc.pages[2].children = [hiddenNode.id]
    doc.pages[3].children = [auxNode.id]

    const instId = Components.insertInstance(doc, masterComp.id, mainPage.id, { x: 200, y: 300 })
    const editor = makeEditor(doc)
    const instOriginChildId = editor.state.doc.nodes[instId].children[0]
    expect(editor.state.doc.nodes[instOriginChildId].instanceOrigin).toBeTruthy()
    validateDocument(editor.state.doc)

    const automation = createEditorDesignAutomation(editor)
    return {
      editor,
      automation,
      mainPageId: mainPage.id,
      libPageId,
      hiddenPageId,
      auxPageId,
      unlockedBtnId: unlockedBtn.id,
      destinationId: destination.id,
      lockedBtnId: lockedBtn.id,
      lockedChildId: lockedChild.id,
      instId,
      instOriginChildId,
      libMasterId: libMaster.id,
      hiddenNodeId: hiddenNode.id,
      auxNodeId: auxNode.id,
    }
  }

  it('blocks prototype.interaction.set, prototype.set, and prototype.interaction.remove on locked, instanceOrigin, and protected-page hosts/targets', async () => {
    const fx = setupGuardedDoc()
    const call = async (method: string, params: Record<string, unknown>) => {
      const head = await fx.automation.execute({ method: 'document.get', params: {} })
      return fx.automation.execute({
        method,
        params,
        documentId: head.documentId,
        session: head.session,
        expectedRevision: head.revision,
      })
    }

    // Locked host and child of locked ancestor are rejected
    const lockedDirect = await call('prototype.interaction.set', {
      nodeId: fx.lockedBtnId,
      index: 0,
      interaction: { trigger: 'click', actions: [{ kind: 'navigate', target: fx.destinationId }] },
    })
    expect(lockedDirect.ok).toBe(false)
    if (!lockedDirect.ok) expect(lockedDirect.error.message).toMatch(/locked/i)

    const lockedAncestor = await call('prototype.interaction.set', {
      nodeId: fx.lockedChildId,
      index: 0,
      interaction: { trigger: 'click', actions: [{ kind: 'navigate', target: fx.destinationId }] },
    })
    expect(lockedAncestor.ok).toBe(false)
    if (!lockedAncestor.ok) expect(lockedAncestor.error.message).toMatch(/locked/i)

    // Volatile instanceOrigin internal node is rejected
    const instOriginRes = await call('prototype.interaction.set', {
      nodeId: fx.instOriginChildId,
      index: 0,
      interaction: { trigger: 'click', actions: [{ kind: 'navigate', target: fx.destinationId }] },
    })
    expect(instOriginRes.ok).toBe(false)
    if (!instOriginRes.ok) expect(instOriginRes.error.message).toMatch(/instance internals/i)

    // Hosts on protected pages (external library / Figma internal / Sketch aux) are rejected
    for (const hostId of [fx.libMasterId, fx.hiddenNodeId, fx.auxNodeId]) {
      const res = await call('prototype.interaction.set', {
        nodeId: hostId,
        index: 0,
        interaction: { trigger: 'click', actions: [{ kind: 'navigate', target: fx.destinationId }] },
      })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.message).toMatch(/protected|read-only/i)
    }

    // Targets inside protected pages (direct and via prototype.set) are rejected
    for (const targetId of [fx.libMasterId, fx.hiddenNodeId, fx.auxNodeId]) {
      const res1 = await call('prototype.interaction.set', {
        nodeId: fx.unlockedBtnId,
        index: 0,
        interaction: { trigger: 'click', actions: [{ kind: 'navigate', target: targetId }] },
      })
      expect(res1.ok).toBe(false)
      if (!res1.ok) expect(res1.error.message).toMatch(/protected|read-only/i)

      const res2 = await call('prototype.set', {
        prototype: {
          interactions: {
            [fx.unlockedBtnId]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: targetId }] }],
          },
        },
      })
      expect(res2.ok).toBe(false)
      if (!res2.ok) expect(res2.error.message).toMatch(/protected|read-only/i)
    }

    // prototype.set rejects protected startNode, locked host, and instanceOrigin host
    const badStart = await call('prototype.set', {
      prototype: { startNode: fx.libMasterId, interactions: {} },
    })
    expect(badStart.ok).toBe(false)
    if (!badStart.ok) expect(badStart.error.message).toMatch(/protected|read-only/i)

    const badLockedHost = await call('prototype.set', {
      prototype: {
        interactions: {
          [fx.lockedBtnId]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
        },
      },
    })
    expect(badLockedHost.ok).toBe(false)
    if (!badLockedHost.ok) expect(badLockedHost.error.message).toMatch(/locked/i)

    const badOriginHost = await call('prototype.set', {
      prototype: {
        interactions: {
          [fx.instOriginChildId]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
        },
      },
    })
    expect(badOriginHost.ok).toBe(false)
    if (!badOriginHost.ok) expect(badOriginHost.error.message).toMatch(/instance internals/i)

    // No partial mutation leaked into document
    expect(fx.editor.state.doc.prototype).toBeUndefined()

    // Valid unlocked host + editable target succeeds
    const valid = await call('prototype.interaction.set', {
      nodeId: fx.unlockedBtnId,
      index: 0,
      interaction: { trigger: 'click', actions: [{ kind: 'navigate', target: fx.destinationId }] },
    })
    expect(valid.ok).toBe(true)
    expect(fx.editor.state.doc.prototype?.interactions[fx.unlockedBtnId]).toHaveLength(1)

    // Locking the host afterwards blocks prototype.interaction.remove
    fx.editor.change('lock host', draft => {
      draft.nodes[fx.unlockedBtnId].locked = true
    })
    const lockedRemove = await call('prototype.interaction.remove', { nodeId: fx.unlockedBtnId, index: 0 })
    expect(lockedRemove.ok).toBe(false)
    if (!lockedRemove.ok) expect(lockedRemove.error.message).toMatch(/locked/i)
    expect(fx.editor.state.doc.prototype?.interactions[fx.unlockedBtnId]).toHaveLength(1)
    validateDocument(fx.editor.state.doc)
  })

  it('blocks animation.create and review.create/edit on protected pages and volatile instanceOrigin nodes', async () => {
    const fx = setupGuardedDoc()
    const call = async (method: string, params: Record<string, unknown>) => {
      const head = await fx.automation.execute({ method: 'document.get', params: {} })
      return fx.automation.execute({
        method,
        params,
        documentId: head.documentId,
        session: head.session,
        expectedRevision: head.revision,
      })
    }

    // animation.create rejects external library, Figma internal hidden page, Sketch aux page, locked layer, and instanceOrigin
    for (const [pageId, nodeId] of [
      [fx.libPageId, fx.libMasterId],
      [fx.hiddenPageId, fx.hiddenNodeId],
      [fx.auxPageId, fx.auxNodeId],
    ]) {
      const res = await call('animation.create', { pageId, nodeIds: [nodeId] })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.message).toMatch(/protected|read-only/i)
    }
    const animLocked = await call('animation.create', { pageId: fx.mainPageId, nodeIds: [fx.lockedBtnId] })
    expect(animLocked.ok).toBe(false)
    const animOrigin = await call('animation.create', { pageId: fx.mainPageId, nodeIds: [fx.instOriginChildId] })
    expect(animOrigin.ok).toBe(false)
    if (!animOrigin.ok) expect(animOrigin.error.message).toMatch(/instance internals/i)
    expect(fx.editor.state.doc.animations ?? []).toHaveLength(0)

    // review.create rejects external library, Figma internal hidden page, Sketch aux page, and instanceOrigin node
    for (const pageId of [fx.libPageId, fx.hiddenPageId, fx.auxPageId]) {
      const res = await call('review.create', { pageId, x: 0, y: 0, text: 'Ghost comment' })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.message).toMatch(/protected|read-only/i)
    }
    const reviewOrigin = await call('review.create', {
      pageId: fx.mainPageId,
      nodeId: fx.instOriginChildId,
      x: 10,
      y: 10,
      text: 'Volatile origin comment',
    })
    expect(reviewOrigin.ok).toBe(false)
    if (!reviewOrigin.ok) expect(reviewOrigin.error.message).toMatch(/instance internals/i)
    expect(fx.editor.state.doc.reviews ?? []).toHaveLength(0)

    // Valid animation and review creation succeed; review.edit still rejects rebinding to instanceOrigin
    const animOk = await call('animation.create', { pageId: fx.mainPageId, nodeIds: [fx.unlockedBtnId], descendants: false })
    expect(animOk.ok).toBe(true)
    const revOk = await call('review.create', {
      pageId: fx.mainPageId,
      nodeId: fx.unlockedBtnId,
      x: 10,
      y: 10,
      text: 'Valid comment',
    })
    expect(revOk.ok).toBe(true)
    if (!revOk.ok) throw new Error('expected review.create to succeed')
    const revId = fx.editor.state.doc.reviews?.[0]?.id
    expect(revId).toBeTruthy()
    const editOrigin = await call('review.edit', { id: revId, nodeId: fx.instOriginChildId })
    expect(editOrigin.ok).toBe(false)
    if (!editOrigin.ok) expect(editOrigin.error.message).toMatch(/instance internals/i)
    expect(fx.editor.state.doc.reviews?.[0].nodeId).toBe(fx.unlockedBtnId)
    validateDocument(fx.editor.state.doc)
  })
})

// ============================================================================
// #7369 — design-system-extract.ts & make-kits.ts
// ============================================================================
describe('#7369 design-system-extract and make-kits prune hidden subtrees/pages, resolve aliases & extended overrides, and filter hiddenFromPublishing', () => {
  it('excludes hidden ancestors, internal default fontId, protected pages, and private tokens/styles while resolving aliases and extended collection overrides', () => {
    const doc = blank('Design System R18B #7369')
    doc.schemaVersion = 42
    const mainPage = doc.pages[0]
    const libPageId = uid()
    const hiddenPageId = uid()
    const auxPageId = uid()
    doc.pages.push(
      { id: libPageId, name: 'External Library', children: [], background: '#ffffff' },
      { id: hiddenPageId, name: 'Internal Only Canvas', children: [], background: '#ffffff' },
      { id: auxPageId, name: 'Sketch Aux', children: [], background: '#ffffff' },
    )

    const system = emptySystem()
    system.libraries = {
      ext_lib: {
        name: 'External Kit',
        version: 1,
        digest: 'sha256-ext-kit',
        pageId: libPageId,
        componentIds: [],
        nodeMap: {},
      },
    }
    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [hiddenPageId] },
      sketchAuxiliaryPages: { [auxPageId]: 'Sketch Aux' },
    }
    system.collections = {
      primitives: { name: 'Primitives', modes: ['Light'], defaultMode: 'Light' },
      brand: {
        name: 'Brand',
        modes: ['Light'],
        defaultMode: 'Light',
        extendsCollectionId: 'primitives',
        overrides: {
          var_brand: { Light: '#16A34A' },
        },
      },
      privateCol: {
        name: 'PrivateInternal',
        modes: ['Light'],
        defaultMode: 'Light',
        hiddenFromPublishing: true,
      },
    }
    system.activeModes = { primitives: 'Light', brand: 'Light', privateCol: 'Light' }
    system.variables = {
      var_brand: { name: 'Primary', collection: 'primitives', kind: 'color', values: { Light: '#2563EB' } },
      var_button_bg: { name: 'ButtonBg', collection: 'primitives', kind: 'color', values: { Light: { alias: 'var_brand' } } },
      var_cta_bg: { name: 'CtaBg', collection: 'primitives', kind: 'color', values: { Light: { alias: 'var_button_bg' } } },
      var_internal: {
        name: '_InternalToken',
        collection: 'primitives',
        kind: 'color',
        hiddenFromPublishing: true,
        values: { Light: '#FF00FF' },
      },
      var_private_col_token: {
        name: 'SecretColor',
        collection: 'privateCol',
        kind: 'color',
        values: { Light: '#FE0000' },
      },
    }
    system.styles = {
      s_body: { name: 'BodyText', kind: 'text', value: { ...defaultTextStyle(), fontSize: 14, color: '#111827' } },
      s_surface: { name: 'Surface', kind: 'paint', value: [paint('#F8FAFC')] },
      s_internal: { name: '_InternalStyle', kind: 'paint', hiddenFromPublishing: true, value: [paint('#FF00FF')] },
    }
    doc.designSystem = system
    const interBytes = readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url))
    const poppinsBytes = readFileSync(new URL('../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url))
    doc.fonts = {
      'font-inter-regular': {
        family: 'Inter',
        index: 0,
        postscript: 'Inter-Regular',
        data: interBytes.toString('base64'),
      },
      'font-poppins-hidden': {
        family: 'Poppins',
        index: 0,
        postscript: 'Poppins-Regular',
        data: poppinsBytes.toString('base64'),
      },
    }

    // Visible user page content
    const visibleCard = node('frame', 0, 0, 320, 200)
    visibleCard.name = 'VisibleCard'
    visibleCard.fills = [paint('#F8FAFC')]
    const visibleHeading = node('text', 16, 16, 200, 28)
    visibleHeading.name = 'VisibleHeading'
    visibleHeading.text = 'Brand Heading'
    visibleHeading.fontSize = 20
    visibleHeading.fills = [paint('#111827')]
    visibleHeading.textStyle = { ...defaultTextStyle(), fontId: 'font-inter-regular' }
    const defaultFontCaption = node('text', 16, 52, 200, 20)
    defaultFontCaption.name = 'DefaultFontCaption'
    defaultFontCaption.text = 'Fallback caption'
    defaultFontCaption.fontSize = 14
    defaultFontCaption.fills = [paint('#111827')]
    defaultFontCaption.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    visibleCard.children = [visibleHeading.id, defaultFontCaption.id]

    const localComp = node('frame', 360, 0, 120, 44)
    localComp.name = 'LocalButton'
    localComp.component = { variants: {}, properties: {} }
    localComp.fills = [paint('#2563EB')]

    // Hidden parent frame containing visible:true descendants that must be pruned
    const hiddenFrame = node('frame', 0, 240, 240, 120)
    hiddenFrame.name = 'HiddenFrame'
    hiddenFrame.visible = false
    const hiddenChildText = node('text', 10, 10, 180, 24)
    hiddenChildText.name = 'HiddenChildText'
    hiddenChildText.visible = true
    hiddenChildText.text = 'Secret'
    hiddenChildText.fontSize = 33
    hiddenChildText.fills = [paint('#AB12CD')]
    hiddenChildText.textStyle = { ...defaultTextStyle(), fontId: 'font-poppins-hidden' }
    const hiddenChildComp = node('frame', 10, 40, 80, 32)
    hiddenChildComp.name = 'HiddenComp'
    hiddenChildComp.visible = true
    hiddenChildComp.component = { variants: {}, properties: {} }
    hiddenFrame.children = [hiddenChildText.id, hiddenChildComp.id]

    // External read-only library master, Figma internal page node, Sketch aux page node
    const extLibMaster = node('frame', 0, 0, 140, 48)
    extLibMaster.name = 'ExternalLibMaster'
    extLibMaster.component = { variants: {}, properties: {} }
    extLibMaster.fills = [paint('#123456')]
    system.libraries.ext_lib.componentIds.push(extLibMaster.id)

    const figInternalNode = node('rectangle', 0, 0, 100, 100)
    figInternalNode.name = 'FigInternalSwatch'
    figInternalNode.fills = [paint('#654321')]

    const sketchAuxNode = node('rectangle', 0, 0, 100, 100)
    sketchAuxNode.name = 'SketchAuxSwatch'
    sketchAuxNode.fills = [paint('#789ABC')]

    for (const n of [
      visibleCard, visibleHeading, defaultFontCaption, localComp,
      hiddenFrame, hiddenChildText, hiddenChildComp,
      extLibMaster, figInternalNode, sketchAuxNode,
    ]) {
      doc.nodes[n.id] = n
    }
    mainPage.children = [visibleCard.id, localComp.id, hiddenFrame.id]
    doc.pages[1].children = [extLibMaster.id]
    doc.pages[2].children = [figInternalNode.id]
    doc.pages[3].children = [sketchAuxNode.id]

    const editor = makeEditor(doc)
    validateDocument(editor.state.doc)

    const extracted = extractDesignSystemFromCanvas(editor)
    const colorHexes = extracted.colors.map(c => c.hex)
    expect(colorHexes).toContain('#111827')
    expect(colorHexes).toContain('#F8FAFC')
    expect(colorHexes).toContain('#2563EB')
    expect(colorHexes).not.toContain('#AB12CD')
    expect(colorHexes).not.toContain('#123456')
    expect(colorHexes).not.toContain('#654321')
    expect(colorHexes).not.toContain('#789ABC')

    expect(extracted.fontFamilies).toEqual(['Inter'])
    expect(extracted.fontFamilies).not.toContain('default')
    expect(extracted.fontFamilies).not.toContain('Poppins')
    expect(extracted.fontSizes.map(s => s.size)).not.toContain(33)
    expect(extracted.knowledgeDoc.content).toContain('LocalButton')
    expect(extracted.knowledgeDoc.content).not.toContain('ExternalLibMaster')
    expect(extracted.knowledgeDoc.content).not.toContain('HiddenComp')
    expect(extracted.knowledgeDoc.content).not.toContain('字体族：default')

    const kit = extractMakeKitLibrary(editor)
    // Resolved alias chains (single & multi-hop), no raw alias:<id> strings
    expect(kit.variables.some(v => v.value.startsWith('alias:'))).toBe(false)
    expect(kit.variables.find(v => v.name === 'Primitives/Primary')?.value).toBe('#2563EB')
    expect(kit.variables.find(v => v.name === 'Primitives/ButtonBg')?.value).toBe('#2563EB')
    expect(kit.variables.find(v => v.name === 'Primitives/CtaBg')?.value).toBe('#2563EB')
    // Extended collection overrides + re-resolved aliases included
    expect(kit.variables.find(v => v.name === 'Brand/Primary')?.value).toBe('#16A34A')
    expect(kit.variables.find(v => v.name === 'Brand/ButtonBg')?.value).toBe('#16A34A')
    expect(kit.variables.find(v => v.name === 'Brand/CtaBg')?.value).toBe('#16A34A')
    // Private variables, collections, and styles excluded
    expect(kit.variables.some(v => v.name.includes('_InternalToken'))).toBe(false)
    expect(kit.variables.some(v => v.name.includes('SecretColor'))).toBe(false)
    expect(kit.styles.map(s => s.name)).toEqual(['BodyText', 'Surface'])
    expect(kit.styles.some(s => s.name === '_InternalStyle')).toBe(false)
    // Protected & hidden components excluded
    expect(kit.components.map(c => c.name)).toEqual(['LocalButton'])
    expect(kit.typography.fonts).toEqual(['Inter'])
  })
})

// ============================================================================
// #7368 — design-ai/design-linter.ts
// ============================================================================
describe('#7368 lintDesignDocument excludes protected pages, multiplies ancestor opacity, and fixes unbound-color-token accuracy', () => {
  it('excludes non-editable pages, catches low-contrast text inside translucent ancestors, and handles textStyle & overridden Sketch styles accurately', () => {
    const doc = blank('Linter R18B #7368')
    doc.schemaVersion = 42
    const mainPage = doc.pages[0]
    mainPage.background = '#ffffff'
    const libPageId = uid()
    const hiddenPageId = uid()
    const auxPageId = uid()
    doc.pages.push(
      { id: libPageId, name: 'External Library', children: [], background: '#ffffff' },
      { id: hiddenPageId, name: 'Internal Only Canvas', children: [], background: '#ffffff' },
      { id: auxPageId, name: 'Sketch Aux', children: [], background: '#ffffff' },
    )

    const system = emptySystem()
    system.collections = { tokens: { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' } }
    system.activeModes = { tokens: 'Light' }
    system.variables = {
      v_text: { name: 'text/primary', collection: 'tokens', kind: 'color', values: { Light: '#000000' } },
      v_surface: { name: 'surface/card', collection: 'tokens', kind: 'color', values: { Light: '#FFFFFF' } },
    }
    system.styles = {
      s_card_bg: { name: 'Card/White', kind: 'paint', value: [paint('#FFFFFF')] },
      s_text_body: { name: 'Body/Dark', kind: 'text', value: { ...defaultTextStyle(), fontSize: 14, color: '#111827' } },
      s_text_no_color: {
        name: 'Body/NoColor',
        kind: 'text',
        value: { ...defaultTextStyle(), fontSize: 14, includeColor: false, color: '#111827' },
      },
    }
    system.libraries = {
      ext_lib: { name: 'External Kit', version: 1, digest: 'sha256-ext-kit', pageId: libPageId, componentIds: [], nodeMap: {} },
    }

    // White card on main page
    const card = node('frame', 0, 0, 400, 320)
    card.name = 'WhiteCard'
    card.fills = [paint('#FFFFFF')]
    card.styleRefs = { fills: 's_card_bg' }

    // Translucent container (opacity: 0.2) holding #000000 14px text -> effective #CCCCCC over #FFFFFF (~1.61:1 P0 failure)
    const fadedContainer = node('frame', 16, 16, 280, 60)
    fadedContainer.name = 'FadedWrapper'
    fadedContainer.fills = []
    fadedContainer.opacity = 0.2
    const fadedText = node('text', 0, 0, 240, 24)
    fadedText.name = 'FadedBlackText'
    fadedText.text = 'Account status updated'
    fadedText.fontSize = 14
    fadedText.fills = [paint('#000000')]
    fadedText.bindings = { 'fills.0.color': 'v_text' }
    // Also rich-text inside translucent container
    const fadedRichText = node('text', 0, 28, 240, 24)
    fadedRichText.name = 'FadedRichText'
    fadedRichText.text = 'Rich label text'
    fadedRichText.fontSize = 14
    fadedRichText.fills = [paint('#000000')]
    fadedRichText.bindings = { 'fills.0.color': 'v_text' }
    fadedRichText.textRuns = [{ start: 0, end: 4, color: '#000000' }]
    fadedContainer.children = [fadedText.id, fadedRichText.id]

    // Text bound to shared textStyle (with color #111827) -> must NOT trigger unbound-color-token
    const styledText = node('text', 16, 90, 240, 24)
    styledText.name = 'TextStyleBound'
    styledText.text = 'Order confirmed'
    styledText.fontSize = 14
    styledText.fills = [paint('#111827')]
    styledText.styleRefs = { textStyle: 's_text_body' }

    // Text bound to textStyle with includeColor:false and hardcoded fill -> SHOULD trigger unbound-color-token
    const styledNoColorText = node('text', 16, 120, 240, 24)
    styledNoColorText.name = 'TextStyleNoColor'
    styledNoColorText.text = 'Shipping details'
    styledNoColorText.fontSize = 14
    styledNoColorText.fills = [paint('#111827')]
    styledNoColorText.styleRefs = { textStyle: 's_text_no_color' }

    // Rectangle with styleRefs.fills overridden via boolean sketchLayerStyleOverridden:true -> SHOULD trigger unbound-color-token
    const overriddenRectBool = node('rectangle', 16, 160, 100, 40)
    overriddenRectBool.name = 'OverriddenRectBool'
    overriddenRectBool.fills = [paint('#DC2626')]
    overriddenRectBool.styleRefs = { fills: 's_card_bg' }
    overriddenRectBool.sketchLayerStyleOverridden = true

    // Rectangle with styleRefs.fills overridden via nodeMetadata binding sketchLayerStyleOverridden:'true' -> SHOULD trigger unbound-color-token
    const overriddenRectMeta = node('rectangle', 130, 160, 100, 40)
    overriddenRectMeta.name = 'OverriddenRectMeta'
    overriddenRectMeta.fills = [paint('#DC2626')]
    overriddenRectMeta.styleRefs = { fills: 's_card_bg' }

    // Text with styleRefs.textStyle overridden via sketchTextStyleOverridden:true -> SHOULD trigger unbound-color-token
    const overriddenTextStyle = node('text', 16, 220, 240, 24)
    overriddenTextStyle.name = 'OverriddenTextStyle'
    overriddenTextStyle.text = 'Detached style copy'
    overriddenTextStyle.fontSize = 14
    overriddenTextStyle.fills = [paint('#111827')]
    overriddenTextStyle.styleRefs = { textStyle: 's_text_body' }
    overriddenTextStyle.sketchTextStyleOverridden = true

    // Defective tiny placeholder text on all 3 protected/non-editable pages -> must be excluded from default document scan
    const libTiny = node('text', 0, 0, 120, 20)
    libTiny.name = 'LibTinyText'
    libTiny.text = 'Lorem ipsum'
    libTiny.fontSize = 8
    libTiny.fills = [paint('#E5E5E5')]
    const figHiddenTiny = node('text', 0, 0, 120, 20)
    figHiddenTiny.name = 'FigInternalHiddenText'
    figHiddenTiny.text = 'Lorem ipsum'
    figHiddenTiny.fontSize = 8
    figHiddenTiny.fills = [paint('#E5E5E5')]
    const sketchAuxTiny = node('text', 0, 0, 120, 20)
    sketchAuxTiny.name = 'SketchAuxText'
    sketchAuxTiny.text = 'Lorem ipsum'
    sketchAuxTiny.fontSize = 8
    sketchAuxTiny.fills = [paint('#E5E5E5')]

    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [hiddenPageId] },
      sketchAuxiliaryPages: { [auxPageId]: 'Sketch Aux' },
      nodeMetadata: {
        [overriddenRectMeta.id]: { bindings: { sketchLayerStyleOverridden: 'true' } },
      },
    }
    doc.designSystem = system

    card.children = [
      fadedContainer.id,
      styledText.id,
      styledNoColorText.id,
      overriddenRectBool.id,
      overriddenRectMeta.id,
      overriddenTextStyle.id,
    ]
    for (const n of [
      card, fadedContainer, fadedText, fadedRichText, styledText, styledNoColorText,
      overriddenRectBool, overriddenRectMeta, overriddenTextStyle,
      libTiny, figHiddenTiny, sketchAuxTiny,
    ]) {
      doc.nodes[n.id] = n
    }
    mainPage.children = [card.id]
    doc.pages[1].children = [libTiny.id]
    doc.pages[2].children = [figHiddenTiny.id]
    doc.pages[3].children = [sketchAuxTiny.id]
    validateDocument(doc)

    const report = lintDesignDocument(doc)

    // Zero findings from protected/non-editable pages
    const protectedIds = new Set([libTiny.id, figHiddenTiny.id, sketchAuxTiny.id])
    expect(report.findings.filter(f => protectedIds.has(f.nodeId))).toEqual([])

    // Faded plain text and faded rich text both fail WCAG contrast as P0 (~1.61:1)
    const fadedFinding = report.findings.find(f => f.nodeId === fadedText.id && f.rule === 'wcag-contrast')
    expect(fadedFinding).toBeTruthy()
    expect(fadedFinding?.severity).toBe('P0')
    expect(fadedFinding?.message).toContain('1.61:1')

    const fadedRichFinding = report.findings.find(f => f.nodeId === fadedRichText.id && f.rule === 'wcag-contrast')
    expect(fadedRichFinding).toBeTruthy()
    expect(fadedRichFinding?.severity).toBe('P0')

    // unbound-color-token accuracy
    const unboundIds = new Set(report.findings.filter(f => f.rule === 'unbound-color-token').map(f => f.nodeId))
    expect(unboundIds.has(styledText.id)).toBe(false)
    expect(unboundIds.has(styledNoColorText.id)).toBe(true)
    expect(unboundIds.has(overriddenRectBool.id)).toBe(true)
    expect(unboundIds.has(overriddenRectMeta.id)).toBe(true)
    expect(unboundIds.has(overriddenTextStyle.id)).toBe(true)
  })
})

// ============================================================================
// #7367 — plugins/rich-host/figma-export-settings.ts
// ============================================================================
describe('#7367 toFigmaExportSettings preserves colorProfile, svgIdAttribute, svgOutlineText, and svgSimplifyStroke across plugin read-modify-write', () => {
  it('losslessly preserves colorProfile and SVG export options across [...node.exportSettings, preset] in real QuickJS plugin host and binary roundtrip', async () => {
    const doc = blank('ExportSettings R18B #7367')
    doc.schemaVersion = 42
    const card = node('frame', 10, 20, 160, 100)
    card.name = 'ExportCard'
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    const editor = makeEditor(doc)

    // 1. Write PNG (DISPLAY_P3) + SVG (SRGB, svgIdAttribute:true, svgOutlineText:false, svgSimplifyStroke:false) + PDF (DISPLAY_P3),
    //    then read back and perform standard Figma plugin read-modify-write append of a JPG preset.
    const { closeMessage, messages } = await runFigmaPlugin(editor, 'export-rmw-7367', `
      const card = figma.currentPage.children[0]
      card.exportSettings = [
        { format: 'PNG', suffix: '@2x', constraint: { type: 'SCALE', value: 2 }, colorProfile: 'DISPLAY_P3' },
        { format: 'SVG', suffix: '_icon', colorProfile: 'SRGB', svgIdAttribute: true, svgOutlineText: false, svgSimplifyStroke: false },
        { format: 'PDF', suffix: '_print', colorProfile: 'DISPLAY_P3' },
      ]
      const readBeforeAppend = card.exportSettings
      card.exportSettings = [
        ...card.exportSettings,
        { format: 'JPG', suffix: '-jpg', constraint: { type: 'SCALE', value: 1 }, colorProfile: 'SRGB' },
      ]
      const readAfterAppend = card.exportSettings
      figma.ui.postMessage({ readBeforeAppend, readAfterAppend })
      figma.closePlugin('rmw-ok')
    `)

    expect(closeMessage).toBe('rmw-ok')
    const payload = messages[0] as {
      readBeforeAppend: unknown[]
      readAfterAppend: unknown[]
    }

    expect(payload.readBeforeAppend).toEqual([
      {
        format: 'PNG',
        suffix: '@2x',
        contentsOnly: true,
        useAbsoluteBounds: false,
        colorProfile: 'DISPLAY_P3',
        constraint: { type: 'SCALE', value: 2 },
      },
      {
        format: 'SVG',
        suffix: '_icon',
        contentsOnly: true,
        useAbsoluteBounds: false,
        colorProfile: 'SRGB',
        svgIdAttribute: true,
        svgOutlineText: false,
        svgSimplifyStroke: false,
      },
      {
        format: 'PDF',
        suffix: '_print',
        contentsOnly: true,
        useAbsoluteBounds: false,
        colorProfile: 'DISPLAY_P3',
      },
    ])

    expect(payload.readAfterAppend).toEqual([
      ...payload.readBeforeAppend,
      {
        format: 'JPG',
        suffix: '-jpg',
        contentsOnly: true,
        useAbsoluteBounds: false,
        colorProfile: 'SRGB',
        constraint: { type: 'SCALE', value: 1 },
      },
    ])

    // Verify stored export metadata directly on document AND after binary encode/decode + validateDocument
    const savedDoc = editor.authoredDocument
    const savedNode = savedDoc.nodes[card.id]
    expect(readLayerExportOptions(savedDoc, savedNode, 0)).toMatchObject({ colorProfile: 'DISPLAY_P3' })
    expect(readLayerExportOptions(savedDoc, savedNode, 1)).toMatchObject({
      colorProfile: 'SRGB',
      svgIncludeId: true,
      svgOutlineText: false,
      svgSimplifyStroke: false,
    })
    expect(readLayerExportOptions(savedDoc, savedNode, 2)).toMatchObject({ colorProfile: 'DISPLAY_P3' })
    expect(readLayerExportOptions(savedDoc, savedNode, 3)).toMatchObject({ colorProfile: 'SRGB' })

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(savedDoc)))
    expect(toFigmaExportSettings(reopened, reopened.nodes[card.id])).toEqual(payload.readAfterAppend)

    // Also verify direct desktop metadata set via setLayerExportOptions reads back faithfully
    const directDoc = blank('Direct Readback #7367')
    const rect = node('rectangle', 0, 0, 40, 40)
    rect.exportSettings = [{ id: uid(), format: 'svg', scale: 1, suffix: '' }]
    directDoc.nodes[rect.id] = rect
    directDoc.pages[0].children = [rect.id]
    setLayerExportOptions(directDoc, rect, 0, {
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
      svgOutlineText: false,
      svgSimplifyStroke: false,
    })
    expect(toFigmaExportSettings(directDoc, rect)).toEqual([
      {
        format: 'SVG',
        suffix: '',
        contentsOnly: true,
        useAbsoluteBounds: false,
        colorProfile: 'DISPLAY_P3',
        svgIdAttribute: true,
        svgOutlineText: false,
        svgSimplifyStroke: false,
      },
    ])
  })
})
