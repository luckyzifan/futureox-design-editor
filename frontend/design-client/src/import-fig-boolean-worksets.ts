import { node, type DesignDocument, type DesignNode } from './model'
import { figBakedGeometry } from './import-fig-mixed-regions'
import { figNote, type FigReceipts } from './import-fig-nodes'

export const FIG_BOOLEAN_MAX_OPERANDS = 64
export const FIG_BOOLEAN_MAX_TREE_DEPTH = 64
export const FIG_BOOLEAN_MAX_SOURCE_OPERANDS = 4096

type BooleanOp = NonNullable<DesignNode['booleanOperation']>

function helperLabel(op: BooleanOp, index: number): string {
  switch (op) {
    case 'union':
      return `Union group ${index}`
    case 'subtract':
      return `Subtract group ${index}`
    case 'intersect':
      return `Intersect group ${index}`
    case 'exclude':
      return `Exclude group ${index}`
    case 'compoundNonzero':
    case 'compoundEvenodd':
      return `Compound group ${index}`
  }
}

function buildDepthMap(doc: DesignDocument): Map<string, number> {
  const depthById = new Map<string, number>()
  const stack: Array<[string, number]> = []
  for (const page of doc.pages) {
    for (let i = page.children.length - 1; i >= 0; i--) {
      stack.push([page.children[i], 1])
    }
  }
  while (stack.length) {
    const next = stack.pop()
    if (!next) break
    const [id, depth] = next
    if (depthById.has(id) || depth > FIG_BOOLEAN_MAX_TREE_DEPTH + 4) continue
    depthById.set(id, depth)
    const current = doc.nodes[id]
    if (!current) continue
    for (let i = current.children.length - 1; i >= 0; i--) {
      stack.push([current.children[i], depth + 1])
    }
  }
  return depthById
}

function subtreeHeight(doc: DesignDocument, id: string, seen: Set<string>): number {
  if (seen.has(id) || seen.size > FIG_BOOLEAN_MAX_TREE_DEPTH + 4) return 0
  const current = doc.nodes[id]
  if (!current || !current.children.length) return 0
  seen.add(id)
  let maxChild = 0
  for (const cid of current.children) {
    maxChild = Math.max(maxChild, 1 + subtreeHeight(doc, cid, seen))
  }
  seen.delete(id)
  return maxChild
}

function createBooleanHelper(
  root: DesignNode,
  op: BooleanOp,
  children: string[],
  groupIndex: number,
  doc: DesignDocument,
  receipts: FigReceipts,
  strokeOperandsMode: string | undefined,
): DesignNode {
  const helper = node('vector', 0, 0, root.width, root.height)
  helper.name = helperLabel(op, groupIndex)
  helper.transform = [1, 0, 0, 1, 0, 0]
  helper.booleanOperation = op
  helper.network = { vertices: [], edges: [], fillRule: 'evenodd' }
  helper.fills = []
  helper.strokes = []
  helper.effects = []
  helper.opacity = 1
  helper.blend = 'normal'
  helper.clip = false
  helper.mask = false
  helper.locked = false
  helper.visible = children.some(cid => doc.nodes[cid]?.visible !== false)
  helper.children = children
  doc.nodes[helper.id] = helper
  const helperReceipt: Record<string, string> = { figBooleanWorksetRoot: root.id }
  if (strokeOperandsMode === 'true' || strokeOperandsMode === 'unbaked-union') {
    helperReceipt.figBooleanStrokeOperands = strokeOperandsMode
  }
  receipts.set(helper.id, helperReceipt)
  return helper
}

function hasConflictingOperandOverrides(doc: DesignDocument, children: string[], op: BooleanOp): boolean {
  const defaultOp = op === 'compoundNonzero' || op === 'compoundEvenodd' ? 'none' : op
  return children.some(cid => {
    const override = doc.nodes[cid]?.booleanOperandOperation
    return override !== undefined && override !== defaultOp
  })
}

function hasOpenStrokeUnionHazard(
  doc: DesignDocument,
  layer: DesignNode,
  source: Record<string, string>,
): boolean {
  if (layer.booleanOperation !== 'union') return false
  if (source.figBooleanStrokeOperands === 'true' || source.figBooleanStrokeOperands === 'unbaked-union') return false
  if (!layer.strokes.some(s => s.visible && s.width > 0 && s.paint.visible && s.paint.opacity > 0)) return false
  return layer.children.some(cid => {
    const child = doc.nodes[cid]
    return child?.visible !== false && child?.kind === 'line'
  })
}

function balancedChunkLevels(count: number, rootLimit = FIG_BOOLEAN_MAX_OPERANDS): number {
  let levels = 0
  let current = count
  while (current > rootLimit) {
    current = Math.ceil(current / FIG_BOOLEAN_MAX_OPERANDS)
    levels++
  }
  return levels
}

function leftFoldLevels(count: number): number {
  if (count <= FIG_BOOLEAN_MAX_OPERANDS) return 0
  return Math.ceil((count - FIG_BOOLEAN_MAX_OPERANDS) / (FIG_BOOLEAN_MAX_OPERANDS - 1))
}

function tryDegradeWithBakedOutline(
  doc: DesignDocument,
  layer: DesignNode,
  record: any,
  source: Record<string, string>,
  readCommands: (index: number) => string,
  receipts: FigReceipts,
  warnings: { add(message: string): unknown },
  reason: string,
): boolean {
  const entries = source.figBooleanStrokeOperands === 'true' ? record?.strokeGeometry : record?.fillGeometry
  if (!Array.isArray(entries) || !entries.length || entries.some((item: any) => (item?.styleID ?? 0) !== 0)) {
    return false
  }
  try {
    const geometry = figBakedGeometry(entries, readCommands)
    for (const cid of layer.children) {
      if (doc.nodes[cid]) doc.nodes[cid].visible = false
    }
    const baked = node('vector', 0, 0, layer.width, layer.height)
    baked.name = 'Baked boolean outline'
    baked.vectorGeometry = geometry
    baked.fills = layer.fills
    baked.strokes = layer.strokes
    doc.nodes[baked.id] = baked
    layer.children.push(baked.id)
    const opName = layer.booleanOperation
    if (!opName) return false
    layer.kind = 'group'
    layer.fills = []
    layer.strokes = []
    delete layer.booleanOperation
    delete layer.network
    figNote(receipts, layer.id, `booleanOperation=${opName}(>64 operands baked:${reason})`)
    warnings.add('FIG 布尔组超过 64 个操作数，已保留原操作数并使用预烘焙轮廓显示')
    return true
  } catch {
    return false
  }
}

function degradeToGroup(
  layer: DesignNode,
  receipts: FigReceipts,
  warnings: { add(message: string): unknown },
  reason: string,
) {
  const opName = layer.booleanOperation
  if (!opName) return
  layer.kind = 'group'
  layer.fills = []
  layer.strokes = []
  delete layer.booleanOperation
  delete layer.network
  figNote(receipts, layer.id, `booleanOperation=${opName}(>64 operands degraded-group:${reason})`)
  warnings.add('FIG 布尔组超过 64 个操作数且无法在宿主预算内分层重建，已按普通编组降级并保留全部原始操作数顺序')
}

/**
 * Structure FIG `BOOLEAN_OPERATION` nodes exceeding the host 64-operand work
 * budget into bounded `<= 64`-operand trees while preserving exact operand set
 * and order, or explicitly degrade when host depth/fidelity budgets prevent
 * lossless grouping.
 */
export function boundFigOver64BooleanOperations(
  doc: DesignDocument,
  records: Map<string, any>,
  ids: Map<string, string>,
  receipts: FigReceipts,
  warnings: { add(message: string): unknown },
  readCommands: (index: number) => string,
): void {
  const candidates: Array<{ layer: DesignNode; record: any; depth: number }> = []
  const depths = buildDepthMap(doc)
  for (const [key, record] of records) {
    const nodeId = ids.get(key)
    const layer = nodeId ? doc.nodes[nodeId] : undefined
    if (layer?.booleanOperation && layer.children.length > FIG_BOOLEAN_MAX_OPERANDS) {
      candidates.push({ layer, record, depth: depths.get(layer.id) ?? 1 })
    }
  }
  if (!candidates.length) return
  // Process deepest boolean groups first so parent height calculations reflect
  // already-grouped nested boolean descendants.
  candidates.sort((a, b) => b.depth - a.depth)

  for (const { layer, record, depth } of candidates) {
    const op = layer.booleanOperation
    if (!op || layer.children.length <= FIG_BOOLEAN_MAX_OPERANDS) continue
    const originalCount = layer.children.length
    const source = receipts.get(layer.id) ?? {}
    const maxChildHeight = layer.children.reduce(
      (maxH, cid) => Math.max(maxH, subtreeHeight(doc, cid, new Set([layer.id]))),
      0,
    )
    const availableExtraDepth = FIG_BOOLEAN_MAX_TREE_DEPTH - (depth + 1 + maxChildHeight)

    let degradeReason: string | undefined
    if (originalCount > FIG_BOOLEAN_MAX_SOURCE_OPERANDS) {
      degradeReason = 'operand-cap'
    } else if (hasConflictingOperandOverrides(doc, layer.children, op)) {
      degradeReason = 'mixed-operand-override'
    } else if (hasOpenStrokeUnionHazard(doc, layer, source)) {
      degradeReason = 'open-stroke-union'
    } else if (availableExtraDepth < 1) {
      degradeReason = 'depth-budget'
    }

    if (!degradeReason && op === 'subtract') {
      const foldDepth = leftFoldLevels(originalCount)
      if (foldDepth <= availableExtraDepth) {
        let current = layer.children.slice()
        let groupIndex = 1
        while (current.length > FIG_BOOLEAN_MAX_OPERANDS) {
          const head = current.slice(0, FIG_BOOLEAN_MAX_OPERANDS)
          const helper = createBooleanHelper(
            layer,
            'subtract',
            head,
            groupIndex++,
            doc,
            receipts,
            source.figBooleanStrokeOperands,
          )
          current = [helper.id, ...current.slice(FIG_BOOLEAN_MAX_OPERANDS)]
        }
        layer.children = current
        const nextSource = receipts.get(layer.id) ?? {}
        nextSource.figBooleanWorkset = JSON.stringify({ operation: op, originalOperands: originalCount, strategy: 'left-fold' })
        receipts.set(layer.id, nextSource)
        continue
      }
      // Fall back to Subtract(base, Union(cutters...)) when base is visible
      // and balanced cutter union fits within remaining host depth budget.
      const baseId = layer.children[0]
      const cutters = layer.children.slice(1)
      const cutterDepth = balancedChunkLevels(cutters.length, FIG_BOOLEAN_MAX_OPERANDS - 1)
      const baseVisible = doc.nodes[baseId]?.visible !== false
      if (baseVisible && cutterDepth <= availableExtraDepth) {
        let currentCutters = cutters
        let groupIndex = 1
        while (currentCutters.length > FIG_BOOLEAN_MAX_OPERANDS - 1) {
          const nextLevel: string[] = []
          for (let i = 0; i < currentCutters.length; i += FIG_BOOLEAN_MAX_OPERANDS) {
            const chunk = currentCutters.slice(i, i + FIG_BOOLEAN_MAX_OPERANDS)
            if (chunk.length === 1) {
              nextLevel.push(chunk[0])
            } else {
              const helper = createBooleanHelper(
                layer,
                'union',
                chunk,
                groupIndex++,
                doc,
                receipts,
                source.figBooleanStrokeOperands,
              )
              nextLevel.push(helper.id)
            }
          }
          currentCutters = nextLevel
        }
        layer.children = [baseId, ...currentCutters]
        const nextSource = receipts.get(layer.id) ?? {}
        nextSource.figBooleanWorkset = JSON.stringify({ operation: op, originalOperands: originalCount, strategy: 'subtract-union-cutters' })
        receipts.set(layer.id, nextSource)
        continue
      }
      degradeReason = 'depth-budget'
    } else if (!degradeReason) {
      const neededLevels = balancedChunkLevels(originalCount)
      if (neededLevels <= availableExtraDepth) {
        const isUnbakedStrokeUnion = op === 'union' && source.figBooleanStrokeOperands === 'unbaked-union'
        let current = layer.children.slice()
        let groupIndex = 1
        let isLeafLevel = true
        while (current.length > FIG_BOOLEAN_MAX_OPERANDS) {
          const nextLevel: string[] = []
          for (let i = 0; i < current.length; i += FIG_BOOLEAN_MAX_OPERANDS) {
            const chunk = current.slice(i, i + FIG_BOOLEAN_MAX_OPERANDS)
            if (chunk.length === 1 && !(isLeafLevel && isUnbakedStrokeUnion)) {
              nextLevel.push(chunk[0])
            } else {
              const helper = createBooleanHelper(
                layer,
                op,
                chunk,
                groupIndex++,
                doc,
                receipts,
                isLeafLevel ? source.figBooleanStrokeOperands : undefined,
              )
              nextLevel.push(helper.id)
            }
          }
          current = nextLevel
          isLeafLevel = false
        }
        layer.children = current
        const nextSource = receipts.get(layer.id) ?? {}
        nextSource.figBooleanWorkset = JSON.stringify({ operation: op, originalOperands: originalCount, strategy: 'balanced' })
        receipts.set(layer.id, nextSource)
        if (op === 'compoundNonzero') {
          figNote(receipts, layer.id, `booleanOperation=compoundNonzero(>${FIG_BOOLEAN_MAX_OPERANDS} operands grouped)`)
          warnings.add('FIG 非零复合布尔超过 64 个操作数，已按宿主预算分层保留全部操作数顺序，但导出到外部 FIG 时复合缠绕语义会降级')
        }
        continue
      }
      degradeReason = 'depth-budget'
    }

    if (!tryDegradeWithBakedOutline(doc, layer, record, source, readCommands, receipts, warnings, degradeReason)) {
      degradeToGroup(layer, receipts, warnings, degradeReason)
    }
  }
}
