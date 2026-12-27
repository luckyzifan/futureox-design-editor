import { useSyncExternalStore } from 'react'
import { AppSelect } from './AppSelect'
import { DraftInput } from './DraftInput'
import { TextInput } from './TextEditor'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { paint, type ConnectorEndpoint, type DesignNode } from './model'
import { NumberField } from './fields'
import { isEffectivelyLocked } from './layer-lock'
import { unbindNodeProperties } from './node-bindings'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { boardToolLabel, boardToolNames, figjamStickyPalette, resizeTable, type BoardTool } from './board-tools'
import { isSpecification, specificationMarkdownFileName, specificationText } from './specifications'
import { download } from './persistence'

function ConnectorInspector({ editor, node }: { editor: Editor; node: DesignNode }) {
  const { locale } = useProfessionalDialogText()
  const en = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const editorSlice = useEditorPanelSlice(editor, state => ({
    doc: state.doc,
    page: state.page,
    busy: state.busy,
  }))
  const interactionActive = useSyncExternalStore(editor.subscribe, () => editor.interactionActive)
  const connector = node.connector
  if (!connector) return null
  const doc = editorSlice.doc
  const page = doc.pages.find(item => item.id === editorSlice.page)
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const locked = Boolean(
    readOnly || editor.readOnly || editorSlice.busy || editor.state.busy || interactionActive || editor.interactionActive ||
    isProtectedPage(doc, editorSlice.page) ||
    protectedNodeReason(doc, node.id, protectedScope) !== null ||
    isEffectivelyLocked(doc, node.id, parents),
  )
  const eligibleTargets: DesignNode[] = []
  const collect = (ids: readonly string[]) => {
    for (const id of ids) {
      const candidate = doc.nodes[id]
      if (!candidate || candidate.id === node.id || candidate.visible === false) continue
      if (!candidate.connector && candidate.kind !== 'slice') eligibleTargets.push(candidate)
      if (candidate.children.length) collect(candidate.children)
    }
  }
  if (page) collect(page.children)

  const updateEndpoint = (end: 'from' | 'to', patch: (current: ConnectorEndpoint) => ConnectorEndpoint, label: string) => {
    if (locked) return
    editor.update([node.id], draft => {
      if (!draft.connector) return
      draft.connector = { ...draft.connector, [end]: patch(draft.connector[end]) }
    }, label)
  }
  const renderEndpoint = (end: 'from' | 'to', title: string) => {
    const endpoint = connector[end]
    const otherEnd = end === 'from' ? 'to' : 'from'
    const oppositeNodeId = connector[otherEnd].nodeId
    const boundNode = endpoint.nodeId ? doc.nodes[endpoint.nodeId] : undefined
    const endpointTargets = eligibleTargets.filter(target => target.id !== oppositeNodeId)
    const options = [
      { value: '', label: en ? 'Free point' : '自由端点' },
      ...(boundNode && boundNode.id !== oppositeNodeId && !endpointTargets.some(target => target.id === boundNode.id)
        ? [{ value: boundNode.id, label: boundNode.name }] : []),
      ...endpointTargets.map(target => ({ value: target.id, label: target.name })),
    ]
    return (
      <div className="connector-endpoint" data-connector-endpoint={end}>
        <label className="labeled-select">
          <span>{title}</span>
          <AppSelect
            ariaLabel={title}
            disabled={locked}
            value={boundNode ? boundNode.id : ''}
            options={options}
            onChange={targetId => {
              if (locked) return
              if (!targetId) {
                updateEndpoint(end, current => ({ point: { ...current.point } }), '解绑连接线端点')
              } else {
                if (targetId === oppositeNodeId) return
                updateEndpoint(end, current => ({ point: { ...current.point }, nodeId: targetId, anchor: current.anchor ?? { x: 0.5, y: 0.5 } }), '绑定连接线端点')
              }
            }}
          />
        </label>
        {boundNode ? (
          <div className="connector-endpoint-actions">
            <span className="connector-bound-name" title={boundNode.name}>{en ? `Attached: ${boundNode.name}` : `已绑定：${boundNode.name}`}</span>
            <button
              type="button"
              data-testid={`connector-detach-${end}`}
              disabled={locked}
              onClick={() => updateEndpoint(end, current => ({ point: { ...current.point } }), '解绑连接线端点')}
            >
              {en ? 'Detach' : '解绑'}
            </button>
          </div>
        ) : (
          <div className="field-grid">
            <NumberField
              label={`${title} X`}
              value={endpoint.point.x}
              disabled={locked}
              onChange={value => updateEndpoint(end, current => ({ point: { x: value, y: current.point.y } }), '移动连接线端点')}
            />
            <NumberField
              label={`${title} Y`}
              value={endpoint.point.y}
              disabled={locked}
              onChange={value => updateEndpoint(end, current => ({ point: { x: current.point.x, y: value } }), '移动连接线端点')}
            />
          </div>
        )}
      </div>
    )
  }

  return (
    <section className="connector-panel" data-testid="connector-inspector" aria-label={en ? 'Connector' : '连接器'}>
      <h3>{en ? 'Connector' : '连接器'}</h3>
      <label className="connector-label-field">
        <span>{en ? 'Label' : '标签'}</span>
        <DraftInput
          key={`conn-label-text:${node.id}`}
          editor={editor}
          aria-label={en ? 'Connector label' : '连接器标签'}
          data-testid="connector-label-input"
          disabled={locked}
          value={node.text && node.text !== '双击编辑文字' ? node.text : ''}
          placeholder={en ? 'Add text on path' : '在路径上添加标签文字'}
          normalize={value => value}
          validate={value => value.length <= 500}
          onCommit={value => { if (!locked) editor.update([node.id], { text: value }, '修改连接器标签') }}
        />
      </label>
      <div className="field-grid">
        <NumberField
          label={en ? 'Label position %' : '标签位置 %'}
          value={Math.round((connector.labelPosition ?? 0.5) * 100)}
          min={0}
          max={100}
          disabled={locked}
          onChange={value => {
            if (locked) return
            editor.update([node.id], draft => {
              if (draft.connector) draft.connector = { ...draft.connector, labelPosition: Math.max(0, Math.min(1, value / 100)) }
            }, '修改连接器标签位置')
          }}
        />
        <label className="check-row">
          <input
            type="checkbox"
            data-testid="connector-label-background"
            disabled={locked}
            checked={connector.labelBackground !== false}
            onChange={event => {
              if (locked) return
              editor.update([node.id], draft => {
                if (draft.connector) draft.connector = { ...draft.connector, labelBackground: event.target.checked }
              }, '切换连接器标签背景')
            }}
          />
          {en ? 'Label background' : '标签背景'}
        </label>
      </div>
      <label className="connector-label-field">
        <span>{en ? 'Layer name' : '图层名称'}</span>
        <DraftInput
          key={`conn-name:${node.id}`}
          editor={editor}
          aria-label={en ? 'Connector layer name' : '连接器图层名称'}
          disabled={locked}
          value={node.name}
          normalize={value => value.trim()}
          validate={value => value.length > 0 && value.length <= 200}
          onCommit={value => { if (!locked) editor.update([node.id], { name: value }, '重命名连接器') }}
        />
      </label>
      <div className="connector-style-group" role="group" aria-label={en ? 'Connector style' : '连接线样式'}>
        {(['straight', 'elbow'] as const).map(style => (
          <button
            key={style}
            type="button"
            data-testid={`connector-style-${style}`}
            aria-pressed={connector.style === style}
            disabled={locked}
            onClick={() => {
              if (locked || connector.style === style) return
              editor.update([node.id], draft => {
                if (draft.connector) draft.connector = { ...draft.connector, style }
              }, '修改连接线样式')
            }}
          >
            {style === 'straight' ? (en ? 'Straight' : '直线') : (en ? 'Elbow' : '折线')}
          </button>
        ))}
      </div>
      {renderEndpoint('from', en ? 'Start' : '起点')}
      {renderEndpoint('to', en ? 'End' : '终点')}
      <button
        type="button"
        className="connector-swap-btn"
        data-testid="connector-swap-ends"
        disabled={locked}
        onClick={() => {
          if (locked) return
          editor.update([node.id], draft => {
            if (!draft.connector) return
            draft.connector = { ...draft.connector, from: draft.connector.to, to: draft.connector.from }
          }, '交换连接线起终点')
        }}
      >
        {en ? 'Swap ends' : '交换起终点'}
      </button>
    </section>
  )
}

export function BoardPanel({ editor, node, onEditSpecification }: {
  editor: Editor
  node: DesignNode
  onEditSpecification?: (id: string) => void
}) {
  const { locale, tr } = useProfessionalDialogText()
  const en = locale === 'en'
  const specCopy = specificationText[locale]
  const readOnly = useEditorReadOnly(editor)
  const editorSlice = useEditorPanelSlice(editor, state => ({
    doc: state.doc,
    page: state.page,
    busy: state.busy,
  }))
  const interactionActive = useSyncExternalStore(editor.subscribe, () => editor.interactionActive)
  const board = node.board
  if (!board && !node.connector) return null
  if (node.connector && !board) return <ConnectorInspector editor={editor} node={node} />
  const doc = editorSlice.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const locked = Boolean(
    readOnly || editor.readOnly || editorSlice.busy || editor.state.busy || interactionActive || editor.interactionActive ||
    isProtectedPage(doc, editorSlice.page) ||
    protectedNodeReason(doc, node.id, protectedScope) !== null ||
    isEffectivelyLocked(doc, node.id, parents),
  )
  const text = node.children.map((id) => doc.nodes[id]).find((n) => n?.kind === 'text')
  const defaultTitle = board && board.kind in boardToolNames && node.name === boardToolNames[board.kind as BoardTool]
    ? boardToolLabel(board.kind as BoardTool, locale)
    : node.name
  return (
    <>
      {node.connector && <ConnectorInspector editor={editor} node={node} />}
      {board && (
        <section aria-label={tr('白板内容')}>
          <h3>{defaultTitle}</h3>
          {board.kind === 'sticky' && (() => {
            const activeColor = node.fills.find(f => f.visible !== false && f.kind === 'solid')?.color?.toUpperCase()
            return (
              <div
                className="sticky-palette-swatches"
                role="group"
                data-testid="sticky-color-palette"
                aria-label={en ? 'Sticky note color' : '便签颜色'}
              >
                {figjamStickyPalette.map(swatch => {
                  const selected = activeColor === swatch.toUpperCase()
                  return (
                    <button
                      key={swatch}
                      type="button"
                      className={selected ? 'sticky-color-swatch active' : 'sticky-color-swatch'}
                      data-testid={`sticky-swatch-${swatch.slice(1).toLowerCase()}`}
                      data-color={swatch}
                      aria-label={en ? `Sticky color ${swatch}` : `便签颜色 ${swatch}`}
                      aria-pressed={selected}
                      title={swatch}
                      disabled={locked}
                      style={{ backgroundColor: swatch }}
                      onClick={() => {
                        if (locked) return
                        const first = node.fills[0]
                        if (first && first.kind === 'solid' && first.visible !== false && first.color.toUpperCase() === swatch.toUpperCase() && !node.bindings?.['fills.0.color']) return
                        editor.updateProperties([node.id], draft => {
                          if (draft.fills.length && draft.fills[0].kind === 'solid') {
                            draft.fills[0] = { ...draft.fills[0], color: swatch, visible: true }
                          } else {
                            draft.fills = [paint(swatch)]
                          }
                          unbindNodeProperties(draft, ['fills.0.color'])
                        }, '修改便签颜色')
                      }}
                    />
                  )
                })}
              </div>
            )
          })()}
          {board.kind === 'table' && (
            <>
              <div className="field-grid">
                <NumberField
                  label={en ? 'Rows' : '表格行数'}
                  value={board.rows || 3}
                  min={1}
                  max={50}
                  disabled={locked}
                  onChange={(v) => {
                    if (locked) return
                    try {
                      resizeTable(editor, node.id, Math.round(v), board.columns || 3, locale)
                    } catch (e) {
                      editor.notify(String(e))
                    }
                  }}
                />
                <NumberField
                  label={en ? 'Columns' : '表格列数'}
                  value={board.columns || 3}
                  min={1}
                  max={30}
                  disabled={locked}
                  onChange={(v) => {
                    if (locked) return
                    try {
                      resizeTable(editor, node.id, board.rows || 3, Math.round(v), locale)
                    } catch (e) {
                      editor.notify(String(e))
                    }
                  }}
                />
              </div>
              <div className="field-grid">
                <button
                  type="button"
                  data-testid="table-add-row"
                  disabled={locked || (board.rows || 3) >= 50 || ((board.rows || 3) + 1) * (board.columns || 3) > 600}
                  onClick={() => {
                    const currentRows = board.rows || 3
                    const currentColumns = board.columns || 3
                    if (locked || currentRows >= 50 || (currentRows + 1) * currentColumns > 600) return
                    try { resizeTable(editor, node.id, currentRows + 1, currentColumns, locale) }
                    catch (e) { editor.notify(String(e)) }
                  }}
                >
                  {en ? '+ Add row' : '+ 添加行'}
                </button>
                <button
                  type="button"
                  data-testid="table-add-column"
                  disabled={locked || (board.columns || 3) >= 30 || (board.rows || 3) * ((board.columns || 3) + 1) > 600}
                  onClick={() => {
                    const currentRows = board.rows || 3
                    const currentColumns = board.columns || 3
                    if (locked || currentColumns >= 30 || currentRows * (currentColumns + 1) > 600) return
                    try { resizeTable(editor, node.id, currentRows, currentColumns + 1, locale) }
                    catch (e) { editor.notify(String(e)) }
                  }}
                >
                  {en ? '+ Add column' : '+ 添加列'}
                </button>
              </div>
            </>
          )}
          {board.kind === 'code-block' && <label>{tr('代码语言')}<AppSelect
            ariaLabel={tr('代码语言')}
            disabled={locked}
            value={board.language || 'plain'}
            options={['plain', 'javascript', 'typescript', 'rust', 'python', 'json'].map(l => ({ value: l, label: l }))}
            onChange={next => { if (locked) return; editor.updateProperties([node.id], n => { n.board!.language = next }, '设置代码语言') }}
          /></label>}
          {board.kind === 'spec' && isSpecification(node) && (
            <div className="field-grid" data-testid="spec-inspector-actions">
              <button
                type="button"
                data-testid="spec-edit-button"
                disabled={locked || !onEditSpecification}
                onClick={() => { if (!locked) onEditSpecification?.(node.id) }}
              >
                {specCopy.edit}
              </button>
              <button
                type="button"
                data-testid="spec-export-markdown"
                disabled={!node.text.length}
                onClick={() => download(
                  specificationMarkdownFileName(node.name, specCopy.untitled),
                  new Blob([node.text], { type: 'text/markdown;charset=utf-8' }),
                )}
              >
                {specCopy.export}
              </button>
            </div>
          )}
          {text && !locked && <TextInput key={text.id} node={text} editor={editor} />}
        </section>
      )}
    </>
  )
}
