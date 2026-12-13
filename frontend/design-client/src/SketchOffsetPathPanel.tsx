import { useState } from 'react'
import type { Editor } from './engine'
import { NumberField } from './fields'
import { useInterfacePreferences } from './interface-preference'
import type { DesignNode } from './model'

/** Sketch Layer > Path > Offset inspector. The slider and number field preview
 * `pathOffset` live; Finish bakes the offset into exact vector geometry (no
 * un-baked field survives, so .sketch export stays valid) and Cancel restores
 * the value captured when the panel opened. */
export function SketchOffsetPathPanel({ editor, node }: { editor: Editor; node: DesignNode }) {
  const { locale } = useInterfacePreferences()
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const [original] = useState<number | undefined>(() => node.pathOffset)
  const [createCopy, setCreateCopy] = useState(true)
  const [failure, setFailure] = useState('')
  const offset = node.pathOffset ?? 0
  const disabled = editor.state.busy || editor.interactionActive
  const apply = (value: number) => {
    setFailure('')
    editor.update([node.id], target => { target.pathOffset = value }, '路径偏移距离')
  }
  const finish = async () => {
    const baked = await editor.bakePathOffset(node.id, offset, createCopy)
    if (!baked) setFailure(label('无法烘焙路径偏移，原图层已保留。', 'Could not bake the offset. The layer is unchanged.'))
  }
  const cancel = () => {
    setFailure('')
    editor.update([node.id], target => {
      if (original === undefined) delete target.pathOffset
      else target.pathOffset = original
    }, '取消路径偏移')
    editor.set({ tool: 'select' })
  }
  return (
    <fieldset className="sketch-offset-path-panel" data-testid="sketch-offset-path-panel" disabled={disabled}>
      <legend>{label('偏移路径', 'OFFSET PATH')}</legend>
      <NumberField
        label={label('路径偏移距离', 'Path offset')}
        historyLabel="路径偏移距离"
        diagnosticFamily={2}
        unit="number"
        min={-10000}
        max={10000}
        step={1}
        sliderLabel={label('路径偏移距离滑块', 'Path offset slider')}
        value={offset}
        onChange={apply}
      />
      <label className="sketch-check-row">
        <input type="checkbox" checked={createCopy} onChange={event => setCreateCopy(event.currentTarget.checked)} />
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