import { useLayoutEffect, useRef } from 'react'
import { useInterfacePreferences } from './interface-preference'
import { applyInterfaceLayout, FIGMA_LAYOUT_COMBO, SKETCH_LAYOUT_COMBO } from './interface-layout'
import { focusLayoutSwitchButton, focusLayoutSwitchFallback, requestLayoutSwitchFocus, takeLayoutSwitchFocus } from './layout-focus'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'

/** Persistent Figma / Sketch layout. The shell reads data-ui-mode from the same preference.
 * Each layout also selects the matching editor shortcut profile. */
export function UiModeSwitch({ disabled = false }: { disabled?: boolean }) {
  const { uiMode, locale } = useInterfacePreferences()
  const label = locale === 'en' ? 'Interface layout' : '界面布局'
  const platform = shortcutPlatform()
  const figmaKeys = formatShortcutCombo(FIGMA_LAYOUT_COMBO, platform)
  const sketchKeys = formatShortcutCombo(SKETCH_LAYOUT_COMBO, platform)
  const figmaButton = useRef<HTMLButtonElement>(null)
  const sketchButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const target = takeLayoutSwitchFocus()
    if (!target || target !== uiMode) return
    const button = target === 'figma' ? figmaButton.current : sketchButton.current
    if (focusLayoutSwitchButton(button)) return
    focusLayoutSwitchFallback()
  }, [uiMode])
  const switchTo = (mode: 'figma' | 'sketch') => {
    if (uiMode !== mode) requestLayoutSwitchFocus(mode)
    applyInterfaceLayout(mode)
  }
  return <div className="ui-mode-switch" role="group" aria-label={label}>
    <button ref={figmaButton} type="button" disabled={disabled} aria-pressed={uiMode === 'figma'} aria-keyshortcuts={FIGMA_LAYOUT_COMBO} title={figmaKeys} onClick={() => switchTo('figma')}>Figma</button>
    <button ref={sketchButton} type="button" disabled={disabled} aria-pressed={uiMode === 'sketch'} aria-keyshortcuts={SKETCH_LAYOUT_COMBO} title={sketchKeys} onClick={() => switchTo('sketch')}>Sketch</button>
  </div>
}
