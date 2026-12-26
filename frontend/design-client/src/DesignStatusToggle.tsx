import { devStatusApplies, devStatusLocked, devStatusProtected, setDevStatus } from './dev-status'
import type { Editor } from './engine'
import { useFigmaDevMode } from './figma-dev-mode'
import type { DesignNode } from './model'
import { useInterfacePreferences } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { isProtectedPage } from './protected-node'

const FIGMA_DEV_ONLY_MESSAGE = '开发模式只能查看，不能修改文档'

export function DesignStatusToggle({ editor, nodes }: { editor: Editor; nodes: DesignNode[] }) {
  const { locale } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  if (!nodes.length || !nodes.every(devStatusApplies)) return null
  const marked = nodes.filter(n => n.devStatus === 'ready' || n.devStatus === 'completed').length
  const checked = marked === nodes.length
  const label = locale === 'en' ? 'Toggle ready for dev status' : '切换待开发状态'
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const readOnlyBlocked = editor.readOnly && !(devMode && editor.readOnlyMessage === FIGMA_DEV_ONLY_MESSAGE)
  const disabled = editor.state.busy || editor.interactionActive || readOnlyBlocked ||
    isProtectedPage(doc, editor.state.page) ||
    nodes.some(n => devStatusLocked(doc, n.id, parents) || devStatusProtected(doc, n.id, parents))
  return <input type="checkbox" className="design-status-toggle" data-testid="design-status-toggle"
    aria-label={label} title={label} checked={checked}
    ref={input => { if (input) input.indeterminate = marked > 0 && !checked }}
    disabled={disabled}
    onChange={() => {
      if (disabled) return
      if (commitPendingEdits(editor)) setDevStatus(editor, nodes.map(n => n.id), checked ? null : 'ready')
    }} />
}
