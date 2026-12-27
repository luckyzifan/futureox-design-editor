import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import type { VariableKind } from './design-system'
import { interfacePreference, useInterfacePreferences, type UiMode } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode } from './model'
import { usePropertyText } from './property-interface-messages'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { variableVisibleForBinding } from './variable-editing'
import { VariablePicker } from './VariablePicker'
import { clearBindingOverride } from './components'

const ROUNDED_RADII_KINDS = new Set<DesignNode['kind']>(['rectangle', 'frame', 'section', 'slice'])
const CORNER_RADIUS_KINDS = new Set<DesignNode['kind']>(['rectangle', 'frame', 'section', 'slice', 'polygon', 'star', 'vector'])
const RADII_INDEX_RE = /^radii\.[0-3]$/

function nodeSupportsBindingPath(target: DesignNode, bindingPath: string): boolean {
  if (RADII_INDEX_RE.test(bindingPath)) return ROUNDED_RADII_KINDS.has(target.kind)
  if (bindingPath === 'cornerRadius') {
    return CORNER_RADIUS_KINDS.has(target.kind) ||
      (target.kind === 'ellipse' && Boolean(target.arc)) ||
      Boolean(target.booleanOperation)
  }
  return true
}

function targetsEditBlocked(editor: Editor, targetIds: readonly string[], uiMode: UiMode): boolean {
  if (editor.readOnly) return true
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return true
  const parents = editor.parentMap()
  const scope = createProtectedNodeScope(doc, parents)
  const sketch = uiMode === 'sketch'
  return targetIds.some(id => {
    if (!doc.nodes[id]) return false
    if (protectedNodeReason(doc, id, scope) !== null) return true
    if (sketch && isEffectivelyLocked(doc, id, parents)) return true
    return false
  })
}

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
  const { uiMode } = useInterfacePreferences()
  const slotRef = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const readOnly = useEditorReadOnly(editor)
  const doc = useSyncExternalStore(editor.subscribe, () => editor.state.doc)
  const page = useSyncExternalStore(editor.subscribe, () => editor.state.page)
  void page
  const targetIds = nodeIds && nodeIds.length ? nodeIds : [nodeId]
  const targets = targetIds.map(id => doc.nodes[id]).filter((item): item is DesignNode => !!item)
  const node = targets[0]
  const editBlocked = readOnly || targetsEditBlocked(editor, targetIds, uiMode)
  const pickerOpen = open && !editBlocked
  useEffect(() => {
    if (editBlocked && open) {
      editor.clearTransientPreview()
      setOpen(false)
    }
  }, [editBlocked, editor, open])
  useEffect(() => {
    if (!pickerOpen) {
      editor.clearTransientPreview()
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      const menu = target instanceof Element ? target.closest('.app-select-menu') : null
      if (menu?.id && slotRef.current?.querySelector('[role="combobox"]')?.getAttribute('aria-controls') === menu.id) return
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
  }, [editor, pickerOpen])
  useEffect(() => () => { editor.clearTransientPreview() }, [editor])
  const system = doc.designSystem
  const paths = additionalPaths?.length ? [path, ...additionalPaths] : [path]
  const targetBoundEntries = targets.flatMap(target => paths.map(name => target.bindings?.[name] || ''))
  const firstBoundId = targetBoundEntries.find(Boolean) || ''
  const allUniformBound = targetBoundEntries.length > 0 && Boolean(firstBoundId) && targetBoundEntries.every(id => id === firstBoundId)
  const boundId = allUniformBound ? firstBoundId : ''
  const bound = boundId ? system?.variables[boundId] : undefined
  const hasAnyBound = targetBoundEntries.some(Boolean)
  const mixedBound = hasAnyBound && !bound
  const showBoundCapsule = Boolean(bound) || mixedBound
  const kindsKey = kinds.join('\u0000')
  const pathsKey = paths.join('\u0000')
  const targetCompatibilityKey = targets
    .map(target => `${target.kind}:${target.arc ? 1 : 0}:${target.booleanOperation ? 1 : 0}`)
    .join('\u0000')
  const catalog = variableCatalog(system)
  const variables = useMemo(() => {
    if (!targets.length) return []
    const allowed = new Set(kindsKey ? kindsKey.split('\u0000') : [])
    const activePaths = pathsKey ? pathsKey.split('\u0000') : []
    return catalog
      .filter(variable =>
        allowed.has(variable.kind) &&
        targets.every(target =>
          activePaths.every(bindingPath =>
            nodeSupportsBindingPath(target, bindingPath) &&
            variableVisibleForBinding(variable, bindingPath, target.kind),
          ),
        ),
      )
      .map(({ id, name, collectionId, collectionName }) => ({ id, name, collectionId, collectionName }))
  }, [catalog, kindsKey, pathsKey, targetCompatibilityKey])
  if (!node || (!variables.length && !showBoundCapsule)) return <>{children}</>
  const close = () => { editor.clearTransientPreview(); setOpen(false); opener.current?.focus() }
  const previewVariable = (id: string | null) => {
    if (!id || targetsEditBlocked(editor, targetIds, interfacePreference.getSnapshot().uiMode)) {
      editor.clearTransientPreview()
      return
    }
    editor.setTransientPreview(draft => {
      const variable = draft.designSystem?.variables[id]
      if (!variable) return
      const draftTargets = targetIds
        .map(tid => draft.nodes[tid])
        .filter((item): item is DesignNode => !!item)
      if (
        !draftTargets.length ||
        !draftTargets.every(target =>
          paths.every(name => nodeSupportsBindingPath(target, name) && variableVisibleForBinding(variable, name, target.kind)),
        )
      ) return
      for (const target of draftTargets) {
        const bindings = { ...target.bindings }
        for (const name of paths) {
          bindings[name] = id
          clearBindingOverride(draft, target.id, name)
        }
        target.bindings = bindings
      }
    })
  }
  const bind = (id: string) => {
    editor.clearTransientPreview()
    if (targetsEditBlocked(editor, targetIds, interfacePreference.getSnapshot().uiMode)) {
      setOpen(false)
      return
    }
    const currentDoc = editor.state.doc
    const currentVariable = currentDoc.designSystem?.variables[id]
    const currentTargets = targetIds
      .map(tid => currentDoc.nodes[tid])
      .filter((item): item is DesignNode => !!item)
    if (
      !currentVariable ||
      !currentTargets.length ||
      !currentTargets.every(target =>
        paths.every(name => nodeSupportsBindingPath(target, name) && variableVisibleForBinding(currentVariable, name, target.kind)),
      )
    ) {
      setOpen(false)
      return
    }
    editor.updateProperties([...targetIds], (target, draft) => {
      const bindings = { ...target.bindings }
      for (const name of paths) {
        bindings[name] = id
        clearBindingOverride(draft, target.id, name)
      }
      target.bindings = bindings
    }, '绑定变量')
    setOpen(false)
  }
  const unbind = () => {
    editor.clearTransientPreview()
    if (targetsEditBlocked(editor, targetIds, interfacePreference.getSnapshot().uiMode)) {
      setOpen(false)
      return
    }
    editor.updateProperties([...targetIds], target => {
      if (!target.bindings || !paths.some(name => target.bindings?.[name])) return
      const next = { ...target.bindings }
      for (const name of paths) delete next[name]
      if (Object.keys(next).length) target.bindings = next
      else delete target.bindings
    }, '解除变量绑定')
    setOpen(false)
  }
  const boundDisplayName = bound?.name || (allUniformBound ? boundId : tr('混合'))
  const boundLabel = `${locale === 'en' ? boundPrefix.en : boundPrefix.zh} ${boundDisplayName}`
  const picker = pickerOpen && (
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
  const boundAttr = bound ? 'true' : mixedBound ? 'mixed' : undefined
  return <div ref={slotRef} className="property-variable-slot" data-variable-path={path}
    data-bound={boundAttr} data-preserve-field={preserveField ? 'true' : undefined}>
    {(!showBoundCapsule || (preserveField && children != null)) && <div className="property-variable-field">{children}
      {!showBoundCapsule && <button ref={opener} type="button" aria-label={tr(applyLabel)} aria-expanded={pickerOpen}
        disabled={editBlocked} onClick={() => { if (!editBlocked) setOpen(value => !value) }}>{tr('应用变量')}</button>}
    </div>}
    {showBoundCapsule && <div className="property-variable-bound">
      <button ref={opener} type="button" className="variable-capsule" aria-pressed={mixedBound ? 'mixed' : 'true'} aria-expanded={pickerOpen}
        aria-label={boundLabel} disabled={editBlocked} onClick={() => { if (!editBlocked) setOpen(value => !value) }}>
        <b>{boundDisplayName}</b>{bound && !preserveField && displayValue && <span>{displayValue}</span>}
      </button>
      <button type="button" className="variable-unbind-btn" aria-label={tr(unbindLabel)} disabled={editBlocked} onClick={unbind}>×</button>
    </div>}
    {picker}
  </div>
}
