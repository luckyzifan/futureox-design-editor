import { devStatusApplies, devStatusLocked, setDevStatus } from './dev-status'
import type { Editor } from './engine'
import type { DesignNode } from './model'
import { useInterfacePreferences } from './interface-preference'
import { commitPendingEdits } from './pending-edits'

export function DesignStatusToggle({ editor, nodes }: { editor: Editor; nodes: DesignNode[] }) {
  const { locale } = useInterfacePreferences()
  if (!nodes.length || !nodes.every(devStatusApplies)) return null
  const marked = nodes.filter(n => n.devStatus === 'ready' || n.devStatus === 'completed').length
  const checked = marked === nodes.length
  const label = locale === 'en' ? 'Toggle ready for dev status' : '切换待开发状态'
  const parents = editor.parentMap()
  return <input type="checkbox" className="design-status-toggle" data-testid="design-status-toggle"
    aria-label={label} title={label} checked={checked}
    ref={input => { if (input) input.indeterminate = marked > 0 && !checked }}
    disabled={editor.state.busy || editor.interactionActive || nodes.some(n => devStatusLocked(editor.state.doc, n.id, parents))}
    onChange={() => {
      if (commitPendingEdits(editor)) setDevStatus(editor, nodes.map(n => n.id), checked ? null : 'ready')
    }} />
}
