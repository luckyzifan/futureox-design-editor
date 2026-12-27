import type { AutomationExtension } from '../../automation'
import { allParents } from '../../geometry'
import { applySelectionWrap, configureSelectionWrapper, prepareSelectionWrap, SelectionCommandError } from '../../commands/selection-command'
import { owningSiblingMask } from '../../mask-chain'
import { setMaskMode } from '../../mask-mode'
import { node as createNode, type DesignDocument } from '../../model'
import { createProtectedNodeScope, protectedNodeReason } from '../../protected-node'
import { PluginApiError } from './errors'
import { shortText } from './value-guards'

type AutomationOp = { method: string; params?: Record<string, unknown> }

export type SketchMaskState = {
  masksSiblings: boolean
  maskMode: 'outline' | 'alpha'
  breaksMaskChain: boolean
  closestMaskingLayerId: string | null
}

function assertEditableMaskTarget(doc: DesignDocument, id: string, allowContainerMask = true) {
  if (!Object.hasOwn(doc.nodes, id)) throw new PluginApiError('not_found', 'Layer does not exist')
  const layer = doc.nodes[id]
  if (!layer) throw new PluginApiError('not_found', 'Layer does not exist')
  if (layer.kind === 'slice' || layer.kind === 'section') {
    throw new PluginApiError('invalid_kind', `Sketch masking is not supported on ${layer.kind} layers`)
  }
  if (layer.component || layer.componentSet) {
    throw new PluginApiError('instance_structure', 'Sketch masking is not supported on Symbol masters or component sets')
  }
  if (!allowContainerMask && layer.kind === 'group') {
    throw new PluginApiError('invalid_kind', 'Sketch mask target is not supported')
  }
  const parents = allParents(doc)
  const protectedReason = protectedNodeReason(doc, id, createProtectedNodeScope(doc, parents))
  if (protectedReason === 'library' || protectedReason === 'page') {
    throw new PluginApiError('protected_page', 'Sketch masking cannot mutate layers on a protected or read-only page')
  }
  if (protectedReason === 'cycle') {
    throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
  }
  let inComponent = false
  for (let cursor: string | undefined = id; cursor; cursor = parents.get(cursor)) {
    const ancestor = doc.nodes[cursor]
    if (!ancestor) break
    if (ancestor.locked) throw new PluginApiError('locked_node', 'Layer or ancestor is locked')
    if (ancestor.instanceOrigin || (cursor !== id && ancestor.instance)) {
      throw new PluginApiError('instance_structure', 'Sketch masking cannot mutate layers inside a Symbol instance')
    }
    if (cursor !== id && ancestor.booleanOperation) {
      throw new PluginApiError('invalid_kind', 'Sketch masking cannot mutate layers inside a boolean operation')
    }
    if (cursor !== id && ancestor.componentSet && !inComponent) {
      throw new PluginApiError('instance_structure', 'Sketch masking cannot mutate layers directly inside a component set')
    }
    if (cursor !== id && ancestor.component) inComponent = true
  }
  return layer
}

export function normalizeSketchMaskMode(raw: unknown): 'outline' | 'alpha' {
  if (typeof raw !== 'string') throw new PluginApiError('invalid_value', 'Layer.maskMode must be Outline or Alpha')
  const key = raw.trim().toLowerCase()
  if (key === 'outline') return 'outline'
  if (key === 'alpha') return 'alpha'
  throw new PluginApiError('invalid_value', `Unsupported Sketch Layer.maskMode "${raw}"; use Layer.MaskMode.Outline or Layer.MaskMode.Alpha`)
}

export function readSketchMaskState(doc: DesignDocument, id: string): SketchMaskState {
  const layer = doc.nodes[id]
  if (!layer) throw new PluginApiError('not_found', 'Layer does not exist')
  const masksSiblings = Boolean(layer.mask)
  const maskMode: 'outline' | 'alpha' = layer.maskType === 'alpha' ? 'alpha' : 'outline'
  const breaksMaskChain = layer.maskChain === 'break'
  let closestMaskingLayerId: string | null = null
  if (!masksSiblings && !breaksMaskChain) {
    const parents = allParents(doc)
    const parentId = parents.get(id)
    const siblings = parentId
      ? (doc.nodes[parentId]?.children ?? doc.pages.find(page => page.id === parentId)?.children)
      : undefined
    if (siblings) {
      const idx = siblings.indexOf(id)
      for (let i = idx - 1; i >= 0; i--) {
        const sib = doc.nodes[siblings[i]]
        if (!sib) continue
        if (sib.maskChain === 'break') break
        if (sib.mask) {
          closestMaskingLayerId = sib.id
          break
        }
      }
    }
  }
  return { masksSiblings, maskMode, breaksMaskChain, closestMaskingLayerId }
}

export function parseSketchMaskWriteParams(body: Record<string, unknown>, id: string): Record<string, unknown> {
  const params: Record<string, unknown> = { id }
  if (Object.prototype.hasOwnProperty.call(body, 'masksSiblings')) {
    if (typeof body.masksSiblings !== 'boolean') {
      throw new PluginApiError('invalid_value', 'Layer.masksSiblings must be a boolean')
    }
    params.masksSiblings = body.masksSiblings
  }
  if (Object.prototype.hasOwnProperty.call(body, 'maskMode')) {
    params.maskMode = normalizeSketchMaskMode(body.maskMode)
  }
  if (Object.prototype.hasOwnProperty.call(body, 'breaksMaskChain')) {
    if (typeof body.breaksMaskChain !== 'boolean') {
      throw new PluginApiError('invalid_value', 'Layer.breaksMaskChain must be a boolean')
    }
    params.breaksMaskChain = body.breaksMaskChain
  }
  if (Object.keys(params).length <= 1) {
    throw new PluginApiError('invalid_value', 'Sketch mask update requires masksSiblings, maskMode, or breaksMaskChain')
  }
  if (params.masksSiblings === true && params.breaksMaskChain === true) {
    throw new PluginApiError('invalid_value', 'A layer cannot simultaneously mask siblings and break the mask chain')
  }
  return params
}

export const sketchMaskExtension: AutomationExtension = {
  name: 'plugin.sketch.setMask',
  description: 'Persist Sketch Layer.masksSiblings, Layer.maskMode, and Layer.breaksMaskChain on an authored layer.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 80 },
      masksSiblings: { type: 'boolean' },
      maskMode: { enum: ['outline', 'alpha'] },
      breaksMaskChain: { type: 'boolean' },
    },
    required: ['id'],
    additionalProperties: false,
  },
  execute(doc: DesignDocument, params: Record<string, unknown>) {
    const id = String(params.id)
    if (params.masksSiblings === true && params.breaksMaskChain === true) {
      throw new PluginApiError('invalid_value', 'A layer cannot simultaneously mask siblings and break the mask chain')
    }
    const layer = assertEditableMaskTarget(doc, id)
    if (params.breaksMaskChain === true && params.masksSiblings !== false && layer.mask) {
      throw new PluginApiError('invalid_value', 'A layer cannot simultaneously mask siblings and break the mask chain')
    }
    if (typeof params.masksSiblings === 'boolean') {
      layer.mask = params.masksSiblings
      if (layer.mask) {
        layer.maskType ??= 'shape'
        if (layer.maskChain === 'break') delete layer.maskChain
        if (doc.schemaVersion < 4) doc.schemaVersion = 4
      } else {
        delete layer.maskType
        if (layer.maskChain === 'start') delete layer.maskChain
      }
    }
    if (params.maskMode !== undefined) {
      const mode = normalizeSketchMaskMode(params.maskMode)
      setMaskMode(doc, layer, mode === 'alpha' ? 'alpha' : 'shape', true)
    }
    if (typeof params.breaksMaskChain === 'boolean') {
      if (params.breaksMaskChain) {
        layer.maskChain = 'break'
        if (doc.schemaVersion < 4) doc.schemaVersion = 4
      } else if (layer.maskChain === 'break') {
        delete layer.maskChain
      }
    }
    return readSketchMaskState(doc, id)
  },
}

/** Confined compatibility mapping for Sketch's legacy `MSMaskWithShapeAction`.
 * Never exposes arbitrary host actions or native objects. */
export const sketchMaskWithShapeActionExtension: AutomationExtension = {
  name: 'plugin.sketch.maskWithShapeAction',
  description: 'Apply Sketch MSMaskWithShapeAction to explicit selected layers using local mask semantics.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      ids: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'string', minLength: 1, maxLength: 80 } },
      groupId: { type: 'string', minLength: 1, maxLength: 80 },
    },
    required: ['ids', 'groupId'],
    additionalProperties: false,
  },
  execute(doc: DesignDocument, params: Record<string, unknown>) {
    const ids = [...new Set(params.ids as string[])]
    const groupId = String(params.groupId)
    for (const id of ids) assertEditableMaskTarget(doc, id)
    if (ids.length === 1) {
      const layer = doc.nodes[ids[0]]
      if (!layer) throw new PluginApiError('not_found', 'Layer does not exist')
      if (layer.mask) {
        layer.mask = false
        delete layer.maskType
        if (layer.maskChain === 'start') delete layer.maskChain
        return { maskId: null, groupId: null }
      }
      layer.mask = true
      layer.maskType ??= 'shape'
      if (layer.maskChain === 'break') delete layer.maskChain
      if (doc.schemaVersion < 4) doc.schemaVersion = 4
      return { maskId: layer.id, groupId: null }
    }
    let plan: ReturnType<typeof prepareSelectionWrap>
    try {
      plan = prepareSelectionWrap(doc, ids, { fresh: true })
    } catch (error) {
      if (error instanceof SelectionCommandError) throw new PluginApiError(error.code, error.message)
      throw error
    }
    if (plan.ids.length < 2) {
      throw new PluginApiError('invalid_value', 'Mask grouping requires at least two independent layers')
    }
    const selectedRoots = new Set(plan.ids)
    const moving = plan.sources ?? plan.ids.map(id => ({ id, parent: plan.parent }))
    for (const entry of moving) {
      if (!doc.nodes[entry.id]?.mask) continue
      const siblings = doc.nodes[entry.parent]?.children ?? doc.pages.find(page => page.id === entry.parent)?.children ?? []
      const hasUnselectedMaskedSibling = siblings.some(
        sibId => !selectedRoots.has(sibId) && owningSiblingMask(doc, entry.parent, sibId)?.mask.id === entry.id,
      )
      if (hasUnselectedMaskedSibling) {
        throw new PluginApiError('invalid_value', 'Sketch mask grouping cannot pull an active mask away from unselected masked siblings')
      }
    }
    const maskNode = doc.nodes[plan.ids[0]]
    if (!maskNode) throw new PluginApiError('not_found', 'Mask layer does not exist')
    const parentSiblings = doc.nodes[plan.parent]?.children ?? doc.pages.find(page => page.id === plan.parent)?.children
    const firstWrapped = parentSiblings ? doc.nodes[parentSiblings[plan.index]] : undefined
    const brokeOuterChain = maskNode.maskChain === 'break' ||
      (!!firstWrapped && selectedRoots.has(firstWrapped.id) && !firstWrapped.mask && firstWrapped.maskChain === 'break')
    if (brokeOuterChain && firstWrapped && firstWrapped !== maskNode && firstWrapped.maskChain === 'break') {
      delete firstWrapped.maskChain
    }
    maskNode.mask = true
    maskNode.maskType ??= 'shape'
    if (maskNode.maskChain === 'break') delete maskNode.maskChain
    if (doc.schemaVersion < 4) doc.schemaVersion = 4
    const group = createNode('group', 0, 0, plan.width, plan.height)
    group.id = groupId
    group.name = 'Mask group'
    if (brokeOuterChain) group.maskChain = 'break'
    configureSelectionWrapper(group, plan)
    applySelectionWrap(doc, plan, group)
    return { maskId: maskNode.id, groupId: group.id }
  },
}

export function handleSketchMaskHostOp(
  op: string,
  body: Record<string, unknown>,
  ctx: {
    sketchCompatibility: boolean
    stagedDocument: () => DesignDocument
    requireDesignWrite: () => void
    flushQueued: () => void
    ids: (value: unknown, label: string) => string[]
    batch: (ops: AutomationOp[]) => unknown
    queueMask: (params: Record<string, unknown>) => void
  },
): { handled: boolean; value?: unknown } {
  if (op !== 'readSketchMask' && op !== 'writeSketchMask' && op !== 'sketchMaskWithShapeAction') return { handled: false }
  if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  if (op === 'readSketchMask') return { handled: true, value: readSketchMaskState(ctx.stagedDocument(), shortText(body.id, 'id', 80)) }
  ctx.requireDesignWrite()
  if (op === 'sketchMaskWithShapeAction') {
    ctx.flushQueued()
    const selected = ctx.ids(body.ids, 'mask selection')
    ctx.batch([{ method: 'plugin.sketch.maskWithShapeAction', params: { ids: selected, groupId: crypto.randomUUID() } }])
    return { handled: true, value: null }
  }
  const params = parseSketchMaskWriteParams(body, shortText(body.id, 'id', 80))
  ctx.queueMask(params)
  return { handled: true, value: readSketchMaskState(ctx.stagedDocument(), String(params.id)) }
}
