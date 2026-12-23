import { useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from './engine'
import { usePropertyText } from './property-interface-messages'
import { VariablePicker } from './VariablePicker'
import { resolveVariantAxisBinding } from './variant-bindings'

/** One component instance variant axis variable binding control. */
export function VariantVariableBinding({
  editor,
  instanceId,
  axis,
  disabled = false,
}: {
  editor: Editor
  instanceId: string
  axis: string
  disabled?: boolean
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && !rootRef.current?.contains(target)) setOpen(false)
    }
    const onBlur = () => setOpen(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [open])
  useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  const doc = editor.state.doc
  const system = doc.designSystem
  const resolution = resolveVariantAxisBinding(doc, instanceId, axis)
  const boundId = resolution?.variableId || ''
  const variables = useMemo(() => {
    if (!system) return []
    return Object.entries(system.variables)
      .filter(([, variable]) => variable.kind === 'string' || variable.kind === 'number' || variable.kind === 'boolean')
      .map(([id, variable]) => ({
        id,
        name: variable.name,
        collectionId: variable.collection,
        collectionName: system.collections[variable.collection]?.name || variable.collection,
      }))
      .sort((a, b) => a.collectionName.localeCompare(b.collectionName) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  }, [system])
  const bind = (variableId: string) => {
    editor.bindVariantAxis(instanceId, axis, variableId)
    setOpen(false)
  }
  const unbind = () => {
    editor.unbindVariantAxis(instanceId, axis)
    setOpen(false)
  }
  if (!resolution && !variables.length) return null
  const variableName = resolution?.variableName || boundId
  const displayValue = resolution?.value === undefined ? ''
    : typeof resolution.value === 'boolean' ? (resolution.value ? 'true' : 'false') : String(resolution.value)
  const statusMessage = resolution?.status === 'unmatched'
    ? (en ? `No variant matches ${displayValue}` : `没有匹配的变体：${displayValue}`)
    : resolution?.status === 'missing-variable'
      ? (en ? 'Bound variable is missing' : '绑定的变量不存在')
      : resolution?.status === 'incompatible'
        ? (en ? 'Variable type cannot drive a variant axis' : '变量类型不能驱动变体轴')
        : resolution?.status === 'unresolved'
          ? (en ? 'Variable value cannot be resolved' : '无法解析变量值')
          : ''
  const applyLabel = en ? `Assign variable to variant ${axis}` : `为变体 ${axis} 绑定变量`
  const capsuleLabel = en ? `Variant ${axis} variable ${variableName}` : `变体 ${axis} 变量 ${variableName}`
  const unbindLabel = en ? `Unbind variant ${axis} variable` : `解除变体 ${axis} 变量绑定`
  return <div
    ref={rootRef}
    className="property-variable-slot variant-variable-binding"
    data-variant-axis={axis}
    data-testid={`variant-variable-${instanceId}-${axis}`}
    data-bound={boundId ? 'true' : undefined}
    data-status={resolution?.status}
  >
    {!boundId && <div className="property-variable-field variant-variable-field">
      <button
        type="button"
        aria-label={applyLabel}
        aria-expanded={open}
        disabled={disabled}
        data-testid={`variant-variable-assign-${instanceId}-${axis}`}
        onClick={() => setOpen(value => !value)}
      >{en ? 'Assign variable' : '应用变量'}</button>
    </div>}
    {boundId && <div className="property-variable-bound">
      <button
        type="button"
        className="variable-capsule"
        aria-pressed="true"
        aria-expanded={open}
        aria-label={capsuleLabel}
        disabled={disabled}
        onClick={() => setOpen(value => !value)}
      >
        <b>{variableName}</b>{displayValue && <span>{displayValue}</span>}
      </button>
      <button
        type="button"
        className="variable-unbind-btn"
        aria-label={unbindLabel}
        disabled={disabled}
        onClick={unbind}
      >×</button>
    </div>}
    {statusMessage && <span
      role="alert"
      className="variant-variable-mismatch"
      data-testid={`variant-variable-mismatch-${instanceId}-${axis}`}
    >{statusMessage}</span>}
    {open && <div className="property-variable-picker-host">
      <VariablePicker
        variables={variables}
        selectedId={boundId || undefined}
        searchLabel={en ? 'Search variables' : '搜索变量'}
        filterLabel={en ? 'Filter collections' : '筛选集合'}
        allLabel={en ? 'All collections' : '全部集合'}
        listLabel={en ? 'Variables' : '变量列表'}
        emptyLabel={en ? 'No matching variables' : '没有匹配的变量'}
        onSelect={bind}
        onCancel={() => setOpen(false)}
      />
    </div>}
  </div>
}
