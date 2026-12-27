import type { AutomationExtension } from '../../automation'
import { assertStructuralParent } from '../../commands/selection-command'
import { definitionOwner, insertInstance, instanceOwner, stampKeys } from '../../components'
import { allParents, apply, bounds, boxPoints, multiply, unionBounds } from '../../geometry'
import { identity, node as createNode, type Bounds, type DesignDocument, type DesignNode, type Matrix } from '../../model'
import { createProtectedNodeScope, protectedNodeReason } from '../../protected-node'
import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'
import type { AutomationOp } from './session-compiler'

export type SketchSymbolCreatorHost = {
  sketchCompatibility: boolean
  requireDesignWrite: () => void
  syncQueued: () => void
  stagedView: () => { document: DesignDocument; pageId: string; selection: string[] }
  batch: (operations: AutomationOp[]) => unknown
}

function assertUnlockedWithAllowlist(
  doc: DesignDocument,
  id: string,
  parents: Map<string, string>,
  allowLockedIds?: ReadonlySet<string>,
) {
  for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
    if (doc.nodes[at].locked && !allowLockedIds?.has(at)) {
      throw new PluginApiError('locked_node', 'Selection or an affected ancestor/child is locked')
    }
  }
}

function hasForbiddenComponentSubtree(doc: DesignDocument, id: string): boolean {
  const stack = [id]
  while (stack.length) {
    const currentId = stack.pop()
    if (!currentId) continue
    const item = doc.nodes[currentId]
    if (!item) continue
    if (item.kind === 'section' || item.component || item.componentSet) return true
    for (const childId of item.children) stack.push(childId)
  }
  return false
}

/**
 * Atomic single-pass automation extension backing
 * `MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage` (#5135).
 *
 * Replaces O(N^2) guest-to-host reads across existing Symbols-page children and
 * repeated intermediate draft clones/layouts with one atomic mutation per symbol
 * while preserving exact symbol ordering, right-edge spacing, arbitrary
 * pre-existing layers, rotated & negative coordinates, staged edits, single
 * undo/redo, and locked/instance rollback guards.
 */
export const sketchSymbolCreateExtension: AutomationExtension = {
  name: 'plugin.sketch.createSymbolFromLayers',
  description: 'Create a Sketch symbol master (optionally on the Symbols page) and replace the layers in place with a linked instance.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      layerIds: { type: 'array', minItems: 1, maxItems: PLUGIN_LIMITS.findNodes, items: { type: 'string', minLength: 1, maxLength: 80 } },
      name: { type: 'string', maxLength: 500 },
      sendToSymbolsPage: { type: 'boolean' },
      masterId: { type: 'string', minLength: 1, maxLength: 80 },
    },
    required: ['layerIds', 'masterId'],
    additionalProperties: false,
  },
  execute(doc: DesignDocument, params: Record<string, unknown>, ctx) {
    const rawIds = params.layerIds as string[]
    const masterId = String(params.masterId)
    const sendToSymbolsPage = Boolean(params.sendToSymbolsPage)
    const rawName = params.name === undefined || params.name === null ? '' : String(params.name)

    const layerIds: string[] = []
    const seenIds = new Set<string>()
    for (const raw of rawIds) {
      if (!seenIds.has(raw)) {
        seenIds.add(raw)
        layerIds.push(raw)
      }
    }

    const pageIds = new Set(doc.pages.map(page => page.id))
    const parents = allParents(doc)
    const protectedScope = createProtectedNodeScope(doc, parents)
    const nodes: DesignNode[] = []
    let origParentId: string | null = null
    let origPageId: string | null = null

    for (const id of layerIds) {
      if (id === 'document' || pageIds.has(id) || !Object.hasOwn(doc.nodes, id)) {
        throw new PluginApiError('invalid_value', 'MSSymbolCreator requires live attached layers')
      }
      const protectedReason = protectedNodeReason(doc, id, protectedScope)
      if (protectedReason === 'library' || protectedReason === 'page') {
        throw new PluginApiError('protected_page', 'Cannot create a symbol from layers on a protected or read-only page')
      }
      if (protectedReason === 'cycle') {
        throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
      }
      const parentId = parents.get(id)
      if (!parentId) {
        throw new PluginApiError('invalid_value', 'MSSymbolCreator requires layers with a valid parent')
      }
      let page = parentId
      for (let depth = 0; page && depth < 256 && !pageIds.has(page); depth++) {
        page = parents.get(page) ?? ''
      }
      if (!page || !pageIds.has(page)) {
        throw new PluginApiError('invalid_value', 'MSSymbolCreator requires layers with a valid parent')
      }
      if (protectedScope.protectedPages.has(page)) {
        throw new PluginApiError('protected_page', 'Cannot create a symbol from layers on a protected or read-only page')
      }
      if (origParentId === null) {
        origParentId = parentId
        origPageId = page
      } else if (parentId !== origParentId || page !== origPageId) {
        throw new PluginApiError('invalid_value', 'MSSymbolCreator requires layers in the same parent')
      }
      const item = doc.nodes[id]
      assertUnlockedWithAllowlist(doc, id, parents, ctx.allowLockedIds)
      if (item.instanceOrigin || definitionOwner(doc, id, parents) || hasForbiddenComponentSubtree(doc, id)) {
        throw new PluginApiError('instance_structure', 'Cannot create a symbol from a component, section, or instance-internal layer')
      }
      nodes.push(item)
    }

    if (!origParentId || !origPageId || nodes.length === 0) {
      throw new PluginApiError('invalid_value', 'MSSymbolCreator requires layers with a valid parent')
    }
    const origPage = doc.pages.find(page => page.id === origPageId)
    if (!origPage) {
      throw new PluginApiError('invalid_value', 'MSSymbolCreator requires layers with a valid parent')
    }
    if (protectedScope.protectedPages.has(origPage.id)) {
      throw new PluginApiError('protected_page', 'Cannot create a symbol on a protected or read-only page')
    }
    const parentIsPage = origParentId === origPageId
    const origParentNode = parentIsPage ? null : doc.nodes[origParentId]
    if (!parentIsPage) {
      if (!origParentNode || !Array.isArray(origParentNode.children) || origParentNode.componentSet || instanceOwner(doc, origParentId)) {
        throw new PluginApiError('invalid_value', 'MSSymbolCreator requires layers with a valid parent')
      }
      const parentProtected = protectedNodeReason(doc, origParentId, protectedScope)
      if (parentProtected === 'library' || parentProtected === 'page') {
        throw new PluginApiError('protected_page', 'Cannot create a symbol inside a protected or read-only layer')
      }
      assertUnlockedWithAllowlist(doc, origParentId, parents, ctx.allowLockedIds)
      assertStructuralParent(doc, origParentId, parents)
    }

    const measureInParent = (item: DesignNode, parentMatrix: Matrix): Bounds => {
      const m = multiply(parentMatrix, item.transform)
      if (item.kind === 'group' && item.children.length) {
        const childBoxes: Bounds[] = []
        for (const cid of item.children) {
          const child = Object.hasOwn(doc.nodes, cid) ? doc.nodes[cid] : undefined
          if (child) childBoxes.push(measureInParent(child, m))
        }
        if (childBoxes.length) return unionBounds(childBoxes)
      }
      const nw = Number(item.width || 0)
      const nh = item.kind === 'line' && item.height <= 0.01 ? 0 : Number(item.height || 0)
      return bounds(boxPoints({ x: 0, y: 0, width: nw, height: nh }).map(pt => apply(m, pt)))
    }

    const siblings = parentIsPage ? origPage.children : (origParentNode ? origParentNode.children : [])
    let minIndex = siblings.length
    const itemBoxes: Bounds[] = []

    for (const item of nodes) {
      const idx = siblings.indexOf(item.id)
      if (idx >= 0 && idx < minIndex) minIndex = idx
      itemBoxes.push(measureInParent(item, identity()))
    }

    const totalBox = unionBounds(itemBoxes)
    const minX = totalBox.x
    const minY = totalBox.y
    const maxX = totalBox.x + totalBox.width
    const maxY = totalBox.y + totalBox.height
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) {
      throw new PluginApiError('invalid_value', 'Layer geometry is not finite')
    }

    const width = Math.max(1, maxX - minX)
    const height = Math.max(1, maxY - minY)
    const symbolName = (rawName.trim() || nodes[0].name || 'Symbol').slice(0, 200)

    // Remove source layers from their original parent while preserving order in master.children
    for (const item of nodes) {
      const idx = siblings.indexOf(item.id)
      if (idx >= 0) siblings.splice(idx, 1)
    }

    const master = createNode('frame', 0, 0, width, height)
    master.id = masterId
    master.name = symbolName
    master.fills = []
    master.clip = false
    master.component = { variants: {}, properties: {} }
    master.children = []
    for (const item of nodes) {
      const t = item.transform
      item.transform = [t[0], t[1], t[2], t[3], Number(t[4] || 0) - minX, Number(t[5] || 0) - minY]
      if (item.constraints) {
        item.constraints = { ...item.constraints, referenceWidth: null, referenceHeight: null }
      }
      master.children.push(item.id)
    }
    doc.nodes[master.id] = master
    stampKeys(doc, master.id)

    if (sendToSymbolsPage) {
      let symbolsPage = doc.pages.find(page => page.name === 'Symbols' && !protectedScope.protectedPages.has(page.id))
      if (!symbolsPage) {
        symbolsPage = {
          id: crypto.randomUUID(),
          name: 'Symbols',
          background: origPage.background,
          children: [],
        }
        doc.pages.push(symbolsPage)
      }
      let nextX = 0
      for (const childId of symbolsPage.children) {
        const child = doc.nodes[childId]
        if (!child) continue
        const t = child.transform
        const rightEdge = child.kind !== 'group' && t[0] === 1 && t[1] === 0 && t[2] === 0 && t[3] === 1
          ? Number(t[4] || 0) + Number(child.width || 0)
          : (() => {
            const childBox = measureInParent(child, identity())
            return childBox.x + childBox.width
          })()
        const edge = rightEdge + 40
        if (Number.isFinite(edge) && edge > nextX) nextX = edge
      }
      master.transform = [1, 0, 0, 1, nextX, 0]
      symbolsPage.children.push(master.id)
    } else {
      master.transform = [1, 0, 0, 1, minX, minY]
      origPage.children.push(master.id)
    }

    const instanceId = insertInstance(
      doc,
      master.id,
      origPageId,
      { x: minX, y: minY },
      parentIsPage ? undefined : origParentId,
    )
    const inst = doc.nodes[instanceId]
    inst.name = symbolName
    inst.transform = [1, 0, 0, 1, minX, minY]
    const insertedAt = siblings.lastIndexOf(instanceId)
    if (insertedAt >= 0) siblings.splice(insertedAt, 1)
    const slot = Math.max(0, Math.min(siblings.length, minIndex))
    siblings.splice(slot, 0, instanceId)

    return { instanceId, masterId: master.id }
  },
}

export function runSketchCreateSymbolFromLayers(
  body: Record<string, unknown>,
  host: SketchSymbolCreatorHost,
): { instanceId: string; masterId: string } {
  if (!host.sketchCompatibility) {
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  }
  host.requireDesignWrite()

  const rawIds = body.layerIds
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    throw new PluginApiError('invalid_value', 'MSSymbolCreator requires at least one layer')
  }
  if (rawIds.length > PLUGIN_LIMITS.findNodes) {
    throw new PluginApiError('plugin_limit', 'MSSymbolCreator layer count exceeds the host limit')
  }
  const layerIds: string[] = []
  for (const raw of rawIds) {
    if (typeof raw !== 'string' || !raw || raw.length > 80) {
      throw new PluginApiError('invalid_value', 'MSSymbolCreator requires live attached layers')
    }
    layerIds.push(raw)
  }

  // Ensure any queued staged edits (and derived layout if active) are visible first.
  host.syncQueued()
  host.stagedView()

  const masterId = crypto.randomUUID()
  const rawName = body.name === undefined || body.name === null ? '' : String(body.name).slice(0, 500)
  const applied = host.batch([
    {
      method: 'plugin.sketch.createSymbolFromLayers',
      params: {
        layerIds,
        name: rawName,
        sendToSymbolsPage: Boolean(body.sendToSymbolsPage),
        masterId,
      },
    },
  ]) as { operations?: Array<{ result?: { instanceId?: unknown; masterId?: unknown } }> } | null

  const out = applied?.operations?.[0]?.result
  if (!out || typeof out.instanceId !== 'string' || !out.instanceId) {
    throw new PluginApiError('plugin_failed', 'The editor did not return a created symbol instance')
  }
  return { instanceId: out.instanceId, masterId: typeof out.masterId === 'string' ? out.masterId : masterId }
}
