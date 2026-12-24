export const PREVIEW_SIZE_KEY = 'preview-size'
export const PREVIEW_HIDE_HINTS_KEY = 'hide-hints'

function read(key: string) {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage.getItem(key)
  } catch (error) {
    void error
    return undefined
  }
}

export function previewDisplayMode(): 'fit' | 'width' | 'actual' {
  const value = read(PREVIEW_SIZE_KEY)
  return value === 'width' || value === 'actual' ? value : 'fit'
}

export function previewHideHints() {
  return read(PREVIEW_HIDE_HINTS_KEY) === 'true'
}

export function writePreviewPreference(key: typeof PREVIEW_SIZE_KEY | typeof PREVIEW_HIDE_HINTS_KEY, value: string) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch (error) {
    void error
  }
}
