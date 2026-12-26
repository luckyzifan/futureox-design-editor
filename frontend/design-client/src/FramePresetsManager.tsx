import { NumericDraftControl } from './NumericDraftControl'
import { useState } from 'react'
import { useInterfacePreferences } from './interface-preference'
import {
  createCustomFramePreset,
  customFramePresets,
  deleteCustomFramePreset,
  resetCustomFramePresets,
  useCustomFramePresets,
} from './frame-presets'

export function FramePresetsManager() {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const tx = (zh: string, english: string) => en ? english : zh
  const presets = useCustomFramePresets()
  const [name, setName] = useState('')
  const [width, setWidth] = useState('375')
  const [height, setHeight] = useState('812')
  const [status, setStatus] = useState('')

  const [error, setError] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const create = () => {
    if (!name.trim()) return
    setConfirmReset(false)
    setError(false)
    try {
      const preset = createCustomFramePreset(name, Number(width), Number(height))
      setName('')
      setStatus(tx(`已创建自定义画框预设「${preset.name}」`, `Created custom frame preset "${preset.name}".`))
    } catch (error) {
      setError(true)
      setStatus(error instanceof Error ? error.message : tx('无法添加预设', 'Could not add this preset'))
    }
  }

  return <div className="frame-presets-manager" data-testid="custom-frame-presets-manager"
    style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
    <strong style={{ fontSize: 12 }}>
      {tx(`自定义画框预设（${presets.length}/64）`, `Custom Frame Presets (${presets.length}/64)`)}
    </strong>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <input type="text" aria-label={tx('画框预设名称', 'Frame preset name')} data-testid="frame-preset-name"
        placeholder={tx('预设名称', 'Preset name')} maxLength={80} value={name}
        onChange={event => setName(event.currentTarget.value)} style={{ minWidth: 120, flex: '1 1 120px' }} />
      <NumericDraftControl aria-label={tx('画框预设宽', 'Frame preset width')} data-testid="frame-preset-width"
        min={1} max={100000} step={1} value={width} onValue={setWidth} style={{ width: 76 }} />
      <NumericDraftControl aria-label={tx('画框预设高', 'Frame preset height')} data-testid="frame-preset-height"
        min={1} max={100000} step={1} value={height} onValue={setHeight} style={{ width: 76 }} />
      <button type="button" className="dialog-btn" data-testid="create-frame-preset" disabled={!name.trim()} onClick={create}>
        {tx('添加预设', 'Add preset')}
      </button>
      <button type="button" className="dialog-btn" data-testid="reset-frame-presets" disabled={!presets.length || confirmReset} onClick={() => setConfirmReset(true)}>
        {tx('恢复默认', 'Reset defaults')}
      </button>
      {confirmReset && <div role="group" aria-label={tx('确认恢复默认', 'Confirm reset')}>
        <p>{tx('删除全部自定义画框预设？', 'Delete all custom frame presets?')}</p>
        <button type="button" className="dialog-btn" onClick={() => setConfirmReset(false)}>{tx('取消','Cancel')}</button>
        <button type="button" className="dialog-btn" data-testid="confirm-reset-frame-presets" onClick={() => {
          resetCustomFramePresets()
          setConfirmReset(false)
          setError(false)
          setStatus(tx('已恢复默认画框预设列表', 'Restored default frame presets.'))
        }}>{tx('确认删除','Delete all')}</button>
      </div>}
    </div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {presets.length === 0 ? <small>{tx('尚未保存自定义画框预设。', 'No custom frame presets saved.')}</small> :
        presets.map(preset => <div key={preset.id} data-testid={`frame-preset-row-${preset.id}`} data-preset-id={preset.id}
          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', border: '1px solid var(--workspace-border, #e2e4ea)', borderRadius: 6 }}>
          <strong style={{ fontSize: 12, flex: 1 }}>{preset.name}</strong>
          <small>{preset.width} × {preset.height}</small>
          <button type="button" className="dialog-btn" data-testid={`delete-frame-preset-${preset.id}`}
            aria-label={tx(`删除画框预设 ${preset.name}`, `Delete frame preset ${preset.name}`)}
            onClick={() => {
              setError(false); setConfirmReset(false)
              if (deleteCustomFramePreset(preset.id)) setStatus(tx(`已删除画框预设「${preset.name}」`, `Deleted frame preset "${preset.name}".`))
            }}>{tx('删除', 'Delete')}</button>
        </div>)}
    </div>
    {status && <p role={error ? 'alert' : 'status'} style={{ margin: 0, fontSize: 11 }}>{status}</p>}
    <small style={{ fontSize: 11 }}>{tx(`当前已保存 ${customFramePresets().length} 个自定义画框预设。`, `${customFramePresets().length} custom frame preset(s) saved.`)}</small>
  </div>
}
