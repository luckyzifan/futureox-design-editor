import type { CSSProperties } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { desktopBridge } from './desktop'
import { dispatchEditorCommand } from './editor-commands'
import type { Editor } from './engine'
import { useFigmaDevMode } from './figma-dev-mode'
import type { InterfaceLocale } from './interface-preference'
import { multiEditVariantsLabel, multiEditVariantsStatus } from './multi-edit-variants'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { shortcutLabel, shortcutPlatform } from './shortcut-profiles'

/** Contextual Figma Multi-edit variants switch shared by the floating toolbar,
 * inspector header, selection actions and canvas context menu. */
export function MultiEditVariantsButton({
  editor,
  locale,
  showLabel = false,
  className,
  style,
  testId = 'multi-edit-variants-toggle',
}: {
  editor: Editor
  locale: InterfaceLocale
  showLabel?: boolean
  className?: string
  style?: CSSProperties
  testId?: string
}) {
  useEditorPanelSlice(editor, panel => ({
    doc: panel.doc, page: panel.page, selection: panel.selection, busy: panel.busy,
    interactionActive: editor.interactionActive, readOnly: editor.readOnly,
    session: editor.sessionGeneration,
  }))
  const profile = useShortcutProfile()
  const profileMode = useShortcutProfileMode()
  const devMode = useFigmaDevMode()
  if (devMode || editor.readOnly) return null
  const status = multiEditVariantsStatus(editor)
  if (!status.available) return null
  const label = multiEditVariantsLabel(locale)
  const shortcut = shortcutLabel('toggle-multi-edit-variants', {
    profile,
    platform: shortcutPlatform(),
    desktop: !!desktopBridge(),
    uiMode: 'figma',
    profileExplicit: profileMode !== 'follow-layout',
  }) ?? 'Q'
  return <button
    type="button"
    className={`multi-edit-variants-toggle${showLabel ? ' show-label' : ''}${className ? ` ${className}` : ''}`}
    data-testid={testId}
    aria-label={label}
    aria-pressed={status.active}
    aria-keyshortcuts={shortcut}
    title={`${label} (${shortcut})`}
    disabled={status.disabled}
    style={style}
    onPointerDown={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
    onClick={() => { void dispatchEditorCommand(editor, 'toggle-multi-edit-variants') }}
  >
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
      <rect x="2.1" y="2.1" width="7.2" height="7.2" rx="1" />
      <rect x="6.7" y="6.7" width="7.2" height="7.2" rx="1" />
      <path d="M9.8 4.3 9.9 8l1.2-1 1.8 3-.8.5-1.8-3-1 1.1L9.8 4.3Z" fill="currentColor" stroke="none" />
    </svg>
    {showLabel ? <span>{label}</span> : <span className="sr-only">{label}</span>}
  </button>
}
