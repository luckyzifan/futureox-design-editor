import { useContext, useEffect, useRef, useState } from 'react'
import { PendingEditContext } from './pending-edit-context'
import { MacColorDialog, GamutBadge } from './ColorPickerPopover'
import { usePropertyText } from './property-interface-messages'
import { displayColorHex, validColor } from './color'
import { pickerOpacityPercent, swatchPaint, withPickerOpacity } from './color-field'
import { requestCanvasColor, requestScreenColor, sampledColorValue, supportsScreenEyeDropper } from './canvas-color-picker'
import { recentColorsStore } from './recent-colors'
import { executeDesignSystemOperation } from './automation/design-system'
import { effectiveVariableModesForNode } from './design-system'
import { createSketchSwatch, syncSketchSwatchTables } from './sketch-swatch'
import { rememberColorVariableForNode, rememberLastColorVariable } from './last-color-variable'
import type { Editor } from './engine'

type SketchVariableColorInputProps = {
  editor?: Editor | null
  nodeId?: string
  variablePath?: string
  value: string
  opacity?: number
  label: string
  onChange: (value: string, opacity?: number) => void
  editableHex?: boolean
}

const libraryVariableReadOnly = (variableId: string | undefined) => !!variableId && variableId.includes('/')
const opacityDraft = (value: number) => String(Number((Math.max(0, Math.min(1, value)) * 100).toFixed(4)))

/** A Sketch inspector color well that can bind, edit, rename, create and unbind
 * local Color Variables for non-fill targets (shadows, tints, glass tint). */
export function SketchVariableColorInput({ editor: editorProp, nodeId, variablePath, value, opacity, label, onChange, editableHex }: SketchVariableColorInputProps) {
  const contextEditor = useContext(PendingEditContext)
  const editor = editorProp ?? contextEditor
  const { tr } = usePropertyText()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [initialTab, setInitialTab] = useState<'custom' | 'libraries'>('custom')
  const [error, setError] = useState('')
  const managed = !!editor?.state.doc.colorManagement
  const documentSpace = editor?.state.doc.colorManagement?.documentSpace
  const hasOpacitySupport = opacity !== undefined && Number.isFinite(opacity)
  const initialOpacity = () => hasOpacitySupport ? opacityDraft(opacity) : pickerOpacityPercent(value, documentSpace)
  const [draft, setDraftState] = useState({ color: value, opacity: initialOpacity() })
  const draftRef = useRef(draft)
  draftRef.current = draft
  const setDraft = (next: { color: string; opacity: string } | ((cur: { color: string; opacity: string }) => { color: string; opacity: string })) => {
    const resolved = typeof next === 'function' ? next(draftRef.current) : next
    draftRef.current = resolved
    setDraftState(resolved)
  }
  const node = editor && nodeId ? editor.state.doc.nodes[nodeId] : undefined
  const bindingPath = variablePath && nodeId ? variablePath : undefined
  const boundVariableId = bindingPath ? node?.bindings?.[bindingPath] : undefined
  const system = editor?.state.doc.designSystem
  const boundVariable = boundVariableId ? system?.variables[boundVariableId] : undefined
  const readOnly = libraryVariableReadOnly(boundVariableId)
  const documentSpaceKey = documentSpace ?? ''
  useEffect(() => {
    if (!open) setDraft({ color: value, opacity: hasOpacitySupport ? opacityDraft(opacity!) : pickerOpacityPercent(value, documentSpaceKey) })
  }, [value, opacity, hasOpacitySupport, documentSpaceKey, open])
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    // MacColorDialog handles its own Escape; this only closes after it did not.
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  const opacityOk = (text: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text.trim()) && Number(text) >= 0 && Number(text) <= 100
  const valid = validColor(draft.color, managed) && opacityOk(draft.opacity)
  const openDialog = () => {
    setError('')
    setDraft({ color: value, opacity: hasOpacitySupport ? opacityDraft(opacity!) : pickerOpacityPercent(value, documentSpace) })
    setOpen(true)
  }
  const bindVariable = (variableId: string) => {
    if (!editor || !nodeId || !bindingPath) return
    rememberColorVariableForNode(editor.state.doc, nodeId, variableId)
    try {
      const result = editor.change('绑定颜色变量', document => {
        if (!document.nodes[nodeId]) return
        executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: bindingPath, variableId }, {
          pageId: editor.state.page,
          selection: editor.state.selection,
        })
      })
      if (result.status === 'rejected') {
        setError(result.message)
        return
      }
      setOpen(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }
  const detachVariable = () => {
    if (!editor || !nodeId || !bindingPath) return
    const result = editor.change('解绑颜色变量', document => {
      executeDesignSystemOperation(document, 'variable.unbind', { nodeId, path: bindingPath }, {
        pageId: editor.state.page,
        selection: editor.state.selection,
      })
    })
    if (result.status === 'rejected') {
      setError(result.message)
      return
    }
    setOpen(false)
  }
  const updateVariable = () => {
    if (!editor || !boundVariableId || readOnly || !valid) return
    const mode = (() => {
      const doc = editor.state.doc
      const variable = doc.designSystem?.variables[boundVariableId]
      const collection = variable ? doc.designSystem?.collections[variable.collection] : undefined
      const activeMode = variable ? effectiveVariableModesForNode(doc, nodeId ?? '')[variable.collection] : undefined
      return activeMode ?? collection?.defaultMode ?? (variable ? Object.keys(variable.values)[0] : undefined)
    })()
    if (!mode) return
    const nextColor = withPickerOpacity(draft.color, '100', documentSpace)
    recentColorsStore.record(nextColor)
    editor.change('更新颜色变量值', document => {
      if (boundVariableId.includes('/')) return
      const variable = document.designSystem?.variables[boundVariableId]
      if (variable) variable.values[mode] = nextColor
    })
    setOpen(false)
  }
  const renameVariable = (nextName: string) => {
    const trimmed = nextName.trim()
    if (!editor || !boundVariableId || !trimmed || readOnly) return
    editor.change('重命名颜色变量', document => {
      if (boundVariableId.includes('/')) return
      const variable = document.designSystem?.variables[boundVariableId]
      if (variable) {
        variable.name = trimmed
        syncSketchSwatchTables(document)
      }
    })
  }
  const createVariable = (name: string) => {
    if (!editor || !nodeId || !bindingPath) return
    const nextColor = withPickerOpacity(draft.color, '100', documentSpace)
    editor.change('新建颜色变量', document => {
      const id = createSketchSwatch(document, name, nextColor)
      rememberLastColorVariable(id, nextColor)
      if (!document.nodes[nodeId]) return
      try {
        executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: bindingPath, variableId: id }, {
          pageId: editor.state.page,
          selection: editor.state.selection,
        })
      } catch {
        document.nodes[nodeId].bindings = { ...(document.nodes[nodeId].bindings ?? {}), [bindingPath]: id }
      }
    })
    setOpen(false)
  }
  const swatch = swatchPaint(value, documentSpace) ?? displayColorHex(value) ?? value
  return <span className="color-input sketch-variable-color-input" data-property-preview-trigger data-variable-path={bindingPath}>
    <button ref={trigger} type="button" className="color-swatch-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      data-color={displayColorHex(value)?.toLowerCase() ?? value}
      style={{ background: swatch }} onClick={event => { setInitialTab(event.altKey ? 'libraries' : 'custom'); openDialog() }}>
      <span className="sr-only">{label}</span>
    </button>
    {!hasOpacitySupport && <GamutBadge color={value} />}
    {editableHex && <span className="color-readout" title={value}>{displayColorHex(value) ?? value}</span>}
    {open && <MacColorDialog trigger={trigger} focusOpacity={false} preview={false} initialTab={initialTab}
      color={draft.color} opacity={draft.opacity} valid={valid} error={error}
      targetNodeId={nodeId} bindingPath={bindingPath} bindingKind={node?.kind}
      boundVariableId={boundVariableId} variableReadOnly={readOnly}
      onBindVariable={bindingPath && nodeId ? bindVariable : undefined}
      onDetachVariable={boundVariableId ? detachVariable : undefined}
      onUpdateVariable={boundVariableId ? updateVariable : undefined}
      onRenameVariable={boundVariableId ? renameVariable : undefined}
      onCreateStyle={bindingPath && nodeId ? createVariable : undefined}
      onUpdate={patch => { setError(''); setDraft(cur => ({ ...cur, ...patch })) }}
      onComposition={() => {}}
      onCommit={patch => {
        const current = { ...draftRef.current, ...patch }
        if (!validColor(current.color, managed) || !opacityOk(current.opacity)) {
          setError(tr('请输入有效颜色和 0–100 的不透明度'))
          return false
        }
        recentColorsStore.record(current.color)
        if (hasOpacitySupport) onChange(withPickerOpacity(current.color, '100', documentSpace), Number(current.opacity) / 100)
        else onChange(withPickerOpacity(current.color, current.opacity, documentSpace))
        setOpen(false)
        return true
      }}
      onCancel={() => setOpen(false)}
      onSample={() => {
        if (!editor) return
        void requestCanvasColor(editor).then(result => setDraft(cur => ({ ...cur, color: sampledColorValue(result) })))
          .catch(reason => { if ((reason as Error).name !== 'AbortError') setError(tr('画布取色失败，请重试')) })
      }}
      onScreenSample={supportsScreenEyeDropper() ? () => {
        void requestScreenColor().then(result => setDraft(cur => ({ ...cur, color: sampledColorValue(result) })))
          .catch(reason => { if ((reason as Error).name !== 'AbortError') setError(String(reason)) })
      } : undefined}
    />}
    {error && !open && <span role="alert">{tr(error)}</span>}
  </span>
}
