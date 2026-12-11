import type { ComponentProperty, DesignDocument, Effect, Paint, Stroke } from './model'
import { container, defaultLayout, defaultSizing, defaultTextStyle, supportsIndividualStrokes, validNodeTransform } from './model'
import type { FigReceipts } from './import-fig-nodes'
import { figArcData, figBlendMode, figExportSettings, figLayoutGrids } from './import-fig-properties'
import { figBindingAccepts, figCollectionModes, figConsumptionFieldName, figIsPropertyRef, figReferenceGuid, figVariableKind, unwrapFigConsumptionData } from './import-fig-document'
import { applyFigTextLayout, figInstanceTextFace, figTextCase, importFigTextLists, parseFigFontStyle, type FigInstanceTextLayout } from './import-fig-text'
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
function overridePropertyValues(doc: DesignDocument, properties: Record<string, ComponentProperty>, assignments: any, ids: Map<string, string>, warnings?: { add(message: string): unknown }, variantDefIds?: Set<string>) {
  const values: Record<string, string | boolean> = {}
  if (!Array.isArray(assignments)) {
    warnings?.add('FIG 实例覆盖 componentPropAssignments 暂不能执行，其余覆盖已保留')
    return values
  }
  for (const assignment of assignments) {
    const key = guid(assignment?.defID)
    const property = properties[key]
    if (!property) { if (!variantDefIds?.has(key)) warnings?.add(`FIG 组件属性赋值 ${key} 缺少定义，已跳过`); continue }
    const value = assignmentLiteral(property.kind, assignment, ids)
    if (value === undefined || (property.kind === 'instance-swap' && !doc.nodes[String(value)]?.component)) {
      warnings?.add(`FIG 组件属性赋值 ${key} 暂不能执行，其余覆盖已保留`)
      continue
    }
    values[key] = value
  }
  return values
}
function overrideProperties(doc: DesignDocument, records: Map<string, any>, ids: Map<string, string>, reverse: Map<string, string>, component: { properties: Record<string, ComponentProperty> }, path: string, resolved: string[]) {
  if (path === '$root') return component.properties
  const targetId = resolved.at(-1)
  const record = targetId ? records.get(reverse.get(targetId) || '') : undefined
  if (record?.type !== 'INSTANCE') return
  const symbolId = ids.get(guid(record.symbolData?.symbolID))
  return symbolId ? doc.nodes[symbolId]?.component?.properties : undefined
}
/** Resolve after assembly so property references name actual template layers. */
const NULL_STYLE = new Set(['4294967295:4294967295', '0:0'])
const STROKE_INPUTS = ['strokeWeight','strokeAlign','strokeCap','strokeJoin','miterLimit','dashPattern','borderStrokeWeightsIndependent','borderTopWeight','borderRightWeight','borderBottomWeight','borderLeftWeight']
const LAYOUT_KEYS = ['stackMode','stackSpacing','stackCounterSpacing','stackHorizontalPadding','stackVerticalPadding','stackPaddingRight','stackPaddingBottom','stackPadding','stackWrap','stackPrimaryAlignItems','stackCounterAlignItems','stackPrimarySizing','stackCounterSizing','stackPositioning','stackChildPrimaryGrow','stackChildAlignSelf','minSize','maxSize','horizontalConstraint','verticalConstraint']
const FONT_KEYS = ['fontVariantCommonLigatures','fontVariantContextualLigatures','fontVariantDiscretionaryLigatures','fontVariantHistoricalLigatures','fontVariantOrdinal','fontVariantSlashedZero','fontVariantNumericFigure','fontVariantNumericSpacing','fontVariantNumericFraction','fontVariantCaps','fontVariantPosition','toggledOnOTFeatures','toggledOffOTFeatures','fontVariations']
const BINDING_FIELDS: Record<string, string> = {
  WIDTH: 'width', HEIGHT: 'height', OPACITY: 'opacity', VISIBLE: 'visible', TEXT_DATA: 'text', CHARACTERS: 'text',
  FONT_SIZE: 'fontSize', FONT_WEIGHT: 'textStyle.weight', STACK_SPACING: 'layout.gap', ITEM_SPACING: 'layout.gap',
  STACK_COUNTER_SPACING: 'layout.lineGap', LETTER_SPACING: 'textStyle.letterSpacing', LINE_HEIGHT: 'textStyle.lineHeight',
}
const STYLE_FIELDS: Record<string, { field: string; type: string }> = {
  styleIdForFill: { field: 'fills', type: 'FILL' },
  styleIdForStrokeFill: { field: 'strokes', type: 'STROKE' },
  styleIdForEffect: { field: 'effects', type: 'EFFECT' },
  styleIdForText: { field: 'textStyle', type: 'TEXT' },
}
const STROKE_INPUT_SET = new Set(STROKE_INPUTS)
const INLINE_OVERRIDE_SCALARS = new Set(['name', 'visible', 'opacity', 'fontSize', 'locked'])
const BENIGN_OVERRIDE_METADATA_KEYS = new Set([
  'overrideLevel', 'fontVersion', 'textUserLayoutVersion', 'textExplicitLayoutVersion',
  'textBidiVersion', 'detachOpticalSizeFromFontSize', 'autoRename', 'derivedTextData',
  'pluginRelaunchData', 'textDecorationSkipInk',
])
const OVERRIDE_SKIP_KEYS = new Set([
  'guidPath', 'overrideKey', 'styleID', 'guid', 'phase', 'parentIndex', 'type',
  'cornerRadius', 'cornerSmoothing', 'rectangleCornerRadiiIndependent', 'size', 'textData', 'effects', 'textTracking',
  'exportSettings', 'pluginData', 'derivedTextData', 'variableConsumptionMap',
  'parameterConsumptionMap', 'variableModeBySetMap', 'stackReverseZIndex',
  'styleIdForGrid', 'componentPropAssignments', 'textListData', 'hyperlink',
  'maxLines', 'hangingList',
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

function resolveOverridePath(addressesByComponent: Map<string, Map<string, string>>, records: Map<string, any>, ids: Map<string, string>, reverse: Map<string, string>, componentId: string, parts: string[]) {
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
    const nested = reverse.get(id)
    const next = ids.get(guid(records.get(nested || '')?.symbolData?.symbolID))
    if (!next) return
    component = next
  }
  return resolved
}

export function importFigComponents(doc: DesignDocument, records: Map<string,any>, ids: Map<string,string>, toPaint: (p:any, note?: (message: string) => void)=>Paint | undefined, strokesOf: (record:any, note?: (message: string) => void, supportsIndividual?: boolean)=>Stroke[], warnings?: { add(message: string): unknown }, receipts?: FigReceipts, effectsOf?: (record: any, note?: (message: string) => void) => Effect[]) {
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
  for (const r of records.values()) {
    for (const def of r.componentPropDefs || []) {
      if (!def || def.isDeleted) continue
      const defKey = guid(def.id)
      if (!defKey) continue
      if (def.type === 'VARIANT') variantDefIds.add(defKey)
      else if (def.type) allPropDefsById.set(defKey, def)
    }
  }
  for (const r of records.values()) {
    for (const def of r.componentPropDefs || []) {
      if (!def || def.isDeleted || def.type) continue
      const defKey = guid(def.id)
      const parentKey = guid(def.parentPropDefId)
      if (defKey && parentKey && variantDefIds.has(parentKey)) variantDefIds.add(defKey)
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
    if (!defs.length) continue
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
      const matched = getPropRefIndex().get(`${key}\0${field}`)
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
      if (!validTargets.length) {
        n.component.properties[key] = { name: propName, kind, targetKey: '', unbound: true, defaultValue }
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
    }
  }
  const variables = variableCatalog(records)
  for(const [sourceId,r] of records) {
    const n=doc.nodes[ids.get(sourceId)!]
    if (!n?.instance || r.type !== 'INSTANCE') continue
    const { componentId } = n.instance
    const component = componentId && doc.nodes[componentId]?.component
    if(!componentId || !component){
      warnings?.add('FIG 实例缺少嵌入的主组件，已按普通画板保留')
      continue
    }
    for(const assignment of r.componentPropAssignments||r.symbolData?.componentPropAssignments||[]) {
      const key=guid(assignment.defID),property=component.properties[key]
      if(!property){if(!variantDefIds.has(key))warnings?.add(`FIG 组件属性赋值 ${key} 缺少定义，已跳过`);continue}
      const value = assignmentLiteral(property.kind, assignment, ids)
      if (value === undefined || (property.kind === 'instance-swap' && !doc.nodes[String(value)]?.component)) {
        warnings?.add('FIG 组件属性缺少可执行的常量值；原文件未修改')
        continue
      }
      n.instance.propertyValues[key] = value
    }
    const retained: unknown[] = []
    for(const override of r.symbolData?.symbolOverrides||[]) {
      const sourcePath=override.guidPath?.guids || (override.overrideKey?[override.overrideKey]:[])
      const parts=sourcePath.map((g:any)=>guid(g)).filter(Boolean)
      const resolved: string[] | undefined = parts.length ? resolveOverridePath(addressesByComponent, records, ids, reverse, componentId, parts) : undefined
      const path = resolved?.join('/') || parts.map((part: string) => ids.get(part) || part).join('/') || '$root'
      const targetId = path === '$root' ? componentId : resolved ? resolved.at(-1)! : ''
      const target = doc.nodes[targetId]
      const sourceKey = targetId ? reverse.get(targetId) : undefined
      const source = sourceKey ? records.get(sourceKey) : undefined
      const fields:Record<string,unknown>={}
      const hasOverrideStrokePaints = Array.isArray(override.strokePaints)
      for(const [key,value] of Object.entries(override)) {
        if(hasOverrideStrokePaints && STROKE_INPUT_SET.has(key)) continue
        if(OVERRIDE_SKIP_KEYS.has(key)) continue
        if(INLINE_OVERRIDE_SCALARS.has(key)) fields[key]=value
        else if(key==='blendMode') {
          const blend = figBlendMode(value)
          if (blend) fields.blend = blend
          else warnings?.add(`FIG 实例覆盖 blendMode=${String(value)} 暂不能执行，其余覆盖已保留`)
        }
        else if(key==='frameMaskDisabled' && typeof value==='boolean') {
          fields.clip = !value
        }
        else if(key==='arcData') {
          const arc = figArcData(value)
          if (arc) fields.arc = arc
          else warnings?.add('FIG 实例覆盖 arcData 暂不能执行，其余覆盖已保留')
        }
        else if(key==='scrollBehavior' && typeof value==='string') {
          if (value === 'FIXED_WHEN_CHILD_OF_SCROLLING_FRAME' || value === 'FIXED_WHEN_SCROLLING') fields.fixedToViewport = true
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
        else if(key==='textData') fields.text=(value as any)?.characters??''
        else if(key==='fillPaints') {
          if (!resolved) {
            warnings?.add('FIG 实例覆盖目标已不存在，已跳过其填充覆盖')
            continue
          }
          let missingOverrideImage = false
          const mappedFills = (value as any[]).flatMap(p => {
            try {
              const mapped = toPaint(p)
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
        else warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
      }
      if(override.pluginData !== undefined) warnings?.add('FIG 实例覆盖 pluginData 暂不能执行，其余覆盖已保留')
      if(override.componentPropAssignments !== undefined) {
        const props = resolved ? overrideProperties(doc, records, ids, reverse, component, path, resolved) : undefined
        if(!props) warnings?.add('FIG 实例覆盖 componentPropAssignments 暂不能执行，其余覆盖已保留')
        else {
          const values = overridePropertyValues(doc, props, override.componentPropAssignments, ids, warnings, variantDefIds)
          if(Object.keys(values).length) fields.propertyValues = { ...(fields.propertyValues as Record<string, string | boolean> | undefined), ...values }
        }
      }
      if(override.styleIdForGrid !== undefined) warnings?.add('FIG 实例覆盖 styleIdForGrid 暂不能执行，其余覆盖已保留')
      applySize(fields, override, warnings)
      applyCorners(fields, override, target, warnings)
      applyExport(fields, override, warnings)
      applyText(fields, override, target, warnings)
      applyEffects(fields, override, effectsOf, warnings)
      applyLayout(fields, override, target, source, records, warnings)
      applyStyles(fields, override, target, source, records, ids, warnings)
      if(Array.isArray(override.strokePaints)) {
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
      n.instance.overrides[path] = { ...(n.instance.overrides[path] || {}), ...fields }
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
  const align = override.strokeAlign === 'INSIDE' ? 'inside' : override.strokeAlign === 'OUTSIDE' ? 'outside' : override.strokeAlign === undefined || override.strokeAlign === 'CENTER' ? 'center' : undefined
  if(override.strokeAlign !== undefined && !align) warnings?.add('FIG 实例覆盖 strokeAlign 暂不能执行，其余覆盖已保留')
  const weight = finite(override.strokeWeight, 0, 10000) ? override.strokeWeight : undefined
  if(override.strokeWeight !== undefined && weight === undefined) warnings?.add('FIG 实例覆盖 strokeWeight 暂不能执行，其余覆盖已保留')
  const miterLimit = override.miterLimit === undefined ? undefined : (typeof override.miterLimit === 'number' && Number.isFinite(override.miterLimit) && override.miterLimit >= 1 && override.miterLimit <= 1000 ? override.miterLimit : null)
  if (miterLimit === null) warnings?.add(`FIG 实例覆盖 miterLimit=${JSON.stringify(override.miterLimit)} 暂不能执行，其余覆盖已保留`)
  const changedStrokeScalar = weight !== undefined || override.strokeAlign !== undefined || miterLimit !== undefined
  if (changedStrokeScalar || override.borderStrokeWeightsIndependent === true) {
    fields.strokes = strokes.map(stroke => ({
      ...stroke,
      ...(weight !== undefined ? { width: weight } : {}),
      ...(align ? { align } : {}),
      ...(typeof miterLimit === 'number' ? miterLimit === 4 ? { miterLimit: undefined } : { miterLimit } : {}),
    }))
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

function styleWeight(style: string) {
  return parseFigFontStyle(style).weight
}

function applyText(fields: Record<string, unknown>, override: any, target: { text?: string; textStyle?: ReturnType<typeof defaultTextStyle>; fontSize?: number; textRuns?: import('./model').TextRun[] } | undefined, warnings?: { add(message: string): unknown }) {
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
      const weight = styleWeight(override.fontName.style)
      if(weight !== undefined) { style.weight = weight; changed = true }
      else warnings?.add('FIG 实例覆盖 fontName.style 暂不能执行，其余覆盖已保留')
    }
    if(typeof override.fontName.family === 'string' && override.fontName.family) {
      warnings?.add(`FIG 实例覆盖 fontName.family=${override.fontName.family} 暂不能执行，其余覆盖已保留`)
    }
  }
  if(override.textAlignHorizontal !== undefined) {
    const align = { LEFT: 'start', CENTER: 'center', RIGHT: 'end', JUSTIFIED: 'justify' } as Record<string, string>
    if(align[override.textAlignHorizontal]) { style.align = align[override.textAlignHorizontal] as typeof style.align; changed = true }
    else warnings?.add('FIG 实例覆盖 textAlignHorizontal 暂不能执行，其余覆盖已保留')
  }
  if(override.textAlignVertical !== undefined) {
    const align = { TOP: 'top', CENTER: 'center', BOTTOM: 'bottom' } as Record<string, string>
    if(align[override.textAlignVertical]) { style.verticalAlign = align[override.textAlignVertical] as typeof style.verticalAlign; changed = true }
    else warnings?.add('FIG 实例覆盖 textAlignVertical 暂不能执行，其余覆盖已保留')
  }
  if(override.textAutoResize !== undefined) {
    if(override.textAutoResize === 'WIDTH_AND_HEIGHT') { style.wrap = false; changed = true }
    else if(override.textAutoResize === 'HEIGHT' || override.textAutoResize === 'NONE' || override.textAutoResize === 'TRUNCATE') { style.wrap = true; changed = true }
    else warnings?.add('FIG 实例覆盖 textAutoResize 暂不能执行，其余覆盖已保留')
  }
  if (override.textWrapStyle !== undefined || override.textTruncation !== undefined) {
    const before = `${style.wrapStyle ?? ''}\0${style.truncation ?? ''}`
    applyFigTextLayout(style, override, warnings)
    if (`${style.wrapStyle ?? ''}\0${style.truncation ?? ''}` !== before) changed = true
  }
  if(applyOpenType(style, override, warnings)) changed = true
  const text = typeof fields.text === 'string' ? fields.text : (target?.text ?? '')
  const runs = Array.isArray(fields.textRuns)
    ? fields.textRuns as import('./model').TextRun[]
    : typeof fields.text === 'string' ? undefined : target?.textRuns?.map((run: import('./model').TextRun) => ({ ...run }))
  const probe = { text, textStyle: style, textRuns: runs }
  const beforeList = `${style.list ?? ''}:${style.listLevel ?? ''}:${style.maxLines ?? ''}`
  const beforeRuns = JSON.stringify(runs ?? null)
  importFigTextLists(probe, override, warnings)
  if (`${style.list ?? ''}:${style.listLevel ?? ''}:${style.maxLines ?? ''}` !== beforeList) changed = true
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
    if(!Object.hasOwn(selected, override[key])) { warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`); return }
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
    const tags = selected[override.fontVariantCaps]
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
    const horizontal = distance(record, 'stackHorizontalPadding')
    const vertical = distance(record, 'stackVerticalPadding')
    const gap = distance(record, 'stackSpacing')
    const right = distance(record, 'stackPaddingRight', horizontal)
    const bottom = distance(record, 'stackPaddingBottom', vertical)
    if([horizontal, vertical, gap, right, bottom].some(value => value === undefined)) {
      for(const key of present) warnings?.add(`FIG 实例覆盖 ${key} 暂不能执行，其余覆盖已保留`)
      return
    }
    const justify = { MIN: 'start', CENTER: 'unsafe-center', MAX: 'unsafe-end', SPACE_BETWEEN: 'space-between', SPACE_EVENLY: 'space-evenly', SPACE_AROUND: 'space-around' } as Record<string, string>
    const counterAlign = { MIN: 'start', CENTER: 'unsafe-center', MAX: 'unsafe-end', ...(mode === 'horizontal' ? { BASELINE: 'baseline' } : {}) } as Record<string, string>
    const layout = {
      ...defaultLayout(),
      ...(target.layout ?? {}),
      mode,
      gap,
      lineGap: distance(record, 'stackCounterSpacing', gap ?? 0) ?? gap,
      padding: [vertical, right, bottom, horizontal],
      wrap: record.stackWrap === 'WRAP',
      justify: justify[record.stackPrimaryAlignItems] ?? 'start',
      align: counterAlign[record.stackCounterAlignItems] ?? 'start',
    }
    if(record.stackPrimaryAlignItems !== undefined && !justify[record.stackPrimaryAlignItems]) warnings?.add('FIG 实例覆盖 stackPrimaryAlignItems 暂不能执行，其余覆盖已保留')
    if(record.stackCounterAlignItems !== undefined && !counterAlign[record.stackCounterAlignItems]) warnings?.add('FIG 实例覆盖 stackCounterAlignItems 暂不能执行，其余覆盖已保留')
    if(record.stackWrap !== undefined && record.stackWrap !== 'WRAP' && record.stackWrap !== 'NO_WRAP') warnings?.add('FIG 实例覆盖 stackWrap 暂不能执行，其余覆盖已保留')
    fields.layout = layout
    const sizing = { ...(target.sizing ?? defaultSizing()) }
    const primary = record.stackPrimarySizing === 'FIXED' ? 'fixed' : record.stackPrimarySizing === 'RESIZE_TO_FIT' || record.stackPrimarySizing === 'RESIZE_TO_FIT_WITH_IMPLICIT_SIZE' || record.stackPrimarySizing === undefined ? 'hug' : undefined
    const counter = record.stackCounterSizing === 'RESIZE_TO_FIT' || record.stackCounterSizing === 'RESIZE_TO_FIT_WITH_IMPLICIT_SIZE' ? 'hug' : record.stackCounterSizing === 'FIXED' || record.stackCounterSizing === undefined ? 'fixed' : undefined
    if(!primary || !counter) { warnings?.add('FIG 实例覆盖自动布局尺寸暂不能执行，其余覆盖已保留'); return }
    sizing.width = mode === 'horizontal' ? primary : counter
    sizing.height = mode === 'horizontal' ? counter : primary
    fields.sizing = sizing
  }
  const parent = records.get(guid(source.parentIndex?.guid))
  const parentMode = parent?.stackMode
  const parentLayout = parentMode === 'HORIZONTAL' || parentMode === 'VERTICAL'
  const sizing = { ...((fields.sizing as object | undefined) ?? target.sizing ?? defaultSizing()) } as Record<string, unknown>
  let sized = fields.sizing !== undefined
  if(parentLayout && record.stackPositioning !== undefined) {
    if(record.stackPositioning === 'AUTO' || record.stackPositioning === 'ABSOLUTE') {
      sizing.absolute = record.stackPositioning === 'ABSOLUTE'
      sized = true
    } else warnings?.add('FIG 实例覆盖 stackPositioning 暂不能执行，其余覆盖已保留')
  }
  if(parentLayout && sizing.absolute !== true) {
    const grow = record.stackChildPrimaryGrow
    const selfAlign = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch' } as Record<string, string>
    if(record.stackChildAlignSelf !== undefined && record.stackChildAlignSelf !== 'AUTO' && !selfAlign[record.stackChildAlignSelf]) {
      warnings?.add('FIG 实例覆盖 stackChildAlignSelf 暂不能执行，其余覆盖已保留')
    }
    if(typeof grow === 'number' && grow !== 0 && grow !== 1) warnings?.add('FIG 实例覆盖 stackChildPrimaryGrow 暂不能执行，其余覆盖已保留')
    else if(grow === 1 || selfAlign[record.stackChildAlignSelf]) {
      if(grow === 1) sizing[parentMode === 'HORIZONTAL' ? 'width' : 'height'] = 'fill'
      if(selfAlign[record.stackChildAlignSelf] === 'stretch') sizing[parentMode === 'HORIZONTAL' ? 'height' : 'width'] = 'fill'
      if(selfAlign[record.stackChildAlignSelf]) sizing.alignSelf = selfAlign[record.stackChildAlignSelf]
      sized = true
    }
  }
  for(const [field, prefix] of [['minSize', 'min'], ['maxSize', 'max']] as const) {
    const value = record[field]?.value
    if(!value) continue
    if(![value.x, value.y].every((item: unknown) => typeof item === 'number' && Number.isFinite(item) && item >= 0.01 && item <= 1e7)) {
      warnings?.add(`FIG 实例覆盖 ${field} 暂不能执行，其余覆盖已保留`)
      continue
    }
    sizing[`${prefix}Width`] = value.x
    sizing[`${prefix}Height`] = value.y
    sized = true
  }
  if(sized) fields.sizing = sizing
  if(override.horizontalConstraint !== undefined || override.verticalConstraint !== undefined) {
    const anchors: Record<string, string> = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch', SCALE: 'scale' }
    const horizontal = anchors[record.horizontalConstraint] ?? (record.horizontalConstraint === undefined ? 'start' : undefined)
    const vertical = anchors[record.verticalConstraint] ?? (record.verticalConstraint === undefined ? 'start' : undefined)
    if(!horizontal || !vertical) warnings?.add('FIG 实例覆盖约束字段暂不能执行，其余覆盖已保留')
    else fields.constraints = { horizontal, vertical }
  }
}

function applyStyles(fields: Record<string, unknown>, override: any, target: { styleRefs?: Record<string, string> } | undefined, source: any, records: Map<string, any>, ids: Map<string, string>, warnings?: { add(message: string): unknown }) {
  const refs = { ...(target?.styleRefs ?? {}) }
  let touched = false
  for(const [key, spec] of Object.entries(STYLE_FIELDS)) {
    if(override[key] === undefined) continue
    const id = guid(override[key]?.guid ?? override[key])
    if(NULL_STYLE.has(id)) { delete refs[spec.field]; touched = true; continue }
    const resolved = ids.get(id)
    if(resolved && records.get(id)?.styleType === spec.type) { refs[spec.field] = resolved; touched = true }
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
  const direct = BINDING_FIELDS[field]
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
  if(corners[field]) return !target || polygon ? [] : [corners[field]]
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
  if(borders[field]) {
    const strokes = Array.isArray(fields.strokes) ? fields.strokes : target?.strokes
    const count = Array.isArray(strokes) ? strokes.length : 0
    return target && supportsIndividualStrokes(target as any) && count > 0 ? [borders[field]] : []
  }
  const padding: Record<string, string> = {
    STACK_PADDING_TOP: 'layout.padding.0', STACK_PADDING_RIGHT: 'layout.padding.1',
    STACK_PADDING_BOTTOM: 'layout.padding.2', STACK_PADDING_LEFT: 'layout.padding.3',
  }
  if(padding[field]) return fields.layout || target?.layout ? [padding[field]] : []
  if(field === 'PARAGRAPH_SPACING' || field === 'PARAGRAPH_INDENT') {
    return fields.textStyle || target?.textStyle ? [field === 'PARAGRAPH_SPACING' ? 'textStyle.paragraphSpacing' : 'textStyle.paragraphIndent'] : []
  }
  const sizing: Record<string, string> = {
    MIN_WIDTH: 'sizing.minWidth', MAX_WIDTH: 'sizing.maxWidth', MIN_HEIGHT: 'sizing.minHeight', MAX_HEIGHT: 'sizing.maxHeight',
  }
  if(sizing[field]) return fields.sizing || target?.sizing ? [sizing[field]] : []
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
