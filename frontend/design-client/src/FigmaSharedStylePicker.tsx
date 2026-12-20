import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Link2, Pencil, RefreshCw, Trash2, Unlink2, X } from 'lucide-react'
import type { Editor } from './engine'
import {
  captureNodeStyleBindings,
  emptySystem,
  resolveStylePreviewColor,
  styleBindableSlots,
} from './design-system'
import { defaultTextStyle, uid, type DesignDocument, type DesignNode } from './model'
import { usePropertyText } from './property-interface-messages'

export type SharedStyleField = 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids'

type StyleRecord = NonNullable<DesignDocument['designSystem']>['styles'][string]

function compatibleStyle(field: SharedStyleField, style: StyleRecord): boolean {
  if (field === 'fills') {
    return style.kind === 'paint' && (Array.isArray(style.value) && style.value.length > 0 || !style.strokes?.length)
  }
  if (field === 'strokes') {
    // Figma paint styles carry one palette and can be applied to either a fill
    // or a border. A Sketch layer style may additionally carry full strokes.
    return style.kind === 'paint' &&
      ((style.strokes?.length ?? 0) > 0 || (Array.isArray(style.value) && style.value.length > 0))
  }
  if (field === 'textStyle') return style.kind === 'text'
  if (field === 'layoutGrids') return style.kind === 'grid'
  return style.kind === 'effect'
}

function styleSwatchColor(field: SharedStyleField, style: StyleRecord, doc?: DesignDocument): string | undefined {
  return resolveStylePreviewColor(doc?.designSystem, style, field)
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

/** Drop one resolved style reference inside an existing draft edit. Local
 * edits made while a Figma style is linked must detach that field in the same
 * undo step; otherwise the kernel re-applies the style and the edit appears to
 * bounce back after commit (#2622). */
export function detachSharedStyleFieldInDraft(target: DesignNode, field: SharedStyleField) {
  if (!target.styleRefs?.[field]) return false
  delete target.styleRefs[field]
  if (field === 'fills') delete target.sketchLayerStyleOverridden
  if (!Object.keys(target.styleRefs).length) delete target.styleRefs
  return true
}

function clearStyleRefs(refs: Record<string, string>, styleId: string): string[] {
  const removed: string[] = []
  for (const [refField, refId] of Object.entries(refs)) {
    if (refId !== styleId) continue
    delete refs[refField]
    removed.push(refField)
  }
  return removed
}

function captureStyleRecord(field: SharedStyleField, current: DesignNode, name: string): StyleRecord {
  const bindings = captureNodeStyleBindings(field, current)
  const withBindings = bindings ? { bindings } : {}
  if (field === 'fills') return { name, kind: 'paint', value: jsonClone(current.fills), ...withBindings }
  if (field === 'strokes') return { name, kind: 'paint', value: [], strokes: jsonClone(current.strokes), ...withBindings }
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
    return { name, kind: 'grid', value: jsonClone(grids) }
  }
  return { name, kind: 'effect', value: jsonClone(current.effects), ...withBindings }
}

export function detachSharedStyleField(editor: Editor, nodeId: string, field: SharedStyleField) {
  editor.change('解除共享样式', draft => {
    const target = draft.nodes[nodeId]
    if (target) detachSharedStyleFieldInDraft(target, field)
  })
}

export function FigmaLinkedStyleBadge({ editor, node, field, onOpen }: {
  editor: Editor
  node: DesignNode
  field: SharedStyleField
  onOpen?: () => void
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const linkedId = node.styleRefs?.[field]
  const linkedStyle = linkedId ? editor.state.doc.designSystem?.styles[linkedId] : undefined
  if (!linkedStyle) return null
  const [zhTitle, enTitle] = fieldLabels[field]
  return (
    <div className="figma-shared-style-pill" data-testid={`linked-style-${field}`} title={linkedStyle.name}>
      <FourDotIcon />
      {onOpen ? <span className="figma-shared-style-name" role="button" tabIndex={0}
        aria-label={en ? `Change ${enTitle.toLowerCase()}` : `更换${zhTitle}`}
        title={en ? 'Change style' : '更换样式'} onClick={onOpen}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault(); event.stopPropagation(); onOpen()
        }}>{linkedStyle.name}</span> : <span>{linkedStyle.name}</span>}
      <button
        type="button"
        aria-label={en ? `Detach ${enTitle.toLowerCase()}` : `解除${zhTitle}`}
        title={en ? 'Detach style' : '解除样式'}
        onClick={() => detachSharedStyleField(editor, node.id, field)}
      >
        <Unlink2 size={11} aria-hidden="true" />
      </button>
    </div>
  )
}

export function FigmaSharedStylePicker({ editor, node, field, inlineBadge = false }: {
  editor: Editor
  node: DesignNode
  field: SharedStyleField
  inlineBadge?: boolean
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const controlRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [newName, setNewName] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [editingVarsId, setEditingVarsId] = useState<string | null>(null)
  const [pos, setPos] = useState({ left: 8, top: 8 })
  const doc = editor.state.doc
  const styles = doc.designSystem?.styles ?? {}
  const variables = doc.designSystem?.variables ?? {}
  const collections = doc.designSystem?.collections ?? {}
  const linkedId = node.styleRefs?.[field]
  const linkedStyle = linkedId ? styles[linkedId] : undefined
  const [zhTitle, enTitle] = fieldLabels[field]
  const label = en ? enTitle : zhTitle

  const canCreateFromNode = field === 'textStyle'
    ? node.kind === 'text'
    : field === 'fills'
      ? node.fills.length > 0
      : field === 'strokes'
        ? node.strokes.length > 0
        : field === 'layoutGrids'
          ? (node.layoutGrids?.length ?? 0) > 0 || !!node.layoutGrid
          : node.effects.length > 0

  const compatible = Object.entries(styles).filter(([, style]) =>
    compatibleStyle(field, style) && style.name.toLowerCase().includes(search.trim().toLowerCase()),
  )

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const anchor = triggerRef.current?.getBoundingClientRect()
      const panel = popoverRef.current?.getBoundingClientRect()
      const w = panel?.width || 256
      const h = panel?.height || 240
      const left = Math.max(8, Math.min((anchor?.right ?? 240) - w, window.innerWidth - w - 8))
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

  useEffect(() => () => { editor.clearTransientPreview() }, [editor])

  const previewStyle = (styleId: string | null) => {
    if (!styleId) {
      editor.clearTransientPreview()
      return
    }
    editor.setTransientPreview(draft => {
      const target = draft.nodes[node.id]
      const style = draft.designSystem?.styles[styleId]
      if (!target || !style || !compatibleStyle(field, style)) return
      if (field === 'textStyle' && target.kind !== 'text') return
      if (field === 'layoutGrids' && target.kind !== 'frame') return
      target.styleRefs = { ...target.styleRefs, [field]: styleId }
      if (field === 'fills') delete target.sketchLayerStyleOverridden
      if (field === 'layoutGrids') delete target.layoutGrid
    })
  }

  const applyStyle = (styleId: string) => {
    editor.clearTransientPreview()
    editor.change('应用共享样式', draft => {
      const target = draft.nodes[node.id]
      const style = draft.designSystem?.styles[styleId]
      if (!target || !style || !compatibleStyle(field, style)) return
      if (field === 'textStyle' && target.kind !== 'text') return
      if (field === 'layoutGrids' && target.kind !== 'frame') return
      target.styleRefs = { ...target.styleRefs, [field]: styleId }
      if (field === 'fills') delete target.sketchLayerStyleOverridden
      if (field === 'layoutGrids') delete target.layoutGrid
    })
    setOpen(false)
  }

  const detachStyle = () => {
    detachSharedStyleField(editor, node.id, field)
    setOpen(false)
  }

  const commitRename = (styleId: string) => {
    const trimmed = renameDraft.trim()
    if (!trimmed || trimmed.length > 512) return
    editor.change('重命名共享样式', draft => {
      const target = draft.designSystem?.styles[styleId]
      if (target) target.name = trimmed
    })
    setRenamingId(null)
  }

  const updateFromSelection = (styleId: string) => {
    if (!canCreateFromNode) return
    const current = editor.state.doc.nodes[node.id]
    if (!current) return
    editor.change('更新共享样式', draft => {
      const existing = draft.designSystem?.styles[styleId]
      if (!existing) return
      const next = captureStyleRecord(field, current, existing.name)
      existing.value = next.value
      if (field === 'strokes') existing.strokes = next.strokes
      else delete existing.strokes
      delete existing.effects
      const nextBindings = captureNodeStyleBindings(field, current)
      if (nextBindings) existing.bindings = nextBindings
      else delete existing.bindings
    })
  }

  const deleteStyle = (styleId: string) => {
    editor.change('删除共享样式', draft => {
      if (!draft.designSystem?.styles[styleId]) return
      delete draft.designSystem.styles[styleId]
      for (const candidate of Object.values(draft.nodes)) {
        if (candidate.styleRefs) {
          const removed = clearStyleRefs(candidate.styleRefs, styleId)
          if (removed.includes('fills')) delete candidate.sketchLayerStyleOverridden
          if (!Object.keys(candidate.styleRefs).length) delete candidate.styleRefs
        }
        const overrides = candidate.instance?.overrides
        if (!overrides) continue
        for (const [overrideKey, fields] of Object.entries(overrides)) {
          const refs = fields.styleRefs
          if (!refs || typeof refs !== 'object' || Array.isArray(refs)) continue
          clearStyleRefs(refs as Record<string, string>, styleId)
          if (!Object.keys(refs).length) delete fields.styleRefs
          if (!Object.keys(fields).length) delete overrides[overrideKey]
        }
      }
    })
    if (renamingId === styleId) setRenamingId(null)
  }

  const createAndLink = () => {
    const trimmed = newName.trim() || `${node.name || 'Style'} ${en ? enTitle.replace(/s$/, '') : zhTitle}`
    if (!canCreateFromNode || trimmed.length > 512) return
    const current = editor.state.doc.nodes[node.id]
    if (!current) return
    const styleId = uid()
    const style = captureStyleRecord(field, current, trimmed)
    editor.change('创建并应用共享样式', draft => {
      const target = draft.nodes[node.id]
      if (!target) return
      const sys = (draft.designSystem ??= emptySystem())
      sys.styles[styleId] = style
      draft.schemaVersion = Math.max(field === 'strokes' || field === 'layoutGrids' ? 12 : 4, draft.schemaVersion) as DesignDocument['schemaVersion']
      target.styleRefs = { ...target.styleRefs, [field]: styleId }
      if (style.bindings && target.bindings) {
        // Move captured bindings onto the shared style so future mode or style edits drive this layer.
        for (const path of Object.keys(style.bindings)) delete target.bindings[path]
        if (!Object.keys(target.bindings).length) delete target.bindings
      }
      if (field === 'fills') delete target.sketchLayerStyleOverridden
      if (field === 'layoutGrids') delete target.layoutGrid
    })
    setNewName('')
    setOpen(false)
  }

  const bindStyleVariable = (styleId: string, path: string, varId: string) => {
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

  return (
    <span ref={controlRef} className="figma-shared-style-control">
      {(inlineBadge || linkedStyle) &&
        <FigmaLinkedStyleBadge editor={editor} node={node} field={field} onOpen={() => setOpen(value => !value)} />}
      <button
        ref={triggerRef}
        type="button"
        className="figma-shared-style-trigger"
        data-testid={`shared-style-trigger-${field}`}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={editor.state.busy || editor.interactionActive || node.locked}
        onClick={() => setOpen(value => !value)}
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
            {compatible.map(([id, style]) => {
              const swatch = styleSwatchColor(field, style, doc)
              const isRenaming = renamingId === id
              const slots = styleBindableSlots(style)
              const hasBoundVars = !!style.bindings && Object.keys(style.bindings).length > 0
              const editingVars = editingVarsId === id
              return (
                <div key={id} className="figma-shared-style-row" data-style-id={id}>
                  {isRenaming ? (
                    <div className="figma-shared-style-rename">
                      <input
                        aria-label={en ? 'Rename style' : '重命名样式'}
                        value={renameDraft}
                        maxLength={512}
                        autoFocus
                        onChange={event => setRenameDraft(event.currentTarget.value)}
                        onKeyDown={event => {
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
                      <button type="button" aria-label={en ? 'Save style name' : '保存样式名称'} onClick={() => commitRename(id)}>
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
                        onMouseEnter={() => previewStyle(id)}
                        onFocus={() => previewStyle(id)}
                        onBlur={() => previewStyle(null)}
                        onClick={() => applyStyle(id)}
                      >
                        {swatch ? <span className="figma-shared-style-swatch" style={{ background: swatch }} aria-hidden="true" /> : <FourDotIcon />}
                        <span>{style.name}</span>
                        {hasBoundVars && <Link2 size={10} className="figma-shared-style-var-indicator" aria-hidden="true" />}
                      </button>
                      <div className="figma-shared-style-row-actions">
                        {slots.length > 0 && Object.keys(variables).length > 0 && (
                          <button
                            type="button"
                            data-testid={`shared-style-vars-${id}`}
                            aria-label={en ? `Bind variables on ${style.name}` : `编辑 ${style.name} 变量绑定`}
                            aria-expanded={editingVars}
                            title={en ? 'Bind variables' : '绑定变量'}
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
                          onClick={() => { setRenamingId(id); setRenameDraft(style.name) }}
                        >
                          <Pencil size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          data-testid={`shared-style-update-${id}`}
                          aria-label={en ? `Update ${style.name} from selection` : `用所选更新 ${style.name}`}
                          title={en ? 'Update from selection' : '用当前图层更新样式'}
                          disabled={!canCreateFromNode}
                          onClick={() => updateFromSelection(id)}
                        >
                          <RefreshCw size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          data-testid={`shared-style-delete-${id}`}
                          aria-label={en ? `Delete ${style.name}` : `删除 ${style.name}`}
                          title={en ? 'Delete style' : '删除样式'}
                          onClick={() => deleteStyle(id)}
                        >
                          <Trash2 size={11} aria-hidden="true" />
                        </button>
                      </div>
                      {editingVars && slots.length > 0 && (
                        <div className="figma-shared-style-variables" data-testid={`shared-style-var-editor-${id}`}>
                          {slots.map(slot => {
                            const matchingVars = Object.entries(variables).filter(([, v]) => v.kind === slot.kind)
                            const bound = style.bindings?.[slot.path] ?? ''
                            return (
                              <label key={slot.path} className="labeled-select">
                                <span>{en ? slot.labelEn : slot.labelZh}</span>
                                <select
                                  aria-label={en ? `${style.name} ${slot.labelEn} variable` : `${style.name} ${slot.labelZh}变量`}
                                  value={bound}
                                  onChange={event => bindStyleVariable(id, slot.path, event.currentTarget.value)}
                                >
                                  <option value="">{en ? 'Static value' : '静态值'}</option>
                                  {matchingVars.map(([vid, v]) => {
                                    const colName = collections[v.collection]?.name
                                    return (
                                      <option key={vid} value={vid}>
                                        {colName ? `${colName} / ${v.name}` : v.name}
                                      </option>
                                    )
                                  })}
                                </select>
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
            {!compatible.length && (
              <span className="muted">{en ? 'No matching shared styles' : '暂无匹配的共享样式'}</span>
            )}
          </div>
          {linkedStyle && (
            <button type="button" className="text-button" onClick={detachStyle}>
              {en ? 'Detach style' : '解除共享样式'}
            </button>
          )}
          <div className="figma-shared-style-create">
            <input
              aria-label={en ? 'New style name' : '新样式名称'}
              placeholder={canCreateFromNode ? (en ? 'New style name…' : '新建共享样式名称…') : (en ? 'Add property first' : '请先添加对应属性')}
              value={newName}
              disabled={!canCreateFromNode}
              maxLength={512}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  createAndLink()
                }
              }}
              onChange={event => setNewName(event.currentTarget.value)}
            />
            <button type="button" data-testid="shared-style-create-btn" disabled={!canCreateFromNode} onClick={createAndLink}>
              {en ? 'Create' : '创建'}
            </button>
          </div>
        </div>,
        document.body,
      )}
    </span>
  )
}
