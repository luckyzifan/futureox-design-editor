import { variantActionLabels } from './variant-action-labels'
import { memo } from 'react'
import { apply } from './geometry'
import { worldToScreen } from './canvas-camera'
import type { DesignNode, Matrix } from './model'
import type { Editor, View } from './engine'
import { desktopBridge } from './desktop'
import { dispatchEditorCommand } from './editor-commands'
import { useFigmaDevMode } from './figma-dev-mode'
import { normalizeSafePrototypeUrl } from './prototype'
import { formatShortcutCombo, shortcutLabel, shortcutPlatform } from './shortcut-profiles'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { sketchComponentAction } from './sketch-variants'
import { parentComponentId } from './component-navigation'
import { useFigmaDevMode } from './figma-dev-mode'
import { isEffectivelyLocked } from './layer-lock'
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
  const figmaDev = uiMode === 'figma' && devMode
  const readOnly = editor.readOnly || figmaDev
  const parents = editor.parentMap(editor.state.doc)
  const locked = isEffectivelyLocked(editor.state.doc, node.id, parents)
  const backTarget = uiMode === 'sketch'
    ? parentComponentId(editor.state.doc, node.id, parents) : undefined
  const multiEditButton = uiMode === 'figma' && !readOnly && !locked ? (() => {
    const corner = worldToScreen(displayView, apply(matrix, { x: 0, y: 0 }))
    const left = Math.max(8, Math.min(corner.x, Math.max(8, size.width - 148)))
    const top = Math.max(60, Math.min(corner.y, Math.max(60, size.height - 32)))
    return <MultiEditVariantsButton editor={editor} locale={locale} className="canvas-multi-edit-variants"
      style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)`, zIndex: 25 }} />
  })() : null
  const backButton = backTarget ? (() => {
    const corner = worldToScreen(displayView, apply(matrix, { x: 0, y: 0 }))
    const left = Math.max(8, Math.min(corner.x, Math.max(8, size.width - 136)))
    const top = Math.max(60, Math.min(corner.y - 26, Math.max(60, size.height - 32)))
    const label = variantActionLabels[locale].parent
    return <button type="button" className="canvas-back-to-parent" data-testid="canvas-back-to-parent"
      style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)`, zIndex: 25 }}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onClick={() => { editor.select([backTarget]); onRestoreFocus() }}>{label}</button>
  })() : null
  if (node.kind === 'text' && node.textRuns?.some(r => r.link && normalizeSafePrototypeUrl(r.link))) {
    const safeUrl = node.textRuns.map(r => r.link && normalizeSafePrototypeUrl(r.link)).find((u): u is string => !!u)
    if (safeUrl) {
      const anchor = worldToScreen(displayView, apply(matrix, { x: 0, y: node.height }))
      const pillLeft = Math.max(8, Math.min(anchor.x, Math.max(8, size.width - 220)))
      // The blue W × H size pill extends 26px below the selection edge
      // (selectionSizePillLayout offsetY 21 + chip padding 5). Clear it with an
      // 8px gap so the link pill never overlaps it (#5192).
      const pillTop = Math.max(60, Math.min(anchor.y + 34, Math.max(60, size.height - 32)))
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
    if (readOnly || locked || !node.componentSet) return <>{backButton}{multiEditButton}</>
    const firstVariant = node.children.find(cid => !!editor.state.doc.nodes[cid]?.component)
    if (!firstVariant) return <>{backButton}{multiEditButton}</>
    const corner = worldToScreen(displayView, apply(matrix, { x: node.width / 2, y: node.height }))
    const left = Math.max(8, Math.min(corner.x - 12, Math.max(8, size.width - 32)))
    // Clear the W × H size pill, which extends 26px below the selection edge
    // (selectionSizePillLayout offsetY 21 + chip padding 5). 34px keeps an 8px gap.
    const top = Math.max(60, Math.min(corner.y + 34, Math.max(60, size.height - 32)))
    const label = ({ en: 'Add variant', 'zh-CN': '添加变体' })[locale]
    return <>{backButton}{multiEditButton}<button type="button" aria-label={label} title={label} className="sketch-add-variant figma-add-variant"
      data-testid="canvas-add-variant-btn" data-figma-add-variant={node.id}
      style={{ left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)` }}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onClick={() => { editor.addVariant(firstVariant); onRestoreFocus() }}>
      <svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <circle cx="6.5" cy="6.5" r="5.5" />
        <path d="M3.5 6.5h6M6.5 3.5v6" />
      </svg>
    </button></>
  }
  if (!node.component && !node.componentSet) return backButton
  const action = sketchComponentAction(editor.state.doc, [node.id], editor.parentMap())
  if (!action.enabled || action.kind !== 'add') return backButton
  const corner = worldToScreen(displayView, apply(matrix, { x: node.width, y: 0 }))
  const variantLeft = Math.max(8, Math.min(corner.x + 10, Math.max(8, size.width - 32)))
  const variantTop = Math.max(60, Math.min(corner.y, Math.max(60, size.height - 32)))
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
