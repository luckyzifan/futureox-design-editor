import { useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from './engine'
import { NumberField } from './fields'
import { useFigmaDevMode } from './figma-dev-mode'
import { useInterfacePreferences } from './interface-preference'
import { kernelSvgPaths } from './kernel/picking'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignNode } from './model'
import { isOffsetPathSupportedNode } from './offset-path-support'
import { offsetBakeCreatesLayerPreferred, setOffsetBakeCreatesLayerPreferred } from './offset-path-copy-preference'
import { PendingEditContext } from './pending-edit-context'

/** Sketch Layer > Path > Offset inspector. The slider and number field preview
 * `pathOffset` live inside a single uncommitted preview transaction (zero undo
 * history churn); Finish cancels the live preview and bakes the offset in one
 * clean undo step so Undo never restores unbaked `pathOffset`, and Cancel
 * rolls back cleanly with zero history entries. */
export function SketchOffsetPathPanel({ editor, node, activeTool = false }: {
  editor: Editor
  node: DesignNode
  activeTool?: boolean
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const panelRef = useRef<HTMLFieldSetElement>(null)
  const [original] = useState<number | undefined>(() => node.pathOffset)
  const [offset, setOffset] = useState<number>(() => node.pathOffset ?? 0)
  const [createCopy, setCreateCopy] = useState(offsetBakeCreatesLayerPreferred)
  const [failure, setFailure] = useState('')
  const previewing = useRef(false)
  const isOpenPath = useMemo(() => {
    const clone: DesignNode = { ...node }
    delete clone.pathOffset
    const paths = kernelSvgPaths(clone)
    return !!paths && !paths.fill && !!paths.stroke
  }, [node.id, node.kind, node.network, node.vectorGeometry])
  useEffect(() => {
    if (!previewing.current) setOffset(node.pathOffset ?? 0)
  }, [node.pathOffset])
  useEffect(() => {
    if (!activeTool) return
    const panel = panelRef.current
    if (!panel) return
    const scrollHost = panel.closest<HTMLElement>('.inspector-scroll')
    if (scrollHost) scrollHost.scrollTop = 0
    panel.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [activeTool, node.id])
  useEffect(() => () => {
    if (previewing.current) {
      previewing.current = false
      editor.cancel()
    }
  }, [editor])
  const readOnly = editor.readOnly || (uiMode === 'figma' && devMode)
  const locked = isEffectivelyLocked(editor.state.doc, node.id, editor.parentMap(editor.state.doc))
  const disabled = readOnly || locked || editor.state.busy || (editor.interactionActive && !previewing.current)
  const apply = (value: number) => {
    setFailure('')
    if (readOnly || editor.readOnly || isEffectivelyLocked(editor.state.doc, node.id, editor.parentMap(editor.state.doc))) {
      setFailure(readOnly || editor.readOnly
        ? label('当前文档为只读，无法偏移路径。', 'This document is read-only.')
        : label('图层已锁定，无法偏移路径。', 'This layer is locked and cannot be offset.'))
      return
    }
    if (isOpenPath && value < 0) {
      setFailure(label('开放路径仅支持正偏移距离。', 'Open paths require a positive offset.'))
      return
    }
    const beganHere = !previewing.current
    if (beganHere) {
      if (!editor.begin('路径偏移距离')) {
        setFailure(label('无法预览当前偏移距离。', 'Could not preview this offset amount.'))
        return
      }
      previewing.current = true
    }
    const patch: Partial<DesignNode> = { pathOffset: value }
    if (!editor.preview({ [node.id]: patch })) {
      if (beganHere) {
        previewing.current = false
        editor.cancel()
      }
      setFailure(label('无法预览当前偏移距离。', 'Could not preview this offset amount.'))
      return
    }
    setOffset(value)
  }
  const finish = async () => {
    setFailure('')
    if (readOnly || editor.readOnly || isEffectivelyLocked(editor.state.doc, node.id, editor.parentMap(editor.state.doc))) {
      if (previewing.current) {
        previewing.current = false
        editor.cancel()
      }
      setFailure(readOnly || editor.readOnly
        ? label('当前文档为只读，无法偏移路径。', 'This document is read-only.')
        : label('图层已锁定，无法偏移路径。', 'This layer is locked and cannot be offset.'))
      return
    }
    const hadPreview = previewing.current
    if (hadPreview) {
      previewing.current = false
      editor.cancel()
    }
    const baked = await editor.bakePathOffset(node.id, offset, createCopy)
    if (!baked) {
      if (hadPreview) {
        if (editor.begin('路径偏移距离')) {
          if (editor.preview({ [node.id]: { pathOffset: offset } })) previewing.current = true
          else editor.cancel()
        }
      }
      setFailure(label('无法烘焙路径偏移，原图层已保留。', 'Could not bake the offset. The layer is unchanged.'))
    }
  }
  const cancel = () => {
    setFailure('')
    if (previewing.current) {
      previewing.current = false
      editor.cancel()
    } else if (!readOnly && !editor.readOnly && !isEffectivelyLocked(editor.state.doc, node.id, editor.parentMap(editor.state.doc)) && node.pathOffset !== original) {
      editor.update([node.id], target => {
        if (original === undefined) delete target.pathOffset
        else target.pathOffset = original
      }, '取消路径偏移')
    }
    setOffset(original ?? 0)
    editor.set({ tool: 'select' })
  }
  if (!isOffsetPathSupportedNode(node)) return null
  return (
    <fieldset ref={panelRef} className="sketch-offset-path-panel" data-testid="sketch-offset-path-panel"
      data-active-tool={activeTool ? 'true' : undefined} disabled={disabled}>
      <legend>{label('偏移路径', 'OFFSET PATH')}</legend>
      <PendingEditContext.Provider value={null}>
        <NumberField
          label={label('路径偏移距离', 'Path offset')}
          historyLabel="路径偏移距离"
          diagnosticFamily={2}
          unit="number"
          autoFocus={activeTool}
          min={isOpenPath ? 0 : -10000}
          max={10000}
          step={1}
          sliderLabel={label('路径偏移距离滑块', 'Path offset slider')}
          sliderResetValue={0}
          value={offset}
          onChange={apply}
        />
      </PendingEditContext.Provider>
      <label className="sketch-check-row">
        <input type="checkbox" checked={createCopy} onChange={event => {
          setOffsetBakeCreatesLayerPreferred(event.currentTarget.checked)
          setCreateCopy(event.currentTarget.checked)
        }} />
        {label('创建新图层（保留原路径）', 'Create new layer (keep the original)')}
      </label>
      {failure && <p role="alert">{failure}</p>}
      <div className="sketch-dialog-actions">
        <button type="button" className="dialog-btn" onClick={cancel}>{label('取消', 'Cancel')}</button>
        <button type="button" className="dialog-btn primary" data-testid="sketch-offset-finish" onClick={() => void finish()}>
          {label('完成', 'Finish')}
        </button>
      </div>
    </fieldset>
  )
}