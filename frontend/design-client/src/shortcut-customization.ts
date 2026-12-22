import { DEFAULT_SKETCH_COMMAND_BAR, interfacePreference, isShortcutCombo, isSketchCommandBarCombo, type InterfaceLocale } from './interface-preference'
import {
  shortcutBindings, shortcutKeyFromKeyEvent, shortcutPlatform, type ShortcutContext, type ShortcutKey, type ShortcutPlatform,
} from './shortcut-profiles'

export type ShortcutAssignmentResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'storage' }
  | { ok: false; reason: 'conflict'; command: string }

/** Capture one key chord in the same canonical form as shortcutBindings(). */
export function recordShortcutCombo(event: ShortcutKey, platform: ShortcutPlatform = shortcutPlatform()): string | undefined {
  if (event.repeat || event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return undefined
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) return undefined
  const key = shortcutKeyFromKeyEvent(event)
  if (!key) return undefined
  const mac = platform === 'mac'
  const modifiers: string[] = []
  if (event.metaKey) modifiers.push(mac ? 'Mod' : 'Meta')
  if (event.ctrlKey) modifiers.push(mac ? 'Ctrl' : 'Mod')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (!modifiers.includes('Mod') && !modifiers.includes('Ctrl') && !modifiers.includes('Alt')) {
    // Bare shift+letter would collide with typing and tool keys; require a
    // command/control/option modifier for a customizable command chord.
    return undefined
  }
  const combo = [...modifiers, key].join('+')
  return isShortcutCombo(combo) ? combo : undefined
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
  { combo: 'Mod+Q', command: 'quit-app' },
  { combo: 'Mod+H', command: 'hide-app', macOnly: true },
  { combo: 'Mod+M', command: 'minimize-window', macOnly: true },
  { combo: 'Mod+Shift+E', command: 'export-all-assets' },
  { combo: 'Mod+,', command: 'open-settings', skipGermanFigma: true },
  { combo: 'Mod+Shift+,', command: 'sketch-document-settings', uiMode: 'sketch' },
  { combo: 'Mod+P', command: 'print-document', uiMode: 'figma' },
  { combo: 'Mod+P', command: 'sketch-preview', uiMode: 'sketch' },
  { combo: 'Mod+Alt+S', command: 'save-version-history', uiMode: 'figma' },
  { combo: 'Mod+T', command: 'new-tab', uiMode: 'figma', desktopOnly: true },
  { combo: 'Mod+Alt+Shift+S', command: 'export-document', uiMode: 'sketch', desktopOnly: true },
  { combo: 'Mod+.', command: 'toggle-ui', uiMode: 'sketch' },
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
  'save-version-history': { 'zh-CN': '保存到版本历史', en: 'Save to version history' },
  'new-tab': { 'zh-CN': '新建标签页', en: 'New tab' },
  'export-document': { 'zh-CN': '导出文档', en: 'Export document' },
  'toggle-ui': { 'zh-CN': '演示模式', en: 'Presentation mode' },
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
    if (rule.uiMode && rule.uiMode !== activeUiMode) continue
    if (rule.desktopOnly && !context.desktop) continue
    if (rule.skipGermanFigma && germanFigma) continue
    if (rule.command === command) continue
    if (comboSignature(rule.combo, context.platform) === signature) return rule.command
  }
  return undefined
}

export function applyShortcutOverride(command: string, combo: string, context: ShortcutContext): ShortcutAssignmentResult {
  if (!isShortcutCombo(combo)) return { ok: false, reason: 'invalid' }
  const commandId = command.trim()
  if (commandId === 'opacity-digit' || !/^[a-z][a-z0-9-]{1,64}$/.test(commandId)) return { ok: false, reason: 'invalid' }
  const conflict = shortcutConflictCommand(combo, commandId, context)
  if (conflict) return { ok: false, reason: 'conflict', command: conflict }
  const current = interfacePreference.getSnapshot().shortcutOverrides
  const persisted = interfacePreference.set({
    shortcutOverrides: { ...current, [commandId]: combo },
    ...(commandId === 'open-command-search' && isSketchCommandBarCombo(combo) ? { sketchCommandBar: combo } : {}),
  })
  return persisted ? { ok: true } : { ok: false, reason: 'storage' }
}

export function resetShortcutOverride(command: string): boolean {
  const snapshot = interfacePreference.getSnapshot()
  const current = snapshot.shortcutOverrides
  const hasOverride = Object.prototype.hasOwnProperty.call(current, command)
  const resetBar = command === 'open-command-search' && snapshot.sketchCommandBar !== DEFAULT_SKETCH_COMMAND_BAR
  if (!hasOverride && !resetBar) return true
  const next = { ...current }
  delete next[command]
  return interfacePreference.set({
    ...(hasOverride ? { shortcutOverrides: next } : {}),
    ...(resetBar ? { sketchCommandBar: DEFAULT_SKETCH_COMMAND_BAR } : {}),
  })
}

export function resetAllShortcutOverrides(): boolean {
  return interfacePreference.set({ shortcutOverrides: {} })
}
