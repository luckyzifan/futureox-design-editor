import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Check, Link2, Pencil, RefreshCw, Trash2, Unlink2, X } from 'lucide-react'
import { useEditorInteractionActive, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { variableVisibleForBinding } from './variable-editing'
import {
  captureNodeStyleBindings,
  emptySystem,
  resolveStylePreviewColor,
  styleBindableSlots,
} from './design-system'
import { defaultTextStyle, uid, type DesignDocument, type DesignNode } from './model'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { AppSelect } from './AppSelect'
import { ColorSwatchPicker } from './ColorInput'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits } from './pending-edits'
import { bodyPortalScale } from './menu-placement-scale'
import { inspectorDockLeft } from './ColorPickerPopover'
import { hasControlCharacters } from './shared/text'
import {
  applySharedStyleInDraft,
  compatibleSharedStyle as compatibleStyle,
  deleteSharedStyleInDraft,
  detachSharedStyleFieldInDraft,
  type SharedStyleField,
  type SharedStyleRecord as StyleRecord,
} from './shared-style-apply'

export { detachSharedStyleFieldInDraft } from './shared-style-apply'
export type { SharedStyleField } from './shared-style-apply'

function styleSwatchColor(field: SharedStyleField, style: StyleRecord, doc?: DesignDocument): string | undefined {
  return resolveStylePreviewColor(doc?.designSystem, style, field)
}

function isReadOnlyExternalStyle(doc: DesignDocument, styleId: string): boolean {
  if (styleId.includes('/')) return true
  const containers = doc.designSystem?.sketchContainers
  if (!containers) return false
  for (const key of ['foreignLayerStyles', 'foreignTextStyles'] as const) {
    const rows = containers[key]
    if (Array.isArray(rows) && rows.some(row => (row as { localSharedStyle?: { do_objectID?: string } })?.localSharedStyle?.do_objectID === styleId)) {
      return true
    }
  }
  return false
}

const fieldLabels: Record<SharedStyleField, [zh: string, en: string]> = {
  fills: ['填充样式', 'Fill styles'],
  strokes: ['描边样式', 'Stroke styles'],
  textStyle: ['文本样式', 'Text styles'],
  effects: ['效果样式', 'Effect styles'],
  layoutGrids: ['布局网格样式', 'Grid styles'],
}

function FourDotIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="5" cy="5" r="1.45" />
      <circle cx="11" cy="5" r="1.45" />
      <circle cx="5" cy="11" r="1.45" />
      <circle cx="11" cy="11" r="1.45" />
    </svg>
  )
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function strokePaletteBindings(current: DesignNode) {
  if (!current.bindings) return undefined
  const out: Record<string, string> = {}
  for (const [path, id] of Object.entries(current.bindings)) {
    if (!path.startsWith('strokes.')) continue
    const parts = path.split('.')
    if (parts.length < 4 || parts[2] !== 'paint') continue
    out[`fills.${parts[1]}.${parts.slice(3).join('.')}`] = id
  }
  return Object.keys(out).length ? out : undefined
}

function layoutGridBindings(current: DesignNode) {
  if (!current.bindings) return undefined
  const out: Record<string, string> = {}
  for (const [path, id] of Object.entries(current.bindings)) {
    if (path.startsWith('layoutGrids.')) out[path] = id
  }
  return Object.keys(out).length ? out : undefined
}

function captureStyleRecord(field: SharedStyleField, current: DesignNode, name: string): StyleRecord {
  if (field === 'strokes') {
    const bindings = strokePaletteBindings(current)
    const withBindings = bindings ? { bindings } : {}
    return {
      name,
      kind: 'paint',
      value: jsonClone(current.strokes.map(item => item.paint)),
      ...withBindings,
    }
  }
  const bindings = captureNodeStyleBindings(field, current)
  const withBindings = bindings ? { bindings } : {}
  if (field === 'fills') return { name, kind: 'paint', value: jsonClone(current.fills), ...withBindings }
  if (field === 'textStyle') {
    const {
      align: _align,
      verticalAlign: _verticalAlign,
      wrap: _wrap,
      wrapStyle: _wrapStyle,
      truncation: _truncation,
      maxLines: _maxLines,
      lineBoxBaseline: _lineBoxBaseline,
      writingMode: _writingMode,
      direction: _direction,
      ...typography
    } = current.textStyle || defaultTextStyle()
    return {
      name,
      kind: 'text',
      ...withBindings,
      value: jsonClone({ ...typography, wrap: false, includeAlignment: false, fontSize: current.fontSize }),
    }
  }
  if (field === 'layoutGrids') {
    const grids = current.layoutGrids ?? (current.layoutGrid ? [current.layoutGrid] : [])
    return { name, kind: 'grid', value: jsonClone(grids), ...withBindings }
  }
  return { name, kind: 'effect', value: jsonClone(current.effects), ...withBindings }
}

export function detachSharedStyleField(editor: Editor, nodeId: string, field: SharedStyleField) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  if (!commitPendingEdits(editor)) return
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const scope = createProtectedNodeScope(doc, parents)
  if (isProtectedPage(doc, editor.state.page) || isEffectivelyLocked(doc, nodeId, parents) ||
      protectedNodeReason(doc, nodeId, scope) !== null) return
  editor.change('解除共享样式', draft => {
    if (isProtectedPage(draft, editor.state.page)) return
    const draftParents = allParents(draft)
    const draftScope = createProtectedNodeScope(draft, draftParents)
    if (isEffectivelyLocked(draft, nodeId, draftParents) || protectedNodeReason(draft, nodeId, draftScope) !== null) return
    const target = draft.nodes[nodeId]
    if (target) detachSharedStyleFieldInDraft(target, field, draft)
  })
}

export function FigmaLinkedStyleBadge({ editor, node, field, onOpen }: {
  editor: Editor
  node: DesignNode
  field: SharedStyleField
  onOpen?: () => void
}) {
  const { locale } = usePropertyText()
  const editorReadOnly = useEditorReadOnly(editor)
  const editorInteractionActive = useEditorInteractionActive(editor)
  const subscribeBusy = useCallback(
    (listener: () => void) => (typeof editor.subscribe === 'function' ? editor.subscribe(listener) : () => {}),
    [editor],
  )
  const editorBusy = useSyncExternalStore(
    subscribeBusy,
    () => Boolean(editor.state?.busy),
    () => Boolean(editor.state?.busy),
  )
  const en = locale === 'en'
  const doc = editor.state.doc
  const linkedId = node.styleRefs?.[field]
  const linkedStyle = linkedId ? doc.designSystem?.styles[linkedId] : undefined
  if (!linkedStyle) return null
  const parents = editor.parentMap()
  const scope = createProtectedNodeScope(doc, parents)
  const locked = editorReadOnly || editor.readOnly || isProtectedPage(doc, editor.state.page) ||
    protectedNodeReason(doc, node.id, scope) !== null ||
    isEffectivelyLocked(doc, node.id, parents) || editorBusy || editor.state.busy || editorInteractionActive || editor.interactionActive
  const [zhTitle, enTitle] = fieldLabels[field]
  return (
    <div className="figma-shared-style-pill" data-testid={`linked-style-${field}`} title={linkedStyle.name}>
      <FourDotIcon />
      {onOpen ? <span className="figma-shared-style-name" role="button" tabIndex={locked ? -1 : 0}
        aria-disabled={locked || undefined}
        aria-label={en ? `Change ${enTitle.toLowerCase()}` : `更换${zhTitle}`}
        title={en ? 'Change style' : '更换样式'} onClick={locked ? undefined : onOpen}
        onKeyDown={event => {
          if (locked || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault(); event.stopPropagation(); onOpen()
        }}>{linkedStyle.name}</span> : <span>{linkedStyle.name}</span>}
      <button
        type="button"
        aria-label={en ? `Detach ${enTitle.toLowerCase()}` : `解除${zhTitle}`}
        title={en ? 'Detach style' : '解除样式'}
        disabled={locked}
        onClick={() => { if (!locked) detachSharedStyleField(editor, node.id, field) }}
      >
        <Unlink2 size={11} aria-hidden="true" />
      </button>
    </div>
  )
}

export function FigmaSharedStylePicker({ editor, node: providedNode, nodes, field, inlineBadge = false, showBadge = true }: {
  editor: Editor
  node?: DesignNode
  nodes?: DesignNode[]
  field: SharedStyleField
  inlineBadge?: boolean
  showBadge?: boolean
}) {
  const { locale } = usePropertyText()
  const editorReadOnly = useEditorReadOnly(editor)
  const editorInteractionActive = useEditorInteractionActive(editor)
  const subscribeBusy = useCallback(
    (listener: () => void) => (typeof editor.subscribe === 'function' ? editor.subscribe(listener) : () => {}),
    [editor],
  )
  const editorBusy = useSyncExternalStore(
    subscribeBusy,
    () => Boolean(editor.state?.busy),
    () => Boolean(editor.state?.busy),
  )
  const en = locale === 'en'
  const targets = nodes ?? (providedNode ? [providedNode] : [])
  const node = targets[0]
  const controlRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const composingRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [newName, setNewName] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [editingVarsId, setEditingVarsId] = useState<string | null>(null)
  const [pos, setPos] = useState({ left: 8, top: 8 })
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const protectedScope = createProtectedNodeScope(doc, parents)
  const pageProtected = isProtectedPage(doc, editor.state.page)
  const isReadOnly = editorReadOnly || editor.readOnly
  const isBusy = editorBusy || editor.state.busy
  const isInteracting = editorInteractionActive || editor.interactionActive
  const styleMutationBlocked = isReadOnly || pageProtected || isBusy || isInteracting
  const targetBlocked = (target: DesignNode) =>
    isEffectivelyLocked(doc, target.id, parents) || protectedNodeReason(doc, target.id, protectedScope) !== null
  const blocked = isReadOnly || pageProtected || targets.some(targetBlocked)
  const controlDisabled = isBusy || isInteracting || blocked
  const styles = doc.designSystem?.styles ?? {}
  const variables = doc.designSystem?.variables ?? {}
  const collections = doc.designSystem?.collections ?? {}
  const firstLinked = node?.styleRefs?.[field]
  const linkedId = firstLinked && targets.every(target => target.styleRefs?.[field] === firstLinked)
    ? firstLinked : undefined
  const linkedStyle = linkedId ? styles[linkedId] : undefined
  const anyLinked = targets.some(target => !!target.styleRefs?.[field])
  const mixedLinked = !linkedStyle && anyLinked
  const [zhTitle, enTitle] = fieldLabels[field]
  const label = en ? enTitle : zhTitle

  const canCreateFromNode = !!node && (field === 'textStyle'
    ? node.kind === 'text'
    : field === 'fills'
      ? node.fills.length > 0
      : field === 'strokes'
        ? node.strokes.length > 0
        : field === 'layoutGrids'
          ? (node.layoutGrids?.length ?? 0) > 0 || !!node.layoutGrid
          : node.effects.length > 0)

  const compatible = Object.entries(styles).filter(([, style]) =>
    compatibleStyle(field, style) && style.name.toLowerCase().includes(search.trim().toLowerCase()),
  )

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const scale = bodyPortalScale()
      const anchor = triggerRef.current?.getBoundingClientRect()
      const panel = popoverRef.current
      const panelRect = panel?.getBoundingClientRect()
      const w = (panel?.offsetWidth || panelRect?.width || 256) * scale
      const h = (panel?.offsetHeight || panelRect?.height || 240) * scale
      const dockLeft = inspectorDockLeft(anchor?.left ?? 8, window.innerWidth)
      const preferredLeft = dockLeft === undefined ? (anchor?.right ?? 240) - w : dockLeft - 8 - w
      const left = Math.max(8, Math.min(preferredLeft, window.innerWidth - w - 8))
      const below = (anchor?.bottom ?? 40) + 6
      const top = below + h <= window.innerHeight - 8 ? below : Math.max(8, (anchor?.top ?? 40) - h - 6)
      setPos({ left, top })
    }
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && popoverRef.current?.contains(target)) return
      place()
    }
    place()
    window.addEventListener('resize', place)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [open, compatible.length, renamingId])

  useEffect(() => {
    if (!open) {
      editor.clearTransientPreview()
      return
    }
    searchRef.current?.focus({ preventScroll: true })
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && !popoverRef.current?.contains(target) && !controlRef.current?.contains(target)) {
        editor.clearTransientPreview()
        setOpen(false)
        setRenamingId(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || composingRef.current) return
      if (document.querySelector('[aria-modal="true"]')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (renamingId) {
          setRenamingId(null)
          return
        }
        editor.clearTransientPreview()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [editor, open, renamingId])

  useEffect(() => {
    if (controlDisabled && open) {
      editor.clearTransientPreview()
      setOpen(false)
      setRenamingId(null)
    }
  }, [controlDisabled, open, editor])

  useEffect(() => () => { editor.clearTransientPreview() }, [editor])

  const targetIds = blocked ? [] : targets.filter(target => !targetBlocked(target)).map(target => target.id)

  const previewStyle = (styleId: string | null) => {
    if (!styleId || controlDisabled || !targetIds.length) {
      editor.clearTransientPreview()
      return
    }
    editor.setTransientPreview(draft => {
      if (isProtectedPage(draft, editor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (targetIds.some(id => isEffectivelyLocked(draft, id, draftParents) || protectedNodeReason(draft, id, draftScope) !== null)) return
      for (const id of targetIds) applySharedStyleInDraft(draft, id, field, styleId)
    })
  }

  const applyStyle = (styleId: string) => {
    editor.clearTransientPreview()
    if (controlDisabled || editor.readOnly || editor.state.busy || editor.interactionActive || !targetIds.length) return
    if (!commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    editor.change('应用共享样式', draft => {
      if (isProtectedPage(draft, editor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (targetIds.some(id => isEffectivelyLocked(draft, id, draftParents) || protectedNodeReason(draft, id, draftScope) !== null)) return
      for (const id of targetIds) applySharedStyleInDraft(draft, id, field, styleId)
    })
    setOpen(false)
  }

  const detachStyle = () => {
    if (controlDisabled || editor.readOnly || editor.state.busy || editor.interactionActive || !targetIds.length) return
    if (!commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    editor.change('解除共享样式', draft => {
      if (isProtectedPage(draft, editor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (targetIds.some(id => isEffectivelyLocked(draft, id, draftParents) || protectedNodeReason(draft, id, draftScope) !== null)) return
      for (const id of targetIds) {
        const target = draft.nodes[id]
        if (target) detachSharedStyleFieldInDraft(target, field, draft)
      }
    })
    setOpen(false)
  }

  const commitRename = (styleId: string) => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive || pageProtected || isReadOnlyExternalStyle(editor.state.doc, styleId)) {
      setRenamingId(null)
      return
    }
    const trimmed = renameDraft.trim()
    if (!trimmed || trimmed.length > 512 || hasControlCharacters(trimmed)) return
    if (!commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) {
      setRenamingId(null)
      return
    }
    editor.change('重命名共享样式', draft => {
      const target = draft.designSystem?.styles[styleId]
      if (target) target.name = trimmed
    })
    setRenamingId(null)
  }

  const updateFromSelection = (styleId: string) => {
    if (controlDisabled || editor.readOnly || editor.state.busy || editor.interactionActive || isReadOnlyExternalStyle(editor.state.doc, styleId) || !canCreateFromNode || !node) return
    if (!commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    editor.clearTransientPreview()
    const current = (editor.authoredDocument ?? editor.state.doc).nodes[node.id]
    if (!current) return
    editor.change('更新共享样式', draft => {
      const existing = draft.designSystem?.styles[styleId]
      if (!existing) return
      const next = captureStyleRecord(field, current, existing.name)
      // Field-scoped update: only this field's palette (and its bindings) is
      // replaced; unrelated carried strokes/effects stay untouched.
      if (field === 'strokes' && existing.kind === 'paint' && existing.strokes?.length) {
        existing.strokes = jsonClone(current.strokes)
        const strokeBindings = captureNodeStyleBindings('strokes', current)
        const kept: Record<string, string> = {}
        for (const [path, varId] of Object.entries(existing.bindings ?? {})) {
          if (!path.startsWith('strokes.')) kept[path] = varId
        }
        const merged = { ...kept, ...(strokeBindings ?? {}) }
        if (Object.keys(merged).length) existing.bindings = merged
        else delete existing.bindings
        return
      }
      existing.value = next.value
      if (field === 'fills' || field === 'strokes') {
        const kept: Record<string, string> = {}
        for (const [path, varId] of Object.entries(existing.bindings ?? {})) {
          if (!path.startsWith('fills.')) kept[path] = varId
        }
        const merged = { ...kept, ...(next.bindings ?? {}) }
        if (Object.keys(merged).length) existing.bindings = merged
        else delete existing.bindings
      } else if (next.bindings) {
        existing.bindings = next.bindings
      } else {
        delete existing.bindings
      }
    })
  }

  const deleteStyle = (styleId: string) => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive || pageProtected || isReadOnlyExternalStyle(editor.state.doc, styleId)) return
    if (!commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    editor.change('删除共享样式', draft => { deleteSharedStyleInDraft(draft, styleId) })
    if (renamingId === styleId) setRenamingId(null)
  }

  const createAndLink = () => {
    if (controlDisabled || editor.readOnly || editor.state.busy || editor.interactionActive || !node || !targetIds.length) return
    const rawTrimmed = newName.trim()
    if (rawTrimmed && hasControlCharacters(rawTrimmed)) return
    const trimmed = rawTrimmed || `${node.name || 'Style'} ${en ? enTitle.replace(/s$/, '') : zhTitle}`
    if (!canCreateFromNode || trimmed.length > 512 || hasControlCharacters(trimmed)) return
    if (!commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    editor.clearTransientPreview()
    const current = (editor.authoredDocument ?? editor.state.doc).nodes[node.id]
    if (!current) return
    const styleId = uid()
    const style = captureStyleRecord(field, current, trimmed)
    editor.change('创建并应用共享样式', draft => {
      if (isProtectedPage(draft, editor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (targetIds.some(id => isEffectivelyLocked(draft, id, draftParents) || protectedNodeReason(draft, id, draftScope) !== null)) return
      const sys = (draft.designSystem ??= emptySystem())
      sys.styles[styleId] = style
      draft.schemaVersion = Math.max(field === 'strokes' || field === 'layoutGrids' ? 12 : 4, draft.schemaVersion) as DesignDocument['schemaVersion']
      // Move captured bindings onto the shared style so future mode or style
      // edits drive this layer, and clear conflicting literal overrides.
      // When the kernel does not permit style-level bindings on a grid style,
      // retain the node's layoutGrids.* bindings so creating a grid style
      // never silently drops live variable links.
      const sourceGridBindings = field === 'layoutGrids' && !style.bindings ? layoutGridBindings(current) : undefined
      for (const id of targetIds) {
        const preserved = field === 'layoutGrids' && !style.bindings
          ? (draft.nodes[id] ? layoutGridBindings(draft.nodes[id]) : undefined) ?? sourceGridBindings
          : undefined
        applySharedStyleInDraft(draft, id, field, styleId)
        if (preserved && draft.nodes[id]) {
          draft.nodes[id].bindings = { ...preserved, ...(draft.nodes[id].bindings ?? {}) }
          const updated = draft.nodes[id]
          const ownerId = updated.instanceOrigin?.owner ?? (updated.instance && !updated.instanceOrigin ? updated.id : undefined)
          const owner = ownerId ? draft.nodes[ownerId] : undefined
          if (owner?.instance) {
            const key = updated.instanceOrigin?.key ?? '$root'
            const existing = owner.instance.overrides[key]
            const existingBindings = existing && typeof existing === 'object' && existing.bindings &&
              typeof existing.bindings === 'object' && !Array.isArray(existing.bindings)
              ? existing.bindings as Record<string, string>
              : {}
            owner.instance = {
              ...owner.instance,
              overrides: {
                ...owner.instance.overrides,
                [key]: {
                  ...(existing && typeof existing === 'object' ? existing : {}),
                  bindings: { ...preserved, ...existingBindings },
                } as (typeof owner.instance.overrides)[string],
              },
            }
          }
        }
      }
    })
    setNewName('')
    setOpen(false)
  }

  const bindStyleVariable = (styleId: string, path: string, varId: string) => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive || pageProtected || isReadOnlyExternalStyle(editor.state.doc, styleId)) return
    if (!commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    editor.change('绑定样式变量', draft => {
      const targetStyle = draft.designSystem?.styles[styleId]
      if (!targetStyle) return
      if (!varId) {
        if (targetStyle.bindings) {
          delete targetStyle.bindings[path]
          if (!Object.keys(targetStyle.bindings).length) delete targetStyle.bindings
        }
      } else {
        targetStyle.bindings = { ...targetStyle.bindings, [path]: varId }
      }
    })
  }

  if (!node) return null
  return (
    <span ref={controlRef} className="figma-shared-style-control">
      {showBadge && (inlineBadge || linkedStyle) && node && linkedStyle &&
        (targets.length === 1
          ? <FigmaLinkedStyleBadge editor={editor} node={node} field={field} onOpen={() => { if (!controlDisabled) setOpen(value => !value) }} />
          : <div className="figma-shared-style-pill" data-testid={`linked-style-${field}`} title={linkedStyle.name}>
              <FourDotIcon />
              <span className="figma-shared-style-name" role="button" tabIndex={controlDisabled ? -1 : 0} aria-disabled={controlDisabled || undefined}
                title={en ? 'Change style' : '更换样式'}
                onClick={controlDisabled ? undefined : () => setOpen(value => !value)}
                onKeyDown={event => {
                  if (controlDisabled || event.nativeEvent.isComposing || event.keyCode === 229) return
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  event.stopPropagation()
                  setOpen(value => !value)
                }}>{linkedStyle.name}</span>
              <button type="button" aria-label={en ? `Detach ${enTitle.toLowerCase()}` : `解除${zhTitle}`} title={en ? 'Detach style' : '解除样式'}
                disabled={controlDisabled} onClick={() => { if (!controlDisabled) detachStyle() }}>
                <Unlink2 size={11} aria-hidden="true" />
              </button>
            </div>)}
      {showBadge && mixedLinked && (
        <div className="figma-shared-style-pill figma-shared-style-mixed" data-testid={`linked-style-mixed-${field}`}>
          <FourDotIcon />
          <span>{en ? 'Mixed' : '混合'}</span>
          <button type="button" aria-label={en ? `Detach ${enTitle.toLowerCase()}` : `解除${zhTitle}`} title={en ? 'Detach style' : '解除样式'}
            disabled={controlDisabled} onClick={() => { if (!controlDisabled) detachStyle() }}>
            <Unlink2 size={11} aria-hidden="true" />
          </button>
        </div>
      )}
      <button
        ref={triggerRef}
        type="button"
        className="figma-shared-style-trigger"
        data-testid={`shared-style-trigger-${field}`}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={controlDisabled}
        onClick={() => { if (!controlDisabled) setOpen(value => !value) }}
      >
        <FourDotIcon />
      </button>
      {open && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={label}
          className="figma-shared-style-popover"
          data-ui-mode="figma"
          style={pos}
          onKeyDown={event => event.stopPropagation()}
        >
          <input
            ref={searchRef}
            aria-label={en ? `Search ${enTitle.toLowerCase()}` : `搜索${zhTitle}`}
            placeholder={en ? 'Search styles…' : '搜索样式…'}
            value={search}
            onChange={event => setSearch(event.currentTarget.value)}
          />
          <div className="figma-shared-style-list" role="listbox" aria-label={label}
            onMouseLeave={() => previewStyle(null)}>
            {(() => {
              const grouped = new Map<string, [string, StyleRecord][]>()
              for (const entry of compatible) {
                const slash = entry[1].name.lastIndexOf('/')
                const folder = slash > 0 ? entry[1].name.slice(0, slash).trim() : ''
                const bucket = grouped.get(folder) ?? []
                bucket.push(entry)
                grouped.set(folder, bucket)
              }
              return [...grouped.entries()].map(([folder, entries]) => (
                <div key={folder || '__root__'} className="figma-shared-style-folder" data-style-folder={folder || undefined}>
                  {folder && <div className="figma-shared-style-folder-header" style={{ fontSize: 10, fontWeight: 600, opacity: 0.7, padding: '4px 6px 2px' }}>{folder}</div>}
                  {entries.map(([id, style]) => {
              const swatch = styleSwatchColor(field, style, doc)
              const isRenaming = renamingId === id
              const slots = styleBindableSlots(style)
              const hasBoundVars = !!style.bindings && Object.keys(style.bindings).length > 0
              const readOnlyStyle = isReadOnly || isReadOnlyExternalStyle(doc, id)
              const styleActionDisabled = readOnlyStyle || styleMutationBlocked
              const editingVars = !readOnlyStyle && editingVarsId === id
              const shortLabel = folder ? style.name.slice(style.name.lastIndexOf('/') + 1).trim() : style.name
              return (
                <div key={id} className="figma-shared-style-row" data-style-id={id}>
                  {isRenaming && !readOnlyStyle ? (
                    <div className="figma-shared-style-rename">
                      <input
                        aria-label={en ? 'Rename style' : '重命名样式'}
                        value={renameDraft}
                        disabled={styleActionDisabled}
                        maxLength={512}
                        autoFocus
                        onCompositionStart={() => { composingRef.current = true }}
                        onCompositionEnd={() => { composingRef.current = false }}
                        onChange={event => setRenameDraft(event.currentTarget.value)}
                        onKeyDown={event => {
                          if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            commitRename(id)
                          } else if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            setRenamingId(null)
                          }
                        }}
                      />
                      <button type="button" aria-label={en ? 'Save style name' : '保存样式名称'} disabled={styleActionDisabled} onClick={() => commitRename(id)}>
                        <Check size={12} aria-hidden="true" />
                      </button>
                      <button type="button" aria-label={en ? 'Cancel rename' : '取消重命名'} onClick={() => setRenamingId(null)}>
                        <X size={12} aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        role="option"
                        className="figma-shared-style-option"
                        aria-selected={linkedId === id}
                        disabled={controlDisabled}
                        onMouseEnter={() => previewStyle(id)}
                        onFocus={() => previewStyle(id)}
                        onBlur={() => previewStyle(null)}
                        onClick={() => applyStyle(id)}
                      >
                        {swatch ? <span className="figma-shared-style-swatch" style={{ background: swatch }} aria-hidden="true" /> : <FourDotIcon />}
                        <span title={style.name}>{shortLabel}</span>
                        {hasBoundVars && <Link2 size={10} className="figma-shared-style-var-indicator" aria-hidden="true" />}
                      </button>
                      {!readOnlyStyle && <div className="figma-shared-style-row-actions">
                        {style.kind === 'paint' && Array.isArray(style.value) && style.value[0]?.kind === 'solid' && typeof style.value[0].color === 'string' && (
                          <PendingEditContext.Provider value={editor}>
                            <ColorSwatchPicker
                              className="figma-shared-style-color-edit"
                              label={en ? `Edit ${style.name} color` : `编辑 ${style.name} 颜色`}
                              value={style.value[0].color}
                              disabled={styleActionDisabled}
                              onChange={nextColor => {
                                if (editor.readOnly || editor.state.busy || editor.interactionActive || pageProtected || isReadOnlyExternalStyle(editor.state.doc, id)) return
                                editor.clearTransientPreview()
                                editor.change('编辑共享颜色样式', draft => {
                                  const targetStyle = draft.designSystem?.styles[id]
                                  if (targetStyle?.kind === 'paint' && Array.isArray(targetStyle.value) && targetStyle.value[0]) {
                                    targetStyle.value[0].color = nextColor
                                    if (targetStyle.bindings && Object.hasOwn(targetStyle.bindings, 'fills.0.color')) {
                                      delete targetStyle.bindings['fills.0.color']
                                      if (!Object.keys(targetStyle.bindings).length) delete targetStyle.bindings
                                    }
                                  }
                                })
                              }}
                            />
                          </PendingEditContext.Provider>
                        )}
                        {slots.length > 0 && Object.keys(variables).length > 0 && (
                          <button
                            type="button"
                            data-testid={`shared-style-vars-${id}`}
                            aria-label={en ? `Bind variables on ${style.name}` : `编辑 ${style.name} 变量绑定`}
                            aria-expanded={editingVars}
                            title={en ? 'Bind variables' : '绑定变量'}
                            disabled={styleActionDisabled}
                            onClick={() => setEditingVarsId(cur => cur === id ? null : id)}
                          >
                            <Link2 size={11} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid={`shared-style-rename-${id}`}
                          aria-label={en ? `Rename ${style.name}` : `重命名 ${style.name}`}
                          title={en ? 'Rename style' : '重命名样式'}
                          disabled={styleActionDisabled}
                          onClick={() => { setRenamingId(id); setRenameDraft(style.name) }}
                        >
                          <Pencil size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          data-testid={`shared-style-update-${id}`}
                          aria-label={en ? `Update ${style.name} from selection` : `用所选更新 ${style.name}`}
                          title={en ? 'Update from selection' : '用当前图层更新样式'}
                          disabled={styleActionDisabled || controlDisabled || !canCreateFromNode}
                          onClick={() => updateFromSelection(id)}
                        >
                          <RefreshCw size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          data-testid={`shared-style-delete-${id}`}
                          aria-label={en ? `Delete ${style.name}` : `删除 ${style.name}`}
                          title={en ? 'Delete style' : '删除样式'}
                          disabled={styleActionDisabled}
                          onClick={() => deleteStyle(id)}
                        >
                          <Trash2 size={11} aria-hidden="true" />
                        </button>
                      </div>}
                      {editingVars && slots.length > 0 && (
                        <div className="figma-shared-style-variables" data-testid={`shared-style-var-editor-${id}`}>
                          {slots.map(slot => {
                            const matchingVars = Object.entries(variables).filter(([, v]) => variableVisibleForBinding(v, slot.path))
                            const bound = style.bindings?.[slot.path] ?? ''
                            return (
                              <label key={slot.path} className="labeled-select">
                                <span>{en ? slot.labelEn : slot.labelZh}</span>
                                <AppSelect
                                  ariaLabel={en ? `${style.name} ${slot.labelEn} variable` : `${style.name} ${slot.labelZh}变量`}
                                  value={bound}
                                  disabled={styleActionDisabled}
                                  minMenuWidth={180}
                                  options={[
                                    { value: '', label: en ? 'Static value' : '静态值' },
                                    ...matchingVars.map(([vid, v]) => {
                                      const colName = collections[v.collection]?.name
                                      return { value: vid, label: colName ? `${colName} / ${v.name}` : v.name }
                                    }),
                                  ]}
                                  onChange={next => bindStyleVariable(id, slot.path, next)}
                                />
                              </label>
                            )
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )
                  })}
                </div>
              ))
            })()}
            {!compatible.length && (
              <span className="muted">{en ? 'No matching shared styles' : '暂无匹配的共享样式'}</span>
            )}
          </div>
          {anyLinked && (
            <button type="button" className="text-button" disabled={controlDisabled} onClick={detachStyle}>
              {en ? 'Detach style' : '解除共享样式'}
            </button>
          )}
          <div className="figma-shared-style-create">
            <input
              aria-label={en ? 'New style name' : '新样式名称'}
              placeholder={canCreateFromNode ? (en ? 'New style name…' : '新建共享样式名称…') : (en ? 'Add property first' : '请先添加对应属性')}
              value={newName}
              disabled={controlDisabled || !canCreateFromNode}
              maxLength={512}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onKeyDown={event => {
                if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  createAndLink()
                }
              }}
              onChange={event => setNewName(event.currentTarget.value)}
            />
            <button type="button" data-testid="shared-style-create-btn" disabled={controlDisabled || !canCreateFromNode} onClick={createAndLink}>
              {en ? 'Create' : '创建'}
            </button>
          </div>
        </div>,
        document.body,
      )}
    </span>
  )
}

export function FigmaMultiSharedStylePicker({ editor, nodes, field, inlineBadge = false, showBadge = true }: {
  editor: Editor
  nodes: DesignNode[]
  field: SharedStyleField
  inlineBadge?: boolean
  showBadge?: boolean
}) {
  return <FigmaSharedStylePicker editor={editor} nodes={nodes} field={field} inlineBadge={inlineBadge} showBadge={showBadge} />
}
