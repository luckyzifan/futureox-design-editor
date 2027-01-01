import { SketchSelect } from './SketchSelect'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import { PrototypeScrollAlignment } from './PrototypeScrollAlignment'
import type { InterfaceLocale } from './interface-preference'
import { logicActionLegend, useProfessionalDialogText } from './professional-dialog-messages'
import { validatePrototype } from './automation/interactions'
import type { DesignDocument, DesignNode } from './model'
import { allParents } from './geometry'
import { prototypeVariableChoices } from './prototype-editing-policy'
import { isProtectedPage } from './fig-document'
import { variantOwner, variantMembers } from './sketch-variants'
import { topLevelPrototypeTargets, defaultPrototypeNavigateTarget } from './prototype-flows'
import { isPrototypeVariableModeAction, prototypeActionVariableTarget, type Interaction, type PrototypeAction } from './prototype'
import { PROTOTYPE_BUILTIN_FUNCS, type BuiltinFunc, type ConditionalBranch, type Expr } from './prototype-logic'
const literal = (): Expr => ({ kind: 'literal', value: true })
type LogicVariable = { kind: string; name: string }
type LogicVariables = [string, LogicVariable][]
type LiteralKind = 'boolean' | 'number' | 'string' | 'color'
type UnaryOp = Extract<Expr, { kind: 'unary' }>['op']
const logicVariables = (doc: DesignDocument): LogicVariables =>
  prototypeVariableChoices(doc.designSystem).filter(([, value]) =>
    value.kind === 'number' || value.kind === 'string' || value.kind === 'boolean' || value.kind === 'color')
const literalValueFor = (kind: LogicVariable['kind'] | undefined) =>
  kind === 'number' ? 0 : kind === 'boolean' ? true : kind === 'color' ? '#000000' : ''
const literalFor = (kind: LogicVariable['kind'] | undefined): Expr =>
  ({ kind: 'literal', value: literalValueFor(kind) })
/** Color literals are plain string scalars; recognize their authored form for the type picker. */
const literalKindFor = (value: Expr & { kind: 'literal' }): LiteralKind =>
  typeof value.value === 'boolean' ? 'boolean'
    : typeof value.value === 'number' ? 'number'
      : value.value.startsWith('#') || value.value.startsWith('color(') ? 'color' : 'string'

const LOGIC_ACTION_LABELS: Readonly<Record<string, readonly [zh: string, en: string]>> = {
  if: ['条件分支', 'Conditional (if)'],
  'set-variable': ['设置变量', 'Set variable'],
  'set-variable-mode': ['设置变量模式', 'Set variable mode'],
  navigate: ['跳转到', 'Navigate to'],
  'swap-with': ['替换页面', 'Swap screen'],
  'set-visibility': ['图层显隐', 'Set visibility'],
  media: ['媒体（只读）', 'Media (read-only)'],
  'play-animation': ['播放动画（只读）', 'Play animation (read-only)'],
  'pause-animation': ['暂停动画（只读）', 'Pause animation (read-only)'],
  'stop-animation': ['停止动画（只读）', 'Stop animation (read-only)'],
  overlay: ['打开浮层', 'Open overlay'],
  'swap-overlay': ['替换浮层', 'Swap overlay'],
  'change-to': ['切换组件变体', 'Change to'],
  'open-link': ['打开链接', 'Open link'],
  back: ['返回', 'Back'],
  'close-overlay': ['关闭浮层', 'Close overlay'],
  'scroll-to': ['滚动到', 'Scroll to'],
}

const LOCALE_INDEX: Readonly<Record<InterfaceLocale, 0 | 1>> = { 'zh-CN': 0, en: 1 }

const LOGIC_MESSAGES: Readonly<Record<InterfaceLocale, {
  boolTrue: string
  boolFalse: string
  none: string
  visibilityMode: string
  show: string
  hide: string
  toggle: string
  readOnlyDetails: string
  readOnlyHint: string
  target: string
  currentMedia: string
  command: string
  relativeTime: string
  absoluteTime: string
  animationClip: string
  limitsNote: string
  funcCall: string
  funcName: string
  funcArg: string
  elseIfHeading: string
  addElseIf: string
  removeElseIf: string
  modeScope: string
  modeScopeGlobal: string
  linkSource: string
  linkStatic: string
  linkDynamic: string
}>> = {
  'zh-CN': {
    boolTrue: '真',
    boolFalse: '假',
    none: '无',
    visibilityMode: '显隐模式',
    show: '显示',
    hide: '隐藏',
    toggle: '切换',
    readOnlyDetails: '只读动作详情',
    readOnlyHint: '保留此动作；请在主原型检视器编辑其属性。',
    target: '目标',
    currentMedia: '当前媒体',
    command: '命令',
    relativeTime: '相对时间（秒）',
    absoluteTime: '绝对时间（秒）',
    animationClip: '动画片段',
    limitsNote: '按顺序执行；数字 ±10¹²、文本 4096 字节、深度 16、单事件 256 节点。',
    funcCall: '函数',
    funcName: '函数名',
    funcArg: '参数',
    elseIfHeading: '否则如果',
    addElseIf: '添加否则如果',
    removeElseIf: '删除否则如果',
    modeScope: '模式作用域',
    modeScopeGlobal: '全局',
    linkSource: '链接来源',
    linkStatic: '固定链接',
    linkDynamic: '动态表达式',
  },
  en: {
    boolTrue: 'True',
    boolFalse: 'False',
    none: 'None',
    visibilityMode: 'Visibility mode',
    show: 'Show',
    hide: 'Hide',
    toggle: 'Toggle',
    readOnlyDetails: 'Read-only action details',
    readOnlyHint: 'This action is preserved; edit its properties in the main interaction inspector.',
    target: 'Target',
    currentMedia: 'Current media',
    command: 'Command',
    relativeTime: 'Relative time (s)',
    absoluteTime: 'Absolute time (s)',
    animationClip: 'Animation clip',
    limitsNote: 'Executed in order; numbers ±10¹², strings 4096 bytes, depth 16, 256 nodes per event.',
    funcCall: 'Function',
    funcName: 'Function name',
    funcArg: 'Argument',
    elseIfHeading: 'Else if',
    addElseIf: 'Add else if',
    removeElseIf: 'Remove else if',
    modeScope: 'Mode scope',
    modeScopeGlobal: 'Global',
    linkSource: 'Link source',
    linkStatic: 'Static URL',
    linkDynamic: 'Dynamic expression',
  },
}

const VALIDATION_MESSAGES_ZH: Readonly<Record<string, string>> = {
  'Prototype binary type mismatch': '二元运算的操作数类型不匹配',
  'Prototype unary type mismatch': '一元运算的操作数类型不匹配',
  'Prototype ternary condition requires boolean': '三元运算的条件必须为布尔值',
  'Prototype if requires boolean expression and branches': '条件分支需要布尔表达式及有效的分支',
  'Prototype expression variable missing or unsupported': '表达式变量不存在或不受支持',
  'Prototype function arity mismatch': '函数参数数量不匹配',
  'Prototype function argument type mismatch': '函数参数类型不匹配',
  'Unknown prototype function': '未知的函数名称',
  'Prototype linkParam expression must return string': '动态链接表达式必须返回文本',
  'Invalid or unsafe prototype link URL': '外部链接地址无效或协议不安全',
  'Missing prototype target node': '作用域目标容器不存在',
  'Interaction owner missing': '交互所属图层不存在',
  'Unknown prototype variable mode': '未知的原型变量模式',
}

const TARGET_KINDS = ['navigate','swap-with','overlay','swap-overlay','change-to','scroll-to','set-visibility'] as const
const READONLY_KINDS: readonly string[] = ['media','play-animation','pause-animation','stop-animation']
const BINARY_OP_LABELS: Readonly<Record<string, readonly [zh: string, en: string]>> = {
  eq: ['等于 (=)', 'Equals (=)'],
  ne: ['不等于 (≠)', 'Not equal (≠)'],
  lt: ['小于 (<)', 'Less than (<)'],
  lte: ['小于等于 (≤)', 'Less or equal (≤)'],
  gt: ['大于 (>)', 'Greater than (>)'],
  gte: ['大于等于 (≥)', 'Greater or equal (≥)'],
  and: ['并且 (AND)', 'And'],
  or: ['或者 (OR)', 'Or'],
  add: ['加 (+)', 'Add (+)'],
  subtract: ['减 (−)', 'Subtract (−)'],
  multiply: ['乘 (×)', 'Multiply (×)'],
  divide: ['除 (÷)', 'Divide (÷)'],
  mod: ['取模 (%)', 'Modulo (%)'],
  concat: ['拼接文本', 'Concatenate'],
}
const CALL_FUNC_LABELS: Readonly<Record<BuiltinFunc, readonly [zh: string, en: string]>> = {
  round: ['四舍五入 (round)', 'Round (round)'],
  floor: ['向下取整 (floor)', 'Floor (floor)'],
  ceil: ['向上取整 (ceil)', 'Ceil (ceil)'],
  abs: ['绝对值 (abs)', 'Absolute (abs)'],
  min: ['最小值 (min)', 'Min (min)'],
  max: ['最大值 (max)', 'Max (max)'],
  length: ['文本长度 (length)', 'Length (length)'],
}

function collectPageNodeIds(doc: DesignDocument, pageId: string): Set<string> {
  const page = doc.pages.find(p => p.id === pageId)
  const ids = new Set<string>()
  if (!page) return ids
  const walk = (id: string) => {
    if (ids.has(id)) return
    const node = doc.nodes[id]
    if (!node) return
    ids.add(id)
    for (const child of node.children) walk(child)
  }
  for (const child of page.children) walk(child)
  return ids
}

function resolveLogicPageId(doc: DesignDocument, ownerId: string | undefined, explicitPageId?: string): string | undefined {
  if (explicitPageId && doc.pages.some(p => p.id === explicitPageId)) return explicitPageId
  if (ownerId) {
    const visited = new Set<string>()
    for (const page of doc.pages) {
      const pending = [...page.children]
      while (pending.length) {
        const id = pending.pop()
        if (id === undefined || visited.has(id)) continue
        const node = doc.nodes[id]
        if (!node) continue
        visited.add(id)
        if (id === ownerId) return page.id
        pending.push(...node.children)
      }
    }
  }
  return doc.pages[0]?.id
}

function logicTargetsForAction(
  doc: DesignDocument,
  pageNodeIds: Set<string>,
  pageId: string | undefined,
  ownerId: string | undefined,
  kind: PrototypeAction['kind'],
): DesignNode[] {
  let nodes: DesignNode[]
  if (kind === 'navigate' || kind === 'swap-with' || kind === 'overlay' || kind === 'swap-overlay') {
    nodes = pageId ? topLevelPrototypeTargets(doc, pageId).filter(n =>
      n.id !== ownerId && (n.kind === 'frame' || kind === 'navigate' || kind === 'swap-with')) : []
  } else if (kind === 'change-to') {
    const parents = allParents(doc)
    let source = ownerId
    for (let depth = 0; depth < 128 && source && doc.nodes[source] && !doc.nodes[source].component; depth++) {
      const instanceSource = doc.nodes[source].instance?.componentId
      source = instanceSource || parents.get(source)
    }
    const family = source && doc.nodes[source]?.component ? variantOwner(doc, source, parents) : undefined
    nodes = family?.componentSet ? variantMembers(doc, family)
      .map(id => doc.nodes[id])
      .filter(n => !!n?.component && n.id !== source && !n.instanceOrigin) : []
  } else if (kind === 'set-visibility') {
    nodes = [...pageNodeIds].map(id => doc.nodes[id]).filter(n => !!n && !n.instanceOrigin && !n.componentSet && n.kind !== 'slice')
  } else {
    nodes = [...pageNodeIds].map(id => doc.nodes[id]).filter(n => !!n && !n.instanceOrigin)
  }
  return nodes
}

/** Commit a literal text draft without turning `-`, `.` or an empty field into NaN. */
export function literalDraft(value: Expr & { kind: 'literal' }, text: string): Expr {
  if (typeof value.value !== 'number') return { ...value, value: text }
  const next = Number(text)
  return text.trim() && Number.isFinite(next) ? { ...value, value: next } : value
}
function LiteralValue({ value, onChange }: { value: Expr & { kind: 'literal' }; onChange: (value: Expr) => void }) {
  const { tr, locale } = useProfessionalDialogText()
  const msg = LOGIC_MESSAGES[locale]
  // Numbers keep a local draft so an empty field, `-` or `.` never commits NaN.
  const [draft, setDraft] = useState(String(value.value))
  const editing = useRef(false)
  useEffect(() => { if (!editing.current) setDraft(String(value.value)) }, [value.value])
  if (typeof value.value === 'boolean') return <AppSelect
    ariaLabel={tr('常量值')}
    value={String(value.value)}
    options={[
      { value: 'true', label: msg.boolTrue },
      { value: 'false', label: msg.boolFalse },
    ]}
    onChange={next => onChange({ ...value, value: next === 'true' })}
  />
  const update = (text: string) => {
    setDraft(text)
    // Intermediate `-`, `.` or an empty field stays in the draft only.
    const next = literalDraft(value, text)
    if (next !== value) onChange(next)
  }
  return <input aria-label={tr('常量值')} value={draft}
    onFocus={() => { editing.current = true }}
    onChange={e => update(e.target.value)}
    onBlur={() => {
      editing.current = false
      const next = literalDraft(value, draft)
      if (next !== value) onChange(next)
      else setDraft(String(value.value))
    }}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}
function defaultCallArgs(func: BuiltinFunc, existing: readonly Expr[]): Expr[] {
  if (func === 'length') {
    const first = existing[0]
    return [first && !(first.kind === 'literal' && typeof first.value !== 'string') ? first : { kind: 'literal', value: '' }]
  }
  const numArg = (expr: Expr | undefined): Expr =>
    expr && !(expr.kind === 'literal' && typeof expr.value !== 'number') ? expr : { kind: 'literal', value: 0 }
  if (func === 'min' || func === 'max') return [numArg(existing[0]), numArg(existing[1])]
  return [numArg(existing[0])]
}

function Expression({ value, onChange, variables, depth = 0 }: {
  value: Expr
  onChange: (e: Expr) => void
  variables: LogicVariables
  depth?: number
}) {
  const { tr, locale } = useProfessionalDialogText()
  const msg = LOGIC_MESSAGES[locale]
  if (depth > 16) return <span role="alert">{tr('表达式深度超过限制')}</span>
  const changeKind = (kind: string) => {
    if (kind === 'variable') { if (variables[0]) onChange({ kind: 'variable', id: variables[0][0] }) }
    else if (kind === 'unary') onChange({ kind: 'unary', op: 'not', arg: literal() })
    else if (kind === 'binary') onChange({ kind: 'binary', op: 'eq', left: literal(), right: literal() })
    else if (kind === 'ternary') onChange({ kind: 'ternary', cond: literal(), thenExpr: literal(), elseExpr: literal() })
    else if (kind === 'call') onChange({ kind: 'call', func: 'round', args: [{ kind: 'literal', value: 0 }] })
    else onChange({ kind: 'literal', value: true })
  }
  return <fieldset><legend>{tr('表达式')}</legend><AppSelect
    ariaLabel={tr('表达式类型')}
    value={value.kind}
    options={[
      { value: 'literal', label: tr('常量') },
      { value: 'variable', label: tr('变量'), disabled: variables.length === 0 },
      { value: 'unary', label: tr('一元运算') },
      { value: 'binary', label: tr('二元运算') },
      { value: 'ternary', label: tr('三元运算') },
      { value: 'call', label: msg.funcCall },
    ]}
    onChange={changeKind}
  />
    {value.kind === 'literal' && <>
      <AppSelect
        ariaLabel={tr('常量类型')}
        value={literalKindFor(value)}
        options={[
          { value: 'boolean', label: tr('布尔') },
          { value: 'number', label: tr('数字') },
          { value: 'string', label: tr('文本') },
          { value: 'color', label: tr('颜色') },
        ]}
        onChange={kind => onChange({ kind: 'literal', value: literalValueFor(kind) })}
      />
      <LiteralValue value={value} onChange={onChange} />
    </>}
    {value.kind === 'variable' && <AppSelect
      ariaLabel={tr('表达式变量')}
      value={value.id}
      options={variables.map(([id, v]) => ({ value: id, label: v.name }))}
      onChange={id => onChange({ ...value, id })}
    />}
    {value.kind === 'unary' && <>
      <AppSelect
        ariaLabel={tr('一元运算符')}
        value={value.op}
        options={[
          { value: 'not', label: tr('非') },
          { value: 'negate', label: tr('取负') },
          { value: 'stringify', label: tr('转为文本') },
        ]}
        onChange={op => onChange({ ...value, op: op as UnaryOp })}
      />
      <Expression variables={variables} depth={depth + 1} value={value.arg} onChange={arg => onChange({ ...value, arg })} />
    </>}
    {value.kind === 'binary' && <>
      <AppSelect
        ariaLabel={tr('二元运算符')}
        value={value.op}
        options={(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'and', 'or', 'add', 'subtract', 'multiply', 'divide', 'mod', 'concat'] as const).map(op => ({
          value: op,
          label: BINARY_OP_LABELS[op][LOCALE_INDEX[locale]],
        }))}
        onChange={nextOp => {
          const op = nextOp as typeof value.op
          const numeric = ['lt', 'lte', 'gt', 'gte', 'add', 'subtract', 'multiply', 'divide', 'mod'].includes(op)
          // Only replace incompatible boolean defaults. Authored references and
          // other expressions remain intact for explicit user editing.
          const adjust = (expr: Expr, right = false): Expr =>
            expr.kind === 'literal' && typeof expr.value === 'boolean'
              ? numeric ? { kind: 'literal', value: (op === 'divide' || op === 'mod') && right ? 1 : 0 }
                : op === 'concat' ? { kind: 'literal', value: '' } : expr
              : expr
          onChange({ ...value, op, left: adjust(value.left), right: adjust(value.right, true) })
        }}
      />
      <Expression variables={variables} depth={depth + 1} value={value.left} onChange={left => onChange({ ...value, left })} />
      <Expression variables={variables} depth={depth + 1} value={value.right} onChange={right => onChange({ ...value, right })} />
    </>}
    {value.kind === 'ternary' && <>
      <div role="group" aria-label={tr('条件')}><span>{tr('条件')}</span><Expression variables={variables} depth={depth + 1} value={value.cond} onChange={cond => onChange({ ...value, cond })} /></div>
      <div role="group" aria-label={tr('成立时')}><span>{tr('成立时')}</span><Expression variables={variables} depth={depth + 1} value={value.thenExpr} onChange={thenExpr => onChange({ ...value, thenExpr })} /></div>
      <div role="group" aria-label={tr('否则')}><span>{tr('否则')}</span><Expression variables={variables} depth={depth + 1} value={value.elseExpr} onChange={elseExpr => onChange({ ...value, elseExpr })} /></div>
    </>}
    {value.kind === 'call' && <>
      <AppSelect
        ariaLabel={msg.funcName}
        value={value.func}
        options={PROTOTYPE_BUILTIN_FUNCS.map(fn => ({
          value: fn,
          label: CALL_FUNC_LABELS[fn][LOCALE_INDEX[locale]],
        }))}
        onChange={nextFn => {
          const func = nextFn as BuiltinFunc
          onChange({ kind: 'call', func, args: defaultCallArgs(func, value.args) })
        }}
      />
      {value.args.map((arg, idx) => (
        <div key={idx} role="group" aria-label={`${msg.funcArg} ${idx + 1}`}>
          <span>{msg.funcArg} {idx + 1}</span>
          <Expression variables={variables} depth={depth + 1} value={arg} onChange={nextArg => {
            const args = value.args.map((item, j) => (j === idx ? nextArg : item))
            onChange({ ...value, args })
          }} />
        </div>
      ))}
    </>}
  </fieldset>
}
function Actions({ actions, onChange, doc, variables, candidateTargets, pageId, ownerId, depth = 0 }: {
  actions: PrototypeAction[]
  onChange: (a: PrototypeAction[]) => void
  doc: DesignDocument
  variables: LogicVariables
  candidateTargets: ReadonlyMap<string, DesignNode[]>
  pageId?: string
  ownerId?: string
  depth?: number
}) {
  const { tr, locale } = useProfessionalDialogText()
  const msg = LOGIC_MESSAGES[locale]
  const localeIndex = LOCALE_INDEX[locale]
  const update = (index: number, action: PrototypeAction) => onChange(actions.map((a, i) => i === index ? action : a))
  if (depth > 16) return <span role="alert">{tr('分支深度超过限制')}</span>
  const collections = doc.designSystem?.collections || {}

  return <div>{actions.map((a, i) => {
    const modeAction = isPrototypeVariableModeAction(a)
    const variableTarget = prototypeActionVariableTarget(a) || ''
    const candidates = candidateTargets.get(a.kind) ?? []
    // Authored legacy/imported targets remain visible, but never become a default.
    const targets = a.target && doc.nodes[a.target] && !candidates.some(n => n.id === a.target)
      ? [...candidates, doc.nodes[a.target]] : candidates
    const actionKind = modeAction ? 'set-variable-mode' : a.kind
    return <fieldset key={i}><legend>{logicActionLegend(i + 1, locale)}</legend><SketchSelect aria-label={tr('逻辑动作类型')} value={actionKind} onChange={e => {
      const nextKind = e.target.value as PrototypeAction['kind'] | 'set-variable-mode'
      if (READONLY_KINDS.includes(nextKind)) return
      if (nextKind === 'if') update(i, { kind: 'if', expression: literal(), thenActions: [], elseActions: [] })
      else if (nextKind === 'set-variable') { if (variables[0]) update(i, { kind: 'set-variable', target: variables[0][0], expression: literalFor(variables[0][1].kind) }) }
      else if (nextKind === 'set-variable-mode') {
        const first = Object.entries(collections)[0]
        if (!first) return
        update(i, { kind: 'set-variable', targetVariableSetId: first[0], targetVariableModeId: first[1].defaultMode ?? first[1].modes[0] })
      }
      else if (nextKind === 'open-link') update(i, { kind: 'open-link', url: 'https://example.com', openInNewTab: true })
      else if (nextKind === 'back' || nextKind === 'close-overlay') update(i, { kind: nextKind })
      else {
        const nextTargets = candidateTargets.get(nextKind) ?? []
        const preferred = pageId && ownerId && ['navigate','swap-with','overlay','swap-overlay'].includes(nextKind)
          ? defaultPrototypeNavigateTarget(doc, pageId, ownerId) : undefined
        const target = preferred ?? nextTargets[0]?.id
        if (target || nextKind === 'navigate') update(i, { kind: nextKind, ...(target ? {target} : {}), ...(nextKind === 'set-visibility' ? {value: 'toggle'} : {}) })
      }
    }}>{(['if', 'set-variable', 'set-variable-mode', 'navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'open-link', 'back', 'close-overlay', 'scroll-to', 'set-visibility', 'media', 'play-animation', 'pause-animation', 'stop-animation'] as const).map(k => <option key={k} value={k} disabled={(k === 'set-variable-mode' && !Object.keys(collections).length) || (k === 'set-variable' && !variables.length) || READONLY_KINDS.includes(k) || (candidateTargets.has(k) && k !== 'navigate' && !candidateTargets.get(k)?.length)}>{LOGIC_ACTION_LABELS[k][localeIndex]}</option>)}</SketchSelect>
    {a.kind === 'if' && <>
      <Expression variables={variables} value={a.expression ?? literal()} onChange={expression => update(i, { ...a, expression })} />
      <h5>{tr('如果成立')}</h5>
      <Actions doc={doc} variables={variables} candidateTargets={candidateTargets} pageId={pageId} ownerId={ownerId} depth={depth + 1} actions={a.thenActions || []} onChange={thenActions => update(i, { ...a, thenActions })} />
      {(a.elseIf || []).map((branch, branchIdx) => (
        <div key={branchIdx} role="group" aria-label={`${msg.elseIfHeading} ${branchIdx + 1}`}>
          <h5>{msg.elseIfHeading} {branchIdx + 1}</h5>
          <button type="button" onClick={() => {
            const nextElseIf = (a.elseIf || []).filter((_, j) => j !== branchIdx)
            const nextAction: PrototypeAction = { ...a }
            if (nextElseIf.length) nextAction.elseIf = nextElseIf
            else delete nextAction.elseIf
            update(i, nextAction)
          }}>{msg.removeElseIf}</button>
          <Expression variables={variables} depth={depth + 1} value={branch.condition} onChange={condition => {
            const nextElseIf: ConditionalBranch[] = (a.elseIf || []).map((item, j) => (j === branchIdx ? { ...item, condition } : item))
            update(i, { ...a, elseIf: nextElseIf })
          }} />
          <Actions doc={doc} variables={variables} candidateTargets={candidateTargets} pageId={pageId} ownerId={ownerId} depth={depth + 1} actions={branch.actions} onChange={branchActions => {
            const nextElseIf: ConditionalBranch[] = (a.elseIf || []).map((item, j) => (j === branchIdx ? { ...item, actions: branchActions } : item))
            update(i, { ...a, elseIf: nextElseIf })
          }} />
        </div>
      ))}
      <button type="button" disabled={(a.elseIf?.length ?? 0) >= 32 || depth >= 16} onClick={() => {
        const nextElseIf: ConditionalBranch[] = [...(a.elseIf || []), { condition: literal(), actions: [] }]
        update(i, { ...a, elseIf: nextElseIf })
      }}>{msg.addElseIf}</button>
      <h5>{tr('否则')}</h5>
      <Actions doc={doc} variables={variables} candidateTargets={candidateTargets} pageId={pageId} ownerId={ownerId} depth={depth + 1} actions={a.elseActions || []} onChange={elseActions => update(i, { ...a, elseActions })} />
    </>}
    {a.kind === 'set-variable' && !modeAction && <><SketchSelect aria-label={tr('赋值变量')} value={variableTarget} onChange={e => {
      const nextTarget = e.target.value
      const v = doc.designSystem?.variables[nextTarget]
      const next: PrototypeAction = { ...a, target: nextTarget, expression: literalFor(v?.kind) }
      delete next.value
      delete next.targetVariable
      delete next.targetVariableData
      const collection = v ? doc.designSystem?.collections[v.collection] : undefined
      if (next.targetVariableModeId && !collection?.modes.includes(next.targetVariableModeId)) {
        delete next.targetVariableModeId
      }
      update(i, next)
    }}>{variables.map(([id, v]) => <option key={id} value={id}>{v.name}</option>)}</SketchSelect><Expression variables={variables} value={a.expression || { kind: 'literal', value: a.value ?? 0 }} onChange={expression => update(i, { ...a, value: undefined, expression })} /></>}
    {a.kind === 'scroll-to' && <PrototypeScrollAlignment action={a} en={locale === 'en'} onChange={edit => {
      const next = { ...a }
      edit(next)
      update(i, next)
    }} />}
    {modeAction && <>
      <SketchSelect aria-label={tr('变量集合')} value={a.targetVariableSetId || ''} onChange={e => {
        const collection = collections[e.target.value]
        update(i, { ...a, targetVariableSetId: e.target.value, targetVariableModeId: collection?.defaultMode ?? collection?.modes[0] })
      }}>{Object.entries(collections).map(([id, collection]) => <option key={id} value={id}>{collection.name}</option>)}</SketchSelect>
      <SketchSelect aria-label={tr('变量模式')} value={a.targetVariableModeId || ''} onChange={e => update(i, { ...a, targetVariableModeId: e.target.value })}>
        {(collections[a.targetVariableSetId || '']?.modes || []).map(mode => <option key={mode} value={mode}>{mode}</option>)}
      </SketchSelect>
      <SketchSelect aria-label={msg.modeScope} value={a.targetNodeId || ''} onChange={e => {
        const next: PrototypeAction = { ...a }
        if (e.target.value) next.targetNodeId = e.target.value
        else delete next.targetNodeId
        update(i, next)
      }}>
        <option value="">{msg.modeScopeGlobal}</option>
        {(candidateTargets.get('scroll-to') ?? []).filter(n => n.kind === 'frame' || n.kind === 'group' || n.kind === 'section' || !!n.instance).map(n => (
          <option key={n.id} value={n.id}>{n.name}</option>
        ))}
      </SketchSelect>
    </>}
    {a.kind === 'open-link' && <>
      <SketchSelect aria-label={msg.linkSource} value={a.linkParam ? 'dynamic' : 'static'} onChange={e => {
        if (e.target.value === 'dynamic') {
          const next: PrototypeAction = { ...a, linkParam: { kind: 'literal', value: a.url || 'https://example.com' } }
          delete next.url
          update(i, next)
        } else {
          const fallback = a.linkParam?.kind === 'literal' && typeof a.linkParam.value === 'string'
            ? a.linkParam.value : 'https://example.com'
          const next: PrototypeAction = { ...a, url: fallback }
          delete next.linkParam
          update(i, next)
        }
      }}>
        <option value="static">{msg.linkStatic}</option>
        <option value="dynamic">{msg.linkDynamic}</option>
      </SketchSelect>
      {a.linkParam
        ? <Expression variables={variables} depth={depth + 1} value={a.linkParam} onChange={linkParam => update(i, { ...a, url: undefined, linkParam })} />
        : <input aria-label={tr('外部链接地址')} value={a.url || ''} onChange={e => update(i, { ...a, url: e.target.value })} />}
    </>}
    {candidateTargets.has(a.kind) && <SketchSelect aria-label={tr('逻辑目标')} value={a.target || ''} onChange={e => update(i, { ...a, target: e.target.value || undefined })}>{!a.target && <option value="">{msg.none}</option>}{targets.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}</SketchSelect>}
    {a.kind === 'set-visibility' && <SketchSelect aria-label={msg.visibilityMode} value={a.value === true || a.value === 'show' ? 'show' : a.value === false || a.value === 'hide' ? 'hide' : 'toggle'} onChange={e => update(i, { ...a, value: e.target.value })}>
      <option value="show">{msg.show}</option>
      <option value="hide">{msg.hide}</option>
      <option value="toggle">{msg.toggle}</option>
    </SketchSelect>}
    {READONLY_KINDS.includes(a.kind) && <div role="group" aria-label={msg.readOnlyDetails}>
      <p>{msg.readOnlyHint}</p>
      {a.kind === 'media' ? <dl>
        <dt>{msg.target}</dt><dd>{a.target ? doc.nodes[a.target]?.name ?? a.target : msg.currentMedia}</dd>
        <dt>{msg.command}</dt><dd>{a.mediaAction ?? '—'}</dd>
        {a.mediaSkipByAmount !== undefined && <><dt>{msg.relativeTime}</dt><dd>{a.mediaSkipByAmount}</dd></>}
        {a.mediaSkipToTime !== undefined && <><dt>{msg.absoluteTime}</dt><dd>{a.mediaSkipToTime}</dd></>}
      </dl> : <dl><dt>{msg.animationClip}</dt><dd>{doc.animations?.find(clip => clip.id === a.clipId)?.name ?? a.clipId ?? '—'}</dd></dl>}
    </div>}
    <button type="button" onClick={() => onChange(actions.filter((_, j) => j !== i))}>{tr('删除逻辑动作')}</button><button type="button" disabled={i === 0} onClick={() => { const next = [...actions];[next[i - 1], next[i]] = [next[i], next[i - 1]]; onChange(next) }}>{tr('上移')}</button>
  </fieldset>})}<button type="button" disabled={actions.length >= 32 || depth >= 16} onClick={() => onChange([...actions, { kind: 'if', expression: literal(), thenActions: [], elseActions: [] }])}>{tr('添加条件分支')}</button><button type="button" disabled={actions.length >= 32} onClick={() => onChange([...actions, { kind: 'back' }])}>{tr('添加顺序动作')}</button></div>
}
export function PrototypeLogicBuilder({ doc, event, pageId, ownerId: ownerIdProp, disabled: readOnly = false, onChange }: { doc: DesignDocument; event: Interaction; pageId?: string; ownerId?: string; disabled?: boolean; onChange: (a: PrototypeAction[]) => void }) {
  const { tr, locale } = useProfessionalDialogText()
  const [draft, setDraft] = useState(event.actions), [error, setError] = useState('')
  useEffect(() => {
    setDraft(event.actions)
    setError('')
  }, [event, event.actions, ownerIdProp])
  const ownerId = useMemo(() => {
    if (ownerIdProp) return ownerIdProp
    const direct = Object.entries(doc.prototype?.interactions || {}).find(([, events]) => events.includes(event))?.[0]
    if (direct) return direct
    for (const node of Object.values(doc.nodes)) {
      const overrides = node.instance?.overrides
      if (!overrides) continue
      for (const [key, fields] of Object.entries(overrides)) {
        const list = fields?.prototypeInteractions
        if (!Array.isArray(list) || !list.includes(event)) continue
        if (key === '$root') return node.id
        const inner = Object.values(doc.nodes).find(child =>
          child.instanceOrigin?.owner === node.id &&
          (child.instanceOrigin.key === key || child.instanceOrigin.source === key))
        return inner?.id ?? node.id
      }
    }
    return undefined
  }, [doc, event, ownerIdProp])
  const resolvedPageId = useMemo(
    () => resolveLogicPageId(doc, ownerId, pageId),
    [doc, ownerId, pageId],
  )
  const pageNodeIds = useMemo(
    () => (resolvedPageId ? collectPageNodeIds(doc, resolvedPageId) : new Set<string>()),
    [doc, resolvedPageId],
  )
  const candidateTargets = useMemo(
    () => new Map(TARGET_KINDS.map(kind => [kind, logicTargetsForAction(doc, pageNodeIds, resolvedPageId, ownerId, kind)])),
    [doc, pageNodeIds, resolvedPageId, ownerId],
  )
  const disabled = readOnly || (!!resolvedPageId && isProtectedPage(doc, resolvedPageId))
  const variables = useMemo(() => logicVariables(doc), [doc])
  const apply = () => {
    if (disabled) return
    try {
      if (!ownerId) throw new Error('Interaction owner missing')
      validatePrototype(doc, { interactions: { [ownerId]: [{ ...event, actions: draft }] } })
      onChange(draft)
      setError('')
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      const byLocale: Record<InterfaceLocale, string> = {
        'zh-CN': VALIDATION_MESSAGES_ZH[reason] ?? reason,
        en: reason,
      }
      setError(byLocale[locale])
    }
  }
  return <details><summary>{tr('高级逻辑构建器')}</summary><fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}><p>{LOGIC_MESSAGES[locale].limitsNote}</p><Actions doc={doc} variables={variables} candidateTargets={candidateTargets} pageId={resolvedPageId} ownerId={ownerId} actions={draft} onChange={next => { if (!disabled) setDraft(next) }} /><button type="button" disabled={disabled} onClick={apply}>{tr('应用逻辑')}</button><button type="button" disabled={disabled} onClick={() => { setDraft(event.actions); setError('') }}>{tr('放弃逻辑编辑')}</button>{error && <p role="alert">{tr(error)}</p>}</fieldset></details>
}
