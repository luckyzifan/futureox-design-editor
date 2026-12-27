import { Crosshair, Play, Trash2, X } from 'lucide-react'
import { AppSelect } from './AppSelect'
import { useId, useMemo, useState } from 'react'
import { jumpToNode } from './canvas-navigation'
import { DraftInput } from './DraftInput'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import { validFlowName, type DesignDocument } from './model'
import { commitPendingEdits } from './pending-edits'
import { isProtectedPage } from './protected-node'
import {
  addPrototypeFlow, hasComponentSetAncestor, outerPrototypeFrame, prototypeFlowsOnPage, removePrototypeFlow,
  updatePrototypeFlow, validFlowDescription,
} from './prototype-flows'
import { useProfessionalDialogText } from './professional-dialog-messages'

const PROTOTYPE_RUN_TIP_COPY: Readonly<Record<'zh-CN' | 'en', { title: string; body: string; dismiss: string }>> = Object.freeze({
  'zh-CN': {
    title: '运行原型',
    body: '点击右上角顶栏中的 ▶ 按钮即可预览当前页面的原型；选中顶层画板后可添加流程起点。',
    dismiss: '关闭运行原型提示',
  },
  en: {
    title: 'Running your prototype',
    body: 'Click ▶ in the top-right bar to preview this page, or select a top-level frame to add a flow starting point.',
    dismiss: 'Dismiss prototype tip',
  },
})

export function PrototypeFlowsPanel({ editor, doc, pageId, selection, onPreview, compactEmpty = false }: {
  editor: Editor
  doc: DesignDocument
  pageId: string
  selection: readonly string[]
  onPreview: (startNode?: string) => void
  compactEmpty?: boolean
}) {
  const { locale, tr } = useProfessionalDialogText()
  const en = locale === 'en'
  const title = en ? 'Prototype flows' : '原型流程'
  const id = useId()
  const [tipDismissed, setTipDismissed] = useState(false)
  const editorReadOnly = useEditorReadOnly(editor)
  const flows = useMemo(() => prototypeFlowsOnPage(doc, pageId), [doc, pageId])
  const parents = editor.parentMap()
  const readOnly = editorReadOnly || isProtectedPage(doc, pageId)
  const selected = selection.length === 1 ? doc.nodes[selection[0]] : undefined
  const canAdd = !readOnly && selected?.kind === 'frame' && !selected.componentSet && !isEffectivelyLocked(doc, selected.id, parents) &&
    !flows.some(flow => flow.startNode === selected.id) &&
    outerPrototypeFrame(doc, selected.id, parents) === selected.id &&
    !hasComponentSetAncestor(doc, selected.id, parents)
  const occupied = new Set(flows.map(flow => flow.startNode))
  const page = doc.pages.find(page => page.id === pageId)
  const freeFrames: string[] = []
  const collectFreeFrames = (ids: readonly string[]) => {
    for (const childId of ids) {
      const node = doc.nodes[childId]
      if (!node || isEffectivelyLocked(doc, childId, parents)) continue
      if (node.kind === 'section' && !node.componentSet) {
        collectFreeFrames(node.children)
      } else if (node.kind === 'frame' && !node.componentSet && !occupied.has(childId) &&
          outerPrototypeFrame(doc, childId, parents) === childId &&
          !hasComponentSetAncestor(doc, childId, parents)) {
        freeFrames.push(childId)
      }
    }
  }
  collectFreeFrames(page?.children ?? [])
  const run = (next: () => void) => {
    if (!editor.state.busy && !editor.interactionActive && commitPendingEdits(editor)) next()
  }
  const runMutation = (next: () => void) => {
    if (readOnly || editor.readOnly || isProtectedPage(editor.state.doc, pageId)) return
    run(next)
  }
  const runTipCard = compactEmpty && flows.length === 0 && !tipDismissed ? (
    <aside className="prototype-run-tip" data-testid="prototype-run-tip" aria-label={PROTOTYPE_RUN_TIP_COPY[locale].title}>
      <div className="prototype-run-tip-header">
        <strong>{PROTOTYPE_RUN_TIP_COPY[locale].title}</strong>
        <button
          type="button"
          className="prototype-run-tip-dismiss"
          data-testid="prototype-run-tip-dismiss"
          aria-label={PROTOTYPE_RUN_TIP_COPY[locale].dismiss}
          onClick={() => setTipDismissed(true)}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <p>{PROTOTYPE_RUN_TIP_COPY[locale].body}</p>
    </aside>
  ) : null
  if (compactEmpty && flows.length === 0 && !canAdd) return runTipCard
  return <>
    <section className="prototype-flows" aria-labelledby={id}>
    <header>
      <h3 id={id}>{title}</h3>
      <button type="button" disabled={!canAdd} onClick={() => runMutation(() => {
        if (!selected) return
        editor.change('添加流程起点', draft => addPrototypeFlow(draft, pageId, selected.id))
      })}>
        {en ? 'Add starting point' : '添加流程起点'}
      </button>
    </header>
    {flows.map(flow => {
      const flowLocked = readOnly || isEffectivelyLocked(doc, flow.startNode, parents)
      return <div className="prototype-flow" key={flow.id} data-flow-start={flow.startNode}>
      <DraftInput editor={editor} aria-label={en ? `Flow name · ${flow.name}` : `流程名称 · ${flow.name}`}
        disabled={flowLocked}
        value={flow.name} normalize={value => value.trim()} validate={validFlowName} onCommit={value => {
          if (flowLocked || editor.readOnly || isProtectedPage(editor.state.doc, pageId)) return
          editor.change('重命名原型流程', draft => updatePrototypeFlow(draft, pageId, flow.id, { name: value }))
        }} />
      <DraftInput editor={editor} aria-label={en ? `Flow description · ${flow.name}` : `流程描述 · ${flow.name}`}
        disabled={flowLocked}
        value={flow.description ?? ''} placeholder={en ? 'Flow description' : '流程描述'}
        normalize={value => value.trim()} validate={validFlowDescription}
        onCommit={value => {
          if (flowLocked || editor.readOnly || isProtectedPage(editor.state.doc, pageId)) return
          editor.change('更新原型流程描述', draft => updatePrototypeFlow(draft, pageId, flow.id, { description: value }))
        }} />
      <label className="prototype-flow-start">
        {en ? 'Start' : '起点'}
        <AppSelect
          ariaLabel={en ? `Starting frame · ${flow.name}` : `流程起点 · ${flow.name}`}
          disabled={flowLocked}
          value={flow.startNode}
          options={[flow.startNode, ...freeFrames].map(frame => ({ value: frame, label: doc.nodes[frame].name }))}
          onChange={startNode => {
            if (flowLocked) return
            runMutation(() => editor.change('移动原型流程起点', draft => updatePrototypeFlow(draft, pageId, flow.id, { startNode })))
          }}
        />
      </label>
      <div className="prototype-flow-actions">
        <button type="button" aria-label={en ? `Preview ${flow.name}` : `预览 ${flow.name}`}
          onClick={() => run(() => onPreview(flow.startNode))}><Play size={14} aria-hidden="true" />{en ? 'Preview' : '预览'}</button>
        <button type="button" aria-label={en ? `Select frame · ${flow.name}` : `定位起点 · ${flow.name}`} onClick={() => run(() => {
          const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
          if (canvas) jumpToNode(editor, flow.startNode, { width: canvas.clientWidth, height: canvas.clientHeight })
        })}><Crosshair size={14} aria-hidden="true" /></button>
        <button type="button" aria-label={en ? `Remove flow · ${flow.name}` : `移除流程 · ${flow.name}`}
          disabled={flowLocked}
          onClick={() => {
            if (flowLocked) return
            runMutation(() => editor.change('移除原型流程', draft => removePrototypeFlow(draft, pageId, flow.id)))
          }}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
    })}
    {!compactEmpty && flows.length === 0 && <button type="button" disabled={!page?.children.length} onClick={() => run(() => onPreview())}>
      {tr('播放原型')}
    </button>}
  </section>
  {runTipCard}
  </>
}
