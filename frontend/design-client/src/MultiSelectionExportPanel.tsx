import { useEffect, useMemo, useRef, useState } from 'react'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { AppSelect } from './AppSelect'
import { DraftInput } from './DraftInput'
import { usePropertyText } from './property-interface-messages'
import type { Editor } from './engine'
import { exportSuffixHasForbiddenCharacters, type DesignNode, type ExportSetting } from './model'
import { figmaDevMode, useFigmaDevMode } from './figma-dev-mode'
import { commitPendingEdits } from './pending-edits'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { ExportOwner, commitExportEdits } from './export-ownership'
import { saveMultipleExports, saveSingleExport } from './export-delivery'
import { exportLeafName } from './export-names'
import { desktopPet } from './desktop-pet'
import { applyExportPresetToNode, useExportPresets } from './export-presets'
import { buildMultiSelectionExportFiles } from './multi-selection-export'
import { resourceLimits } from './resource-budget'
import {
  applySketchExportPreset,
  clearSketchExportFormats,
  defaultLayerExportSetting,
  nextLayerExportSetting,
  readSketchExportAffixMode,
  readSketchExportSize,
  removeSketchExportFormatIndex,
  setSketchExportSize,
  setSketchExportTrim,
  sketchTrimsExport,
  subtreeNeedsExplicitColorEncoding,
  type SketchExportPresetId,
} from './export-metadata'
import {
  FIGMA_EXPORT_SCALE_PRESETS,
  exportScalePresetId,
  isFigmaVectorExportFormat,
  layerExportFormatLabel,
  layerExportFormatOptions,
  nextFigmaExportSuffix,
} from './layer-export-choices'

const EXECUTABLE_FORMATS = new Set<string>(['png', 'svg', 'eps', 'jpeg', 'jpg', 'webp', 'avif', 'pdf', 'pdf-vector', 'tiff', 'heic'])

/** Multi-selection export section: shared preset rows with per-row format
 * choices, sketch/Figma presets and scales, and a selection-wide export action
 * that fails closed when selected layers have empty, partial, or unsupported
 * export presets. */
export function MultiSelectionExportPanel({ editor, nodes, sketch, removeStacks }: {
  editor: Editor
  nodes: DesignNode[]
  sketch: boolean
  removeStacks: boolean
}) {
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const exportPresets = useExportPresets()
  const ids = useMemo(() => nodes.map(node => node.id), [nodes])
  const { doc, busy: editorBusy, session } = useEditorPanelSlice(editor, panel => ({
    doc: panel.doc,
    busy: panel.busy,
    session: editor.sessionGeneration,
  }))
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const currentNodes = useMemo(() => ids.flatMap(id => {
    const node = doc.nodes[id] ?? nodes.find(item => item.id === id)
    return node ? [node] : []
  }), [doc, ids, nodes])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [encoding, setEncoding] = useState<'srgb' | 'display-p3' | ''>('')
  const owner = useRef(new ExportOwner())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    owner.current.activate(editor)
    return () => { mounted.current = false; owner.current.dispose() }
  }, [editor])
  const selectionKey = ids.join('\n')
  const managed = !!doc.colorManagement
  useEffect(() => { setStatus(''); setError('') }, [session, doc, selectionKey])
  useEffect(() => { setEncoding('') }, [session, doc.id, selectionKey, managed])
  const explicit = managed && currentNodes.some(node => subtreeNeedsExplicitColorEncoding(doc, node.id))
  const selectedEncoding: 'srgb' | 'display-p3' | '' = encoding || (explicit ? '' : managed ? 'srgb' : '')
  const maxSettings = Math.max(0, ...currentNodes.map(node => node.exportSettings?.length ?? 0))
  const rows = Array.from({ length: maxSettings }, (_, index) => {
    const entries = currentNodes.flatMap(node => {
      const setting = node.exportSettings?.[index]
      return setting ? [{ node, setting }] : []
    })
    const formats = [...new Set(entries.map(entry => entry.setting.format))]
    const format = formats.length === 1 ? formats[0] : undefined
    const formatMixed = formats.length > 1
    const sizeIds = [...new Set(entries.map(entry => exportScalePresetId(readSketchExportSize(doc, entry.node, index))))]
    const scaleText = sizeIds.length === 1 ? sizeIds[0] : undefined
    const suffixes = [...new Set(entries.map(entry => entry.setting.suffix))]
    const suffix = suffixes.length === 1 ? suffixes[0] : ''
    const suffixMixed = suffixes.length > 1
    return { index, entries, format, formatMixed, scaleText, suffix, suffixMixed }
  })
  const devMode = useFigmaDevMode()
  const readOnly = editorReadOnly || editor.readOnly || (!sketch && devMode)
  const anySettings = currentNodes.some(node => (node.exportSettings?.length ?? 0) > 0)
  const missingSettings = currentNodes.some(node => !node.exportSettings?.length)
  const lockParents = useMemo(() => editor.parentMap(doc), [editor, doc])
  const protectedScope = useMemo(() => createProtectedNodeScope(doc, lockParents), [doc, lockParents])
  const protectedSelection = currentNodes.some(node => protectedNodeReason(doc, node.id, protectedScope) !== null)
  const locked = currentNodes.some(node => isEffectivelyLocked(doc, node.id, lockParents))
  // Never route export-setting writes to a read-only document, a protected
  // external-library/system-page layer, or a locked layer (directly or via an ancestor).
  const editableIds = readOnly || protectedSelection
    ? []
    : currentNodes
        .filter(node =>
          !isEffectivelyLocked(doc, node.id, lockParents) &&
          protectedNodeReason(doc, node.id, protectedScope) === null)
        .map(node => node.id)
  const canEdit = !readOnly && !locked && !protectedSelection && editableIds.length > 0
  const editDisabled = busy || editorBusy || editor.state.busy || interactionActive || editor.interactionActive || !canEdit
  const liveEditableIds = (): string[] | null => {
    if (!canEdit || editor.readOnly || editor.state.busy || editor.interactionActive || (!sketch && figmaDevMode())) return null
    const liveDoc = editor.state.doc
    const liveParents = editor.parentMap(liveDoc)
    const liveScope = createProtectedNodeScope(liveDoc, liveParents)
    const liveIds = ids.filter(id => liveDoc.nodes[id])
    if (!liveIds.length) return null
    if (liveIds.some(id =>
      isEffectivelyLocked(liveDoc, id, liveParents) ||
      protectedNodeReason(liveDoc, id, liveScope) !== null
    )) return null
    return liveIds
  }
  const unsupported = currentNodes.some(node => (node.exportSettings ?? []).some((setting, index) =>
    !EXECUTABLE_FORMATS.has(setting.format) || readSketchExportSize(doc, node, index).value === 0))
  const blockedEmpty = !anySettings
  const blockedMixed = anySettings && missingSettings
  const blockedEncoding = explicit && !selectedEncoding
  const exportDisabled = busy || editorBusy || editor.state.busy || interactionActive || editor.interactionActive || blockedEmpty || blockedMixed || unsupported || blockedEncoding
  const trimStates = currentNodes.map(node => sketchTrimsExport(doc, node))
  const trimChecked = trimStates.length > 0 && trimStates.every(Boolean)
  const trimMixed = trimStates.some(Boolean) && !trimChecked

  const applyFormat = (index: number, nextFormat: ExportSetting['format']) => {
    const targetIds = liveEditableIds()
    if (!targetIds || !commitPendingEdits(editor)) return
    editor.updateProperties(targetIds, (node, document) => {
      const setting = node.exportSettings?.[index]
      if (!setting) return
      const previousSize = readSketchExportSize(document, node, index)
      setting.format = nextFormat
      if (!sketch && isFigmaVectorExportFormat(nextFormat)) {
        const fixed = { unit: 'x' as const, value: 1 }
        setSketchExportSize(document, node, index, fixed)
        setting.suffix = nextFigmaExportSuffix(setting.suffix, previousSize, fixed)
      }
    }, '修改图层导出格式')
  }
  const applySuffix = (index: number, nextSuffix: string) => {
    const targetIds = liveEditableIds()
    if (!targetIds) return
    editor.updateProperties(targetIds, node => {
      const setting = node.exportSettings?.[index]
      if (!setting) return
      setting.suffix = nextSuffix
    }, '修改图层导出后缀')
  }
  const removeSetting = (index: number) => {
    const targetIds = liveEditableIds()
    if (!targetIds || !commitPendingEdits(editor)) return
    editor.updateProperties(targetIds, (node, document) => {
      if (!node.exportSettings?.[index]) return
      node.exportSettings.splice(index, 1)
      removeSketchExportFormatIndex(document, node, index)
    }, '删除图层导出设置')
  }
  async function runExport() {
    if (exportDisabled || busy) return
    setStatus(''); setError('')
    if (!commitExportEdits(editor)) return
    const request = owner.current.begin(editor, 'multi-layer-export')
    if (!request) return
    setBusy(true)
    setStatus(en ? 'Preparing export…' : '正在准备导出…')
    try {
      const files = await buildMultiSelectionExportFiles(request.document, request.page, ids, {
        figmaMode: !sketch, encoding: selectedEncoding, signal: request.signal,
      })
      if (!request.isCurrent()) throw new Error('导出已取消：图层或文档已变化')
      let message = ''
      if (files.length === 1) {
        const saved = await saveSingleExport(exportLeafName(files[0].name), files[0].blob, {
          title: en ? 'Export layer' : '导出图层', locale,
        })
        if (saved.status === 'cancelled') {
          if (mounted.current) setStatus(en ? 'Export cancelled' : '导出已取消')
          return
        }
        if (saved.status !== 'ok') throw new Error(saved.message)
        message = en ? `Exported ${saved.displayName}` : `已导出 ${saved.displayName}`
      } else {
        const saved = await saveMultipleExports(
          files.map(file => ({ relativeName: file.name, blob: file.blob })),
          { title: en ? 'Choose export folder' : '选择导出文件夹', locale },
        )
        if (saved.status === 'cancelled') {
          if (mounted.current) setStatus(en ? 'Export cancelled' : '导出已取消')
          return
        }
        if (saved.status !== 'ok') throw new Error(saved.message)
        message = saved.directoryName
          ? (en ? `Exported ${saved.savedCount} files to ${saved.directoryName}` : `已导出 ${saved.savedCount} 个文件到 ${saved.directoryName}`)
          : (en ? `Exported ${saved.savedCount} files` : `已导出 ${saved.savedCount} 个文件`)
      }
      if (request.isCurrent()) {
        desktopPet.event('export')
        owner.current.finish(request)
        if (mounted.current) setStatus(message)
      }
    } catch (reason) {
      if (mounted.current) {
        setStatus('')
        if (request.isCurrent()) setError(tr(reason instanceof Error ? reason.message : String(reason)))
      }
    } finally {
      owner.current.cancel(request)
      if (mounted.current) setBusy(false)
    }
  }
  const indexed = (zh: string, enLabel: string, index: number) => en ? `${enLabel} ${index + 1}` : `${zh} ${index + 1}`
  const exportCount = currentNodes.length
  const exportLabel = busy ? (en ? 'Exporting…' : '导出中…')
    : (en ? `Export ${exportCount} ${exportCount === 1 ? 'layer' : 'layers'}` : `导出 ${exportCount} 个图层`)
  return <section aria-label={tr('图层导出设置')} data-property-section="export">
    <h3>{tr('导出')}</h3>
    <div className="selection-actions multi-export-actions">
      <AppSelect
        ariaLabel={en ? 'Export presets for selection' : '所选图层导出预设'}
        value=""
        disabled={editDisabled}
        minMenuWidth={200}
        triggerTestId="multi-export-presets"
        menuTestId="multi-export-presets-menu"
        options={[
          { value: '', label: en ? 'Presets…' : '预设…' },
          ...exportPresets.map(preset => ({ value: preset.id, label: preset.name })),
        ]}
        onChange={next => {
          const presetId = next
          const targetIds = liveEditableIds()
          if (!targetIds || !presetId || !commitPendingEdits(editor)) return
          const chosen = exportPresets.find(item => item.id === presetId)
          if (chosen) {
            editor.updateProperties(targetIds, (node, doc) => applyExportPresetToNode(doc, node, chosen), '应用导出预设')
          } else {
            editor.updateProperties(targetIds, (node, doc) => applySketchExportPreset(doc, node, presetId as SketchExportPresetId), '应用导出预设')
          }
        }}
      />
      <AppSelect
        ariaLabel={en ? 'Export scale for selection' : '所选图层导出倍率'}
        value=""
        disabled={editDisabled}
        minMenuWidth={120}
        triggerTestId="multi-export-scale"
        menuTestId="multi-export-scale-menu"
        options={[
          { value: '', label: en ? 'Scale…' : '倍率…' },
          ...FIGMA_EXPORT_SCALE_PRESETS.map(preset => {
            const id = exportScalePresetId(preset)
            return { value: id, label: id }
          }),
        ]}
        onChange={next => {
          const preset = FIGMA_EXPORT_SCALE_PRESETS.find(item => exportScalePresetId(item) === next)
          const targetIds = liveEditableIds()
          if (!targetIds || !preset || !commitPendingEdits(editor)) return
          editor.updateProperties(targetIds, (node, doc) => {
            node.exportSettings ??= []
            if (!node.exportSettings.length) node.exportSettings.push(defaultLayerExportSetting())
            node.exportSettings.forEach((item, index) => {
              if (!sketch && isFigmaVectorExportFormat(item.format)) return
              const previous = readSketchExportSize(doc, node, index)
              setSketchExportSize(doc, node, index, preset)
              item.suffix = nextFigmaExportSuffix(item.suffix, previous, preset, sketch ? readSketchExportAffixMode(doc, node, index) : 'suffix')
            })
          }, '修改图层导出设置')
        }}
      />
      <button
        type="button"
        aria-label={removeStacks ? (en ? 'Remove all export settings from selection' : '移除所选图层的全部导出设置')
          : (en ? 'Add export setting to selection' : '为所选图层添加导出设置')}
        disabled={editDisabled || (removeStacks ? !currentNodes.some(node => node.exportSettings?.length)
          : !currentNodes.some(node => (node.exportSettings?.length ?? 0) < resourceLimits().maxNodeExportSettings))}
        onClick={() => {
          const liveIds = liveEditableIds()
          if (!liveIds || !commitPendingEdits(editor)) return
          const targetIds = !removeStacks && missingSettings
            ? liveIds.filter(id => !(editor.state.doc.nodes[id]?.exportSettings?.length))
            : liveIds
          if (!targetIds.length) return
          editor.updateProperties(targetIds, (node, document) => {
            if (removeStacks) { clearSketchExportFormats(document, node); return }
            node.exportSettings ??= []
            if (node.exportSettings.length < resourceLimits().maxNodeExportSettings) node.exportSettings.push(nextLayerExportSetting(document, node))
          }, removeStacks ? '移除全部导出设置' : '添加图层导出设置')
        }}
      >{removeStacks ? '−' : '＋'}</button>
    </div>
    {rows.length > 0 && <div className="multi-export-list" role="list" aria-label={en ? 'Export presets for selection' : '所选图层导出预设列表'}>
      {rows.map(row => {
        const value = row.formatMixed ? '' : (row.format ?? '')
        const availableFormats = layerExportFormatOptions(!sketch, row.format ?? 'png')
        const formatOptions = [
          ...(row.formatMixed ? [{ value: '', label: tr('混合'), disabled: true }] : []),
          ...availableFormats.map(format => ({ value: format, label: layerExportFormatLabel(format, !sketch, tr) })),
          ...(row.format && !availableFormats.includes(row.format)
            ? [{ value: row.format, label: layerExportFormatLabel(row.format, !sketch, tr) }] : []),
        ]
        return <div className="multi-export-row" role="listitem" key={row.index} data-testid={`multi-export-setting-${row.index}`}>
          <span className="multi-export-name">{indexed('预设', 'Preset', row.index)}</span>
          <DraftInput
            className="multi-export-suffix"
            aria-label={indexed('导出后缀', 'Export suffix', row.index)}
            data-testid={`multi-export-suffix-${row.index}`}
            placeholder={row.suffixMixed ? tr('混合') : tr('后缀')}
            value={row.suffix}
            disabled={editDisabled}
            validate={v => v.length <= 80 && !exportSuffixHasForbiddenCharacters(v)}
            onCommit={next => applySuffix(row.index, next)}
          />
          <AppSelect
            ariaLabel={indexed('导出格式', 'Export format', row.index)}
            value={value}
            disabled={editDisabled}
            minMenuWidth={96}
            triggerTestId={`multi-export-format-${row.index}`}
            menuTestId={`multi-export-format-menu-${row.index}`}
            options={formatOptions}
            onChange={next => {
              if (!next) return
              const known = availableFormats.find(format => format === next)
                ?? (row.format && row.format === next ? row.format : undefined)
              applyFormat(row.index, (known ?? next) as ExportSetting['format'])
            }}
          />
          <span className="multi-export-meta">{row.scaleText ?? tr('混合')}{row.entries.length < currentNodes.length ? ` · ${row.entries.length}/${currentNodes.length}` : ''}</span>
          <button type="button" aria-label={indexed('删除导出设置', 'Remove export setting', row.index)}
            title={indexed('删除导出设置', 'Remove export setting', row.index)}
            disabled={editDisabled}
            onClick={() => removeSetting(row.index)}>−</button>
        </div>
      })}
    </div>}
    {rows.length === 0 && <p className="muted multi-export-empty">{en ? 'No export presets' : '暂无导出预设'}</p>}
    {sketch && anySettings && <label className="check-row sketch-export-trim multi-export-trim">
      <input
        type="checkbox"
        aria-label={en ? 'Trim transparent pixels' : '修剪透明像素'}
        aria-checked={trimMixed ? 'mixed' : trimChecked}
        ref={input => { if (input) input.indeterminate = trimMixed }}
        checked={trimChecked}
        disabled={editDisabled}
        onChange={event => {
          const trim = event.currentTarget.checked
          const targetIds = liveEditableIds()
          if (!targetIds || !commitPendingEdits(editor)) return
          editor.updateProperties(targetIds, (target, document) => {
            setSketchExportTrim(document, target, trim)
          }, '修剪透明像素')
        }}
      />
      {en ? 'Trim transparent pixels' : '修剪透明像素'}
    </label>}
    {managed && <label className="labeled-select multi-export-encoding">{tr('输出编码')}
      <AppSelect
        ariaLabel={en ? 'Output encoding for selection' : '所选图层导出输出编码'}
        value={selectedEncoding}
        disabled={busy || editorBusy || interactionActive}
        triggerTestId="multi-export-encoding"
        options={[
          ...(explicit && !encoding ? [{ value: '', label: tr('请选择') }] : []),
          { value: 'srgb', label: 'sRGB' },
          { value: 'display-p3', label: 'Display P3' },
        ]}
        onChange={next => setEncoding(next as 'srgb' | 'display-p3' | '')}
      />
    </label>}
    {blockedEmpty && <p className="muted multi-export-hint">{en ? 'Add an export preset to export the selection.' : '请先为所选图层添加导出预设。'}</p>}
    {blockedMixed && <p className="muted multi-export-hint">{en ? 'Some selected layers have no export preset.' : '部分所选图层没有导出预设。'}</p>}
    {unsupported && <p className="muted multi-export-hint">{en ? 'The selection contains an export preset that cannot be exported.' : '所选图层包含无法执行的导出预设。'}</p>}
    {blockedEncoding && <p className="muted multi-export-hint">{en ? 'Choose an output encoding before exporting.' : '请先选择导出输出编码。'}</p>}
    <button type="button" className="wide-button multi-export-run" data-testid="multi-export-run"
      disabled={exportDisabled} onClick={() => void runExport()}>
      {exportLabel}
    </button>
    {status && <p role="status" className="muted multi-export-status">{status}</p>}
    {error && <p role="alert" className="multi-export-error">{error}</p>}
  </section>
}
