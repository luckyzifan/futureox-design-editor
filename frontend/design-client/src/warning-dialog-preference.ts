/** Host-owned acknowledgements for one-shot warning dialogs. Resetting them
 * makes the next occurrence visible again without touching document history. */
export const WARNING_DIALOG_STORAGE_KEY = 'forma.warning-dialogs.dismissed.v1'
const WARNING_KEY = /(?:^|[.-])(?:warning|warnings|dismiss|dismissed)(?:[.-]|$)/i

export function resetWarningDialogs(): boolean {
  let saved = true
  try {
    if (typeof localStorage === 'undefined') return false
    const keys: string[] = []
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (key && (key === WARNING_DIALOG_STORAGE_KEY || WARNING_KEY.test(key)) && /^(?:forma|futureox)\./i.test(key)) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
    localStorage.removeItem(WARNING_DIALOG_STORAGE_KEY)
  } catch {
    saved = false
  }
  return saved
}

export function warningDialogDismissed(id: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    const raw = localStorage.getItem(WARNING_DIALOG_STORAGE_KEY)
    if (!raw) return false
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.includes(id)
  } catch {
    return false
  }
}

export function dismissWarningDialog(id: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    const raw = localStorage.getItem(WARNING_DIALOG_STORAGE_KEY)
    let list: string[] = []
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : []
      if (Array.isArray(parsed)) list = parsed.filter((item): item is string => typeof item === 'string').slice(-256)
    } catch { list = [] }
    if (!list.includes(id)) list.push(id)
    localStorage.setItem(WARNING_DIALOG_STORAGE_KEY, JSON.stringify(list.slice(-256)))
    return true
  } catch {
    return false
  }
}
