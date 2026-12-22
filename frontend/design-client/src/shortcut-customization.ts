import { interfacePreference, isShortcutCombo } from './interface-preference'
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

const NATIVE_RESERVED_SHORTCUTS: ReadonlyArray<readonly [combo: string, command: string, macOnly?: boolean]> = [
  ['Mod+N', 'new-document'],
  ['Mod+O', 'open-document'],
  ['Mod+S', 'save-document'],
  ['Mod+Shift+S', 'save-as'],
  ['Mod+W', 'close-window'],
  ['Mod+Q', 'quit-app'],
  ['Mod+H', 'hide-app', true],
  ['Mod+M', 'minimize-window', true],
]

/** Returns the first different command already using this chord. */
export function shortcutConflictCommand(combo: string, command: string, context: ShortcutContext): string | undefined {
  const signature = comboSignature(combo, context.platform)
  if (!signature) return undefined
  for (const binding of shortcutBindings(context)) {
    if (binding.command === command) continue
    if (comboSignature(binding.combo, context.platform) === signature) return binding.command
  }
  for (const [reservedCombo, reservedCommand, macOnly] of NATIVE_RESERVED_SHORTCUTS) {
    if (macOnly && context.platform !== 'mac') continue
    if (reservedCommand === command) continue
    if (comboSignature(reservedCombo, context.platform) === signature) return reservedCommand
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
  const persisted = interfacePreference.set({ shortcutOverrides: { ...current, [commandId]: combo } })
  return persisted ? { ok: true } : { ok: false, reason: 'storage' }
}

export function resetShortcutOverride(command: string): boolean {
  const current = interfacePreference.getSnapshot().shortcutOverrides
  if (!Object.prototype.hasOwnProperty.call(current, command)) return true
  const next = { ...current }
  delete next[command]
  return interfacePreference.set({ shortcutOverrides: next })
}

export function resetAllShortcutOverrides(): boolean {
  return interfacePreference.set({ shortcutOverrides: {} })
}
