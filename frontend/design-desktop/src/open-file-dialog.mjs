import path from 'node:path'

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
  async function readSelected(selected) {
    if (typeof selected !== 'string' || selected.length > 32 * 1024 || selected.includes('\0') || !path.isAbsolute(selected)) {
      throw Object.assign(new Error('Invalid native document path'), { code: 'INVALID_PATH' })
    }
    const extension = path.extname(selected).toLowerCase()
    const raw = extension === '.fd'
      ? { ...(await readPortableDesign(selected)), kind: 'fd' }
      : await readNativeImport(selected, { allowAncestorSymlinks: true })
    if (raw?.status === 'ok' && (raw.kind === 'import' || raw.kind === 'large')) {
      noteRecent(raw.resolvedPath ?? selected)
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
      title: desktopText[getLocale()].openDesign,
      properties: ['openFile', 'multiSelections'],
      filters: openFileFilters(),
    })
    if (selection.canceled || !selection.filePaths.length) return cancelled()
    const results = []
    for (const selected of selection.filePaths) {
      const opened = await readSelected(selected)
      if (!opened || opened.status !== 'ok') {
        for (const result of results) {
          if (typeof result.handle === 'string') await releaseGrant(result.handle)
        }
        return opened
      }
      results.push(opened)
    }
    if (results.length === 1) return results[0]
    return {
      status: 'ok',
      kind: 'files',
      files: results.map(({ status: _status, ...result }) => result),
    }
  }
}
