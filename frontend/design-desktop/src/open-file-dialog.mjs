import path from 'node:path'
import { resolveSystemLocale } from './native-locale.mjs'

function resolveOpenDesignTitle(desktopText, getLocale) {
  if (!desktopText || typeof desktopText !== 'object') return undefined
  const rawLocale = typeof getLocale === 'function' ? getLocale() : undefined
  if (typeof rawLocale === 'string' && Object.hasOwn(desktopText, rawLocale)) {
    return desktopText[rawLocale]?.openDesign
  }
  const normalized = resolveSystemLocale(rawLocale)
  if (Object.hasOwn(desktopText, normalized)) {
    return desktopText[normalized]?.openDesign
  }
  if (Object.hasOwn(desktopText, 'en')) return desktopText.en?.openDesign
  if (Object.hasOwn(desktopText, 'zh-CN')) return desktopText['zh-CN']?.openDesign
  return undefined
}

/** Host-owned multi-select open dialog. Native paths never leave the host; each
 * selected path is read through the same bounded native admission as before and
 * returned as bytes/handle-only records. A single selection keeps the existing
 * result shape; multiple selections return `{ kind: 'files', files: [...] }`. */
export function createOpenFileDialogHandler({
  fileDialog,
  getWindow,
  desktopText,
  getLocale,
  cancelled,
  readPortableDesign,
  readNativeImport,
  noteRecent,
  openFileFilters,
  releaseGrant,
}) {
  async function readSelected(selected, recents) {
    if (typeof selected !== 'string' || selected.length > 32 * 1024 || selected.includes('\0') || !path.isAbsolute(selected)) {
      throw Object.assign(new Error('Invalid native document path'), { code: 'INVALID_PATH' })
    }
    const extension = path.extname(selected).toLowerCase()
    let raw
    if (extension === '.fd') {
      const portable = await readPortableDesign(selected)
      raw = portable?.status === 'ok' ? { ...portable, kind: 'fd' } : portable
    } else {
      raw = await readNativeImport(selected, { allowAncestorSymlinks: true })
    }
    if (raw?.status === 'ok' && (raw.kind === 'import' || raw.kind === 'large')) {
      recents.push(raw.resolvedPath ?? selected)
    }
    if (raw && typeof raw === 'object' && 'resolvedPath' in raw) {
      const { resolvedPath: _resolvedPath, ...publicResult } = raw
      return publicResult
    }
    return raw
  }

  return async (value) => {
    if (value !== undefined) throw new Error('Unexpected arguments')
    const selection = await fileDialog.showOpenDialog(getWindow(), {
      title: resolveOpenDesignTitle(desktopText, getLocale),
      properties: ['openFile', 'multiSelections'],
      filters: openFileFilters(),
    })
    if (!selection || selection.canceled || !Array.isArray(selection.filePaths) || !selection.filePaths.length) {
      return cancelled()
    }
    const results = []
    const recents = []
    const handles = new Set()
    let committed = false
    try {
      for (const selected of selection.filePaths) {
        const opened = await readSelected(selected, recents)
        if (typeof opened?.handle === 'string') handles.add(opened.handle)
        if (opened?.status !== 'ok') return opened
        results.push(opened)
      }
      for (const file of recents) noteRecent(file)
      committed = true
    } finally {
      if (!committed && handles.size && typeof releaseGrant === 'function') {
        await Promise.allSettled(Array.from(handles, async handle => releaseGrant(handle)))
      }
    }
    if (results.length === 1) return results[0]
    return {
      status: 'ok',
      kind: 'files',
      files: results.map(({ status: _status, ...result }) => result),
    }
  }
}
