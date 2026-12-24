import type { DesktopBridge, DesktopDelegatedOpenResult, DesktopOpenDialogFileResult, DesktopResult, LargeDocumentStatus } from './desktop'
import type { DesktopSession } from './desktop-session'
import { bytesForFile } from './host-picked-files'
import { rasterMimeFromName } from './image-import'
import { importFailureText } from './import-failure-text'
import type { InterfaceLocale } from './interface-preference'
import { recordLocalError } from './local-diagnostics'
import { bilingual } from './sketch-compat-messages'

export type AppImportDialogMode = 'open' | 'append'

export type AppImportDialogContext = Readonly<{
  desktop: DesktopBridge | undefined
  desktopSession: DesktopSession | undefined
  locale: InterfaceLocale
  showHome: boolean
  canStart(): boolean
  invalidateImports(): void
  openLocalDesign(): Promise<boolean | 'pending'>
  handleDelegatedNativeOpen(
    payload: DesktopDelegatedOpenResult,
    options?: { throwOnError?: boolean; openInNewTab?: boolean },
  ): Promise<boolean>
  importDesignFile(file: File, mode: AppImportDialogMode, options?: { openInNewTab?: boolean }): Promise<boolean>
  importImageFiles(files: File[]): Promise<void>
  closeOrphanLargeResult(result: DesktopResult<LargeDocumentStatus> | undefined): void
  openHiddenFileInput(mode: AppImportDialogMode): void
  notifyCanvasRequired(): void
}>

function bytesToPickedFile(displayName: string, rawBytes: Uint8Array, mime?: string | null): File {
  return new File([bytesForFile(rawBytes)], displayName, mime ? { type: mime } : undefined)
}

function appendLargeUnsupportedMessage(locale: InterfaceLocale): string {
  return bilingual(
    locale,
    '大型文件无法追加到当前画布，请使用“打开大型 JSON / Sketch…”单独打开。',
    'Large files cannot be appended to the current canvas. Use “Open large JSON / Sketch…” instead.',
  )
}

/** Route file import/append actions through the desktop host's IPC open dialog
 * (which goes through `createLinuxDialogFacade` on Linux instead of Chromium's
 * hidden `<input type="file">` GTK dialog, #5147). Falls back to the hidden
 * file input only when no desktop host bridge provides `openFileDialog`. */
export async function openAppImportDialog(
  mode: AppImportDialogMode,
  ctx: AppImportDialogContext,
): Promise<boolean | 'pending'> {
  const openDialog = ctx.desktop?.openFileDialog
  if (!openDialog) {
    ctx.invalidateImports()
    ctx.openHiddenFileInput(mode)
    return 'pending'
  }
  if (!ctx.canStart()) return false
  if (mode === 'open' && ctx.desktopSession) {
    return ctx.openLocalDesign()
  }
  ctx.invalidateImports()
  const result = await openDialog()
  if (result.status === 'cancelled') return false
  if (result.status !== 'ok') {
    const message = importFailureText(result.message, ctx.locale, !ctx.showHome) ?? result.message
    throw new Error(message)
  }
  const applyOne = async (item: DesktopOpenDialogFileResult, openInNewTab = false): Promise<boolean> => {
    if (item.kind === 'fd') {
      void ctx.desktop?.releaseDocument?.({ handle: item.handle, forget: true })
        .catch(error => { recordLocalError('desktop', error) })
      if (typeof item.documentJson !== 'string' || !item.documentJson) {
        throw new Error(bilingual(ctx.locale, '原生文件响应缺少设计内容', 'Native file response is missing design content'))
      }
      const jsonName = /\.fd$/i.test(item.displayName)
        ? item.displayName.replace(/\.fd$/i, '.json')
        : `${item.displayName}.json`
      const picked = new File([item.documentJson], jsonName, { type: 'application/json' })
      return ctx.importDesignFile(picked, mode, openInNewTab ? { openInNewTab: true } : undefined)
    }
    if (item.kind === 'large') {
      if (mode === 'open') {
        return ctx.handleDelegatedNativeOpen(item, { throwOnError: true, ...(openInNewTab ? { openInNewTab: true } : {}) })
      }
      ctx.closeOrphanLargeResult(item.large)
      throw new Error(appendLargeUnsupportedMessage(ctx.locale))
    }
    if (item.kind === 'image') {
      if (ctx.showHome) {
        ctx.notifyCanvasRequired()
        return false
      }
      const picked = bytesToPickedFile(item.displayName, item.bytes, rasterMimeFromName(item.displayName))
      await ctx.importImageFiles([picked])
      return true
    }
    const picked = bytesToPickedFile(item.displayName, item.bytes)
    return ctx.importDesignFile(picked, mode, openInNewTab ? { openInNewTab: true } : undefined)
  }
  if (result.kind === 'files') {
    const failures: string[] = []
    let opened = false
    for (const item of result.files) {
      try {
        if (await applyOne(item, mode === 'open' && result.files.length > 1)) opened = true
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        failures.push(`${item.displayName}: ${reason}`)
      }
    }
    if (failures.length) throw new Error(failures.join('; '))
    return opened
  }
  return applyOne(result)
}
