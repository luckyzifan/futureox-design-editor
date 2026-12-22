import { instanceReferences } from './components'
import { internalPageIds } from './fig-document'
import { allParents } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { allActions, expressionVariables } from './prototype-logic'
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

/** An independent preview offers every screen in its frame picker. Keep
 * their authored IDs, including dependencies reached through a branch, a
 * component override or a different variable mode. The editor's immutable
 * document is never pruned in place. The host still bounds the UTF-8 result. */
export function sketchPreviewSnapshot(doc: DesignDocument, start: string): DesignDocument {
  const parents = allParents(doc), nodes = new Set<string>(), pending = new Set<string>()
  const styles = new Set<string>(), fonts = new Set<string>(), variables = new Set<string>()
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
  include(start)
  for (const { frames } of sketchFrameTargets(doc)) for (const frame of frames) include(frame.id)
  const proto = doc.prototype
  include(proto?.startNode)
  proto?.flows?.forEach(flow => include(flow.startNode))

  // Iterating a Set visits newly enqueued dependencies once, even through
  // cycles of prototype links or repeated placements of the same component.
  for (const id of pending) {
    nodes.add(id)
    const n = doc.nodes[id]
    for (const child of n.children) pending.add(child)
    for (const slots of Object.values(n.instance?.slotContents ?? {})) for (const child of slots) pending.add(child)
    for (const ref of instanceReferences(doc, n)) include(ref)
    for (const prop of Object.values(n.component?.properties ?? {}))
      if (prop.kind === 'instance-swap') include(String(prop.defaultValue))
    include(n.connector?.from.nodeId); include(n.connector?.to.nodeId)
    for (const event of proto?.interactions[id] ?? []) {
      if (event.condition) variables.add(event.condition.variable)
      for (const a of allActions([...event.actions, ...(event.endActions ?? [])])) {
        if (a.kind === 'set-variable' && a.target) variables.add(a.target)
        else include(a.target)
        for (const key of [a.targetVariable, a.targetVariableData?.id, a.transitionDurationVar, a.transitionEasingVar])
          if (key) variables.add(key)
        for (const v of expressionVariables(a.expression)) variables.add(v.id)
      }
    }
  }
  const selected = subset(doc.nodes, nodes)
  for (const [id, node] of Object.entries(selected)) {
    const { sketchData: _binding, ...visual } = node
    selected[id] = node.kind === 'section' ? { ...visual, children: node.children.filter(id => nodes.has(id)) } : visual
    for (const fields of [node, ...Object.values(node.instance?.overrides ?? {})] as Partial<DesignNode>[]) {
      Object.values(fields.styleRefs ?? {}).forEach(id => styles.add(id))
      Object.values(fields.bindings ?? {}).forEach(id => variables.add(id))
      textFonts(fields)
    }
  }

  const snapshot: DesignDocument = {
    schemaVersion: doc.schemaVersion, id: doc.id, name: doc.name,
    colorManagement: doc.colorManagement, rasterProfile: doc.rasterProfile,
    pages: doc.pages.map(({ id, name, background, children }) =>
      ({ id, name, background, children: children.filter(child => nodes.has(child)) })),
    nodes: selected,
    prototype: proto && { ...proto, interactions: subset(proto.interactions, nodes) },
    ...(doc.animations?.length ? { animations: doc.animations } : {}),
  }
  const system = doc.designSystem
  if (system) {
    for (const id of styles) {
      const style = system.styles[id]
      if (style?.kind === 'text') textFonts({ textStyle: style.value as DesignNode['textStyle'] })
    }
    for (const id of variables) for (const value of Object.values(system.variables[id]?.values ?? {})) {
      if (typeof value === 'object' && value) variables.add(value.alias)
    }
    const meta = system.sketchContainers
    snapshot.designSystem = {
      collections: system.collections, activeModes: system.activeModes, variables: subset(system.variables, variables),
      styles: subset(system.styles, styles), libraries: {}, fontSources: subset(system.fontSources, nodes),
      sketchContainers: meta && {
        sketchDocumentColorSpace: meta.sketchDocumentColorSpace,
        figDocument: meta.figDocument && { source: 'figma', internalPages: internalPageIds(doc) },
        nodeMetadata: subset(meta.nodeMetadata as Record<string, unknown>, nodes),
        textSourceLayouts: subset(meta.textSourceLayouts as Record<string, unknown>, nodes),
        sharedStyleFidelity: subset(meta.sharedStyleFidelity as Record<string, unknown>, styles),
        sharedStyleFades: subset(meta.sharedStyleFades as Record<string, unknown>, styles),
      },
    }
  }
  if (doc.fonts) snapshot.fonts = subset(doc.fonts, fonts)
  return snapshot
}
