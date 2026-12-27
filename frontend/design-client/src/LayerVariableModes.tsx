import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { AppSelect, type AppSelectOption } from './AppSelect'
import { effectiveNodeVariableModes, setEffectiveNodeVariableMode } from './design-system'
import { allParents, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { layerModeLabel } from './professional-dialog-messages'

function canEditNodeVariableModes(doc: DesignDocument, ids: readonly string[], parents?: ParentMap): boolean {
  if (!ids.length) return false
  const parentMap = parents ?? allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parentMap)
  return ids.every(
    nodeId =>
      !!doc.nodes[nodeId] &&
      !isEffectivelyLocked(doc, nodeId, parentMap) &&
      protectedNodeReason(doc, nodeId, protectedScope) === null,
  )
}

/** Per-collection mode on the selected layers, including Auto to inherit. */
export function LayerVariableModes({ editor, ids }: { editor: Editor; ids: string[] }) {
  const { locale, tr } = usePropertyText()
  const readOnly = useEditorReadOnly(editor)
  const doc = editor.state.doc
  const collections = Object.entries(doc.designSystem?.collections || {})
  if (!ids.length || !collections.length) return null
  const disabled = readOnly || editor.readOnly || editor.state.busy || editor.interactionActive || !canEditNodeVariableModes(doc, ids, editor.parentMap(doc))
  return <div className="layer-variable-modes" aria-label={tr('应用变量模式')}>
    <span>{tr('应用变量模式')}</span>
    {collections.map(([id, collection]) => {
      const selected = ids.map(nodeId => effectiveNodeVariableModes(doc.nodes[nodeId])?.[id])
      const same = selected.every(mode => mode === selected[0])
      const value = same ? selected[0] === undefined ? 'inherit' : `mode:${selected[0]}` : 'mixed'
      const options: AppSelectOption[] = [
        { value: 'inherit', label: <span title={tr('继承上级或组件默认模式')}>{locale === 'en' ? 'Auto' : '自动（跟随文档）'}</span> },
      ]
      if (value === 'mixed') options.push({ value: 'mixed', label: tr('多种模式'), disabled: true })
      options.push(...collection.modes.map(mode => ({ value: `mode:${mode}`, label: mode })))
      return <label key={id}><span title={collection.name}>{collection.name}</span><AppSelect
        ariaLabel={layerModeLabel(collection.name, locale)}
        disabled={disabled}
        value={value}
        options={options}
        onChange={next => {
          if (editor.readOnly || !canEditNodeVariableModes(editor.state.doc, ids, editor.parentMap(editor.state.doc))) return
          const mode = next === 'inherit' ? undefined : next.slice(5)
          editor.change('设置图层局部模式', draft => {
            if (!canEditNodeVariableModes(draft, ids)) return
            for (const nodeId of ids) setEffectiveNodeVariableMode(draft, nodeId, id, mode)
          })
        }}
      /></label>
    })}
  </div>
}

export function explicitVariableModeLabel(modes: Record<string, string> | undefined) {
  if (!modes) return ''
  return Object.values(modes).filter(Boolean).join(', ')
}
