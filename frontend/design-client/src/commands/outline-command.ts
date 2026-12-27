import { current, isDraft } from 'immer'
import { pruneAnimations } from '../animation'
import { isSlotHost } from '../component-slots'
import { pruneDevMeasures } from '../dev-measures'
import { cloneValue } from '../draft'
import { editableNetwork } from '../editable-network'
import { allParents, apply, bounds, clampConnectorPoint, contoursToNetwork, inverse, multiply, worldMatrix, type ParentMap } from '../geometry'
import { kernelSvgPaths } from '../kernel/picking'
import { isEffectivelyLocked } from '../layer-lock'
import {
  container,
  defaultSizing,
  fillLayerName,
  node,
  outlineLayerName,
  paint as createPaint,
  uid,
  type DesignDocument,
  type DesignNode,
  type Matrix,
  type Network,
  type Point,
  type Stroke,
} from '../model'
import { replaceSlotRoots } from '../node-edit-guards'
import { pathNetwork } from '../path-network'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from '../pattern-source-cleanup'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from '../protected-node'
import { prunePrototypeReferences } from '../prototype'
import { applyTextOutlines, planTextOutlines, type OutlinePlan as TextOutlinePlan } from '../sketch-flatten-bitmap'
import { pruneDeletedSliceIncludedLayerIds } from '../slice-ref-maintenance'
import { strokeHasInk } from '../stroke-ink'
import { pruneDeletedTextPathSources } from '../text-path-link'
import { interfacePreference } from '../interface-preference'
import { clearPrimitiveVectorProperties } from '../vector-geometry-bindings'
import { contourVector, evaluateBooleanContainer, isCompatibleVectorBinding } from './flatten-command'
import { remapReplacedNodeReferences, sanitizeSizingForNonAutoLayout } from './node-replacement-refs'
import { rebasePaintGeometry } from './paint-bake'

type GeometryRunner = (payload: unknown) => Promise<Point[][][]>

export interface OutlineHost {
  doc(): DesignDocument
  selection(): string[]
  page(): string
  disposed(): boolean
  epoch(): number
  busy(message: string): void
  idle(): void
  notify(message: string): void
  runGeometry: GeometryRunner
  commit(label: string, mutate: (draft: DesignDocument) => void, selection: string[]): void
}

interface ReplaceMutation { kind: 'replace'; sourceId: string; roots: DesignNode[] }
interface SourceOutlineMutation { kind: 'outline-source'; sourceId: string; outlines: DesignNode[] }
type OutlineMutation = ReplaceMutation | SourceOutlineMutation

interface OutlineBuildPlan {
  mutations: OutlineMutation[]
  additions: DesignNode[]
  textPlans: Map<string, TextOutlinePlan[]>
  selection: string[]
}

interface OutlineStyle { source: DesignNode; paint: DesignNode['strokes'][number]['paint'] }

const OUTLINE_MESSAGES = {
  zh: {
    kernelNotReady: '几何内核尚未就绪',
    protectedLayer: '受保护页面或外部组件库图层不能修改',
    lockedLayer: '所选图层已锁定',
    noOutlineableStroke: '所选图层没有可轮廓化的描边',
    computingGeometry: '正在计算几何…',
    docChanged: '文档已发生变化，请重新执行几何操作',
    commitLabel: '矢量几何运算',
  },
  en: {
    kernelNotReady: 'Geometry kernel is not ready',
    protectedLayer: 'Protected pages or external library layers cannot be modified',
    lockedLayer: 'Selected layers are locked',
    noOutlineableStroke: 'Selected layers have no strokes to outline',
    computingGeometry: 'Computing geometry…',
    docChanged: 'Document changed; please retry the geometry operation',
    commitLabel: 'Outline Stroke',
  },
} as const

function outlineMessages(locale: string) {
  return locale.toLowerCase().startsWith('zh') ? OUTLINE_MESSAGES.zh : OUTLINE_MESSAGES.en
}

function structuralSource(source: DesignNode): boolean {
  return ['frame', 'section', 'group'].includes(source.kind) || (!!source.booleanOperation && source.children.length > 0)
}

function strokedTextPayload(
  doc: DesignDocument,
  source: DesignNode,
  plans: readonly TextOutlinePlan[],
  parents: ParentMap,
): DesignNode | null {
  if (!plans.length) return null
  const sourceWorld = worldMatrix(doc, source.id, parents)
  let localNetwork: Network
  let localOffset: Matrix
  let width: number
  let height: number
  if (plans.length === 1) {
    const plan = plans[0]
    localNetwork = cloneValue(plan.network)
    localOffset = multiply(inverse(source.transform), plan.transform)
    width = plan.width
    height = plan.height
  } else {
    const vertices: Network['vertices'] = []
    const edges: Network['edges'] = []
    const allPoints: Point[] = []
    plans.forEach((plan, idx) => {
      const dx = plan.transform[4]
      const dy = plan.transform[5]
      const prefix = `s${idx}:`
      for (const v of plan.network.vertices) {
        const pt = { x: v.x + dx, y: v.y + dy }
        vertices.push({ id: prefix + v.id, ...pt })
        allPoints.push(pt)
      }
      for (const e of plan.network.edges) {
        const c1 = e.c1 ? { x: e.c1.x + dx, y: e.c1.y + dy } : undefined
        const c2 = e.c2 ? { x: e.c2.x + dx, y: e.c2.y + dy } : undefined
        if (c1) allPoints.push(c1)
        if (c2) allPoints.push(c2)
        edges.push({
          ...e,
          id: prefix + e.id,
          from: prefix + e.from,
          to: prefix + e.to,
          ...(c1 ? { c1 } : {}),
          ...(c2 ? { c2 } : {}),
        })
      }
    })
    if (!allPoints.length) return null
    const box = bounds(allPoints)
    localNetwork = {
      fillRule: 'nonzero',
      vertices: vertices.map(v => ({ ...v, x: v.x - box.x, y: v.y - box.y })),
      edges: edges.map(e => ({
        ...e,
        ...(e.c1 ? { c1: { x: e.c1.x - box.x, y: e.c1.y - box.y } } : {}),
        ...(e.c2 ? { c2: { x: e.c2.x - box.x, y: e.c2.y - box.y } } : {}),
      })),
    }
    localOffset = [1, 0, 0, 1, box.x, box.y]
    width = Math.max(0.01, box.width)
    height = Math.max(0.01, box.height)
  }
  const payload = cloneValue(source)
  payload.kind = 'vector'
  payload.width = width
  payload.height = height
  payload.network = localNetwork
  payload.transform = multiply(sourceWorld, localOffset)
  payload.text = ''
  payload.radii = [0, 0, 0, 0]
  payload.smoothing = 0
  payload.children = []
  delete payload.textStyle
  delete payload.textRuns
  delete payload.textPath
  delete payload.board
  delete payload.booleanOperation
  delete payload.arc
  delete payload.cornerRadius
  delete payload.vectorGeometry
  delete payload.vectorBrush
  delete payload.pathOffset
  delete payload.dynamicStroke
  return payload
}

function copyOutlineMetadata(target: DesignNode, source: DesignNode): void {
  if (source.styleRefs?.effects) {
    target.styleRefs = { ...(target.styleRefs ?? {}), effects: source.styleRefs.effects }
  }
  if (source.bindings) {
    const bindings: Record<string, string> = {}
    const allowOpacity = target.opacity === source.opacity
    for (const [key, varId] of Object.entries(source.bindings)) {
      if ((key === 'visible' || key === 'opacity' || key.startsWith('effects.')) &&
          isCompatibleVectorBinding(target, key, allowOpacity)) {
        bindings[key] = varId
      }
    }
    if (Object.keys(bindings).length) target.bindings = cloneValue(bindings)
  }
  if (source.variableModes !== undefined) {
    target.variableModes = cloneValue(source.variableModes)
  }
  if (source.exportSettings?.length) {
    target.exportSettings = cloneValue(source.exportSettings)
  }
  if (source.fixedToViewport) target.fixedToViewport = true
  if (source.stickyScroll) target.stickyScroll = true
}

async function resolvedBooleanPayload(
  doc: DesignDocument,
  source: DesignNode,
  parents: ParentMap,
  runGeometry: GeometryRunner,
): Promise<DesignNode | null> {
  const evaluated = await evaluateBooleanContainer(
    doc,
    source,
    parents,
    payload => runGeometry(payload),
    source.id,
  )
  if (!evaluated.rings.length) return null
  const contour = contourVector(evaluated.rings, evaluated.fillRule)
  const sourceWorld = worldMatrix(doc, source.id, parents)
  const payload = cloneValue(source)
  clearPrimitiveVectorProperties(payload)
  payload.width = contour.width
  payload.height = contour.height
  payload.network = contour.network
  payload.transform = multiply(sourceWorld, contour.transform)
  payload.children = []
  delete payload.booleanOperation
  delete payload.vectorGeometry
  delete payload.vectorBrush
  delete payload.dynamicStroke
  return payload
}

function buildGeometryOutlinePlan(
  doc: DesignDocument,
  idOrder: readonly string[],
  parents: ParentMap,
  results: Point[][][],
  styles: readonly OutlineStyle[],
  payloadIds: readonly string[],
  strokedTextPlans: ReadonlyMap<string, TextOutlinePlan[]> = new Map(),
): OutlineBuildPlan | null {
  const { locale, uiMode } = interfacePreference.getSnapshot()
  const parts = new Map<string, DesignNode[]>()
  for (const id of payloadIds) parts.set(id, [])

  for (const id of payloadIds) {
    const source = doc.nodes[id]
    if (!source || structuralSource(source)) continue
    if (!source.fills.some(fill => fill.visible)) continue
    const glyphPlans = source.kind === 'text' ? strokedTextPlans.get(id) : undefined
    if (glyphPlans?.length) {
      for (const [spanIdx, glyph] of glyphPlans.entries()) {
        const fill = node('vector', 0, 0, glyph.width, glyph.height)
        fill.name = glyphPlans.length > 1
          ? `${fillLayerName(source.name, locale)} ${spanIdx + 1}`
          : fillLayerName(source.name, locale)
        fill.network = cloneValue(glyph.network)
        const localOffset = glyphPlans.length === 1
          ? multiply(inverse(source.transform), glyph.transform)
          : glyph.transform
        fill.transform = glyphPlans.length === 1
          ? cloneValue(glyph.transform)
          : multiply(source.transform, glyph.transform)
        fill.fills = glyph.fillColor !== undefined
          ? [createPaint(glyph.fillColor)]
          : source.fills.map(item => rebasePaintGeometry(cloneValue(item), source, fill, localOffset))
        fill.strokes = []
        parts.get(id)?.push(fill)
      }
      continue
    }
    const fill = cloneValue(source)
    fill.id = uid()
    fill.name = fillLayerName(source.name, locale)
    fill.strokes = []
    delete fill.strokeWeights
    delete fill.vectorBrush
    delete fill.dynamicStroke
    delete fill.pathOffset
    // Outline is a baked geometry conversion, including effective paint.
    delete fill.bindings
    delete fill.styleRefs
    delete fill.sketchLayerStyleOverridden
    delete fill.booleanOperation
    delete fill.repeat
    delete fill.variableModes
    delete fill.maskChain
    delete fill.sketchFade
    fill.children = []
    parts.get(id)?.push(fill)
  }

  for (const [index, contours] of results.entries()) {
    if (!contours.length) continue
    const style = styles[index]
    if (!style) continue
    const { source, paint } = style
    const toLocal = inverse(worldMatrix(doc, source.id, parents))
    const localContours = contours.map(points => points.map(point => ({
      x: toLocal[0] * point.x + toLocal[2] * point.y + toLocal[4],
      y: toLocal[1] * point.x + toLocal[3] * point.y + toLocal[5],
    })))
    const flat = localContours.flat()
    if (!flat.length) continue
    const box = bounds(flat)
    const outline = node('vector', box.x, box.y, Math.max(0.01, box.width), Math.max(0.01, box.height))
    outline.name = outlineLayerName(source.name, locale)
    outline.network = contoursToNetwork(localContours.map(points => points.map(point => ({
      x: point.x - box.x,
      y: point.y - box.y,
    }))))
    outline.fills = [rebasePaintGeometry(cloneValue(paint), source, outline, [1, 0, 0, 1, box.x, box.y])]
    outline.strokes = []
    outline.transform = multiply(source.transform, outline.transform)
    if (structuralSource(source)) {
      outline.opacity = source.opacity
      outline.blend = source.blend
      outline.visible = source.visible
      if (source.repeat !== undefined) outline.repeat = cloneValue(source.repeat)
      copyOutlineMetadata(outline, source)
      const parent = doc.nodes[parents.get(source.id) ?? '']
      if (parent?.layout && parent.layout.mode !== 'none') {
        outline.sizing = { ...defaultSizing(), absolute: true }
      }
    }
    parts.get(source.id)?.push(outline)
  }

  const mutations: OutlineMutation[] = []
  const additions: DesignNode[] = []
  const selection: string[] = []
  const outlined = new Set(payloadIds)

  for (const id of idOrder) {
    if (!outlined.has(id)) continue
    const source = doc.nodes[id]
    if (!source) continue
    const children = parts.get(id) ?? []
    if (structuralSource(source)) {
      const outlines = children.filter(child => child.kind === 'vector')
      if (!outlines.length) continue
      mutations.push({ kind: 'outline-source', sourceId: id, outlines })
      additions.push(...outlines)
      selection.push(...outlines.map(outline => outline.id))
      continue
    }
    if (!children.length) {
      // A stroked leaf whose kernel outline is empty still consumes its source
      // layer as before; non-stroked siblings never enter this payload.
      mutations.push({ kind: 'replace', sourceId: id, roots: [] })
      continue
    }
    if (children.length > 1 || source.effects.some(effect => effect.visible)) {
      // Sketch outlines wrap in a plain group; Sketch never turns a shape
      // into a frame/artboard (#5832). Figma layout keeps its frame wrapper.
      const primitive = source.kind === 'rectangle' && !source.network && uiMode !== 'sketch'
      const group = node(primitive ? 'frame' : 'group', 0, 0, source.width, source.height)
      group.clip = false
      group.radii = cloneValue(source.radii)
      group.smoothing = source.smoothing
      if (!primitive && source.kind !== 'text') {
        const paths = kernelSvgPaths(source)
        if (!paths) throw new Error(outlineMessages(locale).kernelNotReady)
        group.network = source.network ? cloneValue(source.network) : pathNetwork(paths.fill)
      }
      group.name = source.name
      group.transform = cloneValue(source.transform)
      group.opacity = source.opacity
      group.blend = source.blend
      group.effects = cloneValue(source.effects)
      group.visible = source.visible
      group.locked = source.locked
      group.mask = source.mask
      group.maskType = source.maskType
      // Outline keeps the layer's mask-chain and Sketch fade semantics (#5832).
      if (source.maskChain != null) group.maskChain = source.maskChain
      if (source.sketchFade != null) group.sketchFade = cloneValue(source.sketchFade)
      if (source.repeat !== undefined) group.repeat = cloneValue(source.repeat)
      copyOutlineMetadata(group, source)
      if (source.sizing) group.sizing = sanitizeSizingForNonAutoLayout(source.sizing)
      group.constraints = cloneValue(source.constraints)
      group.fills = []
      group.strokes = []
      group.children = children.map(child => child.id)
      for (const child of children) {
        child.transform = multiply(inverse(source.transform), child.transform)
        child.opacity = 1
        child.blend = 'normal'
        child.effects = []
        child.mask = false
        delete child.maskType
        delete child.maskChain
        delete child.sketchFade
        delete child.repeat
        delete child.variableModes
        delete child.sizing
        delete child.constraints
      }
      additions.push(group, ...children)
      mutations.push({ kind: 'replace', sourceId: id, roots: [group] })
      selection.push(group.id)
    } else {
      for (const child of children) {
        child.opacity = source.opacity
        child.blend = source.blend
        child.effects = cloneValue(source.effects)
        child.visible = source.visible
        child.locked = source.locked
        child.mask = source.mask
        child.maskType = source.maskType
        // Single-result outlines still carry the source mask chain and fade (#5832).
        if (source.maskChain != null) child.maskChain = source.maskChain
        if (source.sketchFade != null) child.sketchFade = cloneValue(source.sketchFade)
        if (source.repeat !== undefined) child.repeat = cloneValue(source.repeat)
        copyOutlineMetadata(child, source)
        if (source.sizing) child.sizing = sanitizeSizingForNonAutoLayout(source.sizing)
        child.constraints = cloneValue(source.constraints)
      }
      additions.push(...children)
      mutations.push({ kind: 'replace', sourceId: id, roots: children })
      selection.push(...children.map(child => child.id))
    }
  }
  if (!mutations.length) return null
  return { mutations, additions, textPlans: new Map(), selection }
}

export function applyOutlinePlan(draft: DesignDocument, plan: OutlineBuildPlan): void {
  applyTextOutlines(draft, plan.textPlans)
  if (
    plan.additions.some(addition => addition.fills.some(fill => fill.transform != null)) &&
    draft.schemaVersion < 4
  ) {
    draft.schemaVersion = 4
  }
  for (const addition of plan.additions) draft.nodes[addition.id] = addition
  const hasReplace = plan.mutations.some(mutation => mutation.kind === 'replace')
  const beforeSnapshot: DesignDocument | undefined = hasReplace
    ? (isDraft(draft)
      ? current(draft)
      : {
          ...draft,
          nodes: { ...draft.nodes },
          pages: draft.pages.map(page => ({ ...page, children: [...page.children] })),
          ...(draft.animations ? { animations: [...draft.animations] } : {}),
          ...(draft.prototype
            ? {
                prototype: {
                  ...draft.prototype,
                  ...(draft.prototype.flows ? { flows: [...draft.prototype.flows] } : {}),
                },
              }
            : {}),
        })
    : undefined
  const nodeParents = beforeSnapshot ? allParents(beforeSnapshot) : allParents(draft)
  const removedIds = new Set<string>()
  const removeTree = (id: string) => {
    if (removedIds.has(id)) return
    removedIds.add(id)
    for (const child of [...(draft.nodes[id]?.children ?? [])]) removeTree(child)
    delete draft.nodes[id]
  }
  for (const mutation of plan.mutations) {
    const source = draft.nodes[mutation.sourceId]
    if (!source) continue
    const nodeParent = nodeParents.get(mutation.sourceId)
    if (!nodeParent) continue
    const list = draft.nodes[nodeParent]?.children ?? draft.pages.find(page => page.id === nodeParent)?.children
    if (!list) continue
    if (mutation.kind === 'replace') {
      const at = list.indexOf(mutation.sourceId)
      const rootIds = mutation.roots.map(root => root.id)
      if (at >= 0) list.splice(at, 1, ...rootIds)
      if (isSlotHost(draft, nodeParent)) {
        replaceSlotRoots(draft, nodeParent, [mutation.sourceId], rootIds)
      }
      if (mutation.roots.length === 1) {
        remapReplacedNodeReferences(draft, mutation.sourceId, mutation.roots[0].id, {
          remapAnimations: true,
          sourceNode: source,
          outlineReplacement: true,
        })
      }
      removeTree(mutation.sourceId)
    } else {
      source.strokes = []
      delete source.strokeWeights
      if (source.styleRefs?.strokes) {
        delete source.styleRefs.strokes
        delete source.sketchLayerStyleOverridden
        if (!Object.keys(source.styleRefs).length) delete source.styleRefs
      }
      if (source.bindings) {
        for (const key of Object.keys(source.bindings)) {
          if (key.startsWith('strokes.') || key.startsWith('strokeWeights.')) delete source.bindings[key]
        }
        if (!Object.keys(source.bindings).length) delete source.bindings
      }
      const at = list.indexOf(mutation.sourceId)
      list.splice(at < 0 ? list.length : at + 1, 0, ...mutation.outlines.map(outline => outline.id))
    }
  }
  if (removedIds.size && beforeSnapshot) {
    for (const candidate of Object.values(draft.nodes)) {
      const conn = candidate.connector
      if (!conn) continue
      for (const side of ['from', 'to'] as const) {
        const ep = conn[side]
        if (!ep.nodeId || !removedIds.has(ep.nodeId)) continue
        const old = beforeSnapshot.nodes[ep.nodeId]
        if (old && ep.anchor) {
          const pt = clampConnectorPoint(apply(worldMatrix(beforeSnapshot, ep.nodeId, nodeParents), {
            x: old.width * ep.anchor.x,
            y: old.height * ep.anchor.y,
          }))
          if (pt) ep.point = pt
        }
        delete ep.nodeId
        delete ep.anchor
      }
    }
    if (draft.reviews?.length) {
      draft.reviews = draft.reviews.filter(
        review => !(review.kind === 'annotation' && review.nodeId && removedIds.has(review.nodeId)),
      )
      for (const review of draft.reviews) {
        if (!review.nodeId || !removedIds.has(review.nodeId)) continue
        if (beforeSnapshot.nodes[review.nodeId]) {
          review.position = apply(worldMatrix(beforeSnapshot, review.nodeId, nodeParents), review.position)
        }
        delete review.nodeId
      }
    }
    pruneAnimations(draft)
    cleanupDeletedPatternSources(draft, removedIds)
    pruneDeletedTextPathSources(draft, removedIds)
    cleanupDeletedNodeMetadata(draft, removedIds)
    pruneDevMeasures(draft)
    prunePrototypeReferences(beforeSnapshot, draft)
    pruneDeletedSliceIncludedLayerIds(draft, removedIds, beforeSnapshot)
  } else if (removedIds.size) {
    cleanupDeletedNodeMetadata(draft, removedIds)
  }
}

export async function runOutlineCommand(
  host: OutlineHost,
  options: { convertPrimitives?: boolean } = {},
): Promise<void> {
  if (host.disposed()) return
  const msg = outlineMessages(interfacePreference.getSnapshot().locale)
  const doc = host.doc()
  const allIds = host.selection()
  if (!allIds.length) return
  const parents = allParents(doc)
  if (allIds.some(id => !doc.nodes[id] || !parents.get(id))) return
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (isProtectedPage(doc, host.page()) || allIds.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) {
    host.notify(msg.protectedLayer)
    return
  }
  if (allIds.some(id => isEffectivelyLocked(doc, id, parents))) {
    host.notify(msg.lockedLayer)
    return
  }
  const order = new Map<string, number>()
  const page = doc.pages.find(item => item.id === host.page())
  const stack = [...(page?.children ?? [])].reverse()
  while (stack.length) {
    const current = stack.pop()
    if (current === undefined || order.has(current)) continue
    order.set(current, order.size)
    const children = doc.nodes[current]?.children ?? []
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index])
  }
  const ids = [...allIds].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
  const allTextPlans = planTextOutlines(doc, ids.map(id => doc.nodes[id]))
  const textPlans = new Map<string, TextOutlinePlan[]>()
  const strokedTextPlans = new Map<string, TextOutlinePlan[]>()
  const styles: OutlineStyle[] = []
  const payloadIds: string[] = []
  const brushOutlines = new Map<string, Stroke>()
  for (const id of ids) {
    const source = doc.nodes[id]
    if (source.component || source.componentSet || source.instance || source.instanceOrigin) continue
    if (source.kind === 'text') {
      const glyphPlans = allTextPlans.get(id)
      if (!glyphPlans?.length) continue
      const inked = source.strokes.filter(stroke => strokeHasInk(source, stroke))
      if (inked.length) {
        strokedTextPlans.set(id, glyphPlans)
        for (const stroke of inked) styles.push({ source, paint: stroke.paint })
        payloadIds.push(id)
      } else {
        textPlans.set(id, glyphPlans)
      }
      continue
    }
    const inked = source.strokes.filter(stroke => strokeHasInk(source, stroke))
    if (inked.length) {
      for (const stroke of inked) styles.push({ source, paint: stroke.paint })
      payloadIds.push(id)
      continue
    }
    if (source.vectorBrush) {
      const paint = source.fills.find(fill => fill.visible)
      const width = source.vectorBrush.width
      if (!paint || typeof width !== 'number' || !Number.isFinite(width) || width <= 0) continue
      brushOutlines.set(id, {
        id: 'outline-brush',
        paint: cloneValue(paint),
        width,
        align: 'center',
        cap: 'round',
        join: 'round',
        dash: '',
        visible: true,
      })
      styles.push({ source, paint })
      payloadIds.push(id)
      continue
    }
    if (options.convertPrimitives && !container(source) && source.kind !== 'slice' &&
        source.kind !== 'vector' && !source.booleanOperation) {
      textPlans.set(id, [{
        network: editableNetwork(source),
        width: source.width,
        height: source.height,
        transform: [...source.transform] as Matrix,
      }])
    }
  }
  if (!styles.length && !textPlans.size) {
    host.notify(msg.noOutlineableStroke)
    return
  }
  const before = doc
  const epoch = host.epoch()
  const current = () => !host.disposed() && host.epoch() === epoch
  host.busy(msg.computingGeometry)
  try {
    if (!current()) return
    let plan: OutlineBuildPlan | null = null
    if (payloadIds.length) {
      const payloadNodes: DesignNode[] = []
      const activeIds: string[] = []
      for (const id of payloadIds) {
        const source = doc.nodes[id]
        const brush = brushOutlines.get(id)
        const glyphPlans = strokedTextPlans.get(id)
        if (glyphPlans) {
          const textPayload = strokedTextPayload(doc, source, glyphPlans, parents)
          if (!textPayload) continue
          payloadNodes.push(textPayload)
        } else if (source.booleanOperation && source.children.length) {
          const resolved = await resolvedBooleanPayload(doc, source, parents, host.runGeometry)
          if (!resolved) continue
          payloadNodes.push({ ...resolved, ...(brush ? { strokes: [brush, ...source.strokes] } : {}) })
        } else {
          const payload = cloneValue(source)
          if (payload.kind === 'group') {
            // Plain groups carry no drawable primitive path; outline their
            // authored bounds rectangle as the historical container path did.
            payload.kind = 'rectangle'
            payload.radii = cloneValue(source.radii)
            payload.smoothing = source.smoothing
          }
          payloadNodes.push({
            ...payload,
            children: [],
            ...(brush ? { strokes: [brush, ...source.strokes] } : {}),
            transform: worldMatrix(doc, id, parents),
          })
        }
        activeIds.push(id)
      }
      if (!current()) return
      if (host.doc() !== before) throw new Error(msg.docChanged)
      const activeStyles = styles.filter(style => activeIds.includes(style.source.id))
      if (!activeStyles.length && !textPlans.size) {
        host.notify(msg.noOutlineableStroke)
        return
      }
      const results = payloadNodes.length
        ? await host.runGeometry({ operation: 'outline', nodes: payloadNodes })
        : []
      if (!current()) return
      if (host.doc() !== before) throw new Error(msg.docChanged)
      plan = buildGeometryOutlinePlan(doc, ids, parents, results, activeStyles, activeIds, strokedTextPlans)
    }
    if (plan) plan.textPlans = textPlans
    else if (textPlans.size) plan = { mutations: [], additions: [], textPlans, selection: [] }
    if (!plan || (!plan.mutations.length && !plan.textPlans.size)) {
      host.notify(msg.noOutlineableStroke)
      return
    }
    const planIdsBySource = new Map<string, string[]>()
    for (const mutation of plan.mutations) {
      planIdsBySource.set(
        mutation.sourceId,
        mutation.kind === 'replace'
          ? mutation.roots.map(root => root.id)
          : mutation.outlines.map(outline => outline.id),
      )
    }
    const selection = ids.flatMap(id => textPlans.has(id) ? [id] : (planIdsBySource.get(id) ?? []))
    host.commit(msg.commitLabel, draft => applyOutlinePlan(draft, plan), selection)
  } catch (error) {
    if (current()) host.notify(error instanceof Error ? error.message : String(error))
  } finally {
    if (current()) host.idle()
  }
}
