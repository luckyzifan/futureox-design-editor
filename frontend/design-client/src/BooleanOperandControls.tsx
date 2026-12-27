import { memo, useMemo } from 'react'
import {
  SquaresExclude,
  SquaresIntersect,
  SquaresSubtract,
  SquaresUnite,
} from 'lucide-react'
import { AppSelect } from './AppSelect'
import {
  BOOLEAN_OPERAND_OPERATIONS,
  booleanOperandParentInfo,
  canEditBooleanOperandOperation,
  setBooleanOperandOperation,
} from './boolean-subpath-ops'
import type { Editor } from './engine'
import type { ParentMap } from './geometry'
import type { BooleanOperandOperation, DesignDocument, DesignNode } from './model'
import {
  booleanOperandOperationLabel,
  booleanParentOperandHeading,
  usePropertyText,
} from './property-interface-messages'

export const BooleanOperandIcon = memo(function BooleanOperandIcon({
  operation,
  size = 12,
}: {
  operation: BooleanOperandOperation
  size?: number
}) {
  switch (operation) {
    case 'union':
      return <SquaresUnite size={size} aria-hidden="true" />
    case 'subtract':
      return <SquaresSubtract size={size} aria-hidden="true" />
    case 'intersect':
      return <SquaresIntersect size={size} aria-hidden="true" />
    case 'exclude':
      return <SquaresExclude size={size} aria-hidden="true" />
    case 'none':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" />
          <rect x="6.2" y="6.2" width="7.6" height="7.6" rx="1" />
        </svg>
      )
  }
})

export function InspectorBooleanOperandBanner({
  editor,
  doc,
  node,
  parent,
  parents,
  busy,
  interactionActive,
}: {
  editor: Editor
  doc: DesignDocument
  node: DesignNode
  parent: DesignNode
  parents: ParentMap
  busy: boolean
  interactionActive: boolean
}) {
  const { locale, uiMode, tr } = usePropertyText()
  const info = booleanOperandParentInfo(doc, node.id, parents)
  const editable =
    canEditBooleanOperandOperation(doc, node.id, parents) &&
    !busy &&
    !interactionActive &&
    !editor.readOnly

  return (
    <div
      className="boolean-parent-banner"
      data-testid="boolean-parent-banner"
      data-parent-id={parent.id}
      data-operand-index={info?.index}
      data-boolean-operand-op={info && !info.isBase ? info.effectiveOperation : undefined}
    >
      <div className="boolean-parent-banner-head">
        <span>{booleanParentOperandHeading(parent.name, locale)}</span>
        <button
          type="button"
          disabled={busy || interactionActive}
          onClick={() => {
            if (busy || interactionActive || editor.state.busy || editor.interactionActive) return
            editor.select([parent.id])
          }}
        >
          {tr('返回布尔组')}
        </button>
      </div>
      {info && !info.isBase ? (
        <div
          className="boolean-operand-strip"
          data-testid="boolean-operand-controls"
          role="group"
          aria-label={tr('子路径布尔运算')}
        >
          {BOOLEAN_OPERAND_OPERATIONS.map((op) => {
            const label = booleanOperandOperationLabel(op, locale, uiMode)
            return (
              <button
                key={op}
                type="button"
                data-boolean-operand-op={op}
                aria-pressed={info.effectiveOperation === op}
                title={label}
                disabled={!editable}
                onClick={() => {
                  if (!editable) return
                  setBooleanOperandOperation(editor, node.id, op)
                }}
              >
                <BooleanOperandIcon operation={op} size={12} />
                <span>{label}</span>
              </button>
            )
          })}
        </div>
      ) : (
        <div className="boolean-operand-base-note" data-testid="boolean-operand-base-note">
          {tr('基础子路径')}
        </div>
      )}
    </div>
  )
}

export const LayerBooleanOperandBadge = memo(function LayerBooleanOperandBadge({
  editor,
  doc,
  nodeId,
  parents,
  disabled,
}: {
  editor: Editor
  doc: DesignDocument
  nodeId: string
  parents: ParentMap
  disabled: boolean
}) {
  const { locale, uiMode, tr } = usePropertyText()
  const info = booleanOperandParentInfo(doc, nodeId, parents)
  const options = useMemo(
    () =>
      BOOLEAN_OPERAND_OPERATIONS.map((op) => {
        const label = booleanOperandOperationLabel(op, locale, uiMode)
        return {
          value: op,
          triggerLabel: <BooleanOperandIcon operation={op} size={12} />,
          label: (
            <span className="boolean-operand-option-label">
              <BooleanOperandIcon operation={op} size={12} />
              <span>{label}</span>
            </span>
          ),
        }
      }),
    [locale, uiMode],
  )
  if (!info || info.isBase) return null

  const editable =
    !disabled &&
    canEditBooleanOperandOperation(doc, nodeId, parents) &&
    !editor.readOnly &&
    !editor.state.busy &&
    !editor.interactionActive
  const currentLabel = booleanOperandOperationLabel(info.effectiveOperation, locale, uiMode)
  const tooltip = `${tr('子路径布尔运算')} · ${currentLabel}`

  return (
    <span
      className="layer-boolean-operand-badge"
      title={tooltip}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <AppSelect<BooleanOperandOperation>
        ariaLabel={tr('子路径布尔运算')}
        value={info.effectiveOperation}
        options={options}
        disabled={!editable}
        minMenuWidth={136}
        className="layer-boolean-operand-select"
        triggerClassName="layer-boolean-operand-trigger"
        triggerTestId={`layer-boolean-operand-${nodeId}`}
        menuTestId={`layer-boolean-operand-menu-${nodeId}`}
        triggerProps={{
          'data-boolean-operand-op': info.effectiveOperation,
          'data-node-id': nodeId,
        }}
        onChange={(nextOp) => {
          if (!editable) return
          setBooleanOperandOperation(editor, nodeId, nextOp)
        }}
      />
    </span>
  )
})
