import { useRef, useState } from 'react'
import {
  EXPORT_PRESET_FORMATS,
  exportPresetsPreference,
  formatExportPresetError,
  MAX_EXPORT_PRESETS,
  MAX_EXPORT_PRESETS_BYTES,
  MAX_ITEMS_PER_PRESET,
  useDefaultExportPresetId,
  useExportPresets,
  type ExportPreset,
  type ExportPresetFormat,
  type ExportPresetItem,
} from './export-presets'
import { supportsAvifEncode } from './export'
import { AppSelect } from './AppSelect'
import { HostFileInput } from './HostFileInput'
import { useInterfacePreferences } from './interface-preference'
import { download } from './persistence'
import './export-presets-manager.css'

const EMPTY_ITEM = (): ExportPresetItem => ({ scale: 1, suffix: '', format: 'png', mode: 'suffix' })

function duplicatePresetName(sourceName: string, existingNames: readonly string[], copyWord: string): string {
  const taken = new Set(existingNames.map(name => name.toLocaleLowerCase()))
  const base = sourceName.trim()
  const maxBase = (suffix: string) => `${base.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`
  const first = maxBase(` ${copyWord}`)
  if (!taken.has(first.toLocaleLowerCase())) return first
  for (let index = 2; index <= 99; index += 1) {
    const candidate = maxBase(` ${copyWord} ${index}`)
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate
  }
  return maxBase(` ${Date.now() % 1000}`)
}

function presetFormatLabel(format: ExportPresetFormat): string {
  if (format === 'jpeg') return 'JPG'
  if (format === 'pdf-vector') return 'PDF (Vector)'
  return format.toUpperCase()
}

export function ExportPresetsManager({
  onApply,
  applyDisabled = false,
  compact = false,
}: {
  onApply?: (preset: ExportPreset) => boolean | void
  applyDisabled?: boolean
  compact?: boolean
}) {
  const { locale } = useInterfacePreferences()
  const tx = (zh: string, en: string) => (locale === 'en' ? en : zh)
  const presets = useExportPresets()
  const defaultPresetId = useDefaultExportPresetId()
  const avifSupported = supportsAvifEncode()
  const formatLabel = (format: ExportPresetFormat) =>
    format === 'avif' && !avifSupported
      ? tx('AVIF（当前环境不可用）', 'AVIF (unavailable)')
      : presetFormatLabel(format)
  const formatOptions = (selected: ExportPresetFormat) => EXPORT_PRESET_FORMATS
    .filter(format => format !== 'avif' || avifSupported || selected === 'avif')
    .map(format => ({
      value: format,
      label: formatLabel(format),
      disabled: format === 'avif' && !avifSupported,
    }))

  const [editingId, setEditingId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [draftItems, setDraftItems] = useState<ExportPresetItem[]>([EMPTY_ITEM()])
  const [scaleDrafts, setScaleDrafts] = useState<string[]>([String(EMPTY_ITEM().scale)])
  const [importing, setImporting] = useState(false)
  const [importText, setImportText] = useState('')
  const [status, setStatus] = useState('')
  const importFileInput = useRef<HTMLInputElement>(null)
  const importRevision = useRef(0)
  const pickerRevision = useRef<number | null>(null)

  const setItemsDraft = (items: ExportPresetItem[]) => {
    setDraftItems(items)
    setScaleDrafts(items.map(item => String(item.scale)))
  }

  const startCreate = () => {
    setEditingId(null)
    setImporting(false)
    setCreating(true)
    setDraftName('')
    setItemsDraft([
      { scale: 1, suffix: '', format: 'png', mode: 'suffix' },
      { scale: 2, suffix: '@2x', format: 'png', mode: 'suffix' },
    ])
    setStatus('')
  }

  const startEdit = (preset: ExportPreset) => {
    setCreating(false)
    setImporting(false)
    setEditingId(preset.id)
    setDraftName(preset.name)
    setItemsDraft(preset.items.map(item => ({ ...item })))
    setStatus('')
  }

  const cancelDraft = () => {
    setCreating(false)
    setEditingId(null)
    setImporting(false)
    setImportText('')
    setScaleDrafts([])
    setStatus('')
  }

  const runExportJson = () => {
    try {
      const json = exportPresetsPreference.exportJson()
      download('export-presets.json', new Blob([json], { type: 'application/json' }))
      setStatus(tx(`已导出 ${presets.length} 个预设 JSON`, `Exported ${presets.length} preset(s) to JSON.`))
    } catch (error) {
      setStatus(formatExportPresetError(error, locale))
    }
  }

  const runImportJson = (raw: string) => {
    importRevision.current++
    try {
      const { imported, total } = exportPresetsPreference.importJson(raw)
      setImporting(false)
      setImportText('')
      setStatus(tx(`已导入 ${imported} 个预设（共 ${total} 个）`, `Imported ${imported} preset(s) (${total} total).`))
    } catch (error) {
      setStatus(formatExportPresetError(error, locale))
    }
  }

  const reportFileError = () => setStatus(tx('无法读取导出预设文件', 'Could not read the export presets file.'))

  // A native change can also arrive directly, without a desktop picker click.
  const acceptPickerResult = () => {
    const revision = pickerRevision.current
    pickerRevision.current = null
    return revision === null || revision === importRevision.current
  }

  const importFile = async ([file]: File[]) => {
    const input = importFileInput.current
    if (!acceptPickerResult() || !input || !file) return
    // A reopened panel has a new input. Edits and newer reads supersede this one.
    const revision = ++importRevision.current
    const current = () => input === importFileInput.current && revision === importRevision.current
    if (file.size > MAX_EXPORT_PRESETS_BYTES) {
      setStatus(formatExportPresetError({ code: 'import-size' }, locale))
      return
    }
    try {
      const content = await file.text()
      if (!current()) return
      setImportText(content)
      runImportJson(content)
    } catch {
      if (current()) reportFileError()
    }
  }

  const duplicatePreset = (preset: ExportPreset) => {
    try {
      const copyName = duplicatePresetName(preset.name, presets.map(item => item.name), tx('副本', 'Copy'))
      const created = exportPresetsPreference.createPreset(
        copyName,
        preset.items.map(item => ({ ...item })),
      )
      setStatus(tx(`已复制预设「${created.name}」`, `Duplicated preset "${created.name}".`))
    } catch (error) {
      setStatus(formatExportPresetError(error, locale))
    }
  }

  const clearDefaultPreset = () => {
    try {
      exportPresetsPreference.setDefaultPreset(null)
      setStatus(tx('已清除默认导出预设', 'Cleared default export preset.'))
    } catch (error) {
      setStatus(formatExportPresetError(error, locale))
    }
  }

  const saveDraft = () => {
    try {
      const items = draftItems.map((item, index) => {
        const raw = scaleDrafts[index]
        if (raw === undefined) return item
        const trimmed = raw.trim()
        const value = trimmed === '' ? NaN : Number(trimmed)
        return { ...item, scale: value }
      })
      if (!avifSupported && items.some(item => item.format === 'avif')) {
        setStatus(tx('当前环境不支持 AVIF 编码，无法保存含 AVIF 的预设。', 'AVIF encoding is unavailable in this runtime; presets with AVIF cannot be saved.'))
        return
      }
      if (creating) {
        exportPresetsPreference.createPreset(draftName, items)
        setCreating(false)
        setStatus(tx('已创建导出预设', 'Export preset created.'))
      } else if (editingId) {
        exportPresetsPreference.updatePreset(editingId, { name: draftName, items })
        setEditingId(null)
        setStatus(tx('已更新导出预设', 'Export preset updated.'))
      }
    } catch (error) {
      setStatus(formatExportPresetError(error, locale))
    }
  }

  const updateRow = (index: number, patch: Partial<ExportPresetItem>) => {
    setDraftItems(prev => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  const parseValidScale = (raw: string): number | null => {
    const trimmed = raw.trim()
    if (trimmed === '') return null
    const value = Number(trimmed)
    if (!Number.isFinite(value) || value < 0.001 || value > 128) return null
    return Number(value.toFixed(4))
  }

  const commitScale = (index: number, raw: string) => {
    const item = draftItems[index]
    if (!item) return
    const scale = parseValidScale(raw)
    if (scale === null) {
      setScaleDrafts(prev => prev.map((draft, i) => (i === index ? raw : draft)))
      setStatus(tx('导出倍率须在 0.001–128 之间', 'Preset scale must be between 0.001 and 128'))
      return
    }
    updateRow(index, { scale })
    setScaleDrafts(prev => prev.map((draft, i) => (i === index ? String(scale) : draft)))
    setStatus('')
  }

  const removeRow = (index: number) => {
    setDraftItems(prev => prev.filter((_, i) => i !== index))
    setScaleDrafts(prev => prev.filter((_, i) => i !== index))
  }

  return (
    <div className="export-presets-manager" data-testid="export-presets-manager" style={{ display: 'flex', flexDirection: 'column', gap: compact ? 6 : 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 12 }}>
          {tx(`自定义导出预设（${presets.length}/${MAX_EXPORT_PRESETS}）`, `Export Presets (${presets.length}/${MAX_EXPORT_PRESETS})`)}
        </strong>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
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
            data-testid="import-export-presets"
            disabled={presets.length >= MAX_EXPORT_PRESETS}
            onClick={() => {
              setCreating(false)
              setEditingId(null)
              setImporting(value => !value)
              setStatus('')
            }}
          >
            {tx('导入 JSON', 'Import JSON')}
          </button>
          <button
            type="button"
            className="dialog-btn"
            data-testid="export-export-presets"
            disabled={!presets.length}
            onClick={runExportJson}
          >
            {tx('导出 JSON', 'Export JSON')}
          </button>
          {defaultPresetId !== null && (
            <button
              type="button"
              className="dialog-btn"
              data-testid="clear-default-export-preset"
              onClick={clearDefaultPreset}
            >
              {tx('清除默认预设', 'Clear default')}
            </button>
          )}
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

      {importing && (
        <div
          className="export-preset-editor"
          data-testid="export-presets-import-panel"
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) {
              setImporting(false)
              setImportText('')
            }
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, border: '1px solid var(--workspace-border, #d5d8df)', borderRadius: 8, background: 'var(--workspace-field, #f7f8fa)' }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
            <span>{tx('粘贴导出预设 JSON 数组', 'Paste export presets JSON array')}</span>
            <textarea
              data-testid="export-presets-import-input"
              aria-label={tx('导出预设 JSON', 'Export presets JSON')}
              rows={4}
              placeholder='[{"name":"Retina","items":[{"scale":2,"suffix":"@2x","format":"png"}]}]'
              value={importText}
              onChange={event => {
                importRevision.current++
                setImportText(event.target.value)
              }}
            />
          </label>
          <HostFileInput
            ref={importFileInput}
            accept=".json,application/json"
            hidden
            onClick={() => { pickerRevision.current = ++importRevision.current }}
            onFiles={importFile}
            onPickError={() => { if (acceptPickerResult()) reportFileError() }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="dialog-btn"
              data-testid="import-export-presets-file"
              onClick={() => importFileInput.current?.click()}
            >
              {tx('选择 JSON 文件…', 'Choose JSON file…')}
            </button>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="dialog-btn"
                onClick={() => {
                  setImporting(false)
                  setImportText('')
                }}
              >
                {tx('取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="dialog-btn primary"
                data-testid="confirm-import-export-presets"
                disabled={!importText.trim()}
                onClick={() => runImportJson(importText)}
              >
                {tx('确认导入', 'Import')}
              </button>
            </div>
          </div>
        </div>
      )}

      {(creating || editingId) && (
        <div
          className="export-preset-editor"
          data-testid="export-preset-editor"
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) cancelDraft()
          }}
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
                  aria-invalid={parseValidScale(scaleDrafts[index] ?? String(item.scale)) === null || undefined}
                  type="text"
                  inputMode="decimal"
                  style={{ width: 64 }}
                  value={scaleDrafts[index] ?? String(item.scale)}
                  onChange={event => {
                    const value = event.target.value
                    setScaleDrafts(prev => prev.map((draft, i) => (i === index ? value : draft)))
                  }}
                  onInput={event => {
                    const value = event.currentTarget.value
                    setScaleDrafts(prev => prev.map((draft, i) => (i === index ? value : draft)))
                  }}
                  onBlur={event => commitScale(index, event.currentTarget.value)}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    commitScale(index, event.currentTarget.value)
                  }}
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
                  options={formatOptions(item.format)}
                  onChange={format => updateRow(index, { format })}
                />
                <button
                  type="button"
                  aria-label={tx(`删除规则 ${index + 1}`, `Remove item ${index + 1}`)}
                  disabled={draftItems.length <= 1}
                  onClick={() => removeRow(index)}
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
              onClick={() => {
                const item = EMPTY_ITEM()
                setDraftItems(prev => [...prev, item])
                setScaleDrafts(prev => [...prev, String(item.scale)])
              }}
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
              <input
                type="radio"
                name="export-default-preset"
                data-testid={`export-preset-default-${preset.id}`}
                aria-label={tx(`将 ${preset.name} 设为默认导出预设`, `Set "${preset.name}" as default export preset`)}
                checked={defaultPresetId === preset.id}
                style={{ margin: 0, flex: 'none', accentColor: 'var(--workspace-accent)' }}
                onChange={() => {
                  try {
                    exportPresetsPreference.setDefaultPreset(preset.id)
                    setStatus(tx(`已将「${preset.name}」设为默认导出预设`, `Set "${preset.name}" as the default export preset.`))
                  } catch (error) {
                    setStatus(formatExportPresetError(error, locale))
                  }
                }}
              />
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
                    disabled={applyDisabled}
                    style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                    onClick={() => {
                      if (applyDisabled) return
                      if (onApply(preset) !== false) {
                        setStatus(tx(`已应用预设「${preset.name}」`, `Applied preset "${preset.name}".`))
                      }
                    }}
                  >
                    {tx('应用', 'Apply')}
                  </button>
                )}
                <button
                  type="button"
                  className="dialog-btn"
                  data-testid={`duplicate-export-preset-${preset.id}`}
                  disabled={presets.length >= MAX_EXPORT_PRESETS}
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={() => duplicatePreset(preset)}
                >
                  {tx('复制', 'Duplicate')}
                </button>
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
                  {`${item.scale}x ${item.suffix ? `(${item.mode === 'prefix' ? `${tx('前缀', 'prefix')} ` : ''}${item.suffix}) ` : ''}${formatLabel(item.format)}`}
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
