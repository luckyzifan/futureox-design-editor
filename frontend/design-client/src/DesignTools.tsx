import { PrototypeLogicBuilder } from './PrototypeLogicBuilder'
import { interactionsHeading, libraryPublishedLine, saveStyleButton, useProfessionalDialogText } from './professional-dialog-messages'
import { hasLogic } from './prototype-logic'
import { normalizePrototypeKey, type PrototypeTrigger } from './prototype-triggers'
import { validatePrototype } from './automation/interactions'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { ColorSwatchPicker } from './ColorInput'
import { DeferredPanel } from './deferred-panel'
import { loadPrototypePlayer, loadVariablesPanel } from './design-tools-loaders'
import { commitPendingEdits } from './pending-edits'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { uid, type DesignDocument } from './model'
import { sharedStyleValue } from './shared-style-value'
import {
  emptySystem,
  installLibrary,
  uninstallLibrary,
  librarySourceId,
  publishLibrary,
  verifyLibrary,
  prepareDesignLibrary,
  prepareSketchLibrary,
  variableValue,
} from './design-system'
import { importFileInWorker } from './import-file-worker'
import { download } from './persistence'
import type { Interaction, PrototypeAction, PrototypeOverflow, PrototypeScrollBehavior } from './prototype'
import { assignPrototypeScrollBehavior, hasSchemaExtras, readPrototypeScrollBehavior } from './prototype'
import { PrototypeFlowsPanel } from './PrototypeFlowsPanel'
import { addPrototypeFlow, outerPrototypeFrame, prototypeFlowsOnPage } from './prototype-flows'
import {
  DEVICE_FRAME_PRESETS,
  readPrototypeDevicePreset,
  smartAnimateMatchedLayers,
  writePrototypeDevicePreset,
  type DeviceFramePresetId,
} from './prototype-presentation'
import { jumpToNode } from './canvas-navigation'
import { ImportOwner, importStep } from './import-ownership'
import { SketchLibraryReplacement } from './SketchLibraryReplacement'

export type DesignToolsTab = 'variables' | 'styles' | 'libraries' | 'prototype'
import { registerLibrarySource, librarySource, editLibrary } from './sketch-library-links'

import { interfacePreference as sketchPreferences } from './interface-preference'

export function DesignTools({ editor, onClose, initialTab = 'variables', embedded = false, allowPrototype = true, onPresent }: { editor: Editor; onClose: () => void; initialTab?: DesignToolsTab; embedded?: boolean; allowPrototype?: boolean; onPresent?: (startNode?: string) => void }) {
  const { locale, tr } = useProfessionalDialogText()
  const { doc, selection, page } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot),
    system = doc.designSystem || emptySystem(),
    n = doc.nodes[selection[0]]
  const [requestedTab, setTab] = useState<DesignToolsTab>(initialTab),
    [name, setName] = useState(''),
    [version, setVersion] = useState(1),
    [preview, setPreview] = useState<{ startNode?: string } | null>(null),
    [error, setError] = useState('')
  const tab = !allowPrototype && requestedTab === 'prototype' ? 'variables' : requestedTab
  const file = useRef<HTMLInputElement>(null)
  const [imports] = useState(() => new ImportOwner())
  useEffect(() => { imports.activate(); return () => imports.dispose() }, [imports])
  useEffect(() => {
    const input = file.current
    const onCancel = () => imports.invalidate()
    input?.addEventListener('cancel', onCancel)
    return () => input?.removeEventListener('cancel', onCancel)
  })
  const dialog = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(backdrop, closeButton)
  const change = (label: string, fn: (s: ReturnType<typeof emptySystem>) => void) => {
    const before = editor.state.doc
    editor.change(label, (d) => {
      fn((d.designSystem ??= emptySystem()))
      // Paint styles carrying strokes/effects are a schema-12 facet.
      if (
        Object.values(d.designSystem?.styles || {}).some(
          (s) => s.kind === 'paint' && ((s.strokes?.length ?? 0) > 0 || (s.effects?.length ?? 0) > 0),
        )
      )
        d.schemaVersion = Math.max(d.schemaVersion, 12) as DesignDocument['schemaVersion']
    })
    setError(
      editor.state.doc === before && editor.state.message !== label ? editor.state.message : '',
    )
  }
  const parse = (kind: string, value: string) =>
    kind === 'number' || kind === 'timing' ? Number(value) : kind === 'boolean' ? value === 'true' : value
  const interaction = (index: number, fn: (e: Interaction) => void) =>
    editor.change('修改交互', (d) => {
      fn(d.prototype!.interactions[n.id][index])
      validatePrototype(d, d.prototype)
      if (Object.values(d.prototype!.interactions).some(events => events.some(e => hasLogic(e.actions)))) d.schemaVersion = Math.max(d.schemaVersion, 15) as DesignDocument['schemaVersion']
      if (
        Object.values(d.prototype?.interactions || {}).some((events) =>
          events.some((e) =>
            e.actions.some((a) => a.easingCurve || a.overlayPosition || hasSchemaExtras(a)),
          ),
        )
      )
        d.schemaVersion = Math.max(d.schemaVersion, 12) as DesignDocument['schemaVersion']
    })
  const action = (index: number, at: number, fn: (a: PrototypeAction) => void) =>
    interaction(index, (e) => fn(e.actions[at]))
  const setExtra = (a: PrototypeAction, key: keyof PrototypeAction, value: unknown) => {
    if (value === undefined || value === '') delete (a as Record<string, unknown>)[key]
    else (a as Record<string, unknown>)[key] = value
  }
  const close = () => { if (tab !== 'variables' || commitPendingEdits(editor)) onClose() }
  const accessibility = embedded
    ? { role: 'region' as const, 'aria-label': tr('原型属性') }
    : { role: 'dialog' as const, 'aria-modal': 'true' as const, 'aria-label': tr('设计系统与交互') }
  return (
    <>
      <div
        ref={embedded ? undefined : backdrop}
        className={embedded ? 'embedded-design-tools' : 'feature-backdrop'}
        onMouseDown={embedded ? undefined : (event) => { if (event.target === event.currentTarget) close() }}
      >
        <div ref={dialog} className="design-tools" {...accessibility} tabIndex={-1} onKeyDown={embedded ? undefined : (event) => modalKeyDown(event, close)}>
          {!embedded && <header>
            <strong>{tr('设计系统与交互')}</strong>
            <button ref={closeButton} type="button" className="dialog-close-btn" onClick={close}>
              {tr('关闭')}
            </button>
          </header>}
          {!embedded && <nav className="dialog-segmented design-tools-tabs">
            {[
              ['variables', '变量与主题'],
              ['styles', '共享样式'],
              ['libraries', '组件库'],
              ['prototype', '交互原型'],
            ].filter(([id]) => allowPrototype || id !== 'prototype').map(([id, label]) => (
              <button type="button" key={id} aria-pressed={tab === id} onClick={() => { if (tab !== 'variables' || commitPendingEdits(editor)) setTab(id as DesignToolsTab) }}>
                {tr(label)}
              </button>
            ))}
          </nav>}
          {error && <p role="alert">{tr(error)}</p>}
          {tab === 'variables' && <DeferredPanel key={`${doc.id}:${editor.sessionGeneration}`} load={loadVariablesPanel} locale={locale}
            component="variables-panel" panelProps={{ editor }}
            fallback={<p className="dialog-status-note" role="status">{locale === 'en' ? 'Loading panel…' : '正在加载面板…'}</p>} />}
          {tab === 'styles' && (
            <section className="design-tools-section">
              <div className="dialog-toolbar">
                <input
                  aria-label={tr('样式名称')}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tr('样式名称')}
                />
                {(['paint', 'text', 'effect'] as const).map((kind) => (
                  <button
                    type="button"
                    className="dialog-btn"
                    key={kind}
                    disabled={!n}
                    onClick={() =>
                      change('保存共享样式', (s) => {
                        s.styles[uid()] = {
                          name: name || `${n.name} ${kind}`,
                          kind,
                          // Paint styles archive the node's strokes/effects
                          // too (full Sketch layer style, schema 12).
                          ...(kind === 'paint' && (n.strokes.length || n.effects.length)
                            ? {
                                strokes: structuredClone(n.strokes),
                                effects: structuredClone(n.effects),
                              }
                            : {}),
                          value: structuredClone(sharedStyleValue(kind, n)),
                        }
                      })
                    }
                  >
                    {saveStyleButton(kind, locale)}
                  </button>
                ))}
              </div>
              {Object.entries(system.styles).length > 0 && (
                <div className="dialog-list">
                  {Object.entries(system.styles).map(([id, s]) => (
                    <div className="feature-row local-file-row" key={id}>
                      <strong style={{ flex: 1, minWidth: 0 }}>{s.name}</strong>
                      <span className="dialog-badge">{s.kind}</span>
                      <button
                        type="button"
                        className="dialog-btn"
                        disabled={!n}
                        onClick={() =>
                          editor.update(
                            selection,
                            (n) => {
                              n.styleRefs = {
                                ...n.styleRefs,
                                [s.kind === 'paint'
                                  ? 'fills'
                                  : s.kind === 'effect'
                                    ? 'effects'
                                    : 'textStyle']: id,
                              }
                              if (s.kind === 'paint') delete n.sketchLayerStyleOverridden
                            },
                            '应用共享样式',
                          )
                        }
                      >
                        {tr('应用')}
                      </button>
                      <button
                        type="button"
                        className="dialog-btn"
                        disabled={!n}
                        onClick={() =>
                          change('更新共享样式', (sys) => {
                            sys.styles[id].value = structuredClone(sharedStyleValue(s.kind, n))
                            if (s.kind === 'paint') {
                              sys.styles[id].strokes = structuredClone(n.strokes)
                              sys.styles[id].effects = structuredClone(n.effects)
                            }
                          })
                        }
                      >
                        {tr('用选中图层更新')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
          {tab === 'libraries' && (
            <section className="design-tools-section">
              <div className="dialog-card">
                <p className="dialog-status-note">
                  {tr('发布当前文档的组件为带版本与摘要的组件库；本地 .fig / .fd / .sketch 设计也能直接挂载为库快照；再次选择同名文件即更新版本并保留实例覆盖。')}
                </p>
                <div className="dialog-toolbar">
                  <input
                    aria-label={tr('组件库版本')}
                    type="number"
                    min={1}
                    value={version}
                    onChange={(e) => setVersion(Number(e.target.value))}
                  />
                  <button
                    type="button"
                    className="dialog-btn primary"
                    onClick={async () => {
                      try {
                        const p = await publishLibrary(doc, version)
                        download(
                          `${p.name}-v${version}.fdlib`,
                          new Blob([JSON.stringify(p)], { type: 'application/json' }),
                        )
                        setError('')
                      } catch (e) {
                        setError(String(e))
                      }
                    }}
                  >
                    {tr('发布组件库文件')}
                  </button>
                  <button type="button" className="dialog-btn" onClick={() => { imports.invalidate(); file.current?.click() }}>
                    {tr('导入 / 更新组件库')}
                  </button>
                  <SketchLibraryReplacement editor={editor}/>
                </div>
              </div>
              <input
                ref={file}
                hidden
                type="file"
                accept=".fdlib,.sketch,.fig,.fd"
                onChange={async (e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  const request = imports.begin(editor)
                  if (!f) return
                  try {
                    if (f.size > 32 * 1024 * 1024) throw new Error('组件库超过 32 MB')
                    const target = editor.state.doc
                    let warnings: string[] = []
                    const sourceFormat = /\.(fig|fd)$/i.exec(f.name)?.[1]?.toLowerCase()
                    const p = f.name.toLowerCase().endsWith('.sketch')
                      ? await importStep(request, async () => {
                          const imported = await importFileInWorker(f, f.name.replace(/\.sketch$/i,''), 'sketch-library', request.signal)
                          warnings = imported.warnings
                          return prepareSketchLibrary(imported.document, target)
                        })
                      : sourceFormat === 'fig' || sourceFormat === 'fd'
                        ? await importStep(request, async () => {
                            const bytes = await f.arrayBuffer()
                            const id = await librarySourceId(f.name)
                            const imported = await importFileInWorker(
                              bytes,
                              f.name.replace(/\.(fig|fd)$/i, ''),
                              sourceFormat,
                              request.signal,
                            )
                            warnings = imported.warnings
                            return prepareDesignLibrary({ ...imported.document, id }, target)
                          })
                        : await (async () => {
                            const source = await importStep(request, () => f.text())
                            return importStep(request, () => verifyLibrary(JSON.parse(source)))
                          })()
                    request.assertCurrent()
                    const result=editor.change('安装组件库', (d) => installLibrary(d, p, sourceFormat === 'fig' || sourceFormat === 'fd'))
                    if(f.name.toLowerCase().endsWith('.sketch') && result.status!=='rejected' &&
                      request.isCurrent() && editor.state.doc.designSystem?.libraries[p.id]?.digest===p.digest){
                      registerLibrarySource(editor,p.id,f)
                      editor.notify('安装组件库')
                    }
                    setError(editor.state.doc === target && editor.state.message !== '安装组件库' ? editor.state.message : warnings.join('；'))
                  } catch (e) {
                    if (request.isCurrent()) setError(e instanceof Error ? e.message : String(e))
                  }
                }}
              />
              {Object.values(system.libraries).length > 0 && (
                <div className="dialog-list">
                  {Object.entries(system.libraries).map(([library,l]) => (
                    <p className="local-file-row" style={{ margin: 0 }} key={l.digest}>
                      {libraryPublishedLine(l.name, l.version, l.componentIds.length, locale)}
                      {sketchPreferences.getSnapshot().uiMode==='sketch' &&
                        <button type="button" disabled={!librarySource(editor,library)} onClick={()=>{
                          close(); requestAnimationFrame(()=>editLibrary(editor,{category:'symbols',library,id:''}))
                        }}>{locale==='en'?'Edit Library':'编辑组件库'}</button>}
                      <button type="button" className="dialog-btn" onClick={() => {
                        try {
                          if (editor.state.page === l.pageId) {
                            const fallback = editor.state.doc.pages.find(page => page.id !== l.pageId)
                            if (fallback) editor.switchPage(fallback.id)
                          }
                          const result = editor.change('卸载组件库', draft => { uninstallLibrary(draft, library) })
                          if (result.status !== 'committed') setError(editor.state.message)
                          else setError('')
                        } catch (reason) {
                          setError(reason instanceof Error ? reason.message : String(reason))
                        }
                      }}>{locale === 'en' ? 'Uninstall' : '卸载组件库'}</button>
                    </p>
                  ))}
                </div>
              )}
            </section>
          )}
          {tab === 'prototype' && (
            <section>
              {n && (
                <>
                  {selection.length === 1 && n.kind === 'frame' && (
                    <>
                      <label className="labeled-select">
                        {tr('溢出滚动')}
                        <select aria-label={tr('溢出滚动')} value={n.prototypeOverflow ?? 'none'} disabled={n.locked}
                          onChange={event => {
                            const overflow = event.target.value as PrototypeOverflow
                            editor.updateProperties([n.id], frame => { frame.prototypeOverflow = overflow }, '设置原型溢出滚动')
                          }}>
                          <option value="none">{tr('不滚动')}</option>
                          <option value="horizontal">{tr('水平滚动')}</option>
                          <option value="vertical">{tr('垂直滚动')}</option>
                          <option value="both">{tr('双向滚动')}</option>
                        </select>
                      </label>
                      <label className="labeled-select">
                        {locale === 'en' ? 'Device frame' : '演示设备外框'}
                        <select
                          aria-label={locale === 'en' ? 'Device frame' : '演示设备外框'}
                          value={readPrototypeDevicePreset(doc, n)}
                          disabled={n.locked}
                          onChange={event => {
                            const preset = event.target.value as DeviceFramePresetId
                            editor.change('设置演示设备外框', draft => {
                              const frame = draft.nodes[n.id]
                              if (frame) writePrototypeDevicePreset(draft, frame, preset)
                            })
                          }}
                        >
                          <option value="none">{locale === 'en' ? 'No device frame' : '无设备外框'}</option>
                          <option value="auto">{locale === 'en' ? 'Auto-fit frame' : '自动匹配画板尺寸'}</option>
                          {DEVICE_FRAME_PRESETS.filter(p => p.id !== 'none').map(preset => (
                            <option key={preset.id} value={preset.id}>
                              {locale === 'en' ? preset.en : preset.zh}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}
                  {selection.length === 1 && outerPrototypeFrame(doc, n.id) && outerPrototypeFrame(doc, n.id) !== n.id && <label className="labeled-select">
                    {locale === 'en' ? 'Scroll behavior' : '滚动定位'}
                    <select aria-label={locale === 'en' ? 'Scroll behavior' : '滚动定位'} data-testid="prototype-scroll-behavior" value={readPrototypeScrollBehavior(n)} disabled={n.locked}
                      onChange={event => {
                        const behavior = event.target.value as PrototypeScrollBehavior
                        editor.updateProperties([n.id], layer => { assignPrototypeScrollBehavior(layer, behavior) }, '设置滚动定位行为')
                      }}>
                      <option value="scroll">{locale === 'en' ? 'Scroll with parent' : '随内容滚动'}</option>
                      <option value="fixed">{locale === 'en' ? 'Fixed' : '固定位置'}</option>
                      <option value="sticky">{locale === 'en' ? 'Sticky' : '吸顶'}</option>
                    </select>
                  </label>}
                  <h3>{interactionsHeading(n.name, locale)}</h3>
                  <button
                    type="button"
                    onClick={() =>
                      editor.change('添加交互', (d) => {
                        d.prototype ??= { interactions: {} }
                          const start = outerPrototypeFrame(d, n.id)
                          if (start && !d.nodes[start].locked && prototypeFlowsOnPage(d, page).length === 0)
                            addPrototypeFlow(d, page, start)
                        ;(d.prototype.interactions[n.id] ??= []).push({
                          trigger: 'click',
                          actions: [
                            {
                              kind: 'navigate',
                              target:
                                doc.pages.flatMap((p) => p.children).find((id) => id !== n.id) ||
                                n.id,
                              /* Empty transition style is smart animate. 300ms ease-out matches a restrained Figma default. */
                              durationMs: 300,
                              easingCurve: 'ease-out',
                            },
                          ],
                        })
                        d.schemaVersion = Math.max(d.schemaVersion, 12) as DesignDocument['schemaVersion']
                      })
                    }
                  >
                    {tr('添加交互')}
                  </button>
                  {(doc.prototype?.interactions[n.id] || []).map((e, i) => (
                    <div className="interaction-card" key={i}>
                      <select
                        aria-label={tr('交互触发')}
                        value={e.trigger}
                        onChange={(ev) =>
                          interaction(i, (e) => {
                            const next = ev.target.value as PrototypeTrigger
                            e.trigger = next
                            if (next === 'after-delay') e.delayMs ??= 0
                            else delete e.delayMs
                            if (next === 'key') e.key = normalizePrototypeKey(e.key) ?? 'Enter'
                            else delete e.key
                            if (next !== 'while-hovering' && next !== 'while-pressing') delete e.endActions
                          })
                        }
                      >
                        {([
                          ['click', '点击'],
                          ['drag', '拖动'],
                          ['mouse-down', '鼠标按下'],
                          ['mouse-up', '鼠标松开'],
                          ['hover', '鼠标移入'],
                          ['leave', '鼠标移出'],
                          ['while-hovering', '悬停期间'],
                          ['while-pressing', '按住期间'],
                          ['key', '键盘/手柄'],
                          ['after-delay', '延迟后'],
                        ] as const).map(([t, label]) => (
                          <option key={t} value={t}>{tr(label)}</option>
                        ))}
                      </select>
                      {e.trigger === 'key' && (
                        <>
                          <input
                            aria-label={tr('按键')}
                            readOnly
                            value={e.key?.startsWith('Gamepad:') ? '' : (e.key || 'Enter')}
                            onKeyDown={(ev) => {
                              ev.preventDefault()
                              ev.stopPropagation()
                              const key = normalizePrototypeKey(ev.key)
                              if (key && !key.startsWith('Gamepad:')) interaction(i, (event) => { event.key = key })
                            }}
                          />
                          <input
                            aria-label={tr('手柄按钮')}
                            type="number"
                            min={0}
                            max={16}
                            value={e.key?.startsWith('Gamepad:') ? e.key.slice('Gamepad:'.length) : ''}
                            onChange={(ev) => interaction(i, (event) => {
                              if (ev.target.value === '') { event.key = 'Enter'; return }
                              const button = Number(ev.target.value)
                              if (Number.isInteger(button) && button >= 0 && button <= 16) event.key = `Gamepad:${button}`
                            })}
                          />
                        </>
                      )}
                      {(e.trigger === 'while-hovering' || e.trigger === 'while-pressing') && (
                        <div className="feature-row">
                          <span>{e.trigger === 'while-hovering' ? tr('移出时') : tr('松开时')}</span>
                          <button type="button" onClick={() => interaction(i, (event) => { (event.endActions ??= []).push({ kind: 'back' }) })}>
                            {tr('添加结束动作')}
                          </button>
                          {(e.endActions || []).map((endAction, endIndex) => (
                            <span key={endIndex}>
                              <select
                                aria-label={e.trigger === 'while-hovering' ? tr('移出时') : tr('松开时')}
                                value={endAction.kind}
                                onChange={(ev) => interaction(i, (event) => {
                                  const kind = ev.target.value as PrototypeAction['kind']
                                  event.endActions![endIndex] = {
                                    kind,
                                    target: kind === 'navigate' || kind === 'overlay' || kind === 'scroll-to' ? n.id : undefined,
                                  }
                                })}
                              >
                                {[['back', '返回'], ['close-overlay', '关闭浮层'], ['navigate', '跳转到']].map(([kind, label]) => (
                                  <option key={kind} value={kind}>{tr(label)}</option>
                                ))}
                              </select>
                              {endAction.kind === 'navigate' && (
                                <select
                                  aria-label={tr('动作目标')}
                                  value={endAction.target || ''}
                                  onChange={(ev) => interaction(i, (event) => { event.endActions![endIndex].target = ev.target.value })}
                                >
                                  {Object.values(doc.nodes).filter(node => node.kind === 'frame').map(node => (
                                    <option key={node.id} value={node.id}>{node.name}</option>
                                  ))}
                                </select>
                              )}
                              <button type="button" aria-label={tr('删除结束动作')} onClick={() => interaction(i, (event) => {
                                event.endActions = event.endActions?.filter((_, index) => index !== endIndex)
                                if (!event.endActions?.length) delete event.endActions
                              })}>{tr('删除')}</button>
                            </span>
                          ))}
                        </div>
                      )}
                      {e.trigger === 'after-delay' && (
                        <input
                          aria-label={tr('延迟毫秒')}
                          type="number"
                          min={0}
                          value={e.delayMs || 0}
                          onChange={(ev) =>
                            interaction(i, (e) => {
                              e.delayMs = Number(ev.target.value)
                            })
                          }
                        />
                      )}
                      <label>
                        {tr('条件')}
                        <select
                          aria-label={tr('条件变量')}
                          value={e.condition?.variable || ''}
                          onChange={(ev) =>
                            interaction(i, (e) => {
                              e.condition = ev.target.value
                                ? {
                                    variable: ev.target.value,
                                    equals: variableValue(system, ev.target.value),
                                  }
                                : undefined
                            })
                          }
                        >
                          <option value="">{tr('始终执行')}</option>
                          {Object.entries(system.variables).map(([id, v]) => (
                            <option key={id} value={id}>
                              {v.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {e.condition && (
                        <input
                          aria-label={tr('条件等于')}
                          value={String(e.condition.equals)}
                          onChange={(ev) =>
                            interaction(i, (e) => {
                              e.condition!.equals = parse(
                                system.variables[e.condition!.variable].kind,
                                ev.target.value,
                              )
                            })
                          }
                        />
                      )}
                      <PrototypeLogicBuilder doc={doc} pageId={page} event={e} onChange={actions => interaction(i, e => { e.actions = actions })}/>
                      {e.actions.map((a, j) => a.kind === 'if' || a.expression ? null : (
                        <div className="feature-row" key={j}>
                          <select
                            aria-label={tr('交互动作')}
                            value={a.kind}
                            onChange={(ev) =>
                              interaction(i, (e) => {
                                e.actions[j] = {
                                  kind: ev.target.value as PrototypeAction['kind'],
                                  target:
                                    ev.target.value === 'set-variable'
                                      ? Object.keys(system.variables)[0]
                                      : n.id,
                                  ...(ev.target.value === 'media' ? { mediaAction: 'toggle' as const } : {}),
                                  value:
                                    ev.target.value === 'set-variable' &&
                                    Object.keys(system.variables).length
                                      ? variableValue(system, Object.keys(system.variables)[0])
                                      : ev.target.value === 'set-visibility'
                                        ? 'toggle'
                                        : undefined,
                                }
                              })
                            }
                          >
                            {[
                              ['navigate', '跳转到'],
                              ['overlay', '打开浮层'],
                              ['back', '返回'],
                              ['close-overlay', '关闭浮层'],
                              ['scroll-to', '滚动到'],
                              ['set-variable', '设置变量'],
                              ['set-visibility', '图层显隐'],
                              ['media', '媒体控制'],
                            ].map(([k, label]) => (
                              <option key={k} value={k}>{tr(label)}</option>
                            ))}
                          </select>
                          {!['back', 'close-overlay'].includes(a.kind) && (
                            <select
                              aria-label={tr('动作目标')}
                              value={a.target || ''}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  e.actions[j].target = ev.target.value
                                  if (a.kind === 'set-variable')
                                    e.actions[j].value = variableValue(system, ev.target.value)
                                })
                              }
                            >
                              {a.kind === 'set-variable'
                                ? Object.entries(system.variables).map(([id, v]) => (
                                    <option key={id} value={id}>
                                      {v.name}
                                    </option>
                                  ))
                                : Object.values(doc.nodes)
                                    .filter(
                                      (x) =>
                                        !x.instanceOrigin &&
                                        (x.kind === 'frame' ||
                                          x.id === n.id ||
                                          ['scroll-to', 'set-visibility', 'media'].includes(a.kind)),
                                    )
                                    .map((x) => (
                                      <option key={x.id} value={x.id}>
                                        {x.name}
                                      </option>
                                    ))}
                            </select>
                          )}
                          {['navigate', 'overlay', 'scroll-to'].includes(a.kind) && a.target && doc.nodes[a.target] && (
                            <button type="button" aria-label={tr('跳转到目标')} onClick={() => {
                              const host = document.querySelector('[data-testid=canvas]')
                              jumpToNode(editor, a.target!, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })
                            }}>{tr('跳转到目标')}</button>
                          )}
                          {a.kind === 'set-visibility' && (
                            <select
                              aria-label={locale === 'en' ? 'Visibility mode' : '显隐动作'}
                              value={a.value === true || a.value === 'show' ? 'show' : a.value === false || a.value === 'hide' ? 'hide' : 'toggle'}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  e.actions[j].value = ev.target.value
                                })
                              }
                            >
                              <option value="toggle">{locale === 'en' ? 'Toggle' : '切换显隐'}</option>
                              <option value="show">{locale === 'en' ? 'Show' : '显示'}</option>
                              <option value="hide">{locale === 'en' ? 'Hide' : '隐藏'}</option>
                            </select>
                          )}
                          {a.kind === 'set-variable' && a.target && system.variables[a.target] && (
                            <input
                              aria-label={tr('变量新值')}
                              value={String(a.value ?? '')}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  e.actions[j].value = parse(
                                    system.variables[a.target!].kind,
                                    ev.target.value,
                                  )
                                })
                              }
                            />
                          )}
                          {['navigate','back'].includes(a.kind) && <select aria-label={tr('过渡方式')} value={a.transitionStyle ?? ''} onChange={ev=>action(i,j,x=>{x.transitionStyle=(ev.target.value || undefined) as PrototypeAction['transitionStyle']})}>
                            <option value="">{tr('智能动画')}</option><option value="dissolve">{tr('溶解（透明度）')}</option><option value="none">{locale === 'en' ? 'Instant' : '即时'}</option><option value="slide-left">{tr('从左滑入')}</option><option value="slide-right">{tr('从右滑入')}</option><option value="slide-top">{tr('从上滑入')}</option><option value="slide-bottom">{tr('从下滑入')}</option>
                          </select>}
                          {a.kind === 'navigate' && !a.transitionStyle && a.target && (() => {
                            const { matchedNames } = smartAnimateMatchedLayers(doc, outerPrototypeFrame(doc, n.id), a.target)
                            return <div className="smart-animate-badge" data-testid="smart-animate-match-badge"
                              title={matchedNames.slice(0, 6).join(', ') || undefined}>
                              {locale === 'en' ? `Unique same-named layers (${matchedNames.length})` : `唯一同名图层（${matchedNames.length}）`}
                            </div>
                          })()}
                          <label className="prototype-inline-field">
                            <span>{locale === 'en' ? 'Duration (ms)' : '时长 (ms)'}</span>
                            <input
                              aria-label={tr('过渡毫秒')}
                              type="number"
                              min={0}
                              max={10000}
                              value={a.durationMs || 0}
                              disabled={a.transitionStyle === 'none' || !!a.transitionDurationVar}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  e.actions[j].durationMs = Number(ev.target.value)
                                })
                              }
                            />
                          </label>
                          <label className="prototype-inline-field">
                            <span>{locale === 'en' ? 'Easing' : '缓动'}</span>
                            <select
                              aria-label={tr('过渡曲线')}
                              value={a.easingCurve || ''}
                              disabled={a.transitionStyle === 'none' || !!a.transitionEasingVar}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  e.actions[j].easingCurve =
                                    (ev.target.value || undefined) as PrototypeAction['easingCurve']
                                })
                              }
                            >
                              <option value="">{tr('线性')}</option>
                              <option value="ease-in">{tr('缓入')}</option>
                              <option value="ease-out">{tr('缓出')}</option>
                              <option value="ease-in-out">{tr('缓入缓出')}</option>
                              <option value="spring">{tr('弹簧')}</option>
                            </select>
                          </label>
                          {a.transitionStyle !== 'none' && ['navigate', 'back', 'overlay', 'scroll-to'].includes(a.kind) &&
                            ([
                              ['timing', 'transitionDurationVar', locale === 'en' ? 'Timing variable' : '时长变量'],
                              ['easing', 'transitionEasingVar', locale === 'en' ? 'Easing variable' : '缓动变量'],
                            ] as const).map(([kind, key, label]) => {
                              const compatible = Object.entries(system.variables).filter(([id, variable]) => variable.kind === kind || id === a[key])
                              if (!compatible.length) return null
                              return <select key={key} aria-label={label} value={a[key] || ''}
                                onChange={event => action(i, j, x => setExtra(x, key, event.target.value))}>
                                <option value="">{label}</option>
                                {compatible.map(([id, variable]) => <option key={id} value={id}>{variable.name}</option>)}
                              </select>
                            })}
                          {a.kind === 'overlay' && (
                            <div className="overlay-position-editor">
                              <label className="prototype-inline-field">
                                <span>{locale === 'en' ? 'Position' : '浮层位置'}</span>
                                <select
                                  aria-label={tr('浮层位置')}
                                  value={a.overlayPosition?.origin || 'center'}
                                  onChange={(ev) =>
                                    interaction(i, (e) => {
                                      const origin = ev.target.value as NonNullable<
                                        NonNullable<PrototypeAction['overlayPosition']>['origin']
                                      >
                                      const previous = a.overlayPosition
                                      e.actions[j].overlayPosition = {
                                        ...previous,
                                        origin,
                                        x: origin === 'manual' ? (previous?.x ?? 0) : undefined,
                                        y: origin === 'manual' ? (previous?.y ?? 0) : undefined,
                                        padding: previous?.padding ?? 24,
                                        background: previous?.background ?? true,
                                      }
                                    })
                                  }
                                >
                                  {[
                                    ['center', '居中'],
                                    ['top-left', '左上'],
                                    ['top-center', '上中'],
                                    ['top-right', '右上'],
                                    ['middle-left', '左中'],
                                    ['middle-right', '右中'],
                                    ['bottom-left', '左下'],
                                    ['bottom-center', '下中'],
                                    ['bottom-right', '右下'],
                                    ['manual', '手动'],
                                  ].map(([value, label]) => (
                                    <option key={value} value={value}>
                                      {tr(label)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {a.overlayPosition?.origin === 'manual' && (
                                <>
                                  <input
                                    aria-label={tr('浮层 X 偏移')}
                                    type="number"
                                    value={a.overlayPosition.x ?? 0}
                                    onChange={(ev) =>
                                      interaction(i, (e) => {
                                        e.actions[j].overlayPosition!.x = Number(ev.target.value)
                                      })
                                    }
                                  />
                                  <input
                                    aria-label={tr('浮层 Y 偏移')}
                                    type="number"
                                    value={a.overlayPosition.y ?? 0}
                                    onChange={(ev) =>
                                      interaction(i, (e) => {
                                        e.actions[j].overlayPosition!.y = Number(ev.target.value)
                                      })
                                    }
                                  />
                                </>
                              )}
                              <label className="check-row">
                                <input
                                  type="checkbox"
                                  aria-label={tr('浮层背景遮罩')}
                                  checked={a.overlayPosition?.background ?? true}
                                  onChange={(ev) =>
                                    interaction(i, (e) => {
                                      e.actions[j].overlayPosition ??= {
                                        origin: 'center',
                                        padding: 24,
                                        background: true,
                                      }
                                      e.actions[j].overlayPosition!.background = ev.target.checked
                                    })
                                  }
                                />
                                {tr('背景遮罩')}
                              </label>
                              {(a.overlayPosition?.background ?? true) && <div className="overlay-backdrop-row">
                                <label>
                                  {locale === 'en' ? 'Backdrop' : '遮罩色'}
                                  <ColorSwatchPicker
                                    label={locale === 'en' ? 'Overlay backdrop color' : '浮层遮罩颜色'}
                                    value={a.overlayPosition?.backgroundColor ?? '#000000'}
                                    onChange={color => interaction(i, e => {
                                      e.actions[j].overlayPosition ??= { origin: 'center', padding: 24, background: true }
                                      e.actions[j].overlayPosition.backgroundColor = color
                                      if (e.actions[j].overlayPosition.backgroundOpacity === undefined) e.actions[j].overlayPosition.backgroundOpacity = 0.333
                                    })}
                                  />
                                </label>
                                <label>
                                  {locale === 'en' ? 'Opacity %' : '透明度 %'}
                                  <input type="number" min={0} max={100} step={1} aria-label={locale === 'en' ? 'Overlay backdrop opacity' : '浮层遮罩透明度'}
                                    value={Math.round((a.overlayPosition?.backgroundOpacity ?? 0.333) * 100)}
                                    onChange={ev => interaction(i, e => {
                                      e.actions[j].overlayPosition ??= { origin: 'center', padding: 24, background: true }
                                      const opacity = Number(ev.target.value) / 100
                                      e.actions[j].overlayPosition.backgroundOpacity = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 0.333
                                    })} />
                                </label>
                              </div>}
                              <label className="check-row">
                                <input type="checkbox" aria-label={locale === 'en' ? 'Close when clicking outside' : '点击外部关闭浮层'}
                                  checked={a.overlayPosition?.closeOnOutsideClick === true}
                                  onChange={ev => interaction(i, e => {
                                    e.actions[j].overlayPosition ??= { origin: 'center', padding: 24, background: true }
                                    if (ev.target.checked) e.actions[j].overlayPosition.closeOnOutsideClick = true
                                    else delete e.actions[j].overlayPosition.closeOnOutsideClick
                                  })} />
                                {locale === 'en' ? 'Close when clicking outside' : '点击外部关闭'}
                              </label>
                            </div>
                          )}
                          <details className="action-advanced">
                            <summary>{tr('高级')}</summary>
                            <div className="feature-row">
                              <select
                                aria-label={tr('媒体命令')}
                                value={a.mediaAction || ''}
                                onChange={(ev) =>
                                  action(i, j, (x) =>
                                    setExtra(x, 'mediaAction', ev.target.value || undefined),
                                  )
                                }
                              >
                                <option value="">{tr('无媒体命令')}</option>
                                {[
                                  ['play', '播放'],
                                  ['pause', '暂停'],
                                  ['toggle', '播放/暂停'],
                                  ['stop', '停止'],
                                  ['seek', '跳转到时间'],
                                  ['forward', '快进'],
                                  ['rewind', '快退'],
                                  ['mute', '静音'],
                                  ['unmute', '取消静音'],
                                  ['toggle-mute', '切换静音'],
                                  ['previous', '上一个'],
                                  ['next', '下一个'],
                                ].map(([value, label]) => (
                                  <option key={value} value={value}>
                                    {tr(label)}
                                  </option>
                                ))}
                              </select>
                              {(
                                [
                                  ['mediaSkipByAmount', '快进退秒数'],
                                  ['mediaSkipToTime', '跳转到秒'],
                                ] as const
                              ).map(([key, label]) => (
                                <input
                                  key={key}
                                  aria-label={tr(label)}
                                  type="number"
                                  min={0}
                                  max={1000000}
                                  step={0.1}
                                  placeholder={tr(label)}
                                  value={a[key] ?? ''}
                                  onChange={(ev) =>
                                    action(i, j, (x) => {
                                      const v =
                                        ev.target.value === '' ? undefined : Number(ev.target.value)
                                      if (
                                        v === undefined ||
                                        (Number.isFinite(v) && v >= 0 && v <= 1e6)
                                      )
                                        setExtra(x, key, v)
                                    })
                                  }
                                />
                              ))}
                            </div>
                            <div className="feature-row">
                              {(
                                [
                                  ['transitionShouldSmartAnimate', '智能动画'],
                                  ['transitionOverridesEnabled', '启用过渡覆盖'],
                                  ['transitionPreserveScroll', '保留滚动位置'],
                                  ['transitionResetScrollPosition', '重置滚动位置'],
                                  ['transitionResetInteractiveComponents', '重置交互组件'],
                                ] as const
                              ).map(([key, label]) => (
                                <label className="check-row" key={key}>
                                  <input
                                    type="checkbox"
                                    aria-label={tr(label)}
                                    checked={a[key] ?? (key === 'transitionShouldSmartAnimate')}
                                    onChange={(ev) =>
                                      action(i, j, (x) =>
                                        setExtra(x, key, key === 'transitionShouldSmartAnimate' ? ev.target.checked : ev.target.checked ? true : undefined),
                                      )
                                    }
                                  />
                                  {tr(label)}
                                </label>
                              ))}
                            </div>
                            <div className="feature-row">
                              <select
                                aria-label={tr('过渡时长变量')}
                                value={a.transitionDurationVar || ''}
                                onChange={(ev) =>
                                  action(i, j, (x) =>
                                    setExtra(x, 'transitionDurationVar', ev.target.value || undefined),
                                  )
                                }
                              >
                                <option value="">{tr('无时长变量')}</option>
                                {Object.entries(system.variables)
                                  .filter(([, v]) => v.kind === 'number')
                                  .map(([id, v]) => (
                                    <option key={id} value={id}>
                                      {v.name}
                                    </option>
                                  ))}
                              </select>
                              <select
                                aria-label={tr('过渡曲线变量')}
                                value={a.transitionEasingVar || ''}
                                onChange={(ev) =>
                                  action(i, j, (x) =>
                                    setExtra(x, 'transitionEasingVar', ev.target.value || undefined),
                                  )
                                }
                              >
                                <option value="">{tr('无曲线变量')}</option>
                                {Object.entries(system.variables).map(([id, v]) => (
                                  <option key={id} value={id}>
                                    {v.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="feature-row">
                              <select
                                aria-label={tr('目标变量')}
                                value={a.targetVariable || ''}
                                onChange={(ev) =>
                                  action(i, j, (x) => {
                                    setExtra(x, 'targetVariable', ev.target.value || undefined)
                                    const v = ev.target.value
                                      ? system.variables[ev.target.value]
                                      : undefined
                                    const modes = v
                                      ? system.collections[v.collection]?.modes
                                      : undefined
                                    if (x.targetVariableModeId && !modes?.includes(x.targetVariableModeId))
                                      delete x.targetVariableModeId
                                  })
                                }
                              >
                                <option value="">{tr('无目标变量')}</option>
                                {Object.entries(system.variables).map(([id, v]) => (
                                  <option key={id} value={id}>
                                    {v.name}
                                  </option>
                                ))}
                              </select>
                              {a.targetVariable && system.variables[a.targetVariable] && (
                                <select
                                  aria-label={tr('目标变量模式')}
                                  value={a.targetVariableModeId || ''}
                                  onChange={(ev) =>
                                    action(i, j, (x) =>
                                      setExtra(x, 'targetVariableModeId', ev.target.value || undefined),
                                    )
                                  }
                                >
                                  <option value="">{tr('默认模式')}</option>
                                  {(
                                    system.collections[
                                      system.variables[a.targetVariable].collection
                                    ]?.modes || []
                                  ).map((m) => (
                                    <option key={m} value={m}>
                                      {m}
                                    </option>
                                  ))}
                                </select>
                              )}
                              {(
                                [
                                  ['targetVariableSetId', '变量集 ID'],
                                  ['targetVariableSetKey', '变量集键'],
                                ] as const
                              ).map(([key, label]) => (
                                <input
                                  key={key}
                                  aria-label={tr(label)}
                                  placeholder={tr(label)}
                                  value={a[key] ?? ''}
                                  onChange={(ev) =>
                                    action(i, j, (x) => setExtra(x, key, ev.target.value || undefined))
                                  }
                                />
                              ))}
                            </div>
                            <div className="feature-row">
                              {(
                                [
                                  ['id', '变量数据 id'],
                                  ['modeId', '变量数据 modeId'],
                                ] as const
                              ).map(([field, label]) => (
                                <input
                                  key={field}
                                  aria-label={tr(label)}
                                  placeholder={tr(label)}
                                  value={String(a.targetVariableData?.[field] ?? '')}
                                  onChange={(ev) =>
                                    action(i, j, (x) => {
                                      const next: Record<string, unknown> = {
                                        ...(x.targetVariableData || {}),
                                      }
                                      if (ev.target.value) next[field] = ev.target.value
                                      else delete next[field]
                                      x.targetVariableData = Object.keys(next).length
                                        ? (next as PrototypeAction['targetVariableData'])
                                        : undefined
                                    })
                                  }
                                />
                              ))}
                            </div>
                          </details>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          interaction(i, (e) => {
                            e.actions.push({ kind: 'back' })
                          })
                        }
                      >
                        {tr('添加动作')}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          editor.change('删除交互', (d) => {
                            d.prototype!.interactions[n.id].splice(i, 1)
                          })
                        }
                      >
                        {tr('删除交互')}
                      </button>
                    </div>
                  ))}
                </>
              )}
              <PrototypeFlowsPanel editor={editor} doc={doc} pageId={page} selection={selection}
                onPreview={startNode => onPresent ? onPresent(startNode) : setPreview({ startNode })} />
            </section>
          )}
        </div>
      </div>
      {allowPrototype && !onPresent && preview && <DeferredPanel load={loadPrototypePlayer} locale={locale} component="prototype-player"
        panelProps={{ document: doc, presentation: true, startNode: preview.startNode, pageId: page, onClose: () => setPreview(null) }} fallback={null} />}
    </>
  )
}
