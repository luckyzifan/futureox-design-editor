import { openDroppedHomeFiles } from './local-home-meta'
import { bilingual } from './sketch-compat-messages'
import type { InterfaceLocale } from './interface-preference'

export type DroppedBatchContext = Readonly<{
  locale: InterfaceLocale
  openOne(file: File): Promise<boolean>
  shouldStop(): boolean
  notify(message: string): void
  homeError(message: string): void
  isHome(): boolean
}>

/** Open dropped design files one by one in independent tabs. Skipped mixed
 * files and failures after Home unmounts are still surfaced through the active
 * editor instead of being written to an unmounted Home closure. */
export async function openDroppedBatch(
  files: readonly File[],
  skipped: readonly File[],
  ctx: DroppedBatchContext,
) {
  const report = (kind: 'skipped' | 'failed', list: readonly File[]) => {
    if (!list.length) return
    const names = list.map(file => file.name).join('、')
    const message = bilingual(ctx.locale,
      kind === 'skipped' ? `已跳过 ${list.length} 个无法在此打开的文件：${names}` : `有 ${list.length} 个文件未能打开：${names}`,
      kind === 'skipped' ? `Skipped ${list.length} file(s) that cannot be opened here: ${names}` : `${list.length} file(s) could not be opened: ${names}`)
    if (ctx.isHome()) ctx.homeError(message)
    ctx.notify(message)
  }
  report('skipped', skipped)
  const failed: File[] = []
  const result = await openDroppedHomeFiles(
    files,
    file => ctx.openOne(file),
    ctx.shouldStop,
    file => failed.push(file),
  )
  report('failed', failed)
  return result
}
