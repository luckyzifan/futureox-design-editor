import type { Editor } from './engine'
import { effectiveNodeVariableModes, setEffectiveNodeVariableMode } from './design-system'
import { usePropertyText } from './property-interface-messages'
import { layerModeLabel } from './professional-dialog-messages'

/** Per-collection mode on the selected layers, including Auto to inherit. */
export function LayerVariableModes({ editor, ids }: { editor: Editor; ids: string[] }) {
  const { locale, tr } = usePropertyText()
  const doc = editor.state.doc
  const collections = Object.entries(doc.designSystem?.collections || {})
  if (!ids.length || !collections.length) return null
  return <div className="layer-variable-modes" aria-label={tr('应用变量模式')}>
    <span>{tr('应用变量模式')}</span>
    {collections.map(([id, collection]) => {
      const selected = ids.map(nodeId => effectiveNodeVariableModes(doc.nodes[nodeId])?.[id])
      const same = selected.every(mode => mode === selected[0])
      const value = same ? selected[0] === undefined ? 'inherit' : `mode:${selected[0]}` : 'mixed'
      return <label key={id}>{collection.name}<select aria-label={layerModeLabel(collection.name, locale)} value={value}
        onChange={event => {
          const mode = event.target.value === 'inherit' ? undefined : event.target.value.slice(5)
          editor.change('设置图层局部模式', draft => {
            for (const nodeId of ids) setEffectiveNodeVariableMode(draft, nodeId, id, mode)
          })
        }}>
        <option value="inherit" title={tr('继承上级或组件默认模式')}>{locale === 'en' ? 'Auto' : '自动（跟随文档）'}</option>
        {value === 'mixed' && <option value="mixed" disabled>{tr('多种模式')}</option>}
        {collection.modes.map(mode => <option key={mode} value={`mode:${mode}`}>{mode}</option>)}
      </select></label>
    })}
  </div>
}

export function explicitVariableModeLabel(modes: Record<string, string> | undefined) {
  if (!modes) return ''
  return Object.values(modes).filter(Boolean).join(', ')
}
