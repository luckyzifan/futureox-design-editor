import { canDetachSketchSymbols } from './sketch-detach'
import { interfacePreference, type UiMode } from './interface-preference'
import { figmaDevMode } from './figma-dev-mode'
import { figmaDrawMode } from './figma-toolbelt'
import { canvasCommandLabel, canvasText } from './canvas-interface-messages'
import { booleanOperationLabel } from './property-interface-messages'
import type { Editor } from './engine'
import type { EditorCommand } from './editor-commands'
import { container, type DesignDocument, type DesignNode, type Point } from './model'
import { maskGroupMaskChild } from './mask-mode'
import { strokeHasInk } from './stroke-ink'
import { realPages } from './fig-document'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { formatShortcutCombo, shortcutLabel, shortcutLabels, shortcutPlatform, type ShortcutAction, type ShortcutContext } from './shortcut-profiles'
import { getShortcutProfile, isShortcutProfileExplicit } from './shortcut-preference'
import { desktopBridge } from './desktop'
import { selectionCommandAdmission } from './commands/selection-command'
import { alignmentAvailability, alignmentCommandIds, alignmentCommands } from './alignment-availability'
import { canMakeSketchGrid } from './sketch-make-grid'
import { selectedPaintSwap } from './sketch-paint-commands'
import { selectTopLevelCanvasIds } from './canvas-workflow-shortcuts'
import { canReplaceSketchSelection } from './sketch-replace-selection'
import { sketchFrameMovePlan } from './sketch-hierarchy-commands'
import { sketchLayoutShown } from './sketch-canvas-grids'
import { pageMoveRoots } from './layer-drop'
import { componentSourceId, containingSymbolId } from './component-navigation'
import { canCloseSelectionPath, canJoinSelectionPaths, canOpenSelectionPath, canReverseSelectionOrder } from './sketch-path-commands'
import { canFlattenSelectionToBitmap, canSketchConvertToOutlines } from './sketch-flatten-bitmap'
import { canEditBitmapSelection, canResizeBitmapToOriginalSize } from './bitmap-pixel-edit'
import { canRotateCopies } from './sketch-rotate-copies'
import { canFitFrameContents, editableFrameCrop } from './selection-properties'
import { multiEditVariantsStatus } from './multi-edit-variants'
import { sketchComponentAction, sketchComponentActionLabel } from './sketch-variants'
import { canChangeSketchContainer } from './sketch-sections'
import { isExternalLibraryComponent } from './component-push-detach'
import { isVectorEditableNode } from './vector-editing-depth'
import { isFigmaVectorOperationNode, splitVectorPaths } from './vector-split-paths'
import { sketchActionCommandLabel } from './tool-registry'
import { definitionOwner, instanceHasChanges } from './components'
import { sketchSelectivePasteCommandIds, sketchSelectivePasteSpecs } from './sketch-selective-paste'
import { hasActiveCodePreview } from './code-preview-session'
import { canSizeToFill } from './sketch-sizing-commands'
import { canSetSketchThumbnail, isSelectionSketchThumbnail } from './sketch-thumbnail'
import { isSketchHotspot } from './sketch-hotspot'
import { navigateSelection } from './selection-hierarchy'
import { canConvertToHotspot, canRemovePrototypeLinks, canSetPrototypeStart } from './sketch-prototype-actions'
import {
  canReduceImageSize,
  canRemoveImageBackground,
  canReplaceImageLayer,
  canReplaceImageWithFill,
  canTrimImageTransparency,
  isImageLayer,
} from './sketch-image-commands'
import { canApplyMaskImage } from './sketch-mask-actions'
import {
  populateSketchStandardContextItems,
  SKETCH_MASK_MODE_COMMANDS,
  SKETCH_TEXT_SUBMENU_COMMANDS,
} from './sketch-context-menu-items'

export type CanvasMenuItem = { command: EditorCommand; label: string; group: string; disabled?: boolean; shortcut?: string; danger?: boolean; checked?: boolean }
export type ContextMenuOrigin = 'canvas' | 'empty-canvas' | 'layers' | 'inspector'
/** Dev Mode is read-only: right-click exposes inspect, copy, export and locate only. */
const FIGMA_DEV_MODE_MENU_COMMANDS = new Set<EditorCommand>([
  'copy', 'copy-properties', 'copy-fills', 'copy-strokes', 'copy-effects',
  'copy-as-svg', 'copy-as-png', 'copy-as-css', 'copy-as-text', 'copy-as-html',
  'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose', 'copy-link',
  'check-designs', 'go-to-main-component', 'export-selected',
  'select-all', 'select-inverse', 'select-matching', 'select-properties', 'select-fill',
  'select-stroke', 'select-effect', 'select-text', 'select-font', 'select-instance',
  'zoom-selection', 'center-selection', 'zoom-fit', 'zoom-100',
  'zoom-next-frame', 'zoom-previous-frame', 'next-page', 'previous-page',
])
export function lockedSelectionIds(editor: Editor): string[] {
  const doc = editor.state.doc, parents = editor.parentMap(), locked = new Set<string>()
  for (const selected of editor.state.selection) {
    let id: string | undefined = selected
    while (id && doc.nodes[id]) { if (doc.nodes[id].locked) locked.add(id); id = parents.get(id) }
  }
  return [...locked]
}
function menuSelection(editor: Editor) {
  const { doc, selection, busy, page } = editor.state, nodes = selection.map((id) => doc.nodes[id]).filter(Boolean)
  const roots = editor.topSelection(), parents = editor.parentMap(), locks = lockedSelectionIds(editor)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const pageProtected = isProtectedPage(doc, page)
  const selectionProtected = pageProtected || selection.some((id) => protectedNodeReason(doc, id, protectedScope) !== null)
  const pageWritable = !editor.readOnly && !pageProtected && !busy && !editor.interactionActive
  const selectionWritable = !editor.readOnly && !selectionProtected && !busy && !editor.interactionActive
  const mutable = !!roots.length && !locks.length && selectionWritable
  return { doc, selection, busy, nodes, roots, parents, locks, pageProtected, selectionProtected, pageWritable, selectionWritable, mutable }
}
export function canEditMenuSelection(editor: Editor) {
  return menuSelection(editor).mutable
}
function canUngroupMenuNodes(doc: DesignDocument, nodes: readonly DesignNode[]) {
  return nodes.length > 0 && nodes.every(n => (['group', 'frame', 'section'].includes(n.kind) || n.booleanOperation) &&
    !n.component && !n.instance && !n.componentSet && !n.instanceOrigin && !isSketchHotspot(doc, n))
}
function canDetachFigmaMenuNodes(nodes: readonly DesignNode[]) {
  return nodes.length > 0 && nodes.every(n => !!n.instance && !n.instanceOrigin)
}
export function nativeEditorMenuAvailability(editor: Editor, mode: UiMode, canvasAvailable: boolean) {
  const blocked = !canvasAvailable || editor.state.busy || editor.interactionActive
  const state = !blocked && editor.state.selection.length ? menuSelection(editor) : null
  const devReadOnly = mode === 'figma' && figmaDevMode()
  const historyWritable = !blocked && !editor.readOnly && !isProtectedPage(editor.state.doc, editor.state.page) && !state?.selectionProtected
  const mutable = !!state?.mutable && !devReadOnly
  const nodes = state?.nodes ?? []
  const sketchDetach = mutable && mode === 'sketch' && canDetachSketchSymbols(editor)
  const splitNode = mode === 'figma' && state?.mutable && !devReadOnly && state.roots.length === 1
    ? state.doc.nodes[state.roots[0]] : undefined
  return {
    undo: historyWritable && editor.canUndo,
    redo: historyWritable && editor.canRedo,
    copy: !!nodes.length,
    cut: mutable,
    delete: mutable,
    rename: mutable && nodes.length > 0,
    group: mutable,
    ungroup: mutable && !!state && canUngroupMenuNodes(state.doc, nodes),
    'detach-instance': mode === 'sketch' ? sketchDetach : mutable && canDetachFigmaMenuNodes(nodes),
    'sketch-detach-all-contents': sketchDetach,
    'mask-image': mode === 'sketch' && mutable && canApplyMaskImage(editor),
    'copy-as-png': !!nodes.length,
    'copy-as-svg': !!nodes.length,
    'copy-as-css': !!nodes.length,
    'copy-as-html': !!nodes.length,
    'copy-as-tailwind': !!nodes.length,
    'copy-as-swiftui': !!nodes.length,
    'copy-as-compose': !!nodes.length,
    'copy-properties': nodes.length === 1,
    'sketch-copy-css': mode === 'sketch' && !!nodes.length,
    'sketch-copy-layer-id': mode === 'sketch' && !!nodes.length,
    'split-vector': splitVectorPaths(splitNode) !== null,
    'simplify-vector': isFigmaVectorOperationNode(splitNode, state?.doc),
  }
}
export function canvasMenuItems(editor: Editor, context: ShortcutContext = { profile: getShortcutProfile(), platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode: interfacePreference.getSnapshot().uiMode, figmaDraw: interfacePreference.getSnapshot().uiMode === 'figma' && figmaDrawMode(), figmaDev: interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode(), profileExplicit: isShortcutProfileExplicit() }): CanvasMenuItem[] {
  const { doc, selection, busy, nodes, roots, parents, locks, pageWritable, selectionWritable, mutable } = menuSelection(editor)
  const devReadOnly = context.uiMode === 'figma' && figmaDevMode()
  const hasInstanceChild = nodes.some(n => !!n.instanceOrigin)
  const structurallyMutable = mutable && !hasInstanceChild
  // Desktop Figma order: clipboard, copy/paste as, stacking, group/frame,
  // auto layout, component, show/lock, flip, geometry, then extras.
  const items: CanvasMenuItem[] = []
  if (nodes.length) items.push(
    { command: 'copy', label: '复制', group: 'clipboard', disabled: busy || editor.interactionActive },
    { command: 'cut', label: '剪切', group: 'clipboard', disabled: !structurallyMutable },
    { command: 'paste-here', label: '粘贴到此处', group: 'clipboard', disabled: !selectionWritable || locks.length > 0 || hasInstanceChild },
    { command: 'paste-in-place', label: '粘贴到原位', group: 'clipboard', disabled: !selectionWritable || locks.length > 0 || hasInstanceChild },
    { command: 'paste-to-replace', label: '粘贴替换', group: 'clipboard', disabled: !structurallyMutable },
    { command: 'paste-over-selection', label: '覆盖粘贴（保留目标）', group: 'clipboard', disabled: !structurallyMutable },
    { command: 'duplicate', label: '创建副本', group: 'clipboard', disabled: !structurallyMutable },
    { command: 'delete', label: '删除', group: 'clipboard', disabled: !structurallyMutable, danger: true },
    { command:'copy-properties',label:'复制属性',group:'copy-as',disabled:nodes.length!==1||busy },
    { command:'paste-properties',label:'粘贴属性',group:'copy-as',disabled:!mutable },
    { command:'copy-fills',label:'复制填充',group:'copy-as',disabled:nodes.length!==1||busy },
    { command:'copy-strokes',label:'复制描边',group:'copy-as',disabled:nodes.length!==1||busy },
    { command:'copy-effects',label:'复制效果',group:'copy-as',disabled:nodes.length!==1||busy },
    { command: 'copy-as-png', label: '复制为 PNG', group: 'copy-as', disabled: busy || editor.interactionActive },
    { command: 'copy-as-svg', label: '复制为 SVG', group: 'copy-as', disabled: busy || editor.interactionActive },
    { command: 'copy-as-html', label: '复制为 HTML', group: 'copy-as', disabled: busy || editor.interactionActive },
    { command: 'copy-as-tailwind', label: '复制 Tailwind CSS', group: 'copy-as', disabled: busy || editor.interactionActive },
    { command: 'copy-as-swiftui', label: '复制 SwiftUI 代码', group: 'copy-as', disabled: busy || editor.interactionActive },
    { command: 'copy-as-compose', label: '复制 Compose 代码', group: 'copy-as', disabled: busy || editor.interactionActive },
    ...(() => {
      const orderState = sketchSelectionCommands(editor)
      return [
        { command: 'bring-to-front' as const, label: '置于顶层', group: 'order', disabled: !orderState.canBringForward },
        { command: 'bring-forward' as const, label: '向上一层', group: 'order', disabled: !orderState.canBringForward },
        { command: 'send-backward' as const, label: '向下一层', group: 'order', disabled: !orderState.canSendBackward },
        { command: 'send-to-back' as const, label: '置于底层', group: 'order', disabled: !orderState.canSendBackward },
      ]
    })(),
    { command: 'group', label: '编组', group: 'structure', disabled: !structurallyMutable },
    { command: 'frame-selection', label: '创建选区画板', group: 'structure', disabled: !structurallyMutable },
  )
  if (canUngroupMenuNodes(doc, nodes))
    items.push({ command: 'ungroup', label: '解除编组', group: 'structure', disabled: !structurallyMutable })
  if (nodes.length) items.push({ command: 'flatten', label: '展平', group: 'structure', disabled: !structurallyMutable || nodes.some(n => (n.kind === 'text' && !n.text.trim().length) || n.kind === 'slice' || !!n.instance || !!n.instanceOrigin || !!n.component || !!n.componentSet || isSketchHotspot(doc, n)) })
  const allAutoLayout = nodes.length > 0 && nodes.every(n => n.layout?.mode && n.layout.mode !== 'none')
  const sectionLayoutBlocked = context.uiMode === 'sketch'
    ? nodes.length > 1 && nodes.some(n => n.kind === 'section')
    : nodes.some(n => n.kind === 'section')
  const layoutBlocked = !structurallyMutable || sectionLayoutBlocked || nodes.some(n => n.kind === 'slice' || isSketchHotspot(doc, n)) ||
    (context.uiMode === 'sketch' && (allAutoLayout ? nodes.some(n => !!n.instance) : nodes.length === 1 && !!nodes[0].instance))
  if (nodes.length && !allAutoLayout) items.push({ command: 'auto-layout', label: '添加自动布局', group: 'layout', disabled: layoutBlocked })
  if (allAutoLayout) items.push({ command: 'remove-auto-layout', label: '移除自动布局', group: 'layout', disabled: layoutBlocked })
  if (nodes.length) items.push(
    {
      command: 'create-component',
      label: '创建组件',
      group: 'component',
      disabled: !structurallyMutable || nodes.some(n => n.kind === 'section' || n.kind === 'slice' || isSketchHotspot(doc, n) || !!n.instanceOrigin || !!definitionOwner(doc, n.id, parents)),
    },
    { command: 'detach-instance', label: '分离实例', group: 'component', disabled: !mutable || !canDetachFigmaMenuNodes(nodes) },
    locks.length ? { command: 'unlock-selection', label: locks.some((id) => !selection.includes(id)) ? '解锁图层及父级' : '解锁图层', group: 'visibility', disabled: !selectionWritable || hasInstanceChild }
      : { command: 'lock-selection', label: '锁定图层', group: 'visibility', disabled: !selectionWritable || hasInstanceChild },
    nodes.every((n) => n.visible) ? { command: 'hide-selection', label: '隐藏图层', group: 'visibility', disabled: !selectionWritable || locks.length > 0 }
      : { command: 'show-selection', label: '显示图层', group: 'visibility', disabled: !selectionWritable || locks.length > 0 },
    { command: 'flip-horizontal', label: '水平翻转', group: 'transform', disabled: !structurallyMutable },
    { command: 'flip-vertical', label: '垂直翻转', group: 'transform', disabled: !structurallyMutable },
    { command: 'rotate-180', label: '旋转 180°', group: 'transform', disabled: !structurallyMutable },
    { command: 'rotate-90-left', label: '向左旋转 90°', group: 'transform', disabled: !structurallyMutable },
    { command: 'rotate-90-right', label: '向右旋转 90°', group: 'transform', disabled: !structurallyMutable },
  )
  if (nodes.length && nodes.every((n) => !container(n) && n.kind !== 'text' && n.kind !== 'vector' && n.kind !== 'slice' && !isSketchHotspot(doc, n))) items.push({ command: 'convert-vector', label: '转换为矢量', group: 'geometry', disabled: !structurallyMutable })
  if (canResizeBitmapToOriginalSize(editor)) {
    items.push({ command: 'resize-to-original-size', label: '原始尺寸', group: 'transform', disabled: !mutable })
  }
  if (context.uiMode === 'sketch' && canEditBitmapSelection(editor)) {
    items.push({ command: 'edit-bitmap', label: '编辑位图', group: 'geometry', disabled: !mutable })
  }
  if (context.uiMode === 'figma' && canFlattenSelectionToBitmap(editor)) {
    items.push({ command: 'flatten-to-bitmap', label: '光栅化所选内容', group: 'geometry', disabled: !mutable })
  }
  const singleImage = nodes.length === 1 && nodes[0].fills.filter(fill => fill.visible && fill.kind === 'image' && typeof fill.image === 'string').length === 1
  if (singleImage) items.push(
    { command: 'image-expand', label: '按比例扩图…', group: 'geometry', disabled: !mutable },
    { command: 'image-vectorize', label: '位图转可编辑矢量…', group: 'geometry', disabled: !mutable },
  )
  if (context.uiMode === 'sketch') {
    if (nodes.length) items.push({ command: 'outline-stroke', label: '轮廓化', group: 'geometry', disabled: !mutable || !canSketchConvertToOutlines(editor) })
  } else if (nodes.length &&
             nodes.every((n) => !n.instanceOrigin && n.kind !== 'slice' && (n.kind === 'text' ? n.text.trim().length > 0 : (!n.component && !n.instance && !n.componentSet))) &&
             nodes.some((n) => (n.kind === 'text' && n.text.trim().length > 0) || n.strokes.some((stroke) => strokeHasInk(n, stroke))))
    items.push({ command: 'outline-stroke', label: '轮廓化描边', group: 'geometry', disabled: !mutable })
  const maskable = nodes.length > 0 && nodes.every(n => n.kind !== 'slice' && n.kind !== 'section' && !n.componentSet && !n.instanceOrigin && !isSketchHotspot(doc, n))
  const singleMask = nodes.length === 1 && maskable && (nodes[0].visible || nodes[0].mask)
  const maskGroup = nodes.length === 1 ? maskGroupMaskChild(doc, nodes[0]) : undefined
  if (nodes.length) items.push({
    command: 'mask-selection', label: singleMask && (nodes[0].mask || maskGroup) ? '移除蒙版' : '用作蒙版', group: 'geometry',
    disabled: !structurallyMutable || !maskable || (roots.length < 2 && !singleMask),
  })
  if (context.uiMode === 'sketch' && nodes.length) {
    items.push({ command: 'mask-image', label: '蒙版图像', group: 'geometry',
      disabled: !mutable || !canApplyMaskImage(editor) })
    items.push({ command: 'fit-frame-content', label: '调整尺寸以适应内容', group: 'geometry',
      disabled: !mutable || roots.length !== 1 || !canFitFrameContents(doc, doc.nodes[roots[0]], true) })
    items.push({ command: 'sketch-move-to-frame', label: '移到画框', group: 'order',
      disabled: !mutable || !sketchFrameMovePlan(editor) })
    items.push({ command: 'section-selection', label: '编组为分区', group: 'structure',
      disabled: !mutable || !selectionCommandAdmission(doc, selection, 'section-wrap', parents).ok })
    items.push({ command: 'sketch-container-section', label: '转换为分区', group: 'structure',
      disabled: !mutable || roots.every(id => doc.nodes[id].kind === 'section') ||
        roots.some(id => !canChangeSketchContainer(doc, doc.nodes[id], doc.nodes[parents.get(id)!], 'section')) })
    const maskChainTargets = roots.filter(id => {
      const n = doc.nodes[id]
      return !!n && !n.instanceOrigin && !n.mask && n.kind !== 'slice' && !isSketchHotspot(doc, n)
    })
    const canIgnoreMask = structurallyMutable && maskChainTargets.length > 0
    items.push({
      command: 'ignore-underlying-mask', label: '忽略底层蒙版', group: 'geometry',
      disabled: !canIgnoreMask,
      checked: maskChainTargets.length > 0 && maskChainTargets.every(id => doc.nodes[id]?.maskChain === 'break'),
    })
  }
  const namingGroup = context.uiMode === 'figma' ? 'structure' : 'naming'
  if (nodes.length) items.push({ command: 'rename', label: nodes.length > 1 ? '批量重命名…' : '重命名', group: namingGroup, disabled: busy || editor.interactionActive || !mutable || (nodes.length > 1 && nodes.some(n => n.instanceOrigin)) })
  if (nodes.length && nodes.every(n => n.kind === 'frame' && !n.component && !n.instance && !n.componentSet)) {
    const canConvert = roots.length > 0 && roots.every(id => {
      const node = doc.nodes[id]
      const parentId = parents.get(id)
      return !!node && canChangeSketchContainer(doc, node, parentId ? doc.nodes[parentId] : undefined, 'section')
    })
    items.push({ command: 'convert-section', label: '转换为分区', group: namingGroup, disabled: !mutable || !canConvert })
  }
  if (nodes.length) {
    for (const [query, label] of [['matching','匹配图层'],['properties','相同属性'],['fill','相同填充'],['stroke','相同描边'],['effect','相同效果'],['text','相同文字属性'],['font','相同字体'],['instance','同一组件实例']] as const)
      items.push({ command: `select-${query}`, label: `选择${label}`, group: 'selection', disabled: busy })
    items.push({ command: 'select-inverse', label: '反选', group: 'selection', disabled: busy })
    items.push(
      { command: 'zoom-selection', label: '缩放至选区', group: 'view' },
      { command: 'center-selection', label: '居中选区（保留缩放）', group: 'view' },
    )
  } else items.push(
    { command: 'paste-here', label: '粘贴到此处', group: 'clipboard', disabled: !pageWritable || locks.length > 0 },
    { command: 'paste-in-place', label: '粘贴到原位', group: 'clipboard', disabled: !pageWritable || locks.length > 0 },
    { command: 'select-all', label: '全选', group: 'selection', disabled: !doc.pages.find((p) => p.id === editor.state.page)?.children.length },
    { command: 'zoom-fit', label: '缩放至全部内容', group: 'view', disabled: !doc.pages.find((p) => p.id === editor.state.page)?.children.length },
  )
  if (context.uiMode === 'figma' && !context.figmaDev) {
    const multiEdit = multiEditVariantsStatus(editor)
    if (multiEdit.available) items.push({
      command: 'toggle-multi-edit-variants', label: '同步编辑变体', group: 'component',
      disabled: multiEdit.disabled || !selectionWritable, checked: multiEdit.active,
      shortcut: shortcutLabel('toggle-multi-edit-variants', context),
    })
  }
  const visiblePages = realPages(doc)
  const pageIndex = visiblePages.findIndex(page => page.id === editor.state.page)
  const page = doc.pages.find(item => item.id === editor.state.page)
  if (context.uiMode === 'sketch' && context.profile === 'sketch-like') items.push(
    { command: 'select-all-force', label: '全选（含隐藏与锁定）', group: 'selection', disabled: !page?.children.length },
    { command: 'select-all-top-level', label: '全选顶层画框与图形', group: 'selection', disabled: !selectTopLevelCanvasIds(doc, editor.state.page).length },
  )
  if (context.uiMode === 'sketch') {
    const single = nodes.length === 1 ? nodes[0] : undefined
    const singleEditable = !!single && !single.instanceOrigin && !isSketchHotspot(doc, single) && (
      !!componentSourceId(doc, single.id, parents) ||
      (!single.component && !!editableFrameCrop(editor)) ||
      (!container(single) && single.kind !== 'text' && single.kind !== 'slice') ||
      (single.children.length > 0 && !!navigateSelection(doc, editor.state.page, selection, 'children', parents, true))
    )
    const editContext = structurallyMutable && (nodes.length > 1
      ? !nodes.some(n => isSketchHotspot(doc, n)) &&
        nodes.some(node => ['vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line'].includes(node.kind))
      : singleEditable)
    items.push(
      { command: 'edit-selection', label: '进入编辑', group: 'structure', disabled: !editContext },
      { command: 'close-path', label: canOpenSelectionPath(editor) ? '开放路径' : '闭合路径', group: 'path', disabled: !mutable || !canCloseSelectionPath(editor) },
      { command: 'join-paths', label: '连接路径', group: 'path', disabled: !mutable || !canJoinSelectionPaths(editor) },
      { command: 'reverse-order', label: '倒序', group: 'path', disabled: !mutable || !canReverseSelectionOrder(editor) },
      { command: 'rotate-copies', label: '旋转副本', group: 'path', disabled: !mutable || !canRotateCopies(editor) },
      { command: 'flatten-to-bitmap', label: '拼合选中图像', group: 'geometry', disabled: !mutable || !canFlattenSelectionToBitmap(editor) },
      { command: 'select-containing-symbol', label: '选择包含的组件', group: 'selection',
        disabled: !single || !containingSymbolId(doc, single.id, parents) },
    )
  }
  const hasFrame = !!page?.children.some(id => doc.nodes[id]?.visible && (doc.nodes[id].kind === 'frame' || doc.nodes[id].kind === 'section'))
  items.push(
    { command: 'zoom-next-frame', label: '缩放到下一画板', group: 'view', disabled: !hasFrame },
    { command: 'zoom-previous-frame', label: '缩放到上一画板', group: 'view', disabled: !hasFrame },
    { command: 'next-page', label: '下一页', group: 'view', disabled: pageIndex < 0 || pageIndex >= visiblePages.length - 1 },
    { command: 'previous-page', label: '上一页', group: 'view', disabled: pageIndex <= 0 },
    { command: 'undo', label: '撤销', group: 'history', disabled: !selectionWritable || !editor.canUndo },
    { command: 'redo', label: '重做', group: 'history', disabled: !selectionWritable || !editor.canRedo },
  )
  if (hasActiveCodePreview(editor)) items.push({
    command: 'copy-as-design-layers', label: '复制为设计图层', group: 'copy-as', disabled: busy || editor.interactionActive,
  })
  const locale = interfacePreference.getSnapshot().locale
  const extraEnglish: Partial<Record<EditorCommand, string>> = {
    'rotate-180': 'Rotate 180°',
    'rotate-90-left': 'Rotate 90° left',
    'rotate-90-right': 'Rotate 90° right',
    'ignore-underlying-mask': 'Ignore Underlying Mask',
    'open-path': 'Open Path',
    'tidy-selection': 'Tidy up',
    'resize-to-original-size': 'Resize to Original Size',
    'edit-bitmap': 'Edit Bitmap',
  }
  const mapped = items.map(item => {
    if (context.uiMode === 'sketch' && item.command === 'create-component') {
      const action = sketchComponentAction(doc, roots, parents)
      return { ...item, label: sketchComponentActionLabel(action, locale), shortcut: shortcutLabel(item.command, context),
        disabled: !!item.disabled || !action.enabled }
    }
    const label = locale === 'en' && item.command === 'close-path' && item.label === '开放路径'
      ? 'Open Path'
      : locale === 'en' && extraEnglish[item.command]
        ? extraEnglish[item.command]!
        : canvasCommandLabel(item.command, item.label, locale, nodes.length > 1, locks.some(id => !selection.includes(id)), context.uiMode)
    return { ...item, label, shortcut: shortcutLabel(item.command, context), disabled: !!item.disabled || busy || editor.interactionActive }
  })
  return devReadOnly ? mapped.filter(item => FIGMA_DEV_MODE_MENU_COMMANDS.has(item.command)) : mapped
}

export function sketchSelectionCommands(editor: Editor) {
  const { doc, selection, roots, parents, mutable } = menuSelection(editor)
  const chosen = new Set(roots)
  const parentsOfSelection = new Set(roots.map(id => parents.get(id)))
  const canStep = (step: 1 | -1) => mutable && !roots.some(id => !!doc.nodes[id]?.instanceOrigin) && [...parentsOfSelection].some(parent => {
    const siblings = (parent && doc.nodes[parent]?.children) || doc.pages.find(page => page.id === parent)?.children
    return siblings?.some((id, index) => {
      const neighbor = siblings[index + step]
      return chosen.has(id) && neighbor !== undefined && !chosen.has(neighbor)
    })
  })
  const canGroup = mutable && !roots.some(id => doc.nodes[id].kind === 'section') && selectionCommandAdmission(doc, selection, 'wrap', parents).ok
  return {
    canBringForward: canStep(1),
    canSendBackward: canStep(-1),
    canGroup,
    canUngroup: mutable && selectionCommandAdmission(doc, selection, 'unwrap', parents).ok,
    canCombine: mutable && roots.length >= 2 && roots.length <= 64 &&
      roots.every(id => {
        const node = doc.nodes[id]
        if (!node || node.component || node.componentSet || node.instanceOrigin || isSketchHotspot(doc, node) || node.kind === 'slice' || node.kind === 'section') return false
        if (node.kind === 'group' && !node.booleanOperation) return false
        return node.kind !== 'group' || !!node.booleanOperation
      }) && selectionCommandAdmission(doc, selection, 'boolean-wrap', parents).ok,
  }
}

/** Figma UI3 object menu, top to bottom. Cloud-only rows (Figma Make, Find
 * similar, Widgets) are omitted. Select layer, Move to page, and
 * Plugins are appended after this list. */
const contextOrder: EditorCommand[] = [
  'copy', 'paste', 'paste-here', 'paste-to-replace', 'paste-over-selection',
  'copy-as-svg', 'copy-as-png', 'copy-as-css', 'copy-as-text', 'copy-as-html', 'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose', 'copy-as-design-layers', 'copy-link', 'copy-properties', 'paste-properties', 'copy-fills', 'copy-strokes', 'copy-effects',
  'bring-to-front', 'bring-forward', 'send-backward', 'send-to-back',
  'group', 'frame-selection', 'section-selection', 'ungroup', 'rename', 'convert-section', 'sketch-set-thumbnail',
  'auto-layout', 'remove-auto-layout', 'suggest-auto-layout',
  'create-component', 'detach-instance', 'go-to-main-component', 'reset-instance', 'push-instance-changes', 'combine-variants', 'toggle-multi-edit-variants',
  'boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude',
  'flatten', 'flatten-to-bitmap', 'outline-stroke', 'split-vector', 'mask-selection',
  'resize-to-original-size',
  'hide-selection', 'show-selection', 'lock-selection', 'unlock-selection',
  'flip-horizontal', 'flip-vertical',
  'check-designs',
]
const sketchContextOrder: EditorCommand[] = [
  'cut', 'copy', 'paste', 'paste-in-place', 'duplicate', 'delete',
  'copy-as-svg', 'copy-as-png', 'copy-as-html', 'copy-as-css', 'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose', 'copy-as-design-layers', 'paste-over-selection', 'paste-as-rich-text', 'duplicate-behind', 'duplicate-without-interactions', 'graphic-selection',
  'bring-to-front', 'send-to-back', 'sketch-move-up', 'sketch-move-to-top', 'sketch-ignore-stack',
  'sketch-replace-layer-style','sketch-replace-with-component','sketch-copy-css','sketch-copy-layer-id',
  'select-all', 'select-children', 'select-parent', 'select-matching',
  'move-to-page', 'sketch-move-to-frame', 'bring-forward', 'send-backward', 'copy-properties', 'paste-properties',
  'paste-properties-no-corners',
  ...sketchSelectivePasteCommandIds,
  'swap-fills-and-strokes',
  'select-all-force', 'select-all-top-level', 'select-inverse',
  'group', 'frame-selection', 'section-selection', 'sketch-container-section', 'sketch-set-thumbnail', 'sketch-toggle-template', 'ungroup', 'rename', 'create-component', 'go-to-main-component', 'reset-instance', 'detach-instance', 'sketch-detach-all-contents', 'auto-layout', 'remove-auto-layout',
  'edit-selection', 'set-tool-cut', 'select-containing-symbol',
  'lock-selection', 'unlock-selection', 'hide-selection', 'show-selection',
  ...alignmentCommandIds,
  'make-grid', 'close-path', 'join-paths', 'reverse-order', 'rotate-copies',
  'set-tool-scale', 'flip-horizontal', 'flip-vertical', 'rotate-180', 'rotate-90-left', 'rotate-90-right',
  'boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude',
  'fit-frame-content', 'size-to-fill', 'fit-pixel-bounds', 'round-to-pixel', 'resize-to-original-size', 'edit-bitmap', 'mask-selection', ...SKETCH_MASK_MODE_COMMANDS, 'mask-image', 'ignore-underlying-mask', 'flatten', 'flatten-to-bitmap', 'convert-vector', 'outline-stroke',
  ...SKETCH_TEXT_SUBMENU_COMMANDS,
  'sketch-image-replace', 'sketch-image-remove-bg-people', 'sketch-image-remove-bg-object', 'sketch-image-trim-transparency', 'sketch-image-reduce-size', 'sketch-image-replace-with-fill',
  'set-prototype-start', 'convert-to-hotspot', 'remove-prototype-links',
  'export-selected',
]
const sketchLabels: Partial<Record<EditorCommand, readonly [string, string]>> = {
  'copy': ['拷贝', 'Copy'],
  'duplicate': ['复制', 'Duplicate'],
  'bring-to-front': ['移到最前', 'Move to Front'],
  'send-to-back': ['移到最后', 'Move to Back'],
  'bring-forward': ['向前移动', 'Move Forward'],
  'send-backward': ['向后移动', 'Move Backward'],
  'copy-properties': ['拷贝属性', 'Copy Properties'],
  'copy-as-svg': ['拷贝 SVG 代码', 'Copy SVG Code'],
  'copy-as-html': ['拷贝为 HTML', 'Copy as HTML'],
  'copy-as-png': ['拷贝为 PNG', 'Copy as PNG'],
  'copy-as-css': ['拷贝为 CSS', 'Copy as CSS'],
  'copy-as-tailwind': ['拷贝 Tailwind CSS', 'Copy Tailwind CSS'],
  'copy-as-swiftui': ['拷贝 SwiftUI 代码', 'Copy SwiftUI Code'],
  'copy-as-compose': ['拷贝 Compose 代码', 'Copy Compose Code'],
  'copy-as-design-layers': ['拷贝为设计图层', 'Copy as Design Layers'],
  'sketch-copy-css': ['拷贝 CSS 代码', 'Copy CSS Code'],
  'sketch-copy-layer-id': ['拷贝图层 ID', 'Copy Layer ID'],
  'paste-properties': ['粘贴样式', 'Paste Style'],
  'paste-properties-no-corners': ['粘贴样式而不保留角', 'Paste Style without Corners'],
  'style-add-border': ['添加边框', 'Add Border'],
  'toggle-sketch-borders': ['切换边框', 'Toggle Borders'],
  'swap-fills-and-strokes': ['交换填充和边框', 'Swap Fills and Borders'],
  'paste-to-replace': ['粘贴并替换', 'Paste and Replace'],
  'paste-as-rich-text': ['粘贴为富文本', 'Paste as Rich Text'],
  'group': ['编组', 'Group'],
  'frame-selection': ['编组画框', 'Group as Frame'],
  'fit-frame-content': ['调整尺寸以适应内容', 'Size to Fit'],
  'size-to-fill': ['调整为填充', 'Size to Fill'],
  'sketch-set-thumbnail': ['设为文档缩略图', 'Set as Thumbnail'],
  'sketch-move-to-frame': ['移到画框', 'Move to Frame'],
  'sketch-move-up': ['移至父级', 'Move to Parent'],
  'sketch-move-to-top': ['移至画布', 'Move to Canvas'],
  'section-selection': ['编组为分区', 'Group as Section'],
  'sketch-container-section': ['转换为分区', 'Change to Section'],
  'ungroup': ['取消编组', 'Ungroup'],
  'auto-layout': ['添加层叠布局', 'Add Stack Layout'],
  'remove-auto-layout': ['移除层叠布局', 'Remove Stack Layout'],
  'create-component': ['创建组件', 'Create Component'],
  'sketch-replace-with-component': ['替换组件…', 'Replace Component…'],
  'flatten': ['合并', 'Flatten'],
  'flatten-to-bitmap': ['拼合选中图像', 'Flatten Selection to Bitmap'],
  'duplicate-behind': ['在后面复制', 'Duplicate Behind'],
  'duplicate-without-interactions': ['复制但不含交互', 'Duplicate Without Interactions'],
  'toggle-pixel-snapping': ['将图层对齐到像素边缘', 'Fit Layers to Pixel Bounds'],
  'set-prototype-start': ['将画框设为起点', 'Use Frame as Start Point'],
  'convert-to-hotspot': ['转换为热区', 'Convert to Hotspot Layer'],
  'remove-prototype-links': ['移除所有交互', 'Remove All Interactions'],
  'set-tool-scale': ['缩放…', 'Scale…'],
  'boolean-union': ['合并', 'Union'],
  'boolean-subtract': ['减去', 'Subtract'],
  'boolean-intersect': ['交集', 'Intersect'],
  'boolean-exclude': ['差集', 'Exclude'],
  'mask-image': ['蒙版图像', 'Mask Image'],
  'paste-in-place': ['粘贴到原位', 'Paste in Place'],
  'paste-over-selection': ['覆盖粘贴', 'Paste Over Selection'],
  'flip-horizontal': ['水平翻转', 'Flip Horizontal'],
  'flip-vertical': ['垂直翻转', 'Flip Vertical'],
  'rotate-90-left': ['向左旋转 90°', 'Rotate 90° Left'],
  'rotate-90-right': ['向右旋转 90°', 'Rotate 90° Right'],
  'convert-vector': ['转换为矢量', 'Convert to Vector'],
  'select-inverse': ['反选', 'Invert Selection'],
  'select-all-force': ['全选（含隐藏与锁定）', 'Select All (Hidden & Locked)'],
  'select-all-top-level': ['全选顶层画框与图形', 'Select All Top-Level Layers'],
  'edit-selection': ['进入编辑', 'Edit'],
  'sketch-ignore-stack': ['忽略层叠', 'Ignore Stack'],
}
export function sketchCommandLabel(command: EditorCommand, locale: 'zh-CN' | 'en') {
  return sketchActionCommandLabel(command, locale) ?? sketchLabels[command]?.[locale === 'en' ? 1 : 0]
}
function menuShortcut(command: ShortcutAction, context: ShortcutContext, prefer?: string) {
  const labels = shortcutLabels(command, context).split(' / ').filter(Boolean)
  if (!prefer) return labels[0]
  const wanted = formatShortcutCombo(prefer, context.platform)
  return labels.includes(wanted) ? wanted : labels[0]
}
/** Blank-canvas rows follow Mac Figma 126 and Sketch 2026: paste, view toggles, zoom, and Sketch insert. */
function emptyCanvasMenu(editor: Editor, context: ShortcutContext, uiMode: UiMode): CanvasMenuItem[] {
  const locale = interfacePreference.getSnapshot().locale
  const text = (zh: string, en: string) => locale === 'en' ? en : zh
  const disabled = editor.state.busy || editor.interactionActive
  const pageWritable = !disabled && !editor.readOnly && !isProtectedPage(editor.state.doc, editor.state.page)
  const pageChildren = editor.state.doc.pages.find(page => page.id === editor.state.page)?.children.length ?? 0
  const layoutShortcut = uiMode === 'sketch'
    ? (context.platform === 'mac' ? formatShortcutCombo('Ctrl+L', 'mac') : undefined)
    : menuShortcut('toggle-layout-guides', context)
  const row = (command: EditorCommand, zh: string, en: string, group: string, extra: Partial<CanvasMenuItem> = {}): CanvasMenuItem => ({
    command, group, label: text(zh, en), checked: extra.checked,
    disabled: disabled || !!extra.disabled,
    shortcut: 'shortcut' in extra ? extra.shortcut : menuShortcut(command, context),
  })
  if (uiMode === 'figma') return [
    row('paste-here', '粘贴到此处', 'Paste here', 'clipboard', { disabled: figmaDevMode() || !pageWritable }),
    row('select-all', '全选', 'Select all', 'selection', { disabled: !pageChildren }),
    row('check-designs', '检查设计', 'Check designs', 'component', { disabled: !pageChildren }),
    row('toggle-rulers', '标尺', 'Rulers', 'view', { checked: !!editor.state.rulers }),
    row('toggle-layout-grids', '布局参考线', 'Layout guides', 'view', { checked: editor.state.showAuthoredLayout !== false, shortcut: layoutShortcut }),
    row('toggle-pixel-grid', '像素网格', 'Pixel grid', 'view', { checked: !!editor.state.pixelGrid }),
    row('toggle-outlines', '轮廓', 'Outlines', 'view', {
      checked: !!editor.state.outlines,
      shortcut: menuShortcut('toggle-outlines', context),
    }),
    row('toggle-pixel-snapping', '对齐像素网格', 'Snap to pixel grid', 'view', { checked: !!editor.state.snapPixels }),
    row('figma-show-comments', '显示/隐藏评论', 'Show/Hide comments', 'view', { checked: interfacePreference.getSnapshot().figmaComments }),
    row('zoom-fit', '缩放至全部', 'Zoom to fit', 'zoom'),
    row('zoom-100', '缩放至 100%', 'Zoom to 100%', 'zoom'),
  ]
  return [
    row('paste-here', '粘贴', 'Paste', 'clipboard', { disabled: !pageWritable, shortcut: menuShortcut('paste', context) }),
    row('select-all', '全选', 'Select All', 'selection', { disabled: !pageChildren }),
    row('zoom-100', '缩放至实际尺寸', 'Actual Size', 'zoom'),
    row('zoom-fit', '适应画布', 'Fit Canvas', 'zoom'),
    row('toggle-rulers', '显示标尺', 'Show Rulers', 'view', { checked: !!editor.state.rulers }),
    row('toggle-grid', '网格', 'Grid', 'view', { checked: !!editor.state.grid }),
    row('toggle-layout-grids', '布局', 'Layout', 'view', { checked: uiMode === 'sketch' ? sketchLayoutShown(editor) : editor.state.showAuthoredLayout !== false, shortcut: layoutShortcut }),
    row('set-tool-frame', '插入画框', 'Insert Frame', 'insert'),
    row('set-tool-rectangle', '矩形', 'Rectangle', 'insert'),
    row('set-tool-ellipse', '椭圆', 'Oval', 'insert'),
    row('set-tool-text', '文本', 'Text', 'insert'),
  ]
}
function contextPresentation(item: CanvasMenuItem, locale: 'zh-CN' | 'en'): CanvasMenuItem {
  if (item.command === 'hide-selection' || item.command === 'show-selection')
    return { ...item, label: locale === 'en' ? 'Show/Hide' : '显示/隐藏' }
  if (item.command === 'lock-selection' || item.command === 'unlock-selection') {
    // An unlocked child of a locked parent keeps the ancestor-unlock wording.
    if (item.label === '解锁图层及父级' || item.label === 'Unlock layers and ancestors') return item
    return { ...item, label: locale === 'en' ? 'Lock/Unlock' : '锁定/解锁' }
  }
  return item
}
/** A rectangle with no stroke still lists Outline stroke, disabled. */
function disabledOutlineItem(editor: Editor, context: ShortcutContext): CanvasMenuItem | null {
  const nodes = editor.state.selection.map(id => editor.state.doc.nodes[id]).filter(Boolean)
  if (!nodes.length || nodes.some(n => container(n) || n.kind === 'text' || n.kind === 'slice')) return null
  const locale = interfacePreference.getSnapshot().locale
  return {
    command: 'outline-stroke',
    label: canvasCommandLabel('outline-stroke', '轮廓化描边', locale, nodes.length > 1, false),
    group: 'geometry',
    disabled: true,
    shortcut: shortcutLabel('outline-stroke', context),
  }
}
export function canvasContextItems(editor: Editor, context: ShortcutContext, uiMode: UiMode = 'figma',
  origin: ContextMenuOrigin = editor.state.selection.length ? 'canvas' : 'empty-canvas'): CanvasMenuItem[] {
  if (origin === 'empty-canvas') return emptyCanvasMenu(editor, { ...context, uiMode }, uiMode)
  const available = new Map(canvasMenuItems(editor, { ...context, uiMode }).map(item => [item.command, item]))
  const selectionState = menuSelection(editor)
  const { busy, selection } = editor.state
  const disabled = busy || editor.interactionActive
  const locale = interfacePreference.getSnapshot().locale
  const devReadOnly = uiMode === 'figma' && figmaDevMode()
  if (uiMode === 'sketch') {
    const commands = sketchSelectionCommands(editor)
    const { parents, mutable, selectionWritable, nodes: selectedNodes } = selectionState
    if (selection.length) available.set('move-to-page', {
      command: 'move-to-page', label: canvasText[locale].moveToPage, group: 'stack',
      disabled: !mutable || realPages(editor.state.doc).length < 2 ||
        !pageMoveRoots(editor.state.doc, editor.state.page, selection, parents),
    })
    const en = locale === 'en'
    const hasInstanceChild = selectedNodes.some(n => !!n.instanceOrigin)
    const structurallyMutable = mutable && !hasInstanceChild
    const nested = selection.some(id => parents.get(id) !== editor.state.page)
    const node = editor.state.doc.nodes[selection[0]]
    if (selection.length === 1 && isVectorEditableNode(node) && editor.topSelection()[0] === node.id &&
        !node.instanceOrigin && !isSketchHotspot(editor.state.doc, node))
      available.set('set-tool-cut', { command: 'set-tool-cut', label: en ? 'Scissors' : '剪刀',
        group: 'geometry', disabled: !structurallyMutable })
    const add = (command: EditorCommand, zh: string, enLabel: string, allowed: boolean, group: string) =>
      available.set(command, { command, group, label: en ? enLabel : zh,
        shortcut: shortcutLabel(command, { ...context, uiMode }), disabled: disabled || !allowed })
    if (canDetachSketchSymbols(editor)) {
      const source = selection.some(id => editor.state.doc.nodes[id].component)
      add('detach-instance', source ? '分离组件' : '分离实例', source ? 'Detach Component' : 'Detach Instance', mutable, 'component')
      add('sketch-detach-all-contents', '分离全部内容', 'Detach All Contents', mutable, 'component')
    } else available.delete('detach-instance')
    add('sketch-replace-layer-style', '替换图层样式…', 'Replace Layer Style…', mutable && canReplaceSketchSelection(editor, 'paint'), 'style')
    add('sketch-replace-with-component', '替换组件…', 'Replace Component…', mutable && canReplaceSketchSelection(editor, 'component'), 'component')
    add('sketch-copy-css', '拷贝 CSS 代码', 'Copy CSS Code', !!selection.length, 'copy-as')
    add('sketch-copy-layer-id', '拷贝图层 ID', 'Copy Layer ID', !!selection.length, 'copy-as')
    add('copy-as-html', '拷贝为 HTML', 'Copy as HTML', !!selection.length, 'copy-as')
    add('copy-as-tailwind', '拷贝 Tailwind CSS', 'Copy Tailwind CSS', !!selection.length, 'copy-as')
    add('copy-as-swiftui', '拷贝 SwiftUI 代码', 'Copy SwiftUI Code', !!selection.length, 'copy-as')
    add('copy-as-compose', '拷贝 Compose 代码', 'Copy Compose Code', !!selection.length, 'copy-as')
    if (hasActiveCodePreview(editor)) add('copy-as-design-layers', '拷贝为设计图层', 'Copy as Design Layers', true, 'copy-as')
    add('select-all', '选择全部', 'Select All', !!node, 'selection')
    add('select-children', '选择子级', 'Select Children', !!navigateSelection(editor.state.doc, editor.state.page, selection, 'children', parents, true), 'selection')
    add('select-parent', '选择父级', 'Select Parent', !!navigateSelection(editor.state.doc, editor.state.page, selection, 'parent', parents, true), 'selection')
    add('graphic-selection', '图形', 'Graphic', commands.canGroup, 'structure')
    add('duplicate-behind', '在后面复制', 'Duplicate Behind', structurallyMutable, 'clipboard')
    add('duplicate-without-interactions', '复制但不含交互', 'Duplicate Without Interactions', structurallyMutable, 'clipboard')
    add('paste-as-rich-text', '粘贴为富文本', 'Paste as Rich Text', selectionWritable, 'clipboard')
    add('sketch-move-up', '移至父级', 'Move to Parent', structurallyMutable && nested, 'order')
    add('sketch-move-to-top', '移至画布', 'Move to Canvas', structurallyMutable && nested, 'order')
    const isStackItem = selection.length > 0 && selection.every(id => {
      const itemNode = editor.state.doc.nodes[id]
      const parentNode = editor.state.doc.nodes[parents.get(id) ?? '']
      return !!itemNode && !itemNode.instanceOrigin && itemNode.kind !== 'slice' &&
        ['horizontal', 'vertical', 'grid'].includes(parentNode?.layout?.mode ?? '')
    })
    if (isStackItem) available.set('sketch-ignore-stack', {
      command: 'sketch-ignore-stack', group: 'layout',
      label: en ? 'Ignore Stack' : '忽略层叠',
      shortcut: shortcutLabel('sketch-ignore-stack', { ...context, uiMode }),
      checked: selection.every(id => !!editor.state.doc.nodes[id]?.sizing?.absolute),
      disabled: disabled || !structurallyMutable,
    })
    const allActiveStacks = selectedNodes.length > 0 &&
      selectedNodes.every(n => !!n.layout?.mode && n.layout.mode !== 'none')
    if (allActiveStacks) {
      available.delete('auto-layout')
      if (!available.has('remove-auto-layout')) {
        add('remove-auto-layout', '移除层叠布局', 'Remove Stack Layout',
          structurallyMutable && !selectedNodes.some(n => !!n.instance || n.kind === 'slice' || isSketchHotspot(editor.state.doc, n)),
          'layout')
      }
    }
    if (canSetPrototypeStart(editor)) add('set-prototype-start', '将画框设为起点', 'Use Frame as Start Point', mutable, 'prototype')
    if (canConvertToHotspot(editor)) add('convert-to-hotspot', '转换为热区', 'Convert to Hotspot Layer', mutable, 'prototype')
    if (canRemovePrototypeLinks(editor)) add('remove-prototype-links', '移除所有交互', 'Remove All Interactions', mutable, 'prototype')
    populateSketchStandardContextItems({
      editor,
      available,
      context,
      locale,
      selectedNodes,
      parents,
      disabled,
      mutable,
      structurallyMutable,
    })
    const pasteStyle = available.get('paste-properties')
    if (pasteStyle) available.set('paste-properties-no-corners', {
      ...pasteStyle, command: 'paste-properties-no-corners',
      label: en ? 'Paste Style without Corners' : '粘贴样式而不保留角',
      shortcut: shortcutLabel('paste-properties-no-corners', { ...context, uiMode }),
    })
    for (const cmd of sketchSelectivePasteCommandIds) {
      const spec = sketchSelectivePasteSpecs[cmd]
      add(cmd, spec.zh, spec.en, mutable, 'copy-as')
    }
    add('size-to-fill', '调整为填充', 'Size to Fill', structurallyMutable && canSizeToFill(editor.state.doc, editor.topSelection(), parents), 'geometry')
    if (canSetSketchThumbnail(editor)) {
      available.set('sketch-set-thumbnail', {
        command: 'sketch-set-thumbnail', group: 'structure',
        label: en ? 'Set as Thumbnail' : '设为文档缩略图',
        checked: isSelectionSketchThumbnail(editor),
        disabled: !mutable,
      })
    }
    if (selection.length && selection.every(id => isImageLayer(editor.state.doc.nodes[id]))) {
      add('sketch-image-replace', '替换…', 'Replace…', mutable && canReplaceImageLayer(editor), 'image')
      add('sketch-image-remove-bg-people', '从人物移除背景', 'Remove Background from People', mutable && canRemoveImageBackground(editor), 'image')
      add('sketch-image-remove-bg-object', '从对象移除背景', 'Remove Background from Object', mutable && canRemoveImageBackground(editor), 'image')
      add('sketch-image-trim-transparency', '裁剪透明区域', 'Trim Transparency', mutable && canTrimImageTransparency(editor), 'image')
      add('sketch-image-reduce-size', '减小图像大小…', 'Reduce Image Size…', mutable && canReduceImageSize(editor), 'image')
      add('sketch-image-replace-with-fill', '将图像替换为填充', 'Replace Image with Fill', mutable && canReplaceImageWithFill(editor), 'image')
    }
    available.set('swap-fills-and-strokes', {
      command: 'swap-fills-and-strokes', group: 'style',
      label: en ? 'Swap Fills and Borders' : '交换填充和边框',
      disabled: !mutable || !selectedPaintSwap(editor)?.length,
      shortcut: shortcutLabel('swap-fills-and-strokes', { ...context, uiMode }),
    })
    available.set('fit-pixel-bounds', { command: 'fit-pixel-bounds', group: 'geometry', disabled: !structurallyMutable,
      label: en ? 'Fit Selection to Pixel Bounds' : '贴合像素边界', shortcut: shortcutLabel('fit-pixel-bounds', context) })
    available.set('round-to-pixel', { command: 'round-to-pixel', group: 'geometry', disabled: !structurallyMutable,
      label: en ? 'Round to Pixel' : '四舍五入到像素', shortcut: shortcutLabel('round-to-pixel', context) })
    const { align, distribute } = alignmentAvailability(editor)
    for (const command of alignmentCommandIds) {
      const { label, mode } = alignmentCommands[command]
      available.set(command, { command, label: label[en ? 1 : 0], group: 'alignment',
        disabled: !structurallyMutable || (mode === 'distribute' ? !distribute : !align),
        shortcut: shortcutLabel(command, { ...context, uiMode }) })
    }
    if (selection.length) available.set('make-grid', {
      command: 'make-grid', label: en ? 'Make Grid…' : '制作网格…', group: 'arrange',
      disabled: !mutable || !canMakeSketchGrid(editor),
    })
    add('set-tool-scale', '缩放…', 'Scale…', structurallyMutable, 'transform')
    if (commands.canCombine) {
      add('boolean-union', '合并', 'Union', true, 'boolean')
      add('boolean-subtract', '减去', 'Subtract', true, 'boolean')
      add('boolean-intersect', '交集', 'Intersect', true, 'boolean')
      add('boolean-exclude', '差集', 'Exclude', true, 'boolean')
    }
    add('export-selected', '导出所选…', 'Export Selected…', selection.length > 0, 'export')
    available.set('paste', { command: 'paste', label: en ? 'Paste' : '粘贴', group: 'clipboard',
      disabled: !selectionWritable || hasInstanceChild, shortcut: shortcutLabel('paste', context) })
    if (selection.length && !available.has('ungroup'))
      available.set('ungroup', { command: 'ungroup', label: '', group: 'structure', shortcut: shortcutLabel('ungroup', context) })
    return sketchContextOrder.flatMap(command => {
      const item = available.get(command)
      const maskLabel = command === 'mask-selection' && en
        ? (item?.label === 'Remove mask' ? 'Remove Mask' : 'Use as Mask')
        : undefined
      const label = command === 'create-component' ? item?.label : command === 'close-path' && canOpenSelectionPath(editor)
        ? (en ? 'Open Path' : '开放路径')
        : maskLabel ?? sketchCommandLabel(command, locale)
      if (!item || (command === 'detach-instance' && item.disabled)) return []
      const allowed = command === 'bring-forward' || command === 'bring-to-front' ? commands.canBringForward :
        command === 'send-backward' || command === 'send-to-back' ? commands.canSendBackward : command === 'ungroup' ? commands.canUngroup :
        command === 'group' || command === 'frame-selection' ? commands.canGroup : !item.disabled
      const singular = selection.length === 1 && en
        ? command === 'lock-selection' ? 'Lock Layer'
          : command === 'unlock-selection' && item.label !== 'Unlock layers and ancestors' ? 'Unlock Layer'
          : command === 'hide-selection' ? 'Hide Layer'
          : command === 'show-selection' ? 'Show Layer'
          : undefined
        : undefined
      return [{ ...item, label: singular ?? label ?? item.label, disabled: !allowed }]
    })
  }
  if (!available.has('outline-stroke')) {
    const outline = disabledOutlineItem(editor, context)
    if (outline) available.set('outline-stroke', outline)
  }
  const roots = editor.topSelection(true).map(id => editor.state.doc.nodes[id]).filter(Boolean)
  const single = roots.length === 1 ? roots[0] : undefined
  const instances = roots.length > 0 && roots.every(node => !!node.instance)
  const changed = instances && roots.some(node => instanceHasChanges(editor.state.doc, node.id))
  const editable = selectionState.selectionWritable && !selectionState.locks.length
  const addFigma = (command: EditorCommand, zh: string, en: string, allowed: boolean, group: string, readOnly = false) => {
    available.set(command, {
      command, group, label: locale === 'en' ? en : zh,
      shortcut: shortcutLabel(command, { ...context, uiMode }),
      disabled: disabled || !allowed || (!readOnly && !editable),
    })
  }
  const hasTextNode = (id: string): boolean => {
    const node = editor.state.doc.nodes[id]
    if (!node) return false
    return node.kind === 'text' || node.children.some(hasTextNode)
  }
  addFigma('paste', '粘贴', 'Paste', true, 'clipboard')
  addFigma('copy-link', '复制链接', 'Copy link', roots.length > 0, 'copy-as', true)
  addFigma('copy-as-css', '复制为 CSS', 'Copy as CSS', roots.length > 0 && !editor.interactionActive, 'copy-as', true)
  if (roots.some(node => hasTextNode(node.id))) {
    addFigma('copy-as-text', '复制为纯文本', 'Copy as text', !editor.interactionActive, 'copy-as', true)
  }
  addFigma('copy-as-html', '复制为 HTML', 'Copy as HTML', roots.length > 0 && !editor.interactionActive, 'copy-as', true)
  addFigma('copy-as-tailwind', '复制 Tailwind CSS', 'Copy Tailwind CSS', roots.length > 0 && !editor.interactionActive, 'copy-as', true)
  addFigma('copy-as-swiftui', '复制 SwiftUI 代码', 'Copy SwiftUI Code', roots.length > 0 && !editor.interactionActive, 'copy-as', true)
  addFigma('copy-as-compose', '复制 Compose 代码', 'Copy Compose Code', roots.length > 0 && !editor.interactionActive, 'copy-as', true)
  if (hasActiveCodePreview(editor)) addFigma('copy-as-design-layers', '复制为设计图层', 'Copy as Design Layers', !editor.interactionActive, 'copy-as')
  const parents = editor.parentMap()
  if (roots.length > 0 && selectionCommandAdmission(editor.state.doc, selection, 'section-wrap', parents).ok) {
    addFigma('section-selection', '用分区包裹', 'Wrap in section', true, 'structure')
  }
  if (canSetSketchThumbnail(editor)) {
    available.set('sketch-set-thumbnail', {
      command: 'sketch-set-thumbnail', group: 'structure',
      label: locale === 'en' ? 'Set as thumbnail' : '设为缩略图',
      checked: isSelectionSketchThumbnail(editor),
      disabled: !editable,
    })
  }
  if (sketchSelectionCommands(editor).canCombine) {
    const addFigmaBoolean = (command: EditorCommand, operation: 'union' | 'subtract' | 'intersect' | 'exclude') =>
      addFigma(command, booleanOperationLabel(operation, 'zh-CN', 'figma'),
        booleanOperationLabel(operation, 'en', 'figma'), true, 'boolean')
    addFigmaBoolean('boolean-union', 'union')
    addFigmaBoolean('boolean-subtract', 'subtract')
    addFigmaBoolean('boolean-intersect', 'intersect')
    addFigmaBoolean('boolean-exclude', 'exclude')
  }
  if ((context.figmaDraw ?? figmaDrawMode()) && single?.kind === 'vector')
    addFigma('split-vector', '拆分矢量', 'Split vector', editable && splitVectorPaths(single) !== null, 'geometry')
  if (roots.length) available.set('check-designs', {
    command: 'check-designs', label: locale === 'en' ? 'Check designs' : '检查设计', group: 'check-designs', disabled,
  })
  if (single && container(single) && single.kind !== 'section') addFigma('suggest-auto-layout', '建议自动布局…', 'Suggest auto layout', true, 'layout')
  if (single && componentSourceId(editor.state.doc, single.id, editor.parentMap()))
    addFigma('go-to-main-component', '定位主组件', 'Go to main component', true, 'component', true)
  if (instances) {
    const canPush = changed && roots.length === 1 && !!roots[0].instance &&
      !isExternalLibraryComponent(editor.state.doc, roots[0].instance.componentId)
    addFigma('reset-instance', '重置全部更改', 'Reset all changes', changed, 'component')
    addFigma('push-instance-changes', '将更改推送到主组件', 'Push changes to main component', canPush, 'component')
  }
  if (roots.length > 1 && roots.every(node => !!node.component))
    addFigma('combine-variants', '合并为变体', 'Combine as variants', true, 'component')
  const listed = contextOrder.flatMap(command => {
    if (command === 'paste-here' && origin !== 'canvas') return []
    if (command === 'create-component' && roots.length > 0 && roots.every(node => !!node.component || !!node.componentSet)) return []
    const item = available.get(command)
    if (!item || (command === 'detach-instance' && item.disabled)) return []
    return [contextPresentation(item, locale)]
  })
  // Canvas selections and layer rows share the high-frequency clipboard
  // commands desktop Figma shows (Cut, Duplicate, Delete), not only the
  // layer-tree row menu.
  const take = (command: EditorCommand) => {
    const item = available.get(command)
    return item ? [item] : []
  }
  const insertAfter = (rows: CanvasMenuItem[], command: EditorCommand, extra: CanvasMenuItem[]) => {
    if (!extra.length) return rows
    const at = rows.findIndex(item => item.command === command)
    if (at < 0) return [...extra, ...rows]
    return [...rows.slice(0, at + 1), ...extra, ...rows.slice(at + 1)]
  }
  const withCut = insertAfter(listed, 'copy', take('cut'))
  const anchor = withCut.some(item => item.command === 'paste-to-replace') ? 'paste-to-replace'
    : withCut.some(item => item.command === 'cut') ? 'cut' : 'copy'
  const finalItems = insertAfter(withCut, anchor, [...take('duplicate'), ...take('delete')])
  return devReadOnly ? finalItems.filter(item => FIGMA_DEV_MODE_MENU_COMMANDS.has(item.command)) : finalItems
}
/** Plugins follows the object actions. `commands.length` appends the row. */
export function pluginsMenuIndex(commands: readonly string[]): number {
  return commands.length
}
/** Select layer and Move to page follow the object actions. */
export function moveToPageIndex(commands: readonly string[]): number {
  return commands.length
}

export function clampContextMenu(point: Point, size: { width: number; height: number }, viewport: { width: number; height: number }): Point {
  const margin = 8
  return {
    x: Math.max(margin, Math.min(point.x, Math.max(margin, viewport.width - size.width - margin))),
    y: Math.max(margin, Math.min(point.y, Math.max(margin, viewport.height - size.height - margin))),
  }
}

export { wholeRowsHeight } from './menu-rows'
