import type { Keyframe } from './animation'
import { rebaseNodeAnimations } from './animation-rebase'
import { createMain, definitionOwner, insertInstance, instanceOwner } from './components'
import { lowestCommonParent } from './commands/selection-command'
import { isProtectedPage, userPages } from './fig-document'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { framePlacementRight } from './frame-presets'
import { allParents, apply, bounds, boxPoints, multiply, translate, tryInverse, worldMatrix } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { clearNonLayoutSizing } from './layout-sizing'
import { uid, type DesignDocument, type DesignNode, type Matrix } from './model'
import { findComponentPage } from './component-pages'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'

export function sketchSymbolSelection(editor: Editor) {
  if (editor.readOnly) return []
  const ids = editor.topSelection()
  if (!ids.length || ids.length !== editor.topSelection(true).length) return []
  const doc = editor.state.doc, parents = editor.parentMap(doc)
  if (isProtectedPage(doc, editor.state.page)) return []
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (ids.some(id =>
    !parents.get(id) ||
    isEffectivelyLocked(doc, id, parents) ||
    protectedNodeReason(doc, id, protectedScope) !== null ||
    instanceOwner(doc, id) ||
    definitionOwner(doc, id, parents),
  )) return []
  return ids
}

export function sketchSourceInPlace(doc: DesignDocument, ids: readonly string[]) {
  if (ids.length !== 1 || doc.nodes[ids[0]]?.kind !== 'frame') return false
  const owner = doc.nodes[allParents(doc).get(ids[0])!]
  return !owner || owner.kind === 'section'
}

export function componentsPage(doc: DesignDocument) {
  const pages = userPages(doc)
  return findComponentPage(doc) ?? pages.find(page => ['Components', '组件', 'Symbols'].includes(page.name))
}

function adaptKeyframesToSymbolInstance(
  keyframes: Keyframe[] | undefined,
  instance: DesignNode,
  wrapped: boolean,
  origWidth: number,
  origHeight: number,
): void {
  if (!keyframes?.length) return
  const activeLayout = !!instance.layout && instance.layout.mode !== 'none'
  const sx = origWidth > 1e-6 ? instance.width / origWidth : 1
  const sy = origHeight > 1e-6 ? instance.height / origHeight : 1
  for (const kf of keyframes) {
    kf.value.kind = 'frame'
    delete kf.value.arc
    delete kf.value.cornerRadius
    delete kf.value.network
    delete kf.value.vectorGeometry
    if (!activeLayout) delete kf.value.layoutGap
    if (wrapped) {
      kf.value.fills = cloneValue(instance.fills)
      kf.value.strokes = cloneValue(instance.strokes)
      kf.value.effects = cloneValue(instance.effects)
      kf.value.radii = cloneValue(instance.radii)
      kf.value.smoothing = instance.smoothing
      kf.value.width = Math.abs(kf.value.width - origWidth) <= 1e-6 ? instance.width : Math.max(0.01, kf.value.width * sx)
      kf.value.height = Math.abs(kf.value.height - origHeight) <= 1e-6 ? instance.height : Math.max(0.01, kf.value.height * sy)
    }
  }
}

function remapMovedSymbolReferences(
  doc: DesignDocument,
  pageId: string,
  sourceId: string,
  ordered: readonly string[],
  instanceId: string,
  singleOrigSnapshot: { id: string; transform: Matrix; width: number; height: number } | undefined,
): void {
  const instance = doc.nodes[instanceId]
  if (!instance) return
  const replacedIds = new Set<string>([sourceId, ...ordered])
  const replacedUpper = new Set<string>([...replacedIds].map(id => id.toUpperCase()))

  // 1. Remap page animation tracks from the moved source/original node onto the in-place instance (#7487).
  if (doc.animations?.length) {
    const wrapped = !!singleOrigSnapshot && sourceId !== singleOrigSnapshot.id
    const animTargets = singleOrigSnapshot ? [singleOrigSnapshot.id, sourceId] : [sourceId, ...ordered]
    for (const clip of doc.animations) {
      if (clip.pageId !== pageId) continue
      if (clip.tracks.some(track => track.nodeId === instanceId)) continue
      const track = clip.tracks.find(item => animTargets.includes(item.nodeId))
      if (!track) continue
      const fromId = track.nodeId
      track.nodeId = instanceId
      if (singleOrigSnapshot && fromId === singleOrigSnapshot.id) {
        const invOrig = tryInverse(singleOrigSnapshot.transform)
        const rebase = invOrig ? multiply(instance.transform, invOrig) : undefined
        adaptKeyframesToSymbolInstance(
          track.keyframes,
          instance,
          wrapped,
          singleOrigSnapshot.width,
          singleOrigSnapshot.height,
        )
        adaptKeyframesToSymbolInstance(
          track.authoredKeyframes,
          instance,
          wrapped,
          singleOrigSnapshot.width,
          singleOrigSnapshot.height,
        )
        if (wrapped && track.properties?.size?.length) {
          const sx = singleOrigSnapshot.width > 1e-6 ? instance.width / singleOrigSnapshot.width : 1
          const sy = singleOrigSnapshot.height > 1e-6 ? instance.height / singleOrigSnapshot.height : 1
          for (const skf of track.properties.size) {
            skf.value = {
              width: Math.abs(skf.value.width - singleOrigSnapshot.width) <= 1e-6 ? instance.width : Math.max(0.01, skf.value.width * sx),
              height: Math.abs(skf.value.height - singleOrigSnapshot.height) <= 1e-6 ? instance.height : Math.max(0.01, skf.value.height * sy),
            }
          }
        }
        if (rebase && rebase.every(Number.isFinite)) {
          rebaseNodeAnimations(doc, [instanceId], rebase)
        }
      } else {
        adaptKeyframesToSymbolInstance(track.keyframes, instance, false, instance.width, instance.height)
        adaptKeyframesToSymbolInstance(track.authoredKeyframes, instance, false, instance.width, instance.height)
      }
    }
  }

  // 2. Remap reviews/annotations attached to the original node(s) onto the in-place instance.
  if (doc.reviews?.length) {
    for (const review of doc.reviews) {
      if (review.nodeId && replacedIds.has(review.nodeId)) {
        review.nodeId = instanceId
        review.pageId = pageId
      }
    }
  }

  // 3. Remap Sketch slice `sketchExportIncludedLayerIds` referencing the moved source/original node(s).
  for (const node of Object.values(doc.nodes)) {
    if (node.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(doc, node)
    if (!included.length) continue
    let changed = false
    const next = included.map(layerId => {
      if (replacedUpper.has(layerId.toUpperCase())) {
        changed = true
        return instanceId
      }
      return layerId
    })
    if (changed) setSliceIncludedLayerIds(doc, node, next)
  }
}

export function createSketchSymbol(doc: DesignDocument, ids: string[], pageId: string, name: string, destination: string, defaultPageName: string) {
  if (isProtectedPage(doc, pageId)) throw new Error('无法在受保护或只读页面上创建组件')
  if (destination && isProtectedPage(doc, destination)) throw new Error('目标组件页面不可写')
  const inPlace = sketchSourceInPlace(doc, ids)
  const parents = allParents(doc), parent = lowestCommonParent(doc, ids, parents, pageId)
  const page = doc.pages.find(item => item.id === pageId)!
  const siblings = doc.nodes[parent]?.children ?? page.children
  const selected = new Set(ids)
  const ordered: string[] = []
  const visit = (list: readonly string[]) => {
    for (const id of list) {
      if (selected.has(id)) ordered.push(id)
      const node = doc.nodes[id]
      if (node?.children.length) visit(node.children)
    }
  }
  visit(siblings)
  const singleOriginal = ordered.length === 1 ? doc.nodes[ordered[0]] : undefined
  const singleOrigSnapshot = singleOriginal
    ? {
        id: singleOriginal.id,
        transform: [...singleOriginal.transform] as Matrix,
        width: singleOriginal.width,
        height: singleOriginal.height,
      }
    : undefined
  const preservedSizing = singleOriginal?.sizing ? cloneValue(singleOriginal.sizing) : undefined
  const sourceId = createMain(doc, ordered, pageId)
  const source = doc.nodes[sourceId]
  source.name = name

  if (inPlace) return sourceId
  if (sourceId !== ordered[0] && (!source.layout || source.layout.mode === 'none')) {
    for (const childId of source.children) {
      const child = doc.nodes[childId]
      if (!child?.sizing) continue
      const cleaned = clearNonLayoutSizing(child.sizing)
      if (cleaned) child.sizing = cleaned
    }
  }
  let sourcePage = destination ? userPages(doc).find(item => item.id === destination) : componentsPage(doc)
  if (destination && !sourcePage) throw new Error('组件源页面已不存在')
  if (!sourcePage) {
    sourcePage = { id: uid(), name: defaultPageName, children: [], background: page.background }
    doc.pages.push(sourcePage)
  }
  const matrix = worldMatrix(doc, sourceId)
  const box = bounds(boxPoints({ x: 0, y: 0, width: source.width, height: source.height }).map(point => apply(matrix, point)))
  const right = framePlacementRight(doc, sourcePage.id)
  const x = Number.isFinite(right) ? right + 100 : 0
  const y = sourcePage.id === pageId ? box.y : 0

  const instanceId = insertInstance(doc, sourceId, pageId, { x: matrix[4], y: matrix[5] }, doc.nodes[parent] ? parent : undefined)
  const instance = doc.nodes[instanceId]
  instance.transform = [...source.transform]
  if (source.constraints) instance.constraints = cloneValue(source.constraints)
  const nextSizing = source.sizing ? cloneValue(source.sizing) : preservedSizing
  if (nextSizing) {
    instance.sizing = cloneValue(nextSizing)
    if (instance.instance) {
      instance.instance = {
        ...instance.instance,
        overrides: {
          ...instance.instance.overrides,
          $root: {
            ...(instance.instance.overrides.$root || {}),
            sizing: cloneValue(nextSizing),
          },
        },
      }
    }
  }
  if (source.variableModes) instance.variableModes = cloneValue(source.variableModes)
  delete instance.sketchTemplate
  siblings.pop()
  siblings.splice(siblings.indexOf(sourceId), 1, instanceId)

  source.transform = multiply(translate(x - box.x, y - box.y), matrix)
  delete source.constraints
  delete source.sizing
  sourcePage.children.push(sourceId)
  remapMovedSymbolReferences(doc, pageId, sourceId, ordered, instanceId, singleOrigSnapshot)
  return instanceId
}

/** Ghent 2026.4 remembers the last Create Component page per document. */
const destinationFallback = new Map<string, string>()
function destinationKey(documentId: string) {
  return `futureox.sketchSymbolDestination.${documentId}`
}
export function sketchSymbolDestination(documentId: string): string | undefined {
  try {
    if (typeof localStorage !== 'undefined') {
      const value = localStorage.getItem(destinationKey(documentId))
      if (value !== null) return value
      return undefined
    }
  } catch (error) { void error }
  return destinationFallback.get(documentId)
}
export function rememberSketchSymbolDestination(documentId: string, destination: string) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(destinationKey(documentId), destination)
      return
    }
  } catch (error) { void error }
  destinationFallback.set(documentId, destination)
}

const dialogs = new WeakMap<Editor, () => boolean>()

export function bindSketchSymbolDialog(editor: Editor, open: () => boolean) {
  dialogs.set(editor, open)
  return () => { if (dialogs.get(editor) === open) dialogs.delete(editor) }
}

export function requestSketchSymbolDialog(editor: Editor) {
  return dialogs.get(editor)?.()
}
