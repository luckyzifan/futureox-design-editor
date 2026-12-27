import { selectionCommandAdmission } from './commands/selection-command'
import { canEditBitmapSelection, canResizeBitmapToOriginalSize } from './bitmap-pixel-edit'
import { selectTopLevelCanvasIds } from './canvas-workflow-shortcuts'
import { lockedSelectionIds } from './canvas-menu-model'
import { componentSourceId, containingSymbolId } from './component-navigation'
import type { Editor } from './engine'
import { isProtectedPage } from './fig-document'
import { pageMoveRoots } from './layer-drop'
import { canAutoPinChild } from './layout-constraints'
import { container } from './model'
import { navigateSelection } from './selection-hierarchy'
import { canFitFrameContents, editableFrameCrop } from './selection-properties'
import { canEditSketchCorners } from './sketch-corner-commands'
import { canFlattenSelectionToBitmap, canSketchConvertToOutlines } from './sketch-flatten-bitmap'
import {
  canReduceImageSize,
  canRemoveImageBackground,
  canReplaceImageLayer,
  canReplaceImageWithFill,
  canTrimImageTransparency,
} from './sketch-image-commands'
import { assetLink } from './sketch-library-links'
import { canMakeSketchGrid } from './sketch-make-grid'
import { canApplyMaskImage } from './sketch-mask-actions'
import { canJoinSelectionPaths, canReverseSelectionOrder } from './sketch-path-commands'
import { canConvertToHotspot, canRemovePrototypeLinks, canSetPrototypeStart, sketchPreviewStart, sketchWireSources } from './sketch-prototype-actions'
import { canEditSketchPrototype } from './sketch-prototype-menu'
import { sendSelection } from './sketch-send'
import { canSizeToFill } from './sketch-sizing-commands'
import { sketchStackMenuState } from './sketch-stack-commands'
import { sketchSharedStyleMenuState } from './sketch-text-style'
import { canSetSketchThumbnail } from './sketch-thumbnail'
import { sketchAssetComponentId } from './sketch-variants'
import { sketchSelectionCommands } from './canvas-menu-model'
import { canSetSelectionFillRule } from './vector-fill-rule'

export type SketchMenuCapabilities = {
  canvas: boolean
  canInsert: boolean
  hasPageLayers: boolean
  canRenameAll: boolean
  hasTopLevelFrames: boolean
  hasNavigableFrames: boolean
  hasSelection: boolean
  mutable: boolean
  canEditSelection: boolean
  canFitFrame: boolean
  canSizeToFill: boolean
  canSendComponents: boolean
  canShowInAssets: boolean
  canResetOverrides: boolean
  canUnlinkLibrary: boolean
  canFillRule: boolean
  canSharedStyleCreate: boolean
  canSharedStyleLinked: boolean
  canSharedStyleLocal: boolean
  canSharedStyleReset: boolean
  canSharedStyleLibrary: boolean
  canSharedStyleCorners: boolean
  canSharedStyleTextOpts: boolean
  canEditCorners: boolean
  canReplaceImage: boolean
  canRemoveBg: boolean
  canTrimImage: boolean
  canReduceImage: boolean
  canReplaceImageFill: boolean
  canEditParentComponent: boolean
  canAutoPinSelection: boolean
  canAutoPinContents: boolean
  canTransform: boolean
  canJoinPaths: boolean
  canPathTools: boolean
  canReverseOrder: boolean
  canBoolean: boolean
  canFlatten: boolean
  canMaskSelection: boolean
  canMaskImage: boolean
  canIgnoreMask: boolean
  canFlattenBitmap: boolean
  canResizeOriginal: boolean
  canEditBitmap: boolean
  canOutlineStroke: boolean
  canConvertVector: boolean
  canText: boolean
  canPreviewPrototype: boolean
  canCreateInteraction: boolean
  canWirePrototype: boolean
  canProtoTrigger: boolean
  canProtoTriggerToggle: boolean
  canProtoAnimation: boolean
  canProtoEasing: boolean
  canProtoGoToTarget: boolean
  canProtoScroll: boolean
  canProtoViewport: boolean
  canProtoFixed: boolean
  canProtoVisibility: boolean
  canProtoVisibilityTrigger: boolean
  canSetPrototypeStart: boolean
  canConvertToHotspot: boolean
  canRemovePrototypeLinks: boolean
  canBringForward: boolean
  canSendBackward: boolean
  canMoveUp: boolean
  canMoveToFrame: boolean
  canSendTo: boolean
  canStack: boolean
  canStackWrap: boolean
  canAlign: boolean
  canDistribute: boolean
  canTidy: boolean
  canMakeGrid: boolean
  canSetThumbnail: boolean
  canSelectChildren: boolean
  canSelectParent: boolean
}

const VECTOR_OR_SHAPE_KINDS = new Set(['vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line'])

/** Computes Sketch native macOS/Linux/Win menu capabilities for the current
 * selection and workspace surface. When `canvasAvailable` is false (e.g. Assets
 * view, Home, modal dialog, busy, or active drag), every canvas-bound menu item
 * reports false so stale hidden-canvas selections never stay clickable (#5845). */
export function sketchMenuCapabilities(editor: Editor, canvasAvailable: boolean): SketchMenuCapabilities {
  const state = editor.state
  const canvas = canvasAvailable && !state.busy && !editor.interactionActive
  const doc = state.doc
  const page = doc.pages.find(item => item.id === state.page)
  const canInsert = canvas && !!page && !editor.readOnly && !isProtectedPage(doc, page.id)
  const hasPageLayers = canvas && Boolean(page?.children.length)
  const nodes = canvas ? state.selection.map(id => doc.nodes[id]).filter(Boolean) : []
  const hasSelection = canvas && nodes.length > 0
  const parents = canvas ? editor.parentMap(doc) : new Map<string, string>()
  const locks = hasSelection ? lockedSelectionIds(editor) : []
  const mutable = hasSelection && !editor.readOnly && locks.length === 0
  const topIds = hasSelection ? editor.topSelection() : []
  const singleTop = topIds.length === 1 ? doc.nodes[topIds[0]] : undefined

  const hasTopLevelFrames = canvas && selectTopLevelCanvasIds(doc, state.page).length > 0
  const hasNavigableFrames = canvas && Boolean(page?.children.some(id => {
    const child = doc.nodes[id]
    return Boolean(child?.visible && (child.kind === 'frame' || child.kind === 'section'))
  }))
  const canRenameAll = canvas && !editor.readOnly && (
    hasSelection ? (mutable && !nodes.some(node => node.instanceOrigin)) : hasPageLayers
  )

  const canEditSelection = hasSelection && (
    nodes.length > 1
      ? nodes.some(node => VECTOR_OR_SHAPE_KINDS.has(node.kind))
      : Boolean(
          componentSourceId(doc, nodes[0].id, parents) ||
          (!nodes[0].component && editableFrameCrop(editor)) ||
          (!container(nodes[0]) && nodes[0].kind !== 'text' && nodes[0].kind !== 'slice') ||
          nodes[0].children.length,
        )
  )

  const canFitFrame = mutable && Boolean(singleTop && canFitFrameContents(doc, singleTop, true))
  const canSizeToFillSelection = mutable && canSizeToFill(doc, topIds, parents)

  const sendable = canvas ? sendSelection(editor) : undefined
  const canSendComponents = Boolean(sendable?.components)
  const canSendTo = Boolean(sendable)

  const componentId = singleTop?.componentSet ? singleTop.id
    : singleTop?.component ? singleTop.id
      : singleTop?.instance?.componentId
  const assetSourceId = componentId ? sketchAssetComponentId(doc, componentId) : undefined
  const canShowInAssets = hasSelection && Boolean(assetSourceId && doc.nodes[assetSourceId]?.component)
  const canResetOverrides = mutable && nodes.length === 1 && Boolean(nodes[0].instance)
  const unlinkSourceId = singleTop?.component ? singleTop.id : singleTop?.instance?.componentId
  const canUnlinkLibrary = mutable && Boolean(unlinkSourceId && assetLink(editor.authoredDocument, 'symbols', unlinkSourceId))

  const sharedStyle = hasSelection ? sketchSharedStyleMenuState(editor) : { kind: 'none' as const, linked: false, library: false, overridden: false }
  const canSharedStyleCreate = mutable && sharedStyle.kind !== 'none'
  const canSharedStyleLinked = hasSelection && sharedStyle.linked
  const canSharedStyleLocal = mutable && sharedStyle.linked && !sharedStyle.library
  const canSharedStyleReset = mutable && sharedStyle.linked && sharedStyle.overridden
  const canSharedStyleLibrary = mutable && sharedStyle.linked && sharedStyle.library
  const canSharedStyleCorners = mutable && sharedStyle.kind === 'layer' && sharedStyle.linked && !sharedStyle.library
  const canSharedStyleTextOpts = mutable && sharedStyle.kind === 'text' && sharedStyle.linked && !sharedStyle.library

  const canEditParentComponent = hasSelection && nodes.length === 1 && Boolean(containingSymbolId(doc, nodes[0].id, parents))
  const canAutoPinSelection = mutable && topIds.some(id => {
    const target = doc.nodes[id]
    const parent = doc.nodes[parents.get(id) ?? '']
    return Boolean(target && parent && canAutoPinChild(parent, target))
  })
  const canAutoPinContents = mutable && topIds.some(id => {
    const target = doc.nodes[id]
    return Boolean(target && target.children.some(childId => {
      const child = doc.nodes[childId]
      return Boolean(child && canAutoPinChild(target, child))
    }))
  })

  const canTransform = mutable && nodes.length === 1 && nodes[0].kind !== 'slice'
  const canPathTools = mutable && nodes.some(node => VECTOR_OR_SHAPE_KINDS.has(node.kind))
  const canBoolean = mutable && nodes.length >= 2 && selectionCommandAdmission(doc, state.selection, 'wrap', parents).ok
  const canFlatten = mutable && !nodes.some(node =>
    (node.kind === 'text' && !node.text.trim().length) || node.kind === 'slice' || node.instance || node.component || node.componentSet)
  const canMaskSelection = mutable && topIds.length > 0 &&
    !(state.selection.length > 1 && topIds.length < 2) &&
    !topIds.some(id => {
      const target = doc.nodes[id]
      return !target || target.kind === 'slice' || target.kind === 'section' || Boolean(target.componentSet)
    }) &&
    (topIds.length !== 1 || Boolean(doc.nodes[topIds[0]] && !doc.nodes[topIds[0]].instanceOrigin && (doc.nodes[topIds[0]].visible || doc.nodes[topIds[0]].mask)))
  const canIgnoreMask = mutable && topIds.some(id => {
    const target = doc.nodes[id]
    return Boolean(target && !target.mask && !target.instanceOrigin)
  })
  const canConvertVector = mutable &&
    !nodes.some(node => container(node) || node.kind === 'text' || node.kind === 'slice') &&
    !nodes.every(node => node.kind === 'vector')

  const canText = mutable && nodes.some(node => node.kind === 'text')

  const wireSources = canvas ? sketchWireSources(editor) : []
  const canPreviewPrototype = canvas && Boolean(sketchPreviewStart(doc, state.page, state.selection[0]))
  const canWirePrototype = canvas && !editor.readOnly && wireSources.length > 0
  const canCreateInteraction = canvas && !editor.readOnly && (!state.selection.length || wireSources.length > 0)
  const canProtoTrigger = canWirePrototype && canEditSketchPrototype(editor, 'sketch-trigger-tap')
  const canProtoTriggerToggle = canWirePrototype && canEditSketchPrototype(editor, 'sketch-trigger-toggle')
  const canProtoAnimation = canWirePrototype && canEditSketchPrototype(editor, 'sketch-animation-dissolve')
  const canProtoEasing = canWirePrototype && canEditSketchPrototype(editor, 'sketch-easing-linear')
  const canProtoGoToTarget = canWirePrototype && canEditSketchPrototype(editor, 'sketch-go-to-target')
  const canProtoScroll = canWirePrototype && canEditSketchPrototype(editor, 'sketch-scroll-vertical')
  const canProtoViewport = canWirePrototype && canEditSketchPrototype(editor, 'sketch-viewport-frame')
  const canProtoFixed = canWirePrototype && canEditSketchPrototype(editor, 'sketch-scroll-fixed')
  const canProtoVisibility = canWirePrototype && canEditSketchPrototype(editor, 'sketch-visibility-show')
  const canProtoVisibilityTrigger = canWirePrototype && canEditSketchPrototype(editor, 'sketch-visibility-hover')

  const orderState = mutable ? sketchSelectionCommands(editor) : { canBringForward: false, canSendBackward: false }
  const moveRoots = mutable ? pageMoveRoots(doc, state.page, state.selection, parents, true) : undefined
  const canMoveUp = Boolean(moveRoots?.some(id => parents.get(id) !== state.page))
  const canMoveToFrame = Boolean(moveRoots?.some(id => {
    let cursor = parents.get(id)
    if (!cursor || cursor === state.page) return false
    const immediate = doc.nodes[cursor]
    if (!immediate) return false
    if (immediate.kind === 'frame' && parents.get(immediate.id) === state.page) return false
    while (cursor && cursor !== state.page) {
      const ancestor = doc.nodes[cursor]
      if (!ancestor) return false
      if (ancestor.kind === 'frame' && parents.get(ancestor.id) === state.page) return true
      cursor = parents.get(cursor)
    }
    return false
  }))

  const stackState = mutable ? sketchStackMenuState(editor) : { active: false, wrap: false }
  const canStack = mutable && stackState.active
  const canStackWrap = canStack && Boolean(stackState.wrap)

  return {
    canvas,
    canInsert,
    hasPageLayers,
    canRenameAll,
    hasTopLevelFrames,
    hasNavigableFrames,
    hasSelection,
    mutable,
    canEditSelection,
    canFitFrame,
    canSizeToFill: canSizeToFillSelection,
    canSendComponents,
    canShowInAssets,
    canResetOverrides,
    canUnlinkLibrary,
    canFillRule: canvas && !editor.readOnly && canSetSelectionFillRule(editor),
    canSharedStyleCreate,
    canSharedStyleLinked,
    canSharedStyleLocal,
    canSharedStyleReset,
    canSharedStyleLibrary,
    canSharedStyleCorners,
    canSharedStyleTextOpts,
    canEditCorners: canvas && !editor.readOnly && canEditSketchCorners(editor),
    canReplaceImage: canvas && !editor.readOnly && canReplaceImageLayer(editor),
    canRemoveBg: canvas && !editor.readOnly && canRemoveImageBackground(editor),
    canTrimImage: canvas && !editor.readOnly && canTrimImageTransparency(editor),
    canReduceImage: canvas && !editor.readOnly && canReduceImageSize(editor),
    canReplaceImageFill: canvas && !editor.readOnly && canReplaceImageWithFill(editor),
    canEditParentComponent,
    canAutoPinSelection,
    canAutoPinContents,
    canTransform,
    canJoinPaths: canvas && !editor.readOnly && canJoinSelectionPaths(editor),
    canPathTools,
    canReverseOrder: canvas && !editor.readOnly && canReverseSelectionOrder(editor),
    canBoolean,
    canFlatten,
    canMaskSelection,
    canMaskImage: canvas && !editor.readOnly && canApplyMaskImage(editor),
    canIgnoreMask,
    canFlattenBitmap: canvas && !editor.readOnly && canFlattenSelectionToBitmap(editor),
    canResizeOriginal: canvas && !editor.readOnly && canResizeBitmapToOriginalSize(editor),
    canEditBitmap: canvas && !editor.readOnly && canEditBitmapSelection(editor),
    canOutlineStroke: canvas && !editor.readOnly && canSketchConvertToOutlines(editor),
    canConvertVector,
    canText,
    canPreviewPrototype,
    canCreateInteraction,
    canWirePrototype,
    canProtoTrigger,
    canProtoTriggerToggle,
    canProtoAnimation,
    canProtoEasing,
    canProtoGoToTarget,
    canProtoScroll,
    canProtoViewport,
    canProtoFixed,
    canProtoVisibility,
    canProtoVisibilityTrigger,
    canSetPrototypeStart: canvas && !editor.readOnly && canSetPrototypeStart(editor),
    canConvertToHotspot: canvas && !editor.readOnly && canConvertToHotspot(editor),
    canRemovePrototypeLinks: canvas && !editor.readOnly && canRemovePrototypeLinks(editor),
    canBringForward: mutable && orderState.canBringForward,
    canSendBackward: mutable && orderState.canSendBackward,
    canMoveUp,
    canMoveToFrame,
    canSendTo,
    canStack,
    canStackWrap,
    canAlign: mutable && selectionCommandAdmission(doc, state.selection, 'align', parents).ok,
    canDistribute: mutable && selectionCommandAdmission(doc, state.selection, 'distribute', parents).ok,
    canTidy: mutable && topIds.length >= 2,
    canMakeGrid: canvas && !editor.readOnly && canMakeSketchGrid(editor),
    canSetThumbnail: canvas && !editor.readOnly && canSetSketchThumbnail(editor),
    canSelectChildren: hasSelection && Boolean(navigateSelection(doc, state.page, state.selection, 'children', parents, true)),
    canSelectParent: hasSelection && Boolean(navigateSelection(doc, state.page, state.selection, 'parent', parents, true)),
  }
}
