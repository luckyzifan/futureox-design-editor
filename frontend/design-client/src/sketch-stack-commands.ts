import { sketchReservesSpace } from './sketch-container-sizing'
import { displayedLayerChildren, stackOrder } from './layer-order'
import { lockedSelectionIds } from './canvas-menu-model'
import type { Editor } from './engine'
import { safeAlignment, setAbsolutePositioning, setLayoutProperties } from './layout-properties'
import type { AutoLayout, DesignDocument, DesignNode, StackingOrder } from './model'

const stackEdits = {
  'sketch-stack-horizontal': { mode: 'horizontal' },
  'sketch-stack-vertical': { mode: 'vertical' },
  'sketch-stack-main-start': { justify: 'start' },
  'sketch-stack-main-center': { justify: 'center' },
  'sketch-stack-main-end': { justify: 'end' },
  'sketch-stack-main-between': { justify: 'space-between' },
  'sketch-stack-main-evenly': { justify: 'space-evenly' },
  'sketch-stack-main-around': { justify: 'space-around' },
  'sketch-stack-cross-start': { align: 'start' },
  'sketch-stack-cross-center': { align: 'center' },
  'sketch-stack-cross-end': { align: 'end' },
  'sketch-stack-cross-stretch': { align: 'stretch' },
} as const satisfies Record<string, Partial<AutoLayout>>

const wrapAlignmentEdits = {
  'sketch-stack-wrap-start': 'start',
  'sketch-stack-wrap-center': 'center',
  'sketch-stack-wrap-end': 'end',
  'sketch-stack-wrap-between': 'space-between',
  'sketch-stack-wrap-evenly': 'space-evenly',
  'sketch-stack-wrap-around': 'space-around',
} as const satisfies Record<string, NonNullable<AutoLayout['sketchWrapAlignment']>>

const extraStackCommands = [
  'sketch-stack-wrap',
  'sketch-stack-include-borders',
  'sketch-stack-layering-first',
  'sketch-stack-layering-last',
  'sketch-ignore-stack',
] as const

export type SketchStackCommand =
  | keyof typeof stackEdits
  | keyof typeof wrapAlignmentEdits
  | (typeof extraStackCommands)[number]

export const sketchStackCommandIds = [
  ...Object.keys(stackEdits),
  ...Object.keys(wrapAlignmentEdits),
  ...extraStackCommands,
] as SketchStackCommand[]

export function isSketchStackCommand(command: string): command is SketchStackCommand {
  return (
    Object.hasOwn(stackEdits, command) ||
    Object.hasOwn(wrapAlignmentEdits, command) ||
    (extraStackCommands as readonly string[]).includes(command)
  )
}

function isStack(node: DesignNode | undefined) {
  return node?.layout?.mode === 'horizontal' || node?.layout?.mode === 'vertical'
}

function isArrowLayout(node: DesignNode | undefined) {
  return isStack(node) || node?.layout?.mode === 'grid'
}

export type SketchStackMenuState = {
  active: boolean
  direction?: 'horizontal' | 'vertical'
  justify?: string
  align?: string
  wrap?: boolean
  wrapAlignment?: string
  includeBorders?: boolean
  layering?: StackingOrder
}

/** Snapshot of active Stack selection for syncing native Arrange > Stack menu checkboxes with SketchStackControls. */
export function sketchStackMenuState(editor: Editor): SketchStackMenuState {
  const { doc } = editor.state
  const ids = editor.topSelection()
  if (!ids.length || lockedSelectionIds(editor).length || !ids.every(id => isStack(doc.nodes[id]) && !doc.nodes[id].instance)) {
    return { active: false }
  }
  const first = doc.nodes[ids[0]].layout!
  const direction = first.mode === 'vertical' ? 'vertical' : 'horizontal'
  const wrapAlignment = first.alignContent ?? first.sketchWrapAlignment ?? 'start'
  return {
    active: true,
    direction,
    justify: safeAlignment(first.justify),
    align: safeAlignment(first.align),
    wrap: !!first.wrap,
    wrapAlignment,
    includeBorders: !!first.bordersAffectLayout,
    layering: stackOrder(first),
  }
}

export function editSketchStack(editor: Editor, command: SketchStackCommand) {
  const { doc } = editor.state
  const ids = editor.topSelection()
  if (!ids.length || lockedSelectionIds(editor).length || ids.some(id => doc.nodes[id].instanceOrigin)) return
  if (command === 'sketch-ignore-stack') {
    const parents = editor.parentMap()
    if (!ids.every(id => isStack(doc.nodes[parents.get(id)!]))) return
    const ignore = ids.some(id => !doc.nodes[id].sizing?.absolute)
    editor.updateProperties(ids, node => setAbsolutePositioning(node, ignore), '切换忽略层叠')
    return
  }
  if (!ids.every(id => isStack(doc.nodes[id]) && !doc.nodes[id].instance)) return

  if (command === 'sketch-stack-wrap') {
    const enable = ids.some(id => !doc.nodes[id].layout?.wrap)
    editor.updateProperties(ids, (node, draft) => {
      const layout = node.layout!
      const block = layout.alignContent ?? layout.sketchWrapAlignment ?? 'start'
      if (enable) {
        setLayoutProperties(node, {
          wrap: true,
          sketchWrapAlignment: block,
          align: layout.align === 'stretch' ? 'start' : layout.align,
        }, true)
        if (draft.schemaVersion < 38) draft.schemaVersion = 38
      } else {
        setLayoutProperties(node, { wrap: false, alignContent: undefined, sketchWrapAlignment: undefined }, true)
      }
    }, '切换层叠换行')
    return
  }

  if (Object.hasOwn(wrapAlignmentEdits, command)) {
    const alignment = wrapAlignmentEdits[command as keyof typeof wrapAlignmentEdits]
    editor.updateProperties(ids, (node, draft) => {
      const layout = node.layout!
      setLayoutProperties(node, {
        wrap: true,
        alignContent: undefined,
        sketchWrapAlignment: alignment,
        align: layout.align === 'stretch' ? 'start' : layout.align,
      }, true)
      if (draft.schemaVersion < 38) draft.schemaVersion = 38
    }, '修改换行对齐')
    return
  }

  if (command === 'sketch-stack-include-borders') {
    const enable = ids.some(id => !doc.nodes[id].layout?.bordersAffectLayout)
    editor.updateProperties(ids, (node, draft) => {
      setLayoutProperties(node, { bordersAffectLayout: enable ? true : undefined }, true)
      if (enable && draft.schemaVersion < 30) draft.schemaVersion = 30
    }, '切换边框计入布局')
    return
  }

  if (command === 'sketch-stack-layering-first' || command === 'sketch-stack-layering-last') {
    const order: StackingOrder = command === 'sketch-stack-layering-first' ? 'first-on-top' : 'last-on-top'
    editor.updateProperties(ids, (target, draft) => {
      const current = target.layout
      if (!current || (current.mode !== 'horizontal' && current.mode !== 'vertical')) return
      if (stackOrder(current) !== order) {
        // Mirror every painter slot so Ignore Stack children also follow the
        // stack's stacking order while preserving the flow's visual sequence.
        target.children = [...target.children].reverse()
      }
      current.stackingOrder = order
      delete current.reverseFlow
      if (draft.schemaVersion < 31) draft.schemaVersion = 31
    }, '修改叠放方式')
    return
  }

  const patch = stackEdits[command as keyof typeof stackEdits]
  editor.updateProperties(ids, (node, draft) => {
    const layout = node.layout!
    // Stretch is incompatible with wrapping in SketchStackControls; preserve wrap alignment when switching cross-align.
    if (command === 'sketch-stack-cross-stretch' && layout.wrap) {
      setLayoutProperties(node, { ...patch, wrap: false, alignContent: undefined, sketchWrapAlignment: undefined }, true)
    } else {
      const block = layout.alignContent ?? layout.sketchWrapAlignment ?? 'start'
      setLayoutProperties(node, {
        ...patch,
        ...(command.startsWith('sketch-stack-cross-') && layout.wrap && !layout.alignContent ? { sketchWrapAlignment: block } : {}),
      }, true)
      if (node.layout?.sketchWrapAlignment && draft.schemaVersion < 38) draft.schemaVersion = 38
    }
  }, '修改层叠布局')
}

function gridArrowChildren(
  doc: DesignDocument,
  parent: DesignNode,
  selected: ReadonlySet<string>,
  key: string,
  edge: boolean,
): string[] | null {
  const layout = parent.layout
  if (!layout || layout.mode !== 'grid') return null
  const items = parent.children.filter(child => !doc.nodes[child].sizing?.absolute &&
    (doc.nodes[child].visible || sketchReservesSpace(doc, doc.nodes[child])))
  if (!items.some(child => selected.has(child))) return null
  const reverses = layout.stackingOrder === 'first-on-top' ||
    (layout.stackingOrder === undefined && layout.reverseFlow === true)
  const order = reverses ? [...items].reverse() : [...items]
  const towardEnd = key === 'ArrowRight' || key === 'ArrowDown'
  if (edge) {
    const moving = order.filter(child => selected.has(child))
    const rest = order.filter(child => !selected.has(child))
    order.splice(0, order.length, ...(towardEnd ? [...rest, ...moving] : [...moving, ...rest]))
  } else {
    const dx = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0
    const dy = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0
    if (!dx && !dy) return null
    const cols = Math.max(1, layout.columns)
    const step = dx + dy * cols
    const indices = order.flatMap((child, index) => selected.has(child) ? [index] : [])
    const valid = (from: number, to: number) => to >= 0 && to < order.length &&
      (!dx || Math.floor(from / cols) === Math.floor(to / cols))
    if (indices.some(index => !valid(index, index + step))) return null
    const visit = indices.map(index => index + step)
    if (step > 0) {
      for (let at = indices.length - 1; at >= 0; at--) {
        const [from, to] = [indices[at], visit[at]]
        ;[order[from], order[to]] = [order[to], order[from]]
      }
    } else {
      for (let at = 0; at < indices.length; at++) {
        const [from, to] = [indices[at], visit[at]]
        ;[order[from], order[to]] = [order[to], order[from]]
      }
    }
  }
  const storage = reverses ? [...order].reverse() : order
  const slots = new Set(items)
  let cursor = 0
  return parent.children.map(child => slots.has(child) ? storage[cursor++] : child)
}

type WrapBox = { x: number; y: number; width: number; height: number; cx: number; cy: number }
function wrapBox(node: DesignNode): WrapBox {
  const [a, b, c, d, x, y] = node.transform
  const w = node.width, h = node.height
  const xs = [x, x + a * w, x + c * h, x + a * w + c * h]
  const ys = [y, y + b * w, y + d * h, y + b * w + d * h]
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Math.min(...ys), maxY = Math.max(...ys)
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 }
}

function wrapStackArrowChildren(
  doc: DesignDocument,
  parent: DesignNode,
  visual: string[],
  selected: ReadonlySet<string>,
  key: string,
  edge: boolean,
): string[] | undefined {
  const layout = parent.layout
  if (!layout?.wrap) return undefined
  const horizontal = layout.mode === 'horizontal'
  const crossKey = horizontal ? (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0)
    : (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0)
  if (!crossKey) return undefined
  const boxes = new Map(visual.map(id => [id, wrapBox(doc.nodes[id])]))
  const boxOf = (id: string) => boxes.get(id) ?? wrapBox(doc.nodes[id])
  const crossStart = (id: string) => horizontal ? boxOf(id).y : boxOf(id).x
  const crossEnd = (id: string) => horizontal ? boxOf(id).y + boxOf(id).height : boxOf(id).x + boxOf(id).width
  const mainCenter = (id: string) => horizontal ? boxOf(id).cx : boxOf(id).cy
  const lines: string[][] = []
  const lineCross: number[] = []
  for (const id of visual) {
    const start = crossStart(id)
    let found = lines.findIndex((line, index) => {
      const overlap = Math.min(...line.map(item => crossEnd(item)), crossEnd(id)) -
        Math.max(...line.map(item => crossStart(item)), start)
      return overlap > 1e-6 || Math.abs((lineCross[index] ?? start) - start) <= 1e-6
    })
    if (found < 0) {
      found = lines.length
      lines.push([])
      lineCross.push(start)
    }
    lines[found].push(id)
  }
  const sorted = lines.map((_, index) => index).sort((a, b) => lineCross[a] - lineCross[b]).map(index => lines[index])
  const origin = new Map<string, { line: number; main: number }>()
  sorted.forEach((line, lineIndex) => {
    for (const id of line) origin.set(id, { line: lineIndex, main: mainCenter(id) })
  })
  const moving = [...selected].filter(id => origin.has(id)).sort((a, b) => {
    const A = origin.get(a), B = origin.get(b)
    if (!A || !B) return 0
    return crossKey > 0 ? B.line - A.line || B.main - A.main : A.line - B.line || A.main - B.main
  })
  if (!moving.length) return undefined
  const working = sorted.map(line => [...line])
  let changed = false
  for (const id of moving) {
    const from = origin.get(id)
    if (!from) continue
    const target = edge ? (crossKey > 0 ? working.length - 1 : 0) : from.line + crossKey
    if (target < 0 || target >= working.length || target === from.line && edge) continue
    const originIndex = working[from.line].indexOf(id)
    if (originIndex < 0) continue
    if (!edge) {
      // Swap with the item nearest the same main-axis column/row on the adjacent line.
      const destination = working[target]
      let nearest = -1, nearestDistance = Infinity
      destination.forEach((other, index) => {
        if (other === id) return
        const distance = Math.abs(mainCenter(other) - from.main)
        if (distance < nearestDistance - 1e-6) { nearest = index; nearestDistance = distance }
      })
      if (nearest >= 0) {
        const other = destination[nearest]
        working[from.line].splice(originIndex, 1, other)
        destination.splice(nearest, 1, id)
        changed = true
        continue
      }
    }
    working[from.line].splice(originIndex, 1)
    const destination = working[target] ?? (working[target] = [])
    const at = destination.findIndex(other => mainCenter(other) > from.main + 1e-6)
    destination.splice(at < 0 ? destination.length : at, 0, id)
    changed = true
  }
  if (!changed) return undefined
  return working.flat()
}

/** Move through the layout in visual order, keeping independent and hidden
 * children in their storage slots. undefined delegates to ordinary movement.
 * Empty plans (including a cross-axis key) must not unpin a stack item. */
export function sketchStackArrowPlan(editor: Editor, key: string, edge: boolean): Map<string, string[]> | undefined {
  const { doc } = editor.state
  const parents = editor.parentMap()
  const selected = new Set(editor.topSelection())
  const stacks = new Set<string>()
  for (const id of selected) {
    const parent = parents.get(id)
    if (!parent || !isArrowLayout(doc.nodes[parent]) || doc.nodes[id].sizing?.absolute) return
    stacks.add(parent)
  }
  const plans = new Map<string, string[]>()
  if (lockedSelectionIds(editor).length || [...selected].some(id => doc.nodes[id].instanceOrigin)) return plans
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
  const towardEnd = key === 'ArrowRight' || key === 'ArrowDown'
  for (const id of stacks) {
    const parent = doc.nodes[id]
    if (parent.instance || parent.instanceOrigin) continue
    if (!parent.layout) continue
    if (parent.layout.mode === 'grid') {
      const children = gridArrowChildren(doc, parent, selected, key, edge)
      if (children && !children.every((child, at) => child === parent.children[at])) plans.set(id, children)
      continue
    }
    const items = parent.children.filter(child => !doc.nodes[child].sizing?.absolute &&
      (doc.nodes[child].visible || sketchReservesSpace(doc, doc.nodes[child])))
    const slots = new Set(items)
    const visual = displayedLayerChildren(parent, items, true)
    if (horizontal !== (parent.layout.mode === 'horizontal')) {
      const wrapped = parent.layout.wrap ? wrapStackArrowChildren(doc, parent, visual, selected, key, edge) : undefined
      if (wrapped) {
        const storage = displayedLayerChildren(parent, wrapped, true)
        if (!storage.every((child, i) => child === items[i])) {
          let cursor = 0
          plans.set(id, parent.children.map(child => slots.has(child) ? storage[cursor++] : child))
        }
      }
      continue
    }
    let order = [...visual]
    if (towardEnd) order.reverse()
    if (edge) order = [...order.filter(child => selected.has(child)), ...order.filter(child => !selected.has(child))]
    else for (let i = 1; i < order.length; i++) {
      if (selected.has(order[i]) && !selected.has(order[i - 1])) [order[i - 1], order[i]] = [order[i], order[i - 1]]
    }
    const storage = displayedLayerChildren(parent, towardEnd ? order.reverse() : order, true)
    if (storage.every((child, i) => child === items[i])) continue
    let cursor = 0
    plans.set(id, parent.children.map(child => slots.has(child) ? storage[cursor++] : child))
  }
  return plans
}
