import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, node, paint, uid } from './model'
import { DesignMcpBridge, DesignToolGate } from './design-ai/mcp-tool-bridge'
import { agentFence } from './design-ai/apply-operations'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
})

function buildDocumentWithProtectedPages() {
  const doc = blank('Issue 7569 Bridge Security')
  doc.pages[0].name = 'User Canvas'
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()

  // User-visible layers (one bound, one completely unbound)
  const boundCard = node('rectangle', 0, 0, 160, 90)
  boundCard.name = 'BoundCard'
  boundCard.bindings = { 'fills.0.color': 'var-primary' }
  boundCard.styleRefs = { fills: 'style-card' }

  const unboundCard = node('rectangle', 200, 0, 160, 90)
  unboundCard.name = 'UnboundCard'

  const deletable = node('rectangle', 400, 0, 80, 80)
  deletable.name = 'DeletableBox'

  doc.nodes[boundCard.id] = boundCard
  doc.nodes[unboundCard.id] = unboundCard
  doc.nodes[deletable.id] = deletable
  doc.pages[0].children = [boundCard.id, unboundCard.id, deletable.id]

  // Document variables and styles
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  doc.designSystem.activeModes.theme = 'Light'
  doc.designSystem.variables['var-primary'] = {
    name: 'BrandPrimary', kind: 'color', collection: 'theme', values: { Light: '#112233' },
  }
  doc.designSystem.variables['var-unused'] = {
    name: 'UnusedToken', kind: 'number', collection: 'theme', values: { Light: 12 },
  }
  doc.designSystem.styles['style-card'] = {
    name: 'CardSurface', kind: 'paint', value: [paint('#112233')],
  }

  // 1. External read-only library page
  const libPage = { id: uid(), name: 'External Library', children: [] as string[], background: '#f5f5f5' }
  const libFrame = node('frame', 0, 0, 200, 120)
  libFrame.name = 'SecretLibraryFrame'
  const libButton = node('rectangle', 10, 10, 100, 40)
  libButton.name = 'SecretLibraryButton'
  libFrame.children = [libButton.id]
  libPage.children = [libFrame.id]
  doc.nodes[libFrame.id] = libFrame
  doc.nodes[libButton.id] = libButton
  doc.pages.push(libPage)
  doc.designSystem.libraries['ext-lib-1'] = {
    name: 'External Secret Kit',
    version: 1,
    digest: 'sha256:test',
    pageId: libPage.id,
    componentIds: [],
    nodeMap: {},
  }

  // 2. Figma internal hidden page
  const internalPage = { id: uid(), name: 'Figma Internal', children: [] as string[], background: '#f5f5f5' }
  const internalNode = node('text', 0, 0, 120, 30)
  internalNode.name = 'InternalOnlyHeading'
  internalNode.text = 'TOP_SECRET_INTERNAL'
  internalPage.children = [internalNode.id]
  doc.nodes[internalNode.id] = internalNode
  doc.pages.push(internalPage)

  // 3. Sketch auxiliary hidden page
  const sketchAuxPage = { id: uid(), name: 'Sketch Aux Symbols', children: [] as string[], background: '#f5f5f5' }
  const auxNode = node('rectangle', 0, 0, 60, 60)
  auxNode.name = 'SketchAuxSymbol'
  sketchAuxPage.children = [auxNode.id]
  doc.nodes[auxNode.id] = auxNode
  doc.pages.push(sketchAuxPage)

  doc.designSystem.sketchContainers = {
    figDocument: { source: 'figma', internalPages: [internalPage.id] },
    sketchAuxiliaryPages: { [sketchAuxPage.id]: { role: 'symbols' } },
  }

  const editor = new Editor(doc)
  editors.push(editor)
  return {
    editor,
    boundCard,
    unboundCard,
    deletable,
    libPage,
    libFrame,
    libButton,
    internalPage,
    internalNode,
    sketchAuxPage,
    auxNode,
  }
}

describe('issue #7569: DesignMcpBridge protected pages, variable defs, tool gate, and empty search', () => {
  test('get_metadata and get_design_context reject protected external library, Figma internal, and Sketch auxiliary pages/nodes even by explicit ID', async () => {
    const f = buildDocumentWithProtectedPages()
    const bridge = new DesignMcpBridge(f.editor)
    const gate = new DesignToolGate()

    // Default outline lists only user pages and hides all protected pages
    const allMeta = await bridge.executeTool('get_metadata', {}, gate)
    expect(allMeta.ok).toBe(true)
    expect(allMeta.output).toContain('BoundCard')
    expect(allMeta.output).not.toContain('SecretLibraryButton')
    expect(allMeta.output).not.toContain('InternalOnlyHeading')
    expect(allMeta.output).not.toContain('SketchAuxSymbol')

    // Explicit pageId or nested nodeId on any protected page must fail closed
    for (const protectedId of [
      f.libPage.id,
      f.libFrame.id,
      f.libButton.id,
      f.internalPage.id,
      f.internalNode.id,
      f.sketchAuxPage.id,
      f.auxNode.id,
    ]) {
      const meta = await bridge.executeTool('get_metadata', { nodeId: protectedId }, gate)
      expect(meta.ok, `get_metadata should reject ${protectedId}`).toBe(false)
      expect(meta.output).not.toContain('SecretLibrary')
      expect(meta.output).not.toContain('InternalOnlyHeading')
      expect(meta.output).not.toContain('SketchAuxSymbol')

      const ctx = await bridge.executeTool('get_design_context', { nodeId: protectedId }, gate)
      expect(ctx.ok, `get_design_context should reject ${protectedId}`).toBe(false)
      expect(ctx.output).not.toContain('SecretLibrary')
      expect(ctx.output).not.toContain('TOP_SECRET_INTERNAL')
      expect(ctx.output).not.toContain('SketchAuxSymbol')
    }

    // Legitimate user node still reads cleanly
    const userMeta = await bridge.executeTool('get_metadata', { nodeId: f.boundCard.id }, gate)
    expect(userMeta.ok).toBe(true)
    expect(userMeta.output).toContain('BoundCard')
    const userCtx = await bridge.executeTool('get_design_context', { nodeId: f.boundCard.id }, gate)
    expect(userCtx.ok).toBe(true)
    expect(userCtx.output).toContain('BoundCard')
  })

  test('get_variable_defs returns empty lists for an unbound nodeId and returns full definitions only when nodeId is omitted', async () => {
    const f = buildDocumentWithProtectedPages()
    const bridge = new DesignMcpBridge(f.editor)
    const gate = new DesignToolGate()

    // Unbound node must NOT dump all document variables and styles
    const unbound = await bridge.executeTool('get_variable_defs', { nodeId: f.unboundCard.id }, gate)
    expect(unbound.ok, unbound.output).toBe(true)
    const unboundData = unbound.data as { variables: unknown[]; styles: unknown[]; nodeId: string }
    expect(unboundData.nodeId).toBe(f.unboundCard.id)
    expect(unboundData.variables).toEqual([])
    expect(unboundData.styles).toEqual([])

    // Bound node returns only its bound variable and style
    const bound = await bridge.executeTool('get_variable_defs', { nodeId: f.boundCard.id }, gate)
    expect(bound.ok, bound.output).toBe(true)
    const boundData = bound.data as { variables: Array<{ id: string }>; styles: Array<{ id: string }> }
    expect(boundData.variables.map(v => v.id)).toEqual(['var-primary'])
    expect(boundData.styles.map(s => s.id)).toEqual(['style-card'])

    // Omitting nodeId returns the full document variable & style catalog
    const all = await bridge.executeTool('get_variable_defs', {}, gate)
    expect(all.ok, all.output).toBe(true)
    const allData = all.data as { variables: Array<{ id: string }>; styles: Array<{ id: string }> }
    expect(allData.variables.map(v => v.id)).toEqual(expect.arrayContaining(['var-primary', 'var-unused']))
    expect(allData.styles.map(s => s.id)).toContain('style-card')

    // Protected nodeId fails closed
    const protectedDefs = await bridge.executeTool('get_variable_defs', { nodeId: f.libButton.id }, gate)
    expect(protectedDefs.ok).toBe(false)
  })

  test('executeTool enforces DesignToolGate fail-closed, respects readOnly & concurrency fences, and allows unlocked mutations', async () => {
    const f = buildDocumentWithProtectedPages()
    const bridge = new DesignMcpBridge(f.editor)
    const freshGate = new DesignToolGate()

    expect(freshGate.unlockedGroups.has('vector')).toBe(false)
    expect(freshGate.isUnlocked('design_node_delete', 'vector')).toBe(false)

    // Calling a locked tool (design_node_delete in 'vector' group) must fail closed without mutating the document
    const locked = await bridge.executeTool('design_node_delete', { ids: [f.deletable.id] }, freshGate)
    expect(locked.ok).toBe(false)
    expect(JSON.parse(locked.output).code).toBe('TOOL_LOCKED')
    expect(f.editor.state.doc.nodes[f.deletable.id]).toBeTruthy()

    // Explicit readOnly context blocks even core mutating tools
    const readOnlyBlocked = await bridge.executeTool(
      'design_batch_apply',
      { params: { label: 'Blocked', operations: [{ method: 'node.delete', params: { ids: [f.deletable.id] } }] } },
      freshGate,
      { readOnly: true },
    )
    expect(readOnlyBlocked.ok).toBe(false)
    expect(JSON.parse(readOnlyBlocked.output).code).toBe('READ_ONLY')
    expect(f.editor.state.doc.nodes[f.deletable.id]).toBeTruthy()

    // Editor readOnly mode also blocks writes fail-closed
    f.editor.setMutationRestriction('只读文档', 'file-readonly')
    const editorReadOnly = await bridge.executeTool(
      'design_batch_apply',
      { params: { label: 'Blocked', operations: [{ method: 'node.delete', params: { ids: [f.deletable.id] } }] } },
      freshGate,
    )
    expect(editorReadOnly.ok).toBe(false)
    expect(JSON.parse(editorReadOnly.output).code).toBe('READ_ONLY')
    f.editor.setMutationRestriction(undefined, 'file-readonly')

    // Unlocking the tool permits execution, while requireFence and stale fences fail closed
    freshGate.unlockTool('design_node_delete')
    expect(freshGate.isUnlocked('design_node_delete')).toBe(true)

    const missingFence = await bridge.executeTool(
      'design_node_delete',
      { ids: [f.deletable.id] },
      freshGate,
      { requireFence: true },
    )
    expect(missingFence.ok).toBe(false)
    expect(JSON.parse(missingFence.output).code).toBe('REVISION_REQUIRED')
    expect(f.editor.state.doc.nodes[f.deletable.id]).toBeTruthy()

    const capturedFence = agentFence(f.editor)
    f.editor.change('Intervening edit', draft => { draft.nodes[f.boundCard.id].name = 'BoundCard2' })
    const staleFence = await bridge.executeTool(
      'design_node_delete',
      { ids: [f.deletable.id] },
      freshGate,
      { fence: capturedFence },
    )
    expect(staleFence.ok).toBe(false)
    expect(f.editor.state.doc.nodes[f.deletable.id]).toBeTruthy()

    // With a fresh observed fence and unlocked gate, deletion succeeds cleanly
    const freshFence = agentFence(f.editor)
    const allowed = await bridge.executeTool(
      'design_node_delete',
      {
        documentId: freshFence.documentId,
        session: freshFence.session,
        expectedRevision: freshFence.revision,
        ids: [f.deletable.id],
      },
      freshGate,
      { requireFence: true },
    )
    expect(allowed.ok, allowed.output).toBe(true)
    expect(f.editor.state.doc.nodes[f.deletable.id]).toBeUndefined()
  })

  test('design_tool_search rejects blank, whitespace-only, and punctuation-only queries without unlocking any tools', async () => {
    const f = buildDocumentWithProtectedPages()
    const bridge = new DesignMcpBridge(f.editor)
    const gate = new DesignToolGate()
    const beforeUnlocked = gate.unlockedTools.size
    const beforeActive = bridge.activeTools(gate).length

    for (const blankQuery of ['', '   ', '\t\n', '---', '...']) {
      const res = await bridge.executeTool('design_tool_search', { query: blankQuery }, gate)
      expect(res.ok, `blank query ${JSON.stringify(blankQuery)} must fail`).toBe(false)
      expect(gate.unlockedTools.size).toBe(beforeUnlocked)
      expect(bridge.activeTools(gate).length).toBe(beforeActive)
    }

    // Valid keyword still unlocks matching tools
    const ok = await bridge.executeTool('design_tool_search', { query: 'delete' }, gate)
    expect(ok.ok).toBe(true)
    expect(gate.unlockedTools.has('design_node_delete')).toBe(true)
  })
})
