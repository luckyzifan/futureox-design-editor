import { instanceReferences } from './components'
import { isSketchLayoutReceiptBinding } from './design-system'
import { cloneValue } from './draft'
import { internalPageIds } from './fig-document'
import { allParents } from './geometry'
import type { ComponentProperty, DesignDocument, DesignNode } from './model'
import { allActions, expressionVariables } from './prototype-logic'
import { sketchBackdropSwatchId, sketchFlowOverlay, sketchOverlay } from './sketch-overlay'
import { sketchFrameTargets } from './sketch-prototype-actions'

function subset<T>(source: Record<string, T> | undefined, ids: Set<string>) {
  return Object.fromEntries(Object.entries(source ?? {}).filter(([id]) => ids.has(id)))
}

/** The host independently enforces the same UTF-8 ceiling. UTF-16 length
 * is a lower bound and 3 bytes per code unit an upper bound. Only ambiguous
 * inputs need an exact byte count. */
export function fitsPreviewWindow(snapshot:string,limit=64*1024*1024) {
  if(snapshot.length>limit)return false
  return snapshot.length*3<=limit || new Blob([snapshot]).size<=limit
}

function scanRasterReferences(fields: { fills?: unknown; strokes?: unknown }, refs: Set<string>) {
  if (Array.isArray(fields.fills)) {
    for (const paint of fields.fills) {
      if (paint && typeof paint === 'object' && typeof (paint as { image?: unknown }).image === 'string' &&
          (paint as { image: string }).image.startsWith('fd-raster:')) {
        refs.add((paint as { image: string }).image)
      }
    }
  }
  if (Array.isArray(fields.strokes)) {
    for (const stroke of fields.strokes) {
      if (stroke && typeof stroke === 'object' && 'paint' in stroke) {
        scanRasterReferences({ fills: [(stroke as { paint?: unknown }).paint] }, refs)
      }
    }
  }
}

function scanPaintSourceNodes(fields: { fills?: unknown; strokes?: unknown }, include: (id?: string) => void) {
  if (Array.isArray(fields.fills)) {
    for (const paint of fields.fills) {
      if (paint && typeof paint === 'object' && typeof (paint as { sourceNodeId?: unknown }).sourceNodeId === 'string') {
        include((paint as { sourceNodeId: string }).sourceNodeId)
      }
    }
  }
  if (Array.isArray(fields.strokes)) {
    for (const stroke of fields.strokes) {
      if (stroke && typeof stroke === 'object' && 'paint' in stroke) {
        scanPaintSourceNodes({ fills: [(stroke as { paint?: unknown }).paint] }, include)
      }
    }
  }
}

function forEachTrackPaintFields(
  track: NonNullable<DesignDocument['animations']>[number]['tracks'][number],
  visit: (fields: { fills?: unknown; strokes?: unknown }) => void,
) {
  for (const keyframe of track.keyframes) visit(keyframe.value)
  for (const keyframe of track.authoredKeyframes ?? []) visit(keyframe.value)
  for (const keyframe of track.properties?.fills ?? []) visit({ fills: keyframe.value })
  for (const keyframe of track.properties?.strokes ?? []) visit({ strokes: keyframe.value })
}

function uniqueAnimations(doc: DesignDocument, nodes: Set<string>) {
  const animations = []
  for (const clip of doc.animations ?? []) {
    const tracks = clip.tracks.filter(track => nodes.has(track.nodeId))
    const pathTrims = (clip.motion?.pathTrims ?? []).filter(track => nodes.has(track.nodeId))
    const textAnimations = (clip.motion?.textAnimations ?? []).filter(track => nodes.has(track.nodeId))
    if (!tracks.length && !pathTrims.length && !textAnimations.length) continue
    const copied = cloneValue(clip)
    copied.tracks = cloneValue(tracks)
    if (copied.motion) {
      if (pathTrims.length) copied.motion.pathTrims = cloneValue(pathTrims)
      else delete copied.motion.pathTrims
      if (textAnimations.length) copied.motion.textAnimations = cloneValue(textAnimations)
      else delete copied.motion.textAnimations
      if (!copied.motion.audio?.length) {
        delete copied.motion.audio
        delete copied.motion.audioAssets
      } else if (copied.motion.audioAssets) {
        const referenced = new Set(copied.motion.audio.map(track => track.assetId))
        copied.motion.audioAssets = Object.fromEntries(
          Object.entries(copied.motion.audioAssets).filter(([id]) => referenced.has(id)),
        )
      }
      if (!copied.motion.pathTrims?.length && !copied.motion.textAnimations?.length && !copied.motion.audio?.length)
        delete copied.motion
    }
    animations.push(copied)
  }
  return animations
}

/** An independent preview offers every screen in its frame picker. Keep
 * their authored IDs, including dependencies reached through a branch, a
 * component override or a different variable mode. The editor's immutable
 * document is never pruned in place. The host still bounds the UTF-8 result. */
export function sketchPreviewSnapshot(doc: DesignDocument, start: string): DesignDocument {
  const parents = allParents(doc), nodes = new Set<string>(), pending = new Set<string>()
  const styles = new Set<string>(), fonts = new Set<string>(), variables = new Set<string>()
  const rasterRefs = new Set<string>()
  const include = (id?: string) => {
    if (!id || !Object.hasOwn(doc.nodes, id)) return
    // Retain ancestors for placement and variant membership. Keep a layout
    // owner's other children since removing a sibling can change its size.
    let parent = parents.get(id)
    while (parent && doc.nodes[parent]) {
      if (doc.nodes[parent].kind !== 'section' || doc.nodes[parent].layout) id = parent
      else nodes.add(parent)
      parent = parents.get(parent)
    }
    pending.add(id)
  }
  const textFonts = (n: Partial<DesignNode>) => {
    if (n.textStyle?.fontId) fonts.add(n.textStyle.fontId)
    n.textStyle?.fallbacks?.forEach(id => fonts.add(id))
    n.textRuns?.forEach(run => { if (run.fontId) fonts.add(run.fontId) })
  }
  const swapProperties = (props: Record<string, ComponentProperty> | undefined) => {
    for (const prop of Object.values(props ?? {})) {
      if (prop?.kind !== 'instance-swap') continue
      if (typeof prop.defaultValue === 'string') include(prop.defaultValue)
      for (const value of Object.values(prop.variantValues ?? {}))
        if (typeof value === 'string') include(value)
    }
  }
  include(start)
  for (const { frames } of sketchFrameTargets(doc)) for (const frame of frames) include(frame.id)
  const proto = doc.prototype
  include(proto?.startNode)
  proto?.flows?.forEach(flow => include(flow.startNode))

  const expanded = new Set<string>()
  const animationsByNode = new Map<string, NonNullable<DesignDocument['animations']>[number]['tracks']>()
  for (const clip of doc.animations ?? []) {
    for (const track of clip.tracks) {
      const list = animationsByNode.get(track.nodeId)
      if (list) list.push(track)
      else animationsByNode.set(track.nodeId, [track])
    }
  }
  const scanInteractions = (events: unknown) => {
    if (!Array.isArray(events)) return
    for (const raw of events) {
      if (!raw || typeof raw !== 'object') continue
      const event = raw as { condition?: { variable?: unknown }; actions?: unknown; endActions?: unknown }
      if (typeof event.condition?.variable === 'string' && event.condition.variable) variables.add(event.condition.variable)
      const list = [
        ...(Array.isArray(event.actions) ? event.actions : []),
        ...(Array.isArray(event.endActions) ? event.endActions : []),
      ]
      for (const a of allActions(list)) {
        if (a.kind === 'set-variable' && a.target) variables.add(a.target)
        else include(a.target)
        for (const key of [a.targetVariable, a.targetVariableData?.id, a.transitionDurationVar, a.transitionEasingVar])
          if (key) variables.add(key)
        for (const v of expressionVariables(a.expression)) variables.add(v.id)
      }
    }
  }
  const scanStylePaintSources = (refs: Record<string, string> | undefined) => {
    for (const styleId of Object.values(refs ?? {})) {
      const style = doc.designSystem?.styles[styleId]
      if (style?.kind === 'paint') scanPaintSourceNodes({ fills: style.value, strokes: style.strokes }, include)
    }
  }
  const visitNode = (id: string, includeChildren: boolean) => {
    nodes.add(id)
    const n = doc.nodes[id]
    if (includeChildren) {
      for (const child of n.children) pending.add(child)
      for (const slots of Object.values(n.instance?.slotContents ?? {})) for (const child of slots) pending.add(child)
    }
    for (const ref of instanceReferences(doc, n)) include(ref)
    swapProperties(n.component?.properties)
    swapProperties(n.componentSetProperties)
    include(n.connector?.from.nodeId); include(n.connector?.to.nodeId)
    scanPaintSourceNodes(n, include)
    scanStylePaintSources(n.styleRefs)
    for (const fields of Object.values(n.instance?.overrides ?? {})) {
      if (!fields || typeof fields !== 'object') continue
      const record = fields as Partial<DesignNode> & { prototypeInteractions?: unknown }
      scanPaintSourceNodes(record, include)
      scanStylePaintSources(record.styleRefs)
      scanInteractions(record.prototypeInteractions)
    }
    for (const track of animationsByNode.get(id) ?? []) {
      forEachTrackPaintFields(track, fields => scanPaintSourceNodes(fields, include))
    }
    scanInteractions(proto?.interactions[id])
  }
  const expand = () => {
    let progressed = true
    while (progressed) {
      progressed = false
      for (const id of pending) {
        if (expanded.has(id)) continue
        expanded.add(id)
        progressed = true
        visitNode(id, true)
      }
      // Ancestor sections retained for placement get their own properties and
      // dependencies scanned without pulling in unrelated sibling layers.
      for (const id of [...nodes]) {
        if (expanded.has(id)) continue
        expanded.add(id)
        progressed = true
        visitNode(id, false)
      }
    }
  }
  expand()

  const selected = subset(doc.nodes, nodes)
  for (const [id, node] of Object.entries(selected)) {
    const { sketchData: _binding, ...visual } = node
    selected[id] = node.kind === 'section' ? { ...visual, children: node.children.filter(id => nodes.has(id)) } : visual
    for (const fields of [node, ...Object.values(node.instance?.overrides ?? {})] as Partial<DesignNode>[]) {
      Object.values(fields.styleRefs ?? {}).forEach(id => styles.add(id))
      Object.entries(fields.bindings ?? {}).forEach(([path, id]) => {
        if (!isSketchLayoutReceiptBinding(path)) variables.add(id)
      })
      scanRasterReferences(fields, rasterRefs)
      textFonts(fields)
    }
    for (const swatch of [
      sketchOverlay(doc, node)?.backdrop?.fill?.color?.swatchID,
      sketchFlowOverlay(doc, node)?.backdrop?.fill?.color?.swatchID,
    ]) {
      const resolved = sketchBackdropSwatchId(doc, swatch)
      if (resolved) variables.add(resolved)
    }
  }

  const animations = uniqueAnimations(doc, nodes)
  for (const clip of animations) {
    for (const track of clip.tracks) {
      forEachTrackPaintFields(track, fields => scanRasterReferences(fields, rasterRefs))
    }
  }

  const snapshot: DesignDocument = {
    schemaVersion: doc.schemaVersion, id: doc.id, name: doc.name,
    colorManagement: doc.colorManagement, rasterProfile: doc.rasterProfile,
    pages: doc.pages.map(({ id, name, background, children, variableModes }) => ({
      id, name, background, children: children.filter(child => nodes.has(child)),
      ...(variableModes ? { variableModes: cloneValue(variableModes) } : {}),
    })),
    nodes: selected,
    prototype: proto && { ...proto, interactions: subset(proto.interactions, nodes) },
  }
  const system = doc.designSystem
  if (system) {
    for (const id of styles) {
      const style = system.styles[id]
      if (!style) continue
      if (style.kind === 'text') textFonts({ textStyle: style.value as DesignNode['textStyle'] })
      if (style.kind === 'paint') scanRasterReferences({ fills: style.value, strokes: style.strokes }, rasterRefs)
      for (const varId of Object.values(style.bindings ?? {}))
        if (typeof varId === 'string' && varId) variables.add(varId)
    }
    // Every retained collection override must carry its variables, and every
    // alias chain must reach a fixed point before the snapshot is validated.
    const addVariable = (id: unknown) => {
      if (typeof id !== 'string' || !id || variables.has(id)) return false
      variables.add(id)
      return true
    }
    const addAlias = (value: unknown) => {
      if (value && typeof value === 'object' && !Array.isArray(value) && 'alias' in value)
        return addVariable((value as { alias?: unknown }).alias)
      return false
    }
    let changed = true
    while (changed) {
      changed = false
      for (const id of styles) {
        const style = system.styles[id]
        for (const varId of Object.values(style?.bindings ?? {})) changed = addVariable(varId) || changed
      }
      for (const collection of Object.values(system.collections)) {
        for (const [varId, modes] of Object.entries(collection?.overrides ?? {})) {
          changed = addVariable(varId) || changed
          for (const value of Object.values(modes ?? {})) changed = addAlias(value) || changed
        }
      }
      for (const id of variables) {
        const variable = system.variables[id]
        if (!variable) continue
        for (const value of Object.values(variable.values ?? {})) changed = addAlias(value) || changed
      }
    }
    const rasterAssets = Object.fromEntries(
      [...rasterRefs]
        .filter(id => Object.hasOwn(system.rasterAssets ?? {}, id))
        .map(id => [id, system.rasterAssets?.[id]]),
    )
    const meta = system.sketchContainers
    const swatchWires = meta?.sketchSwatchVariables && typeof meta.sketchSwatchVariables === 'object' && !Array.isArray(meta.sketchSwatchVariables)
      ? subset(meta.sketchSwatchVariables as Record<string, unknown>, variables)
      : undefined
    snapshot.designSystem = {
      ...(Object.keys(rasterAssets).length ? { rasterAssets: rasterAssets as NonNullable<DesignDocument['designSystem']>['rasterAssets'] } : {}),
      ...(system.motionTextStyles ? { motionTextStyles: cloneValue(system.motionTextStyles) } : {}),
      collections: system.collections, activeModes: system.activeModes, variables: subset(system.variables, variables),
      styles: subset(system.styles, styles), libraries: {}, fontSources: subset(system.fontSources, nodes),
      sketchContainers: meta && {
        sketchDocumentColorSpace: meta.sketchDocumentColorSpace,
        figDocument: meta.figDocument && { source: 'figma', internalPages: internalPageIds(doc) },
        nodeMetadata: subset(meta.nodeMetadata as Record<string, unknown>, nodes),
        textSourceLayouts: subset(meta.textSourceLayouts as Record<string, unknown>, nodes),
        sharedStyleFidelity: subset(meta.sharedStyleFidelity as Record<string, unknown>, styles),
        sharedStyleFades: subset(meta.sharedStyleFades as Record<string, unknown>, styles),
        sharedStyleContext: subset(meta.sharedStyleContext as Record<string, unknown>, styles),
        ...(swatchWires && Object.keys(swatchWires).length ? { sketchSwatchVariables: swatchWires } : {}),
      },
    }
  }
  if (animations.length) snapshot.animations = animations
  if (doc.fonts) snapshot.fonts = subset(doc.fonts, fonts)
  return snapshot
}
