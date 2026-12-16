import { useState } from 'react'
import {
  EXPORT_PRESET_FORMATS,
  exportPresetsPreference,
  MAX_EXPORT_PRESETS,
  MAX_ITEMS_PER_PRESET,
  useExportPresets,
  type ExportPreset,
  type ExportPresetFormat,
  type ExportPresetItem,
} from './export-presets'
import { AppSelect } from './AppSelect'
import { useInterfacePreferences } from './interface-preference'
import './export-presets-manager.css'

const EMPTY_ITEM = (): ExportPresetItem => ({ scale: 1, suffix: '', format: 'png', mode: 'suffix' })

export function ExportPresetsManager({
  onApply,
  compact = false,
}: {
  onApply?: (preset: ExportPreset) => void
  compact?: boolean
}) {
  const { locale } = useInterfacePreferences()
  const tx = (zh: string, en: string) => (locale === 'en' ? en : zh)
  const presets = useExportPresets()

  const [editingId, setEditingId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [draftItems, setDraftItems] = useState<ExportPresetItem[]>([EMPTY_ITEM()])
  const [status, setStatus] = useState('')

  const startCreate = () => {
    setEditingId(null)
    setCreating(true)
    setDraftName('')
    setDraftItems([
      { scale: 1, suffix: '', format: 'png', mode: 'suffix' },
      { scale: 2, suffix: '@2x', format: 'png', mode: 'suffix' },
    ])
    setStatus('')
  }

  const startEdit = (preset: ExportPreset) => {
    setCreating(false)
    setEditingId(preset.id)
    setDraftName(preset.name)
    setDraftItems(preset.items.map(item => ({ ...item })))
    setStatus('')
  }

  const cancelDraft = () => {
    setCreating(false)
    setEditingId(null)
    setStatus('')
  }

  const saveDraft = () => {
    try {
      if (creating) {
        exportPresetsPreference.createPreset(draftName, draftItems)
        setCreating(false)
        setStatus(tx('已创建导出预设', 'Export preset created.'))
      } else if (editingId) {
        exportPresetsPreference.updatePreset(editingId, { name: draftName, items: draftItems })
        setEditingId(null)
        setStatus(tx('已更新导出预设', 'Export preset updated.'))
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    }
  }

  const updateRow = (index: number, patch: Partial<ExportPresetItem>) => {
    setDraftItems(prev => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  return (
    <div className="export-presets-manager" data-testid="export-presets-manager" style={{ display: 'flex', flexDirection: 'column', gap: compact ? 6 : 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 12 }}>
          {tx(`自定义导出预设（${presets.length}/${MAX_EXPORT_PRESETS}）`, `Export Presets (${presets.length}/${MAX_EXPORT_PRESETS})`)}
        </strong>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="dialog-btn"
            data-testid="create-export-preset"
            disabled={presets.length >= MAX_EXPORT_PRESETS}
            onClick={startCreate}
          >
            {tx('＋ 新建预设', '+ New preset')}
          </button>
          <button
            type="button"
            className="dialog-btn"
            data-testid="reset-export-presets"
            onClick={() => {
              exportPresetsPreference.reset()
              cancelDraft()
              setStatus(tx('已恢复默认导出预设', 'Restored default export presets.'))
            }}
          >
            {tx('恢复默认', 'Reset defaults')}
          </button>
        </div>
      </div>

      {(creating || editingId) && (
        <div
          className="export-preset-editor"
          data-testid="export-preset-editor"
          style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, border: '1px solid var(--workspace-border, #d5d8df)', borderRadius: 8, background: 'var(--workspace-field, #f7f8fa)' }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
            <span>{tx('预设名称', 'Preset name')}</span>
            <input
              aria-label={tx('导出预设名称', 'Export preset name')}
              type="text"
              maxLength={64}
              placeholder={tx('例如：Web Retina + SVG', 'e.g. Web Retina + SVG')}
              value={draftName}
              onChange={event => setDraftName(event.target.value)}
            />
          </label>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {draftItems.map((item, index) => (
              <div key={index} data-testid="export-preset-item-row" style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  aria-label={tx(`规则倍率 ${index + 1}`, `Item scale ${index + 1}`)}
                  type="number"
                  min={0.001}
                  max={128}
                  step="any"
                  style={{ width: 64 }}
                  value={item.scale}
                  onChange={event => updateRow(index, { scale: Number(event.target.value) })}
                />
                <AppSelect<'suffix' | 'prefix'>
                  ariaLabel={tx(`规则前后缀模式 ${index + 1}`, `Item affix mode ${index + 1}`)}
                  value={item.mode ?? 'suffix'}
                  minMenuWidth={90}
                  options={[
                    { value: 'suffix', label: tx('后缀', 'Suffix') },
                    { value: 'prefix', label: tx('前缀', 'Prefix') },
                  ]}
                  onChange={mode => updateRow(index, { mode })}
                />
                <input
                  aria-label={tx(`规则后缀 ${index + 1}`, `Item suffix ${index + 1}`)}
                  type="text"
                  maxLength={40}
                  placeholder="@2x"
                  style={{ width: 88 }}
                  value={item.suffix}
                  onChange={event => updateRow(index, { suffix: event.target.value })}
                />
                <AppSelect<ExportPresetFormat>
                  ariaLabel={tx(`规则格式 ${index + 1}`, `Item format ${index + 1}`)}
                  value={item.format}
                  minMenuWidth={130}
                  options={EXPORT_PRESET_FORMATS.map(fmt => ({
                    value: fmt,
                    label: fmt === 'jpeg' ? 'JPG' : fmt === 'pdf-vector' ? 'PDF (Vector)' : fmt.toUpperCase(),
                  }))}
                  onChange={format => updateRow(index, { format })}
                />
                <button
                  type="button"
                  aria-label={tx(`删除规则 ${index + 1}`, `Remove item ${index + 1}`)}
                  disabled={draftItems.length <= 1}
                  onClick={() => setDraftItems(prev => prev.filter((_, i) => i !== index))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <button
              type="button"
              className="dialog-btn"
              disabled={draftItems.length >= MAX_ITEMS_PER_PRESET}
              onClick={() => setDraftItems(prev => [...prev, EMPTY_ITEM()])}
            >
              {tx('＋ 添加规则', '+ Add item')}
            </button>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="dialog-btn" onClick={cancelDraft}>
                {tx('取消', 'Cancel')}
              </button>
              <button type="button" className="dialog-btn primary" data-testid="save-export-preset" onClick={saveDraft}>
                {tx('保存预设', 'Save preset')}
              </button>
            </div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {presets.map(preset => (
          <div
            key={preset.id}
            data-testid="export-preset-row"
            data-preset-id={preset.id}
            style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', border: '1px solid var(--workspace-border, #e2e4ea)', borderRadius: 6 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong
                title={preset.name}
                style={{ fontSize: 12, flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
              >
                {preset.name}
              </strong>
              <div style={{ display: 'flex', gap: 4, flexShrink: 0, flexWrap: 'nowrap', marginLeft: 'auto' }}>
                {onApply && (
                  <button
                    type="button"
                    className="dialog-btn"
                    style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                    onClick={() => {
                      onApply(preset)
                      setStatus(tx(`已应用预设「${preset.name}」`, `Applied preset "${preset.name}".`))
                    }}
                  >
                    {tx('应用', 'Apply')}
                  </button>
                )}
                <button
                  type="button"
                  className="dialog-btn"
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={() => startEdit(preset)}
                >
                  {tx('编辑', 'Edit')}
                </button>
                <button
                  type="button"
                  className="dialog-btn"
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={() => {
                    if (exportPresetsPreference.deletePreset(preset.id)) {
                      if (editingId === preset.id) setEditingId(null)
                      setStatus(tx(`已删除预设「${preset.name}」`, `Deleted preset "${preset.name}".`))
                    }
                  }}
                >
                  {tx('删除', 'Delete')}
                </button>
              </div>
            </div>
            <small className="export-preset-description">
              {preset.items.map((item, index) => (
                <span key={index} className="export-preset-description-item" style={{ whiteSpace: 'nowrap' }}>
                  {`${item.scale}x ${item.suffix ? `(${item.mode === 'prefix' ? `${tx('前缀', 'prefix')} ` : ''}${item.suffix}) ` : ''}${item.format.toUpperCase()}`}
                  {index < preset.items.length - 1 ? ' · ' : ''}
                </span>
              ))}
            </small>
          </div>
        ))}
      </div>

      {status && <p role="status" style={{ margin: 0, fontSize: 11 }}>{status}</p>}
    </div>
  )
}
