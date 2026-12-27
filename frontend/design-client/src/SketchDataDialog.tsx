import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { HostFileInput } from './HostFileInput'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { isProtectedPage } from './protected-node'
import {
  detachSketchData,
  sketchDataTargets,
  listSketchDatasets,
  mountLocalDataFiles,
  mountLocalImageFiles,
  populateSketchData,
  populateSketchDataOverride,
  insertSketchData,
  refreshSketchData,
  registerLocalSketchDatasets,
  removeSketchDataset,
  sketchDataRegistrySnapshot,
  subscribeSketchDataRegistry,
  type SketchDataOrder,
} from './sketch-data'
import './frame-presets.css'

export function SketchDataDialog({
  editor,
  onClose,
  overrideChildId,
}: {
  editor: Editor
  onClose: () => void
  /** When set, apply the chosen dataset to one component override row. */
  overrideChildId?: string
}) {
  const { locale } = useInterfacePreferences()
  const tx = (zh: string, en: string) => (locale === 'en' ? en : zh)
  // panelSnapshot: this dialog never reads the camera; parking/committing a
  // wheel view must not re-render the dataset list. doc/selection changes
  // still publish a new snapshot.
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const readOnly = useEditorReadOnly(editor)
  const interactionActive = useSyncExternalStore(editor.subscribe, () => editor.interactionActive)
  useSyncExternalStore(subscribeSketchDataRegistry, sketchDataRegistrySnapshot, sketchDataRegistrySnapshot)
  const mutationsBlocked = readOnly || editor.readOnly || isProtectedPage(s.doc, s.page) || s.busy || interactionActive || editor.interactionActive
  const isMutationBlockedNow = () =>
    editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) || editor.state.busy || editor.interactionActive
  const datasets = listSketchDatasets(s.doc, locale)
  const dialog = useRef<HTMLElement>(null)
  const firstControl = useRef<HTMLElement>(null)
  const dataFileInput = useRef<HTMLInputElement>(null)
  const imageFilesInput = useRef<HTMLInputElement>(null)
  const imageDirInput = useRef<HTMLInputElement>(null)
  const dataDirInput = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    firstControl.current = dialog.current?.querySelector<HTMLElement>('[role="combobox"]') ?? null
  }, [])
  useModalOwnership(dialog, firstControl)

  const [datasetId, setDatasetId] = useState(() => datasets[0]?.id ?? 'builtin-names')
  const [order, setOrder] = useState<SketchDataOrder>('sequential')
  const [field, setField] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  const activeDataset = datasets.find(d => d.id === datasetId) ?? datasets[0]
  useEffect(() => {
    if (activeDataset && activeDataset.id !== datasetId) setDatasetId(activeDataset.id)
  }, [activeDataset, datasetId])

  useEffect(() => {
    const dirEl = imageDirInput.current
    if (dirEl) {
      dirEl.setAttribute('webkitdirectory', '')
      dirEl.setAttribute('directory', '')
    }
  }, [])

  const boundCount = useMemo(() => sketchDataTargets(editor).length, [editor, s.doc, s.page, s.selection])

  const handleMountDataFiles = async (files: File[], folder = false) => {
    if (!files.length || isMutationBlockedNow()) return
    const session = editor.sessionGeneration
    try {
      const mountedList = await mountLocalDataFiles(files)
      if (editor.sessionGeneration !== session || isMutationBlockedNow()) return
      registerLocalSketchDatasets(editor, mountedList)
      const last = mountedList[mountedList.length - 1]
      if (last) setDatasetId(last.id)
      setField('')
      setError('')
      setStatus(folder
        ? tx(`已挂载 ${mountedList.length} 个本地数据集`, `Mounted ${mountedList.length} local dataset(s)`)
        : tx('已挂载本地数据集', 'Mounted local dataset'))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleMountImages = async (files: File[], fallbackLabel: string) => {
    if (!files.length || isMutationBlockedNow()) return
    const session = editor.sessionGeneration
    try {
      const firstRel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath
      const folderName = firstRel && firstRel.includes('/') ? firstRel.split('/')[0] : fallbackLabel
      const mounted = await mountLocalImageFiles(folderName, Array.from(files))
      if (editor.sessionGeneration !== session || isMutationBlockedNow()) return
      registerLocalSketchDatasets(editor, [mounted])
      setDatasetId(mounted.id)
      setField('')
      setError('')
      setStatus(tx(`已挂载 ${mounted.items.length} 张本地图片`, `Mounted ${mounted.items.length} local images`))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handlePopulate = () => {
    if (!activeDataset || isMutationBlockedNow()) return
    try {
      if (overrideChildId) {
        const res = populateSketchDataOverride(editor, overrideChildId, {
          datasetId: activeDataset.id,
          order,
          field: field || undefined,
          locale,
        })
        setError('')
        setStatus(tx(`已用「${res.dataset.name}」填充覆盖数据`, `Populated override from "${res.dataset.name}"`))
        onClose()
        return
      }
      if (!s.selection.length) {
        const res = insertSketchData(editor, {
          datasetId: activeDataset.id,
          order,
          field: field || undefined,
          locale,
        })
        setError('')
        setStatus(
          tx(
            `已从「${res.dataset.name}」插入数据图层`,
            `Inserted data layer from "${res.dataset.name}"`,
          ),
        )
        return
      }
      const res = populateSketchData(editor, {
        datasetId: activeDataset.id,
        order,
        field: field || undefined,
        locale,
      })
      setError('')
      setStatus(
        tx(
          `已向 ${res.populated} 个图层填充「${res.dataset.name}」`,
          `Populated ${res.populated} layer(s) from "${res.dataset.name}"`,
        ),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleRefresh = () => {
    if (isMutationBlockedNow()) return
    try {
      const res = refreshSketchData(editor, undefined, undefined, locale)
      setError('')
      setStatus(tx(`已刷新 ${res.refreshed} 个已绑定图层的数据`, `Refreshed ${res.refreshed} bound layer(s)`))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return createPortal(
    <div
      className="frame-preset-backdrop"
      onPointerDown={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget && event.button === 0 && event.isPrimary !== false) onClose()
      }}
    >
      <section
        ref={dialog}
        tabIndex={-1}
        data-testid="sketch-data-dialog"
        className="frame-preset-panel sketch-replacement-panel"
        role="dialog"
        aria-modal="true"
        aria-label={tx('Sketch 本地数据填充', 'Sketch Data Population')}
        onKeyDown={event => modalKeyDown(event, onClose)}
      >
        <header>
          <strong>{tx('Sketch 本地数据填充', 'Sketch Data Population')}</strong>
          <button
            type="button"
            className="dialog-close-btn"
            aria-label={tx('关闭', 'Close')}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="frame-preset-body">
          <div className="dialog-row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <HostFileInput
              ref={dataFileInput}
              accept=".json,.txt,image/png,image/jpeg,image/webp,image/gif,image/tiff"
              multiple
              hidden
              disabled={mutationsBlocked}
              onFiles={files => { void handleMountDataFiles(files) }}
            />
            <HostFileInput
              ref={dataDirInput}
              accept=".json,.txt,image/png,image/jpeg,image/webp,image/gif,image/tiff"
              multiple
              directory
              hidden
              disabled={mutationsBlocked}
              onFiles={files => { void handleMountDataFiles(files, true) }}
            />
            <HostFileInput
              ref={imageFilesInput}
              accept="image/png,image/jpeg,image/webp,image/gif,image/tiff"
              multiple
              hidden
              disabled={mutationsBlocked}
              onFiles={files => { void handleMountImages(files, tx('本地图片组', 'Local Images')) }}
            />
            <HostFileInput
              ref={imageDirInput}
              accept="image/png,image/jpeg,image/webp,image/gif,image/tiff"
              multiple
              directory
              hidden
              disabled={mutationsBlocked}
              onFiles={files => { void handleMountImages(files, tx('本地图片目录', 'Image Folder')) }}
            />
            <button type="button" className="dialog-btn" disabled={mutationsBlocked} onClick={() => { if (!isMutationBlockedNow()) dataFileInput.current?.click() }}>
              {tx('挂载 JSON / TXT…', 'Mount JSON / TXT…')}
            </button>
            <button type="button" className="dialog-btn" disabled={mutationsBlocked} onClick={() => { if (!isMutationBlockedNow()) dataDirInput.current?.click() }}>
              {tx('挂载数据目录…', 'Mount Data Folder…')}
            </button>
            <button type="button" className="dialog-btn" disabled={mutationsBlocked} onClick={() => { if (!isMutationBlockedNow()) imageFilesInput.current?.click() }}>
              {tx('挂载本地图片…', 'Mount Images…')}
            </button>
            <button type="button" className="dialog-btn" disabled={mutationsBlocked} onClick={() => { if (!isMutationBlockedNow()) imageDirInput.current?.click() }}>
              {tx('挂载图片目录…', 'Mount Image Folder…')}
            </button>
          </div>

          <div className="dialog-grid-2">
            <label className="dialog-field">
              <span>{tx('数据集', 'Dataset')}</span>
              <AppSelect
                ariaLabel={tx('数据集', 'Dataset')}
                triggerTestId="sketch-data-dataset"
                menuTestId="sketch-data-dataset-menu"
                value={activeDataset?.id ?? ''}
                options={datasets.map(ds => ({
                  value: ds.id,
                  label: `${ds.name} (${ds.records ? ds.records.length : ds.items.length})`,
                }))}
                onChange={next => {
                  setDatasetId(next)
                  setField('')
                  setError('')
                }}
              />
            </label>

            <label className="dialog-field">
              <span>{tx('填充顺序', 'Order')}</span>
              <AppSelect
                ariaLabel={tx('填充顺序', 'Order')}
                triggerTestId="sketch-data-order"
                menuTestId="sketch-data-order-menu"
                value={order}
                options={[
                  { value: 'sequential', label: tx('顺序填充', 'Sequential') },
                  { value: 'random', label: tx('随机填充（不重复洗牌）', 'Random (shuffled)') },
                ]}
                onChange={next => setOrder(next as SketchDataOrder)}
              />
            </label>
          </div>

          {activeDataset?.fields?.length ? (
            <label className="dialog-field">
              <span>{tx('JSON 字段映射', 'JSON Field')}</span>
              <AppSelect
                ariaLabel={tx('JSON 字段映射', 'JSON Field')}
                triggerTestId="sketch-data-field"
                menuTestId="sketch-data-field-menu"
                value={field}
                options={[
                  { value: '', label: tx('按图层名称自动匹配多字段', 'Auto-match fields by layer name') },
                  ...activeDataset.fields.map(f => ({ value: f, label: f })),
                ]}
                onChange={setField}
              />
            </label>
          ) : null}

          {activeDataset && !activeDataset.builtin && (
            <div>
              <button
                type="button"
                className="dialog-btn"
                disabled={mutationsBlocked}
                onClick={() => {
                  if (isMutationBlockedNow()) return
                  try {
                    removeSketchDataset(editor, activeDataset.id)
                    setError('')
                    setStatus(tx('已移除挂载数据集', 'Removed dataset'))
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : String(cause))
                  }
                }}
              >
                {tx('移除当前挂载数据集', 'Remove Mounted Dataset')}
              </button>
            </div>
          )}

          {activeDataset && (
            <div
              data-testid="sketch-data-preview"
              style={{
                fontSize: 12,
                padding: '6px 8px',
                borderRadius: 6,
                background: 'rgba(148, 163, 184, 0.12)',
                maxHeight: 84,
                overflowY: 'auto',
              }}
            >
              {activeDataset.kind === 'images'
                ? tx(`共 ${activeDataset.items.length} 张本地离线图片，仅保存在本地内存/文档中，不发起任何远程网络请求。`, `${activeDataset.items.length} local offline images; zero network requests.`)
                : activeDataset.records
                  ? activeDataset.records
                      .slice(0, 3)
                      .map((r, idx) => (
                        <div key={idx}>
                          {Object.entries(r)
                            .filter(([, v]) => !v.startsWith('data:image/'))
                            .map(([k, v]) => `${k}: ${v}`)
                            .join(' · ')}
                        </div>
                      ))
                  : activeDataset.items.slice(0, 6).join(' · ')}
            </div>
          )}

          {error ? (
            <p role="alert">{error}</p>
          ) : status ? (
            <p role="status" className="dialog-status-note">
              {status}
            </p>
          ) : (
            <p role="status" className="dialog-status-note">
              {s.selection.length ? tx(
                `当前已选 ${s.selection.length} 个图层 · 已绑定 ${boundCount} 个可刷新图层`,
                `${s.selection.length} selected · ${boundCount} refreshable layer(s)`,
              ) : tx(`当前页面 · ${boundCount} 个可刷新图层`, `Current page · ${boundCount} refreshable layer(s)`)}
            </p>
          )}

          <div className="sketch-dialog-actions">
            <button type="button" className="dialog-btn" onClick={onClose}>
              {tx('关闭', 'Close')}
            </button>
            <button
              type="button"
              className="dialog-btn"
              disabled={boundCount === 0 || mutationsBlocked}
              onClick={handleRefresh}
            >
              {s.selection.length ? tx('一键刷新数据', 'Refresh Data') : tx('刷新当前页数据', 'Refresh Page Data')}
            </button>
            {s.selection.length > 0 && <button type="button" className="dialog-btn" disabled={!boundCount || mutationsBlocked}
              onClick={() => {
                if (isMutationBlockedNow()) return
                try {
                  const count = detachSketchData(editor)
                  setError('')
                  setStatus(tx(`已断开 ${count} 个图层的数据绑定`, `Detached data from ${count} layer(s)`))
                } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
              }}>{tx('断开数据绑定', 'Detach Data')}</button>}
            <button
              type="button"
              className="dialog-btn primary"
              data-testid="sketch-data-apply"
              disabled={!activeDataset || mutationsBlocked}
              onClick={handlePopulate}
            >
              {overrideChildId
                ? tx('填充覆盖数据', 'Populate Override')
                : s.selection.length
                  ? tx('应用填充', 'Populate Selection')
                  : tx('插入数据图层', 'Insert Data Layer')}
            </button>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  )
}
