import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Editor } from './engine'
import type { VariableKind } from './design-system'
import type { DesignDocument, DesignNode } from './model'
import { usePropertyText } from './property-interface-messages'
import { variableVisibleForBinding } from './variable-editing'
import { VariablePicker } from './VariablePicker'
import { clearBindingOverride } from './components'

type VariableChoice = {
  id: string
  name: string
  kind: VariableKind
  scopes?: string[]
  collectionId: string
  collectionName: string
}
const variableCatalogCache = new WeakMap<object, VariableChoice[]>()
function variableCatalog(system: DesignDocument['designSystem'] | undefined): VariableChoice[] {
  if (!system) return []
  let catalog = variableCatalogCache.get(system)
  if (!catalog) {
    catalog = Object.entries(system.variables)
      .map(([id, variable]) => ({
        id,
        name: variable.name,
        kind: variable.kind,
        scopes: variable.scopes,
        collectionId: variable.collection,
        collectionName: system.collections[variable.collection]?.name || variable.collection,
      }))
      .sort((a, b) => a.collectionName.localeCompare(b.collectionName) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    variableCatalogCache.set(system, catalog)
  }
  return catalog
}

/** Read the node's resolved display value for any bindable property path. */
export function formatBoundPropertyValue(node: DesignNode, path: string): string {
  const parts = path.split('.')
  let current: unknown = node
  for (const part of parts) {
    if (current == null || typeof current !== 'object') {
      current = undefined
      break
    }
    const idx = /^\d+$/.test(part) ? Number(part) : part
    current = (current as Record<string | number, unknown>)[idx]
  }
  if (path === 'opacity' && typeof current === 'number' && Number.isFinite(current)) {
    return `${Number((current * 100).toFixed(2))}%`
  }
  if (path === 'cornerRadius' && current === undefined) {
    return String(Number((node.radii?.[0] ?? 0).toFixed(2)))
  }
  if (typeof current === 'number' && Number.isFinite(current)) {
    return String(Number(current.toFixed(2)))
  }
  if (typeof current === 'boolean') return current ? 'true' : 'false'
  if (typeof current === 'string') return current
  return ''
}

/** Apply, switch, or clear one property binding from the inspector. */
export function PropertyVariableSlot({ editor, nodeId, nodeIds, path, additionalPaths, kinds, preserveField, applyLabel, boundPrefix, unbindLabel, searchLabel, filterLabel, listLabel, emptyLabel, children }: {
  editor: Editor
  nodeId: string
  nodeIds?: readonly string[]
  path: string
  additionalPaths?: readonly string[]
  kinds: readonly VariableKind[]
  preserveField?: boolean
  applyLabel: string
  boundPrefix: { zh: string; en: string }
  unbindLabel: string
  searchLabel: string
  filterLabel: string
  listLabel: string
  emptyLabel: string
  children?: ReactNode
}) {
  const { locale, tr } = usePropertyText()
  const slotRef = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) {
      editor.clearTransientPreview()
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && !slotRef.current?.contains(target)) {
        editor.clearTransientPreview()
        setOpen(false)
      }
    }
    const onBlur = () => { editor.clearTransientPreview(); setOpen(false) }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [editor, open])
  useEffect(() => () => { editor.clearTransientPreview() }, [editor])
  const doc = editor.state.doc
  const targetIds = nodeIds && nodeIds.length ? nodeIds : [nodeId]
  const targets = targetIds.map(id => doc.nodes[id]).filter((item): item is DesignNode => !!item)
  const node = targets[0]
  const system = doc.designSystem
  const paths = additionalPaths?.length ? [path, ...additionalPaths] : [path]
  const targetBoundIds = targets.map(target => paths.map(id => target.bindings?.[id] || '').find(Boolean) || '')
  const boundId = targetBoundIds.length > 0 && targetBoundIds.every(id => id && id === targetBoundIds[0]) ? targetBoundIds[0] : ''
  const bound = boundId ? system?.variables[boundId] : undefined
  const kindsKey = kinds.join('\u0000')
  const catalog = variableCatalog(system)
  const variables = useMemo(() => {
    if (!node) return []
    const allowed = new Set(kindsKey ? kindsKey.split('\u0000') : [])
    return catalog
      .filter(variable => allowed.has(variable.kind) && variableVisibleForBinding(variable, path, node.kind))
      .map(({ id, name, collectionId, collectionName }) => ({ id, name, collectionId, collectionName }))
  }, [catalog, kindsKey, node?.kind, path])
  if (!node || (!variables.length && !bound)) return <>{children}</>
  const close = () => { editor.clearTransientPreview(); setOpen(false); opener.current?.focus() }
  const previewVariable = (id: string | null) => {
    if (!id) {
      editor.clearTransientPreview()
      return
    }
    editor.setTransientPreview(draft => {
      if (!draft.designSystem?.variables[id]) return
      for (const tid of targetIds) {
        const target = draft.nodes[tid]
        if (!target) continue
        const bindings = { ...target.bindings }
        for (const name of paths) {
          bindings[name] = id
          clearBindingOverride(draft, tid, name)
        }
        target.bindings = bindings
      }
    })
  }
  const bind = (id: string) => {
    editor.clearTransientPreview()
    editor.change('绑定变量', draft => {
      for (const tid of targetIds) {
        const target = draft.nodes[tid]
        if (!target) continue
        const bindings = { ...target.bindings }
        for (const name of paths) {
          bindings[name] = id
          clearBindingOverride(draft, tid, name)
        }
        target.bindings = bindings
      }
    })
    setOpen(false)
  }
  const unbind = () => {
    editor.clearTransientPreview()
    editor.change('解除变量绑定', draft => {
      for (const tid of targetIds) {
        const target = draft.nodes[tid]
        if (!target?.bindings || !paths.some(name => target.bindings?.[name])) continue
        const next = { ...target.bindings }
        for (const name of paths) delete next[name]
        if (Object.keys(next).length) target.bindings = next
        else delete target.bindings
      }
    })
    setOpen(false)
  }
  const boundLabel = `${locale === 'en' ? boundPrefix.en : boundPrefix.zh} ${bound?.name || boundId}`
  const picker = open && (
    <div
      className="property-variable-picker-host"
      onMouseOver={event => {
        const option = (event.target as Element | null)?.closest<HTMLElement>('[role="option"][data-variable-id]')
        if (option?.dataset.variableId) previewVariable(option.dataset.variableId)
      }}
      onMouseLeave={() => previewVariable(null)}
      onFocusCapture={event => {
        const option = (event.target as Element | null)?.closest<HTMLElement>('[role="option"][data-variable-id]')
        if (option?.dataset.variableId) previewVariable(option.dataset.variableId)
      }}
      onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) previewVariable(null)
      }}
    >
      <VariablePicker variables={variables} selectedId={boundId || undefined}
        searchLabel={tr(searchLabel)} filterLabel={tr(filterLabel)} allLabel={tr('全部集合')}
        listLabel={tr(listLabel)} emptyLabel={tr(emptyLabel)} onSelect={bind} onCancel={close} />
    </div>
  )
  const displayValue = formatBoundPropertyValue(node, path)
  return <div ref={slotRef} className="property-variable-slot" data-variable-path={path}
    data-bound={bound ? 'true' : undefined} data-preserve-field={preserveField ? 'true' : undefined}>
    {(!bound || (preserveField && children != null)) && <div className="property-variable-field">{children}
      {!bound && <button ref={opener} type="button" aria-label={tr(applyLabel)} aria-expanded={open} onClick={() => setOpen(value => !value)}>{tr('应用变量')}</button>}
    </div>}
    {bound && <div className="property-variable-bound">
      <button ref={opener} type="button" className="variable-capsule" aria-pressed="true" aria-expanded={open}
        aria-label={boundLabel} onClick={() => setOpen(value => !value)}>
        <b>{bound.name}</b>{!preserveField && displayValue && <span>{displayValue}</span>}
      </button>
      <button type="button" className="variable-unbind-btn" aria-label={tr(unbindLabel)} onClick={unbind}>×</button>
    </div>}
    {picker}
  </div>
}
