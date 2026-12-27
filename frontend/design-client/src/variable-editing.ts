import { resourceLimits } from './resource-budget'
import { allActions, expressionVariables } from './prototype-logic'
/** Authored variable edits. Call inside Editor.change for validation, undo and persistence. */
import { validColor } from './color'
import { syncSketchSwatchTables } from './sketch-swatch'
import { cloneValue } from './draft'
import { emptySystem, effectiveVariableModesForNode, hasAliasCycleWithOverrides, isMotionVariable, isSketchLayoutReceiptBinding, MOTION_VARIABLE_SCHEMA, variableValue, type DesignSystem, type VariableValue } from './design-system'
import { allParents } from './geometry'
import { COMPONENT_PROPERTY_BINDING_PREFIX } from './component-property-variables'
import { uid, type DesignDocument, type DesignNode } from './model'
import { isPrototypeEasing, normalizedOverrideInteractions, type Interaction, type PrototypeAction } from './prototype'
import { remapInstanceOverrideExtendedKeys, remapPrototypeExtendedKeys } from './prototype-key-bindings'
import { utf8ByteLength } from './shared/encoding'
import { VARIANT_BINDING_PREFIX, variantBindingAxis } from './variant-binding-paths'

export type Variable = DesignSystem['variables'][string]
export type VariableKind = Variable['kind']
export const variableKinds: VariableKind[] = ['color', 'number', 'boolean', 'string', 'timing', 'easing']
// Only scopes with at least one executable binding path are offered. Effect
// and font-family scopes exist in imported FIG files but have no editable
// consumer yet, so exposing them would create permanently unusable variables.
export const colorVariableScopes = ['ALL_FILLS', 'FRAME_FILL', 'SHAPE_FILL', 'TEXT_FILL', 'STROKE_COLOR', 'EFFECT_COLOR'] as const
export const numberVariableScopes = ['TEXT_CONTENT', 'CORNER_RADIUS', 'WIDTH_HEIGHT', 'GAP', 'STROKE_FLOAT', 'EFFECT_FLOAT', 'OPACITY', 'COLOR_OPACITY', 'FONT_WEIGHT', 'FONT_SIZE', 'LINE_HEIGHT', 'LETTER_SPACING', 'PARAGRAPH_SPACING', 'PARAGRAPH_INDENT'] as const
export const stringVariableScopes = ['TEXT_CONTENT', 'FONT_FAMILY', 'FONT_STYLE'] as const
export function scopesForKind(kind: VariableKind): readonly string[] {
  if (kind === 'color') return colorVariableScopes
  if (kind === 'number') return numberVariableScopes
  if (kind === 'string') return stringVariableScopes
  return []
}
const fillColorScopes = ['ALL_FILLS', 'FRAME_FILL', 'SHAPE_FILL', 'TEXT_FILL']
function fillScopesForNodeKind(nodeKind?: DesignNode['kind']): readonly string[] {
  if (!nodeKind) return fillColorScopes
  if (nodeKind === 'frame' || nodeKind === 'section' || nodeKind === 'group') return ['ALL_FILLS', 'FRAME_FILL']
  if (nodeKind === 'text') return ['ALL_FILLS', 'TEXT_FILL']
  return ['ALL_FILLS', 'SHAPE_FILL']
}
const CANONICAL_INDEX_RE = /^(?:0|[1-9]\d*)$/
function inIndexLimit(raw: string, limit: number): boolean {
  return CANONICAL_INDEX_RE.test(raw) && Number(raw) < limit
}
function indexedPathMatches(path: string, regex: RegExp, limit: number): boolean {
  const match = regex.exec(path)
  return !!match && inIndexLimit(match[1], limit)
}
function stopPathMatches(path: string, regex: RegExp, layerLimit: number): boolean {
  const match = regex.exec(path)
  return !!match && inIndexLimit(match[1], layerLimit) && inIndexLimit(match[2], resourceLimits().maxGradientStops)
}
const FILL_COLOR_RE = /^fills\.(\d+)\.color$/
const FILL_OPACITY_RE = /^fills\.(\d+)\.opacity$/
const FILL_STOP_COLOR_RE = /^fills\.(\d+)\.stops\.(\d+)\.color$/
const STROKE_COLOR_RE = /^strokes\.(\d+)\.paint\.color$/
const STROKE_STOP_COLOR_RE = /^strokes\.(\d+)\.paint\.stops\.(\d+)\.color$/
const STROKE_OPACITY_RE = /^strokes\.(\d+)\.paint\.opacity$/
const STROKE_WIDTH_RE = /^strokes\.(\d+)\.width$/
const EFFECT_COLOR_RE = /^effects\.(\d+)\.color$/
const EFFECT_GLASS_TINT_RE = /^effects\.(\d+)\.glass\.tintColor$/
const EFFECT_FLOAT_RE = /^effects\.(\d+)\.(?:radius|x|y|spread|amount|opacity)$/
const EFFECT_GLASS_FLOAT_RE = /^effects\.(\d+)\.glass\.(?:depth|splay|refraction|dispersion|lightAngle|lightIntensity)$/
const EFFECT_NOISE_FLOAT_RE = /^effects\.(\d+)\.noise\.(?:density|noiseSize)$/
const EFFECT_TEXTURE_FLOAT_RE = /^effects\.(\d+)\.texture\.noiseSize$/
const LAYOUT_GRID_COLOR_RE = /^layoutGrids\.(\d+)\.color$/
const LAYOUT_GRID_FLOAT_RE = /^layoutGrids\.(\d+)\.(?:count|sectionSize|gutterSize|offset)$/
const TEXT_RUN_COLOR_RE = /^textRuns\.(?:[0-9]|[1-5][0-9]|6[0-3])\.color$/
const COMPONENT_OVERRIDE_RE = /^componentOverrides\.[^\u0000-\u001f\u007f.]{1,128}$/
const isFillColorPath = (path: string) => indexedPathMatches(path, FILL_COLOR_RE, resourceLimits().maxFillsPerLayer)
const isFillOpacityPath = (path: string) => indexedPathMatches(path, FILL_OPACITY_RE, resourceLimits().maxFillsPerLayer)
const isFillStopColorPath = (path: string) => stopPathMatches(path, FILL_STOP_COLOR_RE, resourceLimits().maxFillsPerLayer)
const isStrokeColorPath = (path: string) => indexedPathMatches(path, STROKE_COLOR_RE, resourceLimits().maxStrokesPerLayer)
const isStrokeStopColorPath = (path: string) => stopPathMatches(path, STROKE_STOP_COLOR_RE, resourceLimits().maxStrokesPerLayer)
const isStrokeOpacityPath = (path: string) => indexedPathMatches(path, STROKE_OPACITY_RE, resourceLimits().maxStrokesPerLayer)
const isStrokeWidthPath = (path: string) => indexedPathMatches(path, STROKE_WIDTH_RE, resourceLimits().maxStrokesPerLayer)
const isEffectColorPath = (path: string) => indexedPathMatches(path, EFFECT_COLOR_RE, resourceLimits().maxEffectsPerLayer)
const isEffectGlassTintPath = (path: string) => indexedPathMatches(path, EFFECT_GLASS_TINT_RE, resourceLimits().maxEffectsPerLayer)
const isLayoutGridColorPath = (path: string) => indexedPathMatches(path, LAYOUT_GRID_COLOR_RE, Math.max(32, resourceLimits().maxLayoutGrids))
const isLayoutGridFloatPath = (path: string) => indexedPathMatches(path, LAYOUT_GRID_FLOAT_RE, Math.max(32, resourceLimits().maxLayoutGrids))
function numericEffectPath(path: string) {
  const limit = resourceLimits().maxEffectsPerLayer
  return indexedPathMatches(path, EFFECT_FLOAT_RE, limit) ||
    indexedPathMatches(path, EFFECT_GLASS_FLOAT_RE, limit) ||
    indexedPathMatches(path, EFFECT_NOISE_FLOAT_RE, limit) ||
    indexedPathMatches(path, EFFECT_TEXTURE_FLOAT_RE, limit)
}
export function bindingScopeNames(path: string, nodeKind?: DesignNode['kind']): readonly string[] | undefined {
  if (isFillColorPath(path) || isFillStopColorPath(path) || TEXT_RUN_COLOR_RE.test(path)) return fillScopesForNodeKind(nodeKind)
  if (isStrokeColorPath(path) || isStrokeStopColorPath(path)) return ['STROKE_COLOR']
  if (isEffectColorPath(path) || isEffectGlassTintPath(path) || isLayoutGridColorPath(path)) return ['EFFECT_COLOR']
  if (numericEffectPath(path) || isLayoutGridFloatPath(path)) return ['EFFECT_FLOAT']
  if (isStrokeWidthPath(path) || /^strokeWeights\.[0-3]$/.test(path)) return ['STROKE_FLOAT']
  if (isFillOpacityPath(path) || isStrokeOpacityPath(path)) return ['COLOR_OPACITY']
  if (path === 'width' || path === 'height' || path.startsWith('sizing.')) return ['WIDTH_HEIGHT']
  if (path === 'opacity') return ['OPACITY']
  if (path === 'text' || COMPONENT_OVERRIDE_RE.test(path)) return ['TEXT_CONTENT']
  if (path === 'textStyle.fontId') return ['FONT_FAMILY', 'FONT_STYLE']
  if (path === 'fontSize') return ['FONT_SIZE']
  if (path === 'layout.gap' || path === 'layout.lineGap' || /^layout\.padding\.[0-3]$/.test(path)) return ['GAP']
  if (path === 'textStyle.weight') return ['FONT_WEIGHT']
  if (path === 'textStyle.lineHeight') return ['LINE_HEIGHT']
  if (path === 'textStyle.letterSpacing') return ['LETTER_SPACING']
  if (path === 'textStyle.paragraphSpacing') return ['PARAGRAPH_SPACING']
  if (path === 'textStyle.paragraphIndent') return ['PARAGRAPH_INDENT']
  if (path === 'cornerRadius' || /^radii\.[0-3]$/.test(path)) return ['CORNER_RADIUS']
}
export function bindingAccepts(path: string, kind: string) {
  return supportedBindingKinds(path)?.some(candidate => candidate === kind) ?? false
}
/** The fill scope a concrete layer can actually consume. Frames and sections
 * use Frame fill; text uses Text fill; every shape uses Shape fill. */
function fillScopeForKind(kind: DesignNode['kind']) {
  return kind === 'text' ? 'TEXT_FILL' : kind === 'frame' || kind === 'section' || kind === 'group' ? 'FRAME_FILL' : 'SHAPE_FILL'
}
function layerAcceptsPath(kind: DesignNode['kind'], path: string) {
  if (path === 'text' || path === 'fontSize' || path.startsWith('textStyle.') || TEXT_RUN_COLOR_RE.test(path)) return kind === 'text'
  if (path === 'layout.gap' || path === 'layout.lineGap' || path.startsWith('layout.padding.'))
    return kind === 'frame' || kind === 'group' || kind === 'section'
  return true
}
/** Scopes filter picker candidates. An existing binding still resolves. When a
 * target layer kind is known, fill scopes and text/layout-only paths are also
 * checked against that layer instead of being offered on every node (#2622). */
export function variableVisibleForBinding(variable: { kind: string; scopes?: string[] }, path: string, nodeKind?: DesignNode['kind']) {
  if (!bindingAccepts(path, variable.kind)) return false
  if (path.startsWith(VARIANT_BINDING_PREFIX)) {
    return variable.scopes === undefined || variable.scopes.length > 0
  }
  if (nodeKind !== undefined && !layerAcceptsPath(nodeKind, path)) return false
  if (variable.scopes === undefined || variable.scopes.includes('ALL_SCOPES')) return true
  if (variable.kind === 'boolean') return variable.scopes.length > 0
  const needed = bindingScopeNames(path, nodeKind)
  if (!needed) return false
  if (isFillColorPath(path) || isFillStopColorPath(path)) {
    // Without a concrete layer only a truly universal fill scope is safe.
    if (nodeKind === undefined) return variable.scopes.includes('ALL_FILLS')
    const layerScope = fillScopeForKind(nodeKind)
    return variable.scopes.some(scope => scope === 'ALL_FILLS' || scope === layerScope)
  }
  return variable.scopes.some(scope => needed.includes(scope))
}
export const VARIABLE_PAGE_SIZE = 40
export const MODE_PAGE_SIZE = 3
const unsafe = new Set(['__proto__', 'constructor', 'prototype'])
export function validVariableName(value: string) {
  return !!value.trim() && utf8ByteLength(value) <= 512 &&
    !unsafe.has(value) && !/[\u0000-\u001f\u007f]/.test(value)
}
function name(value: string) {
  const next = value.trim()
  if (!validVariableName(next)) throw new Error('名称不能为空、包含控制字符或超过 512 字节')
  return next
}
function collection(doc: DesignDocument, id: string) {
  const s = doc.designSystem
  if (!s || !Object.hasOwn(s.collections, id)) throw new Error('变量集合不存在')
  return s.collections[id]
}
function variable(doc: DesignDocument, id: string) {
  const s = doc.designSystem
  if (!s || !Object.hasOwn(s.variables, id)) throw new Error('变量不存在')
  return s.variables[id]
}
function refs(n: DesignNode, locale: 'zh-CN' | 'en' = 'zh-CN') {
  return locale === 'en'
    ? [
        { label: `Layer “${n.name}”`, value: n },
        ...Object.entries(n.instance?.overrides || {}).map(([key, value]) => ({ label: `Instance “${n.name}” override ${key}`, value })),
      ] as { label: string; value: { bindings?: Record<string, string>; variableModes?: Record<string, string> } }[]
    : [
        { label: `图层「${n.name}」`, value: n },
        ...Object.entries(n.instance?.overrides || {}).map(([key, value]) => ({ label: `实例「${n.name}」覆盖 ${key}`, value })),
      ] as { label: string; value: { bindings?: Record<string, string>; variableModes?: Record<string, string> } }[]
}
const prototypeActionLabels = {
  en: (owner: string, ei: number, ai: number) => `${owner} interaction ${ei + 1} / action ${ai + 1}`,
  'zh-CN': (owner: string, ei: number, ai: number) => `${owner}交互 ${ei + 1} / 动作 ${ai + 1}`,
} as const
const prototypeConditionLabels = {
  en: (owner: string, ei: number) => `${owner} interaction ${ei + 1} condition`,
  'zh-CN': (owner: string, ei: number) => `${owner}交互 ${ei + 1} 条件`,
} as const
const prototypeOwnerLabels = {
  en: {
    node: (name: string) => `Prototype “${name}”`,
    override: (name: string, key: string) => `Instance “${name}” override ${key}`,
  },
  'zh-CN': {
    node: (name: string) => `原型「${name}」`,
    override: (name: string, key: string) => `实例「${name}」覆盖 ${key} `,
  },
} as const
function prototypeInteractionGroups(doc: DesignDocument, locale: 'zh-CN' | 'en' = 'zh-CN') {
  const groups: Array<{ owner: string; events: Interaction[] }> = []
  for (const [id, events] of Object.entries(doc.prototype?.interactions || {})) {
    groups.push({ owner: prototypeOwnerLabels[locale].node(doc.nodes[id]?.name || id), events })
  }
  for (const n of Object.values(doc.nodes)) {
    if (!n.instance?.overrides) continue
    for (const [key, fields] of Object.entries(n.instance.overrides)) {
      const events = normalizedOverrideInteractions(fields)
      if (!events?.length) continue
      groups.push({ owner: prototypeOwnerLabels[locale].override(n.name || n.id, key), events })
    }
  }
  return groups
}
function actions(doc: DesignDocument, locale: 'zh-CN' | 'en' = 'zh-CN') {
  return prototypeInteractionGroups(doc, locale).flatMap(({ owner, events }) =>
    events.flatMap((event, ei) => [
      ...allActions(event.actions),
      ...allActions(event.endActions || []),
    ].map((action, ai) => ({
      action,
      label: prototypeActionLabels[locale](owner, ei, ai),
    }))),
  )
}
function actionVariable(a: PrototypeAction) { return a.targetVariable || a.targetVariableData?.id || (a.kind === 'set-variable' ? a.target : undefined) }
function actionDataVariable(a: PrototypeAction) { return a.targetVariableData?.id || a.targetVariable || (a.kind === 'set-variable' ? a.target : undefined) }
export function variableReferences(doc: DesignDocument, id: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string[] {
  const result: string[] = []
  const styleRefPrefix = ({ en: 'Shared style', 'zh-CN': '共享样式' } as const)[locale]
  for (const v of Object.values(doc.designSystem?.variables || {}))
    for (const [mode, value] of Object.entries(v.values))
      if (typeof value === 'object' && value.alias === id)
        result.push(locale === 'en' ? `Alias “${v.name}” / ${mode}` : `别名「${v.name}」/ ${mode}`)
  const overrideLabels = {
    en: (name: string, collectionId: string) => `Extended collection “${name}” (${collectionId}) override`,
    'zh-CN': (name: string, collectionId: string) => `扩展集合「${name}」（${collectionId}）覆盖`,
  } as const
  const overrideSuffix = { en: { variable: 'variable', alias: 'alias' }, 'zh-CN': { variable: '变量', alias: '别名' } } as const
  for (const [collectionId, col] of Object.entries(doc.designSystem?.collections || {})) {
    const label = overrideLabels[locale](col.name, collectionId)
    for (const [varId, modes] of Object.entries(col.overrides || {})) {
      if (varId === id) result.push(`${label} / ${overrideSuffix[locale].variable}`)
      for (const [mode, value] of Object.entries(modes || {}))
        if (typeof value === 'object' && value !== null && value.alias === id)
          result.push(`${label} / ${overrideSuffix[locale].alias} ${mode}`)
    }
  }
  for (const n of Object.values(doc.nodes)) for (const { label, value } of refs(n, locale))
    for (const [path, target] of Object.entries(value.bindings || {}))
      if (!isSketchLayoutReceiptBinding(path) && target === id) result.push(`${label} · ${path}`)
  for (const [styleId, style] of Object.entries(doc.designSystem?.styles || {}))
    for (const [path, target] of Object.entries(style.bindings || {}))
      if (target === id) result.push(`${styleRefPrefix}「${style.name || styleId}」· ${path}`)
  for (const { owner, events } of prototypeInteractionGroups(doc, locale))
    events.forEach((event, ei) => {
      if (event.condition?.variable === id)
        result.push(prototypeConditionLabels[locale](owner, ei))
    })
  for (const { action: a, label } of actions(doc, locale)) {
    const fields = [a.targetVariable, a.targetVariableData?.id, a.transitionDurationVar, a.transitionEasingVar,
      a.kind === 'set-variable' ? a.target : undefined]
    if (fields.includes(id) || actionUsesVariable(a,id) ||
        a.elseIf?.some(branch => expressionVariables(branch.condition).some(ref => ref.id === id))) result.push(label)
  }
  return result
}
export function collectionReferences(doc: DesignDocument, id: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string[] {
  const result: string[] = []
  for (const v of Object.values(doc.designSystem?.variables || {}))
    if (v.collection === id) result.push(locale === 'en' ? `Variable “${v.name}”` : `变量「${v.name}」`)
  for (const [childId, col] of Object.entries(doc.designSystem?.collections || {})) {
    if (childId === id || col.extendsCollectionId !== id) continue
    result.push(({
      en: `Extended collection “${col.name}”`,
      'zh-CN': `扩展集合「${col.name}」`,
    } as const)[locale])
  }
  for (const page of doc.pages)
    if (Object.hasOwn(page.variableModes || {}, id))
      result.push(locale === 'en' ? `Page “${page.name}” · Page mode` : `页面「${page.name}」· 页面模式`)
  for (const n of Object.values(doc.nodes)) for (const { label, value } of refs(n, locale))
    if (Object.hasOwn(value.variableModes || {}, id))
      result.push(locale === 'en' ? `${label} · Local mode` : `${label} · 局部模式`)
  for (const { action: a, label } of actions(doc, locale))
    if (a.targetVariableSetId === id || a.targetVariableSetKey === id)
      result.push(locale === 'en' ? `${label} · Variable collection` : `${label} · 变量集合`)
  return result
}
function collectionSubtreeIds(sys: DesignSystem, id: string): string[] {
  const targets = [id]
  const visited = new Set<string>([id])
  for (let i = 0; i < targets.length; i++) {
    const parentId = targets[i]
    for (const [childId, col] of Object.entries(sys.collections)) {
      if (col.extendsCollectionId === parentId && !visited.has(childId)) {
        visited.add(childId)
        targets.push(childId)
      }
    }
  }
  return targets
}
function cloneVariableValue(value: VariableValue): VariableValue {
  return typeof value === 'object' && value !== null ? { ...value } : value
}
const DTCG_TOKEN_METADATA_KEY = 'com.futureox.dtcgTokens'
const DTCG_COLLECTION_TOKEN_METADATA_KEY = 'com.futureox.dtcgCollectionTokens'
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function defineOwnProp(target: Record<string, unknown>, key: string, value: unknown) {
  if (unsafe.has(key)) throw new Error('名称无效')
  target[key] = value
}
function pruneDtcgTokenTables(sys: DesignSystem) {
  const containers = sys.sketchContainers
  if (!containers) return
  const base = containers[DTCG_TOKEN_METADATA_KEY]
  if (isPlainRecord(base)) {
    for (const [vid, byVar] of Object.entries(base)) {
      if (isPlainRecord(byVar) && !Object.keys(byVar).length) delete base[vid]
    }
    if (!Object.keys(base).length) delete containers[DTCG_TOKEN_METADATA_KEY]
  }
  const colTable = containers[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  if (isPlainRecord(colTable)) {
    for (const [cid, byCol] of Object.entries(colTable)) {
      if (!isPlainRecord(byCol)) continue
      for (const [vid, byVar] of Object.entries(byCol)) {
        if (isPlainRecord(byVar) && !Object.keys(byVar).length) delete byCol[vid]
      }
      if (!Object.keys(byCol).length) delete colTable[cid]
    }
    if (!Object.keys(colTable).length) delete containers[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  }
  if (!Object.keys(containers).length) delete sys.sketchContainers
}
function cloneDtcgModeMetadata(sys: DesignSystem, targetId: string, sourceMode: string, targetMode: string) {
  const containers = sys.sketchContainers
  if (!containers) return
  const base = containers[DTCG_TOKEN_METADATA_KEY]
  if (isPlainRecord(base)) {
    for (const [vid, v] of Object.entries(sys.variables)) {
      if (v.collection !== targetId || !Object.hasOwn(base, vid)) continue
      const byVar = base[vid]
      if (!isPlainRecord(byVar) || !Object.hasOwn(byVar, sourceMode)) continue
      defineOwnProp(byVar, targetMode, cloneValue(byVar[sourceMode]))
    }
  }
  const colTable = containers[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  if (isPlainRecord(colTable) && Object.hasOwn(colTable, targetId)) {
    const byCol = colTable[targetId]
    if (isPlainRecord(byCol)) {
      for (const byVar of Object.values(byCol)) {
        if (!isPlainRecord(byVar) || !Object.hasOwn(byVar, sourceMode)) continue
        defineOwnProp(byVar, targetMode, cloneValue(byVar[sourceMode]))
      }
    }
  }
}
function renameDtcgModeMetadata(sys: DesignSystem, targetId: string, oldMode: string, nextMode: string) {
  const containers = sys.sketchContainers
  if (!containers) return
  const base = containers[DTCG_TOKEN_METADATA_KEY]
  if (isPlainRecord(base)) {
    for (const [vid, v] of Object.entries(sys.variables)) {
      if (v.collection !== targetId || !Object.hasOwn(base, vid)) continue
      const byVar = base[vid]
      if (!isPlainRecord(byVar) || !Object.hasOwn(byVar, oldMode)) continue
      defineOwnProp(byVar, nextMode, byVar[oldMode])
      delete byVar[oldMode]
    }
  }
  const colTable = containers[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  if (isPlainRecord(colTable) && Object.hasOwn(colTable, targetId)) {
    const byCol = colTable[targetId]
    if (isPlainRecord(byCol)) {
      for (const byVar of Object.values(byCol)) {
        if (!isPlainRecord(byVar) || !Object.hasOwn(byVar, oldMode)) continue
        defineOwnProp(byVar, nextMode, byVar[oldMode])
        delete byVar[oldMode]
      }
    }
  }
}
function deleteDtcgModeMetadata(sys: DesignSystem, targetId: string, mode: string, includeBase: boolean) {
  const containers = sys.sketchContainers
  if (!containers) return
  if (includeBase) {
    const base = containers[DTCG_TOKEN_METADATA_KEY]
    if (isPlainRecord(base)) {
      for (const [vid, v] of Object.entries(sys.variables)) {
        if (v.collection !== targetId || !Object.hasOwn(base, vid)) continue
        const byVar = base[vid]
        if (isPlainRecord(byVar) && Object.hasOwn(byVar, mode)) delete byVar[mode]
      }
    }
  }
  const colTable = containers[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  if (isPlainRecord(colTable) && Object.hasOwn(colTable, targetId)) {
    const byCol = colTable[targetId]
    if (isPlainRecord(byCol)) {
      for (const byVar of Object.values(byCol)) {
        if (isPlainRecord(byVar) && Object.hasOwn(byVar, mode)) delete byVar[mode]
      }
    }
  }
  pruneDtcgTokenTables(sys)
}
function deleteDtcgVariableMetadata(sys: DesignSystem, variableId: string) {
  const containers = sys.sketchContainers
  if (!containers) return
  const base = containers[DTCG_TOKEN_METADATA_KEY]
  if (isPlainRecord(base) && Object.hasOwn(base, variableId)) delete base[variableId]
  const colTable = containers[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  if (isPlainRecord(colTable)) {
    for (const byCol of Object.values(colTable)) {
      if (isPlainRecord(byCol) && Object.hasOwn(byCol, variableId)) delete byCol[variableId]
    }
  }
  pruneDtcgTokenTables(sys)
}
function deleteDtcgCollectionMetadata(sys: DesignSystem, collectionId: string) {
  const containers = sys.sketchContainers
  if (!containers) return
  const colTable = containers[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  if (isPlainRecord(colTable) && Object.hasOwn(colTable, collectionId)) delete colTable[collectionId]
  pruneDtcgTokenTables(sys)
}
function cloneDtcgVariableMetadata(sys: DesignSystem, sourceId: string, copyId: string) {
  const base = sys.sketchContainers?.[DTCG_TOKEN_METADATA_KEY]
  if (!isPlainRecord(base) || !Object.hasOwn(base, sourceId)) return
  const byVar = base[sourceId]
  if (!isPlainRecord(byVar)) return
  defineOwnProp(base, copyId, cloneValue(byVar))
}
function pruneStaleDtcgCellMetadata(sys: DesignSystem, variableId: string, mode: string, nextValue: VariableValue) {
  const base = sys.sketchContainers?.[DTCG_TOKEN_METADATA_KEY]
  if (!isPlainRecord(base) || !Object.hasOwn(base, variableId)) return
  const byVar = base[variableId]
  if (!isPlainRecord(byVar) || !Object.hasOwn(byVar, mode)) return
  const entry = byVar[mode]
  if (typeof nextValue === 'object' || !isPlainRecord(entry) || !Object.is(entry.stored, nextValue)) {
    delete byVar[mode]
    pruneDtcgTokenTables(sys)
  }
}
const modeRefLabels = {
  en: {
    extDefault: (name: string) => `Extended collection “${name}” default mode`,
    extActive: (name: string) => `Extended collection “${name}” active mode`,
    extPage: (pageName: string, colName: string) => `Page “${pageName}” · Extended collection “${colName}” mode`,
    extLocal: (ownerLabel: string, colName: string) => `${ownerLabel} · Extended collection “${colName}” mode`,
    extOverride: (colName: string, varName: string, mode: string) => `Extended collection “${colName}” override · ${varName} / ${mode}`,
  },
  'zh-CN': {
    extDefault: (name: string) => `扩展集合「${name}」默认模式`,
    extActive: (name: string) => `扩展集合「${name}」当前模式`,
    extPage: (pageName: string, colName: string) => `页面「${pageName}」· 扩展集合「${colName}」模式`,
    extLocal: (ownerLabel: string, colName: string) => `${ownerLabel} · 扩展集合「${colName}」模式`,
    extOverride: (colName: string, varName: string, mode: string) => `扩展集合「${colName}」覆盖 · ${varName} / ${mode}`,
  },
} as const
export function modeReferences(doc: DesignDocument, id: string, mode: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string[] {
  const c = collection(doc, id), sys = doc.designSystem, result: string[] = []
  if (!sys) return result
  if (c.defaultMode === mode)
    result.push(locale === 'en' ? 'Collection default mode: choose another default mode first' : '集合默认模式：请先选择其他默认模式')
  if (sys.activeModes[id] === mode)
    result.push(locale === 'en' ? 'Document active mode: switch to another mode first' : '文档当前模式：请先切换其他模式')
  for (const page of doc.pages)
    if (page.variableModes?.[id] === mode)
      result.push(locale === 'en' ? `Page “${page.name}” · Page mode` : `页面「${page.name}」· 页面模式`)
  for (const n of Object.values(doc.nodes)) for (const { label, value } of refs(n, locale))
    if (value.variableModes?.[id] === mode)
      result.push(locale === 'en' ? `${label} · Local mode` : `${label} · 局部模式`)
  for (const [varId, modes] of Object.entries(c.overrides || {}))
    if (modes && typeof modes === 'object' && Object.hasOwn(modes, mode)) {
      const variableName = sys.variables[varId]?.name || varId
      result.push(modeRefLabels[locale].extOverride(c.name, variableName, mode))
    }
  result.push(...prototypeVariableModeReferences(doc, id, mode, locale))
  const labels = modeRefLabels[locale]
  for (const childId of collectionSubtreeIds(sys, id).slice(1)) {
    const child = sys.collections[childId]
    if (!child) continue
    if (child.modes.includes(mode)) {
      if (child.defaultMode === mode) result.push(labels.extDefault(child.name))
      if (sys.activeModes[childId] === mode) result.push(labels.extActive(child.name))
      for (const page of doc.pages)
        if (page.variableModes?.[childId] === mode) result.push(labels.extPage(page.name, child.name))
      for (const n of Object.values(doc.nodes)) for (const { label, value } of refs(n, locale))
        if (value.variableModes?.[childId] === mode) result.push(labels.extLocal(label, child.name))
    }
    for (const [varId, modes] of Object.entries(child.overrides || {}))
      if (modes && typeof modes === 'object' && Object.hasOwn(modes, mode)) {
        const variableName = sys.variables[varId]?.name || varId
        result.push(labels.extOverride(child.name, variableName, mode))
      }
    if (child.modes.includes(mode)) result.push(...prototypeVariableModeReferences(doc, childId, mode, locale))
  }
  return result
}
/** Includes both imported metadata references and the player's independently resolved target/mode. */
export function prototypeVariableModeReferences(doc: DesignDocument, id: string, mode: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string[] {
  const result: string[] = []
  const inherited = new Set<string>()
  for (let at: string | undefined = id; at && !inherited.has(at); at = doc.designSystem?.collections[at]?.extendsCollectionId)
    inherited.add(at)
  const belongs = (target: string | undefined) => !!target && inherited.has(doc.designSystem?.variables[target]?.collection ?? '')
  for (const { action: a, label } of actions(doc, locale))
    if ((a.targetVariableModeId === mode && (belongs(actionVariable(a)) || a.targetVariableSetId === id || a.targetVariableSetKey === id)) ||
      (a.targetVariableData?.modeId === mode && belongs(actionDataVariable(a))) ||
      (a.kind === 'set-variable' && (belongs(actionVariable(a)) || a.targetVariableSetId === id || a.targetVariableSetKey === id) && (a.targetVariableModeId || a.targetVariableData?.modeId) === mode)) result.push(label)
  return result
}
function unreferenced(references: string[]) {
  if (references.length) throw new Error(`仍有 ${references.length} 处引用；请先移除或改用其他资源：${references.slice(0, 3).join('；')}`)
}
export function createVariableCollection(doc: DesignDocument, value: string, figma = false, locale: 'zh-CN' | 'en' = 'zh-CN') {
  const s = doc.designSystem ??= emptySystem(), id = uid()
  const [defaultMode, ...others] = figma ? ['Value'] : ['Light', 'Dark']
  s.collections[id] = { name: name(value || (figma || locale === 'en' ? 'Collection' : '主题')), modes: [defaultMode, ...others], defaultMode }
  s.activeModes[id] = defaultMode
  return id
}
export function renameVariableCollection(doc: DesignDocument, id: string, value: string) {
  collection(doc, id).name = name(value)
  syncSketchSwatchTables(doc)
}
export function renameVariable(doc: DesignDocument, id: string, value: string) {
  variable(doc, id).name = name(value)
  syncSketchSwatchTables(doc)
}
/** `undefined` shows the variable for every field of its kind. An empty list hides it from pickers. */
export function setVariableScopes(doc: DesignDocument, id: string, scopes: string[] | undefined) {
  const current = variable(doc, id)
  if (scopes === undefined || scopes.includes('ALL_SCOPES')) {
    delete current.scopes
    return
  }
  const allowed = scopesForKind(current.kind)
  if (!allowed.length) throw new Error('此变量类型没有范围')
  const picked = new Set(scopes)
  if ([...picked].some(scope => !allowed.includes(scope))) throw new Error('变量范围无效')
  current.scopes = allowed.filter(scope => picked.has(scope))
}
export function createVariable(doc: DesignDocument, collectionId: string, kind: VariableKind, figma = false, locale: 'zh-CN' | 'en' = 'zh-CN') {
  const c = collection(doc, collectionId), s = doc.designSystem!, id = uid()
  const initial: Record<VariableKind, VariableValue> = {
    color: figma ? '#ffffff' : '#7755dd', number: figma ? 0 : 16, boolean: !figma,
    string: figma ? '' : (locale === 'en' ? 'Text' : '文字'), timing: 0, easing: 'ease-in',
  }
  const base = figma || locale === 'en' ? kind[0].toUpperCase() + kind.slice(1) : `新${kind}变量`
  const names = new Set(Object.values(s.variables).filter(v => v.collection === collectionId).map(v => v.name))
  let candidate = base, suffix = 2
  while (names.has(candidate)) candidate = `${base} ${suffix++}`
  s.variables[id] = { name: candidate, collection: collectionId, kind, values: Object.fromEntries(c.modes.map(mode => [mode, initial[kind]])) }
  if (isMotionVariable(kind) && doc.schemaVersion < MOTION_VARIABLE_SCHEMA) doc.schemaVersion = MOTION_VARIABLE_SCHEMA
  syncSketchSwatchTables(doc)
  return id
}
export function duplicateVariables(doc: DesignDocument, collectionId: string, ids: readonly string[], figma = false): string[] {
  collection(doc, collectionId)
  const sourceEntries = [...new Set(ids)].map(id => [id, variable(doc, id)] as const)
  if (sourceEntries.some(([, value]) => value.collection !== collectionId)) throw new Error('请选择同一集合内的变量')
  const system = doc.designSystem
  if (!system) throw new Error('变量集合不存在')
  const variables = system.variables
  const names = new Set(Object.values(variables).filter(value => value.collection === collectionId).map(value => value.name))
  const copyName = (original: string, suffix: string) => {
    let available = 512 - utf8ByteLength(suffix)
    let prefix = ''
    for (const character of original) {
      available -= utf8ByteLength(character)
      if (available < 0) break
      prefix += character
    }
    return prefix + suffix
  }
  const copies = sourceEntries.map(([sourceId, value]) => {
    const base = figma ? value.name.replace(/\s+\d+$/, '') : value.name
    let sequence = figma ? 2 : 1
    let candidate = copyName(base, figma ? ' 2' : ' copy')
    while (names.has(candidate)) candidate = copyName(base, figma ? ` ${++sequence}` : ` copy ${++sequence}`)
    names.add(candidate)
    const id = uid()
    variables[id] = { ...cloneValue(value), name: candidate }
    cloneDtcgVariableMetadata(system, sourceId, id)
    return id
  })
  syncSketchSwatchTables(doc)
  return copies
}
export function addVariableMode(doc: DesignDocument, id: string, value: string, copyFrom?: string) {
  const c = collection(doc, id), s = doc.designSystem, mode = name(value), from = copyFrom ?? c.defaultMode
  if (!s) throw new Error('变量集合不存在')
  const limit = resourceLimits().maxVariableModes
  if (c.modes.length >= limit) throw new Error('变量集合已达到当前设备的模式上限')
  if (c.modes.includes(mode)) throw new Error('此模式名称已存在')
  if (!c.modes.includes(from)) throw new Error('复制来源模式不存在')
  const descendants = collectionSubtreeIds(s, id).slice(1)
  for (const childId of descendants) {
    const child = s.collections[childId]
    if (child && !child.modes.includes(mode) && child.modes.length >= limit) {
      throw new Error('变量集合已达到当前设备的模式上限')
    }
  }
  const addToCollection = (targetId: string, sourceMode: string) => {
    const target = s.collections[targetId]
    if (!target) return
    target.modes.push(mode)
    for (const v of Object.values(s.variables)) {
      if (v.collection === targetId) v.values[mode] = cloneVariableValue(v.values[sourceMode])
    }
    if (target.overrides) {
      for (const modeMap of Object.values(target.overrides)) {
        if (modeMap && typeof modeMap === 'object' && Object.hasOwn(modeMap, sourceMode)) {
          modeMap[mode] = cloneVariableValue(modeMap[sourceMode])
        }
      }
    }
    cloneDtcgModeMetadata(s, targetId, sourceMode, mode)
  }
  addToCollection(id, from)
  for (const childId of descendants) {
    const child = s.collections[childId]
    if (!child || child.modes.includes(mode)) continue
    const childFrom = child.modes.includes(from) ? from : child.defaultMode
    addToCollection(childId, childFrom)
  }
  syncSketchSwatchTables(doc)
}
export function renameVariableMode(doc: DesignDocument, id: string, mode: string, value: string) {
  const c = collection(doc, id), next = name(value), s = doc.designSystem
  if (!s) throw new Error('变量集合不存在')
  if (!c.modes.includes(mode)) throw new Error('变量模式不存在')
  if (mode === next) return
  if (c.modes.includes(next)) throw new Error('此模式名称已存在')
  const affected = collectionSubtreeIds(s, id).filter(tid => s.collections[tid]?.modes.includes(mode))
  for (const tid of affected) {
    if (s.collections[tid]?.modes.includes(next)) throw new Error('此模式名称已存在')
  }
  if (!mode) {
    for (const tid of affected) {
      for (const { action: a } of actions(doc)) {
        const target = actionVariable(a), dataTarget = actionDataVariable(a)
        const targetHere = !!target && s.variables[target]?.collection === tid
        const setHere = a.targetVariableSetId === tid || a.targetVariableSetKey === tid
        const dataHere = !!dataTarget && s.variables[dataTarget]?.collection === tid
        if (a.kind === 'set-variable' &&
          (((targetHere || setHere) && a.targetVariableModeId === mode) || (!a.targetVariableModeId && dataHere && a.targetVariableData?.modeId === mode))) {
          throw new Error('原型使用空模式回退；请先为动作指定明确的变量模式')
        }
      }
    }
  }
  for (const tid of affected) {
    const target = s.collections[tid]
    if (!target) continue
    target.modes = target.modes.map(m => m === mode ? next : m)
    if (target.defaultMode === mode) target.defaultMode = next
    if (s.activeModes[tid] === mode) s.activeModes[tid] = next
    for (const v of Object.values(s.variables)) {
      if (v.collection === tid) {
        v.values[next] = v.values[mode]
        delete v.values[mode]
      }
    }
    if (target.overrides) {
      for (const modes of Object.values(target.overrides)) {
        if (modes && typeof modes === 'object' && Object.hasOwn(modes, mode)) {
          modes[next] = modes[mode]
          delete modes[mode]
        }
      }
    }
    renameDtcgModeMetadata(s, tid, mode, next)
    remapVariableModeReferences(doc, tid, mode, next)
  }
  syncSketchSwatchTables(doc)
}
/** Shared by UI edits and the atomic automation API; never evaluates or renders. */
export function remapVariableModeReferences(doc: DesignDocument, id: string, mode: string, next: string) {
  const s = doc.designSystem!
  for (const page of doc.pages)
    if (page.variableModes?.[id] === mode) page.variableModes[id] = next
  // Keep materialized copies valid for admission too. captureOverrides
  // recognizes a provably equivalent unique mode rename without freezing inheritance.
  for (const n of Object.values(doc.nodes)) for (const { value } of refs(n))
    if (value.variableModes?.[id] === mode) value.variableModes[id] = next
  for (const { action: a } of actions(doc)) {
    const target = actionVariable(a), dataTarget = actionDataVariable(a)
    const targetHere = !!target && s.variables[target]?.collection === id
    const setHere = a.targetVariableSetId === id || a.targetVariableSetKey === id
    const dataHere = !!dataTarget && s.variables[dataTarget]?.collection === id
    if (a.kind === 'set-variable' && !mode &&
      (((targetHere || setHere) && a.targetVariableModeId === mode) || (!a.targetVariableModeId && dataHere && a.targetVariableData?.modeId === mode)))
      throw new Error('原型使用空模式回退；请先为动作指定明确的变量模式')
    // Playback takes targetVariable first, but falls back independently to
    // VariableData.modeId. When their collections differ, preserve both the
    // raw metadata and the effective target's mode by pinning an explicit mode.
    if (a.kind === 'set-variable' && !a.targetVariableModeId && a.targetVariableData?.modeId === mode && targetHere !== dataHere) {
      if (!mode) throw new Error('原型使用空模式回退；请先为动作指定明确的变量模式')
      a.targetVariableModeId = targetHere ? next : mode
    }
    if ((targetHere || setHere) && a.targetVariableModeId === mode) a.targetVariableModeId = next
    if (dataHere && a.targetVariableData?.modeId === mode) a.targetVariableData.modeId = next
  }
}
export function setVariableDefaultMode(doc: DesignDocument, id: string, mode: string) {
  const c = collection(doc, id)
  if (!c.modes.includes(mode)) throw new Error('变量模式不存在')
  c.defaultMode = mode
}
export function deleteVariable(doc: DesignDocument, id: string) {
  variable(doc, id)
  unreferenced(variableReferences(doc, id))
  const sys = doc.designSystem
  if (!sys) return
  delete sys.variables[id]
  deleteDtcgVariableMetadata(sys, id)
  syncSketchSwatchTables(doc)
}
export function deleteVariableCollection(doc: DesignDocument, id: string) {
  collection(doc, id); unreferenced(collectionReferences(doc, id))
  const sys = doc.designSystem
  if (!sys) return
  delete sys.collections[id]; delete sys.activeModes[id]
  for (const [variableId, variable] of Object.entries(sys.variables)) {
    if (variable.collection === id) {
      delete sys.variables[variableId]
      deleteDtcgVariableMetadata(sys, variableId)
    }
  }
  deleteDtcgCollectionMetadata(sys, id)
  syncSketchSwatchTables(doc)
}
export function deleteVariableMode(doc: DesignDocument, id: string, mode: string) {
  const c = collection(doc, id), s = doc.designSystem
  if (!s) throw new Error('变量集合不存在')
  if (!c.modes.includes(mode)) throw new Error('变量模式不存在')
  if (c.modes.length === 1) throw new Error('必须保留至少一个模式')
  unreferenced(modeReferences(doc, id, mode))
  const targets = collectionSubtreeIds(s, id)
  for (const childId of targets.slice(1)) {
    const child = s.collections[childId]
    if (child && child.modes.includes(mode) && child.modes.length <= 1) {
      throw new Error('必须保留至少一个模式')
    }
  }
  for (const tid of targets) {
    const target = s.collections[tid]
    if (!target) continue
    if (target.overrides) {
      for (const [varId, modes] of Object.entries(target.overrides)) {
        if (!modes || typeof modes !== 'object') continue
        if (Object.hasOwn(modes, mode)) delete modes[mode]
        if (!Object.keys(modes).length) delete target.overrides[varId]
      }
      if (!Object.keys(target.overrides).length) delete target.overrides
    }
    if (!target.modes.includes(mode)) {
      deleteDtcgModeMetadata(s, tid, mode, false)
      continue
    }
    target.modes = target.modes.filter(m => m !== mode)
    for (const v of Object.values(s.variables)) if (v.collection === tid) delete v.values[mode]
    deleteDtcgModeMetadata(s, tid, mode, true)
  }
  syncSketchSwatchTables(doc)
}
function prunePrototypeActions(
  doc: DesignDocument,
  removeAction: (action: PrototypeAction) => boolean,
  removeEvent: (event: Interaction) => boolean = () => false,
  removedVariable?: string,
) {
  const prune = (items: PrototypeAction[]): PrototypeAction[] => items.flatMap(action => {
    if (action.kind === 'if') {
      if (removeAction(action)) return []
      const thenActions = prune(action.thenActions || [])
      const elseActions = prune(action.elseActions || [])
      const elseIf = action.elseIf?.flatMap(branch => {
        if (removedVariable && expressionVariables(branch.condition).some(ref => ref.id === removedVariable)) return []
        const actions = prune(branch.actions)
        return actions.length ? [{ ...branch, actions }] : []
      })
      if (!thenActions.length && !elseActions.length && !elseIf?.length) return []
      const next = { ...action, thenActions, elseActions }
      if (elseIf?.length) next.elseIf = elseIf
      else delete next.elseIf
      return [next]
    }
    return removeAction(action) ? [] : [action]
  })
  const retainEvents = (events: Interaction[]): { kept: Interaction[]; keptIndices: number[] } => {
    const kept: Interaction[] = []
    const keptIndices: number[] = []
    events.forEach((event, index) => {
      if (removeEvent(event)) return
      const actions = prune(event.actions)
      const endActions = event.endActions ? prune(event.endActions) : undefined
      if (!actions.length && !endActions?.length) return
      const next: Interaction = { ...event, actions }
      if (endActions?.length) next.endActions = endActions
      else delete next.endActions
      kept.push(next)
      keptIndices.push(index)
    })
    return { kept, keptIndices }
  }
  const prototype = doc.prototype
  if (prototype) {
    for (const [ownerId, events] of Object.entries(prototype.interactions)) {
      const { kept, keptIndices } = retainEvents(events)
      if (kept.length) prototype.interactions[ownerId] = kept
      else delete prototype.interactions[ownerId]
      if (keptIndices.length !== events.length) remapPrototypeExtendedKeys(doc, ownerId, keptIndices)
    }
  }
  for (const n of Object.values(doc.nodes)) {
    if (!n.instance?.overrides) continue
    for (const [overrideKey, fields] of Object.entries(n.instance.overrides)) {
      const events = normalizedOverrideInteractions(fields)
      if (!events?.length) continue
      const { kept, keptIndices } = retainEvents(events)
      if (kept.length !== events.length || kept.some((event, i) => event !== events[i])) {
        fields.prototypeInteractions = kept
        if (keptIndices.length !== events.length) remapInstanceOverrideExtendedKeys(doc, n.id, overrideKey, keptIndices)
      }
    }
  }
}
function actionUsesVariable(action: PrototypeAction, id: string) {
  return action.targetVariable === id ||
    action.targetVariableData?.id === id ||
    (action.kind === 'set-variable' && action.target === id) ||
    expressionVariables(action.linkParam).some(ref => ref.id === id) ||
    expressionVariables(action.expression).some(ref => ref.id === id)
}
function remapDeletedPrototypeMode(doc: DesignDocument, id: string, mode: string, fallback: string) {
  const sys = doc.designSystem
  if (!sys) return
  for (const { action } of actions(doc)) {
    const targetId = actionVariable(action), dataId = actionDataVariable(action)
    const targetHere = !!targetId && sys.variables[targetId]?.collection === id
    const dataHere = !!dataId && sys.variables[dataId]?.collection === id
    const setHere = action.targetVariableSetId === id || action.targetVariableSetKey === id
    if (action.targetVariableModeId === mode && (targetHere || setHere)) action.targetVariableModeId = fallback
    if (action.targetVariableData?.modeId === mode &&
        (dataHere || (targetHere && !action.targetVariableModeId) || (setHere && !dataId)))
      action.targetVariableData.modeId = fallback
  }
}
function sameBindingMap(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  const entriesA = a ? Object.entries(a) : []
  const entriesB = b ? Object.entries(b) : []
  if (entriesA.length !== entriesB.length) return false
  for (const [k, v] of entriesA) {
    if (!b || !Object.hasOwn(b, k) || b[k] !== v) return false
  }
  return true
}

function findTemplateSourceNode(doc: DesignDocument, componentId: string, key: string): DesignNode | undefined {
  if (key === '$root') return doc.nodes[componentId]
  const walk = (id: string, prefix: string, depth: number): DesignNode | undefined => {
    const cur = doc.nodes[id]
    if (!cur || depth > 16) return undefined
    if (prefix === key) return cur
    if (!cur.instance) {
      for (const childId of cur.children) {
        const child = doc.nodes[childId]
        if (!child) continue
        const childKey = child.componentKey || childId
        if (childKey === key || childId === key) return child
        const nested = walk(childId, childKey, depth + 1)
        if (nested) return nested
      }
      return undefined
    }
    if (prefix && key.startsWith(`${prefix}/`)) {
      return findTemplateSourceNode(doc, cur.instance.componentId, key.slice(prefix.length + 1))
    }
    return undefined
  }
  const root = doc.nodes[componentId]
  if (!root) return undefined
  for (const childId of root.children) {
    const child = doc.nodes[childId]
    if (!child) continue
    const childKey = child.componentKey || childId
    if (childKey === key || childId === key) return child
    const nested = walk(childId, childKey, 1)
    if (nested) return nested
  }
  return undefined
}

function clampFinite(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function clampNumericBindingValue(path: string, value: number, effectKind?: string): number {
  if (!Number.isFinite(value)) return value
  if (path === 'width' || path === 'height') return clampFinite(value, 0.01, 1e7)
  if (path === 'fontSize') return clampFinite(value, 1, 4096)
  if (path === 'opacity' || isFillOpacityPath(path) || isStrokeOpacityPath(path)) return clampFinite(value, 0, 1)
  if (path === 'cornerRadius' || /^radii\.[0-3]$/.test(path)) return clampFinite(value, 0, 1e7)
  if (path === 'layout.gap' || path === 'layout.lineGap') return clampFinite(value, -1e5, 1e5)
  if (/^layout\.padding\.[0-3]$/.test(path)) return clampFinite(value, 0, 1e5)
  if (path === 'textStyle.weight') return clampFinite(value, 1, 1000)
  if (path === 'textStyle.lineHeight') return clampFinite(value, 0.1, 10)
  if (path === 'textStyle.letterSpacing') return clampFinite(value, -1000, 1000)
  if (path === 'textStyle.paragraphSpacing') return clampFinite(value, 0, 10000)
  if (path === 'textStyle.paragraphIndent') return clampFinite(value, -10000, 10000)
  if (isStrokeWidthPath(path) || /^strokeWeights\.[0-3]$/.test(path)) return clampFinite(value, 0, 10000)
  if (path === 'sizing.minWidth' || path === 'sizing.minHeight' || path === 'sizing.maxWidth' || path === 'sizing.maxHeight') {
    return clampFinite(value, 0.01, 1e7)
  }
  if (path.startsWith('effects.')) {
    const rest = path.slice('effects.'.length)
    const dot = rest.indexOf('.')
    const tail = dot >= 0 ? rest.slice(dot + 1) : ''
    if (tail === 'radius' || tail === 'glass.depth') return clampFinite(value, 0, 1000)
    if (
      tail === 'opacity' ||
      tail === 'glass.splay' ||
      tail === 'glass.refraction' ||
      tail === 'glass.dispersion' ||
      tail === 'glass.lightIntensity' ||
      tail === 'noise.density' ||
      (tail === 'amount' && effectKind === 'noise')
    ) return clampFinite(value, 0, 1)
    if (tail === 'noise.noiseSize' || tail === 'texture.noiseSize') return clampFinite(value, 0.001, 10000)
    return clampFinite(value, -1e7, 1e7)
  }
  return clampFinite(value, -1e7, 1e7)
}

function applyResolvedLeafToField(
  topField: string,
  container: unknown,
  rest: string[],
  value: string | number | boolean,
): boolean {
  const fullPath = `${topField}.${rest.join('.')}`
  if (topField === 'effects' && Array.isArray(container) && rest.length >= 2 && /^\d+$/.test(rest[0])) {
    const fx = container[Number(rest[0])] as Record<string, unknown> | undefined
    if (!fx || typeof fx !== 'object') return false
    const effectKind = typeof fx.kind === 'string' ? fx.kind : undefined
    const clamped = typeof value === 'number' ? clampNumericBindingValue(fullPath, value, effectKind) : value
    const tail = rest.slice(1).join('.')
    if (tail === 'glass.tintColor' && fx.glass && typeof fx.glass === 'object') {
      ;(fx.glass as Record<string, unknown>).tintColor = clamped
      fx.color = clamped
      return true
    }
    if (tail === 'noise.density' && fx.noise && typeof fx.noise === 'object') {
      ;(fx.noise as Record<string, unknown>).density = clamped
      fx.amount = clamped
      return true
    }
    if (tail === 'amount' && fx.kind === 'noise' && fx.noise && typeof fx.noise === 'object') {
      ;(fx.noise as Record<string, unknown>).density = clamped
      fx.amount = clamped
      return true
    }
    if (tail === 'noise.noiseSize' && fx.noise && typeof fx.noise === 'object') {
      ;(fx.noise as Record<string, unknown>).noiseSize = [clamped, clamped]
      return true
    }
    if (tail === 'texture.noiseSize' && fx.texture && typeof fx.texture === 'object') {
      ;(fx.texture as Record<string, unknown>).noiseSize = [clamped, clamped]
      return true
    }
  }
  const effectKind = topField === 'effects' && Array.isArray(container) && rest.length >= 1 && /^\d+$/.test(rest[0])
    ? (container[Number(rest[0])] as { kind?: unknown } | undefined)?.kind
    : undefined
  const resolvedValue = typeof value === 'number'
    ? clampNumericBindingValue(fullPath, value, typeof effectKind === 'string' ? effectKind : undefined)
    : value
  let cur: unknown = container
  for (let i = 0; i < rest.length - 1; i++) {
    const part = rest[i]
    const nextPart = rest[i + 1]
    if (Array.isArray(cur)) {
      const idx = Number(part)
      if (!/^\d+$/.test(part) || !Number.isSafeInteger(idx) || idx >= cur.length) return false
      cur = cur[idx]
    } else if (cur && typeof cur === 'object') {
      const obj = cur as Record<string, unknown>
      if (obj[part] === undefined) {
        if (part === 'padding' && /^\d+$/.test(nextPart)) obj[part] = [16, 16, 16, 16]
        else if ((part === 'radii' || part === 'strokeWeights') && /^\d+$/.test(nextPart)) obj[part] = [0, 0, 0, 0]
        else if (part === 'textStyle' || part === 'sizing') obj[part] = {}
        else return false
      }
      cur = obj[part]
    } else return false
  }
  const leaf = rest[rest.length - 1]
  if (Array.isArray(cur)) {
    const idx = Number(leaf)
    if (!/^\d+$/.test(leaf) || !Number.isSafeInteger(idx) || idx >= cur.length) return false
    cur[idx] = resolvedValue
    return true
  }
  if (cur && typeof cur === 'object') {
    ;(cur as Record<string, unknown>)[leaf] = resolvedValue
    return true
  }
  return false
}

function applyLayoutGridBindingValue(grid: Record<string, unknown>, prop: string, value: string | number | boolean): boolean {
  if (prop === 'color') { grid.color = value; return true }
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  if (prop === 'sectionSize') { grid.sectionSize = clampFinite(value, 0.01, 1e7); return true }
  if (prop === 'count') {
    const minCount = grid.sectionSize === undefined ? 1 : 0
    grid.count = Math.round(clampFinite(value, minCount, 64))
    return true
  }
  if (prop === 'gutterSize') { grid.gutter = clampFinite(value, 0, 1e7); return true }
  if (prop === 'offset') { grid.margin = clampFinite(value, 0, 1e7); return true }
  return false
}

function applySizingBoundValue(sizing: Record<string, unknown>, subKey: string, value: string | number | boolean): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    sizing[subKey] = value
    return
  }
  const clamped = clampFinite(value, 0.01, 1e7)
  if (subKey === 'minWidth') {
    sizing.minWidth = clamped
    if (typeof sizing.maxWidth === 'number' && Number.isFinite(sizing.maxWidth) && sizing.maxWidth < clamped) {
      sizing.maxWidth = clamped
    }
    return
  }
  if (subKey === 'minHeight') {
    sizing.minHeight = clamped
    if (typeof sizing.maxHeight === 'number' && Number.isFinite(sizing.maxHeight) && sizing.maxHeight < clamped) {
      sizing.maxHeight = clamped
    }
    return
  }
  if (subKey === 'maxWidth') {
    const minW = typeof sizing.minWidth === 'number' && Number.isFinite(sizing.minWidth) ? Math.max(0.01, sizing.minWidth) : 0.01
    sizing.maxWidth = clampFinite(value, minW, 1e7)
    return
  }
  if (subKey === 'maxHeight') {
    const minH = typeof sizing.minHeight === 'number' && Number.isFinite(sizing.minHeight) ? Math.max(0.01, sizing.minHeight) : 0.01
    sizing.maxHeight = clampFinite(value, minH, 1e7)
    return
  }
  sizing[subKey] = clamped
}

function bindingMaterializationOrder(a: string, b: string): number {
  const rank = (path: string) =>
    path === 'fontSize' ? 0
      : path === 'sizing.minWidth' || path === 'sizing.minHeight' ? 1
        : path === 'textStyle.lineHeight' || path === 'sizing.maxWidth' || path === 'sizing.maxHeight' ? 3
          : 2
  return rank(a) - rank(b)
}

function materializeBoundPath(
  path: string,
  value: string | number | boolean,
  targetNode: DesignNode | undefined,
  sourceNode: DesignNode | undefined,
  overrideFields?: Record<string, unknown>,
  owner?: DesignNode,
  overrideKey?: string,
  varDef?: Variable,
): void {
  if (path.startsWith(VARIANT_BINDING_PREFIX)) return
  if (path.startsWith(COMPONENT_PROPERTY_BINDING_PREFIX)) {
    const propId = path.slice(COMPONENT_PROPERTY_BINDING_PREFIX.length)
    const propVal = typeof value === 'number' ? String(value) : value
    if (overrideFields && overrideKey && overrideKey !== '$root') {
      const pv = overrideFields.propertyValues && typeof overrideFields.propertyValues === 'object' && !Array.isArray(overrideFields.propertyValues)
        ? (overrideFields.propertyValues as Record<string, string | boolean>)
        : (overrideFields.propertyValues = {} as Record<string, string | boolean>)
      pv[propId] = propVal
    } else if (owner?.instance) {
      owner.instance.propertyValues[propId] = propVal
    }
    return
  }
  if (path === 'visible' && overrideKey === '$root') {
    if (typeof value === 'boolean' && owner) owner.visible = value
    return
  }
  if (path === 'cornerRadius') {
    const r = typeof value === 'number' && Number.isFinite(value) ? clampFinite(value, 0, 1e7) : undefined
    if (r === undefined) return
    const kind = targetNode?.kind ?? sourceNode?.kind
    if (kind === 'rectangle' || kind === 'frame' || kind === 'section' || kind === 'slice') {
      if (overrideFields) overrideFields.radii = [r, r, r, r]
      if (targetNode) targetNode.radii = [r, r, r, r]
    } else if (
      !(targetNode?.network ?? sourceNode?.network) &&
      (kind === 'polygon' || kind === 'star' || (kind === 'ellipse' && !!(targetNode?.arc ?? sourceNode?.arc)))
    ) {
      if (overrideFields) overrideFields.cornerRadius = r
      if (targetNode) targetNode.cornerRadius = r
    }
    return
  }
  if (!path.includes('.')) {
    const scalar = path === 'text' && typeof value === 'number'
      ? String(value)
      : typeof value === 'number'
        ? clampNumericBindingValue(path, value)
        : value
    if (overrideFields) overrideFields[path] = scalar
    if (targetNode) (targetNode as unknown as Record<string, unknown>)[path] = scalar
    return
  }
  const parts = path.split('.')
  const topField = parts[0]
  if (topField === 'sizing' && parts.length === 2) {
    const subKey = parts[1]
    if (overrideFields) {
      const nextSizing = overrideFields.sizing && typeof overrideFields.sizing === 'object' && !Array.isArray(overrideFields.sizing)
        ? cloneValue(overrideFields.sizing as Record<string, unknown>)
        : {}
      applySizingBoundValue(nextSizing, subKey, value)
      overrideFields.sizing = nextSizing
    }
    if (targetNode) {
      const nextSizing = { ...(targetNode.sizing ?? {}) } as Record<string, unknown>
      applySizingBoundValue(nextSizing, subKey, value)
      targetNode.sizing = nextSizing as DesignNode['sizing']
    }
    return
  }
  if (topField === 'layoutGrids' && parts.length === 3 && /^\d+$/.test(parts[1])) {
    const idx = Number(parts[1])
    const prop = parts[2]
    const base = targetNode ?? sourceNode
    const rawGrids = overrideFields && Object.hasOwn(overrideFields, 'layoutGrids')
      ? overrideFields.layoutGrids
      : base?.layoutGrids
    if (Array.isArray(rawGrids) && rawGrids.length > idx) {
      const nextGrids = cloneValue(rawGrids)
      if (applyLayoutGridBindingValue(nextGrids[idx] as Record<string, unknown>, prop, value)) {
        if (overrideFields) overrideFields.layoutGrids = nextGrids
        if (targetNode) targetNode.layoutGrids = cloneValue(nextGrids)
      }
      return
    }
    if (idx === 0) {
      const rawGrid = overrideFields && Object.hasOwn(overrideFields, 'layoutGrid')
        ? overrideFields.layoutGrid
        : base?.layoutGrid
      if (rawGrid && typeof rawGrid === 'object') {
        const nextGrid = cloneValue(rawGrid as Record<string, unknown>)
        if (applyLayoutGridBindingValue(nextGrid, prop, value)) {
          if (overrideFields) overrideFields.layoutGrid = nextGrid
          if (targetNode) targetNode.layoutGrid = cloneValue(nextGrid) as unknown as DesignNode['layoutGrid']
        }
      }
    }
    return
  }
  const baseValue = overrideFields && Object.hasOwn(overrideFields, topField) && overrideFields[topField] !== undefined
    ? cloneValue(overrideFields[topField])
    : targetNode && (targetNode as unknown as Record<string, unknown>)[topField] !== undefined
      ? cloneValue((targetNode as unknown as Record<string, unknown>)[topField])
      : sourceNode && (sourceNode as unknown as Record<string, unknown>)[topField] !== undefined
        ? cloneValue((sourceNode as unknown as Record<string, unknown>)[topField])
        : topField === 'radii' || topField === 'strokeWeights'
          ? [0, 0, 0, 0]
          : topField === 'textStyle'
            ? {}
            : undefined
  if (baseValue === undefined) return
  if (path === 'textStyle.lineHeight' && typeof value === 'number' && Number.isFinite(value) && baseValue && typeof baseValue === 'object' && !Array.isArray(baseValue)) {
    const preserveKernelLineHeightPixels =
      !(overrideFields && Object.hasOwn(overrideFields, 'textStyle')) &&
      targetNode?.textStyle?.lineHeightPixels === value
    if (!preserveKernelLineHeightPixels) {
      const textObj = baseValue as Record<string, unknown>
      const isPixel = !!varDef?.scopes?.includes('LINE_HEIGHT') || value > 10
      if (isPixel) {
        const pixels = clampFinite(value, 0.1, 40960)
        const rawFs = overrideFields && typeof overrideFields.fontSize === 'number'
          ? overrideFields.fontSize
          : targetNode?.fontSize ?? sourceNode?.fontSize ?? 16
        const fontSize = Number.isFinite(rawFs) && rawFs >= 1 ? rawFs : 16
        textObj.lineHeightPixels = pixels
        textObj.lineHeightAuto = false
        textObj.lineHeight = clampFinite(pixels / fontSize, 0.1, 10)
      } else {
        delete textObj.lineHeightPixels
        textObj.lineHeight = clampFinite(value, 0.1, 10)
      }
    }
  } else {
    applyResolvedLeafToField(topField, baseValue, parts.slice(1), value)
  }
  if (overrideFields) overrideFields[topField] = baseValue
  if (targetNode) (targetNode as unknown as Record<string, unknown>)[topField] = cloneValue(baseValue)
}

function materializeStyleBoundPath(
  sys: DesignSystem,
  style: DesignSystem['styles'][string],
  path: string,
  value: string | number | boolean,
  varDef: Variable | undefined,
): void {
  const parts = path.split('.')
  if (style.kind === 'paint') {
    if (parts[0] === 'fills' && Array.isArray(style.value)) {
      applyResolvedLeafToField('fills', style.value, parts.slice(1), value)
    } else if (parts[0] === 'strokes' && Array.isArray(style.strokes)) {
      applyResolvedLeafToField('strokes', style.strokes, parts.slice(1), value)
    } else if (parts[0] === 'effects' && Array.isArray(style.effects)) {
      applyResolvedLeafToField('effects', style.effects, parts.slice(1), value)
    }
    return
  }
  if (style.kind === 'effect') {
    if (parts[0] === 'effects' && Array.isArray(style.value)) {
      applyResolvedLeafToField('effects', style.value, parts.slice(1), value)
    }
    return
  }
  if (style.kind === 'grid') {
    if (parts[0] === 'layoutGrids' && parts.length === 3 && /^\d+$/.test(parts[1]) && Array.isArray(style.value)) {
      const target = style.value[Number(parts[1])]
      if (target && typeof target === 'object') {
        applyLayoutGridBindingValue(target as Record<string, unknown>, parts[2], value)
      }
    }
    return
  }
  if (style.kind === 'text' && style.value && typeof style.value === 'object' && !Array.isArray(style.value)) {
    const textObj = style.value as Record<string, unknown>
    if (path === 'fills.0.color' && typeof value === 'string') {
      textObj.color = value
      return
    }
    if (path === 'fontSize') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        const clampedFs = clampFinite(value, 1, 4096)
        textObj.fontSize = clampedFs
        if (
          typeof textObj.lineHeightPixels === 'number' &&
          Number.isFinite(textObj.lineHeightPixels) &&
          !style.bindings?.['textStyle.lineHeight']
        ) {
          textObj.lineHeight = clampFinite(textObj.lineHeightPixels / clampedFs, 0.1, 10)
        }
      }
      return
    }
    if (path === 'textStyle.lineHeight') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        const isPixel = !!varDef?.scopes?.includes('LINE_HEIGHT') || value > 10
        if (isPixel) {
          const pixels = clampFinite(value, 0.1, 40960)
          let fontSize = typeof textObj.fontSize === 'number' && Number.isFinite(textObj.fontSize) && textObj.fontSize >= 1
            ? textObj.fontSize
            : 16
          const fsVarId = style.bindings?.fontSize
          if (fsVarId && Object.hasOwn(sys.variables, fsVarId)) {
            try {
              const resolvedFs = variableValue(sys, fsVarId, sys.activeModes)
              if (typeof resolvedFs === 'number' && Number.isFinite(resolvedFs)) {
                fontSize = clampFinite(resolvedFs, 1, 4096)
              }
            } catch (error) { void error }
          }
          textObj.lineHeightPixels = pixels
          textObj.lineHeightAuto = false
          textObj.lineHeight = clampFinite(pixels / fontSize, 0.1, 10)
        } else {
          delete textObj.lineHeightPixels
          textObj.lineHeight = clampFinite(value, 0.1, 10)
        }
      }
      return
    }
    if (path.startsWith('textStyle.') && parts.length === 2) {
      textObj[parts[1]] = typeof value === 'number' ? clampNumericBindingValue(path, value) : value
    }
  }
}

function materializeTextStyleOpacityConsumers(
  doc: DesignDocument,
  styleId: string,
  resolveForNode: (nodeId: string) => string | number | boolean,
  descendantByOrigin: ReadonlyMap<string, DesignNode>,
): void {
  for (const node of Object.values(doc.nodes)) {
    if (
      node.styleRefs?.textStyle === styleId &&
      !node.sketchTextStyleOverridden &&
      !node.bindings?.opacity &&
      !node.instanceOrigin
    ) {
      const val = resolveForNode(node.id)
      if (typeof val === 'number' && Number.isFinite(val)) node.opacity = clampFinite(val, 0, 1)
    }
    if (!node.instance?.overrides) continue
    for (const [key, fields] of Object.entries(node.instance.overrides)) {
      const refs = fields.styleRefs as Record<string, string> | undefined
      if (!refs || typeof refs !== 'object' || Array.isArray(refs) || refs.textStyle !== styleId) continue
      if (Object.hasOwn(fields, 'opacity')) continue
      const target = key === '$root' ? node : descendantByOrigin.get(`${node.id}\0${key}`)
      const val = resolveForNode(target?.id ?? node.id)
      if (typeof val === 'number' && Number.isFinite(val)) {
        const clamped = clampFinite(val, 0, 1)
        fields.opacity = clamped
        if (target) target.opacity = clamped
      }
    }
  }
}

/** Figma-compatible force delete: unbinds references cleanly (materializing
 * aliases/overrides) and deletes the variable in one atomic step. */
export function forceDeleteVariable(doc: DesignDocument, id: string) {
  const sys = doc.designSystem
  if (!sys || !Object.hasOwn(sys.variables, id)) return
  // Resolve every alias & binding materialization before mutating so a broken
  // alias chain fails closed without leaving partial edits behind.
  const replacements: Array<{ values: Record<string, VariableValue>; mode: string; value: string | number | boolean }> = []
  for (const [otherId, v] of Object.entries(sys.variables)) {
    if (otherId === id) continue
    for (const [mode, val] of Object.entries(v.values)) {
      if (typeof val === 'object' && val !== null && val.alias === id) {
        replacements.push({ values: v.values, mode, value: variableValue(sys, id, { ...sys.activeModes, [v.collection]: mode }) })
      }
    }
  }
  const overrideReplacements: Array<{ modes: Record<string, VariableValue>; mode: string; value: string | number | boolean }> = []
  for (const [colId, col] of Object.entries(sys.collections)) {
    if (!col.overrides) continue
    for (const [varId, modes] of Object.entries(col.overrides)) {
      if (varId === id || !modes || typeof modes !== 'object') continue
      for (const [mode, val] of Object.entries(modes)) {
        if (typeof val === 'object' && val !== null && val.alias === id) {
          overrideReplacements.push({
            modes,
            mode,
            value: variableValue(sys, id, { ...sys.activeModes, [colId]: mode }, new Set(), colId),
          })
        }
      }
    }
  }
  const parents = allParents(doc)
  const descendantByOrigin = new Map<string, DesignNode>()
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.instanceOrigin) {
      const originKey = `${candidate.instanceOrigin.owner}\0${candidate.instanceOrigin.key}`
      if (!descendantByOrigin.has(originKey)) descendantByOrigin.set(originKey, candidate)
    }
  }
  const resolvedCache = new Map<string, string | number | boolean>()
  const resolveForNode = (nodeId: string): string | number | boolean => {
    if (resolvedCache.has(nodeId)) return resolvedCache.get(nodeId) as string | number | boolean
    const value = variableValue(sys, id, effectiveVariableModesForNode(doc, nodeId, parents))
    resolvedCache.set(nodeId, value)
    return value
  }
  // Pre-resolve every referenced node/override/style binding before mutating so a
  // broken alias fails closed atomically.
  for (const node of Object.values(doc.nodes)) {
    if (node.bindings && Object.entries(node.bindings).some(([path, target]) => !isSketchLayoutReceiptBinding(path) && target === id)) resolveForNode(node.id)
    if (node.instance?.overrides) {
      for (const [key, fields] of Object.entries(node.instance.overrides)) {
        const bindings = fields.bindings as Record<string, string> | undefined
        if (bindings && typeof bindings === 'object' && !Array.isArray(bindings) && Object.entries(bindings).some(([path, target]) => !isSketchLayoutReceiptBinding(path) && target === id)) {
          const target = key === '$root' ? node : descendantByOrigin.get(`${node.id}\0${key}`)
          resolveForNode(target?.id ?? node.id)
        }
      }
    }
  }
  const styleEntriesWithId = Object.entries(sys.styles).filter(
    ([, style]) => !!style.bindings && Object.values(style.bindings).includes(id),
  )
  const styleResolvedVal = styleEntriesWithId.length ? variableValue(sys, id, sys.activeModes) : undefined
  for (const [styleId, style] of styleEntriesWithId) {
    if (style.kind === 'text' && style.bindings?.opacity === id) {
      for (const node of Object.values(doc.nodes)) {
        if (node.styleRefs?.textStyle === styleId && !node.sketchTextStyleOverridden && !node.bindings?.opacity && !node.instanceOrigin) {
          resolveForNode(node.id)
        }
        if (node.instance?.overrides) {
          for (const [key, fields] of Object.entries(node.instance.overrides)) {
            const refs = fields.styleRefs as Record<string, string> | undefined
            if (refs && typeof refs === 'object' && !Array.isArray(refs) && refs.textStyle === styleId && !Object.hasOwn(fields, 'opacity')) {
              const target = key === '$root' ? node : descendantByOrigin.get(`${node.id}\0${key}`)
              resolveForNode(target?.id ?? node.id)
            }
          }
        }
      }
    }
  }

  for (const replacement of replacements) replacement.values[replacement.mode] = replacement.value
  for (const replacement of overrideReplacements) replacement.modes[replacement.mode] = replacement.value
  for (const col of Object.values(sys.collections)) {
    if (!col.overrides) continue
    delete col.overrides[id]
    for (const [varId, modes] of Object.entries(col.overrides)) {
      if (!modes || typeof modes !== 'object') continue
      if (!Object.keys(modes).length) delete col.overrides[varId]
    }
    if (!Object.keys(col.overrides).length) delete col.overrides
  }

  // Snapshot original master bindings before stripping `id` from nodes so
  // instance overrides know whether the master carried `id` or other bindings.
  const sourceRemainingBindings = new Map<string, Record<string, string>>()
  const sourceHadIdBinding = new Map<string, Set<string>>()
  for (const node of Object.values(doc.nodes)) {
    if (!node.bindings) continue
    const remaining: Record<string, string> = {}
    const owned = new Set<string>()
    for (const [k, target] of Object.entries(node.bindings)) {
      if (!isSketchLayoutReceiptBinding(k) && target === id) owned.add(k)
      else remaining[k] = target
    }
    sourceRemainingBindings.set(node.id, remaining)
    if (owned.size) sourceHadIdBinding.set(node.id, owned)
  }

  const deletedVar = sys.variables[id]
  const handledByOverrides = new Set<string>()
  // 1. Materialize and strip instance override bindings first while target nodes
  // still carry their current resolved fields.
  for (const node of Object.values(doc.nodes)) {
    if (!node.instance?.overrides) continue
    for (const [key, fields] of Object.entries(node.instance.overrides)) {
      const bindings = fields.bindings as Record<string, string> | undefined
      if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) continue
      const matchedPaths = Object.entries(bindings)
        .filter(([path, target]) => !isSketchLayoutReceiptBinding(path) && target === id)
        .map(([path]) => path)
        .sort(bindingMaterializationOrder)
      if (!matchedPaths.length) continue
      const targetNode = key === '$root' ? node : descendantByOrigin.get(`${node.id}\0${key}`)
      const sourceNode = key === '$root'
        ? doc.nodes[node.instance.componentId]
        : (targetNode?.instanceOrigin?.source ? doc.nodes[targetNode.instanceOrigin.source] : undefined) ??
          findTemplateSourceNode(doc, node.instance.componentId, key)
      const resolvedVal = resolveForNode(targetNode?.id ?? node.id)
      for (const path of matchedPaths) {
        materializeBoundPath(path, resolvedVal, targetNode, sourceNode, fields, node, key, deletedVar)
        handledByOverrides.add(`${node.id}\0${key}\0${path}`)
        delete bindings[path]
      }
      const masterRemaining = sourceNode ? (sourceRemainingBindings.get(sourceNode.id) ?? {}) : {}
      if (sameBindingMap(bindings, masterRemaining)) delete fields.bindings
      if (!Object.keys(fields).length) delete node.instance.overrides[key]
    }
  }
  // 2. Materialize and strip direct node bindings (non-instance nodes, plus
  // placement-only `componentOverrides.*` or unrecorded instance bindings).
  for (const node of Object.values(doc.nodes)) {
    if (!node.bindings) continue
    const matchedPaths = Object.entries(node.bindings)
      .filter(([path, target]) => !isSketchLayoutReceiptBinding(path) && target === id)
      .map(([path]) => path)
      .sort(bindingMaterializationOrder)
    if (!matchedPaths.length) continue
    const resolvedVal = resolveForNode(node.id)
    const owner = node.instanceOrigin
      ? doc.nodes[node.instanceOrigin.owner]
      : (node.instance ? node : undefined)
    const key = node.instanceOrigin?.key ?? (node.instance ? '$root' : undefined)
    const sourceNode = node.instanceOrigin
      ? doc.nodes[node.instanceOrigin.source]
      : (node.instance ? doc.nodes[node.instance.componentId] : undefined)
    for (const path of matchedPaths) {
      if (owner && key && handledByOverrides.has(`${owner.id}\0${key}\0${path}`)) {
        delete node.bindings[path]
        continue
      }
      if (node.instance && !node.instanceOrigin && path.startsWith(COMPONENT_PROPERTY_BINDING_PREFIX)) {
        materializeBoundPath(path, resolvedVal, node, sourceNode, undefined, node, '$root', deletedVar)
      } else if (!owner) {
        materializeBoundPath(path, resolvedVal, node, undefined, undefined, undefined, undefined, deletedVar)
      } else if (key && sourceNode && !sourceHadIdBinding.get(sourceNode.id)?.has(path)) {
        const existingOverride = owner.instance?.overrides?.[key]
        const nextFields: Record<string, unknown> = existingOverride ?? (owner.instance ? (owner.instance.overrides[key] = {}) : {})
        materializeBoundPath(path, resolvedVal, node, sourceNode, nextFields, owner, key, deletedVar)
        if (owner.instance && !Object.keys(nextFields).length) delete owner.instance.overrides[key]
      }
      delete node.bindings[path]
    }
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  for (const [styleId, style] of styleEntriesWithId) {
    if (!style.bindings) continue
    const matchedPaths = Object.entries(style.bindings)
      .filter(([, target]) => target === id)
      .map(([path]) => path)
      .sort((a, b) => (a === 'fontSize' ? -1 : b === 'fontSize' ? 1 : 0))
    for (const path of matchedPaths) {
      if (styleResolvedVal !== undefined) {
        if (style.kind === 'text' && path === 'opacity') {
          materializeTextStyleOpacityConsumers(doc, styleId, resolveForNode, descendantByOrigin)
        } else {
          materializeStyleBoundPath(sys, style, path, styleResolvedVal, deletedVar)
        }
      }
      delete style.bindings[path]
    }
    if (!Object.keys(style.bindings).length) delete style.bindings
  }
  for (const { action } of actions(doc)) {
    if (action.transitionDurationVar === id) delete action.transitionDurationVar
    if (action.transitionEasingVar === id) delete action.transitionEasingVar
  }
  prunePrototypeActions(doc, action => actionUsesVariable(action, id), event => event.condition?.variable === id, id)
  delete sys.variables[id]
  deleteDtcgVariableMetadata(sys, id)
  syncSketchSwatchTables(doc)
}
export function forceDeleteVariableCollection(doc: DesignDocument, id: string) {
  const sys = doc.designSystem
  if (!sys || !Object.hasOwn(sys.collections, id)) return
  const targetCollection = sys.collections[id]
  const memberIds = Object.entries(sys.variables).filter(([, v]) => v.collection === id).map(([vid]) => vid)
  for (const vid of memberIds) forceDeleteVariable(doc, vid)
  prunePrototypeActions(doc, action => action.targetVariableSetId === id || action.targetVariableSetKey === id)
  for (const [childId, col] of Object.entries(sys.collections)) {
    if (col === targetCollection || col.extendsCollectionId !== id) continue
    delete col.extendsCollectionId
    delete col.overrides
    deleteDtcgCollectionMetadata(sys, childId)
  }
  for (const page of doc.pages) {
    if (page.variableModes && Object.hasOwn(page.variableModes, id)) {
      delete page.variableModes[id]
      if (!Object.keys(page.variableModes).length) delete page.variableModes
    }
  }
  for (const node of Object.values(doc.nodes)) {
    if (node.variableModes && Object.hasOwn(node.variableModes, id)) {
      delete node.variableModes[id]
      if (!Object.keys(node.variableModes).length) delete node.variableModes
    }
    if (node.instance?.overrides) {
      for (const [key, fields] of Object.entries(node.instance.overrides)) {
        const vm = fields.variableModes as Record<string, string> | undefined
        if (vm && Object.hasOwn(vm, id)) delete vm[id]
        if (vm && typeof vm === 'object' && !Array.isArray(vm) && !Object.keys(vm).length) delete fields.variableModes
        if (!Object.keys(fields).length) delete node.instance.overrides[key]
      }
    }
  }
  delete sys.collections[id]
  delete sys.activeModes[id]
  deleteDtcgCollectionMetadata(sys, id)
  // Prune overrides in remaining descendant collections that targeted variables
  // from ancestors above the deleted collection (e.g. GP -> P -> C -> GC when
  // deleting P leaves GC extending C without GP in its ancestor chain).
  const colDtcgTable = sys.sketchContainers?.[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  for (const [cid, col] of Object.entries(sys.collections)) {
    const ancestors = new Set<string>()
    const seen = new Set<string>([cid])
    let parentId = col.extendsCollectionId
    while (parentId && Object.hasOwn(sys.collections, parentId) && !seen.has(parentId)) {
      seen.add(parentId)
      ancestors.add(parentId)
      parentId = sys.collections[parentId].extendsCollectionId
    }
    if (col.overrides) {
      for (const varId of Object.keys(col.overrides)) {
        const targetVar = sys.variables[varId]
        if (!targetVar || !ancestors.has(targetVar.collection)) delete col.overrides[varId]
      }
      if (!Object.keys(col.overrides).length) delete col.overrides
    }
    if (isPlainRecord(colDtcgTable) && Object.hasOwn(colDtcgTable, cid)) {
      const byCol = colDtcgTable[cid]
      if (isPlainRecord(byCol)) {
        for (const varId of Object.keys(byCol)) {
          const targetVar = sys.variables[varId]
          if (!targetVar || !ancestors.has(targetVar.collection)) delete byCol[varId]
        }
      }
    }
  }
  pruneDtcgTokenTables(sys)
  syncSketchSwatchTables(doc)
}
function pruneVariableModeFromCollection(doc: DesignDocument, id: string, mode: string): void {
  const sys = doc.designSystem
  if (!sys || !Object.hasOwn(sys.collections, id)) return
  const c = sys.collections[id]
  if (c.overrides) {
    for (const [varId, modes] of Object.entries(c.overrides)) {
      if (!modes || typeof modes !== 'object') continue
      if (Object.hasOwn(modes, mode)) delete modes[mode]
      if (!Object.keys(modes).length) delete c.overrides[varId]
    }
    if (!Object.keys(c.overrides).length) delete c.overrides
  }
  if (!c.modes.includes(mode) || c.modes.length <= 1) {
    deleteDtcgModeMetadata(sys, id, mode, false)
    return
  }
  const fallback = c.modes.find(m => m !== mode) ?? c.modes[0]
  if (c.defaultMode === mode) c.defaultMode = fallback
  if (sys.activeModes[id] === mode) sys.activeModes[id] = fallback
  for (const page of doc.pages) {
    if (page.variableModes?.[id] === mode) {
      delete page.variableModes[id]
      if (!Object.keys(page.variableModes).length) delete page.variableModes
    }
  }
  for (const node of Object.values(doc.nodes)) {
    if (node.variableModes?.[id] === mode) {
      delete node.variableModes[id]
      if (!Object.keys(node.variableModes).length) delete node.variableModes
    }
    if (node.instance?.overrides) {
      for (const [key, fields] of Object.entries(node.instance.overrides)) {
        const vm = fields.variableModes as Record<string, string> | undefined
        if (vm?.[id] === mode) delete vm[id]
        if (vm && typeof vm === 'object' && !Array.isArray(vm) && !Object.keys(vm).length) delete fields.variableModes
        if (!Object.keys(fields).length) delete node.instance.overrides[key]
      }
    }
  }
  remapDeletedPrototypeMode(doc, id, mode, fallback)
  c.modes = c.modes.filter(m => m !== mode)
  for (const v of Object.values(sys.variables)) if (v.collection === id) delete v.values[mode]
  deleteDtcgModeMetadata(sys, id, mode, true)
}

export function forceDeleteVariableMode(doc: DesignDocument, id: string, mode: string) {
  const c = collection(doc, id)
  if (!c.modes.includes(mode) || c.modes.length <= 1) return
  const sys = doc.designSystem
  if (!sys) return
  for (const targetId of collectionSubtreeIds(sys, id)) pruneVariableModeFromCollection(doc, targetId, mode)
  syncSketchSwatchTables(doc)
}
export function parseVariableLiteral(kind: VariableKind, value: string, managed = false): string | number | boolean {
  if (kind === 'number' || kind === 'timing') {
    const text = kind === 'timing' ? value.trim().replace(/\s*ms$/i, '') : value.trim()
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) || !Number.isFinite(Number(text)) ||
        Math.abs(Number(text)) > 1e7 || (kind === 'timing' && Number(text) < 0))
      throw new Error('请输入 -10000000 至 10000000 的有限数值')
    return Number(text)
  }
  if (kind === 'easing' && !isPrototypeEasing(value.trim())) throw new Error('请输入有效的缓动名称或贝塞尔曲线')
  if (kind === 'easing') return value.trim()
  if (kind === 'boolean') { if (!['true', 'false'].includes(value)) throw new Error('布尔值必须为 true 或 false'); return value === 'true' }
  if (kind === 'color' && !validColor(value, managed)) throw new Error('请输入 #RRGGBB 或文档支持的 color() 颜色')
  if (utf8ByteLength(value) > 100000) throw new Error('文字超过 100000 字节')
  return value
}
export function setVariableCell(doc: DesignDocument, id: string, mode: string, value: VariableValue) {
  const v = variable(doc, id), c = collection(doc, v.collection)
  if (!c.modes.includes(mode)) throw new Error('变量模式不存在')
  if (typeof value === 'object') {
    if (!value || Array.isArray(value) || !Object.hasOwn(value,'alias') || typeof value.alias !== 'string')
      throw new Error('无效的变量别名')
    const target = variable(doc, value.alias)
    if (target.kind !== v.kind || value.alias === id) throw new Error('别名必须引用其他同类型变量')
    const system = doc.designSystem
    if (!system) throw new Error('变量集合不存在')
    variableValue(system, value.alias, { ...system.activeModes, [v.collection]:mode }, new Set([id]))
    const prev = v.values[mode]
    v.values[mode] = { alias: value.alias }
    if (hasAliasCycleWithOverrides(system)) {
      v.values[mode] = prev
      throw new Error('变量别名循环或超过 64 层')
    }
  } else v.values[mode] = parseVariableLiteral(v.kind, String(value), !!doc.colorManagement)
  if (doc.designSystem) pruneStaleDtcgCellMetadata(doc.designSystem, id, mode, v.values[mode])
  syncSketchSwatchTables(doc)
}
/** Resolve the edited column, not the document's active mode. Other collections
 * retain their own active/default modes, matching the kernel's context semantics. */
export function materializeVariableCell(doc: DesignDocument, id: string, mode: string) {
  const v = variable(doc, id), s = doc.designSystem!
  setVariableCell(doc, id, mode, variableValue(s, id, { ...s.activeModes, [v.collection]: mode }))
}
export function variableIndex(system: DesignSystem, inOrder = false) {
  const byCollection = new Map<string, [string, Variable][]>(), byKind = new Map<VariableKind, [string, Variable][]>()
  for (const entry of Object.entries(system.variables)) {
    const [, v] = entry
    const collection = byCollection.get(v.collection) || []; collection.push(entry); byCollection.set(v.collection, collection)
    const kind = byKind.get(v.kind) || []; kind.push(entry); byKind.set(v.kind, kind)
  }
  if (!inOrder) for (const list of byCollection.values()) list.sort((a, b) => a[1].name.localeCompare(b[1].name) || a[0].localeCompare(b[0]))
  return { byCollection, byKind }
}
export function variableGroup(value: string) { const at = value.lastIndexOf('/'); return at < 0 ? '未分组' : value.slice(0, at) || '未分组' }
export const NUMBER_BINDING_PATHS = ['width', 'height', 'opacity', 'fontSize', 'cornerRadius', 'layout.gap', 'layout.lineGap', 'textStyle.weight', 'textStyle.lineHeight', 'textStyle.letterSpacing', 'textStyle.paragraphSpacing', 'textStyle.paragraphIndent', 'sizing.minWidth', 'sizing.maxWidth', 'sizing.minHeight', 'sizing.maxHeight'] as const
/** Kinds a property can bind. Text content accepts string and number variables. */
function supportedBindingKinds(path: string): VariableKind[] | undefined {
  if (path.startsWith(VARIANT_BINDING_PREFIX)) {
    if (variantBindingAxis(path) === undefined) return
    return ['string', 'number', 'boolean']
  }
  if (isFillColorPath(path) || isFillStopColorPath(path) || TEXT_RUN_COLOR_RE.test(path) || isStrokeColorPath(path) || isStrokeStopColorPath(path) || isEffectColorPath(path) || isEffectGlassTintPath(path) || isLayoutGridColorPath(path)) return ['color']
  if (path === 'text') return ['string', 'number']
  if (path === 'textStyle.fontId') return ['string']
  if (COMPONENT_OVERRIDE_RE.test(path)) return ['string', 'boolean', 'number']
  if (path === 'visible') return ['boolean']
  if (NUMBER_BINDING_PATHS.some(candidate => candidate === path) || isFillOpacityPath(path) || isStrokeOpacityPath(path) || numericEffectPath(path) || isLayoutGridFloatPath(path) || isStrokeWidthPath(path) || /^strokeWeights\.[0-3]$/.test(path) || /^radii\.[0-3]$/.test(path) || /^layout\.padding\.[0-3]$/.test(path)) return ['number']
}
export function bindingKindsForProperty(path: string): VariableKind[] {
  const kinds = supportedBindingKinds(path)
  if (kinds) return kinds
  throw new Error(`Unsupported variable binding path: ${path}`)
}
export function validVariableDescription(value: string) {
  const text = value.replace(/\r\n/g, '\n')
  return utf8ByteLength(text) <= 4096 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
}
export function validVariableCode(value: string) {
  return utf8ByteLength(value) <= 256 && !/[\u0000-\u001f\u007f]/.test(value)
}
export function setVariableDescription(doc: DesignDocument, id: string, value: string) {
  const v = variable(doc, id), next = value.replace(/\r\n/g, '\n')
  if (!validVariableDescription(next)) throw new Error('描述不能包含控制字符或超过 4096 字节')
  if (next) v.description = next
  else delete v.description
  syncSketchSwatchTables(doc)
}
export function setVariableCodeSyntax(doc: DesignDocument, id: string, platform: 'WEB' | 'ANDROID' | 'iOS', value: string) {
  const v = variable(doc, id), next = value.trim()
  if (!validVariableCode(next)) throw new Error('代码名不能包含控制字符或超过 256 字节')
  const syntax = { ...v.codeSyntax }
  if (next) syntax[platform] = next
  else delete syntax[platform]
  if (syntax.WEB || syntax.ANDROID || syntax.iOS) v.codeSyntax = syntax
  else delete v.codeSyntax
}

export function setVariableHiddenFromPublishing(doc: DesignDocument, id: string, hidden: boolean) {
  const current = variable(doc, id)
  if (hidden) current.hiddenFromPublishing = true
  else delete current.hiddenFromPublishing
  syncSketchSwatchTables(doc)
}
export function setVariableCollectionHiddenFromPublishing(doc: DesignDocument, id: string, hidden: boolean) {
  const current = collection(doc, id)
  if (hidden) current.hiddenFromPublishing = true
  else delete current.hiddenFromPublishing
  syncSketchSwatchTables(doc)
}
