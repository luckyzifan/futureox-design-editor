import path from 'node:path'
import { lstat } from 'node:fs/promises'
import { appendMissingExtension } from './save-filename.mjs'

/** Shared JSON save flow: validates the extension, confirms an overwrite when
 * the `.json` suffix was appended, and hands the fixed target to the writer. */
export async function exportJsonWithConfirmation({
  dialog, window, messageBox, text, title, filterName, defaultPath, write,
}) {
  const selection = await dialog.showSaveDialog(window, {
    title, defaultPath,
    filters: [{ name: filterName, extensions: ['json'] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  })
  if (selection.canceled || !selection.filePath) return { status: 'cancelled' }
  const normalized = appendMissingExtension(selection.filePath, 'json')
  const target = normalized.path
  if (path.extname(target).toLowerCase() !== '.json') return { status: 'error', code: 'INVALID_PATH' }
  if (normalized.appended) {
    const exists = await lstat(target).then(() => true, error => {
      if (error?.code === 'ENOENT') return false
      throw error
    })
    if (exists) {
      const overwrite = await messageBox(window, {
        type: 'warning', title: text.exportReplaceTitle, message: text.exportReplaceMessage(path.basename(target)),
        detail: text.exportReplaceDetail('.json'), buttons: [text.cancel, text.replace], defaultId: 0, cancelId: 0, noLink: true,
      })
      if (overwrite.response !== 1) return { status: 'cancelled' }
    }
  }
  await write(target)
  return { status: 'ok', displayName: path.basename(target) }
}
