import { variantActionLabels } from './variant-action-labels'
import { memo } from 'react'
import {
  figmaAddVariantPosition,
  figmaMultiEditButtonPosition,
  selectionScreenBox,
  sketchAddVariantPosition,
  sketchBackToParentPosition,
  textLinkPillPosition,
} from './canvas-floating-action-layout'
import type { DesignNode, Matrix } from './model'
import type { Editor, View } from './engine'
import { desktopBridge } from './desktop'
import { dispatchEditorCommand } from './editor-commands'
import { useEditorReadOnly } from './editor-selectors'
import { useFigmaDevMode } from './figma-dev-mode'
import { normalizeSafePrototypeUrl } from './prototype'
import { formatShortcutCombo, shortcutLabel, shortcutPlatform } from './shortcut-profiles'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { sketchComponentAction } from './sketch-variants'
import { parentComponentId } from './component-navigation'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { MultiEditVariantsButton } from './MultiEditVariantsButton'

export const CanvasSelectionFloatingActions = memo(function CanvasSelectionFloatingActions({
  editor,
  node,
  matrix,
  uiMode,
  locale,
  displayView,
  size,
  onRestoreFocus,
}: {
  editor: Editor
  node: DesignNode
  matrix: Matrix
  uiMode: 'figma' | 'sketch'
  locale: 'en' | 'zh-CN'
  displayView: View
  size: { width: number; height: number }
  onRestoreFocus: () => void
}) {
  const shortcutProfile = useShortcutProfile()
  const shortcutProfileMode = useShortcutProfileMode()
  const devMode = useFigmaDevMode()
  const editorReadOnly = useEditorReadOnly(editor)
  const figmaDev = uiMode === 'figma' && devMode
  const readOnly = editorReadOnly || editor.readOnly || figmaDev
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const locked = isEffectivelyLocked(doc, node.id, parents)
  const protectedPage = isProtectedPage(doc, editor.state.page) ||
    protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, parents)) !== null
  const canEdit = !readOnly && !locked && !protectedPage
  const backTarget = uiMode === 'sketch'
    ? parentComponentId(doc, node.id, parents) : undefined
  const screenBox = selectionScreenBox(node, matrix, displayView)
  const multiEditButton = uiMode === 'figma' && canEdit ? (() => {
    const { left, top } = figmaMultiEditButtonPosition(screenBox, size)
    return <MultiEditVariantsButton editor={editor} locale={locale} className="canvas-multi-edit-variants"
      style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)`, zIndex: 25 }} />
  })() : null
  const backButton = backTarget ? (() => {
    const { left, top } = sketchBackToParentPosition(screenBox, size)
    const label = variantActionLabels[locale].parent
    return <button type="button" className="canvas-back-to-parent" data-testid="canvas-back-to-parent"
      style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)`, zIndex: 25 }}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onClick={() => { editor.select([backTarget]); onRestoreFocus() }}>{label}</button>
  })() : null
  if (node.kind === 'text' && node.textRuns?.some(r => r.link && normalizeSafePrototypeUrl(r.link))) {
    const safeUrl = node.textRuns.map(r => r.link && normalizeSafePrototypeUrl(r.link)).find((u): u is string => !!u)
    if (safeUrl) {
      const { left: pillLeft, top: pillTop } = textLinkPillPosition(screenBox, size, uiMode)
      return <>{backButton}{multiEditButton}<button type="button" className="canvas-text-link-pill" data-testid="canvas-text-link-pill"
        title={safeUrl}
        style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${pillLeft}px, ${pillTop}px, 0)`, zIndex: 25 }}
        onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
        onClick={() => {
          const bridge = desktopBridge()
          if (bridge?.openExternalLink) {
            void bridge.openExternalLink({ url: safeUrl }).then(res => {
              if (res.status !== 'ok' && res.status !== 'cancelled') editor.notify(res.message)
            }).catch(err => editor.notify(String(err)))
          } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(safeUrl, '_blank', 'noopener,noreferrer')
          }
        }}
      >{({ en: 'Open link', 'zh-CN': '打开链接' } as const)[locale]}: {safeUrl}</button></>
    }
  }
  if (uiMode === 'figma') {
    if (!canEdit || !node.componentSet) return <>{backButton}{multiEditButton}</>
    const firstVariant = node.children.find(cid => !!doc.nodes[cid]?.component)
    if (!firstVariant) return <>{backButton}{multiEditButton}</>
    const { left, top } = figmaAddVariantPosition(screenBox, size)
    const label = ({ en: 'Add variant', 'zh-CN': '添加变体' })[locale]
    return <>{backButton}{multiEditButton}<button type="button" aria-label={label} title={label} className="sketch-add-variant figma-add-variant"
      data-testid="canvas-add-variant-btn" data-figma-add-variant={node.id}
      style={{ left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)` }}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onClick={() => { if (!editor.readOnly && !figmaDev) { editor.addVariant(firstVariant); onRestoreFocus() } }}>
      <svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <circle cx="6.5" cy="6.5" r="5.5" />
        <path d="M3.5 6.5h6M6.5 3.5v6" />
      </svg>
    </button></>
  }
  if (!canEdit || (!node.component && !node.componentSet)) return backButton
  const action = sketchComponentAction(doc, [node.id], parents)
  if (!action.enabled || action.kind !== 'add') return backButton
  const { left: variantLeft, top: variantTop } = sketchAddVariantPosition(screenBox, size)
  const label = ({ en: 'Add Variant', 'zh-CN': '添加变体' })[locale]
  const platform = shortcutPlatform()
  const addVariantShortcut = shortcutLabel('create-component', {
    profile: shortcutProfile,
    platform,
    uiMode: 'sketch',
    desktop: !!desktopBridge(),
    profileExplicit: shortcutProfileMode !== 'follow-layout',
  }) ?? formatShortcutCombo(shortcutProfile === 'sketch-like' && platform === 'mac' ? 'Mod+Y' : 'Mod+Alt+K', platform)
  return <>{backButton}<button type="button" aria-label={label} title={`${label} (${addVariantShortcut})`} className="sketch-add-variant"
    data-sketch-add-variant={node.id} style={{ left: 0, top: 0, transform: `translate3d(${variantLeft}px, ${variantTop}px, 0)` }}
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onClick={() => {
      if (editor.readOnly) return
      if (editor.state.selection.length === 1 && editor.state.selection[0] === node.id)
        void dispatchEditorCommand(editor, 'create-component')
      onRestoreFocus()
    }}>
    <svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeWidth="1.18" aria-hidden="true">
      <circle cx="6.5" cy="6.5" r="5.5" strokeDasharray="8 3.5" strokeWidth="1.3" />
      <path d="M3.5 6.5h6M6.5 3.5v6" />
    </svg>
  </button></>
})
