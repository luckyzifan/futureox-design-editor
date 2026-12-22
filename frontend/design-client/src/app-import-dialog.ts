import type { DesktopBridge, DesktopOpenDialogResult, DesktopResult, LargeDocumentStatus } from './desktop'
import type { DesktopSession } from './desktop-session'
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
    payload: Exclude<DesktopOpenDialogResult, { kind: 'fd' }>,
    options?: { throwOnError?: boolean },
  ): Promise<boolean>
  importDesignFile(file: File, mode: AppImportDialogMode): Promise<boolean>
  importImageFiles(files: File[]): Promise<void>
  closeOrphanLargeResult(result: DesktopResult<LargeDocumentStatus> | undefined): void
  openHiddenFileInput(mode: AppImportDialogMode): void
  notifyCanvasRequired(): void
}>

function bytesToPickedFile(displayName: string, rawBytes: Uint8Array, mime?: string | null): File {
  const bytes = new Uint8Array(rawBytes.byteLength)
  bytes.set(rawBytes)
  return new File([bytes], displayName, mime ? { type: mime } : undefined)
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
  if (result.kind === 'fd') {
    void ctx.desktop?.releaseDocument?.({ handle: result.handle, forget: true })
      .catch(error => { recordLocalError('desktop', error) })
    if (typeof result.documentJson !== 'string' || !result.documentJson) {
      throw new Error(bilingual(ctx.locale, '原生文件响应缺少设计内容', 'Native file response is missing design content'))
    }
    const jsonName = /\.fd$/i.test(result.displayName)
      ? result.displayName.replace(/\.fd$/i, '.json')
      : `${result.displayName}.json`
    const picked = new File([result.documentJson], jsonName, { type: 'application/json' })
    return ctx.importDesignFile(picked, mode)
  }
  if (result.kind === 'large') {
    if (mode === 'open') {
      return ctx.handleDelegatedNativeOpen(result, { throwOnError: true })
    }
    ctx.closeOrphanLargeResult(result.large)
    throw new Error(appendLargeUnsupportedMessage(ctx.locale))
  }
  if (result.kind === 'image') {
    if (ctx.showHome) {
      ctx.notifyCanvasRequired()
      return false
    }
    const picked = bytesToPickedFile(result.displayName, result.bytes, rasterMimeFromName(result.displayName))
    await ctx.importImageFiles([picked])
    return true
  }
  const picked = bytesToPickedFile(result.displayName, result.bytes)
  return ctx.importDesignFile(picked, mode)
}
