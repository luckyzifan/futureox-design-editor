import { useSyncExternalStore } from 'react'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { shortcutProfileForUiMode, type ShortcutProfile } from './shortcut-profiles'
export const SHORTCUT_PROFILE_KEY = 'forma.shortcut-profile.v1'
export const SHORTCUT_PROFILE_MODE_KEY = 'forma.shortcut-profile-mode.v1'
export type ShortcutProfileMode = 'follow-layout' | ShortcutProfile
const valid = (value: unknown): value is ShortcutProfile => value === 'figma-like' || value === 'sketch-like'
const validMode = (value: unknown): value is ShortcutProfileMode => value === 'follow-layout' || valid(value)
export function createShortcutPreference(storage: () => Pick<Storage, 'getItem' | 'setItem'> | undefined) {
  let fallback: ShortcutProfile = 'figma-like', volatile = false
  let fallbackMode: ShortcutProfileMode = 'follow-layout', volatileMode = false
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach(listener => listener())
  const external = (event: StorageEvent) => {
    if (event.key === SHORTCUT_PROFILE_KEY || event.key === SHORTCUT_PROFILE_MODE_KEY || event.key === null) {
      volatile = false; volatileMode = false; changed()
    }
  }
  return {
    getSnapshot: (): ShortcutProfile => {
      if (volatile) return fallback
      try { const value = storage()?.getItem(SHORTCUT_PROFILE_KEY); return valid(value) ? value : 'figma-like' } catch { return fallback }
    },
    getMode: (): ShortcutProfileMode => {
      if (volatileMode) return fallbackMode
      try { const value = storage()?.getItem(SHORTCUT_PROFILE_MODE_KEY); return validMode(value) ? value : 'follow-layout' } catch { return fallbackMode }
    },
    set(profile: ShortcutProfile) {
      if (!valid(profile)) return false
      fallback = profile
      let persisted = false
      try { const target = storage(); target?.setItem(SHORTCUT_PROFILE_KEY, profile); persisted = !!target } catch { /* Keep the session usable when storage is full/disabled. */ }
      volatile = !persisted; changed(); return persisted
    },
    /** Follow-layout updates ride the interface preference's single notification
     * so one layout switch renders once instead of notifying two stores. */
    syncFollowLayout(profile: ShortcutProfile) {
      if (!valid(profile)) return false
      fallback = profile
      let persisted = false
      try { const target = storage(); target?.setItem(SHORTCUT_PROFILE_KEY, profile); persisted = !!target } catch { /* Keep the session usable when storage is full/disabled. */ }
      volatile = !persisted
      return persisted
    },
    setMode(mode: ShortcutProfileMode) {
      if (!validMode(mode)) return false
      fallbackMode = mode
      const effective: ShortcutProfile = mode === 'follow-layout'
        ? shortcutProfileForUiMode(interfacePreference.getSnapshot().uiMode)
        : mode
      fallback = effective
      let persisted = false
      try {
        const target = storage()
        if (target) {
          target.setItem(SHORTCUT_PROFILE_MODE_KEY, mode)
          target.setItem(SHORTCUT_PROFILE_KEY, effective)
          persisted = true
        }
      } catch { /* Keep the session usable when storage is full/disabled. */ }
      volatileMode = !persisted
      volatile = !persisted
      changed()
      return persisted
    },
    reset() {
      return this.setMode('follow-layout')
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', external)
      return () => { listeners.delete(listener); if (!listeners.size && typeof window !== 'undefined') window.removeEventListener('storage', external) }
    },
  }
}
export const shortcutPreference = createShortcutPreference(() => typeof localStorage === 'undefined' ? undefined : localStorage)
export function isShortcutProfileExplicit(): boolean { return shortcutPreference.getMode() !== 'follow-layout' }
export function getShortcutProfile(): ShortcutProfile {
  const mode = shortcutPreference.getMode()
  return mode === 'follow-layout' ? shortcutProfileForUiMode(interfacePreference.getSnapshot().uiMode) : mode
}
export function useShortcutProfileMode(): ShortcutProfileMode {
  return useSyncExternalStore(shortcutPreference.subscribe, shortcutPreference.getMode, () => 'follow-layout')
}
export function useShortcutProfile(): ShortcutProfile {
  const uiMode = useInterfacePreferences().uiMode
  const mode = useShortcutProfileMode()
  return mode === 'follow-layout' ? shortcutProfileForUiMode(uiMode) : mode
}
