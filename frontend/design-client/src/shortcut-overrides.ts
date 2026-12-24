/** Shortcut overrides are stored per Figma/Sketch shortcut scheme so a chord
 * customized in one scheme never leaks into and collides with another scheme's
 * defaults (#5943). */
export type ShortcutOverrideScheme = 'figma' | 'sketch'
export type ShortcutOverrides = Readonly<Record<string, string>>
export type ShortcutOverridesByScheme = Readonly<Record<ShortcutOverrideScheme, ShortcutOverrides>>
export const EMPTY_SHORTCUT_OVERRIDES: ShortcutOverrides = Object.freeze({})
export const EMPTY_SHORTCUT_OVERRIDES_BY_SCHEME: ShortcutOverridesByScheme = Object.freeze({
  figma: EMPTY_SHORTCUT_OVERRIDES,
  sketch: EMPTY_SHORTCUT_OVERRIDES,
})
export function shortcutSchemeForProfile(profile: 'figma-like' | 'sketch-like'): ShortcutOverrideScheme {
  return profile === 'sketch-like' ? 'sketch' : 'figma'
}
export function shortcutSchemeForUiMode(mode: 'figma' | 'sketch'): ShortcutOverrideScheme {
  return mode === 'sketch' ? 'sketch' : 'figma'
}
export function shortcutOverridesForScheme(
  overrides: ShortcutOverridesByScheme,
  scheme: ShortcutOverrideScheme,
): ShortcutOverrides {
  return overrides[scheme] ?? EMPTY_SHORTCUT_OVERRIDES
}
export function shortcutOverridesForProfile(
  overrides: ShortcutOverridesByScheme,
  profile: 'figma-like' | 'sketch-like',
): ShortcutOverrides {
  return shortcutOverridesForScheme(overrides, shortcutSchemeForProfile(profile))
}
export function withShortcutOverrides(
  overrides: ShortcutOverridesByScheme,
  scheme: ShortcutOverrideScheme,
  slot: ShortcutOverrides,
): ShortcutOverridesByScheme {
  return Object.freeze({
    figma: scheme === 'figma' ? slot : overrides.figma,
    sketch: scheme === 'sketch' ? slot : overrides.sketch,
  })
}
