const LEAD = /^(?:操作失败，当前画布已保留：|保存失败，当前画布已保留：|自动保存失败，当前修改已保留：)\s*/
const ERR = /^(?:Uncaught\s+)?(?:Error|TypeError|RangeError|SyntaxError|ReferenceError|DOMException):\s+/
const USEFUL_ENGLISH = /large document|source scene|working set|hash mismatch|operation is busy|design content|opening view|stale or foreign|native file|utf-8/i
/** Fixed span admit. Checked before the read buffer exists, so it is not an allocator failure.
 * "conversion entry" and thumbnail dependency overflow are the same 64 MiB admit. */
const WINDOW = /conversion window|conversion entry exceeds|thumbnail dependencies exceed window/i
/** Session or working-set allowance. Quitting other apps does not raise it. */
const CAPACITY = /DOCUMENT_(RESOURCE_LIMIT|TOO_LARGE)|\bTOO_LARGE\b|working[\s-]set|working[\s-]memory|memory allowance|safely admit/i
/** A failed allocation attempt, after policy checks have been ruled out. */
const ALLOCATION = /out of memory|memory allocation(?: of \d+ bytes)? failed|failed to allocate|allocation failed|cannot allocate|unable to allocate|allocerror/i
const CORRUPT = /corrupt|malformed|truncated|checksum|invalid utf-8|not valid utf-8/i
const UNSUPPORTED = /unsupported|no supported editable mapping|has no supported/i

export type SourceErrorKind = 'window' | 'capacity' | 'allocation' | 'corrupt' | 'unsupported' | 'other'

/** Drop English `Error:` and the desktop failure prefix so a Chinese reason can surface. */
export function unwrapSourceError(error: string): string {
  let text = error.trim()
  for (let i = 0; i < 6; i++) {
    const next = text.replace(LEAD, '').replace(ERR, '').trim()
    if (!next || next === text) return text
    text = next
  }
  return text
}

export function sourceErrorKind(error: string): SourceErrorKind {
  const unwrapped = unwrapSourceError(error)
  if (WINDOW.test(unwrapped)) return 'window'
  const memory = /(\d+)-byte working-memory budget/.exec(unwrapped)
  if (memory && Number(memory[1]) < 64 * 1024 ** 2) return 'capacity'
  if (CAPACITY.test(unwrapped)) return 'capacity'
  if (ALLOCATION.test(unwrapped)) return 'allocation'
  if (CORRUPT.test(unwrapped)) return 'corrupt'
  if (UNSUPPORTED.test(unwrapped)) return 'unsupported'
  return 'other'
}

export function sourceErrorSummary(error: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const unwrapped = unwrapSourceError(error)
  const en = locale === 'en'
  // Window before every memory phrase: "conversion window/entry exceeds its memory allowance"
  // is the fixed admit limit, checked before a read buffer exists.
  if (WINDOW.test(unwrapped))
    return en
      ? 'The selected content exceeds the fixed conversion window. Choose a smaller page, asset, or subtree from the sidebar and try again. This limit is fixed before buffers are allocated.'
      : '所选内容超过固定转换窗口。请点击「选择较小页面、素材或子树」，在左侧列表改选较小的页面、素材或子树后再试。这个上限在分配读取缓冲之前已经固定，无需退出其他应用。'
  const memory = /(\d+)-byte working-memory budget/.exec(unwrapped)
  if (memory && Number(memory[1]) < 64 * 1024 ** 2) {
    const mib = (Number(memory[1]) / 1024 ** 2).toLocaleString(locale === 'en' ? 'en-US' : undefined, { maximumFractionDigits: 1 })
    return en
      ? `The startup working-memory budget is only ${mib} MiB and cannot load this content. Check the startup configuration and reopen the app.`
      : `当前启动内存预算仅为 ${mib} MiB，无法载入这些内容。请检查启动配置并重新打开应用。`
  }
  if (CAPACITY.test(unwrapped))
    return en
      ? 'This content exceeds the session capacity limit. Choose a smaller page or object, or check the startup memory budget.'
      : '本次内容超过当前会话的固定容量上限。请改为较小的页面或对象，或检查启动内存预算。无需退出其他应用。'
  if (ALLOCATION.test(unwrapped))
    return en
      ? 'Could not allocate the memory needed for this operation. Current content was kept; free memory in other apps and try again.'
      : '本次处理未能分配所需内存。当前内容已保留，可释放其他应用的内存后重试。'
  if (/cancel|abort|取消/i.test(unwrapped))
    return en ? 'The operation was cancelled. You can choose another page to continue.' : '操作已取消，可以重新选择页面继续。'
  if (en) {
    if (unwrapped.includes('缺失的外部库符号')) {
      const id = /([A-Fa-f0-9]{8}-[A-Fa-f0-9-]{27}|[A-Fa-f0-9-]{8,})/.exec(unwrapped)?.[1]
      return id
        ? `Missing external library symbol definition (${id}). Locate and attach a local .sketch library containing this symbolID before opening.`
        : 'Missing external library symbol definition. Locate and attach a local .sketch library containing this symbolID before opening.'
    }
    if (unwrapped.includes('缺失的外部库样式')) {
      const id = /([A-Fa-f0-9]{8}-[A-Fa-f0-9-]{27}|[A-Fa-f0-9-]{8,})/.exec(unwrapped)?.[1]
      return id
        ? `Missing external library style definition (${id}). Locate and attach a local .sketch library containing this shared style ID before opening.`
        : 'Missing external library style definition. Locate and attach a local .sketch library containing this shared style ID before opening.'
    }
    if (unwrapped.includes('损坏的覆盖引用') || unwrapped.includes('could not be resolved')) {
      const id = /`([^`]+)`/.exec(unwrapped)?.[1]
      return id
        ? `Corrupt override reference (${id}) could not be resolved. Current content was kept; open technical details for the raw diagnostic.`
        : 'Corrupt override reference could not be resolved. Current content was kept; open technical details for the raw diagnostic.'
    }
    if (unwrapped.includes('无法映射的字段') || UNSUPPORTED.test(unwrapped))
      return 'This content uses semantics that are not currently supported. Current content was kept; expand technical details for more information.'
    if (CORRUPT.test(unwrapped))
      return 'The source content is corrupt or incomplete. Current content was kept; expand technical details for more information.'
    if (/[\u4e00-\u9fff]/.test(unwrapped))
      return 'This operation could not be completed. Current content was kept; expand technical details for more information.'
    if (unwrapped !== error.trim() && unwrapped) return unwrapped
    if (USEFUL_ENGLISH.test(unwrapped)) return unwrapped
    return 'This operation could not be completed. Current content was kept; expand technical details for more information.'
  }
  if (/[\u4e00-\u9fff]/.test(unwrapped)) return unwrapped
  if (CORRUPT.test(unwrapped))
    return '源内容已损坏或不完整。当前内容已保留，可展开技术详情查看原因。'
  if (UNSUPPORTED.test(unwrapped))
    return '这份内容包含当前不支持的语义。当前内容已保留，可展开技术详情查看原因。'
  if (unwrapped !== error.trim() && unwrapped) return unwrapped
  if (USEFUL_ENGLISH.test(unwrapped)) return unwrapped
  return '此操作未能完成。当前内容已保留，可展开技术详情查看原因。'
}

/** Move focus to the page, asset, or subtree control that can narrow the next read. */
export function focusSmallerSourceEntry(root: Document = document): boolean {
  const picker = root.querySelector<HTMLElement>(
    'button[data-source-page-picker]:not([disabled]), select[data-source-page-picker]:not([disabled]), select[aria-label="素材页面"]:not([disabled]), select[aria-label="Asset pages"]:not([disabled])',
  )
  if (picker) {
    picker.focus()
    return root.activeElement === picker
  }
  const entry = root.querySelector<HTMLButtonElement>(
    '[data-source-material-list] button.source-page-entry:not([disabled]), [aria-label="全部素材"] button.source-page-entry:not([disabled]), [aria-label="源页面列表"] button.source-page-entry:not([disabled]), [aria-label="源画板列表"] button.source-page-entry:not([disabled]), [aria-label="All assets"] button.source-page-entry:not([disabled])',
  )
  if (!entry) return false
  entry.focus()
  return root.activeElement === entry
}
