export const FILE_READONLY_MESSAGE = '此文件为只读或已锁定，不能修改。'
export const FILE_EXTERNAL_LOCK_MESSAGE = '另一个窗口正在编辑此文件，当前为只读。'

export function sourceReadonlyMessage(readonly?: boolean, externalLock?: boolean): string | undefined {
  return externalLock ? FILE_EXTERNAL_LOCK_MESSAGE : readonly ? FILE_READONLY_MESSAGE : undefined
}

export const READONLY_HISTORY_MESSAGES = {
  restore: '当前文档为只读或已锁定，不能恢复历史版本。',
  label: '当前文档为只读或已锁定，不能修改版本记录。',
  milestone: '当前文档为只读或已锁定，不能创建命名版本。',
  duplicate: '当前文档为只读或已锁定，不能从历史版本创建副本。',
} as const
