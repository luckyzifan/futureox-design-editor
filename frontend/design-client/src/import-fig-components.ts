import type { ComponentProperty, DesignDocument, DesignNode, Effect, Network, Paint, Stroke } from './model'
import { container, defaultLayout, defaultSizing, defaultTextStyle, node, supportsIndividualStrokes, validNodeTransform } from './model'
import type { FigReceipts } from './import-fig-nodes'
import { figArcData, figBlendMode, figExportSettings, figLayoutGrids } from './import-fig-properties'
import { parseFigDash, parseFigDashOffset, parseFigStrokeCap, parseFigStrokeJoin } from './import-fig-stroke'
import { figBindingAccepts, figCollectionModes, figConsumptionFieldName, figIsPropertyRef, figReferenceGuid, figVariableKind, figVariantBindingPairs, unwrapFigConsumptionData } from './import-fig-document'
import { applyFigTextLayout, figInstanceTextFace, figTextCase, importFigTextLists, importFigTextRuns, parseFigFontStyle, type FigInstanceTextLayout } from './import-fig-text'
import { isFigImagePlaceholder } from './import-fig-image'
const guid = (g: any): string => typeof g === 'string' ? g : g ? `${g.sessionID}:${g.localID}` : ''
function literal(kind: ComponentProperty['kind'], value: any, ids: Map<string,string>): string | boolean {
  if (kind === 'boolean' && typeof value?.boolValue === 'boolean') return value.boolValue
  if (kind === 'text' && typeof value?.textValue?.characters === 'string') return value.textValue.characters
  if (kind === 'instance-swap' && ids.has(guid(value?.guidValue))) return ids.get(guid(value.guidValue))!
  throw new Error('FIG 组件属性缺少可执行的常量值；原文件未修改')
}
/** `value` is the authored literal. `varValue.value` is that literal after
 * Figma resolved it. An alias is still a variable, not a value to run. */
function assignmentLiteral(kind: ComponentProperty['kind'], assignment: any, ids: Map<string, string>): string | boolean | undefined {
  for (const value of [assignment?.value, assignment?.varValue?.value]) {
    if (!value || typeof value !== 'object') continue
    try { return literal(kind, value, ids) } catch { /* the other carrier may hold the literal */ }
    if (kind === 'instance-swap') {
      const swapped = ids.get(guid(value.symbolIdValue?.guid))
      if (swapped) return swapped
    }
  }
}
function overridePropertyValues(doc: DesignDocument, properties: Record<string, ComponentProperty>, assignments: any, ids: Map<string, string>, warnings?: { add(message: string): unknown }, variantDefIds?: Set<string>, slotDefIds?: Set<string>) {
  const values: Record<string, string | boolean> = {}
  if (!Array.isArray(assignments)) {
    warnings?.add('FIG 实例覆盖 componentPropAssignments 暂不能执行，其余覆盖已保留')
    return values
  }
  for (const assignment of assignments) {
    const key = guid(assignment?.defID)
    const property = properties[key]
    if (!property) { if (!variantDefIds?.has(key) && !slotDefIds?.has(key)) warnings?.add(`FIG 组件属性赋值 ${key} 缺少定义，已跳过`); continue }
    const value = assignmentLiteral(property.kind, assignment, ids)
    if (value === undefined || (property.kind === 'instance-swap' && !doc.nodes[String(value)]?.component)) {
      warnings?.add(`FIG 组件属性赋值 ${key} 暂不能执行，其余覆盖已保留`)
      continue
    }
    values[key] = value
  }
  return values
}
function overrideProperties(doc: DesignDocument, records: Map<string, any>, ids: Map<string, string>, reverse: Map<string, string>, component: { properties: Record<string, ComponentProperty> }, path: string, resolved: string[], swappedByPath?: Map<string, string>) {
  if (path === '$root') return component.properties
  const swapped = swappedByPath?.get(path)
  if (swapped) return doc.nodes[swapped]?.component?.properties
  const targetId = resolved.at(-1)
  const record = targetId ? records.get(reverse.get(targetId) || '') : undefined
  if (record?.type !== 'INSTANCE') return
  const symbolId = ids.get(guid(record.symbolData?.symbolID))
  return symbolId ? doc.nodes[symbolId]?.component?.properties : undefined
}
/** Resolve after assembly so property references name actual template layers. */
const NULL_STYLE = new Set(['4294967295:4294967295', '0:0'])
const STROKE_INPUTS = ['strokeWeight','strokeAlign','strokeCap','strokeJoin','miterLimit','dashPattern','dashOffset','strokeData','borderStrokeWeightsIndependent','borderTopWeight','borderRightWeight','borderBottomWeight','borderLeftWeight']
const LAYOUT_KEYS = ['stackMode','stackSpacing','stackCounterSpacing','stackHorizontalPadding','stackVerticalPadding','stackPaddingRight','stackPaddingBottom','stackPadding','stackWrap','stackPrimaryAlignItems','stackCounterAlignItems','stackPrimarySizing','stackCounterSizing','stackPositioning','stackChildPrimaryGrow','stackChildAlignSelf','stackCounterAlign','gridChildHorizontalAlign','gridChildVerticalAlign','minSize','maxSize','horizontalConstraint','verticalConstraint']
const FONT_KEYS = ['fontVariantCommonLigatures','fontVariantContextualLigatures','fontVariantDiscretionaryLigatures','fontVariantHistoricalLigatures','fontVariantOrdinal','fontVariantSlashedZero','fontVariantNumericFigure','fontVariantNumericSpacing','fontVariantNumericFraction','fontVariantCaps','fontVariantPosition','toggledOnOTFeatures','toggledOffOTFeatures','fontVariations']
const BINDING_FIELDS: Record<string, string> = {
  WIDTH: 'width', HEIGHT: 'height', OPACITY: 'opacity', VISIBLE: 'visible', TEXT_DATA: 'text', CHARACTERS: 'text',
  FONT_SIZE: 'fontSize', FONT_WEIGHT: 'textStyle.weight', STACK_SPACING: 'layout.gap', ITEM_SPACING: 'layout.gap',
  GRID_COLUMN_GAP: 'layout.gap', GRID_ROW_GAP: 'layout.lineGap',
  STACK_COUNTER_SPACING: 'layout.lineGap', LETTER_SPACING: 'textStyle.letterSpacing', LINE_HEIGHT: 'textStyle.lineHeight',
}
const STYLE_FIELDS: Record<string, { field: string; types: string[] }> = {
  styleIdForFill: { field: 'fills', types: ['FILL'] },
  styleIdForStrokeFill: { field: 'strokes', types: ['FILL', 'STROKE'] },
  styleIdForEffect: { field: 'effects', types: ['EFFECT'] },
  styleIdForText: { field: 'textStyle', types: ['TEXT'] },
}
const STROKE_INPUT_SET = new Set(STROKE_INPUTS)
const INLINE_OVERRIDE_SCALARS = new Set(['name', 'visible', 'opacity', 'fontSize', 'locked'])

function isValidInlineOverrideScalar(key: string, value: unknown): boolean {
  if (key === 'visible' || key === 'locked') return typeof value === 'boolean'
  if (key === 'opacity') return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
  if (key === 'fontSize') return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 4096
  if (key === 'name') return typeof value === 'string' && value.length <= 4096
  return false
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isValidOverridePrototypeInteraction(item: unknown): boolean {
  if (!isPlainRecord(item)) return false
  if (item.isDeleted === true) return true
  if (typeof item.trigger === 'string' && Array.isArray(item.actions)) {
    return item.actions.every(action => isPlainRecord(action) && typeof action.kind === 'string')
  }
  const hasEvent = item.event !== undefined
  const hasActions = item.actions !== undefined
  if (!hasEvent && !hasActions) return false
  if (hasEvent && !isPlainRecord(item.event)) return false
  if (hasActions && (!Array.isArray(item.actions) || !item.actions.every(isPlainRecord))) return false
  return true
}

function ownTableLookup<T>(table: Record<string, T>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined
}
const BENIGN_OVERRIDE_METADATA_KEYS = new Set([
  'overrideLevel', 'fontVersion', 'textUserLayoutVersion', 'textExplicitLayoutVersion',
  'textBidiVersion', 'detachOpticalSizeFromFontSize', 'autoRename', 'derivedTextData',
  'pluginRelaunchData', 'textDecorationSkipInk', 'propsAreBubbled',
])
const OVERRIDE_SKIP_KEYS = new Set([
  'guidPath', 'overrideKey', 'styleID', 'guid', 'phase', 'parentIndex', 'type',
  'cornerRadius', 'cornerSmoothing', 'rectangleCornerRadiiIndependent', 'size', 'textData', 'effects', 'textTracking',
  'exportSettings', 'pluginData', 'derivedTextData', 'variableConsumptionMap',
  'parameterConsumptionMap', 'variableModeBySetMap', 'stackReverseZIndex',
  'styleIdForGrid', 'componentPropAssignments', 'textListData', 'hyperlink',
  'maxLines', 'hangingList', 'hangingPunctuation', 'leadingTrim', 'textWritingMode',
  ...BENIGN_OVERRIDE_METADATA_KEYS,
  ...STROKE_INPUTS, ...LAYOUT_KEYS, ...Object.keys(STYLE_FIELDS), ...FONT_KEYS,
  'textAlignHorizontal', 'textAlignVertical', 'textAutoResize', 'textWrapStyle',
  'textTruncation', 'lineHeight', 'letterSpacing', 'paragraphSpacing',
  'paragraphIndent', 'textCase', 'fontName', 'textDecoration',
  'rectangleTopLeftCornerRadius', 'rectangleTopRightCornerRadius',
  'rectangleBottomRightCornerRadius', 'rectangleBottomLeftCornerRadius',
])

function claimAddress(addresses: Map<string, string>, blocked: Set<string>, key: string, id: string) {
  if (!key || key === '0:0' || blocked.has(key)) return
  const existing = addresses.get(key)
  if (existing && existing !== id) {
    addresses.delete(key)
    blocked.add(key)
    return
  }
  if (!existing) addresses.set(key, id)
}

function symbolAddresses(records: Map<string, any>, reverse: Map<string, string>, descendants: Set<string>) {
  const addresses = new Map<string, string>()
  const blocked = new Set<string>()
  for (const nodeId of descendants) {
    claimAddress(addresses, blocked, nodeId, nodeId)
    const source = reverse.get(nodeId)
    if (!source) continue
    claimAddress(addresses, blocked, source, nodeId)
    const record = records.get(source)
    const overrideKey = guid(record?.overrideKey)
    if (overrideKey) claimAddress(addresses, blocked, overrideKey, nodeId)
    const own = guid(record?.guid)
    if (own) claimAddress(addresses, blocked, own, nodeId)
  }
  return addresses
}

function resolveOverridePath(addressesByComponent: Map<string, Map<string, string>>, records: Map<string, any>, ids: Map<string, string>, reverse: Map<string, string>, componentId: string, parts: string[], swappedByPath?: Map<string, string>) {
  let component = componentId
  const resolved: string[] = []
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]
    const source = reverse.get(component)
    const own = guid(records.get(source || '')?.overrideKey)
    if (part === component || part === source || (own && part === own)) {
      if (index + 1 === parts.length) return resolved.length ? resolved : ['$root']
      continue
    }
    const id = addressesByComponent.get(component)?.get(part) || addressesByComponent.get(component)?.get(ids.get(part) || '')
    if (!id) return
    resolved.push(id)
    if (index + 1 === parts.length) break
    const pathSoFar = resolved.join('/')
    const swapped = swappedByPath?.get(pathSoFar)
    if (swapped) {
      component = swapped
      continue
    }
    const nested = reverse.get(id)
    const next = ids.get(guid(records.get(nested || '')?.symbolData?.symbolID))
    if (!next) return
    component = next
  }
  return resolved
}

export function importFigComponents(doc: DesignDocument, records: Map<string,any>, ids: Map<string,string>, toPaint: (p:any, note?: (message: string) => void)=>Paint | undefined, strokesOf: (record:any, note?: (message: string) => void, supportsIndividual?: boolean)=>Stroke[], warnings?: { add(message: string): unknown }, receipts?: FigReceipts, effectsOf?: (record: any, note?: (message: string) => void) => Effect[], colorSpace: 'srgb' | 'display-p3' = 'srgb') {
  const instanceTextLayouts: FigInstanceTextLayout[] = []
  const reverse = new Map<string, string>()
  for (const [source, id] of ids) reverse.set(id, source)
  const recordOrder = new Map<string, number>()
  let orderIndex = 0
  for (const source of records.keys()) {
    const nodeId = ids.get(source)
    if (nodeId !== undefined) recordOrder.set(nodeId, orderIndex)
    orderIndex++
  }
  const allPropDefsById = new Map<string, any>()
  const variantDefIds = new Set<string>()
  const slotDefIds = new Set<string>()
  for (const r of records.values()) {
    for (const def of r.componentPropDefs || []) {
      if (!def || def.isDeleted) continue
      const defKey = guid(def.id)
      if (!defKey) continue
      if (def.type === 'VARIANT') variantDefIds.add(defKey)
      else if (def.type === 'SLOT') { slotDefIds.add(defKey); allPropDefsById.set(defKey, def) }
      else if (def.type) allPropDefsById.set(defKey, def)
    }
  }
  for (const r of records.values()) {
    for (const def of r.componentPropDefs || []) {
      if (!def || def.isDeleted || def.type) continue
      const defKey = guid(def.id)
      const parentKey = guid(def.parentPropDefId)
      if (defKey && parentKey && variantDefIds.has(parentKey)) variantDefIds.add(defKey)
      if (defKey && parentKey && slotDefIds.has(parentKey)) slotDefIds.add(defKey)
    }
  }
  // A swap can refer to a master and an instance defined later in the FIG
  // stream. Index their identities before resolving any property bindings.
  for (const [sourceId, record] of records) {
    const node = doc.nodes[ids.get(sourceId)!]
    if (!node) continue
    if (record.type === 'SYMBOL') node.component = { variants: {}, properties: {} }
    if (record.type === 'INSTANCE') {
      const componentId = ids.get(guid(record.symbolData?.symbolID)) ?? ''
      node.instance = { componentId, overrides: {}, propertyValues: {} }
    }
  }
  const addressesByComponent = new Map<string, Map<string, string>>()
  for (const [sourceId, r] of records) {
    const n=doc.nodes[ids.get(sourceId)!]
    if (!n?.component || r.type!=='SYMBOL') continue
    const pending=[...n.children],descendants=new Set<string>()
    while(pending.length) {
      const id=pending.pop()!
      if(descendants.has(id))throw new Error('FIG 组件模板存在循环引用')
      descendants.add(id)
      if(!doc.nodes[id]?.instance)pending.push(...(doc.nodes[id]?.children||[]))
    }
    addressesByComponent.set(n.id, symbolAddresses(records, reverse, descendants))
    const parentRecord = records.get(guid(r.parentIndex?.guid))
    const parentDefs = (parentRecord?.type === 'COMPONENT_SET' || parentRecord?.isStateGroup === true) && Array.isArray(parentRecord.componentPropDefs)
      ? parentRecord.componentPropDefs
      : []
    const parentDefById = new Map<string, any>()
    for (const def of parentDefs) {
      if (!def || def.isDeleted) continue
      const dk = guid(def.id)
      if (dk) parentDefById.set(dk, def)
    }
    const ownDefs = Array.isArray(r.componentPropDefs) ? r.componentPropDefs : []
    const defsById = new Map<string, any>()
    for (const def of parentDefs) {
      if (!def || def.isDeleted) continue
      const defKey = guid(def.id)
      if (defKey) defsById.set(defKey, def)
    }
    const supersededParentKeys = new Set<string>()
    for (const def of ownDefs) {
      if (!def || def.isDeleted) continue
      const defKey = guid(def.id)
      if (!defKey) continue
      const parentKey = guid(def.parentPropDefId)
      const inherited = parentKey ? (parentDefById.get(parentKey) ?? allPropDefsById.get(parentKey)) : undefined
      const resolvedDef = inherited ? { ...inherited, ...def, id: def.id, type: def.type ?? inherited.type, name: def.name ?? inherited.name, initialValue: def.initialValue ?? inherited.initialValue } : def
      if (!resolvedDef.type && parentKey) continue
      if (parentKey && parentKey !== defKey && defsById.has(parentKey)) supersededParentKeys.add(parentKey)
      defsById.set(defKey, resolvedDef)
    }
    for (const key of supersededParentKeys) defsById.delete(key)
    const defs = [...defsById.values()]
    let propRefIndex: Map<string, Array<DesignDocument['nodes'][string]>> | undefined
    let depth: Map<string, number> | undefined
    const getPropRefIndex = () => {
      if (propRefIndex) return propRefIndex
      propRefIndex = new Map()
      for (const descId of descendants) {
        const descNode = doc.nodes[descId]
        if (!descNode) continue
        const descSource = reverse.get(descId)
        const descRecord = descSource !== undefined ? records.get(descSource) : undefined
        const refs = descRecord?.componentPropRefs
        if (!Array.isArray(refs) || !refs.length) continue
        const seenKeys = new Set<string>()
        for (const ref of refs) {
          if (ref?.isDeleted) continue
          const refKey = `${guid(ref.defID)}\0${String(ref.componentPropNodeField ?? '')}`
          if (seenKeys.has(refKey)) continue
          seenKeys.add(refKey)
          let list = propRefIndex.get(refKey)
          if (!list) {
            list = []
            propRefIndex.set(refKey, list)
          }
          list.push(descNode)
        }
      }
      return propRefIndex
    }
    const getDepth = () => {
      if (depth) return depth
      depth = new Map<string, number>()
      const walk = (id: string, level: number) => {
        if (depth!.has(id) || level > 64) return
        depth!.set(id, level)
        for (const child of doc.nodes[id]?.children || []) walk(child, level + 1)
      }
      walk(n.id, 0)
      return depth
    }
    const usedPropNames = new Set<string>()
    const usedPropBindings = new Set<string>()
    const uniquePropName = (raw: unknown, fallbackKey: string): string => {
      const base = (typeof raw === 'string' && raw.trim() ? raw.trim() : fallbackKey).slice(0, 128)
      if (!usedPropNames.has(base)) { usedPropNames.add(base); return base }
      const suffix = ` (${fallbackKey})`
      const candidate = `${base.slice(0, Math.max(1, 128 - suffix.length))}${suffix}`
      if (!usedPropNames.has(candidate)) { usedPropNames.add(candidate); return candidate }
      let idx = 2
      while (usedPropNames.has(`${base.slice(0, 118)} #${idx}`)) idx++
      const numbered = `${base.slice(0, 118)} #${idx}`
      usedPropNames.add(numbered)
      return numbered
    }
    const slotTargetNodes = new Set<string>()
    const isNestedWithSlot = (nodeId: string): boolean => {
      for (const existingId of slotTargetNodes) {
        let cur = doc.nodes[nodeId]
        let pGuid = guid(records.get(reverse.get(nodeId) || '')?.parentIndex?.guid)
        while (pGuid) {
          const pId = ids.get(pGuid)
          if (!pId || pId === n.id) break
          if (pId === existingId) return true
          pGuid = guid(records.get(pGuid)?.parentIndex?.guid)
        }
        pGuid = guid(records.get(reverse.get(existingId) || '')?.parentIndex?.guid)
        while (pGuid) {
          const pId = ids.get(pGuid)
          if (!pId || pId === n.id) break
          if (pId === nodeId) return true
          pGuid = guid(records.get(pGuid)?.parentIndex?.guid)
        }
        void cur
      }
      return false
    }
    for(const def of defs) {
      if(def.isDeleted)continue
      if(def.type==='VARIANT')continue
      if(def.type==='SLOT') {
        const key = guid(def.id)
        const slotRefs = getPropRefIndex().get(`${key}\0SLOT_CONTENT_ID`)
          ?? getPropRefIndex().get(`${key}\0COMPONENT_PROP_SLOT`)
          ?? [...descendants].map(id => doc.nodes[id]).filter(node => node && container(node) && !node.instance &&
            records.get(reverse.get(node.id) || '')?.componentPropRefs?.some((ref: any) => !ref?.isDeleted && guid(ref.defID) === key))
        const target = slotRefs?.[0]
        if (target && container(target) && !target.instance && target.id !== n.id && !isNestedWithSlot(target.id)) {
          const slots = n.component.slots ??= {}
          const slotName = (typeof def.name === 'string' && def.name.trim() ? def.name.trim() : key).slice(0, 128)
          const targetKey = target.componentKey || target.id
          if (targetKey && targetKey !== '$root' && !Object.values(slots).some(existing => existing.targetKey === targetKey || existing.name === slotName)) {
            slots[key] = { name: slotName, targetKey }
            slotTargetNodes.add(target.id)
          }
        }
        continue
      }
      const kinds={BOOL:'boolean',TEXT:'text',INSTANCE_SWAP:'instance-swap'} as const
      const kind=kinds[def.type as keyof typeof kinds]
      if(!kind){warnings?.add(`FIG 组件属性 ${def.type} 暂不能执行，组件已保留`);continue}
      const field={boolean:'VISIBLE',text:'TEXT_DATA','instance-swap':'OVERRIDDEN_SYMBOL_ID'}[kind],key=guid(def.id)
      // Figma 126 emits either `TEXT_DATA` (NodeChange.textData) or the
      // variable-facing `CHARACTERS` spelling for the same text property ref.
      const matched = getPropRefIndex().get(`${key}\0${field}`) ??
        (kind === 'text' ? getPropRefIndex().get(`${key}\0CHARACTERS`) : undefined)
      let defaultValue: string | boolean
      try { defaultValue = literal(kind, def.initialValue, ids) }
      catch (error) { warnings?.add(error instanceof Error ? error.message : String(error)); continue }
      if (kind === 'instance-swap' && !doc.nodes[String(defaultValue)]?.component) {
        warnings?.add('FIG 组件属性缺少可执行的常量值；原文件未修改')
        continue
      }
      const keyOf = (target: { componentKey?: string; id: string }) => target.componentKey || target.id
      const validTargets = (matched ?? []).filter(target => {
        const tk = keyOf(target)
        if (!tk || tk === '$root' || usedPropBindings.has(`${tk}\0${kind}`)) return false
        if (kind === 'text' && target.kind !== 'text') return false
        if (kind === 'instance-swap' && !target.instance) return false
        return true
      })
      const propName = uniquePropName(def.name, key)
      const parentNodeId = parentRecord && (parentRecord.type === 'COMPONENT_SET' || parentRecord.isStateGroup === true)
        ? ids.get(guid(r.parentIndex?.guid))
        : undefined
      const parentSetNode = parentNodeId ? doc.nodes[parentNodeId] : undefined
      const fromParentSet = !!parentSetNode?.componentSet && parentDefById.has(key)
      let setDefaultValue = defaultValue
      if (fromParentSet) {
        try { setDefaultValue = literal(kind, parentDefById.get(key)?.initialValue, ids) }
        catch { setDefaultValue = defaultValue }
      }
      if (!validTargets.length) {
        n.component.properties[key] = { name: propName, kind, targetKey: '', unbound: true, defaultValue }
        if (fromParentSet) {
          const setProps = (parentSetNode!.componentSetProperties ??= {})
          const existing = setProps[key] ?? { name: propName, kind, targetKey: '', unbound: true, defaultValue: setDefaultValue }
          if (defaultValue !== existing.defaultValue) {
            existing.variantValues ??= {}
            existing.variantValues[n.id] = defaultValue
          }
          setProps[key] = existing
        }
        continue
      }
      const depths = getDepth()
      const ordered = [...validTargets].sort((a, b) =>
        (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0) ||
        (recordOrder.get(a.id) ?? 0) - (recordOrder.get(b.id) ?? 0))
      const [primary, ...rest] = ordered
      const primaryKey = keyOf(primary)
      usedPropBindings.add(`${primaryKey}\0${kind}`)
      const property: ComponentProperty = { name: propName, kind, targetKey: primaryKey, defaultValue }
      if (rest.length) {
        const extras: string[] = []
        for (const item of rest) {
          if (extras.length >= 32) break
          const tk = keyOf(item)
          if (tk === primaryKey || usedPropBindings.has(`${tk}\0${kind}`)) continue
          usedPropBindings.add(`${tk}\0${kind}`)
          extras.push(tk)
        }
        if (extras.length) property.alsoTargets = extras
      }
      n.component.properties[key] = property
      if (fromParentSet) {
        const setProps = (parentSetNode!.componentSetProperties ??= {})
        const existing = setProps[key] ?? {
          name: propName,
          kind,
          targetKey: primaryKey,
          variantTargets: {},
          defaultValue: setDefaultValue,
        }
        delete existing.unbound
        existing.variantTargets ??= {}
        existing.variantTargets[n.id] = [primaryKey, ...(property.alsoTargets ?? [])]
        if (defaultValue !== existing.defaultValue) {
          existing.variantValues ??= {}
          existing.variantValues[n.id] = defaultValue
        }
        setProps[key] = existing
      }
    }
    // Also discover Figma 2026 implicit slots (`isSlot: true` or `type === 'SLOT'`) on SYMBOL descendants.
    for (const descId of descendants) {
      const target = doc.nodes[descId]
      const descRec = records.get(reverse.get(descId) || '')
      if (!target || !descRec || (descRec.isSlot !== true && descRec.type !== 'SLOT')) continue
      if (!container(target) || target.instance || target.id === n.id || isNestedWithSlot(target.id)) continue
      const slots = n.component.slots ??= {}
      const targetKey = target.componentKey || target.id
      if (!targetKey || targetKey === '$root' || Object.values(slots).some(existing => existing.targetKey === targetKey)) continue
      const baseName = (typeof descRec.name === 'string' && descRec.name.trim() ? descRec.name.trim() : target.name || targetKey).slice(0, 118)
      let slotName = baseName
      let idx = 2
      while (Object.values(slots).some(existing => existing.name === slotName)) { slotName = `${baseName} ${idx++}` }
      slots[targetKey] = { name: slotName, targetKey }
      slotTargetNodes.add(target.id)
    }
  }
  const parentOfAll = new Map<string, string>()
  for (const nodeItem of Object.values(doc.nodes)) {
    for (const cid of nodeItem.children) parentOfAll.set(cid, nodeItem.id)
  }
  const insideComponentDef = (nodeId: string): boolean => {
    let cur = parentOfAll.get(nodeId)
    let hops = 0
    while (cur && hops++ < 64) {
      if (doc.nodes[cur]?.component) return true
      cur = parentOfAll.get(cur)
    }
    return false
  }
  const variables = variableCatalog(records)
  for(const [sourceId,r] of records) {
    const n=doc.nodes[ids.get(sourceId)!]
    if (!n?.instance || r.type !== 'INSTANCE') continue
    const { componentId } = n.instance
    const component = componentId && doc.nodes[componentId]?.component
    if(!componentId || !component){
      // External / published library component whose main SYMBOL is not embedded:
      // strip `instance` so the node degrades cleanly into a valid regular frame with cached children.
      delete n.instance
      for (const override of r.symbolData?.symbolOverrides || []) {
        const sourcePath = override.guidPath?.guids || (override.overrideKey ? [override.overrideKey] : [])
        const parts = sourcePath.map((g: any) => guid(g)).filter(Boolean)
        const isRoot = !parts.length || (parts.length === 1 && (parts[0] === guid(r.symbolData?.symbolID) || ids.get(parts[0]) === componentId))
        if (!isRoot) continue
        if (typeof override.name === 'string') n.name = override.name
        if (typeof override.visible === 'boolean') n.visible = override.visible
        if (typeof override.opacity === 'number' && Number.isFinite(override.opacity) && override.opacity >= 0 && override.opacity <= 1) n.opacity = override.opacity
        if (Array.isArray(override.fillPaints)) {
          const fills = override.fillPaints.flatMap((p: any) => {
            try { const m = toPaint(p); return m ? [m] : [] } catch { return [] }
          })
          if (fills.length || !override.fillPaints.length) n.fills = fills
        }
      }
      if (receipts && r.symbolData?.symbolID) {
        const current = receipts.get(n.id) ?? {}
        current.figExternalComponentId = guid(r.symbolData.symbolID)
        receipts.set(n.id, current)
      }
      warnings?.add('FIG 实例缺少嵌入的主组件，已按普通画板保留')
      continue
    }
    for(const assignment of r.componentPropAssignments||r.symbolData?.componentPropAssignments||[]) {
      const key=guid(assignment.defID),property=component.properties[key]
      if(!property){if(!variantDefIds.has(key) && !slotDefIds.has(key))warnings?.add(`FIG 组件属性赋值 ${key} 缺少定义，已跳过`);continue}
      let bound = false
      if (assignment.varValue?.dataType === 'ALIAS') {
        const variableId = aliasId(assignment.varValue.value, variables)
        const expected = property.kind === 'text' ? 'string' : property.kind === 'boolean' ? 'boolean' : undefined
        if (variableId && expected && variables.kindById.get(variableId) === expected) {
          n.bindings = { ...n.bindings, [`componentOverrides.${key}`]: variableId }
          bound = true
        } else warnings?.add(`FIG 组件属性变量绑定 ${key} 无法保留`)
      }
      const value = assignmentLiteral(property.kind, assignment, ids)
      if (value === undefined || (property.kind === 'instance-swap' && !doc.nodes[String(value)]?.component)) {
        if (!bound) warnings?.add('FIG 组件属性缺少可执行的常量值；原文件未修改')
        continue
      }
      n.instance.propertyValues[key] = value
    }
    // Pre-collect nested swapped components via fixed-point traversal so overrides
    // targeting children inside swapped nested instances resolve accurately.
    const swappedByPath = new Map<string, string>()
    for (const [propKey, prop] of Object.entries(component.properties)) {
      if (prop?.kind !== 'instance-swap' || prop.unbound) continue
      const val = n.instance.propertyValues[propKey] ?? prop.defaultValue
      if (typeof val === 'string' && doc.nodes[val]?.component) {
        if (prop.targetKey) swappedByPath.set(prop.targetKey, val)
        for (const extra of prop.alsoTargets || []) swappedByPath.set(extra, val)
      }
    }
    const rawOverrides = Array.isArray(r.symbolData?.symbolOverrides) ? r.symbolData.symbolOverrides : []
    for (let pass = 0; pass < 8; pass++) {
      let progress = false
      for (const ov of rawOverrides) {
        const sp = ov?.guidPath?.guids || (ov?.overrideKey ? [ov.overrideKey] : [])
        const parts = sp.map((g: any) => guid(g)).filter(Boolean)
        const res = parts.length ? resolveOverridePath(addressesByComponent, records, ids, reverse, componentId, parts, swappedByPath) : undefined
        if (!res?.length) continue
        const p = res.join('/')
        const swapRaw = ov.symbolID ?? ov.overriddenSymbolID
        if (swapRaw !== undefined) {
          const swapped = ids.get(guid(swapRaw))
          if (swapped && doc.nodes[swapped]?.component && swappedByPath.get(p) !== swapped) {
            swappedByPath.set(p, swapped)
            progress = true
          }
        }
        if (Array.isArray(ov.componentPropAssignments)) {
          const nestedProps = overrideProperties(doc, records, ids, reverse, component, p, res, swappedByPath)
          if (nestedProps) {
            for (const a of ov.componentPropAssignments) {
              const dk = guid(a?.defID)
              const prop = nestedProps[dk]
              if (prop?.kind !== 'instance-swap') continue
              const val = assignmentLiteral('instance-swap', a, ids)
              if (typeof val === 'string' && doc.nodes[val]?.component) {
                const prefix = p === '$root' ? '' : `${p}/`
                if (prop.targetKey && swappedByPath.get(prefix + prop.targetKey) !== val) {
                  swappedByPath.set(prefix + prop.targetKey, val)
                  progress = true
                }
                for (const extra of prop.alsoTargets || []) {
                  if (swappedByPath.get(prefix + extra) !== val) {
                    swappedByPath.set(prefix + extra, val)
                    progress = true
                  }
                }
              }
            }
          }
        }
      }
      if (!progress) break
    }
    const retained: unknown[] = []
    for(const override of rawOverrides) {
      const sourcePath=override.guidPath?.guids || (override.overrideKey?[override.overrideKey]:[])
      const parts=sourcePath.map((g:any)=>guid(g)).filter(Boolean)
      const resolved: string[] | undefined = parts.length ? resolveOverridePath(addressesByComponent, records, ids, reverse, componentId, parts, swappedByPath) : undefined
      const path = resolved?.join('/') || parts.map((part: string) => ids.get(part) || part).join('/') || '$root'
      const targetId = path === '$root' ? componentId : resolved ? resolved.at(-1)! : ''
      const target = doc.nodes[targetId]
      const sourceKey = targetId ? reverse.get(targetId) : undefined
      const source = sourceKey ? records.get(sourceKey) : undefined
      const fields:Record<string,unknown>={}
      const hasOverrideStrokePaints = Array.isArray(override.strokePaints) || (Array.isArray(override.strokeData?.strokes) && override.strokeData.strokes.length > 0)
      for(const [key,value] of Object.entries(override)) {
        if(hasOverrideStrokePaints && STROKE_INPUT_SET.has(key)) continue
        if(OVERRIDE_SKIP_KEYS.has(key)) continue
        if(INLINE_OVERRIDE_SCALARS.has(key)) {
          if (isValidInlineOverrideScalar(key, value)) fields[key] = value
          else warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
        }
        else if(key==='blendMode') {
          const blend = figBlendMode(value)
          if (blend) fields.blend = blend
          else warnings?.add(`FIG 实例覆盖 blendMode=${String(value)} 暂不能执行，其余覆盖已保留`)
        }
        else if(key==='frameMaskDisabled' && typeof value==='boolean') {
          fields.clip = !value
        }
        else if(key==='transform' && value && typeof value==='object') {
          const m = value as any
          const mat = [m.m00, m.m10, m.m01, m.m11, m.m02, m.m12].map(v => typeof v === 'number' && Number.isFinite(v) ? v : 0) as [number, number, number, number, number, number]
          if (validNodeTransform(mat)) fields.transform = mat
          else warnings?.add('FIG 实例覆盖 transform 暂不能执行，其余覆盖已保留')
        }
        else if(key==='mask' && typeof value==='boolean') {
          fields.mask = value
        }
        else if(key==='maskType' && typeof value==='string') {
          if (value === 'ALPHA') fields.maskType = 'alpha'
          else if (value === 'LUMINANCE') fields.maskType = 'luminance'
          else if (value === 'OUTLINE') fields.maskType = 'outline'
          else warnings?.add(`FIG 实例覆盖 maskType=${value} 暂不能执行，其余覆盖已保留`)
        }
        else if(key==='maskIsOutline' && typeof value==='boolean') {
          if (override.maskType === undefined) fields.maskType = value ? 'outline' : 'alpha'
        }
        else if(key==='booleanOperation' && typeof value==='string') {
          const ops: Record<string, string> = { UNION: 'union', SUBTRACT: 'subtract', INTERSECT: 'intersect', XOR: 'exclude' }
          const mappedOp = ownTableLookup(ops, value)
          if (mappedOp && target?.booleanOperation) fields.booleanOperation = mappedOp
          else warnings?.add(`FIG 实例覆盖 booleanOperation=${value} 暂不能执行，其余覆盖已保留`)
        }
        else if(key==='count') {
          if (typeof value === 'number' && Number.isInteger(value) && value >= 3 && value <= 128 && (target?.kind === 'polygon' || target?.kind === 'star')) {
            fields.points = value
          } else warnings?.add('FIG 实例覆盖 count 暂不能执行，其余覆盖已保留')
        }
        else if(key==='starInnerScale') {
          if (finite(value, 0, 1) && target?.kind === 'star') fields.innerRadius = value
          else warnings?.add('FIG 实例覆盖 starInnerScale 暂不能执行，其余覆盖已保留')
        }
        else if(key==='arcData') {
          const arc = figArcData(value)
          if (arc) fields.arc = arc
          else warnings?.add('FIG 实例覆盖 arcData 暂不能执行，其余覆盖已保留')
        }
        else if(key==='scrollBehavior' && typeof value==='string') {
          if (value === 'FIXED_WHEN_CHILD_OF_SCROLLING_FRAME' || value === 'FIXED_WHEN_SCROLLING' || value === 'FIXED') fields.fixedToViewport = true
          else if (value === 'STICKY_SCROLLS') { fields.stickyScroll = true; fields.fixedToViewport = false }
          else if (value === 'SCROLLS' || value === 'SCROLLS_WITH_PARENT') fields.fixedToViewport = false
        }
        else if(key==='layoutGrids') {
          const { grids, incomplete } = figLayoutGrids(value)
          if (grids.length || (Array.isArray(value) && !value.length)) fields.layoutGrids = grids
          if (incomplete) warnings?.add('FIG 实例覆盖 layoutGrids 含暂不支持的选项')
        }
        else if(key==='proportionsConstrained' && typeof value==='boolean') fields.constrainProportions=value
        else if(key==='proportionsConstrained') warnings?.add('FIG 实例覆盖 proportionsConstrained 暂不能执行，其余覆盖已保留')
        else if(key==='targetAspectRatio') {
          if (
            value === null ||
            (typeof value === 'object' && !Array.isArray(value) && (
              Object.keys(value as Record<string, unknown>).length === 0 ||
              (Object.keys(value as Record<string, unknown>).length === 1 && (value as Record<string, unknown>).value === null)
            ))
          ) {
            fields.targetAspectRatio = null
          } else {
            const vec = Array.isArray(value)
              ? value.length === 2 ? { x: value[0], y: value[1] } : null
              : ((value as Record<string, unknown>)?.value ?? value)
            const rx = (vec as Record<string, unknown> | null)?.x
            const ry = (vec as Record<string, unknown> | null)?.y
            if (typeof rx === 'number' && typeof ry === 'number' && Number.isFinite(rx) && Number.isFinite(ry) && rx > 0 && ry > 0) {
              fields.targetAspectRatio = [rx, ry]
            } else {
              warnings?.add('FIG 实例覆盖 targetAspectRatio 暂不能执行，其余覆盖已保留')
            }
          }
        }
        else if(key==='textData') fields.text=(value as any)?.characters??''
        else if(key==='fillPaints') {
          // An empty source address is an instance-root override. It has
          // no child path to resolve, but still requires a real master.
          const explicitRoot = sourcePath.length === 0 && path === '$root' && !!target?.component
          if (!resolved && !explicitRoot) {
            warnings?.add('FIG 实例覆盖目标已不存在，已跳过其填充覆盖')
            continue
          }
          let missingOverrideImage = false
          const mappedFills = (value as any[]).flatMap(p => {
            try {
              const mapped = toPaint(p)
              // An image override whose asset is absent or undecodable comes
              // back as a neutral placeholder: keep the master fill instead.
              if (mapped && p?.type === 'IMAGE' && isFigImagePlaceholder(mapped)) {
                missingOverrideImage = true
                warnings?.add('FIG 实例覆盖图片资源缺失，已保留原填充')
                return []
              }
              return mapped ? [mapped] : []
            } catch (err) {
              if (p?.type === 'IMAGE' && err instanceof Error && err.message.includes('缺少图片资源')) {
                missingOverrideImage = true
                warnings?.add('FIG 实例覆盖图片资源缺失，已保留原填充')
                return []
              }
              throw err
            }
          })
          if (!(missingOverrideImage && mappedFills.length === 0)) {
            fields.fills = mappedFills
          }
        }
        else if(key==='strokePaints') fields.strokes=strokesOf(override)
        else if(key==='symbolID' || key==='overriddenSymbolID') {
          const swapped = ids.get(guid(value))
          if(swapped && doc.nodes[swapped]?.component) fields.swapComponent = swapped
          else warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
        }
        else if(key==='prototypeInteractions') {
          if(Array.isArray(value) && value.every(isValidOverridePrototypeInteraction)) {
            fields.prototypeInteractions = structuredClone(value)
          } else {
            warnings?.add('FIG 实例覆盖 prototypeInteractions 格式无效，已跳过')
          }
        }
        else warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
      }
      if(override.pluginData !== undefined) warnings?.add('FIG 实例覆盖 pluginData 暂不能执行，其余覆盖已保留')
      if(override.componentPropAssignments !== undefined) {
        const props = resolved ? overrideProperties(doc, records, ids, reverse, component, path, resolved, swappedByPath) : undefined
        if(!props) warnings?.add('FIG 实例覆盖 componentPropAssignments 暂不能执行，其余覆盖已保留')
        else {
          const values = overridePropertyValues(doc, props, override.componentPropAssignments, ids, warnings, variantDefIds, slotDefIds)
          if(Object.keys(values).length) fields.propertyValues = { ...(fields.propertyValues as Record<string, string | boolean> | undefined), ...values }
        }
      }
      if(override.styleIdForGrid !== undefined) warnings?.add('FIG 实例覆盖 styleIdForGrid 暂不能执行，其余覆盖已保留')
      applySize(fields, override, warnings)
      applyCorners(fields, override, target, warnings)
      applyExport(fields, override, warnings)
      applyText(fields, override, target, warnings, colorSpace)
      let derivedPropertyText = false
      if (!path.includes('/') && typeof fields.text === 'string' && target?.kind === 'text') {
        const bound = new Set<string>()
        const values = {
          ...n.instance.propertyValues,
          ...(n.instance.overrides[path]?.propertyValues as Record<string, unknown> | undefined),
        }
        const targetKey = target.componentKey || target.id
        for (const [propId, property] of Object.entries(component.properties)) {
          if (property.kind !== 'text' || property.unbound) continue
          if (property.targetKey !== targetKey && property.targetKey !== target.id &&
              !(property.alsoTargets ?? []).some(key => key === targetKey || key === target.id)) continue
          const value = values[propId]
          if (typeof value === 'string') bound.add(value)
        }
        if (bound.has(fields.text)) {
          delete fields.text
          derivedPropertyText = true
        }
      }
      applyEffects(fields, override, effectsOf, warnings)
      applyLayout(fields, override, target, source, records, warnings)
      applyStyles(fields, override, target, source, records, ids, warnings)
      if(hasOverrideStrokePaints) {
        fields.strokes = strokesOf(override, undefined, supportsIndividualStrokes(target))
        applyBorderWeights(fields, override, target, warnings)
      }
      else if(STROKE_INPUTS.some(key => override[key] !== undefined)) applyStrokeAttrs(fields, override, target, warnings)
      const kept = applyConsumption(fields, override, target, variables, warnings)
      if(override.exportSettings !== undefined) kept.exportSettings = override.exportSettings
      for (const metaKey of BENIGN_OVERRIDE_METADATA_KEYS) {
        if (override[metaKey] !== undefined && metaKey !== 'derivedTextData') kept[metaKey] = override[metaKey]
      }
      if(override.pluginData !== undefined) kept.pluginData = override.pluginData
      if(Object.keys(kept).length) retained.push({ path: parts.join('/') || path, ...kept })
      const previousValues = n.instance.overrides[path]?.propertyValues
      if(fields.propertyValues && previousValues && typeof previousValues === 'object') {
        fields.propertyValues = { ...(previousValues as Record<string, string | boolean>), ...(fields.propertyValues as Record<string, string | boolean>) }
      }
      if (!derivedPropertyText || Object.keys(fields).length || n.instance.overrides[path]) {
        n.instance.overrides[path] = { ...(n.instance.overrides[path] || {}), ...fields }
      }
    }
    // Honor `symbolData.uniformScaleFactor` on scaled component instances.
    const scaleFactor = r.symbolData?.uniformScaleFactor
    if (typeof scaleFactor === 'number' && Number.isFinite(scaleFactor) && scaleFactor > 0 && Math.abs(scaleFactor - 1) > 1e-6) {
      applyUniformScaleOverrides(doc, componentId, scaleFactor, n.instance.overrides)
    }
    // Figma 2026 filled Slots (`isSlotContent: true`): map slot content children into `instance.slotContents`.
    const compSlots = component.slots
    if (compSlots && Object.keys(compSlots).length && !insideComponentDef(n.id)) {
      const slotEntries = Object.entries(compSlots)
      const matchSlotKey = (rec: any, hostRec?: any): string | undefined => {
        for (const candidateRec of [rec, hostRec]) {
          if (!candidateRec) continue
          if (Array.isArray(candidateRec.componentPropRefs)) {
            for (const rf of candidateRec.componentPropRefs) {
              const dk = guid(rf?.defID)
              if (dk && compSlots[dk]) return dk
            }
          }
          for (const keyField of ['slotId', 'slotID', 'overrideKey'] as const) {
            const raw = candidateRec[keyField]
            if (raw === undefined) continue
            const cand = typeof raw === 'string' ? raw : guid(raw)
            if (cand && compSlots[cand]) return cand
            const mappedCand = ids.get(cand)
            if (mappedCand && compSlots[mappedCand]) return mappedCand
            const byTarget = slotEntries.find(([, s]) => s.targetKey === cand || (mappedCand && s.targetKey === mappedCand))
            if (byTarget) return byTarget[0]
          }
          if (typeof candidateRec.name === 'string') {
            const byName = slotEntries.find(([, s]) => s.name === candidateRec.name)
            if (byName) return byName[0]
          }
        }
        return slotEntries.length === 1 ? slotEntries[0][0] : undefined
      }
      const slotAssignments = new Map<string, Array<{ oldParent: string; contentId: string }>>()
      for (const cid of [...n.children]) {
        const crec = records.get(reverse.get(cid) || '')
        if (crec?.isSlotContent === true) {
          const sid = matchSlotKey(crec)
          if (sid) {
            const list = slotAssignments.get(sid) ?? []
            list.push({ oldParent: n.id, contentId: cid })
            slotAssignments.set(sid, list)
          }
        } else {
          const subNode = doc.nodes[cid]
          for (const scid of [...(subNode?.children || [])]) {
            const screc = records.get(reverse.get(scid) || '')
            if (screc?.isSlotContent === true) {
              const sid = matchSlotKey(screc, crec)
              if (sid) {
                const list = slotAssignments.get(sid) ?? []
                list.push({ oldParent: cid, contentId: scid })
                slotAssignments.set(sid, list)
              }
            }
          }
        }
      }
      for (const [slotId, pairs] of slotAssignments) {
        const slotDef = compSlots[slotId]
        if (!slotDef) continue
        const roots: string[] = []
        for (const { oldParent, contentId } of pairs) {
          const contentNode = doc.nodes[contentId]
          if (!contentNode || contentNode.instanceOrigin) continue
          const oldP = doc.nodes[oldParent]
          if (oldP) oldP.children = oldP.children.filter(c => c !== contentId)
          roots.push(contentId)
        }
        if (!roots.length) continue
        const targetNode = doc.nodes[slotDef.targetKey]
        const host = node('frame', 0, 0, targetNode?.width ?? 1, targetNode?.height ?? 1)
        host.name = slotDef.name
        host.fills = []
        host.strokes = []
        host.children = roots.slice()
        host.instanceOrigin = { owner: n.id, key: slotDef.targetKey, source: slotDef.targetKey }
        doc.nodes[host.id] = host
        n.children.push(host.id)
        parentOfAll.set(host.id, n.id)
        for (const rootId of roots) parentOfAll.set(rootId, host.id)
        n.instance.slotContents ??= {}
        n.instance.slotContents[slotId] = roots
      }
    }
    // A component master and its measured instance can use different file
    // revisions of the same face. Keep the instance evidence separate from
    // authored overrides until the exact resource has been verified.
    if (Array.isArray(r.derivedSymbolData)) {
      const layouts = new Map<string, FigInstanceTextLayout>()
      const ambiguous = new Set<string>()
      for (const saved of r.derivedSymbolData) {
        if (!saved?.derivedTextData || !Array.isArray(saved.guidPath?.guids)) continue
        const parts = saved.guidPath.guids.map(guid).filter(Boolean)
        const resolved = resolveOverridePath(addressesByComponent, records, ids, reverse, componentId, parts)
        if (resolved?.length !== 1 || resolved[0] === '$root') continue
        const path = resolved[0]
        if (layouts.has(path)) { ambiguous.add(path); continue }
        const target = doc.nodes[path]
        if (target?.kind !== 'text' || target.textRuns?.some(run => run.fontId !== undefined || run.weight !== undefined)) continue
        const fields = n.instance.overrides[path]
        if (fields && ['text', 'textStyle', 'textRuns', 'fontSize', 'width', 'height', 'transform', 'sizing', 'styleRefs']
          .some(field => Object.hasOwn(fields, field))) continue
        const source = records.get(reverse.get(path) || '')
        const face = figInstanceTextFace(source, saved.derivedTextData, target.text)
        const box = saved.size ?? saved.derivedTextData.layoutSize
        const pose = saved.transform
        const transform = pose ? [pose.m00, pose.m10, pose.m01, pose.m11, pose.m02, pose.m12] : target.transform
        if (!face || !finite(box?.x, Number.MIN_VALUE, 1e7) || !finite(box?.y, Number.MIN_VALUE, 1e7) ||
            !validNodeTransform(transform)) continue
        const sameBox = box.x === target.width && box.y === target.height &&
          transform.every((value, index) => value === target.transform[index])
        if (sameBox && face.digest === doc.designSystem?.fontSources?.[path]?.digest) continue
        layouts.set(path, { owner: n.id, path, template: path, ...face, width: box.x, height: box.y, transform })
      }
      for (const [path, layout] of layouts) if (!ambiguous.has(path)) instanceTextLayouts.push(layout)
    }
    if(retained.length && receipts && ids.get(sourceId)) {
      const current = receipts.get(n.id) ?? {}
      current.figOverrideVariableConsumption = JSON.stringify(retained)
      receipts.set(n.id, current)
    }
  }
  return instanceTextLayouts
}

function finite(value: unknown, lo: number, hi: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= lo && value <= hi
}

function applySize(fields: Record<string, unknown>, override: any, warnings?: { add(message: string): unknown }) {
  if(!override.size) return
  if(override.size.x !== undefined) {
    if(finite(override.size.x, Number.MIN_VALUE, 1e7) && override.size.x > 0) fields.width = override.size.x
    else warnings?.add('FIG 实例覆盖 size.x 暂不能执行，其余覆盖已保留')
  }
  if(override.size.y !== undefined) {
    if(finite(override.size.y, Number.MIN_VALUE, 1e7) && override.size.y > 0) fields.height = override.size.y
    else warnings?.add('FIG 实例覆盖 size.y 暂不能执行，其余覆盖已保留')
  }
}

function applyCorners(fields: Record<string, unknown>, override: any, target: { kind?: string; radii?: number[] } | undefined, warnings?: { add(message: string): unknown }) {
  const polygon = target?.kind === 'polygon' || target?.kind === 'star'
  const radius = override.cornerRadius
  if(radius !== undefined && !finite(radius, 0, 1e7)) warnings?.add('FIG 实例覆盖 cornerRadius 暂不能执行，其余覆盖已保留')
  if(polygon && finite(radius, 0, 1e7)) fields.cornerRadius = radius
  if(polygon) return
  const radii = [...(target?.radii ?? [0, 0, 0, 0])]
  let touched = false
  if(finite(radius, 0, 1e7)) { radii.fill(radius); touched = true }
  const corners = ['rectangleTopLeftCornerRadius','rectangleTopRightCornerRadius','rectangleBottomRightCornerRadius','rectangleBottomLeftCornerRadius']
  corners.forEach((key, index) => {
    if(override[key] === undefined) return
    if(finite(override[key], 0, 1e7)) { radii[index] = override[key]; touched = true }
    else warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
  })
  if(touched) fields.radii = radii
  if(override.cornerSmoothing !== undefined) {
    if(finite(override.cornerSmoothing, 0, 1)) fields.smoothing = override.cornerSmoothing
    else warnings?.add('FIG 实例覆盖 cornerSmoothing 暂不能执行，其余覆盖已保留')
  }
}

const BORDER_WEIGHT_KEYS = ['borderTopWeight', 'borderRightWeight', 'borderBottomWeight', 'borderLeftWeight'] as const

function applyBorderWeights(fields: Record<string, unknown>, override: any, target: { kind?: string; network?: unknown; strokes?: Stroke[]; strokeWeights?: [number, number, number, number] } | undefined, warnings?: { add(message: string): unknown }) {
  const hasIndep = override.borderStrokeWeightsIndependent !== undefined
  const hasSide = BORDER_WEIGHT_KEYS.some(key => override[key] !== undefined)
  if (!hasIndep && !hasSide) return
  if (hasIndep && typeof override.borderStrokeWeightsIndependent !== 'boolean') {
    warnings?.add('FIG 实例覆盖 borderStrokeWeightsIndependent 暂不能执行，其余覆盖已保留')
    return
  }
  const strokeList = Array.isArray(fields.strokes) ? fields.strokes as Stroke[] : target?.strokes
  const canUseIndividual = !!target && supportsIndividualStrokes(target as any) && !!strokeList?.length
  if (!canUseIndividual) {
    if (override.borderStrokeWeightsIndependent === true) {
      const borders = BORDER_WEIGHT_KEYS.map(key => override[key])
      if (!borders.every(value => finite(value, 0, 10000) && Math.abs(value - borders[0]) < 1e-9))
        warnings?.add('FIG 实例覆盖 borderStrokeWeightsIndependent 暂不能执行，其余覆盖已保留')
    } else if (hasSide) {
      warnings?.add('FIG 实例覆盖 borderStrokeWeightsIndependent 暂不能执行，其余覆盖已保留')
    }
    return
  }
  if (override.borderStrokeWeightsIndependent === false) {
    if (target.strokeWeights !== undefined) fields.strokeWeights = null
    return
  }
  const explicitBase = finite(override.strokeWeight, 0, 10000) ? override.strokeWeight as number : undefined
  const fallbackW = explicitBase ?? strokeList?.[0]?.width ?? target.strokes?.[0]?.width ?? 1
  const borders: [number, number, number, number] = explicitBase !== undefined
    ? [fallbackW, fallbackW, fallbackW, fallbackW]
    : target.strokeWeights ? [...target.strokeWeights] : [fallbackW, fallbackW, fallbackW, fallbackW]
  BORDER_WEIGHT_KEYS.forEach((key, index) => {
    if (override[key] === undefined) return
    if (finite(override[key], 0, 10000)) borders[index] = override[key]
    else warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
  })
  if (borders.every(value => Math.abs(value - borders[0]) < 1e-9)) {
    if (Array.isArray(fields.strokes)) {
      fields.strokes = (fields.strokes as Stroke[]).map(s => ({ ...s, width: borders[0] }))
    }
    if (target.strokeWeights !== undefined) fields.strokeWeights = null
  } else {
    fields.strokeWeights = borders
  }
}

function applyStrokeAttrs(fields: Record<string, unknown>, override: any, target: { kind?: string; network?: unknown; strokes?: Stroke[]; strokeWeights?: [number, number, number, number] } | undefined, warnings?: { add(message: string): unknown }) {
  const strokes = target?.strokes?.map(stroke => ({ ...stroke }))
  if(!strokes?.length) {
    return
  }
  const align = override.strokeAlign === 'INSIDE' ? 'inside' : override.strokeAlign === 'OUTSIDE' ? 'outside' : override.strokeAlign === 'CENTER' ? 'center' : undefined
  if(override.strokeAlign !== undefined && !align) warnings?.add('FIG 实例覆盖 strokeAlign 暂不能执行，其余覆盖已保留')
  const weight = finite(override.strokeWeight, 0, 10000) ? override.strokeWeight : undefined
  if(override.strokeWeight !== undefined && weight === undefined) warnings?.add('FIG 实例覆盖 strokeWeight 暂不能执行，其余覆盖已保留')
  const miterLimit = override.miterLimit === undefined ? undefined : (typeof override.miterLimit === 'number' && Number.isFinite(override.miterLimit) && override.miterLimit >= 1 && override.miterLimit <= 1000 ? override.miterLimit : null)
  if (miterLimit === null) warnings?.add(`FIG 实例覆盖 miterLimit=${JSON.stringify(override.miterLimit)} 暂不能执行，其余覆盖已保留`)
  const cap = override.strokeCap === undefined ? undefined : parseFigStrokeCap(override.strokeCap)
  if (override.strokeCap !== undefined && !cap) warnings?.add(`FIG 实例覆盖 strokeCap=${String(override.strokeCap)} 暂不能执行，其余覆盖已保留`)
  const join = override.strokeJoin === undefined ? undefined : parseFigStrokeJoin(override.strokeJoin)
  if (override.strokeJoin !== undefined && !join) warnings?.add(`FIG 实例覆盖 strokeJoin=${String(override.strokeJoin)} 暂不能执行，其余覆盖已保留`)
  let dash: string | undefined
  if (override.dashPattern !== undefined) {
    try {
      dash = parseFigDash(override.dashPattern, message => warnings?.add(`FIG 实例覆盖 dashPattern: ${message}`), warnings)
    } catch {
      warnings?.add('FIG 实例覆盖 dashPattern 暂不能执行，其余覆盖已保留')
    }
  }
  let dashOffset: number | undefined
  let dashOffsetChanged = false
  if (override.dashOffset !== undefined) {
    let invalid = false
    const parsed = parseFigDashOffset(override.dashOffset, message => { invalid = true; warnings?.add(`FIG 实例覆盖 dashOffset=${message}`) })
    if (invalid) warnings?.add('FIG 实例覆盖 dashOffset 暂不能执行，其余覆盖已保留')
    else { dashOffsetChanged = true; dashOffset = parsed }
  }
  const changedStrokeScalar = weight !== undefined || align !== undefined || typeof miterLimit === 'number' || cap !== undefined || join !== undefined || dash !== undefined || dashOffsetChanged
  if (changedStrokeScalar || override.borderStrokeWeightsIndependent === true) {
    fields.strokes = strokes.map(stroke => {
      const next: Stroke = { ...stroke }
      if (weight !== undefined) next.width = weight
      if (align) next.align = align
      if (typeof miterLimit === 'number') {
        if (miterLimit === 4) delete next.miterLimit
        else next.miterLimit = miterLimit
      }
      if (cap) {
        next.cap = cap.cap
        if (cap.endMarker) next.endMarker = cap.endMarker
        else delete next.endMarker
      }
      if (join) next.join = join
      if (dash !== undefined) next.dash = dash
      if (dashOffsetChanged) {
        if (dashOffset === undefined) delete next.dashOffset
        else next.dashOffset = dashOffset
      }
      return next
    })
  }
  applyBorderWeights(fields, override, target, warnings)
  if (fields.strokeWeights && !changedStrokeScalar) delete fields.strokes
}

function metricSize(fields: Record<string, unknown>, target: { fontSize?: number } | undefined) {
  const size = typeof fields.fontSize === 'number' ? fields.fontSize : target?.fontSize
  return typeof size === 'number' && size >= 1 ? size : 16
}

function lineHeightMultiplier(value: any, size: number) {
  if (!value || typeof value !== 'object' || typeof value.value !== 'number' || !Number.isFinite(value.value) || !(size >= 1)) return
  if (value.units === 'PIXELS') return value.value / size
  if (value.units === 'PERCENT') return value.value / 100
  if (value.units === 'RAW') return value.value
}

function letterSpacingPixels(value: any, size: number) {
  if (!value || typeof value !== 'object' || typeof value.value !== 'number' || !Number.isFinite(value.value)) return
  if (value.units === 'PIXELS') return value.value
  if (value.units === 'PERCENT' && size >= 1) return size * value.value / 100
}

function applyText(fields: Record<string, unknown>, override: any, target: { text?: string; textStyle?: ReturnType<typeof defaultTextStyle>; fontSize?: number; textRuns?: import('./model').TextRun[] } | undefined, warnings?: { add(message: string): unknown }, colorSpace: 'srgb' | 'display-p3' = 'srgb') {
  if(override.textData) {
    if(typeof override.textData.characters === 'string') fields.text = override.textData.characters
  }
  const style = { ...(target?.textStyle ?? defaultTextStyle()) }
  let changed = false
  const size = metricSize(fields, target)
  if(override.lineHeight !== undefined) {
    const multiplier = lineHeightMultiplier(override.lineHeight, size)
    if(multiplier !== undefined && multiplier >= 0.1 && multiplier <= 10) {
      style.lineHeight = multiplier
      style.lineHeightPixels = override.lineHeight?.units === 'PIXELS' && override.lineHeight.value >= .1 ? override.lineHeight.value : undefined
      style.lineHeightAuto = false
      style.lineBoxBaseline = 'figma-pixel-leading'
      changed = true
    }
    else warnings?.add('FIG 实例覆盖 lineHeight 暂不能执行，其余覆盖已保留')
  }
  if(override.letterSpacing !== undefined) {
    const pixels = letterSpacingPixels(override.letterSpacing, size)
    if(pixels !== undefined && Number.isFinite(pixels) && Math.abs(pixels) <= 1000) { style.letterSpacing = pixels; changed = true }
    else warnings?.add('FIG 实例覆盖 letterSpacing 暂不能执行，其余覆盖已保留')
  } else if(override.textTracking !== undefined) {
    if(typeof override.textTracking === 'number' && Number.isFinite(override.textTracking) && Math.abs(override.textTracking) <= 1000) {
      style.letterSpacing = override.textTracking
      changed = true
    } else warnings?.add('FIG 实例覆盖 textTracking 暂不能执行，其余覆盖已保留')
  }
  if(override.paragraphSpacing !== undefined) {
    if(typeof override.paragraphSpacing === 'number' && Number.isFinite(override.paragraphSpacing) && override.paragraphSpacing >= 0 && override.paragraphSpacing <= 10000) {
      style.paragraphSpacing = override.paragraphSpacing
      changed = true
    } else warnings?.add('FIG 实例覆盖 paragraphSpacing 暂不能执行，其余覆盖已保留')
  }
  if(override.paragraphIndent !== undefined) {
    if(typeof override.paragraphIndent === 'number' && Number.isFinite(override.paragraphIndent) && Math.abs(override.paragraphIndent) <= 10000) {
      style.paragraphIndent = override.paragraphIndent
      changed = true
    } else warnings?.add('FIG 实例覆盖 paragraphIndent 暂不能执行，其余覆盖已保留')
  }
  if(override.textCase !== undefined) {
    const textCase = figTextCase(override.textCase)
    if(textCase) { style.textCase = textCase; changed = true }
    else warnings?.add(`FIG 实例覆盖 textCase=${override.textCase} 暂不能执行，其余覆盖已保留`)
  }
  if(override.fontName) {
    if(typeof override.fontName.style === 'string') {
      const parsed = parseFigFontStyle(override.fontName.style)
      if(parsed.weight !== undefined) { style.weight = parsed.weight; changed = true }
      else warnings?.add('FIG 实例覆盖 fontName.style 暂不能执行，其余覆盖已保留')
      if (parsed.italic !== Boolean(style.italic)) {
        if (parsed.italic) style.italic = true
        else delete style.italic
        changed = true
      }
    }
    if(typeof override.fontName.family === 'string' && override.fontName.family) {
      warnings?.add(`FIG 实例覆盖 fontName.family=${override.fontName.family} 暂不能执行，其余覆盖已保留`)
    }
  }
  if(override.textAlignHorizontal !== undefined) {
    const align: Record<string, string> = { LEFT: 'start', CENTER: 'center', RIGHT: 'end', JUSTIFIED: 'justify' }
    const mapped = ownTableLookup(align, override.textAlignHorizontal)
    if(mapped) { style.align = mapped as typeof style.align; changed = true }
    else warnings?.add('FIG 实例覆盖 textAlignHorizontal 暂不能执行，其余覆盖已保留')
  }
  if(override.textAlignVertical !== undefined) {
    const align: Record<string, string> = { TOP: 'top', CENTER: 'center', BOTTOM: 'bottom' }
    const mapped = ownTableLookup(align, override.textAlignVertical)
    if(mapped) { style.verticalAlign = mapped as typeof style.verticalAlign; changed = true }
    else warnings?.add('FIG 实例覆盖 textAlignVertical 暂不能执行，其余覆盖已保留')
  }
  if(override.textAutoResize !== undefined) {
    if(override.textAutoResize === 'WIDTH_AND_HEIGHT') { style.wrap = false; changed = true }
    else if(override.textAutoResize === 'HEIGHT' || override.textAutoResize === 'NONE' || override.textAutoResize === 'TRUNCATE') { style.wrap = true; changed = true }
    else warnings?.add('FIG 实例覆盖 textAutoResize 暂不能执行，其余覆盖已保留')
  }
  if (override.textWrapStyle !== undefined || override.textTruncation !== undefined || override.leadingTrim !== undefined || override.textWritingMode !== undefined) {
    const before = `${style.wrapStyle ?? ''}\0${style.truncation ?? ''}\0${style.leadingTrim ?? ''}\0${style.writingMode ?? ''}`
    applyFigTextLayout(style, override, warnings)
    if (`${style.wrapStyle ?? ''}\0${style.truncation ?? ''}\0${style.leadingTrim ?? ''}\0${style.writingMode ?? ''}` !== before) changed = true
  }
  if(applyOpenType(style, override, warnings)) changed = true
  const text = typeof fields.text === 'string' ? fields.text : (target?.text ?? '')
  // Rich text overrides (`characterStyleIDs` + `styleOverrideTable`) and `textDecoration`
  if (override.textData && Array.isArray(override.textData.characterStyleIDs) && override.textData.characterStyleIDs.length &&
      Array.isArray(override.textData.styleOverrideTable) && override.textData.styleOverrideTable.length && text) {
    const scratch = { text, fontSize: size, textStyle: style, textRuns: undefined as import('./model').TextRun[] | undefined } as DesignNode
    importFigTextRuns(scratch, { ...override, textData: override.textData }, warnings ?? { add() {} }, colorSpace)
    if (scratch.textRuns?.length) fields.textRuns = scratch.textRuns
  }
  if (override.textDecoration !== undefined && text) {
    if (override.textDecoration === 'UNDERLINE' || override.textDecoration === 'STRIKETHROUGH') {
      const flag = override.textDecoration === 'UNDERLINE' ? 'underline' : 'strikethrough'
      const curRuns = Array.isArray(fields.textRuns)
        ? (fields.textRuns as import('./model').TextRun[]).map(r => ({ ...r }))
        : typeof fields.text === 'string' ? [] : (target?.textRuns?.map(r => ({ ...r })) ?? [])
      if (!curRuns.length) {
        fields.textRuns = [{ start: 0, end: text.length, [flag]: true }]
      } else {
        const covered: import('./model').TextRun[] = []
        let cursor = 0
        for (const run of curRuns) {
          if (cursor < run.start) covered.push({ start: cursor, end: run.start, [flag]: true })
          covered.push({ ...run, [flag]: true })
          cursor = run.end
        }
        if (cursor < text.length) covered.push({ start: cursor, end: text.length, [flag]: true })
        fields.textRuns = covered
      }
    } else if (override.textDecoration === 'NONE') {
      const curRuns = Array.isArray(fields.textRuns)
        ? (fields.textRuns as import('./model').TextRun[]).map(r => ({ ...r }))
        : typeof fields.text === 'string' ? undefined : target?.textRuns?.map(r => ({ ...r }))
      if (curRuns?.length) {
        for (const run of curRuns) { delete run.underline; delete run.strikethrough }
        fields.textRuns = curRuns
      }
    } else {
      warnings?.add(`FIG 实例覆盖 textDecoration=${String(override.textDecoration)} 暂不能执行，其余覆盖已保留`)
    }
  }
  const runs = Array.isArray(fields.textRuns)
    ? fields.textRuns as import('./model').TextRun[]
    : typeof fields.text === 'string' ? undefined : target?.textRuns?.map((run: import('./model').TextRun) => ({ ...run }))
  const probe = { text, textStyle: style, textRuns: runs }
  const beforeList = `${style.list ?? ''}:${style.listLevel ?? ''}:${style.maxLines ?? ''}:${style.hangingList ?? ''}:${style.hangingPunctuation ?? ''}:${style.direction ?? ''}`
  const beforeRuns = JSON.stringify(runs ?? null)
  importFigTextLists(probe, override, warnings)
  if (`${style.list ?? ''}:${style.listLevel ?? ''}:${style.maxLines ?? ''}:${style.hangingList ?? ''}:${style.hangingPunctuation ?? ''}:${style.direction ?? ''}` !== beforeList) changed = true
  if (JSON.stringify(probe.textRuns ?? null) !== beforeRuns && probe.textRuns) fields.textRuns = probe.textRuns
  if(changed) fields.textStyle = style
}

function applyEffects(fields: Record<string, unknown>, override: any, effectsOf: ((record: any, note?: (message: string) => void) => Effect[]) | undefined, warnings?: { add(message: string): unknown }) {
  if(override.effects === undefined) return
  if(!Array.isArray(override.effects) || !effectsOf) {
    warnings?.add('FIG 实例覆盖 effects 暂不能执行，其余覆盖已保留')
    return
  }
  try {
    const notes: string[] = []
    fields.effects = effectsOf({ effects: override.effects }, message => { if (!notes.includes(message)) notes.push(message) })
    for (const message of notes) warnings?.add(`FIG 实例覆盖 ${message}`)
  } catch {
    warnings?.add('FIG 实例覆盖 effects 暂不能执行，其余覆盖已保留')
  }
}

function setFeature(features: string[], tag: string, enabled: boolean) {
  const disabled = `-${tag}`
  const next = features.filter(feature => feature !== tag && feature !== disabled)
  next.push(enabled ? tag : disabled)
  features.splice(0, features.length, ...next)
}

function clearFeatures(features: string[], tags: string[]) {
  const next = features.filter(feature => !tags.some(tag => feature === tag || feature === `-${tag}`))
  features.splice(0, features.length, ...next)
}

function chooseFeature(features: string[], tags: string[], selected?: string) {
  clearFeatures(features, tags)
  if(selected) setFeature(features, selected, true)
}

function applyOpenType(style: ReturnType<typeof defaultTextStyle>, override: any, warnings?: { add(message: string): unknown }) {
  const features = [...(style.features ?? [])]
  const variations = [...(style.variations ?? [])]
  let changed = false
  const flag = (key: string, tags: string[]) => {
    if(override[key] === undefined) return
    if(typeof override[key] !== 'boolean') { warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`); return }
    for(const tag of tags) setFeature(features, tag, override[key])
    changed = true
  }
  flag('fontVariantCommonLigatures', ['liga', 'clig'])
  flag('fontVariantContextualLigatures', ['calt'])
  flag('fontVariantDiscretionaryLigatures', ['dlig'])
  flag('fontVariantHistoricalLigatures', ['hlig'])
  flag('fontVariantOrdinal', ['ordn'])
  flag('fontVariantSlashedZero', ['zero'])
  const choice = (key: string, tags: string[], selected: Record<string, string | undefined>) => {
    if(override[key] === undefined) return
    if(typeof override[key] !== 'string' || !Object.hasOwn(selected, override[key])) { warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`); return }
    chooseFeature(features, tags, selected[override[key]])
    changed = true
  }
  choice('fontVariantNumericFigure', ['lnum', 'onum'], { NORMAL: undefined, LINING: 'lnum', OLDSTYLE: 'onum' })
  choice('fontVariantNumericSpacing', ['pnum', 'tnum'], { NORMAL: undefined, PROPORTIONAL: 'pnum', TABULAR: 'tnum' })
  choice('fontVariantNumericFraction', ['frac', 'afrc'], { NORMAL: undefined, DIAGONAL: 'frac', STACKED: 'afrc' })
  if(override.fontVariantCaps !== undefined) {
    const caps = ['smcp', 'c2sc', 'pcap', 'c2pc', 'unic', 'titl']
    const selected: Record<string, string[]> = {
      NORMAL: [], SMALL: ['smcp'], ALL_SMALL: ['smcp', 'c2sc'], PETITE: ['pcap'], ALL_PETITE: ['pcap', 'c2pc'], UNICASE: ['unic'], TITLING: ['titl'],
    }
    const tags = ownTableLookup(selected, override.fontVariantCaps)
    if(!tags) warnings?.add('FIG 实例覆盖 fontVariantCaps 暂不能执行，其余覆盖已保留')
    else { clearFeatures(features, caps); for(const tag of tags) setFeature(features, tag, true); changed = true }
  }
  choice('fontVariantPosition', ['subs', 'sups'], { NORMAL: undefined, SUB: 'subs', SUPER: 'sups' })
  for(const [key, enabled] of [['toggledOnOTFeatures', true], ['toggledOffOTFeatures', false]] as const) {
    if(override[key] === undefined) continue
    if(!Array.isArray(override[key])) { warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`); continue }
    for(const tag of override[key]) {
      const name = typeof tag === 'string' ? tag.toLowerCase() : ''
      if(name.length === 4 && /^[a-z0-9]+$/.test(name)) { setFeature(features, name, enabled); changed = true }
      else warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
    }
  }
  if(override.fontVariations !== undefined) {
    if(!Array.isArray(override.fontVariations)) warnings?.add('FIG 实例覆盖 fontVariations 暂不能执行，其余覆盖已保留')
    else for(const variation of override.fontVariations) {
      const value = variation?.value
      const tag = typeof variation?.axisTag === 'number'
        ? String.fromCharCode((variation.axisTag >>> 24) & 255, (variation.axisTag >>> 16) & 255, (variation.axisTag >>> 8) & 255, variation.axisTag & 255)
        : variation?.axisName
      if(typeof value !== 'number' || !Number.isFinite(value) || typeof tag !== 'string' || !/^[A-Za-z0-9]{4}$/.test(tag)) {
        warnings?.add('FIG 实例覆盖 fontVariations 暂不能执行，其余覆盖已保留')
        continue
      }
      if(tag.toLowerCase() === 'wght') {
        if(value >= 1 && value <= 1000) { style.weight = value; changed = true }
        else warnings?.add('FIG 实例覆盖 fontVariations 暂不能执行，其余覆盖已保留')
        continue
      }
      if(Math.abs(value) > 10000) { warnings?.add('FIG 实例覆盖 fontVariations 暂不能执行，其余覆盖已保留'); continue }
      const index = variations.findIndex(axis => axis.tag === tag)
      if(index >= 0) variations.splice(index, 1)
      variations.push({ tag, value })
      changed = true
    }
  }
  if(features.length > 16 || variations.length > 16) {
    for(const key of FONT_KEYS) if(override[key] !== undefined) warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
    return false
  }
  if(changed) {
    style.features = features
    style.variations = variations
  }
  return changed
}

function distance(record: any, field: string, fallback = 0) {
  const value = record[field] ?? fallback
  if(typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e5) return undefined
  return value
}
function signedDistance(record: any, field: string, fallback = 0) {
  const value = record[field] ?? fallback
  if(typeof value !== 'number' || !Number.isFinite(value) || value < -1e5 || value > 1e5) return undefined
  return value
}

function applyExport(fields: Record<string, unknown>, override: any, warnings?: { add(message: string): unknown }) {
  if (override.exportSettings === undefined) return
  const { settings, incomplete } = figExportSettings(override.exportSettings)
  if (incomplete) warnings?.add('FIG 实例覆盖 exportSettings 含暂不支持的选项')
  if (settings.length || Array.isArray(override.exportSettings) && !override.exportSettings.length)
    fields.exportSettings = settings
}

function applyLayout(fields: Record<string, unknown>, override: any, target: any, source: any, records: Map<string, any>, warnings?: { add(message: string): unknown }) {
  if(override.stackReverseZIndex === true) warnings?.add('FIG 实例覆盖 stackReverseZIndex 暂不能执行，其余覆盖已保留')
  const present = LAYOUT_KEYS.filter(key => override[key] !== undefined)
  if(!present.length) return
  if(!target || !source) {
    for(const key of present) warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
    return
  }
  const record = { ...source, ...Object.fromEntries(present.map(key => [key, override[key]])) }
  const mode = record.stackMode === 'HORIZONTAL' ? 'horizontal' : record.stackMode === 'VERTICAL' ? 'vertical' : record.stackMode === 'NONE' || record.stackMode === undefined ? 'none' : undefined
  if(!mode) { for(const key of present) warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`); return }
  if(mode !== 'none') {
    if(!['frame','group','section'].includes(target.kind)) { for(const key of present) warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`); return }
    const legacyPad = distance(record, 'stackPadding', 0)
    const horizontal = distance(record, 'stackHorizontalPadding', legacyPad ?? 0)
    const vertical = distance(record, 'stackVerticalPadding', legacyPad ?? 0)
    const gap = signedDistance(record, 'stackSpacing')
    const right = distance(record, 'stackPaddingRight', horizontal)
    const bottom = distance(record, 'stackPaddingBottom', vertical)
    if([horizontal, vertical, gap, right, bottom].some(value => value === undefined)) {
      for(const key of present) warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
      return
    }
    const justify: Record<string, string> = { MIN: 'start', CENTER: 'unsafe-center', MAX: 'unsafe-end', SPACE_BETWEEN: 'space-between', SPACE_EVENLY: 'space-evenly', SPACE_AROUND: 'space-around' }
    const counterAlign: Record<string, string> = { MIN: 'start', CENTER: 'unsafe-center', MAX: 'unsafe-end', ...(mode === 'horizontal' ? { BASELINE: 'baseline' } : {}) }
    const mappedJustify = ownTableLookup(justify, record.stackPrimaryAlignItems)
    const mappedAlign = ownTableLookup(counterAlign, record.stackCounterAlignItems)
    const layout = {
      ...defaultLayout(),
      ...(target.layout ?? {}),
      mode,
      gap,
      lineGap: Number.isNaN(record.stackCounterSpacing) ? gap : (signedDistance(record, 'stackCounterSpacing', gap ?? 0) ?? gap),
      padding: [vertical, right, bottom, horizontal],
      wrap: record.stackWrap === 'WRAP',
      justify: mappedJustify ?? 'start',
      align: mappedAlign ?? 'start',
    }
    if(record.stackPrimaryAlignItems !== undefined && !mappedJustify) warnings?.add('FIG 实例覆盖 stackPrimaryAlignItems 暂不能执行，其余覆盖已保留')
    if(record.stackCounterAlignItems !== undefined && !mappedAlign) warnings?.add('FIG 实例覆盖 stackCounterAlignItems 暂不能执行，其余覆盖已保留')
    if(record.stackWrap !== undefined && record.stackWrap !== 'WRAP' && record.stackWrap !== 'NO_WRAP') warnings?.add('FIG 实例覆盖 stackWrap 暂不能执行，其余覆盖已保留')
    fields.layout = layout
    const sizing = { ...(target.sizing ?? defaultSizing()) }
    const primary = record.stackPrimarySizing === 'FIXED' ? 'fixed' : record.stackPrimarySizing === 'RESIZE_TO_FIT' || record.stackPrimarySizing === 'RESIZE_TO_FIT_WITH_IMPLICIT_SIZE' || record.stackPrimarySizing === undefined ? 'hug' : undefined
    const counter = record.stackCounterSizing === 'RESIZE_TO_FIT' || record.stackCounterSizing === 'RESIZE_TO_FIT_WITH_IMPLICIT_SIZE' ? 'hug' : record.stackCounterSizing === 'FIXED' || record.stackCounterSizing === undefined ? 'fixed' : undefined
    if(!primary || !counter) { warnings?.add('FIG 实例覆盖自动布局尺寸暂不能执行，其余覆盖已保留'); return }
    sizing.width = mode === 'horizontal' ? primary : counter
    sizing.height = mode === 'horizontal' ? counter : primary
    fields.sizing = sizing
  } else if (override.stackMode === 'NONE' && target.layout && target.layout.mode !== 'none') {
    fields.layout = { ...defaultLayout(), mode: 'none' }
  }
  const parent = records.get(guid(source.parentIndex?.guid))
  const parentMode = parent?.stackMode
  const parentLayout = parentMode === 'HORIZONTAL' || parentMode === 'VERTICAL'
  const sizing = { ...((fields.sizing as object | undefined) ?? target.sizing ?? defaultSizing()) } as Record<string, unknown>
  let sized = fields.sizing !== undefined
  if(parentMode === 'GRID' && sizing.absolute !== true) {
    const gridAlign: Record<string, string | null> = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch', AUTO: null }
    for(const [field, key, fill] of [
      ['gridChildHorizontalAlign', 'justifySelf', 'width'],
      ['gridChildVerticalAlign', 'alignSelf', 'height'],
    ] as const) {
      if(override[field] === undefined) continue
      const value = override[field]
      if(value === 'STRETCH') sizing[fill] = 'fill'
      else if(value === 'AUTO') sizing[key] = null
      else {
        const mappedGridAlign = ownTableLookup(gridAlign, value)
        if(mappedGridAlign === undefined) warnings?.add(`FIG 实例覆盖 ${field} 暂不能执行，其余覆盖已保留`)
        else sizing[key] = mappedGridAlign
      }
      sized = true
    }
  }
  if(parentLayout && record.stackPositioning !== undefined) {
    if(record.stackPositioning === 'AUTO' || record.stackPositioning === 'ABSOLUTE') {
      sizing.absolute = record.stackPositioning === 'ABSOLUTE'
      sized = true
    } else warnings?.add('FIG 实例覆盖 stackPositioning 暂不能执行，其余覆盖已保留')
  }
  if(parentLayout && sizing.absolute !== true) {
    const grow = record.stackChildPrimaryGrow
    const selfAlign: Record<string, string> = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch' }
    const selfField = record.stackChildAlignSelf !== undefined ? 'stackChildAlignSelf' : 'stackCounterAlign'
    const selfValue = record[selfField]
    const self = typeof selfValue === 'string' && selfValue !== 'AUTO' ? ownTableLookup(selfAlign, selfValue) : undefined
    if(selfValue !== undefined && selfValue !== 'AUTO' && !self) {
      warnings?.add(`FIG 实例覆盖 ${selfField} 暂不能执行，其余覆盖已保留`)
    }
    if(typeof grow === 'number' && Number.isFinite(grow) && grow > 1) {
      warnings?.add(`FIG 实例覆盖 stackChildPrimaryGrow=${grow} 按等权填充处理`)
      sizing[parentMode === 'HORIZONTAL' ? 'width' : 'height'] = 'fill'
      if(self === 'stretch') sizing[parentMode === 'HORIZONTAL' ? 'height' : 'width'] = 'fill'
      if(self) sizing.alignSelf = self
      sized = true
    } else if(typeof grow === 'number' && grow !== 0 && grow !== 1) warnings?.add('FIG 实例覆盖 stackChildPrimaryGrow 暂不能执行，其余覆盖已保留')
    else if(grow === 1 || self) {
      if(grow === 1) sizing[parentMode === 'HORIZONTAL' ? 'width' : 'height'] = 'fill'
      if(self === 'stretch') sizing[parentMode === 'HORIZONTAL' ? 'height' : 'width'] = 'fill'
      if(self) sizing.alignSelf = self
      sized = true
    }
  }
  for(const [field, prefix] of [['minSize', 'min'], ['maxSize', 'max']] as const) {
    const value = record[field]?.value
    if(!value) continue
    const normalizeBound = (raw: unknown): number | undefined => {
      if (raw === undefined) return undefined
      if (prefix === 'max' && (raw === Infinity || raw === '+Infinity' || raw === 'Infinity')) return 1e7
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
      if (prefix === 'min' && raw >= 0 && raw <= 0.01 + 1e-6) return 0.01
      if (raw < 0.01 || raw > 1e7) return undefined
      return raw
    }
    const nx = normalizeBound(value.x)
    const ny = normalizeBound(value.y)
    if((value.x !== undefined && nx === undefined) || (value.y !== undefined && ny === undefined)) {
      warnings?.add(`FIG 实例覆盖 ${field} 暂不能执行，其余覆盖已保留`)
      continue
    }
    if(nx !== undefined) sizing[`${prefix}Width`] = nx
    if(ny !== undefined) sizing[`${prefix}Height`] = ny
    if(nx !== undefined || ny !== undefined) sized = true
  }
  if(sized) fields.sizing = sizing
  if(override.horizontalConstraint !== undefined || override.verticalConstraint !== undefined) {
    const anchors: Record<string, string> = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch', SCALE: 'scale' }
    const horizontal = record.horizontalConstraint === undefined ? 'start' : ownTableLookup(anchors, record.horizontalConstraint)
    const vertical = record.verticalConstraint === undefined ? 'start' : ownTableLookup(anchors, record.verticalConstraint)
    if(!horizontal || !vertical) warnings?.add('FIG 实例覆盖约束字段暂不能执行，其余覆盖已保留')
    else fields.constraints = { horizontal, vertical }
  }
}

const styleKeyIndexes = new WeakMap<Map<string, any>, Map<string, string>>()
function styleKeyIndex(records: Map<string, any>): Map<string, string> {
  let index = styleKeyIndexes.get(records)
  if (!index) {
    index = new Map()
    for (const [recId, rec] of records) {
      const recKey = rec?.key
      if (typeof recKey === 'string' && !index.has(recKey)) index.set(recKey, recId)
      const styleKey = rec?.sharedStyleMasterData?.styleKey
      if (typeof styleKey === 'string' && !index.has(styleKey)) index.set(styleKey, recId)
    }
    styleKeyIndexes.set(records, index)
  }
  return index
}

function applyStyles(fields: Record<string, unknown>, override: any, target: { styleRefs?: Record<string, string> } | undefined, source: any, records: Map<string, any>, ids: Map<string, string>, warnings?: { add(message: string): unknown }) {
  const refs = { ...(target?.styleRefs ?? {}) }
  let touched = false
  for(const [key, spec] of Object.entries(STYLE_FIELDS)) {
    if(override[key] === undefined) continue
    const raw = override[key]
    let id = guid(raw?.guid ?? raw)
    if(!id && typeof raw?.assetRef?.key === 'string' && raw.assetRef.key) {
      id = styleKeyIndex(records).get(raw.assetRef.key) ?? ''
    }
    if(NULL_STYLE.has(id)) { delete refs[spec.field]; touched = true; continue }
    const resolved = ids.get(id)
    if(resolved && spec.types.includes(records.get(id)?.styleType)) { refs[spec.field] = resolved; touched = true }
    else warnings?.add(`FIG 实例覆盖 ${key} 未能对应到已导入样式`)
  }
  if(touched) fields.styleRefs = refs
  void source
}

function variableCatalog(records: Map<string, any>) {
  const idByKey = new Map<string, string>()
  const kindById = new Map<string, string>()
  const collectionBySet = new Map<string, string>()
  const collectionModes = new Map<string, string[]>()
  const modeName = new Map<string, string>()
  for(const [id, record] of records) {
    if(record.type === 'VARIABLE_SET') {
      const parsed = figCollectionModes(record)
      const collection = typeof record.key === 'string' && record.key ? record.key : id
      for(const [modeId, name] of parsed.modeNames) modeName.set(modeId, name)
      collectionBySet.set(id, collection)
      if(typeof record.key === 'string' && record.key) collectionBySet.set(record.key, collection)
      collectionModes.set(collection, parsed.modes)
      continue
    }
    if(record.type !== 'VARIABLE') continue
    kindById.set(id, figVariableKind(record))
    idByKey.set(id, id)
    if(typeof record.key === 'string' && record.key) idByKey.set(record.key, id)
  }
  return { idByKey, kindById, collectionBySet, collectionModes, modeName }
}

function aliasId(value: any, variables: ReturnType<typeof variableCatalog>) {
  const alias = value?.alias ?? value?.variableAlias
  const key = alias?.assetRef?.key
  if(typeof key === 'string' && variables.idByKey.has(key)) return variables.idByKey.get(key)
  const id = guid(alias?.guid ?? alias)
  return id && id !== '0:0' && variables.kindById.has(id) ? id : undefined
}

function consumptionPaths(field: string, fields: Record<string, unknown>, target: { kind?: string; strokes?: unknown[]; layout?: unknown; textStyle?: unknown; sizing?: unknown; variableModes?: Record<string, string> } | undefined) {
  const direct = ownTableLookup(BINDING_FIELDS, field)
  if(direct) return [direct]
  const polygon = target?.kind === 'polygon' || target?.kind === 'star'
  if(field === 'CORNER_RADIUS') {
    if(!target) return []
    return polygon ? ['cornerRadius'] : ['radii.0', 'radii.1', 'radii.2', 'radii.3']
  }
  const corners: Record<string, string> = {
    RECTANGLE_TOP_LEFT_CORNER_RADIUS: 'radii.0',
    RECTANGLE_TOP_RIGHT_CORNER_RADIUS: 'radii.1',
    RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS: 'radii.2',
    RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS: 'radii.3',
  }
  const cornerPath = ownTableLookup(corners, field)
  if(cornerPath) return !target || polygon ? [] : [cornerPath]
  if(field === 'STROKE_WEIGHT') {
    const strokes = Array.isArray(fields.strokes) ? fields.strokes : target?.strokes
    const count = Math.min(Array.isArray(strokes) ? strokes.length : 0, 16)
    return count ? Array.from({ length: count }, (_, index) => `strokes.${index}.width`) : []
  }
  const borders: Record<string, string> = {
    BORDER_TOP_WEIGHT: 'strokeWeights.0',
    BORDER_RIGHT_WEIGHT: 'strokeWeights.1',
    BORDER_BOTTOM_WEIGHT: 'strokeWeights.2',
    BORDER_LEFT_WEIGHT: 'strokeWeights.3',
  }
  const borderPath = ownTableLookup(borders, field)
  if(borderPath) {
    const strokes = Array.isArray(fields.strokes) ? fields.strokes : target?.strokes
    const count = Array.isArray(strokes) ? strokes.length : 0
    return target && supportsIndividualStrokes(target as any) && count > 0 ? [borderPath] : []
  }
  const padding: Record<string, string> = {
    STACK_PADDING_TOP: 'layout.padding.0', STACK_PADDING_RIGHT: 'layout.padding.1',
    STACK_PADDING_BOTTOM: 'layout.padding.2', STACK_PADDING_LEFT: 'layout.padding.3',
  }
  const paddingPath = ownTableLookup(padding, field)
  if(paddingPath) return fields.layout || target?.layout ? [paddingPath] : []
  if(field === 'PARAGRAPH_SPACING' || field === 'PARAGRAPH_INDENT') {
    return fields.textStyle || target?.textStyle ? [field === 'PARAGRAPH_SPACING' ? 'textStyle.paragraphSpacing' : 'textStyle.paragraphIndent'] : []
  }
  const sizing: Record<string, string> = {
    MIN_WIDTH: 'sizing.minWidth', MAX_WIDTH: 'sizing.maxWidth', MIN_HEIGHT: 'sizing.minHeight', MAX_HEIGHT: 'sizing.maxHeight',
  }
  const sizingPath = ownTableLookup(sizing, field)
  if(sizingPath) return fields.sizing || target?.sizing ? [sizingPath] : []
  return undefined
}

function bindConsumption(entries: any[], prefix: string, fields: Record<string, unknown>, target: { kind?: string; strokes?: unknown[]; layout?: unknown; textStyle?: unknown; sizing?: unknown; variableModes?: Record<string, string> } | undefined, variables: ReturnType<typeof variableCatalog>, bindings: Record<string, string>, warnings?: { add(message: string): unknown }) {
  const ordered = [...entries].sort((left, right) => Number(left?.variableField !== 'CORNER_RADIUS') - Number(right?.variableField !== 'CORNER_RADIUS'))
  for(const entry of ordered) {
    if(figIsPropertyRef(entry?.variableData)) continue
    const field = figConsumptionFieldName(entry)
    if(!field || field === 'MISSING') {
      if(entry?.nodeField !== undefined) warnings?.add(`FIG 实例覆盖 ${prefix}.nodeField.${entry.nodeField} 暂不能执行，消费表已保留`)
      continue
    }
    if(field === 'VARIANT_PROPERTIES') {
      const pairs = figVariantBindingPairs(entry)
      if(!pairs.length) {
        warnings?.add(`FIG 实例覆盖 ${prefix}.${field} 暂不能执行，消费表已保留`)
        continue
      }
      for(const pair of pairs) {
        const path = `componentVariants.${pair.axis}`
        const bound = aliasId(pair.data?.value ?? pair.data, variables)
        if(!bound || !figBindingAccepts(path, variables.kindById.get(bound) || '')) {
          warnings?.add(`FIG 实例覆盖 ${prefix}.${field} 暂不能执行，消费表已保留`)
          continue
        }
        if(bindings[path]) continue
        bindings[path] = bound
      }
      continue
    }
    const paths = consumptionPaths(field, fields, target)
    const allowStringify = paths?.length === 1 && paths[0] === 'text'
    const bound = aliasId(unwrapFigConsumptionData(entry?.variableData, Boolean(allowStringify))?.value, variables)
    const replace = field.startsWith('RECTANGLE_') && field.endsWith('CORNER_RADIUS')
    if(!paths?.length || !bound || paths.some(path => !figBindingAccepts(path, variables.kindById.get(bound) || ''))) {
      warnings?.add(`FIG 实例覆盖 ${prefix}.${field} 暂不能执行，消费表已保留`)
      continue
    }
    for(const path of paths) {
      if(bindings[path] && !replace) continue
      bindings[path] = bound
    }
  }
}

function applyConsumption(fields: Record<string, unknown>, override: any, target: { kind?: string; strokes?: unknown[]; layout?: unknown; textStyle?: unknown; sizing?: unknown; variableModes?: Record<string, string> } | undefined, variables: ReturnType<typeof variableCatalog>, warnings?: { add(message: string): unknown }) {
  const kept: Record<string, unknown> = {}
  const bindings: Record<string, string> = {}
  for(const [key, prefix] of [['variableConsumptionMap', 'variableConsumptionMap'], ['parameterConsumptionMap', 'parameterConsumptionMap']] as const) {
    const map = override[key]
    if(!Array.isArray(map?.entries) || !map.entries.length) continue
    kept[key] = map
    bindConsumption(map.entries, prefix, fields, target, variables, bindings, warnings)
  }
  if(Object.keys(bindings).length) fields.bindings = bindings
  const templateModes = target?.variableModes
  const modeMap = override.variableModeBySetMap
  if(Array.isArray(modeMap?.entries) && modeMap.entries.length) {
    kept.variableModeBySetMap = modeMap
    const modes = { ...(templateModes || {}) }
    let failed = false
    for(const entry of modeMap.entries) {
      const set = entry?.variableSetID
      const key = typeof set?.assetRef?.key === 'string' ? set.assetRef.key : ''
      const collection = (key && variables.collectionBySet.get(key)) || variables.collectionBySet.get(figReferenceGuid(set))
      const name = variables.modeName.get(figReferenceGuid(entry?.variableModeID))
      if(collection && name && variables.collectionModes.get(collection)?.includes(name)) modes[collection] = name
      else failed = true
    }
    if(failed) warnings?.add('FIG 实例覆盖 variableModeBySetMap 暂不能完全执行，模式表已保留')
    const same = Object.keys(modes).length === Object.keys(templateModes || {}).length
      && Object.entries(modes).every(([key, value]) => templateModes?.[key] === value)
    if(Object.keys(modes).length && !same) fields.variableModes = modes
  }
  return kept
}

function scaleNetworkUniform(net: Network, factor: number): Network {
  return {
    ...net,
    vertices: net.vertices.map(v => ({ ...v, x: v.x * factor, y: v.y * factor })),
    edges: net.edges.map(e => ({
      ...e,
      ...(e.c1 ? { c1: { x: e.c1.x * factor, y: e.c1.y * factor } } : {}),
      ...(e.c2 ? { c2: { x: e.c2.x * factor, y: e.c2.y * factor } } : {}),
    })),
  }
}

function scaleCurvesUniform(curves: NonNullable<DesignNode['vectorGeometry']>['fill'], factor: number) {
  return curves.map(c => {
    if (c === 'close') return 'close' as const
    if ('move' in c) return { move: [c.move[0] * factor, c.move[1] * factor] as [number, number] }
    if ('line' in c) return { line: [c.line[0] * factor, c.line[1] * factor] as [number, number] }
    if ('quad' in c) return { quad: c.quad.map(v => v * factor) as [number, number, number, number] }
    return { cubic: c.cubic.map(v => v * factor) as [number, number, number, number, number, number] }
  })
}

function applyUniformScaleOverrides(doc: DesignDocument, componentId: string, factor: number, overrides: Record<string, Record<string, unknown>>) {
  const root = doc.nodes[componentId]
  if (!root) return
  const desc: string[] = []
  const stack = [...root.children]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    desc.push(id)
    const item = doc.nodes[id]
    if (item && !item.instance) stack.push(...item.children)
  }
  const clamp = (v: number, lo: number, hi: number) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo
  const targets: Array<{ path: string; tid: string; isRoot: boolean }> = [{ path: '$root', tid: componentId, isRoot: true }]
  for (const d of desc) {
    const item = doc.nodes[d]
    targets.push({ path: item?.componentKey || d, tid: d, isRoot: false })
  }
  let overrideCount = Object.keys(overrides).length
  for (const { path, tid, isRoot } of targets) {
    if (overrideCount >= 2048 && !overrides[path]) break
    const tpl = doc.nodes[tid]
    if (!tpl) continue
    const absent = !Object.hasOwn(overrides, path)
    const entry = overrides[path] ?? (overrides[path] = {})
    if (absent && path !== '__proto__' && Object.hasOwn(overrides, path)) overrideCount++
    if (!isRoot) {
      if (!Object.hasOwn(entry, 'width')) entry.width = clamp(tpl.width * factor, 0.01, 1e7)
      if (!Object.hasOwn(entry, 'height')) entry.height = clamp(tpl.height * factor, 0.01, 1e7)
      if (!Object.hasOwn(entry, 'transform')) {
        const t = [...tpl.transform] as DesignNode['transform']
        t[4] = clamp(t[4] * factor, -1e7, 1e7)
        t[5] = clamp(t[5] * factor, -1e7, 1e7)
        if (t[4] !== tpl.transform[4] || t[5] !== tpl.transform[5]) entry.transform = t
      }
    }
    if (tpl.kind === 'text') {
      if (!Object.hasOwn(entry, 'fontSize')) entry.fontSize = clamp(tpl.fontSize * factor, 1, 4096)
      if (!Object.hasOwn(entry, 'textStyle') && tpl.textStyle) {
        const s = { ...tpl.textStyle }
        s.letterSpacing = clamp(s.letterSpacing * factor, -1000, 1000)
        if (s.paragraphSpacing !== undefined) s.paragraphSpacing = clamp(s.paragraphSpacing * factor, 0, 10000)
        if (s.paragraphIndent !== undefined) s.paragraphIndent = clamp(s.paragraphIndent * factor, -10000, 10000)
        if (s.listSpacing !== undefined) s.listSpacing = clamp(s.listSpacing * factor, 0, 10000)
        if (s.lineHeightPixels !== undefined) s.lineHeightPixels = clamp(s.lineHeightPixels * factor, 0.1, 40960)
        entry.textStyle = s
      }
      if (!Object.hasOwn(entry, 'textRuns') && tpl.textRuns?.length) {
        entry.textRuns = tpl.textRuns.map(run => {
          const p = run.paragraph
          const paragraph = p ? (() => {
            const minimumLineHeight = clamp(p.minimumLineHeight * factor, 0, 10000)
            const maximumLineHeight = p.maximumLineHeight === 0 ? 0
              : clamp(p.maximumLineHeight * factor, minimumLineHeight, 10000)
            return {
              ...p, minimumLineHeight, maximumLineHeight,
              spacing: clamp(p.spacing * factor, 0, 10000),
              indent: clamp(p.indent * factor, -10000, 10000),
            }
          })() : undefined
          return {
            ...run,
            ...(run.fontSize !== undefined ? { fontSize: clamp(run.fontSize * factor, 1, 4096) } : {}),
            ...(run.letterSpacing !== undefined ? { letterSpacing: clamp(run.letterSpacing * factor, -1000, 1000) } : {}),
            ...(paragraph ? { paragraph } : {}),
          }
        })
      }
    }
    if (!Object.hasOwn(entry, 'radii') && tpl.radii.some(r => r > 0)) {
      entry.radii = tpl.radii.map(r => clamp(r * factor, 0, 1e5))
    }
    if (!Object.hasOwn(entry, 'cornerRadius') && (tpl.cornerRadius ?? 0) > 0) {
      entry.cornerRadius = clamp((tpl.cornerRadius ?? 0) * factor, 0, 1e5)
    }
    if (!Object.hasOwn(entry, 'strokes') && tpl.strokes.length) {
      entry.strokes = tpl.strokes.map(s => ({
        ...s,
        width: clamp(s.width * factor, 0, 10000),
        ...(s.dashOffset !== undefined ? { dashOffset: clamp(s.dashOffset * factor, -1e5, 1e5) } : {}),
        ...(s.dash ? { dash: s.dash.split(/\s+/).filter(Boolean).map(v => String(clamp(Number(v) * factor, 0, 1e5))).join(' ') } : {}),
      }))
    }
    if (!Object.hasOwn(entry, 'strokeWeights') && tpl.strokeWeights) {
      entry.strokeWeights = tpl.strokeWeights.map(w => clamp(w * factor, 0, 10000))
    }
    if (!Object.hasOwn(entry, 'layout') && tpl.layout) {
      entry.layout = {
        ...tpl.layout,
        gap: clamp(tpl.layout.gap * factor, -1e5, 1e5),
        lineGap: clamp(tpl.layout.lineGap * factor, -1e5, 1e5),
        padding: tpl.layout.padding.map(p => clamp(p * factor, 0, 1e5)),
      }
    }
    if (!Object.hasOwn(entry, 'sizing') && tpl.sizing) {
      const s = { ...tpl.sizing }
      let changed = false
      if (s.minWidth > 0.01) { s.minWidth = clamp(s.minWidth * factor, 0.01, 1e7); changed = true }
      if (s.minHeight > 0.01) { s.minHeight = clamp(s.minHeight * factor, 0.01, 1e7); changed = true }
      if (s.maxWidth < 1e7) { s.maxWidth = clamp(s.maxWidth * factor, s.minWidth, 1e7); changed = true }
      if (s.maxHeight < 1e7) { s.maxHeight = clamp(s.maxHeight * factor, s.minHeight, 1e7); changed = true }
      if (changed) entry.sizing = s
    }
    if (!Object.hasOwn(entry, 'effects') && tpl.effects.length) {
      entry.effects = tpl.effects.map(e => ({
        ...e,
        radius: clamp(e.radius * factor, 0, 1000),
        x: clamp(e.x * factor, -10000, 10000),
        y: clamp(e.y * factor, -10000, 10000),
        spread: clamp(e.spread * factor, -1000, 1000),
      }))
    }
    if (!Object.hasOwn(entry, 'network') && tpl.network) {
      entry.network = scaleNetworkUniform(tpl.network, factor)
    }
    if (!Object.hasOwn(entry, 'vectorGeometry') && tpl.vectorGeometry) {
      const vg = tpl.vectorGeometry
      entry.vectorGeometry = {
        ...vg,
        fill: scaleCurvesUniform(vg.fill, factor),
        ...(vg.stroke ? { stroke: scaleCurvesUniform(vg.stroke, factor) } : {}),
        ...(vg.cornerSource ? {
          cornerSource: {
            ...vg.cornerSource,
            network: scaleNetworkUniform(vg.cornerSource.network, factor),
            radii: vg.cornerSource.radii.map(r => r * factor),
          },
        } : {}),
      }
    }
  }
}
