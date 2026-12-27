import type { EditorCommand } from './editor-commands'
import { TOOL_COMMANDS } from './tool-registry'
import { interfacePreference, isShortcutCombo, isSketchCommandBarCombo, shortcutOverridesForProfile, type FigmaKeyboardLayout, type ShortcutOverrides, type UiMode } from './interface-preference'
import { usesArrowKeysToRotate, usesOldOutlineShortcuts } from './figma-preferences'
import { EMPTY_SHORTCUT_OVERRIDES } from './shortcut-overrides'
import { sketchBooleanCommands, sketchBooleanCommandIds } from './sketch-boolean-commands'
import { pixelPreviewShortcut } from '../../design-desktop/src/shortcut-platform.mjs'

export type ShortcutProfile = 'figma-like' | 'sketch-like'
export type ShortcutPlatform = 'mac' | 'windows' | 'linux'
export type ShortcutAction = EditorCommand | 'opacity-digit' | 'toggle-lock' | 'toggle-visibility' | 'open-command-search' | 'open-quick-insert' | 'open-sketch-components' | 'open-layer-find' | 'open-layer-find-replace' | 'toggle-layout-guides' | 'toggle-pixel-grid' | 'toggle-pixel-snapping' | 'select-parent' | 'open-shortcut-reference' | 'keyboard-box-select' | 'decrease-font-size' | 'increase-font-size' | 'decrease-font-weight' | 'increase-font-weight' | 'decrease-letter-spacing' | 'increase-letter-spacing' | 'decrease-line-height' | 'increase-line-height' | 'toggle-text-underline' | 'text-bullet-list' | 'text-numbered-list' | 'sketch-toggle-agents' | 'sketch-start-agent-session' | 'sketch-show-prototyping' | 'open-agent-entry' | 'show-layers-panel' | 'show-assets-panel' | 'show-libraries-panel' | 'show-design-panel' | 'show-prototype-panel' | 'show-inspect-panel' | 'interface-scale-in' | 'interface-scale-out' | 'interface-scale-reset' | 'preview-actual-size' | 'figma-run-last-plugin' | 'sketch-show-comments' | 'sketch-include-resolved' | 'sketch-focus-layers' | 'sketch-collapse-layers' | 'toggle-dev-mode' | 'toggle-figma-draw' | 'save-version-history' | 'sketch-deselect' | 'sketch-run-script' | 'sketch-run-last-plugin'
/** Commands with no default key chord that remain searchable and bindable via custom shortcut overrides. */
export const OPTIONAL_SHORTCUT_COMMANDS: readonly ShortcutAction[] = Object.freeze(['zoom-50', 'zoom-200'])
/** Read-only navigation, view, selection, copy, annotation, and inspect
 * shortcuts permitted while Figma Dev Mode (`figmaDev: true`) is active.
 * Aligned with `READ_ONLY_COMMANDS` in `command-search.ts` so mutating
 * shortcuts are never advertised or intercepted in read-only Dev Mode. */
const FIGMA_DEV_ALLOWED_SHORTCUTS: ReadonlySet<ShortcutAction> = new Set([
  'set-tool-default', 'set-tool-hand', 'set-tool-zoom', 'set-tool-comments', 'set-tool-annotate',
  // Switching toolbelts exits Dev Mode. It does not mutate the document.
  'toggle-dev-mode', 'toggle-figma-draw', 'open-shortcut-reference', 'open-command-search',
  'open-layer-find', 'find-next', 'find-previous', 'open-agent-entry',
  'toggle-ui', 'minimize-ui', 'toggle-left-sidebar',
  'toggle-outlines', 'toggle-pixel-grid', 'toggle-pixel-preview', 'toggle-pixel-snapping',
  'toggle-layout-guides', 'toggle-rulers', 'figma-show-comments',
  'show-layers-panel', 'show-assets-panel', 'show-libraries-panel',
  'show-design-panel', 'show-prototype-panel', 'show-inspect-panel',
  'interface-scale-in', 'interface-scale-out', 'interface-scale-reset',
  'zoom-in', 'zoom-out', 'zoom-50', 'zoom-100', 'zoom-200', 'zoom-fit', 'zoom-selection', 'center-selection',
  'zoom-next-frame', 'zoom-previous-frame', 'next-page', 'previous-page',
  'go-to-main-component',
  'copy', 'copy-properties', 'copy-as-png',
  'select-all', 'select-inverse', 'select-matching', 'select-parent', 'keyboard-box-select',
])
export type ShortcutContext = { profile: ShortcutProfile; platform: ShortcutPlatform; desktop?: boolean; uiMode?: UiMode; keyboardLayout?: FigmaKeyboardLayout; figmaDraw?: boolean; /** Figma Dev Mode read-only inspector: creative tool shortcuts are disabled. */ figmaDev?: boolean; /** Figma vector edit: B paints vector regions instead of inserting code. */ vectorEdit?: boolean; /** FigJam/whiteboard context: S arms Sticky note instead of Slice. */ figjam?: boolean; profileExplicit?: boolean }
export type ShortcutBinding = { command: ShortcutAction; combo: string; repeat?: boolean; preserveFrameContents?: true; physicalCode?: string }
export type ShortcutKey = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing' | 'defaultPrevented'> & { keyCode?: number; getModifierState?: (key: string) => boolean }
export function shortcutProfileForUiMode(mode: UiMode): ShortcutProfile {
  return mode === 'sketch' ? 'sketch-like' : 'figma-like'
}
export function shortcutContextForLayout(context: ShortcutContext): ShortcutContext {
  if (context.profileExplicit) return context
  const profile = context.uiMode ? shortcutProfileForUiMode(context.uiMode) : context.profile
  return profile === context.profile ? context : { ...context, profile }
}
export function shortcutPlatform(platform = typeof navigator === 'undefined' ? '' : navigator.platform): ShortcutPlatform {
  return /Mac|iPhone|iPad/.test(platform) ? 'mac' : /Win/.test(platform) ? 'windows' : 'linux'
}
const common: ShortcutBinding[] = [
  { command: 'open-shortcut-reference', combo: 'Ctrl+Shift+/', physicalCode: 'Slash' },
  { command: 'undo', combo: 'Mod+Z' }, { command: 'redo', combo: 'Mod+Shift+Z' },
  { command: 'copy', combo: 'Mod+C' }, { command: 'cut', combo: 'Mod+X' }, { command: 'paste', combo: 'Mod+V' },
  { command: 'paste-over-selection', combo: 'Mod+Shift+V' }, { command: 'duplicate', combo: 'Mod+D' },
  { command: 'group', combo: 'Mod+G' }, { command: 'ungroup', combo: 'Mod+Shift+G' },
  { command: 'select-all', combo: 'Mod+A' }, { command: 'rename', combo: 'F2' },
  { command: 'delete', combo: 'Backspace' }, { command: 'delete', combo: 'Delete' },
  { command: 'copy-properties', combo: 'Mod+Alt+C' }, { command: 'paste-properties', combo: 'Mod+Alt+V' },
  { command: 'frame-selection', combo: 'Mod+Alt+G' },
  { command: 'create-component', combo: 'Mod+Alt+K' },
  { command: 'place-image', combo: 'Mod+Shift+K', physicalCode: 'KeyK' },
  { command: 'select-inverse', combo: 'Mod+Shift+A' }, { command: 'select-matching', combo: 'Mod+Alt+A' },
  { command: 'toggle-lock', combo: 'Mod+Shift+L' }, { command: 'toggle-visibility', combo: 'Mod+Shift+H' },
  { command: 'flip-horizontal', combo: 'Shift+H' }, { command: 'flip-vertical', combo: 'Shift+V' },
  { command: 'bring-forward', combo: 'Mod+]' }, { command: 'send-backward', combo: 'Mod+[' },
  { command: 'bring-to-front', combo: 'Mod+Alt+]' }, { command: 'send-to-back', combo: 'Mod+Alt+[' },
  { command: 'zoom-in', combo: '+', repeat: true }, { command: 'zoom-in', combo: '=', repeat: true },
  { command: 'zoom-in', combo: 'Mod++', repeat: true }, { command: 'zoom-in', combo: 'Mod+=', repeat: true },
  { command: 'zoom-out', combo: '-', repeat: true }, { command: 'zoom-out', combo: 'Shift+-', repeat: true }, { command: 'zoom-out', combo: 'Mod+-', repeat: true },
  // Browser-safe aliases remain available in both presets.
  { command: 'zoom-100', combo: 'Shift+0' }, { command: 'zoom-fit', combo: 'Shift+1' }, { command: 'zoom-selection', combo: 'Shift+2' },
  ...Array.from({ length: 10 }, (_, digit): ShortcutBinding => ({ command: 'opacity-digit', combo: String(digit) })),
  { command: 'swap-fills-and-strokes', combo: 'Shift+X' },
  { command: 'toggle-text-bold', combo: 'Mod+B' },
  { command: 'toggle-text-italic', combo: 'Mod+I' },
  { command: 'toggle-text-underline', combo: 'Mod+U', physicalCode: 'KeyU' },
  { command: 'toggle-text-strikethrough', combo: 'Mod+Shift+X', physicalCode: 'KeyX' },
]
const figmaBindings: ShortcutBinding[] = [
  { command: 'copy-as-png', combo: 'Mod+Shift+C' },
  { command: 'figma-show-comments', combo: 'Shift+C' },
  // Figma Run Last Plugin: Alt+Ctrl+P on Windows/Linux, Option+Command+P on Mac.
  // The native Plugins item displays this accelerator; the renderer owns it
  // because Windows/Linux Alt chords stay out of the native menu accelerator table.
  { command: 'figma-run-last-plugin', combo: 'Alt+Mod+P', physicalCode: 'KeyP' },
  { command: 'toggle-outlines', combo: 'Mod+Y' },
  { command: 'toggle-outlines', combo: 'Shift+O' },
  { command: 'detach-instance', combo: 'Mod+Alt+B' },
  { command: 'toggle-pixel-grid', combo: "Shift+'", physicalCode: 'Quote' },
  { command: 'toggle-pixel-snapping', combo: "Mod+Shift+'", physicalCode: 'Quote' },
  // Figma UI3 hides chrome with ⌘\, minimizes it with ⇧\, and toggles the left sidebar with ⇧⌘\.
  { command: 'toggle-ui', combo: 'Mod+\\', physicalCode: 'Backslash' },
  { command: 'minimize-ui', combo: 'Shift+\\', physicalCode: 'Backslash' },
  { command: 'toggle-left-sidebar', combo: 'Mod+Shift+\\', physicalCode: 'Backslash' },
  { command: 'select-parent', combo: '\\' },
]

type LayoutKey = Readonly<{ key: string; physicalCode: string }>
type LayoutCombo = Readonly<{ combo: string; physicalCode: string }>
type LayoutSymbols = Readonly<{
  commandSearch: LayoutKey
  selectParent: LayoutKey
  toggleUi: LayoutCombo
  pixelGrid: LayoutCombo
  pixelSnapping: LayoutCombo
  removeFill: LayoutCombo
  removeStroke: LayoutCombo
  sendBackward: LayoutKey
  bringForward: LayoutKey
  fontLess: LayoutKey
  fontMore: LayoutKey
  /** Optional distinct pair for weight/spacing/line-height where Figma's table differs from font size. */
  stepLess?: LayoutKey
  stepMore?: LayoutKey
  /** Layout-specific minimize UI chords when Backslash is reassigned. */
  minimizeUi?: LayoutCombo
  minimizeUiMod?: LayoutCombo
  /** Portuguese's documented front/back keys collide with its text-size chord. */
  omitShiftBring?: boolean
}>
const layoutKey = (key: string, physicalCode: string): LayoutKey => Object.freeze({ key, physicalCode })
const layoutCombo = (combo: string, physicalCode: string): LayoutCombo => Object.freeze({ combo, physicalCode })
const US_LAYOUT_SYMBOLS: LayoutSymbols = Object.freeze({
  commandSearch: layoutKey('/', 'Slash'),
  selectParent: layoutKey('\\', 'Backslash'),
  toggleUi: layoutCombo('Mod+\\', 'Backslash'),
  pixelGrid: layoutCombo("Shift+'", 'Quote'),
  pixelSnapping: layoutCombo("Mod+Shift+'", 'Quote'),
  removeFill: layoutCombo('Alt+/', 'Slash'),
  removeStroke: layoutCombo('Shift+/', 'Slash'),
  sendBackward: layoutKey('[', 'BracketLeft'),
  bringForward: layoutKey(']', 'BracketRight'),
  fontLess: layoutKey(',', 'Comma'),
  fontMore: layoutKey('.', 'Period'),
})
/**
 * Figma documents fifteen keyboard layouts. Each row maps the punctuation
 * shortcuts from Figma's layout table; physical codes preserve Alt/Option and
 * symbol-key matching on real keyboards. Keep ids in sync with
 * interface-preference's FIGMA_KEYBOARD_LAYOUTS.
 */
const LAYOUT_SYMBOLS: Partial<Record<FigmaKeyboardLayout, LayoutSymbols>> = {
  'da-danish': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('′', 'Backslash'),
    toggleUi: layoutCombo('$', 'Backquote'),
    pixelGrid: layoutCombo('Shift+′', 'Backslash'),
    pixelSnapping: layoutCombo('Mod+Shift+′', 'Backslash'),
    minimizeUi: layoutCombo('Shift+$', 'Backquote'),
    minimizeUiMod: layoutCombo('Mod+Shift+$', 'Backquote'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('Æ', 'Semicolon'),
    bringForward: layoutKey('Ø', 'Quote'),
    fontLess: layoutKey('Å', 'Minus'),
    fontMore: layoutKey('¨', 'Equal'),
  },
  'fi-finnish': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('′', 'Backslash'),
    toggleUi: layoutCombo('§', 'Backquote'),
    pixelGrid: layoutCombo('Shift+′', 'Backslash'),
    pixelSnapping: layoutCombo('Mod+Shift+′', 'Backslash'),
    minimizeUi: layoutCombo('Shift+§', 'Backquote'),
    minimizeUiMod: layoutCombo('Mod+Shift+§', 'Backquote'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('Ö', 'Semicolon'),
    bringForward: layoutKey('Ä', 'Quote'),
    fontLess: layoutKey('>', 'Period'),
    fontMore: layoutKey('<', 'Comma'),
    stepLess: layoutKey('Å', 'Minus'),
    stepMore: layoutKey('¨', 'Equal'),
  },
  'sv-swedish': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('′', 'Backslash'),
    toggleUi: layoutCombo('$', 'Backquote'),
    pixelGrid: layoutCombo('Shift+′', 'Backslash'),
    pixelSnapping: layoutCombo('Mod+Shift+′', 'Backslash'),
    minimizeUi: layoutCombo('Shift+$', 'Backquote'),
    minimizeUiMod: layoutCombo('Mod+Shift+$', 'Backquote'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('Æ', 'Semicolon'),
    bringForward: layoutKey('Ø', 'Quote'),
    fontLess: layoutKey('Å', 'Minus'),
    fontMore: layoutKey('¨', 'Equal'),
  },
  'fr-azerty': {
    commandSearch: layoutKey(':', 'Slash'),
    selectParent: layoutKey('£', 'Backslash'),
    toggleUi: layoutCombo('Mod+#', 'Backslash'),
    pixelGrid: layoutCombo('Mod+£', 'Quote'),
    pixelSnapping: layoutCombo('Shift+Mod+£', 'Quote'),
    removeFill: layoutCombo('Alt+:', 'Slash'),
    removeStroke: layoutCombo('Shift+:', 'Slash'),
    sendBackward: layoutKey('ˆ', 'BracketLeft'),
    bringForward: layoutKey('$', 'BracketRight'),
    fontLess: layoutKey(';', 'Semicolon'),
    fontMore: layoutKey(',', 'Comma'),
  },
  'de-qwertz': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('#', 'Backslash'),
    // Figma lists the circumflex too; the period chord is the one the shell
    // has handled since #1135.
    toggleUi: layoutCombo('Mod+.', 'Period'),
    pixelGrid: layoutCombo('Mod+#', 'Backslash'),
    pixelSnapping: layoutCombo('Shift+#', 'Backslash'),
    minimizeUi: layoutCombo('Shift+`', 'Backquote'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('Ö', 'BracketLeft'),
    bringForward: layoutKey('Ä', 'BracketRight'),
    fontLess: layoutKey('ß', 'Minus'),
    fontMore: layoutKey('´', 'Equal'),
  },
  'it-italian': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('Ù', 'Backslash'),
    toggleUi: layoutCombo('\\', 'Backquote'),
    pixelGrid: layoutCombo('Shift+Ù', 'Backslash'),
    pixelSnapping: layoutCombo('Mod+Shift+Ù', 'Backslash'),
    minimizeUi: layoutCombo('Shift+\\', 'Backquote'),
    minimizeUiMod: layoutCombo('Mod+Shift+\\', 'Backquote'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('Ò', 'Semicolon'),
    bringForward: layoutKey('À', 'Quote'),
    fontLess: layoutKey('′', 'Minus'),
    fontMore: layoutKey('Ì', 'Equal'),
  },
  'ja-kana': {
    commandSearch: layoutKey('/', 'Slash'),
    selectParent: layoutKey('￥', 'Backslash'),
    toggleUi: layoutCombo('゛', 'Backquote'),
    pixelGrid: layoutCombo('Shift+￥', 'Quote'),
    pixelSnapping: layoutCombo('Mod+Shift+￥', 'Quote'),
    removeFill: layoutCombo('Alt+/', 'Slash'),
    removeStroke: layoutCombo('Shift+/', 'Slash'),
    sendBackward: layoutKey('[', 'BracketLeft'),
    bringForward: layoutKey(']', 'BracketRight'),
    fontLess: layoutKey('>', 'Period'),
    fontMore: layoutKey('<', 'Comma'),
  },
  'ko-korean': {
    ...US_LAYOUT_SYMBOLS,
    selectParent: layoutKey('\\', 'Backslash'),
    toggleUi: layoutCombo('Mod+\\', 'Backslash'),
    removeFill: layoutCombo('Alt+/', 'Slash'),
    removeStroke: layoutCombo('Shift+/', 'Slash'),
    fontLess: layoutKey('>', 'Period'),
    fontMore: layoutKey('<', 'Comma'),
  },
  'nb-norwegian': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('@', 'Backslash'),
    toggleUi: layoutCombo('′', 'Backquote'),
    pixelGrid: layoutCombo('Shift+@', 'Backslash'),
    pixelSnapping: layoutCombo('Mod+Shift+@', 'Backslash'),
    minimizeUi: layoutCombo('Shift+′', 'Backquote'),
    minimizeUiMod: layoutCombo('Mod+Shift+′', 'Backquote'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('Ø', 'Semicolon'),
    bringForward: layoutKey('Æ', 'Quote'),
    fontLess: layoutKey('Å', 'Minus'),
    fontMore: layoutKey('¨', 'Equal'),
  },
  'pt-portuguese': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('\\', 'Backslash'),
    toggleUi: layoutCombo('Mod+§', 'Backslash'),
    pixelGrid: layoutCombo('Shift+\\', 'Quote'),
    pixelSnapping: layoutCombo('Mod+Shift+\\', 'Quote'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('ç', 'Semicolon'),
    bringForward: layoutKey('~', 'Quote'),
    fontLess: layoutKey('ç', 'Semicolon'),
    fontMore: layoutKey('º', 'Equal'),
    stepLess: layoutKey('′', 'Minus'),
    stepMore: layoutKey('º', 'Equal'),
    minimizeUi: layoutCombo('Shift+§', 'Backquote'),
    minimizeUiMod: layoutCombo('Mod+Shift+§', 'Backquote'),
    omitShiftBring: true,
  },
  'es-spanish': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('`', 'BracketLeft'),
    toggleUi: layoutCombo('º', 'Backquote'),
    pixelGrid: layoutCombo('Shift+`', 'BracketLeft'),
    pixelSnapping: layoutCombo('Mod+Shift+`', 'BracketLeft'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('Ñ', 'Semicolon'),
    bringForward: layoutKey('Ç', 'Quote'),
    fontLess: layoutKey('′', 'Minus'),
    fontMore: layoutKey('¡', 'Equal'),
  },
  'es-latam': {
    commandSearch: layoutKey(',', 'Comma'),
    selectParent: layoutKey('´', 'Backquote'),
    toggleUi: layoutCombo('|', 'Backslash'),
    pixelGrid: layoutCombo('Shift+´', 'Backquote'),
    pixelSnapping: layoutCombo('Mod+Shift+´', 'Backquote'),
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
    sendBackward: layoutKey('{', 'BracketLeft'),
    bringForward: layoutKey('}', 'BracketRight'),
    fontLess: layoutKey('′', 'Minus'),
    fontMore: layoutKey('¿', 'Equal'),
  },
  'uk-qwerty': {
    ...US_LAYOUT_SYMBOLS,
    // The U.K. table uses / for Remove fill on both platforms.
    removeFill: layoutCombo('Alt+/', 'Slash'),
  },
  'us-qwerty': US_LAYOUT_SYMBOLS,
  'zh-pinyin': US_LAYOUT_SYMBOLS,
}
function figmaLayoutSymbols(layout: FigmaKeyboardLayout, platform: ShortcutPlatform): LayoutSymbols {
  if (layout === 'uk-qwerty') return {
    ...LAYOUT_SYMBOLS['uk-qwerty']!,
    // U.K. PC moves # onto the ISO Backslash key; macOS keeps \ there.
    selectParent: platform === 'mac' ? layoutKey('\\', 'Backslash') : layoutKey('#', 'Backslash'),
    // § on macOS and ` on Windows share the Backquote physical key.
    toggleUi: layoutCombo(platform === 'mac' ? '§' : '`', 'Backquote'),
  }
  if (layout === 'ja-kana' && platform !== 'mac') return {
    ...LAYOUT_SYMBOLS['ja-kana']!,
    removeFill: layoutCombo('Alt+,', 'Comma'),
    removeStroke: layoutCombo('Shift+,', 'Comma'),
  }
  const mapped = LAYOUT_SYMBOLS[layout]
  if (mapped) {
    if (platform === 'windows' && (layout === 'us-qwerty' || layout === 'zh-pinyin'))
      return { ...mapped, removeFill: US_LAYOUT_SYMBOLS.removeFill }
    if (platform === 'linux' && (layout === 'us-qwerty' || layout === 'zh-pinyin'))
      return { ...mapped, removeFill: layoutCombo('Alt+,', 'Comma') }
    return mapped
  }
  return platform !== 'linux' ? US_LAYOUT_SYMBOLS : { ...US_LAYOUT_SYMBOLS, removeFill: layoutCombo('Alt+,', 'Comma') }
}
function layoutBinding(binding: ShortcutBinding, symbols: LayoutSymbols): ShortcutBinding | null {
  const { command, combo } = binding
  if (symbols.omitShiftBring && (command === 'bring-to-front' || command === 'send-to-back') && combo.startsWith('Mod+Shift+')) return null
  if (command === 'open-command-search') return combo === 'Mod+/'
    ? { ...binding, combo: `Mod+${symbols.commandSearch.key}`, physicalCode: symbols.commandSearch.physicalCode }
    : binding
  if (command === 'select-parent') return combo === '\\'
    ? { ...binding, combo: symbols.selectParent.key, physicalCode: symbols.selectParent.physicalCode }
    : binding
  if (command === 'toggle-ui') return combo === 'Mod+\\'
    ? { ...binding, ...symbols.toggleUi }
    : binding
  if (command === 'minimize-ui') {
    if (combo === 'Shift+\\' && symbols.minimizeUi) return { ...binding, ...symbols.minimizeUi }
    return binding
  }
  if (command === 'toggle-left-sidebar') {
    if (combo === 'Mod+Shift+\\' && symbols.minimizeUiMod) return { ...binding, ...symbols.minimizeUiMod }
    return binding
  }
  if (command === 'toggle-pixel-grid') return combo === "Shift+'"
    ? { ...binding, ...symbols.pixelGrid }
    : binding
  if (command === 'toggle-pixel-snapping') return combo === "Mod+Shift+'"
    ? { ...binding, ...symbols.pixelSnapping }
    : binding
  if (command === 'remove-fill') return combo === 'Alt+/' || combo === 'Alt+,'
    ? { ...binding, ...symbols.removeFill }
    : binding
  if (command === 'remove-stroke') return combo === 'Shift+/'
    ? { ...binding, ...symbols.removeStroke }
    : binding
  if (command === 'bring-forward' || command === 'bring-to-front')
    return combo.includes(']')
      ? { ...binding, combo: combo.replace(']', symbols.bringForward.key), physicalCode: symbols.bringForward.physicalCode }
      : binding
  if (command === 'send-backward' || command === 'send-to-back')
    return combo.includes('[')
      ? { ...binding, combo: combo.replace('[', symbols.sendBackward.key), physicalCode: symbols.sendBackward.physicalCode }
      : binding
  return binding
}

/** View > Show Pixels on Zoom: Control+P on macOS, Alt+Shift+P on Win/Linux so
 * Ctrl+P stays available for Print / Preview Prototype and never collides with
 * the Pen/Pencil keys or ignores Settings > Shortcuts overrides. */
function pixelPreviewBinding(platform: ShortcutPlatform): ShortcutBinding {
  return { command: 'toggle-pixel-preview', combo: pixelPreviewShortcut(platform), physicalCode: 'KeyP' }
}

export function shortcutComboSignature(combo: string, platform: ShortcutPlatform): string | undefined {
  if (!isShortcutCombo(combo)) return undefined
  const parts = combo.split('+')
  const key = parts.pop()!
  const modifiers = new Set<string>()
  for (const part of parts) {
    if (part === 'Mod') modifiers.add(platform === 'mac' ? 'Meta' : 'Ctrl')
    else if (part === 'Ctrl') modifiers.add('Ctrl')
    else if (part === 'Alt') modifiers.add('Alt')
    else if (part === 'Shift') modifiers.add('Shift')
    else if (part === 'Meta') modifiers.add('Meta')
  }
  return `${[...modifiers].sort().join('+')}|${key.toUpperCase()}`
}

// Persisted/customized keys may predate profile isolation. Keep their saved
// values, but never apply an override that steals another current shortcut.
// A preset may itself have intentional contextual aliases; only conflicting
// custom entries are deactivated. Iteration handles restored default aliases.
const effectiveOverridesCache = new WeakMap<ShortcutOverrides, WeakMap<readonly ShortcutBinding[], ShortcutOverrides>>()
export function effectiveShortcutOverrides(context: ShortcutContext, saved?: ShortcutOverrides): ShortcutOverrides {
  const layout = shortcutContextForLayout(context)
  const raw = saved ?? shortcutOverridesForProfile(interfacePreference.getSnapshot().shortcutOverrides, layout.profile)
  if (!Object.keys(raw).length) return raw
  const defaults = shortcutBindings(layout, EMPTY_SHORTCUT_OVERRIDES)
  let byDefault = effectiveOverridesCache.get(raw)
  if (!byDefault) { byDefault = new WeakMap(); effectiveOverridesCache.set(raw, byDefault) }
  const cached = byDefault.get(defaults)
  if (cached) return cached
  const defaultOwners = new Map<string, Set<string>>()
  for (const binding of defaults) {
    const signature = shortcutComboSignature(binding.combo, layout.platform)
    if (!signature) continue
    const owners = defaultOwners.get(signature) ?? new Set<string>()
    owners.add(binding.command); defaultOwners.set(signature, owners)
  }
  const active = new Map(Object.entries(raw))
  while (active.size) {
    const owners = new Map<string, string[]>()
    const rejected = new Set<string>()
    for (const [command, combo] of active) {
      const signature = shortcutComboSignature(combo, layout.platform)
      if (!signature) { rejected.add(command); continue }
      const custom = owners.get(signature) ?? []
      custom.push(command); owners.set(signature, custom)
      for (const owner of defaultOwners.get(signature) ?? []) {
        if (owner !== command && !active.has(owner)) rejected.add(command)
      }
    }
    for (const commands of owners.values()) if (commands.length > 1)
      for (const command of commands) rejected.add(command)
    if (!rejected.size) break
    for (const command of rejected) active.delete(command)
  }
  const result = active.size === Object.keys(raw).length ? raw : Object.freeze(Object.fromEntries(active))
  byDefault.set(defaults, result)
  return result
}

/** Bindings belong to the active editor layout; portable editing keys are shared. */
const bindingCache = new Map<string, readonly ShortcutBinding[]>()
export function shortcutBindings(context: ShortcutContext, overridesOverride?: ShortcutOverrides): readonly ShortcutBinding[] {
  const layout = shortcutContextForLayout(context)
  const { profile, platform, desktop = false, uiMode } = layout
  // Design is the default Figma toolbelt. Draw is the documented exception that keeps B on the brush.
  const figmaDraw = layout.figmaDraw === true
  const figmaDev = layout.figmaDev === true
  const figmaMode = profile === 'figma-like' && (layout.profileExplicit || uiMode !== 'sketch')
  const windowsFigma = figmaMode && platform === 'windows' && uiMode !== 'sketch'
  const keyboardLayout = uiMode === 'sketch' && !figmaMode ? 'us-qwerty'
    : context.keyboardLayout ?? (uiMode ? interfacePreference.getSnapshot().figmaKeyboardLayout : 'us-qwerty')
  const layoutSymbols = figmaLayoutSymbols(keyboardLayout, platform)
  // Sketch's hold-to-preview owns Backquote. Keep Toggle UI available
  // through the common chord when the UK Figma layout uses the same key.
  const symbols = uiMode === 'sketch' && layoutSymbols.toggleUi.physicalCode === 'Backquote'
    ? { ...layoutSymbols, toggleUi: US_LAYOUT_SYMBOLS.toggleUi } : layoutSymbols
  const preferences = interfacePreference.getSnapshot()
  const commandBar = profile === 'sketch-like'
    ? preferences.sketchCommandBar : 'Mod+K'
  const rawOverrides = overridesOverride ?? shortcutOverridesForProfile(preferences.shortcutOverrides, profile)
  const overrideSignature = Object.entries(rawOverrides).sort(([a], [b]) => a.localeCompare(b))
    .map(([command, combo]) => `${command}=${combo}`).join(',')
  const cacheKey = `${commandBar}:${profile}:${platform}:${desktop}:${uiMode ?? ''}:${keyboardLayout}:${figmaDraw ? 'draw' : 'design'}:${figmaDev ? 'dev' : 'design'}:${layout.vectorEdit ? 'vector-edit' : 'design'}:${layout.figjam ? 'figjam' : 'design'}:${layout.profileExplicit ? 'explicit' : 'layout'}:${preferences.figmaOldShortcutsForOutlines ? 'old-outlines' : 'std-outlines'}:${preferences.figmaRotateLayersWithArrowKeys ? 'arrow-rot' : 'no-arrow-rot'}:${overridesOverride && overrideSignature ? 'raw' : 'safe'}:${overrideSignature}`
  const cached = bindingCache.get(cacheKey)
  if (cached) return cached
  // Validate a stored set only on the cache miss; repeated key dispatch keeps
  // the original lookup path. Raw explicit overrides are a separate cache key.
  const overrides = overridesOverride ?? effectiveShortcutOverrides(layout, rawOverrides)
  const tools = new Map<string, string | undefined>(TOOL_COMMANDS.filter(c => c.tool && c.shortcut).map(c => [c.id, c.shortcut]))
  const sketchMarquee = uiMode === 'sketch' || (!uiMode && profile === 'sketch-like')
  tools.delete(sketchMarquee ? 'set-tool-cut' : 'set-tool-marquee')
  tools.set('set-tool-arrow', 'Shift+L')
  tools.set('set-tool-pencil', 'Shift+P')
  const sketchMacSelection = uiMode === 'sketch' && profile === 'sketch-like' && platform === 'mac'
  const sketchSelection = uiMode === 'sketch' && profile === 'sketch-like'
  const useSketchProfile = layout.profileExplicit ? profile === 'sketch-like' : (uiMode === 'sketch' || (!uiMode && profile === 'sketch-like'))
  const sketchModeChrome = uiMode === 'sketch' && useSketchProfile
  const bindings = common.filter(binding =>
    !(useSketchProfile && binding.command === 'toggle-ui') &&
    !(binding.command === 'select-matching' && (uiMode === 'sketch' || useSketchProfile)) &&
    !(useSketchProfile && binding.command === 'select-inverse') &&
    (uiMode !== 'sketch' || binding.command !== 'select-matching') &&
    (!sketchSelection || binding.command !== 'select-inverse') &&
    // Figma's frame-selection chord does not belong to the Sketch layout, and
    // macOS Sketch uses ⌘Y for Create Component. Windows/Linux keep the native
    // Ctrl+Alt+K menu chord (#4752).
    (!sketchModeChrome || binding.command !== 'frame-selection') &&
    !(useSketchProfile && platform === 'mac' && binding.command === 'create-component') &&
    !(platform === 'mac' && ((binding.command === 'zoom-in' && binding.combo === 'Mod++') || (binding.command === 'zoom-out' && binding.combo === 'Mod+-'))))
    .map(binding => ({ ...binding }))
  // On macOS, native Figma 126 and Sketch 2026 advertise ⌘+ / ⌘- / ⌘0 in menus
  // while keeping bare +/-/= and Shift+0 active for keyboard triggers (#8098).
  if (platform === 'mac') {
    bindings.unshift(
      { command: 'zoom-in', combo: 'Mod++', repeat: true },
      { command: 'zoom-out', combo: 'Mod+-', repeat: true },
      { command: 'zoom-100', combo: 'Mod+0' },
    )
  }
  if (useSketchProfile) bindings.push({ command: 'toggle-ui', combo: 'Mod+.', physicalCode: 'Period' })
  if (useSketchProfile) {
    for (const command of ['set-tool-brush', 'set-tool-annotate', 'set-tool-vector-lasso']) tools.delete(command)
  } else {
    const prefs = interfacePreference.getSnapshot()
    const oldOutlines = layout.uiMode !== 'sketch' && usesOldOutlineShortcuts({ uiMode: layout.uiMode ?? prefs.uiMode, figmaOldShortcutsForOutlines: prefs.figmaOldShortcutsForOutlines })
    const filteredFigmaBindings = oldOutlines
      ? [...figmaBindings.filter(b => !(b.command === 'toggle-outlines' && b.combo === 'Shift+O')),
        { command: 'toggle-outlines' as const, combo: 'Ctrl+Shift+3', physicalCode: 'Digit3' }]
      : figmaBindings
    // Keep non-conflicting legacy shortcuts after the primary Windows labels.
    if (windowsFigma) {
      if (layout.desktop) bindings.push({ command: 'copy-link', combo: 'Mod+L', physicalCode: 'KeyL' })
      if (!oldOutlines) bindings.push({ command: 'toggle-outlines', combo: 'Mod+Shift+O', physicalCode: 'KeyO' })
      bindings.push({ command: 'toggle-pixel-preview', combo: pixelPreviewShortcut(platform, 'figma'), physicalCode: 'KeyP' })
    }
    bindings.push(...filteredFigmaBindings, pixelPreviewBinding(platform), {
      command: 'go-to-main-component',
      combo: platform === 'mac' ? 'Mod+Ctrl+Alt+K' : 'Mod+Alt+Shift+K',
      physicalCode: 'KeyK',
    })
    if (layout.uiMode !== 'sketch' && usesArrowKeysToRotate({ uiMode: layout.uiMode ?? prefs.uiMode, figmaRotateLayersWithArrowKeys: prefs.figmaRotateLayersWithArrowKeys })) {
      bindings.push(
        { command: 'rotate-layer-cw', combo: 'Mod+Alt+ArrowUp', physicalCode: 'ArrowUp', repeat: true },
        { command: 'rotate-layer-ccw', combo: 'Mod+Alt+ArrowDown', physicalCode: 'ArrowDown', repeat: true },
        { command: 'rotate-layer-cw-large', combo: 'Mod+Alt+Shift+ArrowUp', physicalCode: 'ArrowUp', repeat: true },
        { command: 'rotate-layer-ccw-large', combo: 'Mod+Alt+Shift+ArrowDown', physicalCode: 'ArrowDown', repeat: true },
      )
    }
  }
  if (profile === 'figma-like')
    bindings.push({ command: 'smooth-join', combo: 'Mod+Shift+J' })
  // Figma Design: B selects Code (the code-block tool). The same account's Draw mode still uses B for the brush.
  // https://help.figma.com/hc/en-us/articles/44193259600535-Code-layers-in-Figma-Design
  // Inside vector edit B is the Paint bucket, matching Figma's vector toolbelt.
  if (figmaMode) {
    // Standard Figma Design has no bare Q (Draw lasso), E (desktop Figma has
    // no eraser chord). Windows also exposes the local annotation tool in Design.
    tools.delete('set-tool-vector-lasso')
    tools.delete('set-tool-eraser')
    if (!windowsFigma || figmaDraw || layout.vectorEdit || layout.figjam) tools.delete('set-tool-annotate')
  }
  if (figmaMode && layout.vectorEdit) {
    tools.delete('set-tool-brush')
    tools.delete('set-tool-code-block')
    tools.set('set-tool-paint-bucket', 'B')
    tools.set('set-tool-vector-lasso', 'Q')
  } else if (figmaMode && !figmaDraw) {
    tools.delete('set-tool-brush')
    tools.set('set-tool-code-block', 'B')
  }
  if (figmaMode && figmaDraw) {
    tools.set('set-tool-shape-builder', 'M')
    tools.set('set-tool-vector-lasso', 'Q')
    tools.set('set-tool-eraser', 'E')
    // Figma Draw's Width tool edits a variable-width stroke profile on
    // the canvas. It stays out of the Design layout, which has no such tool.
    tools.set('set-tool-width', 'Shift+W')
  }
  // Standard Figma Design reserves Q for the contextual Multi-edit variants
  // toggle; Draw and vector editing keep Q on the vector lasso.
  if (figmaMode && layout.uiMode !== 'sketch' && !figmaDraw && !figmaDev && !layout.vectorEdit)
    bindings.push({ command: 'toggle-multi-edit-variants', combo: 'Q', physicalCode: 'KeyQ' })
  if (figmaMode && figmaDev) {
    tools.set('set-tool-annotate', 'Y')
    for (const command of [...tools.keys()]) {
      if (!['set-tool-default', 'set-tool-hand', 'set-tool-zoom', 'set-tool-comments', 'set-tool-annotate'].includes(command)) {
        tools.delete(command)
      }
    }
  }
  // Official Figma Design assigns S to Sticky note and moves Slice to
  // Control+Shift+S on macOS (Ctrl+Alt+Shift+S on Windows/Linux, where
  // Ctrl+Shift+S is Export design copy / Save As). FigJam omits Slice while
  // keeping S = Sticky note; Sketch keeps E = Slice and S = Section.
  if (profile === 'figma-like' && !figmaDev) {
    if (layout.figjam === true) {
      tools.delete('set-tool-slice')
    } else {
      tools.set('set-tool-slice', platform === 'mac' ? 'Ctrl+Shift+S' : 'Mod+Alt+Shift+S')
    }
    if (uiMode !== 'sketch') tools.set('set-tool-sticky', 'S')
  }
  if (uiMode === 'sketch') for (const command of sketchBooleanCommandIds) {
    const { letter } = sketchBooleanCommands[command]
    bindings.push({ command, combo: `Mod+Alt+${letter}`, physicalCode: `Key${letter}` })
  }
  // Hold the backquote key to preview the canvas at 100% actual size in Sketch.
  if (uiMode === 'sketch') bindings.push({ command: 'preview-actual-size', combo: '`', physicalCode: 'Backquote' })
  if (profile === 'sketch-like' && platform === 'mac')
    bindings.push({ command: 'create-component', combo: 'Mod+Y' })
  if (uiMode === 'sketch' && platform === 'mac') bindings.unshift(
    { command: 'sketch-collapse-layers', combo: 'Ctrl+Mod+C', physicalCode: 'KeyC' },
    { command: 'section-selection', combo: 'Ctrl+S' },
    { command: 'toggle-pixel-snapping', combo: 'Ctrl+Mod+X' },
    { command: 'round-to-pixel', combo: 'Mod+Shift+P' },
    { command: 'paste-properties-no-corners', combo: 'Ctrl+Alt+Mod+V' },
    { command: 'paste-as-rich-text', combo: 'Alt+Shift+Mod+V', physicalCode: 'KeyV' },
    { command: 'duplicate-behind', combo: 'Mod+Shift+D' },
    { command: 'sketch-refresh-data', combo: 'Ctrl+Shift+D' },
    { command: 'sketch-transform', combo: 'Ctrl+Mod+T', physicalCode: 'KeyT' },
  )
  if (uiMode === 'sketch' && platform === 'mac' && desktop) bindings.unshift(
    { command: 'zoom-top-level-frame', combo: 'Mod+4' },
    // The explicit Figma shortcut profile already registers Home and End.
    ...(profile === 'figma-like' ? [] : [
      { command: 'zoom-previous-frame' as const, combo: 'Home' },
      { command: 'zoom-next-frame' as const, combo: 'End' },
    ]),
    { command: 'align-left', combo: 'Ctrl+Mod+ArrowLeft' },
    { command: 'align-right', combo: 'Ctrl+Mod+ArrowRight' },
    { command: 'align-top', combo: 'Ctrl+Mod+ArrowUp' },
    { command: 'align-bottom', combo: 'Ctrl+Mod+ArrowDown' },
    { command: 'align-horizontal-center', combo: 'Ctrl+Mod+H' },
    { command: 'align-vertical-center', combo: 'Ctrl+Mod+V' },
  )
  if (profile === 'sketch-like') {
    bindings.push({ command: 'select-matching', combo: 'Mod+Shift+M' })
    tools.set('set-tool-default', undefined); tools.set('set-tool-pen', 'V'); tools.set('set-tool-pencil', 'P')
    tools.set('set-tool-slice', 'E'); tools.set('set-tool-eraser', undefined); tools.set('set-tool-comments', 'N')
    tools.set('set-tool-eyedropper', platform === 'mac' ? 'Ctrl+C' : 'Shift+I')
    tools.set('set-tool-section', 'S')
    tools.set('set-tool-graphic', 'G')
    tools.set('set-tool-rounded-rectangle', 'U')
    // Outline view remains available in Sketch mode; its advertised exit chord
    // must exist in the profile so the banner and menus stay truthful.
    bindings.push({ command: 'toggle-outlines', combo: 'Shift+O' })
    if (uiMode === 'sketch') {
      bindings.push({ command: 'sketch-create-interaction', combo: 'I' })
      bindings.push({ command: 'sketch-replace-with-component', combo: 'Alt+Mod+R', physicalCode: 'KeyR' })
      bindings.push({ command: 'open-sketch-components', combo: 'C' }, { command: 'open-sketch-components', combo: 'Y' })
      bindings.push({ command: 'auto-pin-selection', combo: 'Shift+A' }, { command: 'auto-pin-contents', combo: 'Alt+Shift+A' })
      bindings.push({ command: 'toggle-sketch-borders', combo: 'Shift+B' })
      bindings.push({ command: 'toggle-sketch-fills', combo: 'Shift+F' })
      bindings.push(
        { command: 'toggle-left-sidebar', combo: 'Mod+Alt+1', physicalCode: 'Digit1' },
        { command: 'toggle-right-inspector', combo: 'Mod+Alt+2', physicalCode: 'Digit2' },
        { command: 'toggle-both-sidebars', combo: 'Mod+Alt+3', physicalCode: 'Digit3' },
        { command: 'sketch-design-tab', combo: 'Mod+Shift+1', physicalCode: 'Digit1' },
        { command: 'sketch-prototype-tab', combo: 'Mod+Shift+2', physicalCode: 'Digit2' },
        { command: 'sketch-toggle-agents', combo: platform === 'mac' ? 'Ctrl+J' : 'Ctrl+Alt+J', physicalCode: 'KeyJ' },
        { command: 'sketch-start-agent-session', combo: 'Mod+J', physicalCode: 'KeyJ' },
        { command: 'sketch-show-prototyping', combo: 'Alt+Mod+P', physicalCode: 'KeyP' },
      )
    }
    // Native Sketch is macOS-only. Windows and Linux keep the Sketch layout
    // but need the platform forms of the chords that are otherwise Mac-only,
    // so these commands are not unreachable without a menu.
    if (platform !== 'mac') bindings.push(
      { command: 'duplicate-behind', combo: 'Mod+Shift+D' },
      { command: 'sketch-refresh-data', combo: 'Mod+Alt+Shift+D' },
      { command: 'sketch-transform', combo: 'Mod+Alt+T', physicalCode: 'KeyT' },
      { command: 'round-to-pixel', combo: 'Mod+Shift+P' },
      { command: 'zoom-top-level-frame', combo: 'Mod+4' },
      { command: 'zoom-previous-frame', combo: 'Home' },
      { command: 'zoom-next-frame', combo: 'End' },
      { command: 'align-left', combo: 'Alt+A' },
      { command: 'align-right', combo: 'Alt+D' },
      { command: 'align-top', combo: 'Alt+W' },
      { command: 'align-bottom', combo: 'Alt+S' },
      { command: 'align-horizontal-center', combo: 'Alt+H' },
      { command: 'align-vertical-center', combo: 'Alt+V' },
      { command: 'sketch-move-up', combo: 'Mod+Alt+Shift+ArrowUp', physicalCode: 'ArrowUp' },
      { command: 'paste-as-rich-text', combo: 'Mod+Alt+Shift+V', physicalCode: 'KeyV' },
      { command: 'sketch-focus-layers', combo: 'Alt+Shift+F', physicalCode: 'KeyF' },
      { command: 'sketch-collapse-layers', combo: 'Mod+Alt+Shift+C', physicalCode: 'KeyC' },
      // Sketch 2026.4 chords that were macOS-only: Windows/Linux keep a
      // collision-free platform form instead of requiring a Mac Control key.
      { command: 'section-selection', combo: 'Alt+Shift+G', physicalCode: 'KeyG' },
      { command: 'paste-properties-no-corners', combo: 'Alt+Shift+V', physicalCode: 'KeyV' },
      { command: 'select-all-force', combo: 'Mod+Alt+Shift+A', physicalCode: 'KeyA' },
      { command: 'toggle-rulers', combo: 'Alt+R', physicalCode: 'KeyR' },
      { command: 'toggle-grid', combo: 'Alt+G', physicalCode: 'KeyG' },
      { command: 'sketch-grid-settings', combo: 'Mod+Alt+Shift+G', physicalCode: 'KeyG' },
      { command: 'toggle-layout-guides', combo: 'Alt+L', physicalCode: 'KeyL' },
      { command: 'sketch-layout-settings', combo: 'Mod+Alt+Shift+P', physicalCode: 'KeyP' },
      { command: 'toggle-overview', combo: 'Alt+M', physicalCode: 'KeyM' },
      { command: 'sketch-show-comments', combo: 'Alt+N', physicalCode: 'KeyN' },
      { command: 'sketch-include-resolved', combo: 'Alt+Shift+N', physicalCode: 'KeyN' },
      { command: 'toggle-rotation-origin', combo: 'Alt+Shift+R', physicalCode: 'KeyR' },
      { command: 'toggle-pixel-snapping', combo: 'Mod+Alt+Shift+X', physicalCode: 'KeyX' },
    )
    bindings.push({ command: 'sketch-ignore-stack', combo: 'Mod+Shift+I', physicalCode: 'KeyI' })
    if (platform === 'mac' || desktop) {
      bindings.push(
        { command: 'auto-layout', combo: 'Mod+L' },
        { command: 'remove-auto-layout', combo: 'Mod+Alt+L' },
      )
    }
    // Native Sketch uses Fn↑/Fn↓, reported as PageUp/PageDown.
    bindings.push(
      { command: 'previous-page', combo: 'PageUp' },
      { command: 'next-page', combo: 'PageDown' },
      { command: 'auto-layout', combo: 'Shift+S' },
      { command: 'remove-auto-layout', combo: 'Alt+Shift+S' },
      { command: 'detach-instance', combo: 'Mod+Shift+Y' },
      { command: 'detach-instance', combo: 'Mod+Alt+Y' },
      { command: 'sketch-detach-all-contents', combo: 'Mod+Alt+Shift+Y' },
      { command: 'select-containing-symbol', combo: 'Shift+Escape' },
      { command: 'edit-selection', combo: 'Mod+Enter' },
      // Sketch 2026.4 Layer > Convert to Outlines is Alt+Cmd+O. Close Path has
      // no native chord there, so it stays menu-only instead of holding the
      // Convert to Outlines key.
      { command: 'outline-stroke', combo: 'Mod+Alt+O' },
    )
    if (uiMode === 'sketch') {
      bindings.push({ command: 'edit-parent-component', combo: 'Mod+Shift+Enter' })
      bindings.push(platform === 'mac'
        ? { command: 'sketch-deselect', combo: 'Ctrl+Escape', physicalCode: 'Escape' }
        : { command: 'sketch-deselect', combo: 'Mod+Escape', physicalCode: 'Escape' })
      bindings.push(platform === 'mac'
        ? { command: 'sketch-run-script', combo: 'Ctrl+Shift+K', physicalCode: 'KeyK' }
        : { command: 'sketch-run-script', combo: 'Alt+Shift+K', physicalCode: 'KeyK' })
      bindings.push(platform === 'mac'
        ? { command: 'sketch-run-last-plugin', combo: 'Ctrl+Shift+R', physicalCode: 'KeyR' }
        : { command: 'sketch-run-last-plugin', combo: 'Alt+Shift+L', physicalCode: 'KeyL' })
      if (layout.desktop) bindings.push({ command: 'copy-link', combo: 'Mod+Shift+C', physicalCode: 'KeyC' })
      // On macOS Control+Alt+S is distinct from Subtract (Option+Command+S).
      // Windows/Linux already use Ctrl+Alt+S for Subtract, so Reset Overrides
      // takes a distinct chord there instead of masking the boolean command.
      const resetStyle: ShortcutBinding = platform === 'mac'
        ? { command: 'sketch-style-reset', combo: 'Ctrl+Alt+S', physicalCode: 'KeyS' }
        : { command: 'sketch-style-reset', combo: 'Mod+Shift+Alt+R', physicalCode: 'KeyR' }
      bindings.push(resetStyle)
    }
    // Sketch 2026.4 Show Pixels on Zoom is Control+P on macOS, separate from
    // Control+X; Win/Linux use the shared non-Mac chord so Ctrl+P stays Preview.
    bindings.push(pixelPreviewBinding(platform))
    // Control+X is Cut on Windows and Linux, so the pixel grid takes the Alt
    // form there. The native View menu shows the same chord.
    bindings.push(platform === 'mac'
      ? { command: 'toggle-pixel-grid', combo: 'Ctrl+X' }
      : { command: 'toggle-pixel-grid', combo: 'Alt+X' })
    if (platform === 'mac') bindings.push(
      { command: 'toggle-grid', combo: 'Ctrl+G' },
      { command: 'sketch-grid-settings', combo: 'Ctrl+Mod+G', physicalCode: 'KeyG' },
      { command: 'sketch-layout-settings', combo: 'Ctrl+Mod+L', physicalCode: 'KeyL' },
      { command: 'toggle-layout-guides', combo: 'Ctrl+L' },
      { command: 'toggle-overview', combo: 'Ctrl+M', physicalCode: 'KeyM' },
      { command: 'toggle-rulers', combo: 'Ctrl+R', physicalCode: 'KeyR' },
      // Sketch labels the text alignment chords without a Shift glyph even
      // though US layouts need Shift to type {, | and }.
      { command: 'text-align-left', combo: 'Mod+{', physicalCode: 'BracketLeft' },
      { command: 'text-align-center', combo: 'Mod+|', physicalCode: 'Backslash' },
      { command: 'text-align-right', combo: 'Mod+}', physicalCode: 'BracketRight' },
      { command: 'increase-font-size', combo: 'Mod+Alt+=', physicalCode: 'Equal', repeat: true },
      { command: 'increase-font-size', combo: 'Mod+Alt++', physicalCode: 'Equal', repeat: true },
      { command: 'decrease-font-size', combo: 'Mod+Alt+-', physicalCode: 'Minus', repeat: true },
    )
    if (platform === 'mac') bindings.push(
      { command: 'toggle-rotation-origin', combo: 'Ctrl+Mod+R', physicalCode: 'KeyR' },
    )
    if (platform === 'mac' && uiMode === 'sketch') bindings.push(
      { command: 'save-version-history', combo: 'Ctrl+Mod+S', physicalCode: 'KeyS' },
    )
    if (sketchMacSelection) bindings.push({ command: 'select-all-force', combo: 'Ctrl+Mod+A' })
    if (sketchSelection) bindings.push({ command: 'select-all-top-level', combo: 'Mod+Shift+A' })
    if (desktop) {
      bindings.unshift(
        { command: 'fit-frame-content', combo: 'Mod+Shift+F' },
        { command: 'new-page', combo: 'Mod+Shift+N' },
        ...(platform === 'mac' ? [] : [{ command: 'zoom-100' as const, combo: 'Mod+0' }]),
        { command: 'center-selection', combo: 'Mod+3' },
        { command: 'frame-selection', combo: 'Mod+F' },
      )
      // Off macOS, Sketch's Ctrl+1/2 open Canvas/Assets. Zoom uses the Shift chords.
      if (platform === 'mac' || uiMode !== 'sketch') bindings.unshift(
        { command: 'zoom-fit', combo: 'Mod+1' }, { command: 'zoom-selection', combo: 'Mod+2' },
      )
    }
  } else {
    if (uiMode !== 'sketch' && (profile === 'figma-like' || uiMode === 'figma')) {
      bindings.push(
        { command: 'toggle-dev-mode', combo: 'Shift+D', physicalCode: 'KeyD' },
        { command: 'toggle-figma-draw', combo: 'Alt+Shift+D', physicalCode: 'KeyD' },
        { command: 'convert-to-slot', combo: 'Mod+Shift+S', physicalCode: 'KeyS' },
        { command: 'suggest-auto-layout', combo: platform === 'mac' ? 'Ctrl+Shift+A' : 'Mod+Alt+Shift+A', physicalCode: 'KeyA' },
      )
    }
    if (windowsFigma) bindings.push(
      { command: 'fit-frame-content', combo: 'Mod+Alt+Shift+R', physicalCode: 'KeyR' },
      { command: 'distribute-horizontal', combo: 'Alt+Shift+H', physicalCode: 'KeyH' },
      { command: 'distribute-vertical', combo: 'Alt+Shift+V', physicalCode: 'KeyV' },
      { command: 'flatten', combo: 'Alt+Shift+F', physicalCode: 'KeyF' },
      { command: 'text-create-link', combo: 'Mod+Shift+U', physicalCode: 'KeyU' },
    )
    bindings.push(
      { command: 'open-agent-entry', combo: 'Mod+Enter' },
      { command: 'auto-layout', combo: 'Shift+A' }, { command: 'remove-auto-layout', combo: 'Alt+Shift+A' },
      { command: 'align-left', combo: 'Alt+A' },
      { command: 'align-right', combo: 'Alt+D' },
      { command: 'align-top', combo: 'Alt+W' },
      { command: 'align-bottom', combo: 'Alt+S' },
      { command: 'align-horizontal-center', combo: 'Alt+H' },
      { command: 'align-vertical-center', combo: 'Alt+V' },
      { command: 'distribute-horizontal', combo: 'Ctrl+Alt+H', physicalCode: 'KeyH' },
      // Ctrl+Alt+V is already Mod+Alt+V (paste properties) on Win/Linux.
      { command: 'distribute-vertical', combo: platform === 'mac' ? 'Ctrl+Alt+V' : 'Ctrl+Alt+Shift+V', physicalCode: 'KeyV' },
      { command: 'tidy-selection', combo: windowsFigma ? 'Mod+Shift+Alt+T' : 'Ctrl+Alt+T', physicalCode: 'KeyT' },
      { command: 'boolean-union', combo: 'Alt+Shift+U', physicalCode: 'KeyU' },
      { command: 'boolean-subtract', combo: 'Alt+Shift+S', physicalCode: 'KeyS' },
      { command: 'boolean-intersect', combo: 'Alt+Shift+I', physicalCode: 'KeyI' },
      { command: 'boolean-exclude', combo: 'Alt+Shift+E', physicalCode: 'KeyE' },
      { command: 'open-quick-insert', combo: 'Shift+I' },
      { command: 'zoom-next-frame', combo: 'N' }, { command: 'zoom-previous-frame', combo: 'Shift+N' },
      { command: 'zoom-previous-frame', combo: 'Home' }, { command: 'zoom-next-frame', combo: 'End' },
      { command: 'next-page', combo: 'PageDown' }, { command: 'previous-page', combo: 'PageUp' },
      // Mac desktop Figma: Shift+E toggles Design and Prototype outside vector
      // edit, and the eraser inside vector edit. The outlines view and
      // conversion of strokes have separate shortcuts.
      { command: 'eraser-or-prototype', combo: 'Shift+E' },
      { command: 'delete-and-heal', combo: platform === 'mac' ? 'Shift+Backspace' : 'Shift+Delete' },
      { command: 'outline-stroke', combo: windowsFigma ? 'Mod+Alt+O' : 'Mod+Shift+O' },
      { command: 'join-paths', combo: 'Mod+J', physicalCode: 'KeyJ' },
      // Mac desktop Figma "Remove stroke" is Shift+/. On a US keyboard that
      // chord reports key "?" and code Slash. Control is not part of it:
      // Control+Shift+? opens the shortcuts panel.
      { command: 'remove-stroke', combo: 'Shift+/' },
      // Figma's shortcut panel lists Layout guides as Shift+G on every
      // documented layout, including US/Generic. The zoom-page Control+G
      // chord is not this binding. Sketch keeps its own Ctrl+L handler.
      { command: 'toggle-layout-guides', combo: 'Shift+G' },
      { command: 'toggle-rulers', combo: 'Shift+R', physicalCode: 'KeyR' },
      { command: 'text-align-left', combo: 'Mod+Alt+L', physicalCode: 'KeyL' },
      // Windows adds Shift to Tidy up. Linux adds Shift to text centering.
      { command: 'text-align-center', combo: windowsFigma || platform === 'mac' ? 'Mod+Alt+T' : 'Mod+Shift+Alt+T', physicalCode: 'KeyT' },
      { command: 'text-align-right', combo: 'Mod+Alt+R', physicalCode: 'KeyR' },
      { command: 'text-align-justify', combo: 'Mod+Alt+J', physicalCode: 'KeyJ' },
    )
    // Figma's documented panel table. macOS Option changes the reported digit
    // glyph, so every row matches the physical digit too.
    bindings.push(
      { command: 'show-layers-panel', combo: 'Alt+1', physicalCode: 'Digit1' },
      { command: 'show-assets-panel', combo: 'Alt+2', physicalCode: 'Digit2' },
      { command: 'show-libraries-panel', combo: 'Alt+3', physicalCode: 'Digit3' },
      { command: 'show-design-panel', combo: 'Alt+8', physicalCode: 'Digit8' },
      { command: 'show-prototype-panel', combo: 'Alt+9', physicalCode: 'Digit9' },
      { command: 'show-inspect-panel', combo: 'Alt+0', physicalCode: 'Digit0' },
    )
    // Figma accessibility: ⌥⇧⌘= / - / 0 on macOS, Ctrl+Shift+Alt on Windows
    // and Linux. The physical key carries the chord because Option+Shift
    // reports ±, — and º rather than the ASCII glyphs.
    const interfaceScale = platform === 'mac' ? 'Alt+Shift+Mod' : 'Mod+Shift+Alt'
    bindings.push(
      { command: 'interface-scale-in', combo: `${interfaceScale}+=`, physicalCode: 'Equal' },
      { command: 'interface-scale-out', combo: `${interfaceScale}+-`, physicalCode: 'Minus' },
      { command: 'interface-scale-reset', combo: `${interfaceScale}+0`, physicalCode: 'Digit0' },
    )
    // layoutBinding applies the platform and keyboard layout to this chord.
    bindings.push({ command: 'remove-fill', combo: 'Alt+/' })
    // Figma documents Shift, rather than Alt, for the Windows front/back chord.
    if (platform !== 'mac') for (const binding of bindings) {
      if (binding.command === 'bring-to-front') binding.combo = 'Mod+Shift+]'
      if (binding.command === 'send-to-back') binding.combo = 'Mod+Shift+['
    }
    bindings.unshift({ command: 'bring-to-front', combo: ']' }, { command: 'send-to-back', combo: '[' })
    if (desktop && platform !== 'mac') bindings.push({ command: 'zoom-100', combo: 'Mod+0' })
  }
  // Figma desktop and Sketch both expose Mod+Arrow dimension nudges on every
  // platform (Ctrl+Arrow / Ctrl+Shift+Arrow on Windows and Linux).
  for (const [key, dimension, direction] of [['ArrowRight', 'width', 'increase'], ['ArrowLeft', 'width', 'decrease'], ['ArrowDown', 'height', 'increase'], ['ArrowUp', 'height', 'decrease']] as const) {
    const command = `resize-${dimension}-${direction}` as const
    bindings.push({ command, combo: `Mod+${key}`, repeat: true },
      { command: `resize-${dimension}-${direction}-large`, combo: `Mod+Shift+${key}`, repeat: true })
    // Mac Sketch Option keeps contents fixed while resizing. Shift uses
    // the large increment for a container.
    if (profile === 'sketch-like' && platform === 'mac') {
      bindings.push(
        { command, combo: `Mod+Alt+${key}`, repeat: true, preserveFrameContents: true },
        { command: `resize-${dimension}-${direction}-large`, combo: `Mod+Shift+Alt+${key}`, repeat: true, preserveFrameContents: true },
      )
    }
  }
  if (desktop) bindings.push({ command: 'ungroup', combo: 'Mod+Backspace' }, { command: 'ungroup', combo: 'Mod+Delete' })
  if (desktop) {
    bindings.unshift(
      { command: 'rename', combo: 'Mod+R' },
      { command: 'paste-to-replace', combo: 'Mod+Shift+R' },
    )
  }
  if (uiMode === 'sketch' && (!layout.profileExplicit || profile === 'sketch-like') && platform === 'mac') {
    // Option can change the character reported by the bracket key on macOS.
    // Windows/Linux keep the same bracket chords the native Arrange menu shows.
    for (const binding of bindings) {
      if (binding.command === 'bring-to-front') binding.physicalCode = 'BracketRight'
      if (binding.command === 'send-to-back') binding.physicalCode = 'BracketLeft'
    }
  }
  if (platform !== 'mac' && profile === 'sketch-like') bindings.push({ command: 'redo', combo: 'Mod+Y' })
  // Keep the primary labels and profile-specific Shift+Delete behavior.
  // These aliases use the normal editor command, focus and override gates.
  if (desktop && platform === 'windows') bindings.push(
    { command: 'copy', combo: 'Mod+Insert' },
    { command: 'paste', combo: 'Shift+Insert' },
  )
  bindings.push({ command: 'mask-selection', combo: platform === 'mac' ? 'Mod+Ctrl+M' : 'Mod+Alt+M' })
  // Keep Ctrl+E as a secondary Windows shortcut and Command+E first on Mac.
  if (layout.profileExplicit ? profile === 'figma-like' : uiMode !== 'sketch') bindings.push({ command: 'flatten', combo: 'Mod+E' })
  else bindings.push({ command: 'export-selected', combo: 'Mod+E' })
  if (profile === 'figma-like' && platform === 'mac')
    bindings.push({ command: 'flatten', combo: 'Alt+Shift+F', physicalCode: 'KeyF' })
  for (const [command, combo] of tools) if (combo) {
    const physicalCode = command === 'set-tool-slice' && (combo.includes('Ctrl+') || combo.includes('Alt+')) ? 'KeyS' : undefined
    bindings.push({ command: command as EditorCommand, combo, ...(physicalCode ? { physicalCode } : {}) })
  }
  if (!(figmaMode && figmaDev)) bindings.push({ command: 'set-tool-frame', combo: 'A' })
  if (profile === 'sketch-like' && uiMode !== 'figma') bindings.push({ command: 'set-tool-hotspot', combo: 'W' })
  if (profile === 'sketch-like' && !uiMode) bindings.push({ command: 'open-sketch-components', combo: 'C' })
  if (profile === 'figma-like') bindings.push(
    { command: 'keyboard-box-select', combo: platform === 'mac' ? 'Alt+Space' : 'Ctrl+Space', physicalCode: 'Space' },
  )
  // Figma Quick Actions and the Sketch command bar share Mod+K. S is
  // Section in Sketch 2026.4 and Slice in Figma.
  // The keyboard-layout table also opens Quick Actions with Mod+/ on
  // US/Generic, remapped to Mod+, for German QWERTZ. Mod+K stays.
  const commandBarPhysicalCode = commandBar.includes('Alt+')
    ? shortcutPhysicalCodeForKey(parseShortcutCombo(commandBar).key) : undefined
  bindings.push({ command: 'open-command-search', combo: commandBar,
    ...(commandBarPhysicalCode ? { physicalCode: commandBarPhysicalCode } : {}) })
  if (profile === 'figma-like') bindings.push(
    { command: 'open-command-search', combo: 'Mod+/', physicalCode: 'Slash' },
  )
  // Desktop Figma Find & Replace. Browsers keep Mod+F. Sketch desktop Mod+F remains frame-selection.
  if (profile === 'figma-like' && desktop) {
    bindings.push({ command: 'open-layer-find', combo: 'Mod+F' })
    bindings.push({ command: 'open-layer-find-replace', combo: 'Alt+Mod+F', physicalCode: 'KeyF' })
    bindings.push({ command: 'find-next', combo: 'Mod+Shift+F', physicalCode: 'KeyF' })
    // Desktop Sketch already uses this chord for Duplicate Behind.
    if (uiMode !== 'sketch' || platform !== 'mac')
      bindings.push({ command: 'find-previous', combo: 'Mod+Shift+D', physicalCode: 'KeyD' })
  }
  if (profile === 'figma-like' && platform === 'mac' && !figmaDev) bindings.push({ command: 'set-tool-eyedropper', combo: 'Ctrl+C' })
  if (profile === 'figma-like' && !figmaDev) bindings.push({ command: 'set-tool-pencil', combo: 'Alt+P' })
  // Figma's layout table uses comma/period for Generic and ß/´ for German.
  // Underline is documented separately and uses the same letter in both.
  if (profile === 'figma-like') {
    const german = keyboardLayout === 'de-qwertz'
    const { key: less, physicalCode: lessCode } = symbols.fontLess
    const { key: more, physicalCode: moreCode } = symbols.fontMore
    const { key: stepLess, physicalCode: stepLessCode } = symbols.stepLess ?? symbols.fontLess
    const { key: stepMore, physicalCode: stepMoreCode } = symbols.stepMore ?? symbols.fontMore
    const size = german && platform !== 'mac' ? 'Mod' : 'Mod+Shift'
    // Generic Windows keyboards use Alt+,/. for tracking and Alt+/ for fill.
    // Layouts whose stepping pair occupies Minus/Equal also use Alt so they
    // never collide with Mod+Shift+Alt+-/= interface-scale chords.
    const windowsTracking = windowsFigma && (keyboardLayout === 'us-qwerty' || keyboardLayout === 'zh-pinyin')
    const tracking = windowsTracking || german || keyboardLayout === 'uk-qwerty' || platform === 'mac' ||
      stepLessCode === 'Minus' || stepMoreCode === 'Equal'
      ? 'Alt' : 'Mod+Shift+Alt'
    const step = (command: ShortcutAction, combo: string, physicalCode: string): ShortcutBinding => ({ command, combo, physicalCode, repeat: true })
    bindings.push(
      step('decrease-font-size', `${size}+${less}`, lessCode), step('increase-font-size', `${size}+${more}`, moreCode),
      step('decrease-font-weight', `Mod+Alt+${stepLess}`, stepLessCode), step('increase-font-weight', `Mod+Alt+${stepMore}`, stepMoreCode),
      step('decrease-letter-spacing', `${tracking}+${stepLess}`, stepLessCode), step('increase-letter-spacing', `${tracking}+${stepMore}`, stepMoreCode),
      step('decrease-line-height', `Shift+Alt+${stepLess}`, stepLessCode), step('increase-line-height', `Shift+Alt+${stepMore}`, stepMoreCode),
      ...(platform === 'mac' ? [{ command: 'toggle-text-underline' as const, combo: 'Alt+U', physicalCode: 'KeyU' }] : []),
      { command: 'text-bullet-list', combo: 'Mod+Shift+8', physicalCode: 'Digit8' },
      { command: 'text-numbered-list', combo: 'Mod+Shift+7', physicalCode: 'Digit7' },
    )
    if (windowsTracking) bindings.push(
      step('decrease-letter-spacing', 'Mod+Shift+Alt+,', 'Comma'),
      step('increase-letter-spacing', 'Mod+Shift+Alt+.', 'Period'),
    )
  }
  // Sketch 2026 text menu chords: Option+Command+=/- step the font size and
  // Control+Option+T/L tighten or loosen tracking. They stay renderer-owned
  // so the native menu can show the chord without swallowing focus.
  if (profile === 'sketch-like') {
    const step = (command: ShortcutAction, combo: string, physicalCode: string): ShortcutBinding => ({ command, combo, physicalCode, repeat: true })
    // Control+Alt+T/L collide with Transform / Remove Stack Layout on
    // Windows and Linux, where Control+Alt has the same modifiers as Mod+Alt.
    const kerning = platform === 'mac' ? 'Ctrl+Alt' : 'Mod+Shift+Alt'
    bindings.push(
      step('increase-font-size', 'Alt+Mod+=', 'Equal'), step('decrease-font-size', 'Alt+Mod+-', 'Minus'),
      step('decrease-letter-spacing', `${kerning}+T`, 'KeyT'), step('increase-letter-spacing', `${kerning}+L`, 'KeyL'),
    )
    if (platform === 'mac' || uiMode === 'sketch') bindings.push(
      { command: 'text-change-typeface', combo: 'Mod+T', physicalCode: 'KeyT' },
      { command: 'text-bullet-list', combo: 'Mod+Shift+8', physicalCode: 'Digit8' },
      { command: 'text-numbered-list', combo: 'Mod+Shift+7', physicalCode: 'Digit7' },
    )
    if (platform !== 'mac' && uiMode === 'sketch') bindings.push(
      { command: 'text-align-left', combo: 'Mod+Shift+[', physicalCode: 'BracketLeft' },
      { command: 'text-align-center', combo: 'Mod+Shift+\\', physicalCode: 'Backslash' },
      { command: 'text-align-right', combo: 'Mod+Shift+]', physicalCode: 'BracketRight' },
    )
  }
  if (profile === 'figma-like' && uiMode !== 'sketch' && keyboardLayout === 'de-qwertz') {
    bindings.push(
      { command: 'toggle-ui', combo: 'Mod+`', physicalCode: 'Backquote' },
      { command: 'minimize-ui', combo: 'Mod+Shift+`', physicalCode: 'Backquote' },
    )
  }
  const emittedOverrides = new Set<string>()
  const resolved: ShortcutBinding[] = []
  for (const binding of bindings) {
    if (figmaDev && !FIGMA_DEV_ALLOWED_SHORTCUTS.has(binding.command)) continue
    if (binding.command !== 'open-command-search' && binding.combo === commandBar) continue
    if (uiMode === 'sketch' && ['set-tool-code-block', 'set-tool-annotate', 'set-tool-vector-lasso', 'set-tool-width'].includes(binding.command)) continue
    if (uiMode === 'figma' && (binding.command.startsWith('sketch-') ||
        ['set-tool-graphic', 'set-tool-hotspot', 'set-tool-rounded-rectangle', 'select-containing-symbol', 'edit-selection', 'text-change-typeface'].includes(binding.command))) continue
    const layoutResolved = profile === 'figma-like' ? layoutBinding(binding, symbols) : binding
    if (!layoutResolved) continue
    const override = Object.prototype.hasOwnProperty.call(overrides, layoutResolved.command)
      ? overrides[layoutResolved.command] : undefined
    let next: ShortcutBinding
    if (override) {
      if (emittedOverrides.has(layoutResolved.command)) continue
      emittedOverrides.add(layoutResolved.command)
      next = { ...layoutResolved, combo: override }
      // Never inherit the old binding's physicalCode when custom-rebinding (#4983).
      delete next.physicalCode
    } else next = { ...layoutResolved }
    const { key } = parseShortcutCombo(next.combo)
    const needsPhysicalCode = override
      ? next.combo.includes('Alt+') || !/^[A-Za-z0-9]$/.test(key)
      : (desktop || profile === 'sketch-like') &&
        next.combo.includes('Alt+') && (/^[A-Z]$/.test(key) || key === '[' || key === ']' || key === '/')
    if (next.physicalCode === undefined && needsPhysicalCode) {
      const physicalCode = shortcutPhysicalCodeForKey(key)
      if (physicalCode) next.physicalCode = physicalCode
    } else if (override && !needsPhysicalCode) {
      delete next.physicalCode
    }
    resolved.push(Object.freeze(next))
  }
  for (const command of OPTIONAL_SHORTCUT_COMMANDS) {
    if (figmaDev && !FIGMA_DEV_ALLOWED_SHORTCUTS.has(command)) continue
    if (emittedOverrides.has(command) || !Object.prototype.hasOwnProperty.call(overrides, command)) continue
    const combo = overrides[command]
    if (!combo || combo === commandBar) continue
    emittedOverrides.add(command)
    const { key } = parseShortcutCombo(combo)
    const needsPhysicalCode = combo.includes('Alt+') || !/^[A-Za-z0-9]$/.test(key)
    const physicalCode = needsPhysicalCode ? shortcutPhysicalCodeForKey(key) : undefined
    resolved.push(Object.freeze({ command, combo, ...(physicalCode ? { physicalCode } : {}) }))
  }
  const result = Object.freeze(resolved)
  bindingCache.set(cacheKey, result)
  return result
}
export function shortcutPhysicalCodeForKey(key: string): string | undefined {
  if (/^[A-Z]$/.test(key)) return `Key${key}`
  if (/^[0-9]$/.test(key)) return `Digit${key}`
  const mapped: Readonly<Record<string, string>> = {
    '/': 'Slash', '.': 'Period', ',': 'Comma', '[': 'BracketLeft', ']': 'BracketRight',
    '\\': 'Backslash', "'": 'Quote', ';': 'Semicolon', '-': 'Minus', '=': 'Equal', '`': 'Backquote',
    Space: 'Space', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
  }
  return mapped[key]
}
/** '+' and 'Mod++' are the plus key. A slash chord such as 'Mod+/' is not. */
function splitShortcutCombo(combo: string): { modifiers: string[]; key: string } {
  if (combo === '+' || combo.endsWith('++')) {
    const head = combo === '+' ? '' : combo.slice(0, -2)
    return { modifiers: head ? head.split('+').filter(Boolean) : [], key: '+' }
  }
  const parts = combo.split('+')
  const key = parts.pop() ?? ''
  return { modifiers: parts.filter(Boolean), key }
}
/** Every combo the binding tables can produce is parsed once instead of once
 * per keystroke per binding. The tables are static, so the cache stays bounded. */
const parsedComboCache = new Map<string, { modifiers: string[]; key: string }>()
function parseShortcutCombo(combo: string): { modifiers: string[]; key: string } {
  let parsed = parsedComboCache.get(combo)
  if (!parsed) {
    if (parsedComboCache.size >= 512) parsedComboCache.clear()
    parsed = splitShortcutCombo(combo)
    parsedComboCache.set(combo, parsed)
  }
  return parsed
}
/** A binding plus the modifier state it requires. `matchesResolved` rejects on
 * a Mod/Ctrl/Alt mismatch before any other test, so this triple partitions the
 * catalog exactly: scanning one bucket cannot change which binding wins. */
type ResolvedBinding = { binding: ShortcutBinding; key: string; meta: boolean; ctrl: boolean; alt: boolean; shift: boolean }
type CommandIndex = {
  /** First binding per command, in binding order. */
  byCommand: Map<string, ShortcutBinding>
  /** Every binding per command, in binding order. */
  allByCommand: Map<string, ShortcutBinding[]>
}
const modifierSlot = (meta: boolean, ctrl: boolean, alt: boolean) => (meta ? 1 : 0) | (ctrl ? 2 : 0) | (alt ? 4 : 0)
/** `shortcutBindings` returns a frozen cached array, so these identity keys stay
 * valid for the whole session and every lookup below is built at most once. */
const commandIndexCache = new WeakMap<readonly ShortcutBinding[], CommandIndex>()
const modifierIndexCache = new WeakMap<readonly ShortcutBinding[], Map<ShortcutPlatform, Map<number, ResolvedBinding[]>>>()
function commandIndexFor(bindings: readonly ShortcutBinding[]): CommandIndex {
  let index = commandIndexCache.get(bindings)
  if (!index) {
    const byCommand = new Map<string, ShortcutBinding>(), allByCommand = new Map<string, ShortcutBinding[]>()
    for (const binding of bindings) {
      if (!byCommand.has(binding.command)) byCommand.set(binding.command, binding)
      const all = allByCommand.get(binding.command)
      if (all) all.push(binding); else allByCommand.set(binding.command, [binding])
    }
    index = { byCommand, allByCommand }
    commandIndexCache.set(bindings, index)
  }
  return index
}
function modifierIndexFor(bindings: readonly ShortcutBinding[], platform: ShortcutPlatform): Map<number, ResolvedBinding[]> {
  let perPlatform = modifierIndexCache.get(bindings)
  if (!perPlatform) { perPlatform = new Map(); modifierIndexCache.set(bindings, perPlatform) }
  let index = perPlatform.get(platform)
  if (!index) {
    index = new Map()
    for (const binding of bindings) {
      const { modifiers, key } = parseShortcutCombo(binding.combo)
      const mod = modifiers.includes('Mod')
      const meta = modifiers.includes('Meta') || (mod && platform === 'mac')
      const ctrl = modifiers.includes('Ctrl') || (mod && platform !== 'mac')
      const alt = modifiers.includes('Alt')
      const slot = modifierSlot(meta, ctrl, alt)
      const resolved: ResolvedBinding = { binding, key, meta, ctrl, alt, shift: modifiers.includes('Shift') }
      const bucket = index.get(slot)
      if (bucket) bucket.push(resolved); else index.set(slot, [resolved])
    }
    perPlatform.set(platform, index)
  }
  return index
}
/** First binding for a command in a binding array. Callers that would otherwise
 * rescan the catalog per keystroke or per render use this. */
export function shortcutBindingForCommand(bindings: readonly ShortcutBinding[], command: string): ShortcutBinding | undefined {
  return commandIndexFor(bindings).byCommand.get(command)
}
const MAC_OPTION_OUTPUTS: Readonly<Record<string, readonly [string, string, boolean]>> = Object.freeze({
  '©': ['G', 'KeyG', false], 'Å': ['A', 'KeyA', true],
  'å': ['A', 'KeyA', false], '∫': ['B', 'KeyB', false], 'ı': ['B', 'KeyB', true],
  'ç': ['C', 'KeyC', false], 'Ç': ['C', 'KeyC', true],
  '∂': ['D', 'KeyD', false], 'Î': ['D', 'KeyD', true],
  '´': ['E', 'KeyE', true], 'ƒ': ['F', 'KeyF', false], 'Ï': ['F', 'KeyF', true],
  '˙': ['H', 'KeyH', false], 'Ó': ['H', 'KeyH', true],
  'ˆ': ['I', 'KeyI', true], '∆': ['J', 'KeyJ', false], '˚': ['K', 'KeyK', false],
  '¬': ['L', 'KeyL', false], 'Ò': ['L', 'KeyL', true],
  'µ': ['M', 'KeyM', false],
  'ø': ['O', 'KeyO', false], 'Ø': ['O', 'KeyO', true],
  'π': ['P', 'KeyP', false], '®': ['R', 'KeyR', false],
  'ß': ['S', 'KeyS', false], 'Í': ['S', 'KeyS', true],
  '†': ['T', 'KeyT', false], 'ˇ': ['T', 'KeyT', true],
  '¨': ['U', 'KeyU', true],
  '√': ['V', 'KeyV', false], '◊': ['V', 'KeyV', true],
  '∑': ['W', 'KeyW', false], '„': ['W', 'KeyW', true],
  '≈': ['X', 'KeyX', false], '˛': ['X', 'KeyX', true],
  '¥': ['Y', 'KeyY', false], 'Á': ['Y', 'KeyY', true],
  'Ω': ['Z', 'KeyZ', false], '¸': ['Z', 'KeyZ', true],
  '¡': ['1', 'Digit1', false], '⁄': ['1', 'Digit1', true],
  '™': ['2', 'Digit2', false], '€': ['2', 'Digit2', true],
  '“': ['[', 'BracketLeft', false], '‘': [']', 'BracketRight', false],
  '÷': ['/', 'Slash', false],
})
function matchesResolved(event: ShortcutKey, { binding, key, meta, ctrl, alt, shift }: ResolvedBinding, platform: ShortcutPlatform, desktop = false) {
  const { physicalCode, command } = binding
  // '{', '}' and '|' require Shift on US layouts even though the chord label
  // omits it; match the physical key instead of the shifted state.
  const shiftedGlyph = key === '{' ? 'BracketLeft' : key === '}' ? 'BracketRight' : key === '|' ? 'Backslash' : undefined
  // '+' requires Shift on common layouts, but not on a keypad or all layouts.
  const shiftMatches = key === '+' || event.shiftKey === shift || (shiftedGlyph !== undefined && event.shiftKey && event.code === shiftedGlyph)
  if (event.metaKey !== meta || event.ctrlKey !== ctrl || event.altKey !== alt || !shiftMatches) return false
  if (shiftedGlyph !== undefined && event.code !== shiftedGlyph) return false
  if (shift && ((key === '[' && event.code === 'BracketLeft') || (key === ']' && event.code === 'BracketRight'))) return true
  if (key === '-' && shift && event.code === 'Minus') return true
  if (/^\d$/.test(key) && shift && event.code === `Digit${key}`) return true
  // Shift+/ produces "?" on US keyboards. Match the Slash key, not every "?".
  if (key === '/' && shift && event.code === 'Slash') return true
  if (command === 'toggle-multi-edit-variants' && physicalCode && event.code && event.code !== physicalCode) return false
  if (event.key.toLowerCase() === key.toLowerCase()) return true
  // The Mac desktop used KeyA for Figma's Option+Command+A even when
  // the keyboard layout supplies a different Option character.
  if (desktop && platform === 'mac' && command === 'select-matching' && alt && key === 'A' && event.code === 'KeyA')
    return event.key !== 'Dead'
  if (physicalCode && event.code === physicalCode && !/^[a-z]$/i.test(event.key)) return true
  // Explicit US/Generic Option outputs only. Preserve logical ASCII keys on
  // other layouts; never guess a base key for unknown symbols or dead keys.
  if (platform === 'mac' && alt && !/^[\x00-\x7f]+$/.test(event.key)) {
    // French AZERTY macOS Option+A ('æ' on KeyQ) and Option+W ('‹' on KeyZ).
    if (event.key === 'æ' && event.code === 'KeyQ' && !event.shiftKey && key.toUpperCase() === 'A') return true
    if (event.key === '‹' && event.code === 'KeyZ' && !event.shiftKey && key.toUpperCase() === 'W') return true
    const known = MAC_OPTION_OUTPUTS[event.key]
    return !!known && key.toUpperCase() === known[0] && (!event.code || event.code === known[1]) && event.shiftKey === known[2]
  }
  return false
}
const NATIVE_SKETCH_MENU_COMBOS: ReadonlySet<string> = new Set([
  'Mod+,', 'Mod+Shift+,', 'Mod+Shift+O', 'Mod+Shift+S', 'Mod+Alt+Shift+S', 'Mod+Alt+Shift+L', 'Mod+Shift+W',
])
const CODE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  Slash: '/', Period: '.', Comma: ',', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Quote: "'", Semicolon: ';', Minus: '-', Equal: '=', Space: 'Space', Backquote: '`',
  ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
})
export function shortcutKeyFromKeyEvent(event: Pick<ShortcutKey, 'key' | 'code'>): string | undefined {
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3)
  if (/^Digit[0-9]$/.test(event.code)) return event.code.slice(5)
  if (/^F(?:[1-9]|1[0-2])$/.test(event.code)) return event.code
  if (CODE_KEYS[event.code]) return CODE_KEYS[event.code]
  if (event.key === ' ') return 'Space'
  if (event.key.length === 1 && /^[A-Za-z0-9\/.,\[\]\\;'`\-=]$/.test(event.key)) return event.key.toUpperCase()
  if (/^Arrow(?:Up|Down|Left|Right)$|^F(?:[1-9]|1[0-2])$/.test(event.key)) return event.key
  return undefined
}
// Native file, inspector and workspace actions don't all go through the
// editor registry. Never assign a competing command-bar chord to them.
export function recordSketchCommandBar(event: ShortcutKey, platform: 'mac' | 'windows' | 'linux' = 'mac'): string | undefined {
  const mac = platform === 'mac'
  const primary = mac ? event.metaKey : event.ctrlKey && !event.metaKey
  if (!primary || event.repeat || event.isComposing || event.keyCode === 229 ||
      event.getModifierState?.('AltGraph')) return
  const key = shortcutKeyFromKeyEvent(event)
  if (!key) return
  const combo = ['Mod', ...(mac && event.ctrlKey ? ['Ctrl'] : []), ...(event.altKey ? ['Alt'] : []),
    ...(event.shiftKey ? ['Shift'] : []), key].join('+')
  if (!isSketchCommandBarCombo(combo)) return
  if (combo === 'Mod+K') return combo
  if (NATIVE_SKETCH_MENU_COMBOS.has(combo)) return
  const bindings = shortcutBindings({ profile:'sketch-like', platform, desktop:true, uiMode:'sketch' })
  const physical = { metaKey:mac, ctrlKey:mac ? event.ctrlKey : true, altKey:event.altKey, shiftKey:event.shiftKey,
    key, code:event.code, repeat:false, isComposing:false, defaultPrevented:false }
  const index = modifierIndexFor(bindings, platform)
  // The recorded chord is Mod+…, so only a Mod bucket can collide. Boolean
  // geometry shortcuts share Option+Command+letter on macOS and were the
  // reported false intercept for Option+Command+S; keep those assignable here
  // while other registered commands and native menu accelerators stay blocked.
  for (const resolved of index.get(modifierSlot(mac, mac ? event.ctrlKey : false, event.altKey)) ?? []) {
    if (resolved.binding.command === 'open-command-search' || resolved.binding.command.startsWith('boolean-')) continue
    if (matchesResolved(physical, resolved, platform)) return
  }
  return combo
}

export function resolveShortcut(event: ShortcutKey, context: ShortcutContext): ShortcutBinding | null {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key === 'Process' || event.getModifierState?.('AltGraph')) return null
  // `matchesResolved` rejects on a Mod/Ctrl/Alt mismatch before any other test,
  // so the bucket for the event's own modifier state holds every candidate in
  // binding order and the first match is the one a full scan would find.
  const bucket = modifierIndexFor(shortcutBindings(context), context.platform)
    .get(modifierSlot(!!event.metaKey, !!event.ctrlKey, !!event.altKey))
  if (!bucket) return null
  const dead = event.key === 'Dead'
  for (const resolved of bucket) {
    if (dead && !resolved.binding.physicalCode) continue
    if (matchesResolved(event, resolved, context.platform, context.desktop)) return resolved.binding
  }
  // Windows reports Cyrillic, Greek and other local letters even when
  // Control is down. Prefer the logical layout above, then look up common
  // editing keys in the active profile, including user overrides.
  if (context.desktop && context.platform === 'windows' && event.ctrlKey && !event.altKey && !event.metaKey &&
      /^Key[ACDGVXYZ]$/.test(event.code) && /^\p{L}$/u.test(event.key) && !/\p{Script=Latin}/u.test(event.key)) {
    return bucket.find(entry => entry.shift === event.shiftKey && entry.key.toUpperCase() === event.code[3])?.binding ?? null
  }
  return null
}
function normalizedShortcutCommand(command: ShortcutAction): ShortcutAction {
  return command === 'lock-selection' || command === 'unlock-selection' ? 'toggle-lock' : command === 'hide-selection' || command === 'show-selection' ? 'toggle-visibility' : command
}
export function shortcutLabel(command: ShortcutAction, context: ShortcutContext): string | undefined {
  const combo = commandIndexFor(shortcutBindings(context)).byCommand.get(normalizedShortcutCommand(command))?.combo
  return combo ? formatShortcutCombo(combo, context.platform) : undefined
}
/** Every distinct label for a command, in binding order. */
export function shortcutLabels(command: ShortcutAction, context: ShortcutContext): string {
  const labels: string[] = []
  for (const binding of commandIndexFor(shortcutBindings(context)).allByCommand.get(normalizedShortcutCommand(command)) ?? []) {
    const label = formatShortcutCombo(binding.combo, context.platform)
    if (!labels.includes(label)) labels.push(label)
  }
  return labels.join(' / ')
}
/** File/host commands share the same modifier presentation as editor commands. */
const macModifierOrder = ['Ctrl', 'Alt', 'Shift', 'Mod']
const macArrows: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '⏎' }
const MAC_MODIFIER_NAMES: Readonly<Record<string, string>> = Object.freeze({ Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Backspace: '⌫' })
const OTHER_MODIFIER_NAMES: Readonly<Record<string, string>> = Object.freeze({ Mod: 'Ctrl', Backspace: 'Backspace' })
export function formatShortcutCombo(combo: string, platform: ShortcutPlatform): string {
  const names = platform === 'mac' ? MAC_MODIFIER_NAMES : OTHER_MODIFIER_NAMES
  const { modifiers, key } = parseShortcutCombo(combo)
  const ordered = platform === 'mac'
    ? [...modifiers].sort((a, b) => macModifierOrder.indexOf(a) - macModifierOrder.indexOf(b))
    : modifiers
  const shown = platform === 'mac' ? (macArrows[key] ?? key) : key
  if (shown === '+') {
    const prefix = ordered.map(part => names[part] || part).join(platform === 'mac' ? '' : '+')
    return prefix ? (platform === 'mac' ? `${prefix}+` : `${prefix}++`) : '+'
  }
  return [...ordered, shown].map(part => names[part] || part).join(platform === 'mac' ? '' : '+')
}
export function formatAriaKeyShortcuts(combo: string, platform: ShortcutPlatform): string {
  const { modifiers, key } = parseShortcutCombo(combo)
  const mapped = modifiers.map(part => part === 'Mod' ? (platform === 'mac' ? 'Meta' : 'Control') : part === 'Ctrl' ? 'Control' : part)
  return [...mapped, key].join('+')
}
/** First command id per tool, matching the previous `find` order. */
const toolCommandIds = new Map<string, string>()
for (const entry of TOOL_COMMANDS) if (entry.tool && !toolCommandIds.has(entry.tool)) toolCommandIds.set(entry.tool, entry.id)
export function toolShortcutLabel(tool: string, context: ShortcutContext): string {
  const command = toolCommandIds.get(tool)
  if (tool === 'frame' && context.uiMode !== 'sketch' && context.profile !== 'sketch-like') {
    return (command ? commandIndexFor(shortcutBindings(context)).allByCommand.get(command) ?? [] : [])
      .map(binding => formatShortcutCombo(binding.combo, context.platform)).join(' / ')
  }
  return command ? shortcutLabel(command as EditorCommand, context) || '' : ''
}
/** Machine-readable `aria-keyshortcuts` value for a mapped tool; empty when unbound. */
export function toolAriaShortcut(tool: string, context: ShortcutContext): string {
  const command = toolCommandIds.get(tool)
  const combo = command ? commandIndexFor(shortcutBindings(context)).byCommand.get(command)?.combo : undefined
  return combo ? formatAriaKeyShortcuts(combo, context.platform) : ''
}
