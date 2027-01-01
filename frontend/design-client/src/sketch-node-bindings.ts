import { cloneValue } from './draft'
import { emptySystem } from './design-system'
import type { DesignDocument, DesignNode } from './model'

export const sketchExportPresetBindings = [
  'sketchExportFormatFields',
  'sketchTrimTransparentPixels',
  'sketchExportLayerOptions',
  'sketchExportIncludedLayerIds',
  'exportGroupContentsOnly',
] as const
export const sketchOrdinaryGroupBinding = 'sketchPluginOrdinaryGroup'
export const sketchInheritedCopyBindings = [
  ...sketchExportPresetBindings,
  'sketchSourceBitmap',
  'sketchSourceHotspot',
  'sketchModernLayout',
  // Presentation settings are node-owned metadata, distinct from reaction targets.
  'sketchOverlay',
  'figOverlayFrameSettings',
  'sketchPrototypeViewport', 'sketchPrototypePaging',
  'prototypeDevicePreset',
  'sketchFlowOverlay',
  'prototypeExtendedKeys',
  sketchOrdinaryGroupBinding,
] as const

/** Sketch layout and constraint receipts that live in `nodeMetadata` and are
 * read by Rust `layout::resolve` (see `interop::metadata::sketch_binding`). */
export const sketchLayoutReceiptBindings = [
  'sketchSmartLayout',
  'sketchLegacyConstraints',
  'sketchFixedUnpinnedAxes',
  'sketchStack',
  'sketchModernLayout',
  'sketchSourceTransform',
  'sketchInferredGroupLayout',
  'sketchResponsiveSymbolInstance',
] as const

export function hasSketchLayoutMetadata(document: DesignDocument, nodeId: string): boolean {
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  const bindings = metadata?.[nodeId]?.bindings
  if (!bindings || typeof bindings !== 'object') return false
  return sketchLayoutReceiptBindings.some(key => typeof bindings[key] === 'string')
}

const knownHotspotNodes = new WeakSet<DesignNode>()

export function isKnownSketchHotspotNode(node: DesignNode | undefined): boolean {
  if (!node) return false
  return node.bindings?.sketchSourceHotspot === 'true' || knownHotspotNodes.has(node)
}

export function readSketchNodeBinding(document: DesignDocument, node: DesignNode, key: string): string | undefined {
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  const value = node.bindings?.[key] ?? metadata?.[node.id]?.bindings?.[key]
  if (key === 'sketchSourceHotspot') {
    if (value === 'true') knownHotspotNodes.add(node)
    else knownHotspotNodes.delete(node)
  }
  return typeof value === 'string' ? value : undefined
}

export function setSketchNodeBinding(document: DesignDocument, node: DesignNode, key: string, value: string) {
  if (node.bindings) {
    delete node.bindings[key]
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  if (key === 'sketchSourceHotspot') {
    if (value === 'true') knownHotspotNodes.add(node)
    else knownHotspotNodes.delete(node)
  }
  const system = (document.designSystem ??= emptySystem())
  const containers = (system.sketchContainers ??= {})
  const nodeMetadata = (containers.nodeMetadata ??= {}) as Record<string, { bindings?: Record<string, string> }>
  const entry = (nodeMetadata[node.id] ??= {})
  entry.bindings = { ...entry.bindings, [key]: value }
  if (document.schemaVersion < 4) document.schemaVersion = 4
}

export function deleteSketchNodeBinding(document: DesignDocument, node: DesignNode, key: string) {
  if (node.bindings) {
    delete node.bindings[key]
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  if (key === 'sketchSourceHotspot') knownHotspotNodes.delete(node)
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  if (metadata?.[node.id]?.bindings) {
    delete metadata[node.id].bindings![key]
    if (!Object.keys(metadata[node.id].bindings!).length) delete metadata[node.id].bindings
    if (!Object.keys(metadata[node.id]).length) delete metadata[node.id]
  }
}

/** Copy only the host's ordinary-group tag. Portable selections never carry
 * arbitrary plugin data or unrelated Sketch metadata. */
export function copySketchOrdinaryGroupBinding(source: DesignDocument, original: DesignNode, target: DesignDocument, copy: DesignNode) {
  if (original.kind === 'frame' && copy.kind === 'frame' && readSketchNodeBinding(source, original, sketchOrdinaryGroupBinding) === 'true')
    setSketchNodeBinding(target, copy, sketchOrdinaryGroupBinding, 'true')
}

/** Duplicate only measured text layout, not foreign node identity or plugin state.
 * The layout engine revalidates the source signature after text/style edits. */
export function copySourceTextLayout(source: DesignDocument, id: string, target: DesignDocument, copyId: string) {
  const layouts = source.designSystem?.sketchContainers?.textSourceLayouts as Record<string, unknown> | undefined
  if (!layouts || !Object.hasOwn(layouts, id)) return
  const containers = (target.designSystem ??= emptySystem()).sketchContainers ??= {}
  const copies = (containers.textSourceLayouts ??= {}) as Record<string, unknown>
  copies[copyId] = cloneValue(layouts[id])
}

/** Preserve the complete per-node Sketch metadata receipt (foreign library
 * identity, symbol/variant properties, smart layout and source overrides) when
 * a node graph is copied between documents. Values are cloned so edits to the
 * pasted node never alias the source receipt. */
export function copySketchNodeMetadata(
  source: DesignDocument,
  original: DesignNode,
  target: DesignDocument,
  copy: DesignNode,
) {
  const sourceContainers = source.designSystem?.sketchContainers
  if (!sourceContainers) return
  for (const key of ['nodeMetadata', 'textSourceLayouts'] as const) {
    const table = sourceContainers[key] as Record<string, unknown> | undefined
    if (!table || !Object.hasOwn(table, original.id)) continue
    const system = (target.designSystem ??= emptySystem())
    const containers = (system.sketchContainers ??= {})
    const next = (containers[key] ??= {}) as Record<string, unknown>
    next[copy.id] = JSON.parse(JSON.stringify(table[original.id]))
  }
}
