import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Unlink2 } from 'lucide-react'
import type { Editor } from './engine'
import { emptySystem } from './design-system'
import { defaultTextStyle, uid, type DesignDocument, type DesignNode } from './model'
import { usePropertyText } from './property-interface-messages'

export type SharedStyleField = 'fills' | 'strokes' | 'textStyle' | 'effects'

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
  return style.kind === 'effect'
}

function styleSwatchColor(field: SharedStyleField, style: StyleRecord): string | undefined {
  if (field === 'fills' && Array.isArray(style.value)) {
    const first = style.value[0] as { color?: string } | undefined
    return typeof first?.color === 'string' ? first.color : '#0d99ff'
  }
  if (field === 'strokes' && style.strokes?.length) {
    return style.strokes[0].paint.color || '#0d99ff'
  }
  return undefined
}

const fieldLabels: Record<SharedStyleField, [zh: string, en: string]> = {
  fills: ['填充样式', 'Fill styles'],
  strokes: ['描边样式', 'Stroke styles'],
  textStyle: ['文本样式', 'Text styles'],
  effects: ['效果样式', 'Effect styles'],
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
  const [pos, setPos] = useState({ left: 8, top: 8 })
  const doc = editor.state.doc
  const styles = doc.designSystem?.styles ?? {}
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
        : node.effects.length > 0

  const compatible = Object.entries(styles).filter(([, style]) =>
    compatibleStyle(field, style) && style.name.toLowerCase().includes(search.trim().toLowerCase()),
  )

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const anchor = triggerRef.current?.getBoundingClientRect()
      const panel = popoverRef.current?.getBoundingClientRect()
      const w = panel?.width || 236
      const h = panel?.height || 220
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
  }, [open, compatible.length])

  useEffect(() => {
    if (!open) return
    searchRef.current?.focus({ preventScroll: true })
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && !popoverRef.current?.contains(target) && !controlRef.current?.contains(target)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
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
  }, [open])

  const applyStyle = (styleId: string) => {
    editor.change('应用共享样式', draft => {
      const target = draft.nodes[node.id]
      const style = draft.designSystem?.styles[styleId]
      if (!target || !style || !compatibleStyle(field, style)) return
      if (field === 'textStyle' && target.kind !== 'text') return
      target.styleRefs = { ...target.styleRefs, [field]: styleId }
      if (field === 'fills') delete target.sketchLayerStyleOverridden
    })
    setOpen(false)
  }

  const detachStyle = () => {
    detachSharedStyleField(editor, node.id, field)
    setOpen(false)
  }

  const createAndLink = () => {
    const trimmed = newName.trim() || `${node.name || 'Style'} ${en ? enTitle.replace(/s$/, '') : zhTitle}`
    if (!canCreateFromNode || trimmed.length > 512) return
    const current = editor.state.doc.nodes[node.id]
    if (!current) return
    const styleId = uid()
    const style: StyleRecord = field === 'fills'
      ? { name: trimmed, kind: 'paint', value: jsonClone(current.fills) }
      : field === 'strokes'
        ? { name: trimmed, kind: 'paint', value: [], strokes: jsonClone(current.strokes) }
        : field === 'textStyle'
          ? { name: trimmed, kind: 'text', value: jsonClone({ ...(current.textStyle || defaultTextStyle()), fontSize: current.fontSize }) }
          : { name: trimmed, kind: 'effect', value: jsonClone(current.effects) }
    editor.change('创建并应用共享样式', draft => {
      const target = draft.nodes[node.id]
      if (!target) return
      const sys = (draft.designSystem ??= emptySystem())
      sys.styles[styleId] = style
      draft.schemaVersion = Math.max(field === 'strokes' ? 12 : 4, draft.schemaVersion) as DesignDocument['schemaVersion']
      target.styleRefs = { ...target.styleRefs, [field]: styleId }
      if (field === 'fills') delete target.sketchLayerStyleOverridden
    })
    setNewName('')
    setOpen(false)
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
          <div className="figma-shared-style-list" role="listbox" aria-label={label}>
            {compatible.map(([id, style]) => {
              const swatch = styleSwatchColor(field, style)
              return (
                <button
                  key={id}
                  type="button"
                  role="option"
                  className="figma-shared-style-option"
                  aria-selected={linkedId === id}
                  onClick={() => applyStyle(id)}
                >
                  {swatch ? <span className="figma-shared-style-swatch" style={{ background: swatch }} aria-hidden="true" /> : <FourDotIcon />}
                  <span>{style.name}</span>
                </button>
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
