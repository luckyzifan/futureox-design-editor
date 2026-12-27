import { desktopText } from './native-locale.mjs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { record, validHandle } from './security.mjs'
import { DOCUMENT_BYTE_LIMIT } from './document-capacity.mjs'
import { FD_EXPORT_BYTE_LIMIT, existingAssetDirectoryTargets, exportDialogName, normalizeExportChoice, publishAssetExportFolder, publishAssetsDirectory, publishPdfSet, publishProductExport, validateAssetDirectoryEntries, validatePdfSet, readAssetExportFolder, validateProductExport } from './product-export.mjs'
import { buildDragExportIcon, commitFolderExport, folderExportFailure, exportFileByteLimit, inspectFolderExportTargets, normalizeSingleExportChoice, publishSingleExportFile, sanitizeDefaultExportName, stageDragExportFiles, startValidatedExportDrag, validateExportBytes, validateExportContent, validateExportFilters, validateFolderExportFiles } from './export-save.mjs'
import { applyWindowProgress } from './window-integration.mjs'
import { createHostMessageBox } from './dialog-box.mjs'

export function registerExports({ register, fileDialog, cancelled, app, dialog, messageBox, nativeImage, shell, currentWindow, currentLocale }) {
  const showMessage = typeof messageBox === 'function' ? messageBox : createHostMessageBox({ dialog })
  const exportText = () => {
    const locale = currentLocale()
    return Object.hasOwn(desktopText, locale) ? desktopText[locale] : desktopText.en
  }
  const exportRevealTargets = new Map()
  function rememberExportReveal(targetPath) {
    const token = randomUUID()
    if (exportRevealTargets.size >= 16) {
      const oldest = exportRevealTargets.keys().next().value
      if (oldest) exportRevealTargets.delete(oldest)
    }
    exportRevealTargets.set(token, targetPath)
    return token
  }
  let productExportActive = false
  async function confirmReplaceAppended(text, basename, extension) {
    const answer = await showMessage(currentWindow(), {
      type: 'warning',
      title: text.exportReplaceTitle,
      message: text.exportReplaceMessage(basename),
      detail: text.exportReplaceDetail(extension),
      buttons: [text.cancel, text.replace],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    return answer.response === 1
  }
  function registerProductExport(name, action) {
    register(name, async value => {
      const text = exportText()
      if (productExportActive) return { status: 'error', code: 'BUSY', message: text.productExportBusy }
      productExportActive = true
      try { return await action(value, text) }
      finally { productExportActive = false }
    }, false)
  }
  registerProductExport('export-assets-directory', async (value, text) => {
    const params = record(value, ['entries'])
    let validated
    try { validated = validateAssetDirectoryEntries(params.entries) }
    catch (error) {
      if (error?.code === 'PRODUCT_EXPORT_REJECTED') {
        return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected('assets-zip') }
      }
      throw error
    }
    const selection = await fileDialog.showOpenDialog(currentWindow(), {
      title: text.chooseExportFolder,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
    try {
      const existingNames = await existingAssetDirectoryTargets(selection.filePaths[0], validated)
      if (existingNames.length > 0) {
        const preview = existingNames.slice(0, 5).join(', ') +
          (existingNames.length > 5 ? ` (+${existingNames.length - 5})` : '')
        const answer = await showMessage(currentWindow(), {
          type: 'warning',
          title: text.exportFolderReplaceTitle,
          message: text.exportFolderReplaceMessage(existingNames.length),
          detail: text.exportFolderReplaceDetail(preview),
          buttons: [text.cancel, text.replace],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        })
        if (answer.response !== 1) return cancelled()
      }
      const published = await publishAssetsDirectory(selection.filePaths[0], validated)
      return { status: 'ok', count: published.count, displayName: published.displayName }
    } catch (error) {
      if (error?.code === 'PRODUCT_EXPORT_REJECTED') {
        return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected('assets-zip') }
      }
      throw error
    }
  })
  registerProductExport('export-product-file', async (value, text) => {
    const params = record(value, ['kind', 'filename', 'bytes'])
    const kind = params.kind
    const limit = kind === 'fd' ? Math.min(FD_EXPORT_BYTE_LIMIT, DOCUMENT_BYTE_LIMIT) : undefined
    const suggested = exportDialogName(kind, params.filename)
    const expected = path.extname(suggested).toLowerCase()
    try {
      const admitted = validateProductExport(kind, params.bytes, limit)
      const selection = await fileDialog.showSaveDialog(currentWindow(), {
        title: text.exportDesign,
        defaultPath: suggested,
        filters: [{ name: text.exportFileFilter, extensions: [expected.slice(1)] }],
        properties: ['showOverwriteConfirmation', 'createDirectory'],
      })
      if (selection.canceled || !selection.filePath) return cancelled()
      let choice
      try { choice = normalizeExportChoice(kind, selection.filePath) }
      catch (error) {
        const actual = typeof error?.actual === 'string' ? error.actual : ''
        return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportExtension(actual, expected) }
      }
      applyWindowProgress(currentWindow(), 0.25)
      try {
        await publishProductExport(choice, admitted, {
          confirmReplace: () => confirmReplaceAppended(text, choice.basename, expected),
        })
      } catch (error) {
        if (error?.code === 'PRODUCT_EXPORT_REJECTED' && error.reason === 'cancelled') return cancelled()
        throw error
      } finally { applyWindowProgress(currentWindow(), -1) }
      return { status: 'ok', displayName: choice.basename }
    } catch (error) {
      if (error?.code !== 'PRODUCT_EXPORT_REJECTED') throw error
      const message = error.reason === 'exists'
        ? text.exportAppendedExists(expected)
        : text.productExportRejected(kind)
      return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message }
    }
  })
  registerProductExport('export-pdf-set', async (value, text) => {
    const params = record(value, ['filename', 'files'])
    try {
      const files = validatePdfSet(params.files)
      const selection = await fileDialog.showOpenDialog(currentWindow(), {
        title: text.choosePdfExportFolder,
        properties: ['openDirectory', 'createDirectory'],
      })
      if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
      const displayName = await publishPdfSet(selection.filePaths[0], params.filename, files)
      return { status: 'ok', displayName }
    } catch (error) {
      if (error?.code !== 'PRODUCT_EXPORT_REJECTED') throw error
      return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected('pdf') }
    }
  })
  registerProductExport('export-asset-folder', async (value, text) => {
    const params = record(value, ['filename', 'bytes'])
    try {
      const files = readAssetExportFolder(params.bytes)
      const selection = await fileDialog.showOpenDialog(currentWindow(), {
        title: text.chooseAssetExportFolder,
        properties: ['openDirectory', 'createDirectory'],
      })
      if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
      const displayName = await publishAssetExportFolder(selection.filePaths[0], params.filename, files)
      return { status: 'ok', displayName }
    } catch (error) {
      if (error?.code !== 'PRODUCT_EXPORT_REJECTED') throw error
      return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected('assets-zip') }
    }
  })
  // Single-file native Save dialog for raster/vector/archive exports.
  // Validates filename, extension allowlist, size bounds, and writes atomically.
  register('save-export-file', async value => {
    const params = record(value, ['defaultName', 'bytes', 'filters'])
    const text = exportText()
    let safeName
    let safeBytes
    let safeFilters
    let byteLimit = undefined
    try {
      safeName = sanitizeDefaultExportName(params.defaultName)
      byteLimit = exportFileByteLimit(safeName.ext, DOCUMENT_BYTE_LIMIT)
      safeBytes = validateExportContent(safeName.ext, validateExportBytes(params.bytes, byteLimit))
      safeFilters = validateExportFilters(params.filters, safeName.ext, text.exportFileFilter)
    } catch (error) {
      if (error?.code === 'EXPORT_SAVE_REJECTED') {
        const message = error.reason === 'size' && Number.isSafeInteger(byteLimit)
          ? text.exportTooLargeForLimit(Math.max(1, Math.round(byteLimit / (1024 * 1024))))
          : text.exportSaveRejected
        return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message }
      }
      throw error
    }
    const selection = await fileDialog.showSaveDialog(currentWindow(), {
      title: text.exportDesign,
      defaultPath: safeName.name,
      filters: safeFilters.filters,
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (selection.canceled || !selection.filePath) {
      return { status: 'cancelled', saved: false, cancelled: true }
    }
    let choice
    try {
      choice = normalizeSingleExportChoice(selection.filePath, safeFilters.allowedExtensions, safeName.ext)
    } catch (error) {
      if (error?.code === 'EXPORT_SAVE_REJECTED') {
        const actual = typeof error?.actual === 'string' ? error.actual : ''
        return {
          status: 'error',
          code: 'EXPORT_SAVE_REJECTED',
          message: error.reason === 'extension'
            ? text.productExportExtension(actual, `.${safeName.ext}`)
            : text.exportSaveRejected,
        }
      }
      throw error
    }
    let writtenPath
    try {
      writtenPath = await publishSingleExportFile(choice, safeBytes, {
        confirmReplace: () => confirmReplaceAppended(text, choice.basename, `.${safeName.ext}`),
      })
    } catch (error) {
      if (error?.code === 'EXPORT_SAVE_REJECTED') {
        if (error.reason === 'cancelled') return { status: 'cancelled', saved: false, cancelled: true }
        const message = error.reason === 'exists'
          ? text.exportAppendedExists(`.${safeName.ext}`)
          : text.exportSaveRejected
        return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message }
      }
      throw error
    }
    const revealToken = rememberExportReveal(writtenPath)
    return { status: 'ok', saved: true, displayName: choice.basename, revealToken }
  })
  // Controlled Finder / external-app drag-out export via Electron webContents.startDrag.
  // Renderer provides validated filenames + bytes; host stages them in a private temp
  // directory and never reveals native filesystem paths back to the renderer.
  register('export-drag-start', async value => {
    const params = record(value, ['files', 'iconPng'])
    const text = exportText()
    const dragWebContents = () => {
      const win = currentWindow?.()
      if (!win || win.isDestroyed?.() || !win.webContents || win.webContents.isDestroyed?.()) return null
      return win.webContents
    }
    if (!dragWebContents()) {
      return { status: 'error', code: 'WINDOW_UNAVAILABLE', message: text.exportSaveRejected }
    }
    let staged
    let icon
    try {
      icon = buildDragExportIcon(params.iconPng, nativeImage)
      staged = await stageDragExportFiles(app.getPath('temp'), params.files)
    } catch (error) {
      if (error?.code === 'EXPORT_SAVE_REJECTED') {
        return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message: text.exportSaveRejected }
      }
      throw error
    }
    const webContents = dragWebContents()
    if (!webContents) {
      await rm(staged.batchDir, { recursive: true, force: true }).catch(() => {})
      return { status: 'error', code: 'WINDOW_UNAVAILABLE', message: text.exportSaveRejected }
    }
    const started = startValidatedExportDrag(webContents, staged, icon)
    return { status: 'ok', fileCount: started.fileCount, names: started.names }
  }, false)
  // Multi-asset native Folder export. Strict filename sanitization, bounded
  // file count/total bytes, symlink refusal, overwrite confirmation, atomic writes.
  register('save-export-folder', async value => {
    const params = record(value, ['files', 'title'])
    const text = exportText()
    let validated
    try {
      validated = validateFolderExportFiles(params.files)
    } catch (error) {
      if (error?.code === 'EXPORT_SAVE_REJECTED') {
        return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message: text.exportSaveRejected }
      }
      throw error
    }
    const customTitle = typeof params.title === 'string'
      ? params.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120)
      : ''
    const selection = await fileDialog.showOpenDialog(currentWindow(), {
      title: customTitle || text.exportFolderTitle,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (selection.canceled || selection.filePaths.length !== 1) {
      return { status: 'cancelled', saved: false, cancelled: true }
    }
    let inspection
    try {
      inspection = await inspectFolderExportTargets(selection.filePaths[0], validated)
    } catch (error) {
      if (error?.code === 'EXPORT_SAVE_REJECTED') {
        return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message: text.exportSaveRejected }
      }
      throw error
    }
    if (inspection.existingNames.length > 0) {
      const preview = inspection.existingNames.slice(0, 5).join(', ') +
        (inspection.existingNames.length > 5 ? ` (+${inspection.existingNames.length - 5})` : '')
      const answer = await showMessage(currentWindow(), {
        type: 'warning',
        title: text.exportFolderReplaceTitle,
        message: text.exportFolderReplaceMessage(inspection.existingNames.length),
        detail: text.exportFolderReplaceDetail(preview),
        buttons: [text.cancel, text.replace],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (answer.response !== 1) {
        return { status: 'cancelled', saved: false, cancelled: true }
      }
    }
    let written
    try {
      written = await commitFolderExport(inspection)
    } catch (error) {
      return folderExportFailure(error, text)
    }
    const revealToken = rememberExportReveal(written.targets[0] || written.directory)
    return {
      status: 'ok',
      saved: true,
      count: written.writtenNames.length,
      directoryName: written.directoryName,
      files: written.writtenNames,
      revealToken,
    }
  })
  register('reveal-export', value => {
    const params = record(value, ['token'])
    const text = exportText()
    if (!validHandle(params.token) || !exportRevealTargets.has(params.token)) {
      return { status: 'error', code: 'UNKNOWN_EXPORT_TOKEN', message: text.unknownExportToken }
    }
    shell.showItemInFolder(exportRevealTargets.get(params.token))
    return { status: 'ok' }
  }, false)
}
