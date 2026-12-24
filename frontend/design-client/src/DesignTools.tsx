import { PrototypeLogicBuilder } from './PrototypeLogicBuilder'
import { PrototypeOpenLinkEditor } from './PrototypeOpenLinkEditor'
import { MenuSelect } from './MenuSelect'
import { interactionsHeading, saveStyleButton, useProfessionalDialogText } from './professional-dialog-messages'
import { hasLogic } from './prototype-logic'
import { normalizePrototypeKey, type PrototypeTrigger } from './prototype-triggers'
import { validatePrototype } from './automation/interactions'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { useInterfacePreferences } from './interface-preference'
import { applySharedStyleInDraft, type SharedStyleField } from './shared-style-apply'
import { ColorSwatchPicker } from './ColorInput'
import { DeferredPanel } from './deferred-panel'
import { loadPrototypePlayer, loadVariablesPanel } from './design-tools-loaders'
import { commitPendingEdits } from './pending-edits'
import { useMemo, useRef, useState } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import type { Editor } from './engine'
import { hasExtendedPrototypeTriggers, uid, type DesignDocument } from './model'
import { variableVisibleForBinding } from './variable-editing'
import { sharedStyleValue } from './shared-style-value'
import {
  captureNodeStyleBindings,
  emptySystem,
  styleBindableSlots,
  variableValue,
} from './design-system'
import { download } from './persistence'
import type { Interaction, PrototypeAction, PrototypeEasing, PrototypeOverflow, PrototypeScrollBehavior, SpringPreset } from './prototype'
import { assignPrototypeScrollBehavior, editablePrototypeWireInteractions, isPrototypeVariableModeAction, parseBezierEasing, prototypeActionVariableTarget, prototypeCanvasInteractions, prototypeNeedsSchema12, readPrototypeScrollBehavior, SPRING_PRESETS } from './prototype'
import { prototypeNeedsSchema38 } from './schema-features'
import { PrototypeFlowsPanel } from './PrototypeFlowsPanel'
import { addPrototypeFlow, defaultPrototypeNavigateTarget, outerPrototypeFrame, prototypeFlowsOnPage, topLevelPrototypeTargets } from './prototype-flows'
import {
  DEVICE_FRAME_PRESETS,
  readPrototypeDevicePreset,
  smartAnimateMatchedLayers,
  writePrototypeDevicePreset,
  type DeviceFramePresetId,
} from './prototype-presentation'
import { jumpToNode } from './canvas-navigation'
import { SketchLibraryReplacement } from './SketchLibraryReplacement'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { exportPublishedLibrary } from './sketch-library-operations'

export type DesignToolsTab = 'variables' | 'styles' | 'libraries' | 'prototype'

const PROTOTYPE_ACTION_SELECT_VALUES = new Set([
  'navigate','swap-with','overlay','swap-overlay','change-to','open-link','back','close-overlay',
  'scroll-to','set-variable','set-variable-mode','set-visibility','media',
  'play-animation','pause-animation','stop-animation',
])

function includeTargetNode(
  doc: DesignDocument,
  nodes: DesignDocument['nodes'][string][],
  target: string | undefined,
) {
  if (!target || nodes.some(node => node.id === target)) return nodes
  const current = doc.nodes[target]
  return current ? [...nodes, current] : nodes
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

const PROTOTYPE_TRANSITION_ACTION_FIELDS = [
  'transitionStyle', 'durationMs', 'easingCurve', 'springPreset', 'springParams',
  'transitionShouldSmartAnimate', 'transitionOverridesEnabled', 'transitionPreserveScroll',
  'transitionResetScrollPosition', 'transitionResetInteractiveComponents',
  'transitionResetVideoPosition', 'transitionDurationVar', 'transitionEasingVar',
] as const

function prototypeTransitionFields(action: PrototypeAction): Partial<PrototypeAction> {
  const fields: Partial<PrototypeAction> = {}
  for (const key of PROTOTYPE_TRANSITION_ACTION_FIELDS) {
    const value = action[key]
    if (value !== undefined) (fields as Record<string, unknown>)[key] = value
  }
  return fields
}

function commonPrototypeValue<T>(values: readonly T[]): T | 'mixed' {
  return values.length > 0 && values.every(value => Object.is(value, values[0])) ? values[0] : 'mixed'
}

function appendDefaultPrototypeInteraction(doc: DesignDocument, page: string, nodeId: string) {
  const start = outerPrototypeFrame(doc, nodeId)
  if (start && !doc.nodes[start].locked && prototypeFlowsOnPage(doc, page).length === 0)
    addPrototypeFlow(doc, page, start)
  const defaultTarget = defaultPrototypeNavigateTarget(doc, page, nodeId)
  const actions: PrototypeAction[] = [{
    kind: 'navigate',
    ...(defaultTarget ? { target: defaultTarget } : {}),
    /* An omitted target is Figma's explicit "None" destination; empty transition style is smart animate. 300ms ease-out matches a restrained Figma default. */
    durationMs: 300,
    easingCurve: 'ease-out',
  }]
  editablePrototypeWireInteractions(doc, nodeId).push({ trigger: 'click', actions })
  doc.schemaVersion = Math.max(doc.schemaVersion, 12) as DesignDocument['schemaVersion']
}

function prototypeFeatureDocument(doc: DesignDocument, nodeId: string, events: Interaction[]): DesignDocument {
  if (events === doc.prototype?.interactions[nodeId]) return doc
  return {
    ...doc,
    prototype: {
      ...(doc.prototype ?? { interactions: {} }),
      interactions: { ...(doc.prototype?.interactions ?? {}), [nodeId]: events },
    },
  }
}

function styleKindBadgeLabel(kind: string, locale: 'zh-CN' | 'en'): string {
  if (locale === 'en') {
    if (kind === 'paint') return 'Fill'
    if (kind === 'text') return 'Text'
    if (kind === 'effect') return 'Effect'
    if (kind === 'grid') return 'Grid'
    return kind
  }
  if (kind === 'paint') return '填充样式'
  if (kind === 'text') return '文字样式'
  if (kind === 'effect') return '效果样式'
  if (kind === 'grid') return '网格样式'
  return kind
}

function styleFieldForKind(kind: string): SharedStyleField {
  return kind === 'paint' ? 'fills' : kind === 'effect' ? 'effects' : kind === 'grid' ? 'layoutGrids' : 'textStyle'
}

function clearRemovedStyleRefs(refs: Record<string, string>, styleId: string): string[] {
  const removed: string[] = []
  for (const [refField, refId] of Object.entries(refs)) {
    if (refId !== styleId) continue
    delete refs[refField]
    removed.push(refField)
  }
  return removed
}

export function DesignTools({ editor, onClose, initialTab = 'variables', embedded = false, allowPrototype = true, onPresent }: { editor: Editor; onClose: () => void; initialTab?: DesignToolsTab; embedded?: boolean; allowPrototype?: boolean; onPresent?: (startNode?: string) => void }) {
  const { locale, tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const { doc, selection, page } = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, selection: panel.selection, page: panel.page }),
  ),
    system = doc.designSystem || emptySystem(),
    n = doc.nodes[selection[0]]
  const selectedNodes = selection.map(id => doc.nodes[id]).filter((node): node is DesignDocument['nodes'][string] => !!node)
  const prototypeInteractionList = n ? prototypeCanvasInteractions(doc, n.id, true) || [] : []
  const { frameNodes, componentNodes, nonInstanceNodes, topLevelTargets } = useMemo(() => {
    const pageNodeIds = new Set<string>()
    const walk = (id: string) => {
      if (pageNodeIds.has(id)) return
      const node = doc.nodes[id]
      if (!node) return
      pageNodeIds.add(id)
      for (const child of node.children) walk(child)
    }
    for (const id of doc.pages.find(pageItem => pageItem.id === page)?.children ?? []) walk(id)
    const frames: DesignDocument['nodes'][string][] = []
    const components: DesignDocument['nodes'][string][] = []
    const nonInstance: DesignDocument['nodes'][string][] = []
    for (const node of Object.values(doc.nodes)) {
      if (!pageNodeIds.has(node.id)) continue
      if (node.kind === 'frame') frames.push(node)
      if (!node.instanceOrigin) {
        nonInstance.push(node)
        if (node.component) components.push(node)
      }
    }
    return { frameNodes: frames, componentNodes: components, nonInstanceNodes: nonInstance, topLevelTargets: topLevelPrototypeTargets(doc, page) }
  }, [doc, page])
  const [requestedTab, setTab] = useState<DesignToolsTab>(initialTab),
    [name, setName] = useState(''),
    [renamingStyleId, setRenamingStyleId] = useState<string | null>(null),
    [renameStyleDraft, setRenameStyleDraft] = useState(''),
    [version, setVersion] = useState(1),
    [preview, setPreview] = useState<{ startNode?: string } | null>(null),
    [error, setError] = useState('')
  const tab = !allowPrototype && requestedTab === 'prototype' ? 'variables' : requestedTab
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
  const [typedDrafts, setTypedDrafts] = useState<Record<string, string>>({})
  const renderTypedValueField = (
    fieldKey: string,
    kind: string,
    value: unknown,
    ariaLabel: string,
    onCommit: (next: string | number | boolean) => void,
  ) => {
    if (kind === 'boolean') {
      return (
        <select
          aria-label={ariaLabel}
          value={value === true ? 'true' : 'false'}
          onChange={(ev) => onCommit(ev.target.value === 'true')}
        >
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      )
    }
    if (kind === 'number' || kind === 'timing') {
      const draft = Object.hasOwn(typedDrafts, fieldKey) ? typedDrafts[fieldKey] : String(value ?? '')
      return (
        <input
          aria-label={ariaLabel}
          value={draft}
          onChange={(ev) => {
            const raw = ev.target.value
            setTypedDrafts(prev => ({ ...prev, [fieldKey]: raw }))
            const trimmed = raw.trim()
            if (trimmed !== '' && trimmed !== '-' && trimmed !== '.' && trimmed !== '-.' && !trimmed.endsWith('.')) {
              const parsed = Number(trimmed)
              if (Number.isFinite(parsed)) onCommit(parsed)
            }
          }}
          onBlur={() => {
            const raw = typedDrafts[fieldKey]
            setTypedDrafts(prev => {
              if (!Object.hasOwn(prev, fieldKey)) return prev
              const next = { ...prev }
              delete next[fieldKey]
              return next
            })
            if (raw !== undefined) {
              const parsed = Number(raw.trim())
              if (raw.trim() !== '' && Number.isFinite(parsed)) onCommit(parsed)
            }
          }}
        />
      )
    }
    return (
      <input
        aria-label={ariaLabel}
        value={String(value ?? '')}
        onChange={(ev) => onCommit(parse(kind, ev.target.value))}
      />
    )
  }
  const interaction = (index: number, fn: (e: Interaction) => void, reportError = true) => {
    const nodeId = n?.id
    const result = editor.change('修改交互', (d) => {
      if (!nodeId) throw new Error('Interaction not found')
      const list = prototypeCanvasInteractions(d, nodeId, true)
      const event = list?.[index]
      if (!list || !event) throw new Error('Interaction not found')
      fn(event)
      const direct = d.prototype?.interactions[nodeId]
      if (d.prototype) validatePrototype(d, d.prototype)
      if (list !== direct) validatePrototype(d, { interactions: { [nodeId]: jsonClone(list) } })
      const featureDoc = prototypeFeatureDocument(d, nodeId, list)
      if (prototypeNeedsSchema38(featureDoc)) d.schemaVersion = Math.max(d.schemaVersion, 38) as DesignDocument['schemaVersion']
      if (hasExtendedPrototypeTriggers(featureDoc)) d.schemaVersion = Math.max(d.schemaVersion, 37) as DesignDocument['schemaVersion']
      if (Object.values(featureDoc.prototype?.interactions ?? {}).some(events => events.some(e => hasLogic(e.actions) || (e.endActions ? hasLogic(e.endActions) : false))))
        d.schemaVersion = Math.max(d.schemaVersion, 15) as DesignDocument['schemaVersion']
      if (prototypeNeedsSchema12(featureDoc)) d.schemaVersion = Math.max(d.schemaVersion, 12) as DesignDocument['schemaVersion']
    })
    if (reportError) setError(result.status === 'rejected' ? result.message : '')
    return result
  }
  const action = (index: number, at: number, fn: (a: PrototypeAction) => void) =>
    interaction(index, (e) => fn(e.actions[at]))
  const setExtra = (a: PrototypeAction, key: keyof PrototypeAction, value: unknown) => {
    if (value === undefined || value === '') delete (a as Record<string, unknown>)[key]
    else (a as Record<string, unknown>)[key] = value
  }
  const selectedIds = selectedNodes.map(node => node.id)
  const allSelectedFrames = selectedNodes.length > 0 && selectedNodes.every(node => node.kind === 'frame')
  const selectedHasLocked = selectedNodes.some(node => node.locked)
  const scrollBehaviorNodes = selectedNodes.filter(node => {
    const outer = outerPrototypeFrame(doc, node.id)
    return !!outer && outer !== node.id
  })
  const showScrollBehavior = selectedNodes.length > 0 && scrollBehaviorNodes.length === selectedNodes.length
  const overflowValue = commonPrototypeValue(selectedNodes.map(node => node.prototypeOverflow ?? 'none' as PrototypeOverflow))
  const deviceValue = commonPrototypeValue(selectedNodes.map(node => readPrototypeDevicePreset(doc, node)))
  const scrollBehaviorValue = commonPrototypeValue(scrollBehaviorNodes.map(node => readPrototypeScrollBehavior(node)))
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
                {(['paint', 'text', 'effect', 'grid'] as const).map((kind) => (
                  <button
                    type="button"
                    className="dialog-btn"
                    key={kind}
                    disabled={!n || (kind === 'grid' && !(n.layoutGrids?.length || n.layoutGrid))}
                    onClick={() =>
                      change('保存共享样式', (s) => {
                        const field = styleFieldForKind(kind)
                        const archiveLayerStyle = uiMode === 'sketch' && kind === 'paint' && (n.strokes.length > 0 || n.effects.length > 0)
                        const bindings = captureNodeStyleBindings(field, n, archiveLayerStyle)
                        s.styles[uid()] = {
                          name: name || `${n.name} ${kind}`,
                          kind,
                          // Only Sketch layer styles archive strokes/effects alongside fills.
                          // Figma paint styles strictly own fills.
                          ...(archiveLayerStyle
                            ? {
                                strokes: jsonClone(n.strokes),
                                effects: jsonClone(n.effects),
                              }
                            : {}),
                          ...(bindings ? { bindings } : {}),
                          value: jsonClone(sharedStyleValue(kind, n)),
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
                  {Object.entries(system.styles).map(([id, s]) => {
                    const isRenaming = renamingStyleId === id
                    const commitStyleRename = () => {
                      const trimmed = renameStyleDraft.trim()
                      if (!trimmed || trimmed.length > 512) return
                      change('重命名共享样式', sys => {
                        if (sys.styles[id]) sys.styles[id].name = trimmed
                      })
                      setRenamingStyleId(null)
                    }
                    const removeStyle = () => {
                      editor.change('删除共享样式', draft => {
                        if (!draft.designSystem?.styles[id]) return
                        delete draft.designSystem.styles[id]
                        for (const candidate of Object.values(draft.nodes)) {
                          if (candidate.styleRefs) {
                            const removed = clearRemovedStyleRefs(candidate.styleRefs, id)
                            if (removed.includes('fills')) delete candidate.sketchLayerStyleOverridden
                            if (!Object.keys(candidate.styleRefs).length) delete candidate.styleRefs
                          }
                          const overrides = candidate.instance?.overrides
                          if (!overrides) continue
                          for (const [overrideKey, fields] of Object.entries(overrides)) {
                            const refs = fields.styleRefs
                            if (!refs || typeof refs !== 'object' || Array.isArray(refs)) continue
                            clearRemovedStyleRefs(refs as Record<string, string>, id)
                            if (!Object.keys(refs).length) delete fields.styleRefs
                            if (!Object.keys(fields).length) delete overrides[overrideKey]
                          }
                        }
                      })
                      if (renamingStyleId === id) setRenamingStyleId(null)
                    }
                    return (
                    <div className="feature-row local-file-row" key={id} data-style-id={id} style={{ flexWrap: 'wrap' }}>
                      {isRenaming ? (
                        <div style={{ display: 'flex', flex: 1, minWidth: 0, gap: 4, alignItems: 'center' }}>
                          <input
                            aria-label={locale === 'en' ? 'Rename style' : '重命名样式'}
                            value={renameStyleDraft}
                            maxLength={512}
                            autoFocus
                            onChange={e => setRenameStyleDraft(e.currentTarget.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') { e.preventDefault(); commitStyleRename() }
                              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setRenamingStyleId(null) }
                            }}
                          />
                          <button type="button" className="dialog-btn" onClick={commitStyleRename}>
                            {locale === 'en' ? 'Save' : '保存'}
                          </button>
                          <button type="button" className="dialog-btn" onClick={() => setRenamingStyleId(null)}>
                            {locale === 'en' ? 'Cancel' : '取消'}
                          </button>
                        </div>
                      ) : (
                        <strong style={{ flex: 1, minWidth: 0 }}>{s.name}</strong>
                      )}
                      <span className="dialog-badge" data-style-kind={s.kind}>{styleKindBadgeLabel(s.kind, locale)}</span>
                      <label className="check-row" title={locale === 'en' ? 'Hide this style from published libraries' : '在发布的组件库中隐藏此样式'}>
                        <input
                          type="checkbox"
                          aria-label={locale === 'en' ? `Hide style ${s.name} from publishing` : `隐藏样式 ${s.name} 的发布`}
                          checked={s.hiddenFromPublishing === true}
                          onChange={event => {
                            const hidden = event.target.checked
                            change('设置样式隐藏发布', sys => {
                              const target = sys.styles[id]
                              if (!target) return
                              if (hidden) target.hiddenFromPublishing = true
                              else delete target.hiddenFromPublishing
                            })
                          }}
                        />
                        {locale === 'en' ? 'Hide from publishing' : '发布时隐藏'}
                      </label>
                      <button
                        type="button"
                        className="dialog-btn"
                        disabled={!n}
                        onClick={() =>
                          editor.change('应用共享样式', draft => {
                            const field = styleFieldForKind(s.kind)
                            for (const targetId of selection) applySharedStyleInDraft(draft, targetId, field, id)
                          })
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
                            sys.styles[id].value = jsonClone(sharedStyleValue(s.kind, n))
                            const archiveLayerStyle = uiMode === 'sketch' && s.kind === 'paint'
                            if (s.kind === 'paint') {
                              if (archiveLayerStyle && (n.strokes.length || n.effects.length)) {
                                sys.styles[id].strokes = jsonClone(n.strokes)
                                sys.styles[id].effects = jsonClone(n.effects)
                              } else {
                                delete sys.styles[id].strokes
                                delete sys.styles[id].effects
                              }
                            }
                            const field = styleFieldForKind(s.kind)
                            const nextBindings = captureNodeStyleBindings(field, n, archiveLayerStyle && (n.strokes.length > 0 || n.effects.length > 0))
                            if (nextBindings) sys.styles[id].bindings = nextBindings
                            else delete sys.styles[id].bindings
                          })
                        }
                      >
                        {tr('用选中图层更新')}
                      </button>
                      {!isRenaming && (
                        <button
                          type="button"
                          className="dialog-btn"
                          data-testid={`design-tools-style-rename-${id}`}
                          onClick={() => { setRenamingStyleId(id); setRenameStyleDraft(s.name) }}
                        >
                          {locale === 'en' ? 'Rename' : '重命名'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="dialog-btn"
                        data-testid={`design-tools-style-delete-${id}`}
                        onClick={removeStyle}
                      >
                        {locale === 'en' ? 'Delete' : '删除'}
                      </button>
                      {Object.keys(system.variables).length > 0 && styleBindableSlots(s).length > 0 && (
                        <details style={{ width: '100%', marginTop: 4 }} data-testid={`design-tools-style-vars-${id}`}>
                          <summary>{locale === 'en' ? `Variables (${Object.keys(s.bindings ?? {}).length})` : `变量绑定（${Object.keys(s.bindings ?? {}).length}）`}</summary>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 4 }}>
                            {styleBindableSlots(s).map(slot => {
                              const matchingVars = Object.entries(system.variables).filter(([, v]) => variableVisibleForBinding(v, slot.path))
                              return (
                                <label key={slot.path} className="labeled-select">
                                  <span>{locale === 'en' ? slot.labelEn : slot.labelZh}</span>
                                  <select
                                    aria-label={locale === 'en' ? `${s.name} ${slot.labelEn} variable` : `${s.name} ${slot.labelZh}变量`}
                                    value={s.bindings?.[slot.path] ?? ''}
                                    onChange={event => {
                                      const varId = event.currentTarget.value
                                      change('绑定样式变量', sys => {
                                        const targetStyle = sys.styles[id]
                                        if (!targetStyle) return
                                        if (!varId) {
                                          if (targetStyle.bindings) {
                                            delete targetStyle.bindings[slot.path]
                                            if (!Object.keys(targetStyle.bindings).length) delete targetStyle.bindings
                                          }
                                        } else {
                                          targetStyle.bindings = { ...targetStyle.bindings, [slot.path]: varId }
                                        }
                                      })
                                    }}
                                  >
                                    <option value="">{locale === 'en' ? 'Static value' : '静态值'}</option>
                                    {matchingVars.map(([vid, v]) => (
                                      <option key={vid} value={vid}>{v.name}</option>
                                    ))}
                                  </select>
                                </label>
                              )
                            })}
                          </div>
                        </details>
                      )}
                    </div>
                    )
                  })}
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
                        const result = await exportPublishedLibrary(doc, version, locale)
                        download(result.filename, result.blob)
                        setError('')
                      } catch (e) {
                        setError(tr(e instanceof Error ? e.message : String(e)))
                      }
                    }}
                  >
                    {tr('发布组件库文件')}
                  </button>
                  <SketchLibraryReplacement editor={editor}/>
                </div>
              </div>
              <SketchLibrariesManager editor={editor} compact />
            </section>
          )}
          {tab === 'prototype' && (
            <section>
              {selectedNodes.length > 0 && (
                <>
                  {allSelectedFrames && (
                    <>
                      <label className="labeled-select">
                        {tr('溢出滚动')}
                        <MenuSelect<PrototypeOverflow | 'mixed'>
                          label={tr('溢出滚动')}
                          testId="prototype-overflow-scroll"
                          value={overflowValue}
                          disabled={selectedHasLocked}
                          options={[
                            ...(overflowValue === 'mixed' ? [{ value: 'mixed' as const, label: tr('混合'), disabled: true }] : []),
                            { value: 'none', label: tr('不滚动') },
                            { value: 'horizontal', label: tr('水平滚动') },
                            { value: 'vertical', label: tr('垂直滚动') },
                            { value: 'both', label: tr('双向滚动') },
                          ]}
                          onChange={overflow => {
                            if (overflow === 'mixed') return
                            editor.updateProperties(selectedIds, frame => { frame.prototypeOverflow = overflow }, '设置原型溢出滚动')
                          }}
                        />
                      </label>
                      <label className="labeled-select">
                        {locale === 'en' ? 'Device frame' : '演示设备外框'}
                        <MenuSelect<DeviceFramePresetId | 'mixed'>
                          label={locale === 'en' ? 'Device frame' : '演示设备外框'}
                          testId="prototype-device-frame"
                          value={deviceValue}
                          disabled={selectedHasLocked}
                          options={[
                            ...(deviceValue === 'mixed' ? [{ value: 'mixed' as const, label: tr('混合'), disabled: true }] : []),
                            { value: 'none', label: locale === 'en' ? 'No device frame' : '无设备外框' },
                            { value: 'auto', label: locale === 'en' ? 'Auto-fit frame' : '自动匹配画板尺寸' },
                            ...DEVICE_FRAME_PRESETS.filter(p => p.id !== 'none').map(preset => ({
                              value: preset.id,
                              label: locale === 'en' ? preset.en : preset.zh,
                            })),
                          ]}
                          onChange={preset => {
                            if (preset === 'mixed') return
                            editor.change('设置演示设备外框', draft => {
                              for (const id of selectedIds) {
                                const frame = draft.nodes[id]
                                if (frame) writePrototypeDevicePreset(draft, frame, preset)
                              }
                            })
                          }}
                        />
                      </label>
                    </>
                  )}
                  {showScrollBehavior && <label className="labeled-select">
                    {locale === 'en' ? 'Scroll behavior' : '滚动定位'}
                    <MenuSelect<PrototypeScrollBehavior | 'mixed'>
                      label={locale === 'en' ? 'Scroll behavior' : '滚动定位'}
                      testId="prototype-scroll-behavior"
                      value={scrollBehaviorValue}
                      disabled={selectedHasLocked}
                      options={[
                        ...(scrollBehaviorValue === 'mixed' ? [{ value: 'mixed' as const, label: tr('混合'), disabled: true }] : []),
                        { value: 'scroll', label: locale === 'en' ? 'Scroll with parent' : '随内容滚动' },
                        { value: 'fixed', label: locale === 'en' ? 'Fixed' : '固定位置' },
                        { value: 'sticky', label: locale === 'en' ? 'Sticky' : '吸顶' },
                      ]}
                      onChange={behavior => {
                        if (behavior === 'mixed') return
                        editor.updateProperties(selectedIds, (layer, draft) => { assignPrototypeScrollBehavior(layer, behavior, draft) }, '设置滚动定位行为')
                      }}
                    />
                  </label>}
                  {selection.length > 1 ? (
                    <>
                      <h3 className="prototype-interactions-heading" title={interactionsHeading(`${selectedNodes.length} ${tr('个图层')}`, locale)}>
                        {locale === 'en' && <span className="prototype-interactions-heading-affix" data-prototype-heading-affix>Interactions for </span>}
                        <span className="prototype-interactions-heading-name" data-prototype-layer-name>{selectedNodes.length} {tr('个图层')}</span>
                        {locale !== 'en' && <span className="prototype-interactions-heading-affix" data-prototype-heading-affix> 的交互</span>}
                      </h3>
                      <button
                        type="button"
                        onClick={() =>
                          editor.change('添加交互', (d) => {
                            for (const id of selectedIds) {
                              if (d.nodes[id]) appendDefaultPrototypeInteraction(d, page, id)
                            }
                          })
                        }
                      >
                        {tr('添加交互')}
                      </button>
                      {selectedNodes.map(node => {
                        const list = prototypeCanvasInteractions(doc, node.id, true) || []
                        if (!list.length) return null
                        return <div className="prototype-batch-interaction-summary" data-testid="prototype-batch-interaction-summary" key={node.id}>
                          <strong>{node.name}</strong> <span>{list.length}</span>
                        </div>
                      })}
                    </>
                  ) : n && (
                    <>
                  <h3 className="prototype-interactions-heading" title={interactionsHeading(n.name, locale)}>
                    {locale === 'en' && <span className="prototype-interactions-heading-affix" data-prototype-heading-affix>Interactions for </span>}
                    <span className="prototype-interactions-heading-name" data-prototype-layer-name>{n.name}</span>
                    {locale !== 'en' && <span className="prototype-interactions-heading-affix" data-prototype-heading-affix> 的交互</span>}
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      editor.change('添加交互', (d) => {
                        appendDefaultPrototypeInteraction(d, page, n.id)
                      })
                    }
                  >
                    {tr('添加交互')}
                  </button>
                  {prototypeInteractionList.map((e, i) => (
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
                            if (next === 'on-media-hit') e.mediaHitTimeMs ??= 0
                            else delete e.mediaHitTimeMs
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
                          ['on-media-hit', '媒体到达时间点'],
                          ['on-media-end', '媒体播放结束'],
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
                                  {includeTargetNode(doc, frameNodes, endAction.target).map(node => (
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
                      {e.trigger === 'on-media-hit' && (
                        <input
                          data-testid="prototype-media-hit-time"
                          aria-label={locale === 'en' ? 'Media hit time (ms)' : '媒体触发时间(ms)'}
                          type="number"
                          min={0}
                          max={86400000}
                          value={e.mediaHitTimeMs ?? 0}
                          onChange={(ev) =>
                            interaction(i, (e) => {
                              const parsed = Number(ev.target.value)
                              if (Number.isFinite(parsed) && parsed >= 0) e.mediaHitTimeMs = parsed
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
                      {e.condition && system.variables[e.condition.variable] && renderTypedValueField(
                        `cond-${n.id}-${i}`,
                        system.variables[e.condition.variable].kind,
                        e.condition.equals,
                        tr('条件等于'),
                        (next) => interaction(i, (ev) => { ev.condition!.equals = next }),
                      )}
                      <PrototypeLogicBuilder doc={doc} pageId={page} ownerId={n.id} event={e} onChange={actions => interaction(i, e => { e.actions = actions })}/>
                      {e.actions.map((a, j) => a.kind === 'if' || a.expression ? null : (
                        <div className="feature-row" key={j}>
                          <select
                            aria-label={tr('交互动作')}
                            value={isPrototypeVariableModeAction(a) ? 'set-variable-mode' : a.kind}
                            onChange={(ev) =>
                              interaction(i, (e) => {
                                const selected = ev.target.value
                                if (!PROTOTYPE_ACTION_SELECT_VALUES.has(selected)) throw new Error('Unsupported prototype action')
                                const previous = e.actions[j]
                                const isValidTarget = (kind: PrototypeAction['kind'], candidate: string | undefined) => {
                                  if (!candidate || candidate === n.id) return false
                                  const node = doc.nodes[candidate]
                                  if (!node || node.instanceOrigin || node.componentSet || node.kind === 'slice') return false
                                  if (kind === 'navigate') return topLevelTargets.some(target => target.id === candidate)
                                  if (kind === 'change-to') return componentNodes.some(component => component.id === candidate)
                                  if (kind === 'scroll-to') return candidate !== n.id
                                  return (node.kind === 'frame' && candidate !== n.id) ||
                                    (kind === 'swap-with' && node.kind === 'section')
                                }
                                if (selected === 'set-variable-mode') {
                                  const firstEntry = Object.entries(system.collections)[0]
                                  e.actions[j] = {
                                    kind: 'set-variable',
                                    targetVariableSetId: firstEntry?.[0],
                                    targetVariableModeId: firstEntry?.[1]?.defaultMode ?? firstEntry?.[1]?.modes[0],
                                  }
                                  return
                                }
                                if (selected === 'open-link') {
                                  e.actions[j] = {
                                    kind: 'open-link',
                                    url: 'https://example.com',
                                    openInNewTab: true,
                                  }
                                  return
                                }
                                if (selected === 'navigate' || selected === 'overlay' || selected === 'swap-with' || selected === 'swap-overlay') {
                                  const previousDestinationKind = previous.kind === 'navigate' ||
                                    previous.kind === 'overlay' || previous.kind === 'swap-with' || previous.kind === 'swap-overlay'
                                  const preserved = previousDestinationKind && isValidTarget(selected, previous.target)
                                    ? previous.target
                                    : undefined
                                  const fallback = defaultPrototypeNavigateTarget(doc, page, n.id)
                                  const target = preserved ?? (isValidTarget(selected, fallback) ? fallback : undefined)
                                  e.actions[j] = {
                                    kind: selected,
                                    ...(target ? { target } : {}),
                                    ...prototypeTransitionFields(previous),
                                    ...(selected === 'overlay'
                                      ? {
                                          overlayPosition: previous.overlayPosition ?? {
                                            origin: 'center' as const,
                                            padding: 0,
                                            background: true,
                                          },
                                        }
                                      : {}),
                                  }
                                  return
                                }
                                if (selected === 'scroll-to') {
                                  const scrollFrameId = outerPrototypeFrame(doc, n.id)
                                  const scrollCandidates: string[] = []
                                  const collectScroll = (id: string) => {
                                    const cur = doc.nodes[id]
                                    if (!cur) return
                                    for (const childId of cur.children) {
                                      if (doc.nodes[childId]) {
                                        if (childId !== n.id) scrollCandidates.push(childId)
                                        collectScroll(childId)
                                      }
                                    }
                                  }
                                  if (scrollFrameId) collectScroll(scrollFrameId)
                                  const previousTarget = (previous.kind === 'navigate' || previous.kind === 'overlay' ||
                                    previous.kind === 'swap-with' || previous.kind === 'swap-overlay' || previous.kind === 'scroll-to') &&
                                    previous.target && previous.target !== n.id && previous.target !== scrollFrameId &&
                                    doc.nodes[previous.target] && !doc.nodes[previous.target].componentSet
                                    ? previous.target
                                    : undefined
                                  const target = previousTarget ?? scrollCandidates[0] ??
                                    nonInstanceNodes.find((x) => x.id !== n.id && x.id !== scrollFrameId && !x.componentSet)?.id
                                  e.actions[j] = {
                                    kind: 'scroll-to',
                                    ...(target ? { target } : {}),
                                  }
                                  return
                                }
                                if (selected === 'change-to') {
                                  const firstComp = componentNodes.find((x) => x.id !== n.id) ?? componentNodes[0]
                                  e.actions[j] = {
                                    kind: 'change-to',
                                    target: firstComp?.id,
                                  }
                                  return
                                }
                                if (
                                  selected === 'play-animation' ||
                                  selected === 'pause-animation' ||
                                  selected === 'stop-animation'
                                ) {
                                  const firstClip = (doc.animations ?? []).find((clip) => clip.pageId === page) ?? doc.animations?.[0]
                                  e.actions[j] = {
                                    kind: selected,
                                    clipId: firstClip?.id,
                                  }
                                  return
                                }
                                e.actions[j] = {
                                  kind: selected as PrototypeAction['kind'],
                                  target:
                                    selected === 'set-variable'
                                      ? Object.keys(system.variables)[0]
                                      : ['back', 'close-overlay'].includes(selected)
                                        ? undefined
                                        : n.id,
                                  ...(selected === 'media' ? { mediaAction: 'toggle' as const } : {}),
                                  value:
                                    selected === 'set-variable' &&
                                    Object.keys(system.variables).length
                                      ? variableValue(system, Object.keys(system.variables)[0])
                                      : selected === 'set-visibility'
                                        ? 'toggle'
                                        : undefined,
                                }
                              })
                            }
                          >
                            {[
                              ['navigate', '跳转到'],
                              ['swap-with', '替换页面'],
                              ['overlay', '打开浮层'],
                              ['swap-overlay', '替换浮层'],
                              ['change-to', '切换变体'],
                              ['open-link', '打开链接'],
                              ['back', '返回'],
                              ['close-overlay', '关闭浮层'],
                              ['scroll-to', '滚动到'],
                              ['set-variable', '设置变量'],
                              ['set-variable-mode', '设置变量模式'],
                              ['set-visibility', '图层显隐'],
                              ['media', '媒体控制'],
                              ['play-animation', '播放时间轴动画'],
                              ['pause-animation', '暂停时间轴动画'],
                              ['stop-animation', '停止时间轴动画'],
                            ].map(([k, label]) => (
                              <option key={k} value={k}>{tr(label)}</option>
                            ))}
                          </select>
                          {a.kind === 'open-link' && (
                            <PrototypeOpenLinkEditor
                              url={a.url}
                              openInNewTab={a.openInNewTab}
                              urlLabel={locale === 'en' ? 'External URL' : '外部链接地址'}
                              newTabLabel={locale === 'en' ? 'Open in new tab' : '新标签页打开'}
                              tr={tr}
                              onCommit={(nextUrl) => {
                                const result = interaction(i, (event) => { event.actions[j].url = nextUrl }, false)
                                if (result.status === 'rejected') return result.message
                                setError('')
                                return undefined
                              }}
                              onOpenInNewTabChange={(checked) =>
                                action(i, j, (x) => {
                                  x.openInNewTab = checked
                                })
                              }
                            />
                          )}
                          {isPrototypeVariableModeAction(a) && (
                            <div className="prototype-var-mode-editor">
                              <select
                                data-testid="prototype-var-mode-collection"
                                aria-label={locale === 'en' ? 'Variable collection' : '变量集合'}
                                value={a.targetVariableSetId || ''}
                                onChange={(ev) =>
                                  interaction(i, (e) => {
                                    const col = system.collections[ev.target.value]
                                    e.actions[j].targetVariableSetId = ev.target.value
                                    e.actions[j].targetVariableModeId = col?.defaultMode ?? col?.modes[0]
                                  })
                                }
                              >
                                {Object.entries(system.collections).map(([colId, col]) => (
                                  <option key={colId} value={colId}>{col.name}</option>
                                ))}
                              </select>
                              <select
                                data-testid="prototype-var-mode-select"
                                aria-label={locale === 'en' ? 'Variable mode' : '变量模式'}
                                value={a.targetVariableModeId || ''}
                                onChange={(ev) =>
                                  interaction(i, (e) => {
                                    e.actions[j].targetVariableModeId = ev.target.value
                                  })
                                }
                              >
                                {(a.targetVariableSetId ? system.collections[a.targetVariableSetId]?.modes ?? [] : []).map((mode) => (
                                  <option key={mode} value={mode}>{mode}</option>
                                ))}
                              </select>
                            </div>
                          )}
                          {(a.kind === 'play-animation' || a.kind === 'pause-animation' || a.kind === 'stop-animation') && (
                            <select
                              data-testid="prototype-animation-clip-select"
                              aria-label={locale === 'en' ? 'Animation clip' : '动画片段'}
                              value={a.clipId || ''}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  e.actions[j].clipId = ev.target.value || undefined
                                })
                              }
                            >
                              <option value="">{locale === 'en' ? 'Select animation clip' : '选择动画片段'}</option>
                              {(doc.animations ?? []).map((clip) => (
                                <option key={clip.id} value={clip.id}>
                                  {clip.name}
                                </option>
                              ))}
                            </select>
                          )}
                          {!['back', 'close-overlay', 'open-link', 'play-animation', 'pause-animation', 'stop-animation'].includes(a.kind) &&
                            !isPrototypeVariableModeAction(a) && (
                            <select
                              aria-label={tr('动作目标')}
                              value={a.kind === 'set-variable' ? prototypeActionVariableTarget(a) || '' : a.target || ''}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  const nextTarget = ev.target.value
                                  if (a.kind === 'set-variable') {
                                    delete e.actions[j].targetVariable
                                    delete e.actions[j].targetVariableData
                                    if (nextTarget) {
                                      e.actions[j].target = nextTarget
                                      e.actions[j].value = variableValue(system, nextTarget)
                                      delete e.actions[j].expression
                                      const nextCollection = system.variables[nextTarget]?.collection
                                      const nextMode = e.actions[j].targetVariableModeId
                                      if (nextMode && !(system.collections[nextCollection ?? '']?.modes ?? []).includes(nextMode))
                                        delete e.actions[j].targetVariableModeId
                                    } else {
                                      delete e.actions[j].target
                                    }
                                    return
                                  }
                                  if (nextTarget) e.actions[j].target = nextTarget
                                  else delete e.actions[j].target
                                })
                              }
                            >
                              {!a.target && ['navigate', 'overlay', 'swap-with', 'swap-overlay', 'scroll-to'].includes(a.kind) && (
                                <option value="">{tr('无')}</option>
                              )}
                              {a.kind === 'set-variable'
                                ? Object.entries(system.variables).map(([id, v]) => (
                                    <option key={id} value={id}>
                                      {v.name}
                                    </option>
                                  ))
                                : a.kind === 'change-to'
                                  ? includeTargetNode(doc, componentNodes, a.target).map((x) => (
                                      <option key={x.id} value={x.id}>
                                        {x.name}
                                      </option>
                                    ))
                                  : includeTargetNode(
                                      doc,
                                      a.kind === 'navigate'
                                        ? topLevelTargets
                                        : nonInstanceNodes.filter(
                                            (x) =>
                                              !x.componentSet &&
                                              ((x.kind === 'frame' && x.id !== n.id) ||
                                                (a.kind === 'swap-with' && x.kind === 'section') ||
                                                (a.kind === 'scroll-to' && x.id !== n.id) ||
                                                ['set-visibility', 'media'].includes(a.kind)),
                                          ),
                                      a.target,
                                    ).map((x) => (
                                      <option key={x.id} value={x.id}>
                                        {x.kind === 'section' ? `[Section] ${x.name}` : x.name}
                                      </option>
                                    ))}
                            </select>
                          )}
                          {['navigate', 'swap-with', 'overlay', 'swap-overlay', 'scroll-to'].includes(a.kind) && a.target && doc.nodes[a.target] && (
                            <button type="button" aria-label={tr('跳转到目标')} onClick={() => {
                              const host = document.querySelector('[data-testid=canvas]')
                              jumpToNode(editor, a.target!, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })
                            }}>{tr('跳转到目标')}</button>
                          )}
                          {a.kind === 'scroll-to' && (
                            <div className="prototype-scroll-offset-editor" data-testid="prototype-scroll-offset-editor">
                              {(['x', 'y'] as const).map(axis => (
                                <label className="prototype-inline-field" key={axis}>
                                  <span>{locale === 'en' ? `Offset ${axis.toUpperCase()}` : `偏移 ${axis.toUpperCase()}`}</span>
                                  <input
                                    type="number"
                                    min={-10000000}
                                    max={10000000}
                                    step={1}
                                    data-testid={`prototype-scroll-offset-${axis}`}
                                    aria-label={locale === 'en' ? `Scroll offset ${axis.toUpperCase()}` : `滚动偏移 ${axis.toUpperCase()}`}
                                    value={a.scrollOffset?.[axis] ?? 0}
                                    onChange={ev => {
                                      const value = Number(ev.target.value)
                                      if (!Number.isFinite(value) || Math.abs(value) > 10000000) return
                                      action(i, j, x => {
                                        const next = { x: x.scrollOffset?.x ?? 0, y: x.scrollOffset?.y ?? 0, [axis]: value }
                                        if (next.x === 0 && next.y === 0) delete x.scrollOffset
                                        else x.scrollOffset = next
                                      })
                                    }}
                                  />
                                </label>
                              ))}
                            </div>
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
                          {a.kind === 'set-variable' && !isPrototypeVariableModeAction(a) && (() => {
                            const variableTarget = prototypeActionVariableTarget(a)
                            const variable = variableTarget ? system.variables[variableTarget] : undefined
                            return variable && renderTypedValueField(
                              `setvar-${n.id}-${i}-${j}`,
                              variable.kind,
                              a.value,
                              tr('变量新值'),
                              (next) => interaction(i, (ev) => {
                                ev.actions[j].value = next
                                delete ev.actions[j].expression
                              }),
                            )
                          })()}
                          {['navigate', 'swap-with', 'back', 'overlay', 'swap-overlay', 'change-to'].includes(a.kind) && <select aria-label={tr('过渡方式')} value={a.transitionStyle ?? ''} onChange={ev=>action(i,j,x=>{
                            const next = (ev.target.value || undefined) as PrototypeAction['transitionStyle']
                            if (next === undefined) delete x.transitionStyle
                            else x.transitionStyle = next
                          })}>
                            <option value="">{tr('智能动画')}</option>
                            <option value="dissolve">{tr('溶解（透明度）')}</option>
                            <option value="none">{locale === 'en' ? 'Instant' : '即时'}</option>
                            {a.kind !== 'change-to' && <>
                              <option value="move-in-left">{locale === 'en' ? 'Move in left' : '向左移入'}</option>
                              <option value="move-in-right">{locale === 'en' ? 'Move in right' : '向右移入'}</option>
                              <option value="move-in-top">{locale === 'en' ? 'Move in top' : '向上移入'}</option>
                              <option value="move-in-bottom">{locale === 'en' ? 'Move in bottom' : '向下移入'}</option>
                              <option value="move-out-left">{locale === 'en' ? 'Move out left' : '向左移出'}</option>
                              <option value="move-out-right">{locale === 'en' ? 'Move out right' : '向右移出'}</option>
                              <option value="move-out-top">{locale === 'en' ? 'Move out top' : '向上移出'}</option>
                              <option value="move-out-bottom">{locale === 'en' ? 'Move out bottom' : '向下移出'}</option>
                              <option value="push-left">{locale === 'en' ? 'Push left' : '向左推入'}</option>
                              <option value="push-right">{locale === 'en' ? 'Push right' : '向右推入'}</option>
                              <option value="push-top">{locale === 'en' ? 'Push top' : '向上推入'}</option>
                              <option value="push-bottom">{locale === 'en' ? 'Push bottom' : '向下推入'}</option>
                              <option value="slide-left">{tr('从左滑入')}</option>
                              <option value="slide-right">{tr('从右滑入')}</option>
                              <option value="slide-top">{tr('从上滑入')}</option>
                              <option value="slide-bottom">{tr('从下滑入')}</option>
                              <option value="slide-out-left">{locale === 'en' ? 'Slide out left' : '向左滑出'}</option>
                              <option value="slide-out-right">{locale === 'en' ? 'Slide out right' : '向右滑出'}</option>
                              <option value="slide-out-top">{locale === 'en' ? 'Slide out top' : '向上滑出'}</option>
                              <option value="slide-out-bottom">{locale === 'en' ? 'Slide out bottom' : '向下滑出'}</option>
                            </>}
                          </select>}
                          {(a.kind === 'navigate' || a.kind === 'swap-with') && !a.transitionStyle && a.target && (() => {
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
                              placeholder="300"
                              value={a.durationMs ?? ''}
                              disabled={a.transitionStyle === 'none' || !!a.transitionDurationVar}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  const raw = ev.target.value.trim()
                                  if (raw === '') delete e.actions[j].durationMs
                                  else e.actions[j].durationMs = Number(raw)
                                })
                              }
                            />
                          </label>
                          <label className="prototype-inline-field">
                            <span>{locale === 'en' ? 'Easing' : '缓动'}</span>
                            <select
                              aria-label={tr('过渡曲线')}
                              value={parseBezierEasing(a.easingCurve || '') ? 'custom-bezier' : (a.easingCurve || '')}
                              disabled={a.transitionStyle === 'none' || !!a.transitionEasingVar}
                              onChange={(ev) =>
                                interaction(i, (e) => {
                                  const val = ev.target.value
                                  if (val === 'custom-bezier') {
                                    e.actions[j].easingCurve = 'cubic-bezier(0.25, 0.1, 0.25, 1)'
                                    delete e.actions[j].springPreset
                                    delete e.actions[j].springParams
                                    return
                                  }
                                  e.actions[j].easingCurve = (val || undefined) as PrototypeEasing | undefined
                                  if (val === 'gentle-spring' || val === 'quick-spring' || val === 'bouncy-spring' || val === 'slow-spring') {
                                    const preset = val.replace('-spring', '') as Exclude<SpringPreset, 'custom'>
                                    e.actions[j].springPreset = preset
                                    e.actions[j].springParams = { ...SPRING_PRESETS[preset] }
                                  } else if (val === 'spring' || val === 'custom-spring') {
                                    e.actions[j].springPreset = 'custom'
                                    e.actions[j].springParams ??= { mass: 1, stiffness: 170, damping: 18 }
                                  } else {
                                    delete e.actions[j].springPreset
                                    delete e.actions[j].springParams
                                  }
                                })
                              }
                            >
                              <option value="">{tr('线性')}</option>
                              <option value="ease-in">{tr('缓入')}</option>
                              <option value="ease-out">{tr('缓出')}</option>
                              <option value="ease-in-out">{tr('缓入缓出')}</option>
                              <option value="spring">{tr('弹簧')}</option>
                              <option value="gentle-spring">{locale === 'en' ? 'Gentle spring' : '柔和弹簧'}</option>
                              <option value="quick-spring">{locale === 'en' ? 'Quick spring' : '快速弹簧'}</option>
                              <option value="bouncy-spring">{locale === 'en' ? 'Bouncy spring' : '弹性弹簧'}</option>
                              <option value="slow-spring">{locale === 'en' ? 'Slow spring' : '舒缓弹簧'}</option>
                              <option value="custom-spring">{locale === 'en' ? 'Custom spring' : '自定义弹簧'}</option>
                              <option value="custom-bezier">{locale === 'en' ? 'Custom cubic-bezier' : '自定义贝塞尔'}</option>
                            </select>
                          </label>
                          {a.easingCurve && (a.easingCurve === 'spring' || a.easingCurve.endsWith('-spring')) && (
                            <div className="prototype-spring-editor" data-testid="prototype-spring-editor">
                              {(['mass', 'stiffness', 'damping'] as const).map((field) => {
                                const sp = a.springParams ?? (a.springPreset && a.springPreset !== 'custom' ? SPRING_PRESETS[a.springPreset] : { mass: 1, stiffness: 170, damping: 18 })
                                const bounds = field === 'mass' ? { min: 0.01, max: 100, step: 0.1 } : field === 'stiffness' ? { min: 1, max: 10000, step: 10 } : { min: 0.1, max: 1000, step: 1 }
                                return (
                                  <label key={field}>
                                    <span>{field}</span>
                                    <input
                                      type="number"
                                      data-testid={`prototype-spring-${field}`}
                                      aria-label={field}
                                      min={bounds.min}
                                      max={bounds.max}
                                      step={bounds.step}
                                      value={sp[field]}
                                      onChange={(ev) => {
                                        const num = Number(ev.target.value)
                                        if (!Number.isFinite(num) || num < bounds.min || num > bounds.max) return
                                        interaction(i, (e) => {
                                          e.actions[j].springPreset = 'custom'
                                          e.actions[j].springParams = { ...sp, [field]: num }
                                        })
                                      }}
                                    />
                                  </label>
                                )
                              })}
                            </div>
                          )}
                          {a.easingCurve && !!parseBezierEasing(a.easingCurve) && (
                            <div className="prototype-bezier-editor" data-testid="prototype-bezier-editor">
                              {(['x1', 'y1', 'x2', 'y2'] as const).map((coord, ci) => {
                                const pts = parseBezierEasing(a.easingCurve!) ?? [0.25, 0.1, 0.25, 1]
                                return (
                                  <label key={coord}>
                                    <span>{coord}</span>
                                    <input
                                      type="number"
                                      data-testid={`prototype-bezier-${coord}`}
                                      aria-label={coord}
                                      step={0.05}
                                      min={ci % 2 === 0 ? 0 : -10}
                                      max={ci % 2 === 0 ? 1 : 10}
                                      value={pts[ci]}
                                      onChange={(ev) => {
                                        const val = Number(ev.target.value)
                                        if (!Number.isFinite(val)) return
                                        const nextPts = [...pts] as [number, number, number, number]
                                        nextPts[ci] = ci % 2 === 0 ? Math.max(0, Math.min(1, val)) : Math.max(-10, Math.min(10, val))
                                        interaction(i, (e) => {
                                          e.actions[j].easingCurve = `cubic-bezier(${nextPts.join(', ')})`
                                        })
                                      }}
                                    />
                                  </label>
                                )
                              })}
                            </div>
                          )}
                          {a.transitionStyle !== 'none' && ['navigate', 'swap-with', 'back', 'overlay', 'swap-overlay', 'scroll-to'].includes(a.kind) &&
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
                          {(a.kind === 'overlay' || a.kind === 'swap-overlay') && (
                            <div className="overlay-position-editor">
                              <label className="prototype-inline-field">
                                <span>{tr('浮层位置')}</span>
                                <select
                                  aria-label={tr('浮层位置')}
                                  value={a.overlayPosition?.origin || (a.kind === 'swap-overlay' ? '' : 'center')}
                                  onChange={(ev) =>
                                    interaction(i, (e) => {
                                      const raw = ev.target.value
                                      if (a.kind === 'swap-overlay' && raw === '') {
                                        delete e.actions[j].overlayPosition
                                        return
                                      }
                                      const origin = raw as NonNullable<
                                        NonNullable<PrototypeAction['overlayPosition']>['origin']
                                      >
                                      const previous = a.overlayPosition
                                      e.actions[j].overlayPosition = {
                                        ...previous,
                                        origin,
                                        x: origin === 'manual' ? (previous?.x ?? 0) : undefined,
                                        y: origin === 'manual' ? (previous?.y ?? 0) : undefined,
                                        padding: previous?.padding ?? 0,
                                        background: previous?.background ?? true,
                                      }
                                    })
                                  }
                                >
                                  {a.kind === 'swap-overlay' && <option value="">{tr('继承当前浮层')}</option>}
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
                              {(a.kind === 'overlay' || !!a.overlayPosition) && (() => {
                                const origin = a.overlayPosition?.origin || 'center'
                                return (
                                  <>
                                    {origin !== 'center' && origin !== 'manual' && (
                                      <label className="prototype-inline-field">
                                        <span>{tr('浮层边距')}</span>
                                        <input
                                          data-testid="overlay-padding-input"
                                          aria-label={tr('浮层边距')}
                                          type="number"
                                          min={0}
                                          max={200}
                                          value={a.overlayPosition?.padding ?? 0}
                                          onChange={(ev) =>
                                            interaction(i, (e) => {
                                              const parsed = Number(ev.target.value)
                                              const nextPad = Number.isFinite(parsed) ? Math.max(0, Math.min(200, parsed)) : 0
                                              e.actions[j].overlayPosition ??= {
                                                origin,
                                                padding: 0,
                                                background: true,
                                              }
                                              e.actions[j].overlayPosition.padding = nextPad
                                            })
                                          }
                                        />
                                      </label>
                                    )}
                                    {origin === 'manual' && (
                                      <>
                                        <input
                                          aria-label={tr('浮层 X 偏移')}
                                          type="number"
                                          value={a.overlayPosition?.x ?? 0}
                                          onChange={(ev) =>
                                            interaction(i, (e) => {
                                              e.actions[j].overlayPosition ??= { origin: 'manual', x: 0, y: 0, padding: 0, background: true }
                                              e.actions[j].overlayPosition.x = Number(ev.target.value)
                                            })
                                          }
                                        />
                                        <input
                                          aria-label={tr('浮层 Y 偏移')}
                                          type="number"
                                          value={a.overlayPosition?.y ?? 0}
                                          onChange={(ev) =>
                                            interaction(i, (e) => {
                                              e.actions[j].overlayPosition ??= { origin: 'manual', x: 0, y: 0, padding: 0, background: true }
                                              e.actions[j].overlayPosition.y = Number(ev.target.value)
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
                                              padding: 0,
                                              background: true,
                                            }
                                            e.actions[j].overlayPosition.background = ev.target.checked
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
                                            e.actions[j].overlayPosition ??= { origin: 'center', padding: 0, background: true }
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
                                            e.actions[j].overlayPosition ??= { origin: 'center', padding: 0, background: true }
                                            const opacity = Number(ev.target.value) / 100
                                            e.actions[j].overlayPosition.backgroundOpacity = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 0.333
                                          })} />
                                      </label>
                                    </div>}
                                    <label className="check-row">
                                      <input type="checkbox" aria-label={locale === 'en' ? 'Close when clicking outside' : '点击外部关闭浮层'}
                                        checked={a.overlayPosition?.closeOnOutsideClick !== false}
                                        onChange={ev => interaction(i, e => {
                                          e.actions[j].overlayPosition ??= { origin: 'center', padding: 0, background: true }
                                          e.actions[j].overlayPosition.closeOnOutsideClick = ev.target.checked
                                        })} />
                                      {locale === 'en' ? 'Close when clicking outside' : '点击外部关闭'}
                                    </label>
                                  </>
                                )
                              })()}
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
                                  ['transitionResetVideoPosition', '重置视频状态'],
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
                          <button
                            type="button"
                            aria-label={tr('删除动作')}
                            data-testid="prototype-action-delete"
                            onClick={() => interaction(i, (e) => { e.actions.splice(j, 1) })}
                          >
                            {tr('删除')}
                          </button>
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
                            if (!n) return
                            const list = prototypeCanvasInteractions(d, n.id, true)
                            if (!list) return
                            list.splice(i, 1)
                            if (d.prototype && list === d.prototype.interactions[n.id] && !list.length)
                              delete d.prototype.interactions[n.id]
                          })
                        }
                      >
                        {tr('删除交互')}
                      </button>
                    </div>
                  ))}
                    </>
                  )}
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
