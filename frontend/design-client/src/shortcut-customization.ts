import { DEFAULT_SKETCH_COMMAND_BAR, interfacePreference, isShortcutCombo, isSketchCommandBarCombo, type InterfaceLocale } from './interface-preference'
import {
  EMPTY_SHORTCUT_OVERRIDES, EMPTY_SHORTCUT_OVERRIDES_BY_SCHEME,
  shortcutOverridesForScheme, shortcutSchemeForProfile, shortcutSchemeForUiMode, withShortcutOverrides,
} from './shortcut-overrides'
import {
  shortcutBindings, shortcutKeyFromKeyEvent, shortcutPlatform, type ShortcutContext, type ShortcutKey, type ShortcutPlatform,
} from './shortcut-profiles'

export type ShortcutAssignmentResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'storage' }
  | { ok: false; reason: 'conflict'; command: string }

export type ShortcutRecordingResult =
  | { ok: true; combo: string }
  | { ok: false; reason: 'modifier' }
  | { ok: false; reason: 'unsupported-key'; key: string }
  | { ok: false; reason: 'ignored' }

function recordedKeyLabel(event: ShortcutKey): string {
  const label = event.key === ' ' ? 'Space' : event.key
  return label.length > 24 ? label.slice(0, 24) : label
}

/** Capture one key chord in the same canonical form as shortcutBindings(), and
 * distinguish a missing modifier from a key that cannot be a main key (#5943). */
export function recordShortcutComboDetailed(event: ShortcutKey, platform: ShortcutPlatform = shortcutPlatform()): ShortcutRecordingResult {
  if (event.repeat || event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return { ok: false, reason: 'ignored' }
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) return { ok: false, reason: 'modifier' }
  const key = shortcutKeyFromKeyEvent(event)
  if (!key) return { ok: false, reason: 'unsupported-key', key: recordedKeyLabel(event) }
  const mac = platform === 'mac'
  const modifiers: string[] = []
  if (event.metaKey) modifiers.push(mac ? 'Mod' : 'Meta')
  if (event.ctrlKey) modifiers.push(mac ? 'Ctrl' : 'Mod')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (!modifiers.includes('Mod') && !modifiers.includes('Ctrl') && !modifiers.includes('Alt')) {
    // Bare shift+letter would collide with typing and tool keys; require a
    // command/control/option modifier for a customizable command chord.
    return { ok: false, reason: 'modifier' }
  }
  const combo = [...modifiers, key].join('+')
  return isShortcutCombo(combo) ? { ok: true, combo } : { ok: false, reason: 'unsupported-key', key: recordedKeyLabel(event) }
}

/** Capture one key chord in the same canonical form as shortcutBindings(). */
export function recordShortcutCombo(event: ShortcutKey, platform: ShortcutPlatform = shortcutPlatform()): string | undefined {
  const result = recordShortcutComboDetailed(event, platform)
  return result.ok ? result.combo : undefined
}

function comboSignature(combo: string, platform: ShortcutPlatform): string | undefined {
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

type ReservedShortcutRule = Readonly<{
  combo: string
  command: string
  macOnly?: boolean
  nonMac?: boolean
  uiMode?: 'figma' | 'sketch'
  desktopOnly?: boolean
  skipGermanFigma?: boolean
}>

const NATIVE_RESERVED_SHORTCUTS: readonly ReservedShortcutRule[] = [
  { combo: 'Mod+N', command: 'new-document' },
  { combo: 'Mod+O', command: 'open-document' },
  { combo: 'Mod+S', command: 'save-document' },
  { combo: 'Mod+Shift+S', command: 'save-as' },
  { combo: 'Mod+W', command: 'close-window' },
  { combo: 'Mod+Shift+W', command: 'close-window' },
  { combo: 'Mod+Shift+T', command: 'reopen-closed-tab' },
  { combo: 'Mod+Q', command: 'quit-app' },
  { combo: 'Mod+H', command: 'hide-app', macOnly: true },
  { combo: 'Mod+M', command: 'minimize-window', macOnly: true },
  { combo: 'Mod+Shift+E', command: 'export-all-assets' },
  { combo: 'Mod+,', command: 'open-settings', skipGermanFigma: true },
  { combo: 'Mod+Shift+,', command: 'sketch-document-settings', uiMode: 'sketch' },
  { combo: 'Mod+P', command: 'print-document', uiMode: 'figma' },
  { combo: 'Mod+P', command: 'sketch-preview', uiMode: 'sketch' },
  { combo: 'Mod+.', command: 'toggle-ui', uiMode: 'sketch' },
  { combo: 'Mod+Alt+S', command: 'save-version-history', uiMode: 'figma' },
  { combo: 'Mod+T', command: 'new-tab', uiMode: 'figma', desktopOnly: true },
  // Native Sketch File > Open; Figma keeps Mod+Shift+O for Toggle Outlines.
  { combo: 'Mod+Shift+O', command: 'open-document', uiMode: 'sketch' },
  // Sketch's Control+1/2 workspace switch; Figma's Windows/Linux Mod+1/2
  // remain the existing zoom defaults and are intentionally not reserved.
  { combo: 'Ctrl+1', command: 'sketch-show-canvas', uiMode: 'sketch' },
  { combo: 'Ctrl+2', command: 'sketch-show-assets', uiMode: 'sketch' },
  // On macOS Sketch's Control+1/2 is native on every layout.
  { combo: 'Ctrl+1', command: 'sketch-show-canvas', macOnly: true },
  { combo: 'Ctrl+2', command: 'sketch-show-assets', macOnly: true },
  // Windows/Linux native close-window chord.
  { combo: 'Alt+F4', command: 'close-window', nonMac: true },
  // Other macOS system chords that must not be shadowed by editor commands.
  { combo: 'Mod+Shift+Q', command: 'log-out', macOnly: true },
  { combo: 'Mod+Alt+H', command: 'hide-others', macOnly: true },
  { combo: 'Mod+Ctrl+F', command: 'toggle-full-screen', macOnly: true },
  { combo: 'Mod+Ctrl+Q', command: 'lock-screen', macOnly: true },
  { combo: 'F11', command: 'toggle-full-screen', nonMac: true },
]

const RESERVED_SHORTCUT_LABELS: Readonly<Record<string, Readonly<Record<InterfaceLocale, string>>>> = {
  'new-document': { 'zh-CN': '新建文档', en: 'New document' },
  'open-document': { 'zh-CN': '打开文档', en: 'Open document' },
  'save-document': { 'zh-CN': '保存文档', en: 'Save document' },
  'save-as': { 'zh-CN': '另存为', en: 'Save as' },
  'close-window': { 'zh-CN': '关闭窗口', en: 'Close window' },
  'quit-app': { 'zh-CN': '退出应用', en: 'Quit app' },
  'hide-app': { 'zh-CN': '隐藏应用', en: 'Hide app' },
  'minimize-window': { 'zh-CN': '最小化窗口', en: 'Minimize window' },
  'export-all-assets': { 'zh-CN': '导出全部资源', en: 'Export all assets' },
  'open-settings': { 'zh-CN': '设置', en: 'Settings' },
  'sketch-document-settings': { 'zh-CN': '文档设置', en: 'Document settings' },
  'print-document': { 'zh-CN': '打印', en: 'Print' },
  'sketch-preview': { 'zh-CN': '预览原型', en: 'Preview prototype' },
  'toggle-ui': { 'zh-CN': '显示/隐藏界面（演示模式）', en: 'Show/Hide UI (presentation mode)' },
  'save-version-history': { 'zh-CN': '保存到版本历史', en: 'Save to version history' },
  'new-tab': { 'zh-CN': '新建标签页', en: 'New tab' },
  'reopen-closed-tab': { 'zh-CN': '重新打开关闭的标签页', en: 'Reopen closed tab' },
  'sketch-show-canvas': { 'zh-CN': '画布（资源视图）', en: 'Canvas (resource view)' },
  'sketch-show-assets': { 'zh-CN': '资源视图', en: 'Assets view' },
  'log-out': { 'zh-CN': '退出登录（系统）', en: 'Log out (system)' },
  'hide-others': { 'zh-CN': '隐藏其他应用', en: 'Hide others' },
  'toggle-full-screen': { 'zh-CN': '进入/退出全屏', en: 'Toggle full screen' },
  'lock-screen': { 'zh-CN': '锁定屏幕', en: 'Lock screen' },
  'export-document': { 'zh-CN': '导出文档', en: 'Export document' },
}

export function reservedShortcutLabel(command: string, locale: InterfaceLocale): string | undefined {
  return RESERVED_SHORTCUT_LABELS[command]?.[locale]
}

/** Returns the first different command already using this chord. */
export function shortcutConflictCommand(combo: string, command: string, context: ShortcutContext): string | undefined {
  const signature = comboSignature(combo, context.platform)
  if (!signature) return undefined
  for (const binding of shortcutBindings(context)) {
    if (binding.command === command) continue
    if (comboSignature(binding.combo, context.platform) === signature) return binding.command
  }
  const activeUiMode = context.uiMode ?? (context.profile === 'sketch-like' ? 'sketch' : 'figma')
  const germanFigma = context.profile === 'figma-like' && context.keyboardLayout === 'de-qwertz'
  for (const rule of NATIVE_RESERVED_SHORTCUTS) {
    if (rule.macOnly && context.platform !== 'mac') continue
    if (rule.nonMac && context.platform === 'mac') continue
    if (rule.uiMode && rule.uiMode !== activeUiMode) continue
    if (rule.desktopOnly && !context.desktop) continue
    if (rule.skipGermanFigma && germanFigma) continue
    if (rule.command === command) continue
    if (comboSignature(rule.combo, context.platform) === signature) return rule.command
  }
  return undefined
}

function isDefaultShortcutCombo(command: string, combo: string, context: ShortcutContext): boolean {
  const signature = comboSignature(combo, context.platform)
  if (!signature) return false
  return shortcutBindings(context, EMPTY_SHORTCUT_OVERRIDES).some(binding =>
    binding.command === command && comboSignature(binding.combo, context.platform) === signature)
}

export function applyShortcutOverride(command: string, combo: string, context: ShortcutContext): ShortcutAssignmentResult {
  if (!isShortcutCombo(combo)) return { ok: false, reason: 'invalid' }
  const commandId = command.trim()
  if (commandId === 'opacity-digit' || !/^[a-z][a-z0-9-]{1,64}$/.test(commandId)) return { ok: false, reason: 'invalid' }
  // The Sketch native Command Bar menu consumes the same canonical set the
  // recorder accepts, so generic rebinding cannot persist a chord the host rejects.
  const conflict = shortcutConflictCommand(combo, commandId, context)
  if (conflict) return { ok: false, reason: 'conflict', command: conflict }
  const activeMode = context.uiMode ?? (context.profile === 'sketch-like' ? 'sketch' : 'figma')
  if (commandId === 'open-command-search' && activeMode === 'sketch' && !isSketchCommandBarCombo(combo)) return { ok: false, reason: 'invalid' }
  const snapshot = interfacePreference.getSnapshot()
  const scheme = shortcutSchemeForProfile(context.profile)
  const current = shortcutOverridesForScheme(snapshot.shortcutOverrides, scheme)
  const removeCurrent = (): ShortcutAssignmentResult => {
    if (!Object.prototype.hasOwnProperty.call(current, commandId)) return { ok: true }
    const next = { ...current }
    delete next[commandId]
    const persisted = interfacePreference.set({
      shortcutOverrides: withShortcutOverrides(snapshot.shortcutOverrides, scheme, next),
    })
    return persisted ? { ok: true } : { ok: false, reason: 'storage' }
  }
  // Recording the command's own scheme default is not customization; drop any
  // redundant override instead of persisting it (#5943).
  if (isDefaultShortcutCombo(commandId, combo, context)) {
    // Returning to a preset restores every default alias, not just the
    // chord being recorded. Keep another command's explicit rebinding intact.
    const defaults = shortcutBindings(context, EMPTY_SHORTCUT_OVERRIDES).filter(binding => binding.command === commandId)
    const signatures = new Set(defaults.map(binding => comboSignature(binding.combo, context.platform)))
    const other = shortcutBindings(context).find(binding => binding.command !== commandId &&
      Object.hasOwn(current, binding.command) && signatures.has(comboSignature(binding.combo, context.platform)))
    if (other) return { ok: false, reason: 'conflict', command: other.command }
    return removeCurrent()
  }
  const persisted = interfacePreference.set({
    shortcutOverrides: withShortcutOverrides(snapshot.shortcutOverrides, scheme, { ...current, [commandId]: combo }),
  })
  return persisted ? { ok: true } : { ok: false, reason: 'storage' }
}

export function resetShortcutOverride(command: string, context?: ShortcutContext): boolean {
  const snapshot = interfacePreference.getSnapshot()
  const scheme = context ? shortcutSchemeForProfile(context.profile) : shortcutSchemeForUiMode(snapshot.uiMode)
  const current = shortcutOverridesForScheme(snapshot.shortcutOverrides, scheme)
  if (!Object.prototype.hasOwnProperty.call(current, command)) return true
  const next = { ...current }
  delete next[command]
  return interfacePreference.set({
    shortcutOverrides: withShortcutOverrides(snapshot.shortcutOverrides, scheme, next),
  })
}

export function resetAllShortcutOverrides(): boolean {
  return interfacePreference.set({ shortcutOverrides: EMPTY_SHORTCUT_OVERRIDES_BY_SCHEME, sketchCommandBar: DEFAULT_SKETCH_COMMAND_BAR })
}
