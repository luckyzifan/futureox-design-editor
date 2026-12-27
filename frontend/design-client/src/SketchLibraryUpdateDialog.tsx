import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { boundedErrorCode } from './bounded-error'
import type { DesignDocument } from './model'
import { modalKeyDown, primaryBackdropPress, useModalOwnership } from './modal-keyboard'
import { variableValue, type LibraryPackage } from './design-system'
import { SketchAssetPreview } from './SketchAssetPreview'
import {
  buildSketchLibraryUpdatePackage,
  sketchLibraryChanges,
  type SketchLibraryChange,
} from './sketch-library-updates'
import type { Asset } from './sketch-assets'
import type { SketchComponentCategory } from './SketchComponentsView'

function ChangePreview({ doc, change, side }: { doc?: DesignDocument; change: SketchLibraryChange; side: 'before' | 'after' }) {
  const exists = side === 'before' ? change.status !== 'added' : change.status !== 'removed'
  if (!doc || !exists) return <span className="muted">—</span>
  const category = change.category
  let item: Asset | undefined
  if (change.kind === 'component' || change.kind === 'template') {
    const id = side === 'before' ? change.beforeNodeId : change.afterNodeId
    if (id && doc.nodes[id]) item = { id, name: change.name }
  } else if (change.kind === 'style') {
    if (doc.designSystem?.styles[change.id]) item = { id: change.id, name: change.name }
  } else if (change.kind === 'variable') {
    const system = doc.designSystem
    const variable = system?.variables[change.id]
    if (system && variable) {
      if (variable.kind !== 'color') {
        try {
          return <code>{String(variableValue(system, change.id))}</code>
        } catch (error) {
          void error
          return <span className="muted">—</span>
        }
      }
      const sideColor = side === 'before' ? change.beforeColor : change.afterColor
      item = { id: change.id, name: change.name, ...(sideColor ? { color: sideColor } : {}) }
    }
  }
  if (!item) return <span className="muted">—</span>
  return (
    <SketchAssetPreview
      doc={doc}
      item={item}
      category={category as SketchComponentCategory}
      icon={<span aria-hidden="true">{change.kind === 'style' ? 'Aa' : '◇'}</span>}
    />
  )
}

function libraryUpdateErrorText(reason: unknown, en: boolean): string {
  switch (boundedErrorCode(reason)) {
    case 'PERMISSION_DENIED':
      return en
        ? 'Permission denied while updating the library. Check file access and try again.'
        : '更新组件库时权限不足，请检查文件访问权限后重试。'
    case 'NOT_FOUND':
      return en
        ? 'The library source could not be found. Relocate it and try again.'
        : '未找到组件库源文件，请重新定位后重试。'
    case 'QUOTA_EXCEEDED':
      return en
        ? 'The library update exceeds the supported size limit.'
        : '组件库更新超出支持的大小限制。'
    case 'INVALID_DATA':
      return en
        ? 'The library package could not be applied because its data is invalid.'
        : '组件库数据无效，无法应用更新。'
    case 'TIMEOUT':
      return en
        ? 'Updating the library timed out. Try again.'
        : '更新组件库超时，请重试。'
    case 'ABORTED':
      return en
        ? 'Library update was cancelled.'
        : '组件库更新已取消。'
    default:
      return en
        ? 'Could not apply library updates. Try again.'
        : '无法应用组件库更新，请重试。'
  }
}

export function SketchLibraryUpdateDialog({
  previous,
  next,
  locale,
  busy = false,
  error = '',
  onCancel,
  onApply,
}: {
  previous?: DesignDocument
  next: LibraryPackage
  locale: 'zh-CN' | 'en'
  busy?: boolean
  error?: string
  onCancel: () => void
  onApply: (pkg: LibraryPackage, selected: ReadonlySet<string>) => void | Promise<void>
}) {
  const en = locale === 'en'
  const changes = useMemo(() => sketchLibraryChanges(previous, next.document), [previous, next.document])
  const [selected, setSelected] = useState<Set<string>>(() => new Set(changes.map(change => change.key)))
  const [activeKey, setActiveKey] = useState<string | undefined>(() => changes[0]?.key)
  const [working, setWorking] = useState(false)
  const [localError, setLocalError] = useState('')
  // Changing the package must invalidate both the checked keys and the
  // pending build. A newer dialog cannot apply an older selection.
  const generation = useRef(0)
  useLayoutEffect(() => {
    setSelected(new Set(changes.map(change => change.key)))
    setActiveKey(changes[0]?.key)
    setWorking(false)
    setLocalError('')
    return () => { generation.current++ }
  }, [changes, next.id, next.digest])
  const dialog = useRef<HTMLElement>(null)
  const firstInput = useRef<HTMLInputElement>(null)
  useModalOwnership(dialog, firstInput)
  const active = changes.find(change => change.key === activeKey) ?? changes[0]
  const toggle = (key: string, value: boolean) => {
    setSelected(current => {
      const updated = new Set(current)
      if (value) updated.add(key)
      else updated.delete(key)
      return updated
    })
  }
  const apply = async () => {
    if (working || busy || (changes.length && !selected.size)) return
    const token = generation.current
    setWorking(true)
    setLocalError('')
    try {
      const pkg = await buildSketchLibraryUpdatePackage(previous, next, selected)
      if (token === generation.current) await onApply(pkg, selected)
    } catch (reason) {
      if (token === generation.current) setLocalError(libraryUpdateErrorText(reason, en))
    } finally {
      if (token === generation.current) setWorking(false)
    }
  }
  const statusLabel = (status: SketchLibraryChange['status']) =>
    status === 'changed' ? (en ? 'Changed' : '已更改')
      : status === 'added' ? (en ? 'Added' : '新增')
        : (en ? 'Removed' : '已移除')
  const kindLabel = (change: SketchLibraryChange) =>
    change.kind === 'component' ? (en ? 'Component' : '组件')
      : change.kind === 'template' ? (en ? 'Template' : '模板')
        : change.kind === 'style' ? (change.category === 'text' ? (en ? 'Text Style' : '文字样式') : (en ? 'Layer Style' : '图层样式'))
          : change.variableKind && change.variableKind !== 'color' ? (en ? 'Variable' : '变量')
            : (en ? 'Color Variable' : '颜色变量')
  return createPortal(
    <div className="modal-backdrop sketch-library-backdrop" onPointerDown={event => primaryBackdropPress(event, () => {
      if (!working && !busy) onCancel()
    })}>
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={en ? 'Component Updates Available' : '组件更新可用'}
        tabIndex={-1}
        className="remote-modal sketch-library-update-dialog"
        data-testid="sketch-library-update-dialog"
        onKeyDown={event => modalKeyDown(event, () => { if (!working && !busy) onCancel() })}
      >
        <h2>{en ? 'Component Updates Available' : '组件更新可用'}</h2>
        <p>
          {en
            ? `Review changes from ${next.name} v${next.version}. Uncheck any asset you do not want to update.`
            : `查看 ${next.name} v${next.version} 的更改。取消勾选可保留旧版本资源。`}
        </p>
        {!changes.length && (
          <p className="dialog-status-note">
            {en ? 'No component, style, or color changes were detected. You can still apply the library release.' : '未检测到组件、样式或颜色变量更改，仍可应用此组件库版本。'}
          </p>
        )}
        {changes.length > 0 && (
          <div className="sketch-library-update-body" style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 1fr) minmax(240px, 2fr)', gap: 16 }}>
            <div className="dialog-list" role="list" style={{ maxHeight: 360, overflow: 'auto' }}>
              {changes.map(change => (
                <div role="listitem"
                  key={change.key}
                  className="check-row sketch-library-update-row"
                  data-update-key={change.key}
                  data-active={active?.key === change.key || undefined}
                >
                  <input
                    ref={change.key === changes[0]?.key ? firstInput : undefined}
                    type="checkbox"
                    disabled={working || busy}
                    checked={selected.has(change.key)}
                    onChange={event => toggle(change.key, event.currentTarget.checked)}
                    aria-label={`${en ? 'Update' : '更新'} ${change.name}`}
                  />
                  <button type="button" className="sketch-library-update-preview"
                    onClick={() => setActiveKey(change.key)}>
                    <strong>{change.name}</strong>
                    <small>{kindLabel(change)} · {statusLabel(change.status)}</small>
                  </button>
                </div>
              ))}
            </div>
            {active && (
              <div className="sketch-library-update-detail" data-testid="library-update-detail">
                <h3>{active.name}</h3>
                <div className="sketch-library-update-diff" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div data-testid="library-update-before">
                    <h4>{en ? 'Before' : '之前'}</h4>
                    <ChangePreview doc={previous} change={active} side="before" />
                  </div>
                  <div data-testid="library-update-after">
                    <h4>{en ? 'After' : '之后'}</h4>
                    <ChangePreview doc={next.document} change={active} side="after" />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
        {(error || localError) && <p role="alert">{error || localError}</p>}
        <div className="remote-actions">
          <button type="button" onClick={onCancel} disabled={working || busy}>
            {en ? 'Cancel' : '取消'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={working || busy || (changes.length > 0 && selected.size === 0)}
            onClick={() => void apply()}
          >
            {en ? 'Update Components' : '更新组件'}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  )
}
