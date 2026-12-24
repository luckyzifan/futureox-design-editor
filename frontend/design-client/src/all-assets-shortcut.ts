import { interfacePreference } from './interface-preference'
import { effectiveShortcutOverrides } from './shortcut-profiles'
import { getShortcutProfile, isShortcutProfileExplicit } from './shortcut-preference'

function isAllAssetsCombo(combo: string, platform: 'mac' | 'windows' | 'linux'): boolean {
  const parts = combo.split('+')
  const key = parts.pop()
  if (!key || key.toUpperCase() !== 'E') return false
  const modifiers = new Set<string>()
  for (const part of parts) {
    if (part === 'Mod') modifiers.add(platform === 'mac' ? 'Meta' : 'Ctrl')
    else modifiers.add(part)
  }
  const primary = platform === 'mac' ? 'Meta' : 'Ctrl'
  return modifiers.size === 2 && modifiers.has(primary) && modifiers.has('Shift')
}

/** Sketch's All Assets shortcut is ⇧⌘E. Shift+E without Command stays the Figma eraser / prototype chord.
 * Honors explicit user shortcutOverrides bound to ⇧⌘E / Ctrl+Shift+E so capture phase never hijacks custom rebindings. */
export function matchesAllAssetsShortcut(
  event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; repeat?: boolean; isComposing?: boolean; getModifierState?: (key: 'AltGraph') => boolean },
  platform: 'mac' | 'windows' | 'linux',
  overrides: Readonly<Record<string, string>> = effectiveShortcutOverrides({ profile: getShortcutProfile(), platform, uiMode: interfacePreference.getSnapshot().uiMode, desktop: true, profileExplicit: isShortcutProfileExplicit() }),
): boolean {
  if (event.getModifierState?.('AltGraph') || event.repeat || event.altKey || event.isComposing) return false
  if (event.key.toLowerCase() !== 'e' || !event.shiftKey) return false
  const primaryMatches = platform === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (!primaryMatches) return false
  return !Object.values(overrides).some(combo => isAllAssetsCombo(combo, platform))
}
