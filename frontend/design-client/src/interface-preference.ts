import { useSyncExternalStore } from 'react'
import { validColor } from './color'
import { desktopBridge } from './desktop'
import { setFigmaDevMode } from './figma-dev-mode'
import { setFigmaDrawMode } from './figma-toolbelt'
import { interfaceText } from './interface-messages'
import { setRuntimeErrorLocale } from './runtime-error-i18n'
import {
  EMPTY_SHORTCUT_OVERRIDES, EMPTY_SHORTCUT_OVERRIDES_BY_SCHEME,
  shortcutOverridesForProfile, shortcutSchemeForUiMode,
  type ShortcutOverrides, type ShortcutOverridesByScheme,
} from './shortcut-overrides'

export type InterfaceLocale = 'zh-CN' | 'en'
export type UiMode = 'figma' | 'sketch'
export type SketchFrameOrder = 'ltr' | 'rtl'
export type FigmaKeyboardLayout = 'zh-pinyin' | 'da-danish' | 'fi-finnish' | 'fr-azerty' | 'de-qwertz' |
  'it-italian' | 'ja-kana' | 'ko-korean' | 'nb-norwegian' | 'pt-portuguese' | 'es-spanish' |
  'es-latam' | 'sv-swedish' | 'uk-qwerty' | 'us-qwerty'
/** Every layout Figma documents is mapped to its documented shortcuts. */
export type DocumentedFigmaKeyboardLayout = FigmaKeyboardLayout
export const FIGMA_KEYBOARD_LAYOUTS: readonly Readonly<{ id: DocumentedFigmaKeyboardLayout; label: string; mapped: boolean }>[] =
  Object.freeze([
    Object.freeze({ id: 'zh-pinyin', label: 'Chinese (Pinyin)', mapped: true }),
    Object.freeze({ id: 'da-danish', label: 'Danish', mapped: true }),
    Object.freeze({ id: 'fi-finnish', label: 'Finnish', mapped: true }),
    Object.freeze({ id: 'fr-azerty', label: 'French AZERTY', mapped: true }),
    Object.freeze({ id: 'de-qwertz', label: 'Deutsch (QWERTZ)', mapped: true }),
    Object.freeze({ id: 'it-italian', label: 'Italian', mapped: true }),
    Object.freeze({ id: 'ja-kana', label: 'Japanese (Kana)', mapped: true }),
    Object.freeze({ id: 'ko-korean', label: 'Korean', mapped: true }),
    Object.freeze({ id: 'nb-norwegian', label: 'Norwegian', mapped: true }),
    Object.freeze({ id: 'pt-portuguese', label: 'Portuguese', mapped: true }),
    Object.freeze({ id: 'es-spanish', label: 'Spanish', mapped: true }),
    Object.freeze({ id: 'es-latam', label: 'Spanish (Latin America)', mapped: true }),
    Object.freeze({ id: 'sv-swedish', label: 'Swedish', mapped: true }),
    Object.freeze({ id: 'uk-qwerty', label: 'U.K. (Mac / PC)', mapped: true }),
    Object.freeze({ id: 'us-qwerty', label: 'US QWERTY / Generic', mapped: true }),
  ] as const)
export function isFigmaKeyboardLayout(value: unknown): value is FigmaKeyboardLayout {
  return FIGMA_KEYBOARD_LAYOUTS.some(layout => layout.mapped && layout.id === value)
}
/** Official pages + layers column. Figma 126.10.13 is 240pt; Sketch 2026.4.1 is 230pt. */
export const FIGMA_LAYERS_WIDTH = 240
export const SKETCH_LAYERS_WIDTH = 230
/** Shared width shipped before each layout had its own column. */
export const LEGACY_SHARED_LAYERS_WIDTH = 248
export type LayersWidths = Readonly<{ figma: number; sketch: number }>
export const DEFAULT_LAYERS_WIDTHS: LayersWidths = Object.freeze({ figma: FIGMA_LAYERS_WIDTH, sketch: SKETCH_LAYERS_WIDTH })
export const FIGMA_INSPECTOR_WIDTH = 241
export const SKETCH_INSPECTOR_WIDTH = 262
export const LEGACY_SHARED_INSPECTOR_WIDTH = 280
export const RIGHT_PANEL_MIN = 240
export const RIGHT_PANEL_MAX = 480
export const LEFT_PANEL_MIN = 208
/** Sketch's title bar keeps its 138px left cluster and 244px right cluster
 * clear of the macOS traffic-light inset; the official panel defaults satisfy
 * both. Figma keeps its own 208px/240px minimums. */
export const SKETCH_LEFT_PANEL_MIN = 230
export const SKETCH_RIGHT_PANEL_MIN = 262
export type InspectorWidths = Readonly<{ figma: number; sketch: number }>
export const OFFICIAL_INSPECTOR_WIDTHS: InspectorWidths = Object.freeze({ figma: FIGMA_INSPECTOR_WIDTH, sketch: SKETCH_INSPECTOR_WIDTH })
type PanelVisibility = Readonly<{ leftOpen: boolean; rightOpen: boolean }>
type PanelVisibilityByMode = Readonly<Record<UiMode, PanelVisibility>>
const openPanels = Object.freeze({ leftOpen: true, rightOpen: true })
const defaultVisibility = Object.freeze({ figma: openPanels, sketch: openPanels })

function readVisibility(value: Record<string, unknown>, active: UiMode): PanelVisibilityByMode {
  const saved = value.panelVisibility as Partial<PanelVisibilityByMode> | undefined
  const forMode = (mode: UiMode) => {
    // An old shared preference describes the layout that was open when saved.
    const panels = saved?.[mode] ?? (mode === active ? value : openPanels)
    return Object.freeze({ leftOpen: panels.leftOpen !== false, rightOpen: panels.rightOpen !== false })
  }
  return Object.freeze({ figma: forMode('figma'), sketch: forMode('sketch') })
}

export const DEFAULT_SKETCH_COMMAND_BAR = 'Mod+K'
export const RESERVED_SKETCH_COMMAND_BAR_KEYS: ReadonlySet<string> = new Set(['Q', 'W', 'H', 'M', 'N', 'O', 'S', 'T'])
export const RESERVED_SKETCH_COMMAND_BAR_COMBOS: ReadonlySet<string> = new Set([
  'Mod+.',
  'Mod+A', 'Mod+B', 'Mod+C', 'Mod+D', 'Mod+E', 'Mod+F', 'Mod+G', 'Mod+I', 'Mod+J', 'Mod+L', 'Mod+P', 'Mod+R', 'Mod+U', 'Mod+V', 'Mod+X', 'Mod+Y', 'Mod+Z',
  'Mod+Shift+A', 'Mod+Shift+C', 'Mod+Shift+D', 'Mod+Shift+F', 'Mod+Shift+G', 'Mod+Shift+H', 'Mod+Shift+I', 'Mod+Shift+J', 'Mod+Shift+K', 'Mod+Shift+L', 'Mod+Shift+M', 'Mod+Shift+O', 'Mod+Shift+P', 'Mod+Shift+R', 'Mod+Shift+V', 'Mod+Shift+X', 'Mod+Shift+Y', 'Mod+Shift+Z',
  'Mod+Alt+A', 'Mod+Alt+B', 'Mod+Alt+C', 'Mod+Alt+F', 'Mod+Alt+J', 'Mod+Alt+L', 'Mod+Alt+O', 'Mod+Alt+P', 'Mod+Alt+R', 'Mod+Alt+T', 'Mod+Alt+V', 'Mod+Alt+Y',
  'Mod+Alt+Shift+F', 'Mod+Alt+Shift+S', 'Mod+Alt+Shift+L', 'Mod+Alt+Shift+Y',
  'Mod+Ctrl+A', 'Mod+Ctrl+C', 'Mod+Ctrl+F', 'Mod+Ctrl+G', 'Mod+Ctrl+H', 'Mod+Ctrl+L', 'Mod+Ctrl+R', 'Mod+Ctrl+V', 'Mod+Ctrl+X',
  'Mod+Ctrl+Alt+V',
])
const SHORTCUT_MODIFIERS = new Set(['Mod', 'Ctrl', 'Alt', 'Shift', 'Meta'])
const SHORTCUT_KEY_PATTERN = /^(?:[A-Z0-9]|Space|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2])|[\/.,\[\]\\;'`\-=])$/
export function isShortcutCombo(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64) return false
  const parts = value.split('+')
  const key = parts.pop() ?? ''
  if (!parts.length || parts.some(part => !SHORTCUT_MODIFIERS.has(part)) || new Set(parts).size !== parts.length) return false
  return SHORTCUT_KEY_PATTERN.test(key)
}
const SKETCH_COMMAND_BAR_MODIFIERS = ['Mod', 'Ctrl', 'Alt', 'Shift'] as const
/** Canonical Electron-compatible command bar chord: Mod[+Ctrl][+Alt][+Shift]+key. */
export function isSketchCommandBarCombo(value: string) {
  if (!isShortcutCombo(value)) return false
  const parts = value.split('+')
  const key = parts.pop() ?? ''
  if (!/^[A-Z0-9]$/.test(key) && !['/', '.', ',', '[', ']', '\\', "'", '-', '=', 'Space'].includes(key)) return false
  let last = -1
  for (const part of parts) {
    const index = SKETCH_COMMAND_BAR_MODIFIERS.indexOf(part as typeof SKETCH_COMMAND_BAR_MODIFIERS[number])
    if (index <= last) return false
    last = index
  }
  if (last < 0 || parts[0] !== 'Mod') return false
  return !isReservedSketchCommandBarCombo(value)
}
export function isReservedSketchCommandBarCombo(combo: string): boolean {
  if (combo === DEFAULT_SKETCH_COMMAND_BAR) return false
  if (RESERVED_SKETCH_COMMAND_BAR_COMBOS.has(combo)) return true
  const parts = combo.split('+')
  const key = parts.pop() ?? ''
  // Only an unmodified Command+letter system chord is reserved by its letter.
  // Chords with an extra Control/Option/Shift modifier are checked against
  // real command bindings by the recorder instead of their last letter.
  if (parts.length !== 1 || parts[0] !== 'Mod') return false
  return RESERVED_SKETCH_COMMAND_BAR_KEYS.has(key)
}
export function sketchCommandBarCombo(value: unknown) {
  if (typeof value !== 'string' || !isSketchCommandBarCombo(value))
    return DEFAULT_SKETCH_COMMAND_BAR
  return value
}
export type { ShortcutOverrides, ShortcutOverridesByScheme }
export { shortcutOverridesForProfile }
function readShortcutOverrideEntries(value: unknown): ShortcutOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return EMPTY_SHORTCUT_OVERRIDES
  const entries = Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, string] =>
      /^[a-z][a-z0-9-]{1,64}$/.test(entry[0]) && isShortcutCombo(entry[1]))
    .slice(0, 256)
  return entries.length ? Object.freeze(Object.fromEntries(entries)) : EMPTY_SHORTCUT_OVERRIDES
}
function readShortcutOverrides(value: unknown, active: 'figma' | 'sketch'): ShortcutOverridesByScheme {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return EMPTY_SHORTCUT_OVERRIDES_BY_SCHEME
  const record = value as Record<string, unknown>
  const nested = ['figma', 'sketch'].some(scheme => {
    const slot = record[scheme]
    return !!slot && typeof slot === 'object' && !Array.isArray(slot)
  })
  if (nested) {
    return Object.freeze({
      figma: readShortcutOverrideEntries(record.figma),
      sketch: readShortcutOverrideEntries(record.sketch),
    })
  }
  // Pre-#5943 data was one flat map shared by both schemes. Keep it only in
  // the layout scheme that was active when it was saved, so it can never leak
  // into and collide with the other scheme's defaults.
  const legacy = readShortcutOverrideEntries(record)
  if (legacy === EMPTY_SHORTCUT_OVERRIDES) return EMPTY_SHORTCUT_OVERRIDES_BY_SCHEME
  return Object.freeze({
    figma: active === 'figma' ? legacy : EMPTY_SHORTCUT_OVERRIDES,
    sketch: active === 'sketch' ? legacy : EMPTY_SHORTCUT_OVERRIDES,
  })
}
export type SketchAppearance = 'system' | 'light' | 'dark'
export type MarqueeContainMode = 'intersect' | 'contain'
export type LetterSpacingUnit = 'px' | 'percent'
export type LetterSpacingUnits = Readonly<Record<UiMode, LetterSpacingUnit>>
export const DEFAULT_LETTER_SPACING_UNITS: LetterSpacingUnits = Object.freeze({ figma: 'px', sketch: 'px' })
export type RememberViewportByMode = Readonly<Record<UiMode, boolean>>
export const DEFAULT_REMEMBER_VIEWPORT_BY_MODE: RememberViewportByMode = Object.freeze({ figma: false, sketch: true })
function readRememberViewport(value: Record<string, unknown>): RememberViewportByMode {
  const saved = value.rememberViewportByMode
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    const record = saved as Record<string, unknown>
    return Object.freeze({
      figma: typeof record.figma === 'boolean' ? record.figma : DEFAULT_REMEMBER_VIEWPORT_BY_MODE.figma,
      sketch: typeof record.sketch === 'boolean' ? record.sketch : DEFAULT_REMEMBER_VIEWPORT_BY_MODE.sketch,
    })
  }
  // Pre-#7498 stored one shared boolean defaulted to false. Preserve an explicit
  // opt-in (true) across both modes while letting Sketch adopt its native
  // restore-last-view default when only the legacy false default was serialized.
  if (value.rememberViewport === true) return Object.freeze({ figma: true, sketch: true })
  return DEFAULT_REMEMBER_VIEWPORT_BY_MODE
}
function readLetterSpacingUnits(value: unknown): LetterSpacingUnits {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : undefined
  return Object.freeze({
    figma: raw?.figma === 'percent' ? 'percent' : 'px',
    sketch: raw?.sketch === 'percent' ? 'percent' : 'px',
  })
}
/** Sketch's Colors > Guides default, also the historical ruler-guide ink. */
export const DEFAULT_SKETCH_GUIDE_COLOR = '#f24822'
export const DEFAULT_SKETCH_MEASURE_COLOR = '#ed6996'
export const DEFAULT_SKETCH_PROTOTYPE_COLOR = '#ff8a00'
export type SketchNewDocumentColorProfile = 'unmanaged' | 'srgb' | 'display-p3'
export const DEFAULT_SKETCH_NEW_DOCUMENT_COLOR_PROFILE: SketchNewDocumentColorProfile = 'unmanaged'
const GUIDE_HEX_COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i
const GUIDE_RGBA_COLOR = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0(?:\.\d+)?|1(?:\.0+)?|\.\d+))?\s*\)$/i
export function validSketchGuideColor(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 256) return false
  if (GUIDE_HEX_COLOR.test(trimmed)) return true
  if (validColor(trimmed, true)) return true
  const rgba = GUIDE_RGBA_COLOR.exec(trimmed)
  if (!rgba) return false
  const channels = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])]
  if (channels.some(c => !Number.isInteger(c) || c < 0 || c > 255)) return false
  if (rgba[4] !== undefined) {
    const alpha = Number(rgba[4])
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) return false
  }
  return true
}
const normalizeSketchColor = (value: unknown, fallback: string): string =>
  validSketchGuideColor(value) ? value.trim().toLowerCase() : fallback
const guideColorValue = (value: unknown): string => normalizeSketchColor(value, DEFAULT_SKETCH_GUIDE_COLOR)
const measureColorValue = (value: unknown): string => normalizeSketchColor(value, DEFAULT_SKETCH_MEASURE_COLOR)
const prototypeColorValue = (value: unknown): string => normalizeSketchColor(value, DEFAULT_SKETCH_PROTOTYPE_COLOR)
const newDocumentColorProfileValue = (value: unknown): SketchNewDocumentColorProfile =>
  value === 'srgb' || value === 'display-p3' ? value : 'unmanaged'
const appearanceValue = (value: unknown): SketchAppearance => value === 'light' || value === 'dark' ? value : 'system'
export const INTERFACE_SCALE_MIN = 0.75
export const INTERFACE_SCALE_MAX = 1.5
export function clampInterfaceScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1
  return Math.round(Math.max(INTERFACE_SCALE_MIN, Math.min(INTERFACE_SCALE_MAX, value)) * 100) / 100
}
/** Settings presets cover every 0.1 shortcut step plus the original 125% preset. */
export const INTERFACE_SCALE_STEPS: readonly number[] = Object.freeze([0.75, 0.8, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5])
export type DocumentWindowsPreference = 'tabs' | 'separate'
export type SketchAppIcon = 'default' | 'light' | 'dark'
export type InterfacePreferences = Readonly<{ sketchAppearance: SketchAppearance; sketchCanvas: SketchAppearance; interfaceScale: number;
  documentWindows: DocumentWindowsPreference; commandBarReplacesComponents: boolean; sketchCommandBarHideNested: boolean; sketchAppIcon: SketchAppIcon;
  sketchFrameOrder: SketchFrameOrder;
  sketchHideInsertWindow: boolean;
  marqueeContainMode: MarqueeContainMode;
  figmaComments: boolean; figmaAnnotations: boolean; figmaResolved: boolean; figmaMaskOutlines: boolean;
  figmaScreenReader: boolean; figmaSimplifyActionsFocus: boolean; figmaEnhancedContrast: boolean; figmaIgnoreTextShortcuts: boolean;
  figmaKeepToolSelected: boolean; figmaRightClickDragToPan: boolean; figmaShowSlices: boolean; figmaFrameOutlines: boolean;
  figmaInvertZoomDirection: boolean; figmaKeyboardZoomsIntoSelection: boolean; figmaRenameDuplicatedLayers: boolean;
  figmaSnapToGeometry: boolean; figmaSnapToObjects: boolean; figmaFlipObjectsWhileResizing: boolean;
  figmaHighlightLayersOnHover: boolean; figmaShowDimensionsOnObjects: boolean; figmaHideCanvasUiDuringChanges: boolean;
  figmaSmartQuotes: boolean; figmaUseNumberKeysForOpacity: boolean; figmaOldShortcutsForOutlines: boolean;
  figmaRotateLayersWithArrowKeys: boolean; figmaMinimizeLeftNav: boolean; figmaSpellCheck: boolean;
  sketchSelectionColorsAutoCollapse: boolean; sketchSelectionColorsExpanded: boolean | null; sketchSelectionColorsCombineOpacity: boolean;
  sketchComments: boolean; sketchResolved: boolean; sketchPrototyping: boolean; sketchPreserveInstanceSize: boolean; sketchUseCommandBarReplace: boolean; sketchCommandBar: string; sketchOutlines: boolean; sketchHighlights: boolean; sketchGuides: boolean; leftWidth: number; leftWidths: LayersWidths; rightWidth: number; inspectorWidths: InspectorWidths; panelVisibility: PanelVisibilityByMode; leftOpen: boolean; rightOpen: boolean; reducedMotion: boolean; rememberViewportByMode: RememberViewportByMode; rememberViewport: boolean; locale: InterfaceLocale; uiMode: UiMode; figmaKeyboardLayout: FigmaKeyboardLayout; figmaPropertyLabels: boolean;
  sketchAnimateZoom: boolean; sketchZoomSelection: boolean; sketchZoomBack: boolean; sketchInvertScroll: boolean; sketchGuideColor: string;
  sketchMeasureColor: string; sketchPrototypeColor: string; sketchNewDocumentColorProfile: SketchNewDocumentColorProfile;
  letterSpacingUnits: LetterSpacingUnits; shortcutOverrides: ShortcutOverridesByScheme }>
export const INTERFACE_PREFERENCE_KEY = 'forma.interface-preferences.v1'
export const DEFAULT_INTERFACE_PREFERENCES: InterfacePreferences = Object.freeze({ sketchAppearance: 'system', sketchCanvas: 'system', interfaceScale: 1, documentWindows: 'tabs', commandBarReplacesComponents: false, sketchCommandBarHideNested: false, sketchAppIcon: 'default', sketchPreserveInstanceSize: true, sketchUseCommandBarReplace: false, sketchFrameOrder: 'ltr', sketchHideInsertWindow: true, marqueeContainMode: 'intersect', sketchCommandBar: DEFAULT_SKETCH_COMMAND_BAR, sketchOutlines: true, sketchHighlights: true, sketchGuides: true, figmaComments: true, figmaAnnotations: true, figmaResolved: false, figmaMaskOutlines: false, figmaScreenReader: false, figmaSimplifyActionsFocus: false, figmaEnhancedContrast: false, figmaIgnoreTextShortcuts: false, figmaKeepToolSelected: false, figmaRightClickDragToPan: false, figmaShowSlices: true, figmaFrameOutlines: false, figmaInvertZoomDirection: false, figmaKeyboardZoomsIntoSelection: true, figmaRenameDuplicatedLayers: true, figmaSnapToGeometry: true, figmaSnapToObjects: true, figmaFlipObjectsWhileResizing: true, figmaHighlightLayersOnHover: true, figmaShowDimensionsOnObjects: true, figmaHideCanvasUiDuringChanges: false, figmaSmartQuotes: false, figmaUseNumberKeysForOpacity: true, figmaOldShortcutsForOutlines: false, figmaRotateLayersWithArrowKeys: false, figmaMinimizeLeftNav: false, figmaSpellCheck: true, sketchSelectionColorsAutoCollapse: true, sketchSelectionColorsExpanded: null, sketchSelectionColorsCombineOpacity: false, sketchComments: true, sketchResolved: false, sketchPrototyping: false, leftWidth: FIGMA_LAYERS_WIDTH, leftWidths: DEFAULT_LAYERS_WIDTHS, rightWidth: FIGMA_INSPECTOR_WIDTH, inspectorWidths: OFFICIAL_INSPECTOR_WIDTHS, panelVisibility: defaultVisibility, leftOpen: true, rightOpen: true, reducedMotion: false, rememberViewportByMode: DEFAULT_REMEMBER_VIEWPORT_BY_MODE, rememberViewport: false, locale: 'zh-CN', uiMode: 'figma', figmaKeyboardLayout: 'us-qwerty', figmaPropertyLabels: false, sketchAnimateZoom: false, sketchZoomSelection: false, sketchZoomBack: false, sketchInvertScroll: false, sketchGuideColor: DEFAULT_SKETCH_GUIDE_COLOR, sketchMeasureColor: DEFAULT_SKETCH_MEASURE_COLOR, sketchPrototypeColor: DEFAULT_SKETCH_PROTOTYPE_COLOR, sketchNewDocumentColorProfile: DEFAULT_SKETCH_NEW_DOCUMENT_COLOR_PROFILE, letterSpacingUnits: DEFAULT_LETTER_SPACING_UNITS, shortcutOverrides: EMPTY_SHORTCUT_OVERRIDES_BY_SCHEME })
export function panelMinWidth(side: 'left' | 'right', mode: UiMode = 'figma') {
  if (mode === 'sketch') return side === 'left' ? SKETCH_LEFT_PANEL_MIN : SKETCH_RIGHT_PANEL_MIN
  return side === 'left' ? LEFT_PANEL_MIN : RIGHT_PANEL_MIN
}
function defaultPanelWidth(side: 'left' | 'right', mode: UiMode): number {
  if (mode === 'sketch') return side === 'left' ? SKETCH_LAYERS_WIDTH : SKETCH_INSPECTOR_WIDTH
  return side === 'left' ? FIGMA_LAYERS_WIDTH : FIGMA_INSPECTOR_WIDTH
}
export function panelWidth(value: number, side: 'left' | 'right', mode?: UiMode) {
  const resolved = mode ?? interfacePreference.getSnapshot().uiMode
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaultPanelWidth(side, resolved)
  return Math.round(Math.min(RIGHT_PANEL_MAX, Math.max(panelMinWidth(side, resolved), value)))
}
function finiteLeft(value: unknown, fallback: number, mode: UiMode) {
  return typeof value === 'number' && Number.isFinite(value) ? panelWidth(value, 'left', mode) : fallback
}
/** A saved 248 is the old shared default. Any other lone leftWidth was a shared resize and starts both layouts; later drags stay on the active layout. */
export function layersWidthsFrom(input: unknown): LayersWidths {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const raw = value.leftWidths
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    return Object.freeze({ figma: finiteLeft(record.figma, FIGMA_LAYERS_WIDTH, 'figma'), sketch: finiteLeft(record.sketch, SKETCH_LAYERS_WIDTH, 'sketch') })
  }
  const legacy = typeof value.leftWidth === 'number' && Number.isFinite(value.leftWidth) ? value.leftWidth : null
  if (legacy === null || legacy === LEGACY_SHARED_LAYERS_WIDTH) return DEFAULT_LAYERS_WIDTHS
  return Object.freeze({ figma: panelWidth(legacy, 'left', 'figma'), sketch: panelWidth(legacy, 'left', 'sketch') })
}
function readInspectorWidths(value: Record<string, unknown>): InspectorWidths {
  const finiteRight = (width: unknown, mode: UiMode) => typeof width === 'number' && Number.isFinite(width) ? panelWidth(width, 'right', mode) : undefined
  const raw = value.inspectorWidths
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    return Object.freeze({ figma: finiteRight(record.figma, 'figma') ?? FIGMA_INSPECTOR_WIDTH, sketch: finiteRight(record.sketch, 'sketch') ?? SKETCH_INSPECTOR_WIDTH })
  }
  const legacy = typeof value.rightWidth === 'number' && Number.isFinite(value.rightWidth) ? value.rightWidth : null
  if (legacy === null || legacy === LEGACY_SHARED_INSPECTOR_WIDTH) return OFFICIAL_INSPECTOR_WIDTHS
  return Object.freeze({ figma: panelWidth(legacy, 'right', 'figma'), sketch: panelWidth(legacy, 'right', 'sketch') })
}
export function createInterfacePreference(
  storage: () => Pick<Storage, 'getItem' | 'setItem'> | undefined,
  initialLocale = DEFAULT_INTERFACE_PREFERENCES.locale,
) {
  let snapshot = Object.freeze({ ...DEFAULT_INTERFACE_PREFERENCES, locale: initialLocale })
  let initialized = false, persisted = true, savedLocale = false
  const listeners = new Set<() => void>()
  const sanitize = (input: unknown): InterfacePreferences => {
    const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
    const uiMode: UiMode = value.uiMode === 'sketch' ? 'sketch' : 'figma'
    const leftWidths = layersWidthsFrom(value)
    const inspectorWidths = readInspectorWidths(value)
    const panelVisibility = readVisibility(value, uiMode)
    const rememberViewportByMode = readRememberViewport(value)
    const replaceComponentsWithCommandBar =
      value.commandBarReplacesComponents === true || value.sketchUseCommandBarReplace === true
    return Object.freeze({ ...DEFAULT_INTERFACE_PREFERENCES,
      panelVisibility, ...panelVisibility[uiMode],
      sketchAppearance: appearanceValue(value.sketchAppearance),
      sketchCanvas: appearanceValue(value.sketchCanvas),
      interfaceScale: clampInterfaceScale(value.interfaceScale),
      documentWindows: value.documentWindows === 'separate' ? 'separate' : 'tabs',
      commandBarReplacesComponents: replaceComponentsWithCommandBar,
      sketchCommandBarHideNested: value.sketchCommandBarHideNested === true,
      sketchAppIcon: value.sketchAppIcon === 'light' || value.sketchAppIcon === 'dark' ? value.sketchAppIcon : 'default',
      sketchPreserveInstanceSize: value.sketchPreserveInstanceSize !== false,
      sketchUseCommandBarReplace: replaceComponentsWithCommandBar,
      sketchFrameOrder: value.sketchFrameOrder === 'rtl' ? 'rtl' : 'ltr',
      sketchHideInsertWindow: value.sketchHideInsertWindow !== false,
      marqueeContainMode: value.marqueeContainMode === 'contain' ? 'contain' : 'intersect',
      sketchCommandBar: sketchCommandBarCombo(value.sketchCommandBar),
      sketchOutlines: value.sketchOutlines !== false,
      sketchHighlights: value.sketchHighlights !== false,
      sketchGuides: value.sketchGuides !== false,
      figmaComments: value.figmaComments !== false, figmaAnnotations: value.figmaAnnotations !== false,
      figmaResolved: value.figmaResolved === true,
      figmaMaskOutlines: value.figmaMaskOutlines === true,
      figmaScreenReader: value.figmaScreenReader === true,
      figmaSimplifyActionsFocus: value.figmaSimplifyActionsFocus === true,
      figmaEnhancedContrast: value.figmaEnhancedContrast === true,
      figmaIgnoreTextShortcuts: value.figmaIgnoreTextShortcuts === true,
      figmaKeepToolSelected: value.figmaKeepToolSelected === true,
      figmaRightClickDragToPan: value.figmaRightClickDragToPan === true,
      figmaShowSlices: value.figmaShowSlices !== false,
      figmaFrameOutlines: value.figmaFrameOutlines === true,
      figmaInvertZoomDirection: value.figmaInvertZoomDirection === true,
      figmaKeyboardZoomsIntoSelection: value.figmaKeyboardZoomsIntoSelection !== false,
      figmaRenameDuplicatedLayers: value.figmaRenameDuplicatedLayers !== false,
      figmaSnapToGeometry: value.figmaSnapToGeometry !== false,
      figmaSnapToObjects: value.figmaSnapToObjects !== false,
      figmaFlipObjectsWhileResizing: value.figmaFlipObjectsWhileResizing !== false,
      figmaHighlightLayersOnHover: value.figmaHighlightLayersOnHover !== false,
      figmaShowDimensionsOnObjects: value.figmaShowDimensionsOnObjects !== false,
      figmaHideCanvasUiDuringChanges: value.figmaHideCanvasUiDuringChanges === true,
      figmaSmartQuotes: value.figmaSmartQuotes === true,
      figmaUseNumberKeysForOpacity: value.figmaUseNumberKeysForOpacity !== false,
      figmaOldShortcutsForOutlines: value.figmaOldShortcutsForOutlines === true,
      figmaRotateLayersWithArrowKeys: value.figmaRotateLayersWithArrowKeys === true,
      figmaMinimizeLeftNav: value.figmaMinimizeLeftNav === true,
      figmaSpellCheck: value.figmaSpellCheck !== false,
      sketchSelectionColorsAutoCollapse: value.sketchSelectionColorsAutoCollapse !== false,
      sketchSelectionColorsExpanded: typeof value.sketchSelectionColorsExpanded === 'boolean' ? value.sketchSelectionColorsExpanded : null,
      sketchSelectionColorsCombineOpacity: value.sketchSelectionColorsCombineOpacity === true,
      sketchComments: value.sketchComments !== false, sketchResolved: value.sketchResolved === true, sketchPrototyping: value.sketchPrototyping === true,
      reducedMotion: value.reducedMotion === true,
      rememberViewportByMode,
      rememberViewport: rememberViewportByMode[uiMode],
      leftWidths,
      leftWidth: leftWidths[uiMode],
      inspectorWidths,
      rightWidth: inspectorWidths[uiMode],
      locale: value.locale === 'en' || value.locale === 'zh-CN' ? value.locale : initialLocale,
      uiMode,
      figmaKeyboardLayout: isFigmaKeyboardLayout(value.figmaKeyboardLayout) ? value.figmaKeyboardLayout : 'us-qwerty',
      figmaPropertyLabels: value.figmaPropertyLabels === true,
      sketchAnimateZoom: value.sketchAnimateZoom === true,
      sketchZoomSelection: value.sketchZoomSelection === true,
      sketchZoomBack: value.sketchZoomBack === true,
      sketchInvertScroll: value.sketchInvertScroll === true,
      sketchGuideColor: guideColorValue(value.sketchGuideColor),
      sketchMeasureColor: measureColorValue(value.sketchMeasureColor),
      sketchPrototypeColor: prototypeColorValue(value.sketchPrototypeColor),
      sketchNewDocumentColorProfile: newDocumentColorProfileValue(value.sketchNewDocumentColorProfile),
      letterSpacingUnits: readLetterSpacingUnits(value.letterSpacingUnits),
      shortcutOverrides: readShortcutOverrides(value.shortcutOverrides, shortcutSchemeForUiMode(uiMode)),
    })
  }
  const read = () => {
    initialized = true
    let target: Pick<Storage, 'getItem' | 'setItem'> | undefined
    try { target = storage() } catch { persisted = false; return }
    if (!target) { persisted = false; return }
    // A damaged saved JSON must not downgrade a writable store to session-only.
    // Invalid content is ignored and the next set() replaces it.
    persisted = true
    let raw: Record<string, unknown>
    try {
      const parsed = JSON.parse(target.getItem(INTERFACE_PREFERENCE_KEY) || '{}')
      raw = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
    } catch {
      savedLocale = false
      snapshot = sanitize({})
      setRuntimeErrorLocale(snapshot.locale)
      return
    }
    savedLocale = raw.locale === 'en' || raw.locale === 'zh-CN'
    snapshot = sanitize(raw)
    setRuntimeErrorLocale(snapshot.locale)
  }
  const getSnapshot = () => { if (!initialized) read(); return snapshot }
  const external = (event: StorageEvent) => {
    // A sessionStorage event must not replace an unsaved local preference.
    try { if (event.storageArea && event.storageArea !== storage()) return } catch { return }
    if (event.key === INTERFACE_PREFERENCE_KEY || event.key === null) { read(); listeners.forEach(listener => listener()) } }
  const apply = (patch: Partial<InterfacePreferences>, nextSavedLocale?: boolean) => {
    const current = getSnapshot()
    const nextMode: UiMode = patch.uiMode === 'sketch' ? 'sketch' : patch.uiMode === 'figma' ? 'figma' : current.uiMode
    const modeChanged = nextMode !== current.uiMode
    const leftWidths = { figma: current.leftWidths.figma, sketch: current.leftWidths.sketch }
    if (patch.leftWidths && typeof patch.leftWidths === 'object') {
      if (typeof patch.leftWidths.figma === 'number' && Number.isFinite(patch.leftWidths.figma)) leftWidths.figma = panelWidth(patch.leftWidths.figma, 'left', 'figma')
      if (typeof patch.leftWidths.sketch === 'number' && Number.isFinite(patch.leftWidths.sketch)) leftWidths.sketch = panelWidth(patch.leftWidths.sketch, 'left', 'sketch')
    }
    if (typeof patch.leftWidth === 'number' && Number.isFinite(patch.leftWidth)) {
      leftWidths[nextMode] = panelWidth(patch.leftWidth, 'left', nextMode)
    }
    const inspectorWidths = { figma: current.inspectorWidths.figma, sketch: current.inspectorWidths.sketch }
    if (patch.inspectorWidths && typeof patch.inspectorWidths === 'object') {
      if (typeof patch.inspectorWidths.figma === 'number' && Number.isFinite(patch.inspectorWidths.figma)) inspectorWidths.figma = panelWidth(patch.inspectorWidths.figma, 'right', 'figma')
      if (typeof patch.inspectorWidths.sketch === 'number' && Number.isFinite(patch.inspectorWidths.sketch)) inspectorWidths.sketch = panelWidth(patch.inspectorWidths.sketch, 'right', 'sketch')
    }
    if (typeof patch.rightWidth === 'number' && Number.isFinite(patch.rightWidth)) {
      inspectorWidths[nextMode] = panelWidth(patch.rightWidth, 'right', nextMode)
    }
    const visibility = patch.panelVisibility ?? current.panelVisibility
    const panelVisibility = { ...visibility, [nextMode]: {
      leftOpen: patch.leftOpen ?? visibility[nextMode].leftOpen,
      rightOpen: patch.rightOpen ?? visibility[nextMode].rightOpen,
    } }
    const rememberViewportByMode = patch.rememberViewportByMode
      ? {
          figma: typeof patch.rememberViewportByMode.figma === 'boolean' ? patch.rememberViewportByMode.figma : current.rememberViewportByMode.figma,
          sketch: typeof patch.rememberViewportByMode.sketch === 'boolean' ? patch.rememberViewportByMode.sketch : current.rememberViewportByMode.sketch,
        }
      : { ...current.rememberViewportByMode }
    if (typeof patch.rememberViewport === 'boolean' && !patch.rememberViewportByMode) {
      rememberViewportByMode[nextMode] = patch.rememberViewport
    }
    if (nextSavedLocale !== undefined) savedLocale = nextSavedLocale
    else if (patch.locale === 'en' || patch.locale === 'zh-CN') savedLocale = true
    const replaceComponents = patch.commandBarReplacesComponents !== undefined
      ? patch.commandBarReplacesComponents
      : patch.sketchUseCommandBarReplace
    const syncedReplace = replaceComponents !== undefined
      ? { commandBarReplacesComponents: replaceComponents, sketchUseCommandBarReplace: replaceComponents }
      : {}
    snapshot = sanitize({ ...current, ...patch, ...syncedReplace, uiMode: nextMode, leftWidths, inspectorWidths, panelVisibility, rememberViewportByMode })
    setRuntimeErrorLocale(snapshot.locale)
    if (modeChanged) { setFigmaDevMode(false); setFigmaDrawMode(false) }
    try { const target = storage(); target?.setItem(INTERFACE_PREFERENCE_KEY, JSON.stringify(snapshot)); persisted = !!target } catch { persisted = false }
    listeners.forEach(listener => listener()); return persisted
  }
  return {
    getSnapshot,
    getPersistenceSnapshot: () => { getSnapshot(); return persisted },
    hasSavedLocale: () => { getSnapshot(); return savedLocale },
    set(patch: Partial<InterfacePreferences>) {
      return apply(patch)
    },
    reset(preserve?: Partial<InterfacePreferences>) {
      const { leftWidth: _defaultLeftWidth, rightWidth: _defaultRightWidth, ...baseDefaults } = DEFAULT_INTERFACE_PREFERENCES
      const hasExplicitLocale = preserve?.locale === 'en' || preserve?.locale === 'zh-CN'
      const nextMode: UiMode = preserve?.uiMode === 'sketch' ? 'sketch' : 'figma'
      const rememberViewportByMode = preserve
        ? (typeof preserve.rememberViewport === 'boolean' && !preserve.rememberViewportByMode
            ? { ...DEFAULT_REMEMBER_VIEWPORT_BY_MODE, [nextMode]: preserve.rememberViewport }
            : preserve.rememberViewportByMode ?? DEFAULT_REMEMBER_VIEWPORT_BY_MODE)
        : DEFAULT_REMEMBER_VIEWPORT_BY_MODE
      return apply({ ...baseDefaults, ...(preserve ?? {}), rememberViewportByMode }, hasExplicitLocale)
    },
    subscribe(listener: () => void) { getSnapshot(); listeners.add(listener); if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', external)
      return () => { listeners.delete(listener); if (!listeners.size && typeof window !== 'undefined') window.removeEventListener('storage', external) } },
  }
}
export const interfacePreference = createInterfacePreference(
  () => typeof localStorage === 'undefined' ? undefined : localStorage,
  desktopBridge()?.initialInterfaceLocale,
)
export function useInterfacePreferences() { return useSyncExternalStore(interfacePreference.subscribe, interfacePreference.getSnapshot, () => DEFAULT_INTERFACE_PREFERENCES) }
export { interfaceText } from './interface-messages'
export function useInterfaceText() { return interfaceText[useInterfacePreferences().locale] }
export function currentNewDocumentColorProfile(): SketchNewDocumentColorProfile | undefined {
  const preferences = interfacePreference.getSnapshot()
  return preferences.uiMode === 'sketch' ? preferences.sketchNewDocumentColorProfile : undefined
}
