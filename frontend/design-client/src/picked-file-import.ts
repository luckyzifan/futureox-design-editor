import { RASTER_IMPORT_EXTENSION } from './image-import'
import type { AppImportDialogMode } from './app-import-dialog'

export function isMissingNativeFilePath(error: unknown, reason: string) {
  return (
    (!!error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'LOCAL_FILE_PATH_UNAVAILABLE') ||
    /请选择本机|Choose a local \.fd file/i.test(reason)
  )
}

export type PickedImportContext = Readonly<{
  hasOpenPickedFile: boolean
  openPicked(file: File): Promise<boolean>
  sessionError(): string | undefined
  importDesignFile(file: File, mode: AppImportDialogMode, options?: { openInNewTab?: boolean }): Promise<boolean>
  importImageFiles(files: File[]): Promise<void>
  showHome(): boolean
  setHomeError(message: string): void
  notify(message: string, options?: { key: 'openCanvasBeforeImageImport' }): void
  onFdOpened(): void
}>

/** Handle every file selected through the hidden input or native dialog. Open
 * mode opens multi-selection designs in independent tabs; append mode keeps
 * appending to the active canvas. Failures continue to later files. */
export async function importPickedFiles(
  files: readonly File[],
  mode: AppImportDialogMode,
  ctx: PickedImportContext,
): Promise<void> {
  for (const f of files) {
    const openInNewTab = mode === 'open' && files.length > 1
    if (/\.fd$/i.test(f.name) && mode === 'open' && ctx.hasOpenPickedFile && files.length === 1) {
      ctx.setHomeError('')
      try {
        const opened = await ctx.openPicked(f)
        if (opened) ctx.onFdOpened()
        else {
          const error = ctx.sessionError()
          if (error) {
            if (ctx.showHome()) ctx.setHomeError(error)
            ctx.notify(error)
          }
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        if (isMissingNativeFilePath(error, reason)) {
          await ctx.importDesignFile(f, 'open')
          continue
        }
        if (ctx.showHome()) ctx.setHomeError(reason)
        ctx.notify(reason)
      }
    } else if (RASTER_IMPORT_EXTENSION.test(f.name)) {
      if (ctx.showHome()) {
        const message = '请先打开画布，再导入图片'
        ctx.setHomeError(message)
        ctx.notify(message, { key: 'openCanvasBeforeImageImport' })
      } else await ctx.importImageFiles([f])
    } else await ctx.importDesignFile(f, mode, openInNewTab ? { openInNewTab: true } : undefined)
  }
}
