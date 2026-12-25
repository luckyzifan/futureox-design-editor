import type { WorkspaceRootBridge } from './desktop'
import { chooseWorkspaceRoot } from './WorkspaceRootControls'

/** Stage/activate through the native capability and return the inline error
 * detail. Precondition failures are also returned so Settings can show them. */
export function switchWorkspaceRootWithFeedback(input: {
  bridge: WorkspaceRootBridge; original: boolean; ready: boolean; busy: boolean
  commitPending: () => boolean; closeSettings: () => void
  begin: () => void; finish: () => void
  onError: (detail: string, message: string) => void
}): string | Promise<string | void> | void {
  if (!input.ready) return '设计尚未就绪，暂不能切换工作区目录。'
  if (input.busy) return '当前操作尚未完成，请稍后重试。'
  if (!input.commitPending()) return '请先完成当前编辑，再切换工作区。'
  input.begin()
  const fail = (detail: string) => {
    input.onError(detail, `工作区切换失败，当前设计已保留：${detail}`)
    return detail
  }
  return chooseWorkspaceRoot(input.bridge, input.original, input.closeSettings)
    .then(error => error ? fail(error) : undefined, error => fail(error instanceof Error ? error.message : String(error)))
    .finally(input.finish)
}
