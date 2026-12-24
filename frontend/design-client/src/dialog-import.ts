import type { DesktopBridge, DesktopOpenDialogFileResult } from './desktop'
import { recordLocalError } from './local-diagnostics'
import { bilingual } from './sketch-compat-messages'

export type DialogImportContext = Readonly<{
  locale: 'zh-CN' | 'en'
  desktop: DesktopBridge | undefined
  importDesignFile(file: File, mode: 'open' | 'append', options?: { openInNewTab?: boolean }): Promise<boolean>
  handleDelegatedNativeOpen(
    payload: Exclude<DesktopOpenDialogFileResult, { kind: 'fd' }>,
    options?: { throwOnError?: boolean; openInNewTab?: boolean },
  ): Promise<boolean>
}>

/** Import every file returned by a multi-select native dialog as its own
 * workspace document. Each item is attempted independently so one failure
 * cannot swallow the remaining selections or their error feedback. */
export async function openDelegatedDialogFiles(
  payloads: readonly DesktopOpenDialogFileResult[],
  ctx: DialogImportContext,
): Promise<boolean> {
  const failures: string[] = []
  let opened = false
  for (const item of payloads) {
    try {
      if (item.kind === 'fd') {
        if (typeof item.documentJson !== 'string' || !item.documentJson) {
          throw new Error(bilingual(ctx.locale, '原生文件响应缺少设计内容', 'Native file response is missing design content'))
        }
        const jsonName = /\.fd$/i.test(item.displayName)
          ? item.displayName.replace(/\.fd$/i, '.json')
          : `${item.displayName}.json`
        const picked = new File([item.documentJson], jsonName, { type: 'application/json' })
        void ctx.desktop?.releaseDocument?.({ handle: item.handle, forget: true })
          .catch(error => { recordLocalError('desktop', error) })
        if (await ctx.importDesignFile(picked, 'open', { openInNewTab: true })) opened = true
      } else if (await ctx.handleDelegatedNativeOpen(item, { throwOnError: true, openInNewTab: true })) {
        opened = true
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      failures.push(`${item.displayName}: ${reason}`)
    }
  }
  if (failures.length) throw new Error(failures.join('; '))
  return opened
}
