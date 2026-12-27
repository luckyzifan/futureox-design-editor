import { userPages } from '../fig-document'
import { scheduleComponentWarmup } from './component-warmup'
import { committedFlatEdit } from '../component-edit-scope'
import { CpuStage, measureCpuStage } from '../cpu-stage-diagnostics'
import { isKernelErrorCode, KERNEL_ERROR_CODES } from './error-codes'
import { documentPatch, inspectPoseEdit, documentTransition, documentTransitionNodeIds, equalValue, peekChangedNodes, rememberDocumentBulkTransition, rememberDocumentTransition } from '../document-patch'
import * as designKernel from '../generated/design-kernel/design_kernel'
import {
  noise_fill_preset_json,
  hit_test_json,
  hit_test_device_json,
  hit_test_fill_device_json,
  stroke_geometry_json,
  stroke_handles_json,
  geometry_bounds_json,
  export_region_plan_json,
  snap_pixel_json,
  VectorEngine,
  WasmSpatialIndex,
  DocumentHistory,
  vector_geometry_network_json,
  vector_offset_edit_json,
  vector_offset_edit_join_json,
  vector_geometry_scale_json,
  spatial_projections_json,
  spatial_export_document_json,
  transcode_export_png,
  transcode_export_png_with_quality,
  transcode_export_png_with_options,
  transcode_export_png_full,
} from '../generated/design-kernel/design_kernel'
import { initializeKernelModule, validateKernelDocument, kernelModuleResourceIdentity, kernelResourceSha256 } from './module'
import { documentStage, DocumentStage } from '../document-lifecycle-diagnostics'
import { admitDocumentSync, admitDocumentJsonSync, admittedDocumentJson, admitImportedFig } from '../document-admission'
import { InitializationGate, readKernelAsset } from './initialization'
import { loadKernelResourcePair, rememberInjectedKernelFont } from './kernel-resources'
import type { DesignNode, Point, DesignDocument, Bounds, Matrix, VectorGeometry } from '../model'
import { defaultLayout, defaultSizing, validNodeTransform, validateVariableModes, validateDocument } from '../model'
import { connectorIntoSubtree, hasAutoCorners, hasSketchSmartLayout, independentPageRemoval, pageEditScope, snapshotParent, snapshotParents, type PageEditScope } from '../page-edit-scope'
import { translationOnlyChanges } from './translation-preview'
import { documentNodeValues, hasSharedRoster, immutableDocument, pagedDocument, projectedChanges, projectedIds, projectedNode, tableIdentity, patchProjectedRows, createProjectedSubsetDocument } from '../immutable-document'
import { committedPageGrowth } from './page-leaf-commit'
import { flatPreviewProbe } from '../canvas-preview-document'
import { hydrateNodePatches, parseDocumentJson, serializeDocumentJson } from '../document-compact-json'
import { serializeLayoutDocument } from '../../../design-desktop/src/document-compact-json.mjs'
import { poseOrigin } from './interaction-document-source'
import { repeatExpandedOrigin } from '../repeat-transforms'
import { paperPageProjection } from '../paper-page-projection'
import { documentCapacity, utf8Bytes } from '../document-capacity'

export function kernelNoiseFillPreset(): import('../model').Paint {
  if(!ready)throw Error('编辑内核尚未就绪')
  return parseDocumentJson(noise_fill_preset_json()) as import('../model').Paint
}
let ready = false
let preparationResources: Readonly<{ wasmSha256: string; fontSha256: string; bundled: boolean }> | undefined
/** The immutable base WASM/font resources, not the mutable document-font epoch. */
export function pickingPreparationResources() { return ready ? preparationResources : undefined }
// Opaque identity avoids counter wraparound and does not retain font resources.
// Canvas snapshots must not survive a changed main-thread font environment.
let geometryEpoch: object = {}
export const pickingGeometryEpoch = () => geometryEpoch
type SpatialView = { view: DesignDocument; flatPoseBytes?: number; hasRepeats?: boolean }
const spatialViews = new WeakMap<DesignDocument, SpatialView>()
function repeatDisjoint(doc: DesignDocument, ids: Iterable<string>): boolean {
  const pageIds = new Set(doc.pages.map(p => p.id))
  let visited = 0
  for (const id of ids) {
    if (!projectedNode(doc, id)) return false
    let at: string | undefined = id
    let depth = 0
    while (at && depth < 128) {
      if (pageIds.has(at)) break
      const n = projectedNode(doc, at)
      if (!n || n.repeat !== undefined) return false
      at = snapshotParent(doc, at)
      depth++
    }
    if (depth >= 128) return false
    const stack = [...(projectedNode(doc, id)?.children ?? [])]
    while (stack.length) {
      if (++visited > 512) return false
      const childId = stack.pop()!
      const child = projectedNode(doc, childId)
      if (!child || child.repeat !== undefined) return false
      for (const grand of child.children) stack.push(grand)
    }
  }
  return true
}
export type SpatialPivotPlane = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]]
type SpatialPatch = Pick<DesignNode, 'visible' | 'transform' | 'vectorGeometry'> &
  { hideFills?: boolean; hideStrokes?: boolean; composed?: boolean; paintProjected?: boolean; pivotPlane?: SpatialPivotPlane; selectionCorners?: Point[]; extrusion?: boolean; viewportGeometry?: VectorGeometry }
const composedSpatialRoots = new WeakMap<DesignDocument, Set<string>>()
const spatialPivotPlanes = new WeakMap<DesignDocument, ReadonlyMap<string, SpatialPivotPlane>>()
const spatialSelections = new WeakMap<DesignDocument, ReadonlyMap<string, Point[]>>()
export function kernelSpatialPivotPlane(doc: DesignDocument, id: string): SpatialPivotPlane | undefined {
  kernelSpatialDocument(doc)
  return spatialPivotPlanes.get(doc)?.get(id)
}
export function kernelSpatialSelectionCorners(doc: DesignDocument, id: string): Point[] | undefined {
  kernelSpatialDocument(doc)
  return spatialSelections.get(doc)?.get(id)
}
function spatialRootsMeet(doc: DesignDocument, selected: readonly string[], roots: ReadonlySet<string>) {
  const meets = (ids: Iterable<string>, targets: ReadonlySet<string>) => {
    const pending = [...ids]
    const seen = new Set<string>()
    while (pending.length) {
      const id = pending.pop()!
      if (targets.has(id)) return true
      if (seen.has(id)) continue
      seen.add(id)
      for (const child of projectedNode(doc, id)?.children || []) pending.push(child)
    }
    return false
  }
  return meets(selected, roots) || meets(roots, new Set(selected))
}
export function requiresSpatialRaster(doc: DesignDocument, selected: readonly string[] = []) {
  kernelSpatialDocument(doc)
  const roots = composedSpatialRoots.get(doc)
  if (!roots?.size) return false
  if (!selected.length) return true
  return spatialRootsMeet(doc, selected, roots)
}
/** Export-target scope: an empty target contains no nodes, never the whole document.
 * Callers with only a page or slice bound pass the exact nodes in that target. */
export function targetRequiresSpatialRaster(doc: DesignDocument, selected: readonly string[]) {
  if (!selected.length) return false
  return requiresSpatialRaster(doc, selected)
}
export function kernelSpatialRasterDocument(doc: DesignDocument, selected: readonly string[], refineInsetStroke: boolean) {
  const engine = layoutEngine as unknown as SpatialExportEngine | undefined
  if (ready && engine && typeof engine.spatial_export_document_with_fonts_json === 'function') {
    ensureLayoutFonts(doc.fonts)
    const result = parseDocumentJson(engine.spatial_export_document_with_fonts_json(
      serializeDocumentJson(doc), JSON.stringify(selected), refineInsetStroke,
    )) as { document: DesignDocument; outlines: Record<string, SpatialPatch> }
    return { document: result.document, geometry: applySpatialPatches(doc, result.outlines) }
  }
  const result = parseDocumentJson(spatial_export_document_json(serializeDocumentJson(doc), JSON.stringify(selected), refineInsetStroke)) as
    { document: DesignDocument; outlines: Record<string, SpatialPatch> }
  return { document: result.document, geometry: applySpatialPatches(doc, result.outlines) }
}
type SpatialExportEngine = {
  spatial_export_document_with_fonts_json?: (json: string, selection: string, refine: boolean) => string
  spatial_projections_with_fonts_json?: (json: string, allowFlat: boolean) => string
}
/** Documents whose spatial subtree contains text need resident fonts before a
 * projection; every other spatial document keeps the fontless fast path. */
const spatialTextDocuments = new WeakMap<DesignDocument, boolean>()
function spatialDocumentHasText(doc: DesignDocument) {
  const cached = spatialTextDocuments.get(doc)
  if (cached !== undefined) return cached
  let found = false
  const allNodes = documentNodeValues(doc)
  const stack = allNodes.filter(n => n.spatial).flatMap(n => n.children)
  const seen = new Set<string>()
  while (stack.length && !found) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const node = projectedNode(doc, id)
    if (!node) continue
    if (node.kind === 'text') { found = true; break }
    for (const child of node.children) stack.push(child)
  }
  if (!found) found = allNodes.some(n => n.kind === 'text' && n.spatial !== undefined)
  spatialTextDocuments.set(doc, found)
  return found
}

function isChildOrderPermutation(before: readonly string[], after: readonly string[]): boolean {
  if (before === after) return true
  if (before.length !== after.length) return false
  const remaining = new Set(before)
  if (remaining.size !== before.length) return false
  for (let i = 0; i < after.length; i++) {
    if (!remaining.delete(after[i])) return false
  }
  return remaining.size === 0
}
function sameOwnFieldsExcept(a: object, b: object, except: string): boolean {
  const keysA = Object.keys(a), keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]
    if (!Object.hasOwn(b, key)) return false
    if (key !== except && !Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false
  }
  return true
}
export function kernelSpatialDocument(doc: DesignDocument): DesignDocument {
  if (doc.schemaVersion < 24 || !ready) return doc
  const cached = spatialViews.get(doc)
  if (cached) return cached.view
  const expandedOrigin = repeatExpandedOrigin(doc)
  if (expandedOrigin) {
    const originView = kernelSpatialDocument(expandedOrigin)
    if (originView === expandedOrigin && spatialViews.get(expandedOrigin)?.flatPoseBytes !== undefined) {
      spatialViews.set(doc, { view: doc })
      return doc
    }
  }
  const plainJson = !('toJSON' in Object.prototype || 'toJSON' in Array.prototype) &&
    Object.getPrototypeOf(Array.prototype) === Object.prototype
  const paperOrigin = plainJson ? paperPageProjection(doc) : undefined
  if (paperOrigin) {
    const originView = kernelSpatialDocument(paperOrigin.source)
    const originCached = spatialViews.get(paperOrigin.source)
    if (originView === paperOrigin.source && originCached?.flatPoseBytes !== undefined) {
      const remaining = originCached.flatPoseBytes - 32 * doc.pages.length
      if (remaining >= 0) {
        spatialViews.set(doc, { view: doc, flatPoseBytes: remaining, hasRepeats: originCached.hasRepeats })
        return doc
      }
    }
  }
  // Both Editor and displayed poses can descend from the same immutable
  // source. Never infer a transform-only change from IDs or a structural diff.
  const source = plainJson ? poseOrigin(doc) : undefined
  if (source && !spatialViews.has(source.document) && immutableDocument(source.document)) {
    kernelSpatialDocument(source.document)
  }
  const sourceView = source ? spatialViews.get(source.document) : undefined
  const available = sourceView?.flatPoseBytes
  if (source && available !== undefined && (!sourceView?.hasRepeats || repeatDisjoint(source.document, Object.keys(source.transforms)))) {
    const matrices = Object.values(source.transforms)
    // Charge the whole new field, even when replacing a larger one. Six
    // finite JSON numbers (at most 25 ASCII bytes each) plus the field name,
    // brackets and separators fit in 256 bytes. Near the limit use Rust's
    // exact byte check. The editor's determinant bound is stricter than Rust's.
    const remaining = available - 256 * matrices.length
    if (remaining >= 0 && matrices.length > 0 && matrices.every(validNodeTransform)) {
      spatialViews.set(doc, { view: doc, flatPoseBytes: remaining, hasRepeats: sourceView?.hasRepeats })
      return doc
    }
  }
  if (plainJson && immutableDocument(doc)) {
    const certificate = committedFlatEdit(doc)
    const flatBase = certificate && spatialViews.get(certificate.before)
    if (certificate && flatBase && flatBase.view === certificate.before && !flatBase.hasRepeats &&
        flatBase.flatPoseBytes !== undefined && flatBase.flatPoseBytes >= certificate.charge) {
      spatialViews.set(doc, {view: doc, flatPoseBytes: flatBase.flatPoseBytes - certificate.charge, hasRepeats: false})
      return doc
    }
    const transition = documentTransition(doc)
    if (transition && immutableDocument(transition.before) && !spatialViews.has(transition.before)) {
      let cur: DesignDocument | undefined = transition.before
      for (let hop = 0; hop < 4 && cur; hop++) {
        if (spatialViews.has(cur)) { kernelSpatialDocument(transition.before); break }
        const po = poseOrigin(cur)
        if (po && spatialViews.has(po.document)) { kernelSpatialDocument(transition.before); break }
        const tr = documentTransition(cur)
        cur = tr && immutableDocument(tr.before) ? tr.before : undefined
      }
    }
    const baseView = transition && immutableDocument(transition.before)
      ? spatialViews.get(transition.before)
      : undefined
    const baseBytes = baseView?.flatPoseBytes
    if (transition && baseBytes !== undefined && !baseView?.hasRepeats && transition.structural) {
      const preview = flatPreviewProbe(transition.before, doc, baseBytes)
      if (preview && spatial_projections_json(preview.wire, false) === '{}') {
        spatialViews.set(doc, { view: doc, flatPoseBytes: preview.remaining, hasRepeats: false })
        return doc
      }
      // Reuse an empty projection only for a standalone flat shape. An
      // insertion additionally needs the native history commit and byte
      // headroom. Deletions conservatively return no credit.
      const growth = committedPageGrowth(transition.before, doc)
      const removed = growth === undefined && independentPageRemoval(transition.before, doc)
      const inserted = growth !== undefined && growth <= baseBytes && independentPageRemoval(doc, transition.before)
      if (removed || inserted) {
        spatialViews.set(doc, { view: doc, flatPoseBytes: baseBytes - (growth ?? 0), hasRepeats: false })
        return doc
      }
    }
    if (transition && baseBytes !== undefined && !transition.references) {
      const ids = documentTransitionNodeIds(transition.before, doc)
      if (ids && ids.size <= 262144 && (!baseView?.hasRepeats || (repeatDisjoint(transition.before, ids) && repeatDisjoint(doc, ids)))) {
        if (!transition.structural && transition.before.pages === doc.pages &&
            sameOwnFieldsExcept(transition.before, doc, 'nodes') && ids.size > 0) {
          let transformOnly = true
          let derivedGeometryOnly = true
          let flatOnly = true
          for (const id of ids) {
            const old = projectedNode(transition.before, id), next = projectedNode(doc, id)
            if (!old || !next || !validNodeTransform(next.transform) || next.spatial !== undefined || next.repeat !== undefined) {
              transformOnly = false
              derivedGeometryOnly = false
              flatOnly = false
              break
            }
            if (old.spatial !== undefined || old.repeat !== undefined) flatOnly = false
            if (!sameOwnFieldsExcept(old, next, 'transform')) {
              transformOnly = false
              if (!Number.isFinite(next.width) || next.width <= 0 || next.width > 1e7 ||
                  !Number.isFinite(next.height) || next.height <= 0 || next.height > 1e7) {
                derivedGeometryOnly = false
                continue
              }
              if (derivedGeometryOnly) {
                const oldKeys = Object.keys(old) as (keyof DesignNode)[]
                const nextKeys = Object.keys(next) as (keyof DesignNode)[]
                const allowedKeys = new Set<string>(['transform', 'derivedPath', 'vectorGeometry', 'width', 'height', 'constraints', 'sizing'])
                for (const k of oldKeys) {
                  if (!allowedKeys.has(k) && (!Object.hasOwn(next, k) || !Object.is(old[k], next[k]))) {
                    derivedGeometryOnly = false
                    break
                  }
                }
                if (derivedGeometryOnly) {
                  for (const k of nextKeys) {
                    if (!allowedKeys.has(k) && (!Object.hasOwn(old, k) || !Object.is(old[k], next[k]))) {
                      derivedGeometryOnly = false
                      break
                    }
                  }
                }
              }
            }
          }
          if (transformOnly) {
            const remaining = baseBytes - 256 * ids.size
            if (remaining >= 0) {
              spatialViews.set(doc, { view: doc, flatPoseBytes: remaining, hasRepeats: baseView?.hasRepeats })
              return doc
            }
          } else if (derivedGeometryOnly) {
            let addedBytes = 0
            for (const id of ids) addedBytes += JSON.stringify(projectedNode(doc, id)).length * 3 + 256
            const remaining = baseBytes - addedBytes
            if (remaining >= 0) {
              spatialViews.set(doc, { view: doc, flatPoseBytes: remaining, hasRepeats: baseView?.hasRepeats })
              return doc
            }
          } else if (flatOnly) {
            // A flat document has no spatial projection to rebuild when only
            // authored properties (such as export settings) change. Reuse the
            // flat view and charge the changed records against the document
            // byte budget instead of re-serializing and projecting the whole
            // document on every inspector edit.
            let addedBytes = 0
            for (const id of ids) addedBytes += JSON.stringify(projectedNode(doc, id)).length * 3 + 256
            const remaining = baseBytes - addedBytes
            if (remaining >= 0) {
              spatialViews.set(doc, { view: doc, flatPoseBytes: remaining, hasRepeats: baseView?.hasRepeats })
              return doc
            }
          }
        } else if (ids.size <= 16) {
          const rootKeys = Object.keys(transition.before) as (keyof DesignDocument)[]
          const sameNonGraphRoots = rootKeys.length === Object.keys(doc).length &&
            rootKeys.every(k => k === 'nodes' || k === 'pages' ||
              (Object.hasOwn(doc, k) && Object.is(transition.before[k], doc[k])))
          const pagesPermuted = sameNonGraphRoots && (transition.before.pages === doc.pages ||
            (transition.before.pages.length === doc.pages.length &&
              transition.before.pages.every((page, i) => {
                const nextPage = doc.pages[i]
                return page === nextPage || (sameOwnFieldsExcept(page, nextPage, 'children') &&
                  isChildOrderPermutation(page.children, nextPage.children))
              })))
          if (pagesPermuted) {
            let childrenPermutedOnly = true
            for (const id of ids) {
              const old = projectedNode(transition.before, id), next = projectedNode(doc, id)
              if (!old || !next || !sameOwnFieldsExcept(old, next, 'children') ||
                  !isChildOrderPermutation(old.children, next.children)) {
                childrenPermutedOnly = false
                break
              }
            }
            if (childrenPermutedOnly) {
              spatialViews.set(doc, { view: doc, flatPoseBytes: baseBytes, hasRepeats: baseView?.hasRepeats })
              return doc
            }
          }
        }
      }
    }
  }
  const allowFlat = plainJson && immutableDocument(doc)
  // An already-admitted, frozen document whose exact serialized bytes were
  // validated by Rust/TS admission and which has zero 3D spatial nodes produces
  // an identical flat spatial view without re-serializing or re-parsing 40MB+
  // in WASM on cold open or paper projection.
  const certifiedJson = allowFlat
    ? (layoutWire.get(doc) ?? certifiedPreparedJson.get(doc)?.())
    : undefined
  if (certifiedJson !== undefined) {
    let hasSpatial = false
    let hasRepeats = false
    for (const n of documentNodeValues(doc)) {
      if (n.spatial !== undefined) { hasSpatial = true; break }
      if (n.repeat !== undefined) hasRepeats = true
    }
    if (!hasSpatial) {
      const remaining = documentCapacity().documentBytes - utf8Bytes(certifiedJson)
      if (remaining >= 0) {
        spatialViews.set(doc, { view: doc, flatPoseBytes: remaining, hasRepeats })
        return doc
      }
    }
  }
  const withFonts = !!layoutEngine && spatialDocumentHasText(doc)
  const docJson = certifiedJson ?? serializeDocumentJson(doc)
  let patches: number | Record<string, SpatialPatch>
  if (withFonts) {
    ensureLayoutFonts(doc.fonts)
    const engine = layoutEngine as unknown as SpatialExportEngine
    patches = JSON.parse(engine.spatial_projections_with_fonts_json!(docJson, allowFlat)) as
      number | Record<string, SpatialPatch>
  } else {
    patches = JSON.parse(spatial_projections_json(docJson, allowFlat)) as
      number | Record<string, SpatialPatch>
  }
  if (typeof patches === 'number') {
    spatialViews.set(doc, { view: doc, flatPoseBytes: Math.abs(patches), hasRepeats: patches < 0 })
    return doc
  }
  const view = applySpatialPatches(doc, patches)
  const composed = new Set<string>(), pivots = new Map<string, SpatialPivotPlane>()
  const selections = new Map<string, Point[]>()
  for (const [id, patch] of Object.entries(patches)) {
    if (patch.composed || patch.paintProjected || patch.extrusion) composed.add(id)
    if (patch.pivotPlane) pivots.set(id, patch.pivotPlane)
    if (patch.selectionCorners?.length === 4 && patch.selectionCorners.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) {
      selections.set(id, patch.selectionCorners)
    }
  }
  composedSpatialRoots.set(doc, composed)
  if (pivots.size) spatialPivotPlanes.set(doc, pivots)
  if (selections.size) spatialSelections.set(doc, selections)
  const projected = { view }
  spatialViews.set(doc, projected)
  spatialViews.set(view, projected)
  return view
}
function applySpatialPatches(doc: DesignDocument, patches: Record<string, SpatialPatch>): DesignDocument {
  const ids = Object.keys(patches)
  if (!ids.length) return doc
  const updates: [string, DesignNode][] = []
  for (const id of ids) {
    const { visible, transform, vectorGeometry: renderedGeometry, viewportGeometry, hideFills, hideStrokes } = patches[id]
    const vectorGeometry = viewportGeometry ?? renderedGeometry
    const original = projectedNode(doc, id)
    const next: DesignNode = { ...original, visible, transform }
    if (hideFills) next.fills = original.fills.map(paint => ({ ...paint, visible: false }))
    if (hideStrokes) next.strokes = []
    delete next.spatial
    if (vectorGeometry) {
      if (original.kind === 'frame' && !original.children.length) next.clip = false
      next.kind = 'vector'
      delete next.network
      next.vectorGeometry = vectorGeometry
    }
    updates.push([id, next])
  }
  const patchedIds = new Set(ids)
  for (const node of documentNodeValues(doc)) {
    if (node.spatial && !patchedIds.has(node.id)) {
      const stripped: DesignNode = { ...node }
      delete stripped.spatial
      updates.push([node.id, stripped])
    }
  }
  return patchProjectedRows(doc, updates)
}
export function kernelGeometryNetwork(geometry: NonNullable<DesignNode['vectorGeometry']>) {
  if(!ready)throw Error('矢量内核尚未就绪')
  return JSON.parse(vector_geometry_network_json(JSON.stringify(geometry))) as import('../model').Network
}
export function kernelScaleGeometry(geometry: NonNullable<DesignNode['vectorGeometry']>, sx:number, sy:number) {
  if(!ready)throw Error('矢量内核尚未就绪')
  return JSON.parse(vector_geometry_scale_json(JSON.stringify(geometry),sx,sy)) as NonNullable<DesignNode['vectorGeometry']>
}
const initialization = new InitializationGate()
const cache = new WeakMap<DesignNode, string>()
const textPathJsonCache = new WeakMap<DesignNode, string>()
const boundsCache = new WeakMap<DesignNode, { key: string; value: Bounds | null }>()
const textInkBoundsCache = new WeakMap<DesignNode, { key: string; epoch: object; value: Bounds | null }>()
const textVerticalCache = new WeakMap<DesignNode, { epoch: object; fonts: DesignDocument['fonts']; engine: VectorEngine; json: string | null }>()
const strokeContoursCache = new WeakMap<DesignNode, string>()
const geometryCache = new WeakMap<DesignNode, string>()
const svgCache = new WeakMap<DesignNode, { fill: string; stroke: string; layers?: { fill: string; stroke: string; color: string; opacity: number }[] }>()
/** JSON already handed to the layout kernel for this exact object. Admission
 * reuses it instead of stringifying the imported graph a second time. */
const layoutWire = new WeakMap<DesignDocument, string>()
const certifiedPreparedJson = new WeakMap<DesignDocument, () => string | undefined>()
export function invalidateGeometry(n: DesignNode) {
  cache.delete(n)
  textPathJsonCache.delete(n)
  boundsCache.delete(n)
  textInkBoundsCache.delete(n)
  textVerticalCache.delete(n)
  strokeContoursCache.delete(n)
  geometryCache.delete(n)
  svgCache.delete(n)
}
let layoutEngine: VectorEngine | undefined
// Exact published root + engine identity; undo/branch/font switches take the
// full path unless they still own the native receipt. Not document metadata.
let componentBase: {document:DesignDocument;head?:DesignDocument;engine:VectorEngine;receipt:number;pageScope?:string}|undefined
const RELEASED_LAYOUT_DOCUMENT = '{"schemaVersion":2,"rasterProfile":"analytic","id":"released-layout","name":"released","pages":[{"id":"released-page","name":"page","children":[],"background":"#ffffff"}],"nodes":{}}'
export function residentComponentDocumentId() {
  return componentBase?.document.id
}
/** Drop the main-thread component mirror, including after returning home. */
export function releaseResidentComponentBase() {
  cancelComponentWarmup()
  if (!componentBase) return
  const engine = componentBase.engine
  componentBase = undefined
  if (!ready || engine !== layoutEngine) return
  try { engine.load_document(RELEASED_LAYOUT_DOCUMENT) }
  catch { /* The next component document reinstalls the resident scene. */ }
}
function releaseForeignComponentBase(document: DesignDocument) {
  if (!componentBase || componentBase.engine !== layoutEngine) return
  if (componentBase.document === document || componentBase.head === document || componentBase.document.id === document.id) return
  cancelComponentWarmup()
  componentBase = undefined
  try { layoutEngine?.load_document(layoutWire.get(document) ?? serializeDocumentJson(document)) }
  catch { /* The next component document reinstalls the resident scene. */ }
}
let pendingComponentWarmup: {document:DesignDocument;cancel():void}|undefined
function cancelComponentWarmup(){
  pendingComponentWarmup?.cancel()
  pendingComponentWarmup=undefined
}
/** Bounded identity walk over witnessed immutable transitions. `previous`
 * must descend from, or precede, the exact resident snapshot; document IDs and
 * caller node lists never establish this. The patch itself is still the
 * complete diff from the resident model and the native receipt fences it. */
const RESIDENT_LINEAGE_HOPS = 32
function residentLineage(base: {document:DesignDocument;head?:DesignDocument}, previous: DesignDocument): boolean {
  const reaches = (from: DesignDocument, target: DesignDocument) => {
    let cursor: DesignDocument | undefined = from
    for (let hop = 0; cursor && hop < RESIDENT_LINEAGE_HOPS; hop++) {
      cursor = documentTransition(cursor)?.before
      if (cursor === target) return true
    }
    return false
  }
  return reaches(previous, base.document) || (!!base.head && base.head !== base.document && reaches(previous, base.head)) ||
    reaches(base.document, previous) || (!!base.head && base.head !== base.document && reaches(base.head, previous))
}
/** Sharing/history may return an equal immutable root with restored identities.
 * Only complete equality renews the already native-acknowledged result. */
export function renewComponentResolution(document:DesignDocument){
  if(!componentBase||componentBase.engine!==layoutEngine||componentBase.document.id!==document.id)return
  const checkEqual=(target:DesignDocument)=>{
    if(target===document)return true
    const targetKeys=Object.keys(target) as (keyof DesignDocument)[]
    if(targetKeys.length!==Object.keys(document).length)return false
    for(const key of targetKeys){
      if(key==='nodes')continue
      if(!Object.hasOwn(document,key)||!equalValue(target[key],document[key]))return false
    }
    if(tableIdentity(target)===tableIdentity(document))return true
    const ids=documentTransitionNodeIds(target,document) ?? documentTransitionNodeIds(document,target) ?? projectedChanges(target,document)
    if(ids){
      for(const id of ids)if(!equalValue(projectedNode(document,id),projectedNode(target,id)))return false
      return true
    }
    // Check shared immediate transition predecessor (e.g. mutable layout result
    // vs frozen immutable capture produced from the same source snapshot).
    const tTrans=documentTransition(target), dTrans=documentTransition(document)
    if(tTrans&&dTrans&&tTrans.before===dTrans.before){
      const tIds=documentTransitionNodeIds(tTrans.before,target)
      const dIds=documentTransitionNodeIds(dTrans.before,document)
      if(tIds&&dIds){
        for(const id of tIds)if(!equalValue(projectedNode(document,id),projectedNode(target,id)))return false
        for(const id of dIds)if(!equalValue(projectedNode(document,id),projectedNode(target,id)))return false
        return true
      }
    }
    return equalValue(target.nodes,document.nodes)
  }
  if(checkEqual(componentBase.document)){
    componentBase={...componentBase,document,head:componentBase.head===componentBase.document?document:componentBase.head}
  }else if(componentBase.head&&checkEqual(componentBase.head)){
    componentBase={...componentBase,head:document}
  }
}
export function createDocumentHistory(document: DesignDocument) {
  if (!ready) throw new Error('编辑内核尚未就绪')
  return new DocumentHistory(serializeDocumentJson(document))
}
let loadedFonts: DesignDocument['fonts']
/** Install the document's font set before a text-aware kernel entry point.
 * `loadedFonts` is the module's only witness of what the resident engine holds. */
function ensureLayoutFonts(fonts: DesignDocument['fonts'] | undefined) {
  if (!layoutEngine || loadedFonts === fonts) return
  layoutEngine.load_document_fonts(JSON.stringify(fonts || {}))
  geometryEpoch = {}
  loadedFonts = fonts
}
/** The native CPU kernel owns raster dimensions and document-to-pixel mapping. */
export function kernelExportPlan(bounds: Bounds, scale: number) {
  if (!ready) throw new Error('导出内核尚未就绪')
  return JSON.parse(export_region_plan_json(JSON.stringify(bounds), scale)) as {
    width: number
    height: number
    view: { x: number; y: number; zoom: number }
  }
}
const CSS_COLOR4_RUN_RE = /^color\(\s*(?:display-p3|srgb)\b/i
function sanitizeRunColorsForLayout(n: DesignNode): { node: DesignNode; restore: Map<string, string> | null } {
  if (!n.textRuns?.some(r => r.color && CSS_COLOR4_RUN_RE.test(r.color.trim()))) {
    return { node: n, restore: null }
  }
  const restore = new Map<string, string>()
  let nextIdx = 1
  const textRuns = n.textRuns.map(r => {
    if (!r.color || !CSS_COLOR4_RUN_RE.test(r.color.trim())) return r
    const token = `#${(nextIdx++).toString(16).padStart(6, '0')}`
    restore.set(token, r.color)
    return { ...r, color: token }
  })
  return { node: { ...n, textRuns }, restore }
}
export function kernelTextLayout(n: DesignNode, editing = false) {
  if (!ready || !layoutEngine) throw new Error('文字内核尚未就绪')
  const { node: layoutNode, restore } = sanitizeRunColorsForLayout(n)
  const wire = JSON.stringify(layoutNode)
  const parsed = JSON.parse(editing ? layoutEngine.editing_text_layout(wire) : layoutEngine.text_layout(wire)) as {
    spans: { path: string; color?: string; link?: string }[]
    bounds: Bounds | null
    width: number
    height: number
    lines: { start: number; end: number; width: number; y: number; height: number; inlineStart?: number; baselineOffset?: number }[]
    glyphs: { pathTransform?:Matrix; size:number; cluster: number; clusterEnd: number; x: number; y: number; advance: number; rtl?: boolean }[]
    listMarkers?: { start: number; text: string; x: number; y: number }[]
  }
  if (restore) {
    for (const span of parsed.spans) {
      if (span.color) {
        const original = restore.get(span.color.toLowerCase())
        if (original) span.color = original
      }
    }
  }
  return parsed
}
/** UTF-16 caret offset nearest to a node-local point in the active text layout. */
export function kernelTextCaretOffset(n: DesignNode, point: Point): number | null {
  if (!ready || !layoutEngine) return null
  try {
    return layoutEngine.hit_caret(JSON.stringify(n), point.x, point.y)
  } catch {
    return null
  }
}

export type TextVerticalMeasurement = { capY: number | null; baselineY: number }

/** Only measure with the same document fonts as the displayed geometry. */
export function kernelTextVerticalMeasurement(n: DesignNode, fonts: DesignDocument['fonts']) {
  if (!ready || !layoutEngine || loadedFonts !== fonts) return null
  const engine = layoutEngine, cacheable = immutableDocument(n)
  const cached = cacheable ? textVerticalCache.get(n) : undefined
  if (cached?.epoch === geometryEpoch && cached.fonts === fonts && cached.engine === engine)
    return cached.json === null ? null : JSON.parse(cached.json) as TextVerticalMeasurement
  try {
    const json = engine.text_vertical_measurement(JSON.stringify(n))
    if (cacheable) textVerticalCache.set(n, { epoch: geometryEpoch, fonts, engine, json })
    return JSON.parse(json) as TextVerticalMeasurement
  } catch {
    if (cacheable) textVerticalCache.set(n, { epoch: geometryEpoch, fonts, engine, json: null })
    return null
  }
}
export function kernelSvgPaths(n: DesignNode) {
  if (!ready || !layoutEngine) return null
  let paths = svgCache.get(n)
  if (!paths) {
    const { node: geomNode } = sanitizeRunColorsForLayout(n)
    paths = JSON.parse(layoutEngine.svg_paths(JSON.stringify(geomNode))) as {
      fill: string
      stroke: string
      layers?: { fill: string; stroke: string; color: string; opacity: number }[]
    }
    svgCache.set(n, paths)
  }
  return paths
}
/** The export entry points install their document for one call. Put the resident
 * scene back so an export copy does not stay in the main-thread engine, with the
 * fonts the module tracked before it: install_document rebuilds named fonts from
 * its document, so the engine and loadedFonts have to move together. */
function restoreResidentLayoutScene(
  fonts: DesignDocument['fonts'],
  resident = componentBase && componentBase.engine === layoutEngine ? componentBase.document : undefined,
) {
  try {
    layoutEngine?.load_document(resident ? layoutWire.get(resident) ?? serializeDocumentJson(resident) : RELEASED_LAYOUT_DOCUMENT)
    if (resident?.fonts !== fonts && fonts) layoutEngine?.load_document_fonts(JSON.stringify(fonts))
    loadedFonts = fonts
  } catch {
    // Nothing may patch a scene that is no longer installed. The export result
    // is already computed; the next layout call installs its own document and fonts.
    componentBase = undefined
    loadedFonts = undefined
  }
  geometryEpoch = {}
}
/** Resolve one export snapshot for its target page without replacing the
 * main-thread resident layout scene, fonts or component receipt. Export clones
 * must never become the live editor's layout state. */
export function kernelExportLayout(input: DesignDocument, activePage?: string): DesignDocument {
  if (!ready || !layoutEngine)
    return kernelLayout(input, immutableDocument(input) ? input : undefined, false, false, activePage)
  const engine = layoutEngine
  const savedBase = componentBase
  const resident = savedBase && savedBase.engine === engine ? savedBase.document : undefined
  const fonts = loadedFonts
  try {
    return kernelLayout(input, immutableDocument(input) ? input : undefined, false, false, activePage)
  } finally {
    if (layoutEngine === engine && (componentBase !== savedBase || loadedFonts !== fonts)) {
      componentBase = undefined
      restoreResidentLayoutScene(fonts, resident)
    }
  }
}
/** True-vector single-page PDF through the shared layout engine, whose
 * resident fonts also shape the exported text outlines. The caller prepares
 * the document exactly like the PNG path (kernelLayout, selection
 * isolation); width/height become MediaBox points and RenderOptions.view is
 * ignored, so the caller must re-root content at the target origin. */
export function kernelPdfVector(
  document: DesignDocument,
  pageId: string,
  width: number,
  height: number,
  transparent: boolean,
): Uint8Array<ArrayBuffer> {
  if (!ready || !layoutEngine) throw new Error('导出内核尚未就绪')
  // The main-thread engine only serves stateless JSON entry points; loading
  // the export document just installs its scene/fonts for this one call.
  // install_document rebuilds named fonts from the document, so keep the
  // module's loadedFonts tracking in step for later kernelLayout calls.
  const trackedFonts = loadedFonts
  if (loadedFonts !== document.fonts) {
    layoutEngine.load_document_fonts(JSON.stringify(document.fonts || {}))
    geometryEpoch = {}
    loadedFonts = document.fonts
  }
  layoutEngine.load_document(serializeDocumentJson(document))
  geometryEpoch = {}
  try {
    return layoutEngine.export_pdf_vector(
      JSON.stringify({
        pageId,
        width: Math.max(1, Math.ceil(width)),
        height: Math.max(1, Math.ceil(height)),
        pdfMediaWidth: width,
        pdfMediaHeight: height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent,
        grid: false,
      }),
    ) as Uint8Array<ArrayBuffer>
  } finally { restoreResidentLayoutScene(trackedFonts) }
}
export interface KernelPdfBookPageSpec {
  pageId: string
  nodeIds?: string[]
  originX?: number
  originY?: number
  width: number
  height: number
  background?: string | null
  rasterPngDataUri?: string | null
  worldToPage?: Matrix
  title?: string | null
  comments?: readonly { text: string; author?: string }[]
}
export function kernelPdfVectorPages(
  document: DesignDocument,
  pages: readonly KernelPdfBookPageSpec[],
): Uint8Array<ArrayBuffer> {
  return kernelPdfVectorPageSets(document, [pages])[0]
}
export function kernelPdfVectorPageSets(
  document: DesignDocument,
  sets: readonly (readonly KernelPdfBookPageSpec[])[],
  onPageSet?: (bytes: Uint8Array) => void,
): Uint8Array<ArrayBuffer>[] {
  if (!ready || !layoutEngine) throw new Error('导出内核尚未就绪')
  const engine = layoutEngine
  const trackedFonts = loadedFonts
  try {
    if (loadedFonts !== document.fonts) {
      engine.load_document_fonts(JSON.stringify(document.fonts || {}))
      loadedFonts = document.fonts
    }
    engine.load_document(serializeDocumentJson(document))
    geometryEpoch = {}
    return sets.map(pages => {
      // wasm-bindgen `.slice()` allocates a fresh ArrayBuffer-backed copy.
      const bytes = engine.export_pdf_vector_pages(JSON.stringify(pages)) as Uint8Array<ArrayBuffer>
      onPageSet?.(bytes)
      return bytes
    })
  } finally { restoreResidentLayoutScene(trackedFonts) }
}
/** Measure short export labels without replacing the current canvas font. */
export function withIsolatedTextMetrics(bytes: Uint8Array, measure: (advance: (label: DesignNode) => number) => void) {
  const engine = new VectorEngine()
  try {
    engine.load_font(bytes)
    measure(label => JSON.parse(engine.text_layout(JSON.stringify(label))).width)
  } finally {
    engine.free()
  }
}

/** Small isolated CPU raster used by the bounded local Sketch raster bridge. */
export function kernelSmallLocalRasterPng(doc: DesignDocument, width: number, height: number, zoom: number, maxSide = 256): Uint8Array {
  if (!ready || width < 1 || height < 1 || width > maxSide || height > maxSide) throw new Error('Unsupported local raster size')
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_png(JSON.stringify({ pageId: doc.pages[0].id, width, height, view: { x: 0, y: 0, zoom }, transparent: true, grid: false, rasterProfile: 'analytic' }))
  } finally { engine.free() }
}
/** Bounded synchronous PNG raster for composed Sketch selections (#6077).
 * Uses the shared layout engine so document text, images, gradients and
 * effects render with the resident fonts, then restores the resident scene. */
export function kernelLocalSketchPng(
  document: DesignDocument,
  pageId: string,
  width: number,
  height: number,
  zoom: number,
  maxSide: number,
  maxPixels: number,
): Uint8Array {
  if (!ready || !layoutEngine || width < 1 || height < 1 || width > maxSide || height > maxSide || width * height > maxPixels)
    throw new Error('Unsupported local raster size')
  const engine = layoutEngine
  const trackedFonts = loadedFonts
  if (loadedFonts !== document.fonts) {
    engine.load_document_fonts(JSON.stringify(document.fonts || {}))
    geometryEpoch = {}
    loadedFonts = document.fonts
  }
  engine.load_document(serializeDocumentJson(document))
  geometryEpoch = {}
  try {
    return engine.render_png(JSON.stringify({
      pageId,
      width,
      height,
      view: { x: 0, y: 0, zoom },
      transparent: true,
      grid: false,
      rasterProfile: 'analytic',
    })) as Uint8Array
  } finally { restoreResidentLayoutScene(trackedFonts) }
}
export function kernelTranscodeExportPng(
  png: Uint8Array,
  format: string,
  scale: number,
): Uint8Array<ArrayBuffer> {
  if (!ready) throw new Error('导出内核尚未就绪')
  return transcode_export_png(png, format, scale) as Uint8Array<ArrayBuffer>
}
export function kernelTranscodeExportPngWithQuality(
  png: Uint8Array,
  format: string,
  scale: number,
  quality: number,
): Uint8Array<ArrayBuffer> {
  if (!ready) throw new Error('导出内核尚未就绪')
  const normalized = Math.round(quality)
  if (!Number.isFinite(quality) || normalized < 1 || normalized > 100) {
    throw new Error('Export quality must be between 1 and 100')
  }
  return transcode_export_png_with_quality(png, format, scale, normalized) as Uint8Array<ArrayBuffer>
}
function exportMatte(value: readonly [number, number, number]) {
  if (!Array.isArray(value) || value.length !== 3 ||
      !Number.isFinite(value[0]) || !Number.isFinite(value[1]) || !Number.isFinite(value[2])) {
    throw Object.assign(new RangeError('Expected three finite export matte channels'), { code: 'INVALID_EXPORT_MATTE' })
  }
  const channel = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return [channel(value[0]),channel(value[1]),channel(value[2])] as const
}
export function kernelTranscodeExportPngWithOptions(
  png: Uint8Array,
  format: string,
  scale: number,
  quality: number,
  matte: readonly [number, number, number],
): Uint8Array<ArrayBuffer> {
  if (!ready) throw new Error('导出内核尚未就绪')
  const normalized = Math.round(quality)
  if (!Number.isFinite(quality) || normalized < 1 || normalized > 100) {
    throw new Error('Export quality must be between 1 and 100')
  }
  const [r, g, b] = exportMatte(matte)
  return transcode_export_png_with_options(png, format, scale, normalized, r, g, b) as Uint8Array<ArrayBuffer>
}
export type FullTranscodeOptions = {
  quality?: number
  matte?: readonly [number, number, number]
  saveForWeb?: boolean
  interlacePng?: boolean
  progressiveJpeg?: boolean
}
export function kernelTranscodeExportPngFull(
  png: Uint8Array,
  format: string,
  scale: number,
  options: FullTranscodeOptions,
): Uint8Array<ArrayBuffer> {
  if (!ready) throw new Error('导出内核尚未就绪')
  const payload: Record<string, unknown> = {
    saveForWeb: !!options.saveForWeb,
    interlacePng: !!options.interlacePng,
    progressiveJpeg: !!options.progressiveJpeg,
  }
  if (options.quality !== undefined) {
    const normalized = Math.round(options.quality)
    if (!Number.isFinite(options.quality) || normalized < 1 || normalized > 100) {
      throw new Error('Export quality must be between 1 and 100')
    }
    payload.quality = normalized
  }
  if (options.matte !== undefined) {
    payload.matte = exportMatte(options.matte)
  }
  return transcode_export_png_full(png, format, scale, JSON.stringify(payload)) as Uint8Array<ArrayBuffer>
}
export function initializePicking(resources?: { wasm: Uint8Array; font: Uint8Array }) {
  // Explicit resources stay on one atomic gate: the caller handed over both
  // byte sources, so readiness still waits for the installed engine exactly
  // as before (desktop/test resource injection).
  if (resources) {
    rememberInjectedKernelFont(resources.font)
    return ensureKernelLayoutEngine(resources)
  }
  // The 17,772,300-byte bundled NotoSansSC.ttf is off the startup critical
  // path. Readiness publishes after the module commits; the layout font is
  // fetched only when a caller first needs the layout engine. Until then
  // every engine-dependent entry point keeps its fail-closed
  // "kernel not ready" semantics, so no call can shape text without the font.
  return initialization.run(async (lease) => {
    await initializeKernelModule()
    lease.assertCurrent()
    lease.commit(() => { ready = true })
  })
}
const layoutInitialization = new InitializationGate()
/** Synchronous publication check for callers that can avoid an await/microtask
 * when the layout engine is already installed. */
export function kernelLayoutReady() {
  return ready && layoutEngine !== undefined
}
/** First need, not startup: fetches the bounded bundled font, proves its
 * digest and installs the main-thread layout engine with it. Idempotent;
 * concurrent and later calls share one gate with the same timeout and
 * late-publication semantics as module initialization. The engine sees the
 * identical font bytes and call sequence as the previous eager startup, so
 * text measurement and layout results are bit-identical — only the timing of
 * the first `load_font` moves. */
export function ensureKernelLayoutEngine(resources?: { wasm: Uint8Array; font: Uint8Array }) {
  if (resources) rememberInjectedKernelFont(resources.font)
  return layoutInitialization.run(async (lease) => {
    const limit = 32 * 1024 * 1024
    if (resources?.font && resources.font.byteLength > limit) throw new Error('布局字体超过大小限制')
    // The font transfer is independent of WASM compilation. Keep both bounded
    // and gate publication exactly as before, without serializing cold startup.
    const fontBytes = await loadKernelResourcePair(
      () => initializeKernelModule(resources?.wasm),
      async () => resources?.font?.slice() || await readKernelAsset('/fonts/NotoSansSC.ttf', limit, lease.signal),
    )
    lease.assertCurrent()
    const wasmIdentity = kernelModuleResourceIdentity()
    // Do not hold an engine while awaiting an uninterruptible digest: a timed
    // out/late hash must not publish or retain a new layout/font environment.
    const fontSha256 = wasmIdentity ? await kernelResourceSha256(fontBytes) : undefined
    lease.assertCurrent()
    const engine = new VectorEngine()
    try {
      engine.load_font(fontBytes)
      lease.commit(() => {
        preparationResources = fontSha256 && wasmIdentity ? Object.freeze({
          wasmSha256: wasmIdentity.wasmSha256, fontSha256,
          bundled: wasmIdentity.bundled && resources === undefined,
        }) : undefined
        layoutEngine = engine
        ready = true
        geometryEpoch = {}
      })
    } catch (error) {
      engine.free()
      throw error
    }
  })
}
/** All file-opening paths share the same forward-only schema normalization. */
export function prepareDocumentForEditing(value: unknown, captureValidatedJson?: (json: string) => void): DesignDocument {
  return prepareAdmittedDocument(documentStage(DocumentStage.admission, () => admitDocumentSync(value)), captureValidatedJson)
}
/** Primitive source ownership avoids only the redundant JSON graph clone. */
export function prepareDocumentJsonForEditing(source: string, captureValidatedJson?: (json: string) => void, syntaxFailureAttempt?: object): DesignDocument {
  return prepareAdmittedDocument(admitDocumentJsonSync(source, syntaxFailureAttempt), captureValidatedJson)
}
export async function prepareFigForEditing(value: unknown, capture: (json: string) => void) {
  return prepareAdmittedDocument(await admitImportedFig(value), capture)
}
function prepareAdmittedDocument(original: DesignDocument, captureValidatedJson?: (json: string) => void): DesignDocument {
  let designSystem = original.designSystem
  const containers = designSystem?.sketchContainers
  const index = containers?.currentPageIndex
  if (designSystem && containers && typeof containers.sketchCurrentPageId !== 'string' &&
      typeof index === 'number' && Number.isSafeInteger(index) && original.pages[index]) {
    // Older saves only have an ordinal. Bind it to the original page before
    // an editor or automation can reorder the page list.
    designSystem = { ...designSystem, sketchContainers: { ...containers, sketchCurrentPageId: original.pages[index].id } }
  }
  const prepared = documentStage(DocumentStage.layout, () => kernelLayout({
    ...original,
    ...(designSystem ? { designSystem } : {}),
    schemaVersion: Math.max(2, original.schemaVersion) as DesignDocument['schemaVersion'],
    rasterProfile: original.rasterProfile || (original.colorManagement ? 'figma' : 'analytic'),
  }))
  let unchanged = false
  if (designSystem === original.designSystem &&
      Math.max(2, original.schemaVersion) === original.schemaVersion &&
      (original.rasterProfile || (original.colorManagement ? 'figma' : 'analytic')) === original.rasterProfile) {
    const admitted = admittedDocumentJson(original)
    const keys = Object.keys(prepared) as (keyof DesignDocument)[]
    if (admitted !== undefined && keys.length === Object.keys(original).length &&
        keys.every(key => Object.hasOwn(original, key) && Object.is(original[key], prepared[key]))) {
      layoutWire.set(prepared, admitted)
      unchanged = true
    }
  }
  // Reject an invalid derived offset before adopting a persisted/imported scene.
  // Otherwise the first synchronous bounds/selection query can tear down React.
  documentStage(DocumentStage.derivedValidation, () => {
    for(const n of documentNodeValues(prepared))if(n.pathOffset||n.vectorBrush)kernelBounds(n)
    // Only the original private snapshot has already passed TS admission.
    // The immutable-by-construction layout producer replaces every edited
    // row table; any new root identity still needs full derived admission.
    if (!unchanged) validateDocument(prepared)
    const layoutJson = layoutWire.get(prepared)
    const json = layoutJson ?? serializeDocumentJson(prepared)
    // `layout::changes` already capacity-checks, parses and validates this exact
    // wire before returning an empty patch set; re-parsing it here adds no proof.
    if (layoutJson === undefined) validateKernelDocument(json)
    captureValidatedJson?.(json)
  })
  return prepared
}
/** Restore the document-local font environment without repeating admission or layout. */
export function activateDocumentFonts(input: DesignDocument) {
  if (loadedFonts !== input.fonts) {
    if (!ready || !layoutEngine) throw new Error('字体内核尚未就绪')
    cancelComponentWarmup()
    layoutEngine.load_document_fonts(fontsWire(input.fonts))
    // The kernel stages font resources before replacing its environment;
    // failed loads keep both the old environment and this epoch intact.
    geometryEpoch = {}
    loadedFonts = input.fonts
    // Font identity is part of outline geometry, including unchanged text nodes.
    for (const n of documentNodeValues(input)) invalidateGeometry(n)
  }
}
function documentHasComponents(document: DesignDocument): boolean {
  if (document.designSystem || document.prototype) return true
  for (const n of documentNodeValues(document)) {
    if (n.booleanOperation || n.component || n.componentSet || n.instance || n.instanceOrigin ||
        Object.keys(n.variableModes || {}).length > 0) return true
  }
  return false
}
export function warmPreparedComponents(input: DesignDocument, currentJson: () => string | undefined, imported = false) {
  if (immutableDocument(input)) certifiedPreparedJson.set(input, currentJson)
  if (!ready || !layoutEngine || loadedFonts !== input.fonts) return
  if (componentBase && componentBase.engine === layoutEngine &&
      (componentBase.document === input || componentBase.head === input)) return
  if (pendingComponentWarmup?.document === input || input.designSystem?.rasterAssets) return
  cancelComponentWarmup()
  if (!documentHasComponents(input)) return
  const targetEngine = layoutEngine
  const targetFonts = loadedFonts
  if (imported && immutableDocument(input) && projectedIds(input).length >= 1024) {
    const current = () => ready && layoutEngine === targetEngine && loadedFonts === targetFonts &&
      pendingComponentWarmup?.document === input && componentBase?.document.id !== input.id
    const cancel = scheduleComponentWarmup(targetEngine, currentJson, current, reply => {
      if (pendingComponentWarmup?.document !== input) return
      const valid = current()
      pendingComponentWarmup = undefined
      if (!reply || !valid) return
      const changes = parseDocumentJson(reply) as { nodes: Record<string, unknown>; removed: string[]; receipt: number }
      if (Number.isSafeInteger(changes.receipt) && changes.receipt > 0 &&
          !Object.keys(changes.nodes).length && !changes.removed.length)
        componentBase = { document: input, head: input, engine: targetEngine, receipt: changes.receipt, pageScope: undefined }
    })
    pendingComponentWarmup = { document: input, cancel }
    return
  }
  let cancelled = false
  const run = () => {
    if (cancelled) return
    if (pendingComponentWarmup?.document === input) pendingComponentWarmup = undefined
    if (!ready || layoutEngine !== targetEngine || loadedFonts !== targetFonts) return
    if (componentBase && componentBase.engine === targetEngine && componentBase.document.id === input.id) return
    const json = currentJson()
    if (!json) return
    try {
      const encoded = targetEngine.resolve_components_full(json)
      const changes = parseDocumentJson(encoded) as {
        nodes: Record<string, DesignNode>; removed: string[]; receipt: number
      }
      if (Number.isSafeInteger(changes.receipt) && changes.receipt >= 1 &&
          !Object.keys(changes.nodes).length && !changes.removed.length) {
        componentBase = { document: input, head: input, engine: targetEngine, receipt: changes.receipt, pageScope: undefined }
      }
    } catch {
      // Ignore background warmup declines; synchronous kernelLayout remains authoritative.
    }
  }
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout: 120 })
    pendingComponentWarmup = {
      document: input,
      cancel: () => {
        cancelled = true
        if (typeof cancelIdleCallback === 'function') cancelIdleCallback(id)
      },
    }
  } else {
    const timer = setTimeout(run, 40)
    ;(timer as { unref?: () => void }).unref?.()
    pendingComponentWarmup = {
      document: input,
      cancel: () => {
        cancelled = true
        clearTimeout(timer)
      },
    }
  }
}
function frameResizeNeedsNoChildLayout(previous: DesignDocument, next: DesignDocument,
  poseDiff?: ReturnType<typeof peekChangedNodes>): readonly string[] | undefined {
  if (previous.id !== next.id || previous.animations?.length || next.animations?.length) return
  if (previous.designSystem !== next.designSystem || previous.prototype !== next.prototype ||
      previous.fonts !== next.fonts) return
  const docKeys = Object.keys(next) as (keyof DesignDocument)[]
  if (docKeys.length !== Object.keys(previous).length || docKeys.some(key =>
    !Object.hasOwn(previous, key) || (key !== 'nodes' && key !== 'pages' && !Object.is(next[key], previous[key])))) return
  if (previous.pages !== next.pages) {
    if (previous.pages.length !== next.pages.length) return
    let changedPages = 0
    for (let i = 0; i < previous.pages.length; i++) {
      const left = previous.pages[i], right = next.pages[i]
      if (left === right) continue
      changedPages++
      if (changedPages > 1 || left.id !== right.id || left.name !== right.name || left.background !== right.background ||
          left.children.length !== right.children.length ||
          left.children.some((child, idx) => child !== right.children[idx])) return
    }
  }
  const changed = poseDiff ?? peekChangedNodes(previous, next)
  const ids = Object.keys(changed)
  if (!ids.length || ids.length > 16) return
  // A mutable frame preview cannot reuse editIndex across calls. For a
  // page root, check parent uniqueness and the absence of connectors in
  // one scan instead of rebuilding that index for each lookup.
  let pageParent: string | undefined
  if (ids.length === 1 && !immutableDocument(previous) && !pagedDocument(previous)) {
    const id = ids[0]
    const roots = previous.pages.filter(p => p.children.includes(id))
    if (roots.length === 1) {
      pageParent = roots[0].id
      const rows = previous.nodes
      for (const key of Object.keys(rows)) {
        const node = rows[key]
        if (Object.hasOwn(node, 'connector') && node.connector || node.children.length && node.children.includes(id)) {
          pageParent = undefined
          break
        }
      }
    }
  }
  if (!pageParent && connectorIntoSubtree(previous, ids)) return
  const pageIds = new Set(previous.pages.map(page => page.id))
  let targetPageId: string | undefined
  for (const id of ids) {
    const before = projectedNode(previous, id), after = changed[id]
    if (!before || !after || before.kind !== 'frame' || after.kind !== 'frame') return
    const nodeKeys = Object.keys(before)
    if (nodeKeys.length !== Object.keys(after).length) return
    for (const key of nodeKeys) {
      if (!Object.hasOwn(after, key)) return
      if (key === 'width' || key === 'height' || key === 'transform') continue
      if (!Object.is(after[key as keyof DesignNode], before[key as keyof DesignNode])) return
    }
    if (typeof after.width !== 'number' || !Number.isFinite(after.width) || after.width < 0.01 || after.width > 1e7) return
    if (typeof after.height !== 'number' || !Number.isFinite(after.height) || after.height < 0.01 || after.height > 1e7) return
    if (!Array.isArray(after.transform) || after.transform.length !== 6 || !validNodeTransform(after.transform)) return
    if (after.mask || after.graphic || after.component || after.componentSet || after.componentKey != null ||
        after.instance || after.instanceOrigin || after.booleanOperation || after.connector || after.repeat ||
        after.textPath || after.board || after.network || after.vectorGeometry || after.spatial ||
        after.pathOffset || after.vectorBrush || after.dynamicStroke ||
        Object.keys(after.bindings || {}).length || Object.keys(after.styleRefs || {}).length ||
        Object.keys(after.variableModes || {}).length) return
    if ((after.layout && after.layout.mode !== 'none') || hasSketchSmartLayout(next, after)) return
    if (after.sizing) {
      if (after.sizing.width !== 'fixed' || after.sizing.height !== 'fixed' ||
          after.sizing.widthRatio != null || after.sizing.heightRatio != null) return
      const minW = after.sizing.minWidth ?? 0, maxW = after.sizing.maxWidth ?? Infinity
      const minH = after.sizing.minHeight ?? 0, maxH = after.sizing.maxHeight ?? Infinity
      if (!(after.width >= minW && after.width <= maxW && after.height >= minH && after.height <= maxH)) return
    }
    const directParent = pageParent ?? snapshotParent(previous, id)
    if (!directParent) return
    if (!pageIds.has(directParent) && after.constraints) return
    let cursor: string | undefined = directParent
    const seen = new Set<string>([id])
    let ownerPage: string | undefined
    while (cursor && !seen.has(cursor)) {
      if (pageIds.has(cursor)) { ownerPage = cursor; break }
      seen.add(cursor)
      const anc = projectedNode(next, cursor)
      if (!anc || anc.graphic || anc.component || anc.componentSet || anc.componentKey != null ||
          anc.instance || anc.instanceOrigin || anc.booleanOperation || anc.connector || anc.repeat ||
          anc.textPath || anc.board || Object.keys(anc.bindings || {}).length ||
          Object.keys(anc.styleRefs || {}).length || Object.keys(anc.variableModes || {}).length ||
          (anc.layout && anc.layout.mode !== 'none') ||
          (anc.sizing && (anc.sizing.width !== 'fixed' || anc.sizing.height !== 'fixed')) ||
          hasSketchSmartLayout(next, anc)) return
      cursor = snapshotParent(previous, cursor)
    }
    if (!ownerPage) return
    if (!targetPageId) targetPageId = ownerPage
    else if (targetPageId !== ownerPage) return
    const hasConstrainedChild = (idsToCheck: readonly string[]): boolean => {
      for (const childId of idsToCheck) {
        const child = projectedNode(next, childId)
        if (!child || child.constraints) return true
        if (child.sizing && (child.sizing.width === 'relative' || child.sizing.height === 'relative' ||
            child.sizing.widthRatio != null || child.sizing.heightRatio != null)) return true
        if (child.kind === 'group' && !child.graphic && !child.instance && !child.booleanOperation &&
            hasConstrainedChild(child.children)) return true
      }
      return false
    }
    if (hasConstrainedChild(after.children)) return
  }
  return ids
}
let cachedLayoutDefaultKeys: readonly string[] | undefined
let cachedSizingDefaultKeys: readonly string[] | undefined
const layoutDefaultKeys = () => cachedLayoutDefaultKeys ??= Object.keys(defaultLayout())
// Cleared grid alignment deletes the key instead of hydrating alignSelf/justifySelf null (#6089).
const sizingDefaultKeys = () => cachedSizingDefaultKeys ??= Object.keys(defaultSizing()).filter(key => key !== 'alignSelf' && key !== 'justifySelf')
const pageLimitedEdits = new WeakMap<DesignDocument, readonly string[]>()
/** Node ids whose latest layout stayed inside one page. Absent means a full resolve. */
export function pageLimitedEditIds(document: DesignDocument): readonly string[] | undefined {
  return pageLimitedEdits.get(document)
}
function normalizeIds(input: DesignDocument, ids: readonly string[]): DesignDocument {
  let document = input
  for (const id of ids) {
    const n = projectedNode(document, id)
    if (!n) continue
    const patch: Partial<DesignNode> = {}
    if (n.component && (!n.component.variants || !n.component.properties))
      patch.component = { ...n.component, variants: n.component.variants ?? {}, properties: n.component.properties ?? {} }
    if (n.instance && (!n.instance.overrides || !n.instance.propertyValues))
      patch.instance = { ...n.instance, overrides: n.instance.overrides ?? {}, propertyValues: n.instance.propertyValues ?? {} }
    if (n.layout && layoutDefaultKeys().some(key => !(key in n.layout!)))
      patch.layout = { ...defaultLayout(), ...n.layout }
    if (n.sizing && sizingDefaultKeys().some(key => !(key in n.sizing!)))
      patch.sizing = { ...defaultSizing(), ...n.sizing }
    if (Object.keys(patch).length) {
      if (document === input) document = { ...input, nodes: { ...input.nodes } }
      document.nodes[id] = { ...n, ...patch }
    }
  }
  return document
}
function plainTranslation(previous: DesignDocument, next: DesignDocument, ids: readonly string[]): boolean {
  if (!ids.length) return false
  for (const id of ids) {
    const before = projectedNode(previous, id), after = projectedNode(next, id)
    if (!before || !after) return false
    const fields = Object.keys(before)
    if (fields.length !== Object.keys(after).length || fields.some(key =>
      !Object.hasOwn(after, key) || (key !== 'transform' && before[key as keyof DesignNode] !== after[key as keyof DesignNode]))) return false
    if (after.transform.length !== 6 || after.transform.slice(0, 4).some((value, index) => !Object.is(value, before.transform[index]))) return false
  }
  return true
}
function retainPoseGeometry(previous: DesignDocument, document: DesignDocument, ids: readonly string[]) {
  if (!plainTranslation(previous, document, ids)) return
  for (const id of ids) {
    const geometry = geometryCache.get(projectedNode(previous, id))
    const next = projectedNode(document, id)
    if (geometry && next) geometryCache.set(next, geometry)
  }
}
function omitNullImages(node: DesignNode): DesignNode {
  let next = node
  if (node.fills.some(paint => paint.image === null)) {
    next = { ...node, fills: node.fills.map(paint => {
      if (paint.image !== null) return paint
      const copy = { ...paint }
      delete copy.image
      return copy
    }) }
  }
  if (node.strokes.some(stroke => stroke.paint.image === null)) {
    if (next === node) next = { ...node }
    next.strokes = node.strokes.map(stroke => {
      if (stroke.paint.image !== null) return stroke
      const paint = { ...stroke.paint }
      delete paint.image
      return { ...stroke, paint }
    })
  }
  return next
}
function limitPage(document: DesignDocument, ids: readonly string[]) {
  pageLimitedEdits.set(document, ids)
  return document
}
const SKETCH_ISLAND_RECEIPT_KEYS = [
  'sketchSmartLayout',
  'sketchLegacyConstraints',
  'sketchFixedUnpinnedAxes',
  'sketchStack',
  'sketchModernLayout',
  'sketchSourceTransform',
] as const
function sketchNodeMetadataBindings(document: DesignDocument, id: string): Record<string, unknown> | undefined {
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  return metadata?.[id]?.bindings
}
/** Sketch layout and pin receipts live in document metadata, so copy them onto
 * a clone for an island solve only. */
function withSketchLayoutReceipts(document: DesignDocument, node: DesignNode): DesignNode {
  const source = sketchNodeMetadataBindings(document, node.id)
  if (!source) return node
  let bindings: Record<string, string> | undefined
  for (const key of SKETCH_ISLAND_RECEIPT_KEYS) {
    const receipt = source[key]
    if (typeof receipt !== 'string' || node.bindings?.[key] === receipt) continue
    bindings ??= { ...node.bindings }
    bindings[key] = receipt
  }
  return bindings ? { ...node, bindings } : node
}
function withoutInjectedSketchLayoutReceipts(original: DesignNode, resolved: DesignNode): DesignNode {
  if (resolved === original) return original
  let changed = false
  for (const key of SKETCH_ISLAND_RECEIPT_KEYS) {
    if (resolved.bindings?.[key] !== original.bindings?.[key]) {
      changed = true
      break
    }
  }
  if (!changed) return resolved
  const bindings = { ...resolved.bindings }
  for (const key of SKETCH_ISLAND_RECEIPT_KEYS) {
    delete bindings[key]
    const authored = original.bindings?.[key]
    if (authored !== undefined) bindings[key] = authored
  }
  const next = { ...resolved }
  if (Object.keys(bindings).length) next.bindings = bindings
  else delete next.bindings
  const keys = new Set([...Object.keys(original), ...Object.keys(next)])
  for (const key of keys) {
    if (key === 'bindings') continue
    if ((original as unknown as Record<string, unknown>)[key] !== (next as unknown as Record<string, unknown>)[key]) return next
  }
  const left = { ...original.bindings }, right = { ...next.bindings }
  for (const key of SKETCH_ISLAND_RECEIPT_KEYS) {
    delete left[key]
    delete right[key]
  }
  const leftKeys = Object.keys(left)
  return leftKeys.length === Object.keys(right).length && leftKeys.every(key => left[key] === right[key]) ? original : next
}
type FontResourceMap = NonNullable<DesignDocument['fonts']>
type DesignSystemValue = NonNullable<DesignDocument['designSystem']>
const fontWireCache = new WeakMap<object, string>()
function fontsWire(fonts: FontResourceMap | undefined): string {
  if (!fonts) return '{}'
  if (immutableDocument(fonts)) {
    const cached = fontWireCache.get(fonts)
    if (cached !== undefined) return cached
    const json = JSON.stringify(fonts)
    fontWireCache.set(fonts, json)
    return json
  }
  return JSON.stringify(fonts)
}
function restrictionOnly(n: DesignNode): boolean {
  return !!(n.repeat || n.textPath)
}
function collectRasterRefs(value: unknown, refs: Set<string>, seen = new Set<object>()) {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    if (seen.has(value)) return
    seen.add(value)
    for (const item of value) collectRasterRefs(item, refs, seen)
    return
  }
  if (seen.has(value)) return
  seen.add(value)
  const record = value as Record<string, unknown>
  const image = record.image
  if (typeof image === 'string' && image.startsWith('fd-raster:') && image.length <= 128) refs.add(image)
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue
    const child = record[key]
    if (child && typeof child === 'object') collectRasterRefs(child, refs, seen)
  }
}
function collectStyleFontIds(value: unknown, out: Set<string>, seen = new Set<object>()) {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    if (seen.has(value)) return
    seen.add(value)
    for (const item of value) collectStyleFontIds(item, out, seen)
    return
  }
  if (seen.has(value)) return
  seen.add(value)
  const record = value as Record<string, unknown>
  if (typeof record.fontId === 'string' && record.fontId && record.fontId !== 'default') out.add(record.fontId)
  if (Array.isArray(record.fallbacks)) {
    for (const id of record.fallbacks) if (typeof id === 'string' && id && id !== 'default') out.add(id)
  }
  for (const key in record) {
    if (!Object.hasOwn(record, key) || key === 'fontId' || key === 'fallbacks') continue
    const child = record[key]
    if (child && typeof child === 'object') collectStyleFontIds(child, out, seen)
  }
}
function pickedRecord(source: unknown, keep: (id: string) => boolean): Record<string, unknown> | undefined {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined
  const out: Record<string, unknown> = {}
  for (const [id, value] of Object.entries(source as Record<string, unknown>)) {
    if (keep(id)) out[id] = value
  }
  return Object.keys(out).length ? out : undefined
}
function trimIslandResources(document: DesignDocument, nodes: DesignDocument['nodes']) {
  const nodeIds = new Set(Object.keys(nodes))
  const system = document.designSystem
  const styleIds = new Set<string>()
  for (const node of Object.values(nodes)) {
    for (const id of Object.values(node.styleRefs ?? {})) if (typeof id === 'string' && id) styleIds.add(id)
  }
  const styles: DesignSystemValue['styles'] = {}
  let hasStyles = false
  if (system) {
    for (const id of styleIds) {
      const style = system.styles?.[id]
      if (style) {
        styles[id] = style
        hasStyles = true
      }
    }
  }
  const rasterRefs = new Set<string>()
  for (const node of Object.values(nodes)) collectRasterRefs(node, rasterRefs)
  if (hasStyles) collectRasterRefs(styles, rasterRefs)
  let rasterAssets: Record<string, string> | undefined
  if (system?.rasterAssets && rasterRefs.size) {
    const picked: Record<string, string> = {}
    for (const ref of rasterRefs) {
      const uri = system.rasterAssets[ref]
      if (typeof uri === 'string') picked[ref] = uri
    }
    if (Object.keys(picked).length) rasterAssets = picked
  }
  const fontSources = system?.fontSources
    ? pickedRecord(system.fontSources, id => nodeIds.has(id) || styleIds.has(id)) as DesignSystemValue['fontSources']
    : undefined
  let sketchContainers: Record<string, unknown> | undefined
  if (system?.sketchContainers) {
    const source = system.sketchContainers
    const next: Record<string, unknown> = {}
    const nodeMetadata = pickedRecord(source.nodeMetadata, id => nodeIds.has(id))
    if (nodeMetadata) next.nodeMetadata = nodeMetadata
    const textSourceLayouts = pickedRecord(source.textSourceLayouts, id => nodeIds.has(id))
    if (textSourceLayouts) next.textSourceLayouts = textSourceLayouts
    const sharedStyleFidelity = pickedRecord(source.sharedStyleFidelity, id => styleIds.has(id))
    if (sharedStyleFidelity) next.sharedStyleFidelity = sharedStyleFidelity
    const figStyleFontFaces = pickedRecord(source.figStyleFontFaces, id => styleIds.has(id))
    if (figStyleFontFaces) next.figStyleFontFaces = figStyleFontFaces
    const figStyleFontFamilies = pickedRecord(source.figStyleFontFamilies, id => styleIds.has(id))
    if (figStyleFontFamilies) next.figStyleFontFamilies = figStyleFontFamilies
    if ('sketchDocumentColorSpace' in source) next.sketchDocumentColorSpace = source.sketchDocumentColorSpace
    const figDocument = source.figDocument
    if (figDocument && typeof figDocument === 'object' && !Array.isArray(figDocument)) {
      const receipt = figDocument as Record<string, unknown>
      next.figDocument = typeof receipt.source === 'string' ? { source: receipt.source } : {}
    }
    if (Object.keys(next).length) sketchContainers = next
  }
  const designSystem: DesignDocument['designSystem'] = system
    ? {
        collections: system.collections ?? {},
        variables: system.variables ?? {},
        activeModes: system.activeModes ?? {},
        styles,
        libraries: {},
        ...(rasterAssets ? { rasterAssets } : {}),
        ...(fontSources ? { fontSources } : {}),
        ...(sketchContainers ? { sketchContainers } : {}),
      }
    : undefined
  let fonts = document.fonts
  if (fonts) {
    const keys = Object.keys(fonts)
    const used = new Set<string>()
    for (const node of Object.values(nodes)) {
      if (node.textStyle?.fontId && node.textStyle.fontId !== 'default') used.add(node.textStyle.fontId)
      for (const id of node.textStyle?.fallbacks ?? []) if (id && id !== 'default') used.add(id)
      for (const run of node.textRuns ?? []) if (run.fontId && run.fontId !== 'default') used.add(run.fontId)
    }
    if (hasStyles) for (const style of Object.values(styles)) collectStyleFontIds(style?.value, used)
    if (keys.length > 0 && keys.some(id => !used.has(id))) {
      const picked: FontResourceMap = {}
      for (const id of keys) if (used.has(id)) picked[id] = fonts[id]!
      fonts = Object.keys(picked).length ? picked : undefined
    }
  }
  return { designSystem, fonts }
}
function layoutIslandDependencyClosure(
  previousParents: ReadonlyMap<string, string>,
  document: DesignDocument,
  roots: ReadonlySet<string>,
  addSubtree: (root: string) => void,
  queue: string[],
) {
  const addComponent = (value: unknown) => {
    if (typeof value !== 'string' || !value) return
    if (projectedNode(document, value)?.component) addSubtree(value)
  }
  const scanComponentRefs = (root: unknown) => {
    if (!root || typeof root !== 'object') return
    const seen = new Set<object>()
    const stack: unknown[] = [root]
    while (stack.length) {
      const value = stack.pop()
      if (typeof value === 'string') {
        addComponent(value)
        continue
      }
      if (!value || typeof value !== 'object' || seen.has(value)) continue
      seen.add(value)
      if (Array.isArray(value)) {
        for (const item of value) stack.push(item)
      } else {
        for (const key in value) {
          if (Object.hasOwn(value, key)) stack.push((value as Record<string, unknown>)[key])
        }
      }
    }
  }
  const addEndpoint = (endpoint: unknown) => {
    if (!endpoint || typeof endpoint !== 'object') return
    const nodeId = (endpoint as { nodeId?: unknown }).nodeId
    if (typeof nodeId === 'string') addSubtree(nodeId)
  }
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor]!
    const n = projectedNode(document, id)
    if (!n) continue
    if (n.component) {
      const parentId = previousParents.get(id)
      if (parentId && projectedNode(document, parentId)?.componentSet) addSubtree(parentId)
    }
    if (n.instance) {
      addComponent(n.instance.componentId)
      for (const roots of Object.values(n.instance.slotContents ?? {})) for (const child of roots) addSubtree(child)
      scanComponentRefs(n.instance.overrides)
      scanComponentRefs(n.instance.propertyValues)
    }
    if (n.instanceOrigin) {
      addSubtree(n.instanceOrigin.owner)
      addSubtree(n.instanceOrigin.source)
    }
    if (n.connector) {
      addEndpoint(n.connector.from)
      addEndpoint(n.connector.to)
    }
    for (const paint of [...n.fills, ...n.strokes.map(stroke => stroke.paint)]) {
      if (paint.sourceNodeId) addSubtree(paint.sourceNodeId)
    }
    const properties = [
      ...Object.values(n.component?.properties ?? {}),
      ...Object.values(n.componentSetProperties ?? {}),
    ]
    for (const property of properties) {
      scanComponentRefs(property.defaultValue)
      scanComponentRefs(property.preferredValues)
    }
  }
}
function largeLayoutDocument(document: DesignDocument): boolean {
  if (pagedDocument(document)) {
    if (projectedIds(document).length >= 512) return true
  } else {
    let nodeCount = 0
    for (const _id in document.nodes) {
      nodeCount++
      if (nodeCount >= 512) return true
    }
  }
  let resourceBytes = 0
  for (const uri of Object.values(document.designSystem?.rasterAssets ?? {})) resourceBytes += uri.length
  for (const font of Object.values(document.fonts ?? {})) resourceBytes += typeof font.data === 'string' ? font.data.length : 0
  if (resourceBytes > 64 * 1024) return true
  for (const table of [
    document.designSystem?.sketchContainers?.nodeMetadata,
    document.designSystem?.sketchContainers?.textSourceLayouts,
    document.designSystem?.styles,
  ]) {
    if (table && Object.keys(table).length > 64) return true
  }
  return false
}
/** Layout one changed root island with its complete self-contained resource and
 * component closure. Cold pages, unrelated assets/fonts and unrelated metadata
 * are never serialized into the native layout call. */
function layoutPageIsland(previous: DesignDocument, document: DesignDocument, scope: PageEditScope): DesignDocument | undefined {
  const page = document.pages.find(item => item.id === scope.pageId)
  if (!page) return
  const scopeIds = new Set(scope.ids)
  // Mutable preview documents rebuild their index on every lookup. Read it
  // once per layout pass, never across edits to the draft.
  const previousParents = snapshotParents(previous)
  const parentOf = (id: string): string | undefined => {
    const previousParent = previousParents.get(id)
    if (previousParent) return previousParent
    for (const containerId of scopeIds) {
      if (containerId !== id && projectedNode(document, containerId)?.children.includes(id)) return containerId
    }
    return page.children.includes(id) ? page.id : undefined
  }
  const roots = new Set<string>()
  for (const id of scope.ids) {
    let at = id
    const seen = new Set<string>()
    while (!seen.has(at)) {
      seen.add(at)
      const parent = parentOf(at)
      if (!parent || !projectedNode(document, parent)) break
      at = parent
    }
    roots.add(at)
  }
  const nodes: DesignDocument['nodes'] = {}
  const included = new Set<string>()
  const queue: string[] = []
  let injectedReceipts = false
  let needsDesignSystem = false
  let needsComponents = false
  let blocked = false
  const large = largeLayoutDocument(document)
  const smallIslandBlocked = (n: DesignNode) => !large && !!(
    n.component || n.componentSet || n.instance || n.instanceOrigin || n.componentKey != null ||
    n.booleanOperation || n.connector
  )
  const unresolvedBindings = (n: DesignNode) => !document.designSystem && !!(
    Object.keys(n.bindings || {}).length || Object.keys(n.styleRefs || {}).length ||
    Object.keys(n.variableModes || {}).length
  )
  const addSubtree = (root: string) => {
    const stack = [root]
    while (stack.length) {
      const id = stack.pop()!
      if (included.has(id)) continue
      const n = projectedNode(document, id)
      if (!n || restrictionOnly(n) || smallIslandBlocked(n) || unresolvedBindings(n)) {
        blocked = true
        continue
      }
      included.add(id)
      if (Object.keys(n.bindings || {}).length || Object.keys(n.styleRefs || {}).length || Object.keys(n.variableModes || {}).length) {
        needsDesignSystem = true
      }
      if (n.booleanOperation) needsComponents = true
      const withReceipts = withSketchLayoutReceipts(document, n)
      if (withReceipts !== n) injectedReceipts = true
      nodes[id] = withReceipts
      queue.push(id)
      for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]!)
    }
  }
  for (const root of roots) addSubtree(root)
  if (blocked || !included.size) return
  layoutIslandDependencyClosure(previousParents, document, roots, addSubtree, queue)
  if (blocked) return
  const pageRoots = page.children.filter(id => roots.has(id))
  const extraRoots: string[] = []
  for (const id of included) {
    if (roots.has(id)) continue
    const parent = parentOf(id)
    if (parent && included.has(parent)) continue
    extraRoots.push(id)
  }
  const pageChildren = [...pageRoots, ...extraRoots.filter(id => !pageRoots.includes(id))]
  if (!pageChildren.length) return
  const { designSystem, fonts } = trimIslandResources(document, nodes)
  const containerCount = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 0
    return Object.keys(value).length
  }
  const resourcesReduced =
    Object.keys(document.designSystem?.rasterAssets ?? {}).length > Object.keys(designSystem?.rasterAssets ?? {}).length ||
    Object.keys(document.fonts ?? {}).length > Object.keys(fonts ?? {}).length ||
    containerCount(document.designSystem?.sketchContainers?.nodeMetadata) > containerCount(designSystem?.sketchContainers?.nodeMetadata) ||
    containerCount(document.designSystem?.sketchContainers?.textSourceLayouts) > containerCount(designSystem?.sketchContainers?.textSourceLayouts) ||
    Object.keys(document.designSystem?.styles ?? {}).length > Object.keys(designSystem?.styles ?? {}).length
  const smaller = document.pages.some(item => item.id !== scope.pageId && item.children.length > 0) ||
    page.children.some(id => !roots.has(id)) || included.size < projectedIds(document).length ||
    (large && (!needsComponents || resourcesReduced))
  if (!smaller) return
  const subset = createProjectedSubsetDocument(document, {
    schemaVersion: (injectedReceipts || needsDesignSystem ? Math.max(needsDesignSystem ? 6 : 4, document.schemaVersion) : document.schemaVersion) as DesignDocument['schemaVersion'],
    nodes,
    pages: [{ ...page, children: pageChildren }],
    designSystem,
    fonts,
    prototype: undefined,
    animations: undefined,
    reviews: undefined,
    fdCompatibility: undefined,
  })
  const saved = componentBase
  try {
    const resolved = kernelLayout(subset, undefined, false, false, undefined, !needsComponents)
    const changedUpdates: [string, DesignNode][] = []
    const changedIds: string[] = []
    for (const [id, n] of Object.entries(resolved.nodes)) {
      const original = projectedNode(document, id)
      const next = original ? withoutInjectedSketchLayoutReceipts(original, n) : n
      if (next !== original && (!original || !equalValue(original, next))) {
        changedIds.push(id)
        changedUpdates.push([id, next])
      }
    }
    const result = changedUpdates.length ? patchProjectedRows(document, changedUpdates) : document
    if (result !== previous) {
      const witness = new Set(scope.ids)
      for (const id of changedIds) witness.add(id)
      const ids = [...witness]
      if (ids.length > 4096) rememberDocumentBulkTransition(previous, result, ids)
      else if (ids.length) rememberDocumentTransition(previous, result, ids)
    }
    return limitPage(result, Object.keys(nodes))
  } finally {
    componentBase = saved
    if (loadedFonts !== document.fonts) {
      if (ready && layoutEngine) {
        cancelComponentWarmup()
        layoutEngine.load_document_fonts(fontsWire(document.fonts))
        loadedFonts = document.fonts
        geometryEpoch = {}
      }
    }
  }
}
/** Verify the actual derived outline on a small, independent Boolean island.
 * The stateless resolver never replaces the live component receipt. Any changed
 * record, external dependency, or unsupported operand takes the full path. */
export function booleanPoseUnchanged(doc:DesignDocument,roots:ReadonlySet<string>,patches:Record<string,Partial<DesignNode>>) {
  if (!roots.size) return true
  if (!layoutEngine || roots.size!==1) return false
  const nodes:DesignDocument['nodes']={}
  const pending=[...roots]
  while(pending.length) {
    const id=pending.pop()!, n=doc.nodes[id]
    if (!n || nodes[id] || Object.keys(nodes).length>=32 || n.kind==='text' || n.textPath || n.repeat ||
        n.component || n.componentSet || n.instance || n.instanceOrigin || n.connector || n.board ||
        n.componentKey!=null || Object.keys(n.bindings||{}).length || Object.keys(n.styleRefs||{}).length ||
        Object.keys(n.variableModes||{}).length || n.fills.some(p=>p.image) || n.strokes.some(s=>s.paint.image) ||
        (n.network?.edges.length||0)>512 || (n.vectorGeometry?.fill.length||0)>512) return false
    nodes[id] = patches[id] ? {...n,...patches[id]} : n
    pending.push(...n.children)
  }
  const subset={id:doc.id,name:doc.name,schemaVersion:doc.schemaVersion,nodes,
    pages:[{id:doc.pages[0].id,name:'pose',background:'#ffffff',children:[...roots]}]}
  try {
    const input=JSON.stringify(subset)
    if(input.length>128*1024)return false
    const result=JSON.parse(layoutEngine.resolve_components(input)) as {nodes:Record<string,unknown>;removed:string[]}
    return !result.removed.length && !Object.keys(result.nodes).length
  } catch { return false }
}

// A stroke edit can change the measured content size of a border-aware
// stack. The general and non-component shortcuts must agree with pageEditScope.
function changesStackMeasure(before: DesignDocument, after: DesignDocument, id: string) {
  const old = projectedNode(before, id), next = projectedNode(after, id)
  if (old.strokes === next.strokes && old.strokeWeights === next.strokeWeights) return false
  const parent = snapshotParent(before, id)
  const layout = parent ? projectedNode(after, parent)?.layout : undefined
  return (layout?.bordersAffectLayout && layout.mode !== 'none') ||
    (next.layout?.bordersAffectLayout && next.layout.mode !== 'none')
}

export function kernelLayout(input: DesignDocument, previous?: DesignDocument, residentDiff=false, pauseSmartLayout=false, activePage?: string, layoutOnly=false): DesignDocument {
  const paused = pauseSmartLayout && documentNodeValues(input).some(node => hasSketchSmartLayout(input, node))
  // Cached receipts and layout islands use the live policy. A paused solve is stateless.
  // Moving a plain child or editing its ancestor's radius can change the
  // child's local paths. Pose-only and layout-size-only deltas cannot carry it.
  const autoCorners = hasAutoCorners(input)
  // A page-specific projection cannot reuse a receipt for a different
  // dependency closure. Navigation itself must not create an undo entry.
  const pageScope = input.designSystem?.rasterAssets && input.pages.length > 1
    ? input.pages.find(page => page.id === activePage)?.id ?? userPages(input)[0]?.id
    : undefined
  if (paused || autoCorners) previous = undefined
  let poseDiff: ReturnType<typeof peekChangedNodes> | undefined
  if(import.meta.env.VITE_DESIGN_COMPONENT_POSE!=='0'&&previous&&ready&&layoutEngine&&componentBase?.engine===layoutEngine&&
      componentBase.pageScope===pageScope&&
      (componentBase.document===previous||componentBase.head===previous||residentDiff&&componentBase.document.id===input.id)){
    const base=componentBase
    if(base?.engine===layoutEngine){
      // The native receipt owns the complete validated model. Its exact pose
      // proof can accept a mask without granting any pixel-cache shortcut.
      // A decline still runs all existing normalization/derivation below.
      const checked = inspectPoseEdit(base.document, input)
      const patch = checked?.patch
      if (base.document === previous) poseDiff = checked?.nodes
      if (patch) {
        activateDocumentFonts(input)
        try{
          const encoded=measureCpuStage(CpuStage.resolveComponents,()=>layoutEngine!.resolve_components_pose_patch(serializeDocumentJson(patch),base.receipt))
          if(encoded){
            const result=parseDocumentJson(encoded) as {receipt:number;nodes:Record<string,unknown>;removed:string[];stats:{pose?:boolean}}
            if(!Number.isSafeInteger(result.receipt)||result.receipt<1||result.stats?.pose!==true||
                Object.keys(result.nodes).length||result.removed.length)throw Error('无效的变换派生回执')
            componentBase={document:input,head:input,engine:layoutEngine,receipt:result.receipt,pageScope}
            return input
          }
        }catch(error){if(!isKernelErrorCode(error, KERNEL_ERROR_CODES.DERIVED_STATE_STALE))throw error;componentBase=undefined}
      }
    }
  }
  if (previous) {
    const scope = pageEditScope(previous, input)
    if (scope && !scope.layout) {
      activateDocumentFonts(input)
      const document = normalizeIds(input, scope.ids)
      retainPoseGeometry(previous, document, scope.ids)
      if (document !== previous) rememberDocumentTransition(previous, document, [...scope.ids])
      return limitPage(document, scope.ids)
    }
    if (scope?.layout && (largeLayoutDocument(input) || !plainTranslation(previous, input, scope.ids))) {
      const island = layoutPageIsland(previous, normalizeIds(input, scope.ids), scope)
      if (island) return island
    }
    const plainFrameIds = frameResizeNeedsNoChildLayout(previous, input, poseDiff)
    if (plainFrameIds) {
      activateDocumentFonts(input)
      const document = normalizeIds(input, plainFrameIds)
      retainPoseGeometry(previous, document, plainFrameIds)
      if (document !== previous) rememberDocumentTransition(previous, document, [...plainFrameIds])
      if (componentBase && componentBase.engine === layoutEngine &&
          (componentBase.document === previous || componentBase.head === previous ||
            (residentDiff && componentBase.document.id === input.id))) {
        componentBase = { ...componentBase, head: document }
      }
      return limitPage(document, plainFrameIds)
    }
  }
  validateVariableModes(input)
  activateDocumentFonts(input)
  const inputNodes = documentNodeValues(input)
  const connectors=inputNodes.some(n=>!!n.connector || (n.board?.kind==='code-block'&&!!n.board.language))
  let document = input
  const normalizedIds: string[] = []
  for (const n of inputNodes) {
    const patch: Partial<DesignNode> = {}
    if (n.component && (!n.component.variants || !n.component.properties))
      patch.component = {
        ...n.component,
        variants: n.component.variants ?? {},
        properties: n.component.properties ?? {},
      }
    if (n.instance && (!n.instance.overrides || !n.instance.propertyValues))
      patch.instance = {
        ...n.instance,
        overrides: n.instance.overrides ?? {},
        propertyValues: n.instance.propertyValues ?? {},
      }
    if (n.layout && layoutDefaultKeys().some((key) => !(key in n.layout!)))
      patch.layout = { ...defaultLayout(), ...n.layout }
    if (n.sizing && sizingDefaultKeys().some((key) => !(key in n.sizing!)))
      patch.sizing = { ...defaultSizing(), ...n.sizing }
    if (Object.keys(patch).length) {
      if (document === input) document = { ...input, nodes: { ...input.nodes } }
      document.nodes[n.id] = { ...n, ...patch }
      normalizedIds.push(n.id)
    }
  }
  if (normalizedIds.length) rememberDocumentTransition(input, document, normalizedIds)
  // Resolution may have replaced incomplete legacy nodes; never classify the
  // stale input records after normalization.
  const documentNodes = document === input ? inputNodes : documentNodeValues(document)
  if (previous) {
    const translated = translationOnlyChanges(previous, document)
    if (translated) {
      for (const id of translated) {
        // This JSON contains local geometry only. Hit/bounds caches also carry
        // placement or a composed matrix and must be recomputed for the move.
        const geometry = geometryCache.get(projectedNode(previous, id))
        if (geometry) geometryCache.set(projectedNode(document, id), geometry)
      }
      return document
    }
  }
  // An empty document has no nodes to resolve, even when it carries bundled
  // design-system libraries (e.g. a fresh Sketch blank created on startup
  // before the lazy layout font/WASM engine finishes loading, #6689).
  if (!documentNodes.length && !document.animations?.length) {
    releaseForeignComponentBase(document)
    return document
  }
  // Placement-only previews return above. Animation bytes are unchanged on
  // that path, so the full-document check stays on the fallback.
  if (document.animations?.length) {
    if (!ready || !layoutEngine) throw new Error('动画内核尚未就绪')
    layoutEngine.validate_animations(serializeDocumentJson(document))
  }
  const changedBetween = (a: DesignDocument, b: DesignDocument): string[] | undefined => {
    if (hasSharedRoster(a, b)) return projectedChanges(a, b)
    const aIds = projectedIds(a), bIds = projectedIds(b)
    if (aIds.length !== bIds.length) return undefined
    return bIds.filter(id => projectedNode(b, id) !== projectedNode(a, id))
  }
  if (
    previous && !connectors &&
    previous.designSystem === document.designSystem &&
    previous.prototype === document.prototype &&
    previous.fonts === document.fonts &&
    previous.pages === document.pages
  ) {
    const changed = changedBetween(previous, document)
    if (changed) {
    const parents = new Map<string, string>()
    for (const n of documentNodes)
      for (const id of n.children) parents.set(id, n.id)
    const independent = (id: string) => {
      let at: string | undefined = id
      while (at) {
        const n = projectedNode(document, at)
        if (
          !n ||
          n.component ||
          n.componentSet ||
          n.instance ||
          n.instanceOrigin ||
          n.booleanOperation ||
          Object.keys(n.bindings || {}).length ||
          Object.keys(n.styleRefs || {}).length ||
          Object.keys(n.variableModes || {}).length
        )
          return false
        at = parents.get(at)
      }
      return true
    }
    const keys = [
      'kind',
      'width',
      'height',
      'transform',
      'children',
      'text',
      'fontSize',
      'textStyle',
      'textRuns',
      'graphic',
      'layout',
      'sizing',
      'constraints',
      'visible',
      'network',
      'vectorGeometry',
      // Removing the last selection must still resolve bound descendants.
      'variableModes',
    ] as const
    if (
      changed.every(
        (id) =>
          projectedNode(previous, id) &&
          independent(id) && !changesStackMeasure(previous, document, id) &&
          keys.every((key) => projectedNode(previous, id)[key] === projectedNode(document, id)[key]),
      )
    )
      return document
    }
  }
  const components = !layoutOnly && (
    autoCorners || paused || !!document.designSystem ||
    !!document.prototype ||
    documentNodes.some(
      (n) => n.booleanOperation || Object.keys(n.variableModes || {}).length,
    ) ||
    documentNodes.some(
      (n) => n.component || n.componentSet || n.instance || n.instanceOrigin,
    ))
  if (
    !components && !connectors &&
    !documentNodes.some((n) => n.graphic || n.layout || n.sizing || n.constraints ||
      hasSketchSmartLayout(document, n))
  ) {
    releaseForeignComponentBase(document)
    return document
  }
  if (
    previous && !connectors &&
    !components &&
    previous.fonts === document.fonts &&
    previous.pages === document.pages
  ) {
    const changed = changedBetween(previous, document)
    if (changed) {
    const layoutKeys = [
      'kind',
      'width',
      'height',
      'transform',
      'children',
      'text',
      'fontSize',
      'textStyle',
      'textRuns',
      'graphic',
      'layout',
      'sizing',
      'constraints',
      'visible',
      'network',
      'vectorGeometry',
      // Removing the last selection must still resolve bound descendants.
      'variableModes',
    ] as const
    if (
      changed.every(
        (id) =>
          projectedNode(previous, id) && !changesStackMeasure(previous, document, id) &&
          layoutKeys.every((key) => projectedNode(previous, id)[key] === projectedNode(document, id)[key]),
      )
    )
      return document
    // Page roots are independent layout islands. Resolve only islands that
    // contain a changed node, retaining the normal full validation on publish.
    const parents = new Map<string, string>()
    for (const n of documentNodes)
      for (const id of n.children) parents.set(id, n.id)
    const roots = new Set(
      changed.map((id) => {
        let at = id
        while (parents.has(at)) at = parents.get(at)!
        return at
      }),
    )
    const nodes: DesignDocument['nodes'] = {}
    const include = (id: string) => {
      nodes[id] = projectedNode(document, id)
      nodes[id].children.forEach(include)
    }
    roots.forEach(include)
    if (Object.keys(nodes).length < projectedIds(document).length) {
      const subset = createProjectedSubsetDocument(document, {
        nodes,
        pages: document.pages.map((p) => ({
          ...p,
          children: p.children.filter((id) => roots.has(id)),
        })),
        animations: undefined,
      })
      const resolved = kernelLayout(subset)
      const resolvedEntries = Object.entries(resolved.nodes)
      const next = patchProjectedRows(document, resolvedEntries)
      rememberDocumentTransition(document, next, Object.keys(resolved.nodes))
      return next
    }
    }
  }
  if (!ready || !layoutEngine) throw new Error('布局内核尚未就绪')
  if (components) {
    // Component resolution returns full authored nodes, unlike layout-only
    // geometry patches. Never certify its expanded paint wire for disk.
    const full=()=>{
      const json=measureCpuStage(CpuStage.serialize,()=>serializeLayoutDocument(document))
      return measureCpuStage(CpuStage.resolveComponents, () => paused
        ? layoutEngine!.resolve_with_smart_layout_paused(json)
        : pageScope ? layoutEngine!.resolve_components_page(json, pageScope)
        : layoutEngine!.resolve_components_full(json))
    }
    let encoded:string
    if(previous&&componentBase&&componentBase.engine===layoutEngine&&componentBase.pageScope===pageScope&&
        (componentBase.document===previous||componentBase.head===previous||residentDiff&&componentBase.document.id===document.id||
          residentLineage(componentBase,previous))){
      const base=componentBase
      // Editor-owned immutable histories can return to an older branch after
      // a pose-only preview. Diff the complete known resident model, not merely
      // the latest UI snapshot; the native receipt still fences that exact base.
      // No document ID or caller node list is accepted as an equality proof.
      const patch=measureCpuStage(CpuStage.serialize,()=>serializeLayoutDocument(documentPatch(base.document,document)))
      try{encoded=measureCpuStage(CpuStage.resolveComponents,()=>layoutEngine!.resolve_components_patch(patch,base.receipt))}
      catch(error){if(!isKernelErrorCode(error, KERNEL_ERROR_CODES.DERIVED_STATE_STALE))throw error;componentBase=undefined;encoded=full()}
    }else encoded=full()
    const changes = measureCpuStage(CpuStage.parse, () => parseDocumentJson(encoded)) as {
      nodes: Record<string, DesignNode>;removed:string[];receipt:number
    }
    if (!paused && (!Number.isSafeInteger(changes.receipt) || changes.receipt < 1)) throw Error('无效的组件派生回执')
    const bind = (result: DesignDocument) => {
      componentBase = paused ? undefined : { document: result, head: result, engine: layoutEngine!, receipt: changes.receipt, pageScope }
      return result
    }
    if (!Object.keys(changes.nodes).length && !changes.removed.length) {
      return bind(document)
    }
    const cleanedEntries: [string, DesignNode][] = []
    for (const [id, n] of Object.entries(changes.nodes)) {
      for (const key of [
        'network',
      'vectorGeometry',
        'layout',
        'sizing',
        'constraints',
        'component',
        'instance',
        'instanceOrigin',
        'componentKey',
      ] as const)
        if (n[key] === null) delete n[key]
      cleanedEntries.push([id, omitNullImages(n)])
    }
    let next: DesignDocument
    if (!changes.removed.length && pagedDocument(document)) {
      next = patchProjectedRows(document, cleanedEntries)
    } else {
      const nodes = { ...document.nodes }
      for (const id of changes.removed) delete nodes[id]
      for (const [id, n] of cleanedEntries) nodes[id] = n
      next = { ...document, nodes }
    }
    rememberDocumentTransition(document, next, [...Object.keys(changes.nodes), ...changes.removed])
    return bind(next)
  }
  const json = measureCpuStage(CpuStage.serialize, () => serializeDocumentJson(document))
  const encoded = measureCpuStage(CpuStage.resolveLayout, () => layoutEngine!.resolve_layout(json))
  const patches = measureCpuStage(CpuStage.parse, () => JSON.parse(encoded)) as Record<
    string,
    Partial<DesignNode> | null
  >
  hydrateNodePatches(patches)
  if (!Object.keys(patches).length) { layoutWire.set(document, json); return document }
  const layoutUpdates: [string, DesignNode][] = []
  for (const [id, patch] of Object.entries(patches)) {
    const existing = projectedNode(document, id)
    // Native layout elides both default nulls and absent grid overrides.
    // Preserve the authored representation when a layout patch omits them.
    const prior = existing.sizing
    if (prior && patch?.sizing) {
      for (const key of ['alignSelf', 'justifySelf'] as const) {
        if (prior[key] === null && !Object.hasOwn(patch.sizing, key)) patch.sizing[key] = null
      }
    }
    let next = { ...existing, ...patch }
    for (const key of ['network', 'vectorGeometry', 'sizing', 'constraints'] as const)
      if (next[key] === null) delete next[key]
    next = omitNullImages(next)
    layoutUpdates.push([id, next])
  }
  const next = patchProjectedRows(document, layoutUpdates)
  rememberDocumentTransition(document, next, Object.keys(patches))
  return next
}
function hitNodeJson(n: DesignNode): string {
  let json = cache.get(n)
  if (!json) {
    const paint = (p: DesignNode['fills'][number]) => ({ ...p, image: undefined, stops: [] })
    json = JSON.stringify({
      ...n,
      component: undefined,
      componentSet: undefined,
      componentKey: undefined,
      instance: undefined,
      instanceOrigin: undefined,
      layout: undefined,
      sizing: undefined,
      constraints: undefined,
      children: [],
      effects: [],
      text: '',
      fills: n.fills.map(paint),
      strokes: n.strokes.map((s) => ({ ...s, paint: paint(s.paint) })),
    })
    cache.set(n, json)
  }
  return json
}
export function kernelHit(n: DesignNode, p: Point, tolerance: number): boolean {
  if (!ready) return false
  return hit_test_json(hitNodeJson(n), p.x, p.y, Math.min(1000, tolerance))
}
type BinaryHitExports = {
  hit_test_device_f64?: (
    json: string,
    m0: number,
    m1: number,
    m2: number,
    m3: number,
    m4: number,
    m5: number,
    x: number,
    y: number,
    tolerance: number,
  ) => boolean
  hit_test_fill_device_f64?: (
    json: string,
    m0: number,
    m1: number,
    m2: number,
    m3: number,
    m4: number,
    m5: number,
    x: number,
    y: number,
  ) => boolean
}

type BinaryVectorEngine = VectorEngine & {
  text_hit_device_f64?: (
    node: string,
    m0: number,
    m1: number,
    m2: number,
    m3: number,
    m4: number,
    m5: number,
    x: number,
    y: number,
    tolerance: number,
  ) => boolean
}

function callHitDevice(
  nodeJson: string,
  point: Point,
  matrix: Matrix,
  zoom: number,
  tolerance: number,
): boolean {
  const m0 = matrix[0] * zoom
  const m1 = matrix[1] * zoom
  const m2 = matrix[2] * zoom
  const m3 = matrix[3] * zoom
  const m4 = (matrix[4] - point.x) * zoom
  const m5 = (matrix[5] - point.y) * zoom
  const fast = (designKernel as unknown as BinaryHitExports).hit_test_device_f64
  if (typeof fast === 'function') {
    return fast(nodeJson, m0, m1, m2, m3, m4, m5, 0, 0, tolerance)
  }
  return hit_test_device_json(nodeJson, JSON.stringify([m0, m1, m2, m3, m4, m5]), 0, 0, tolerance)
}

/** CSS-pixel hit tolerance, using the complete node-to-world affine transform.
 * Rebase at the pointer before scaling to retain precision far from the origin.
 */
export function kernelHitWorld(
  n: DesignNode,
  point: Point,
  matrix: Matrix,
  zoom: number,
  tolerance = 5,
): boolean {
  if (!ready) return false
  try {
    if (n.textPath && layoutEngine) {
      let json = textPathJsonCache.get(n)
      if (!json) {
        json = JSON.stringify(n)
        textPathJsonCache.set(n, json)
      }
      const binEngine = layoutEngine as BinaryVectorEngine
      if (typeof binEngine.text_hit_device_f64 === 'function') {
        return binEngine.text_hit_device_f64(
          json,
          matrix[0] * zoom,
          matrix[1] * zoom,
          matrix[2] * zoom,
          matrix[3] * zoom,
          (matrix[4] - point.x) * zoom,
          (matrix[5] - point.y) * zoom,
          0,
          0,
          tolerance,
        )
      }
      return JSON.parse(
        layoutEngine.text_geometry(json, deviceHitMatrix(point, matrix, zoom), 0, 0, tolerance),
      ).hit
    }
    return callHitDevice(hitNodeJson(n), point, matrix, zoom, tolerance)
  } catch {
    if (zoom > 16) {
      const clamped = 16
      try {
        return callHitDevice(hitNodeJson(n), point, matrix, clamped, tolerance * (clamped / zoom))
      } catch { return false }
    }
    return false
  }
}
function deviceHitMatrix(point: Point, matrix: Matrix, zoom: number): string {
  return JSON.stringify([
    matrix[0] * zoom,
    matrix[1] * zoom,
    matrix[2] * zoom,
    matrix[3] * zoom,
    (matrix[4] - point.x) * zoom,
    (matrix[5] - point.y) * zoom,
  ])
}
/** Fill geometry only: no selection halo and no paint/alpha approximation change. */
export function kernelFillWorld(
  n: DesignNode,
  point: Point,
  matrix: Matrix,
  zoom: number,
): boolean {
  if (!ready) return false
  const m0 = matrix[0] * zoom
  const m1 = matrix[1] * zoom
  const m2 = matrix[2] * zoom
  const m3 = matrix[3] * zoom
  const m4 = (matrix[4] - point.x) * zoom
  const m5 = (matrix[5] - point.y) * zoom
  const fast = (designKernel as unknown as BinaryHitExports).hit_test_fill_device_f64
  if (typeof fast === 'function') {
    return fast(hitNodeJson(n), m0, m1, m2, m3, m4, m5, 0, 0)
  }
  return hit_test_fill_device_json(hitNodeJson(n), JSON.stringify([m0, m1, m2, m3, m4, m5]), 0, 0)
}

export function kernelStrokeContours(n: DesignNode): Point[][][] {
  if (!ready) throw new Error('矢量内核尚未就绪')
  const cacheable = immutableDocument(n)
  let json = cacheable ? strokeContoursCache.get(n) : undefined
  if (json === undefined) {
    json = stroke_geometry_json(JSON.stringify(n))
    if (cacheable) strokeContoursCache.set(n, json)
  }
  return JSON.parse(json) as Point[][][]
}

/** Generic kernel geometry entry for local plugin compatibility; callers own validation. */
export function kernelGeometryJson(json: string): string {
  return designKernel.geometry_json(json)
}
export function kernelStrokePaths(n: DesignNode): string[] {
  const paths = kernelStrokeContours(n)
  return paths.map((cs) =>
    cs.map((ps) => (ps.length ? `M${ps.map((p) => `${p.x},${p.y}`).join('L')}Z` : '')).join(''),
  )
}

export type StrokeHandle = { index: number; contour: number; point: Point; normal: Point }
export function kernelStrokeHandles(n: DesignNode, index: number): StrokeHandle[] {
  if (!ready) return []
  return JSON.parse(stroke_handles_json(JSON.stringify(n), index))
}

// Both text damage and curved picking use the same outline in the active
// font environment. A retained node can outlive a different document's fonts.
// Mutable drafts can also change text or path data without changing identity.
function textGeometryBounds(engine: VectorEngine, n: DesignNode, basis: Matrix, key: string): Bounds | null {
  const cacheable = immutableDocument(n)
  const cached = cacheable ? textInkBoundsCache.get(n) : undefined
  if (cached?.epoch === geometryEpoch && cached.key === key) return cached.value
  const value = JSON.parse(
    engine.text_geometry(JSON.stringify(n), JSON.stringify(basis), 0, 0, 0),
  ).bounds as Bounds | null
  if (cacheable) textInkBoundsCache.set(n, { key, epoch: geometryEpoch, value })
  return value
}

/** Exact glyph ink bounds for a text node, returning `{ empty: true }` for
 * whitespace-only text and `null` when the WASM layout engine is unavailable. */
export function kernelTextInkBounds(
  n: DesignNode,
  matrix: Matrix = [1, 0, 0, 1, 0, 0],
): { bounds: Bounds } | { empty: true } | null {
  if (n.kind !== 'text') return null
  if (!n.text) return { empty: true }
  if (!ready || !layoutEngine) return null
  const reusable = matrix.every(Number.isFinite)
  const basis: Matrix = reusable ? [matrix[0], matrix[1], matrix[2], matrix[3], 0, 0] : matrix
  const key = basis.join(',')
  const positioned = (value: Bounds | null) => {
    if (!value) return { empty: true as const }
    return {
      bounds: reusable ? { ...value, x: value.x + matrix[4], y: value.y + matrix[5] } : value,
    }
  }
  try {
    return positioned(textGeometryBounds(layoutEngine, n, basis, key))
  } catch {
    return null
  }
}

// Only retain compact geometry. Count and key size together bound the
// additional cache even when a stroke contains thousands of control points.
const MAX_GEOMETRY_BOUNDS_LRU = 256
const MAX_GEOMETRY_KEY_UNITS = 8192
const geometryBoundsLru = new Map<string, Bounds | null>()

function callGeometryBounds(geomJson: string, basis: Matrix): Bounds | null {
  const fast = (designKernel as {
    geometry_bounds_affine?: (json: string, a: number, b: number, c: number, d: number, tx: number, ty: number) => Float64Array
  }).geometry_bounds_affine
  if (typeof fast === 'function' && basis.every(Number.isFinite)) {
    const out = fast(geomJson, basis[0], basis[1], basis[2], basis[3], basis[4], basis[5])
    return out.length === 4 ? { x: out[0], y: out[1], width: out[2], height: out[3] } : null
  }
  return JSON.parse(geometry_bounds_json(geomJson, JSON.stringify(basis))) as Bounds | null
}

export function kernelBounds(n: DesignNode, matrix: Matrix = [1, 0, 0, 1, 0, 0]): Bounds | null {
  if (!ready) return null
  // Translation commutes with exact path extrema. Reusing the linear part
  // avoids reparsing/rebounding every descendant during a parent drag.
  // Invalid matrices still go through the kernel's normal validation path.
  const reusable = matrix.every(Number.isFinite)
  const basis: Matrix = reusable ? [matrix[0], matrix[1], matrix[2], matrix[3], 0, 0] : matrix
  const key = basis.join(',')
  const positioned = (value: Bounds | null) => value && reusable
    ? { ...value, x: value.x + matrix[4], y: value.y + matrix[5] } : value
  if (n.textPath && layoutEngine) return positioned(textGeometryBounds(layoutEngine, n, basis, key))
  const cacheable = immutableDocument(n)
  const cached = cacheable ? boundsCache.get(n) : undefined
  if (cached?.key === key) return positioned(cached.value)
  const geomJson = geometryInput(n, cacheable)
  if (geomJson.length + key.length + 1 > MAX_GEOMETRY_KEY_UNITS) {
    const value = callGeometryBounds(geomJson, basis)
    if (cacheable) boundsCache.set(n, { key, value })
    return positioned(value)
  }
  const lruKey = `${key}\0${geomJson}`
  if (geometryBoundsLru.has(lruKey)) {
    const value = geometryBoundsLru.get(lruKey)!
    geometryBoundsLru.delete(lruKey)
    geometryBoundsLru.set(lruKey, value)
    if (cacheable) boundsCache.set(n, { key, value })
    return positioned(value)
  }
  const value = callGeometryBounds(geomJson, basis)
  if (cacheable) boundsCache.set(n, { key, value })
  geometryBoundsLru.set(lruKey, value)
  if (geometryBoundsLru.size > MAX_GEOMETRY_BOUNDS_LRU) {
    geometryBoundsLru.delete(geometryBoundsLru.keys().next().value!)
  }
  return positioned(value)
}

/** Only newly fitted, cacheable single-source guides are prepared in parallel.
 * Use exactly the node encoding used by bounds. Never send the document. */
export function stretchPreparationInput(n: DesignNode) {
  if (!n.network || n.vectorBrush?.mode !== 'stretch' || n.vectorBrush.layers?.length || n.dynamicStroke) return
  return geometryInput(n)
}

function geometryInput(n: DesignNode, cacheable = immutableDocument(n)): string {
  let json = cacheable ? geometryCache.get(n) : undefined
  if (!json) {
    json = JSON.stringify({
      id: n.id,
      kind: n.kind,
      width: n.width,
      height: n.height,
      network: n.network,
      vectorGeometry: n.vectorGeometry,
      vectorBrush: n.vectorBrush,
      dynamicStroke: n.dynamicStroke,
      // The vector-brush guide stores pressure on its hidden base stroke.
      // Bounds and hit testing must expand the same outline as SVG and tiles.
      ...((n.dynamicStroke || n.vectorBrush) && n.strokes.length ? {
        strokes: n.strokes.map(s => ({ ...s, paint: { ...s.paint, image: undefined, stops: [] } })),
      } : {}),
      radii: n.radii,
      cornerStyle: n.cornerStyle,
      cornerStyles: n.cornerStyles,
      smoothing: n.smoothing,
      arc: n.arc,
      cornerRadius: n.cornerRadius,
      pathOffset:n.pathOffset,
      points: n.points,
      innerRadius: n.innerRadius,
    })
    if (cacheable) geometryCache.set(n, json)
  }
  return json
}

export type VectorOffsetJoin = 'round' | 'square' | 'miter' | 'bevel'
export function kernelPrepareVectorOffset(node: DesignNode, amount: number, join: boolean | VectorOffsetJoin = 'round') {
  if (!ready) throw new Error('矢量内核尚未就绪')
  const resolved: VectorOffsetJoin = join === true ? 'square' : join === false ? 'round' : join
  return JSON.parse(vector_offset_edit_join_json(geometryInput(node), amount, resolved)) as { bounds: Bounds; geometry: VectorGeometry }
}
export function kernelSnapPoint(p: Point): Point {
  if (!ready) throw new Error('矢量内核尚未就绪')
  const binarySnap = (designKernel as { snap_pixel_f64?: (x: number, y: number) => Float64Array }).snap_pixel_f64
  if (typeof binarySnap === 'function') {
    const out = binarySnap(p.x, p.y)
    return { x: out[0], y: out[1] }
  }
  return JSON.parse(snap_pixel_json(JSON.stringify(p)))
}

type CachedWasmSpatial = {
  nodes: object
  pages: DesignDocument['pages']
  fonts: DesignDocument['fonts']
  pageId: string
  geometryEpoch: object
  index: WasmSpatialIndex
  ids: string[]
}
let cachedWasmSpatial: CachedWasmSpatial | undefined

export function releaseWasmSpatialIndex(): void {
  if (cachedWasmSpatial) {
    try { cachedWasmSpatial.index.free() } catch (error) { void error }
    cachedWasmSpatial = undefined
  }
}

/** Query conservative painter-ordered visible node IDs for `pageId` using the
 * WASM `TwoLevelLbvh` (`wasm32::simd128` 4-wide AABB culling) backed by one
 * bounded cached index per document snapshot. Returns `null` if WASM spatial
 * indexing is unavailable so callers can cleanly fall back to JS `SpatialIndex`. */
export function queryWasmViewportNodeIds(
  doc: DesignDocument,
  pageId: string,
  bounds: Bounds,
): string[] | null {
  if (!ready || typeof WasmSpatialIndex !== 'function') return null
  if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height) ||
      bounds.width < 0 || bounds.height < 0) return null
  const nodesKey = tableIdentity(doc)
  if (!cachedWasmSpatial ||
      cachedWasmSpatial.nodes !== nodesKey ||
      cachedWasmSpatial.pages !== doc.pages ||
      cachedWasmSpatial.fonts !== doc.fonts ||
      cachedWasmSpatial.pageId !== pageId ||
      cachedWasmSpatial.geometryEpoch !== geometryEpoch) {
    releaseWasmSpatialIndex()
    try {
      const index = componentBase && componentBase.engine === layoutEngine &&
          layoutEngine && componentBase.document === doc && typeof WasmSpatialIndex.from_engine === 'function'
        ? WasmSpatialIndex.from_engine(layoutEngine, pageId)
        : new WasmSpatialIndex(serializeDocumentJson(doc), pageId)
      // Resolve only visible slots. Eager conversion crosses the bindings
      // once per document node even when the viewport holds one small board.
      const ids = new Array<string>(index.node_count())
      cachedWasmSpatial = { nodes: nodesKey, pages: doc.pages, fonts: doc.fonts, pageId, geometryEpoch, index, ids }
    } catch (error) {
      void error
      return null
    }
  }
  const slots = cachedWasmSpatial.index.query_visible_slots(
    bounds.x,
    bounds.y,
    bounds.x + bounds.width,
    bounds.y + bounds.height,
  )
  const out = new Array<string>(slots.length)
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]
    const id = cachedWasmSpatial.ids[slot] ?? cachedWasmSpatial.index.node_id_at(slot)
    if (!id) return null
    cachedWasmSpatial.ids[slot] = id
    out[i] = id
  }
  return out
}

/** O(1) rigid root translation refit on the cached `WasmSpatialIndex`, avoiding
 * rebuilding child BLAS trees during interactive artboard drags. */
export function translateWasmSpatialRoot(
  previous: DesignDocument,
  next: DesignDocument,
  pageId: string,
  rootId: string,
  dx: number,
  dy: number,
): boolean {
  if (!cachedWasmSpatial ||
      cachedWasmSpatial.nodes !== tableIdentity(previous) ||
      cachedWasmSpatial.pages !== previous.pages ||
      cachedWasmSpatial.fonts !== previous.fonts ||
      cachedWasmSpatial.pageId !== pageId ||
      cachedWasmSpatial.geometryEpoch !== geometryEpoch) return false
  try {
    if (!cachedWasmSpatial.index.translate_root(rootId, dx, dy)) return false
    cachedWasmSpatial.nodes = tableIdentity(next)
    cachedWasmSpatial.pages = next.pages
    cachedWasmSpatial.fonts = next.fonts
    return true
  } catch (error) {
    void error
    releaseWasmSpatialIndex()
    return false
  }
}
