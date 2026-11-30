import { useRef, useState, type ReactNode } from 'react'
import type { Editor } from './engine'
import type { VariableKind } from './design-system'
import { usePropertyText } from './property-interface-messages'
import { VariablePicker } from './VariablePicker'

/** Apply, switch, or clear one property binding from the inspector. */
export function PropertyVariableSlot({ editor, nodeId, path, kinds, preserveField, applyLabel, boundPrefix, unbindLabel, searchLabel, filterLabel, listLabel, emptyLabel, children }: {
  editor: Editor
  nodeId: string
  path: string
  kinds: readonly VariableKind[]
  preserveField?: boolean
  applyLabel: string
  boundPrefix: { zh: string; en: string }
  unbindLabel: string
  searchLabel: string
  filterLabel: string
  listLabel: string
  emptyLabel: string
  children: ReactNode
}) {
  const { locale, tr } = usePropertyText()
  const opener = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const doc = editor.state.doc
  const node = doc.nodes[nodeId]
  const system = doc.designSystem
  const boundId = node?.bindings?.[path] || ''
  const bound = boundId ? system?.variables[boundId] : undefined
  const variables = Object.entries(system?.variables || {})
    .filter(([, variable]) => kinds.includes(variable.kind))
    .map(([id, variable]) => ({
      id, name: variable.name, collectionId: variable.collection,
      collectionName: system?.collections[variable.collection]?.name || variable.collection,
    }))
    .sort((a, b) => a.collectionName.localeCompare(b.collectionName) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  if (!node || (!variables.length && !bound)) return <>{children}</>
  const close = () => { setOpen(false); opener.current?.focus() }
  const bind = (id: string) => {
    editor.change('绑定变量', draft => {
      const target = draft.nodes[nodeId]
      if (!target) return
      target.bindings = { ...target.bindings, [path]: id }
    })
    setOpen(false)
  }
  const unbind = () => {
    editor.change('解除变量绑定', draft => {
      const target = draft.nodes[nodeId]
      if (!target?.bindings?.[path]) return
      const next = { ...target.bindings }
      delete next[path]
      if (Object.keys(next).length) target.bindings = next
      else delete target.bindings
    })
    setOpen(false)
  }
  const boundLabel = `${locale === 'en' ? boundPrefix.en : boundPrefix.zh} ${bound?.name || boundId}`
  const picker = open && <VariablePicker variables={variables} selectedId={boundId || undefined}
    searchLabel={tr(searchLabel)} filterLabel={tr(filterLabel)} allLabel={tr('全部集合')}
    listLabel={tr(listLabel)} emptyLabel={tr(emptyLabel)} onSelect={bind} onCancel={close} />
  return <div className="property-variable-slot" data-variable-path={path}>
    {bound && !preserveField ? <button ref={opener} type="button" className="variable-capsule" aria-pressed="true" aria-expanded={open}
      aria-label={boundLabel} onClick={() => setOpen(value => !value)}>
      <b>{bound.name}</b><span>{String(Number(node.width.toFixed(2)))}</span>
    </button> : <div className="property-variable-field">{children}
      {!bound && <button ref={opener} type="button" aria-label={tr(applyLabel)} aria-expanded={open} onClick={() => setOpen(value => !value)}>{tr('应用变量')}</button>}
    </div>}
    {bound && preserveField && <button ref={opener} type="button" className="variable-capsule" aria-pressed="true" aria-expanded={open}
      aria-label={boundLabel} onClick={() => setOpen(value => !value)}><b>{bound.name}</b></button>}
    {bound && <button type="button" aria-label={tr(unbindLabel)} onClick={unbind}>×</button>}
    {picker}
  </div>
}
