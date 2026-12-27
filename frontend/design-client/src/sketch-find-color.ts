import { displayColorHex, validColor } from './color'
import { convertEncoded, formatHex, parseCssFunctionColor, parsePickerColor } from './color-field'
import { createSketchSwatch } from './sketch-swatch'
import { resolveCollectionVariableValue, variableValue, type DesignSystem } from './design-system'
import type { Editor } from './engine'
import { allParents, type ParentMap } from './geometry'
import type { DesignDocument, DesignNode, Paint } from './model'
import { protectedPageIds } from './fig-document'
import { interfacePreference } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { immutableDocument } from './immutable-document'
import { hasControlCharacters } from './shared/text'

export type ColorChoice = { color: string; opacity: number; variable?: string }
export type DocumentColorChoice = { key: string; color: string; label: string; variable?: string }

const FIND_COLOR_MESSAGES = {
  en: {
    undoLabel: 'Find and Replace Color',
    sourceColorChanged: 'Original layer colors have changed',
  },
  'zh-CN': {
    undoLabel: '查找并替换颜色',
    sourceColorChanged: '原始图层颜色已变化',
  },
} as const

const resolveLocale = (locale: string | undefined): 'en' | 'zh-CN' =>
  typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim()) ? 'en' : 'zh-CN'

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

/** Readable label for a document color choice (#3591, #3593): keep stored
 * colors untouched, but show authored sRGB color(srgb ...) values as hex,
 * with an 8th alpha byte for translucent colors. Colors outside that range or
 * unsupported spaces keep their authored text instead of misrepresenting them. */
export function documentColorLabel(color: string): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)
  if (hex) return `#${hex[1].toLowerCase()}`
  const opaque = displayColorHex(color)
  if (opaque) return opaque.toLowerCase()
  const parsed = parsePickerColor(color)
  if (!parsed) return color
  const rgb = parsed.space === 'srgb' ? parsed.rgb : convertEncoded(parsed.rgb, 'display-p3', 'srgb')
  if (!rgb.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 1)) return color
  const base = formatHex([rgb[0] * 255, rgb[1] * 255, rgb[2] * 255])
  if (parsed.alpha === undefined || parsed.alpha >= 0.999) return base
  const alpha = Math.round(Math.max(0, Math.min(1, parsed.alpha)) * 255).toString(16).padStart(2, '0')
  return alpha === 'ff' ? base : base + alpha
}

/** Colors a person can pick in Find & Replace: color variables, then colors
 * already used on non-library pages. Hidden and locked layers stay included. */
export function availableSketchColor(system: DesignSystem, id: string) {
  const v = Object.hasOwn(system.variables,id) ? system.variables[id] : undefined
  return v?.kind === 'color' && Object.hasOwn(system.collections,v.collection) &&
    !!system.collections[v.collection] && (v.scopes === undefined || v.scopes.length > 0)
}

export function documentColorChoices(doc: DesignDocument): DocumentColorChoice[] {
  const system = doc.designSystem
  const choices: DocumentColorChoice[] = []
  const seen = new Set<string>()
  // Many distinct source colors can round to the same hex label. Remember
  // the next suffix and reserve generated labels alongside authored names.
  const nextSuffix = new Map<string, number>()
  const uniqueLabel = (label: string) => {
    let index = nextSuffix.get(label)
    if (index === undefined) {
      nextSuffix.set(label, 2)
      return label
    }
    let next: string
    do {
      next = `${label} (${index++})`
    } while (nextSuffix.has(next))
    nextSuffix.set(label, index)
    nextSuffix.set(next, 2)
    return next
  }
  const normalizeColor = (color: string) => (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(color) ? color.toLowerCase() : color)
  if (system) {
    for (const [id, variable] of Object.entries(system.variables)) {
      if (!availableSketchColor(system,id)) continue
      let color = ''
      try { color = String(variableValue(system, id)) } catch (error) { void error; continue }
      if (!color) continue
      const normalized = normalizeColor(color)
      const collection = system.collections[variable.collection]?.name
      const label = collection ? `${collection} / ${variable.name}` : variable.name
      const key = `var:${id}`
      if (seen.has(key)) continue
      seen.add(key)
      choices.push({ key, color: normalized, variable: id, label: uniqueLabel(label) })
    }
    for (const [colId, col] of Object.entries(system.collections)) {
      if (!col.extendsCollectionId || !col.overrides) continue
      const activeMode = Object.hasOwn(system.activeModes, colId) ? system.activeModes[colId] : col.defaultMode
      for (const [varId, modeMap] of Object.entries(col.overrides)) {
        const variable = system.variables[varId]
        if (!availableSketchColor(system,varId) || !modeMap) continue
        const modesToInspect = [
          ...(Object.hasOwn(modeMap, activeMode) ? [activeMode] : []),
          ...col.modes.filter(mode => mode !== activeMode && Object.hasOwn(modeMap, mode)),
        ]
        for (const mode of modesToInspect) {
          let resolved = ''
          try {
            const modes = mode === activeMode ? system.activeModes : { ...system.activeModes, [colId]: mode }
            resolved = String(resolveCollectionVariableValue(system, colId, varId, modes))
          } catch (error) {
            void error
            continue
          }
          if (!resolved) continue
          const normalized = normalizeColor(resolved)
          const key = `color:${normalized}`
          if (seen.has(key)) continue
          seen.add(key)
          const label = mode === activeMode
            ? `${col.name} / ${variable.name}`
            : `${col.name} (${mode}) / ${variable.name}`
          choices.push({ key, color: normalized, label: uniqueLabel(label) })
        }
      }
    }
  }
  const hiddenPages = excludedPageIds(doc)
  const add = (color: string | undefined) => {
    if (!color) return
    const normalized = normalizeColor(color)
    const key = `color:${normalized}`
    if (seen.has(key)) return
    seen.add(key)
    choices.push({ key, color: normalized, label: uniqueLabel(documentColorLabel(normalized)) })
  }
  const visited = new Set<string>()
  const visit = (id: string) => {
    if (visited.has(id)) return
    visited.add(id)
    const node = doc.nodes[id]
    if (!node) return
    if (node.instance || node.instanceOrigin) {
      if (node.instance && !node.instanceOrigin && node.instance.slotContents) {
        for (const roots of Object.values(node.instance.slotContents)) {
          for (const rootId of roots) visit(rootId)
        }
      }
      return
    }
    slots(node, (_path, slot) => add(slot.color))
    node.children.forEach(visit)
  }
  for (const page of doc.pages) if (!hiddenPages.has(page.id)) page.children.forEach(visit)
  return choices
}
export type FindColorOptions = {
  create?: string
  find: ColorChoice; replace: ColorChoice; allOpacities:boolean; preserveOpacity:boolean
}
type Slot = {
  color?: string
  opacity?: number
  writeColor?: (color: string) => void
  writeOpacity?: (opacity: number) => void
  writeColorWithOpacity?: (color: string, opacity: number, space: string) => void
}
type Change = { id:string; path:string; next:ColorChoice }

function excludedPageIds(doc: DesignDocument): Set<string> {
  return protectedPageIds(doc)
}

function variableAcceptsColor(system: DesignSystem, variableId: string, color: string): boolean {
  const variable = system.variables[variableId]
  if (!availableSketchColor(system,variableId)) return false
  const normalize = (value: string) => {
    const expanded = normalizedInput(value)
    return /^#[0-9a-f]{6}$/i.test(expanded) ? expanded.toLowerCase() : expanded
  }
  const expected = normalize(color)
  try {
    if (normalize(String(variableValue(system, variableId))) === expected) return true
  } catch (error) {
    void error
  }
  const baseCollection = system.collections[variable.collection]
  if (baseCollection) {
    for (const mode of baseCollection.modes) {
      try {
        const resolved = String(variableValue(system, variableId, { ...system.activeModes, [variable.collection]: mode }))
        if (normalize(resolved) === expected) return true
      } catch (error) {
        void error
      }
    }
  }
  for (const [colId, col] of Object.entries(system.collections)) {
    if (!col.extendsCollectionId || !col.overrides) continue
    const modeMap = col.overrides[variableId]
    if (!modeMap) continue
    for (const mode of col.modes) {
      if (!Object.hasOwn(modeMap, mode)) continue
      try {
        const resolved = String(resolveCollectionVariableValue(system, colId, variableId, { ...system.activeModes, [colId]: mode }))
        if (normalize(resolved) === expected) return true
      } catch (error) {
        void error
      }
    }
  }
  return false
}

const handlers = new WeakMap<Editor,()=>void>()
export function bindFindColor(editor:Editor, open:()=>void) {
  handlers.set(editor,open)
  return () => { if (handlers.get(editor)===open) handlers.delete(editor) }
}
export function requestFindColor(editor:Editor) {
  if (!editor.readOnly && interfacePreference.getSnapshot().uiMode==='sketch' && !editor.state.busy &&
      !editor.interactionActive && commitPendingEdits(editor)) handlers.get(editor)?.()
}

// CSS input is normalized at the Find/Replace boundary. Keep the document
// grammar unchanged and preserve fractional channels without hex rounding.
function normalizedInput(color: string) {
  if (typeof color !== 'string' || color.length > 256) return ''
  const shortHex = /^#([0-9a-f]{3}|[0-9a-f]{4})$/i.exec(color)
  if (shortHex) return '#' + [...shortHex[1].toLowerCase()].map(digit => digit + digit).join('')
  if (!/^rgba?\(/i.test(color) && !(color.startsWith('color(') && color.includes('%'))) return color
  const parsed = parseCssFunctionColor(color)
  if (!parsed) return ''
  return 'color(' + parsed.space + ' ' + parsed.rgb.join(' ') +
    (parsed.alpha === undefined ? '' : ' / ' + parsed.alpha) + ')'
}

function rgba(color:string, documentSpace:string) {
  color = normalizedInput(color)
  if (color.startsWith('#')) {
    const hex = color.slice(1)
    return {
      space:documentSpace, channels:[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255),
      alpha: hex.length >= 8 ? parseInt(hex.slice(6,8),16)/255 : 1,
    }
  }
  const [space,r,g,b,alpha] = color.slice(6,-1).replace('/',' ').trim().split(/\s+/)
  return {space, channels:[Number(r),Number(g),Number(b)], alpha:Number(alpha??1)}
}

function validColorChoice(value:string, managed:boolean) {
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) || validColor(value, managed)
}

function canonicalReplaceColor(color:string, space:string):string {
  const match=/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color)
  if(!match) return color
  const alpha=parseInt(match[4],16)/255
  if(alpha>=1) return `#${match[1]}${match[2]}${match[3]}`.toLowerCase()
  return `color(${space} ${[match[1],match[2],match[3]].map(part=>parseInt(part,16)/255).join(' ')} / ${alpha})`
}

function slots(n:DesignNode, visit:(path:string, slot:Slot, bindable:boolean)=>void) {
  const paint = (p:Paint, path:string) => {
    if (p.kind==='solid') visit(path+'.color',p,true)
    if (['linear','radial','angular','diamond'].includes(p.kind))
      p.stops.forEach((stop,i)=>{
        const stopSlot = stop as Slot
        visit(
          path+'.stops.'+i+'.color',
          i === 0
            ? {
              color: stop.color,
              ...(stopSlot.opacity !== undefined
                ? { opacity: stopSlot.opacity, writeOpacity: opacity => { stopSlot.opacity = opacity } }
                : {}),
              writeColor: color => { stop.color = color; p.color = color },
            }
            : stopSlot,
          true,
        )
      })
    if (p.kind==='mesh' && p.mesh)
      p.mesh.points.forEach((pt,i)=>visit(path+'.mesh.points.'+i+'.color',pt,false))
  }
  n.fills.forEach((p,i)=>paint(p,'fills.'+i))
  n.strokes.forEach((s,i)=>paint(s.paint,'strokes.'+i+'.paint'))
  n.effects.forEach((e,i)=>{
    if (['shadow','inner-shadow','noise'].includes(e.kind)) visit('effects.'+i+'.color',e,true)
    if (e.kind==='glass') {
      if (e.glass?.tintColor) visit('effects.'+i+'.glass.tintColor',{
        color:e.glass.tintColor, writeColor:color=>{if(e.glass) e.glass.tintColor=color; e.color=color},
      },true)
      else if (e.glass?.material!=='clear' && e.color) visit('effects.'+i+'.color',{
        color:e.color, writeColor:color=>{e.color=color},
      },true)
    }
    const noise=e.noise
    if (noise?.secondaryColor) visit('effects.'+i+'.noise.secondaryColor',{
      color:noise.secondaryColor, opacity:e.opacity,
      writeColor:color=>{noise.secondaryColor=color},
      writeColorWithOpacity:(color,targetOpacity,space)=>{
        const dstColor = rgba(color, space)
        const effOpacity = e.opacity
        if (targetOpacity <= effOpacity + 1e-8 && effOpacity > 0) {
          const intrinsicAlpha = Math.max(0, Math.min(1, targetOpacity / effOpacity))
          noise.secondaryColor = Math.abs(intrinsicAlpha - 1) <= 1e-8 && dstColor.alpha === 1
            ? color
            : `color(${dstColor.space} ${dstColor.channels.join(' ')} / ${intrinsicAlpha})`
          return
        }
        const primary = rgba(e.color, space)
        const nextPrimaryAlpha = targetOpacity > 0
          ? Math.max(0, Math.min(1, (primary.alpha * effOpacity) / targetOpacity))
          : 0
        if (Math.abs(nextPrimaryAlpha - primary.alpha) > 1e-8) {
          e.color = `color(${primary.space} ${primary.channels.join(' ')} / ${nextPrimaryAlpha})`
        }
        e.opacity = targetOpacity
        noise.secondaryColor = dstColor.alpha === 1
          ? color
          : `color(${dstColor.space} ${dstColor.channels.join(' ')} / 1)`
      },
    },false)
  })
  n.textRuns?.forEach((run,i)=>{if(run.color)visit('textRuns.'+i+'.color',run,true)})
  const extrusion = n.spatial?.pose?.extrusion
  if (extrusion?.color) visit('spatial.pose.extrusion.color', {
    color: extrusion.color,
    writeColor: color => { extrusion.color = color },
  }, false)
}

type ParsedRgba = { space: string; channels: number[]; alpha: number }
type ProjectedSlot = {
  id: string
  path: string
  color: string
  now: ParsedRgba
  before: number
  slotOpacity: number | undefined
  hasOpacityChannel: boolean
  locked: boolean
  shared: string | undefined
  bindingValue: string | undefined
  opacityBinding: string | undefined
  primaryNoiseColorBinding: string | undefined
  isNoiseSecondary: boolean
  channel: string
  bindable: boolean
}
type InstanceSlot = {
  bindingValue: string | undefined
  now: ParsedRgba
  before: number
}
type PlanEvent =
  | { kind: 'slot'; slot: ProjectedSlot }
  | { kind: 'instance'; slots: InstanceSlot[] }
type ColorPlanProjection = { events: PlanEvent[] }
const colorPlanProjections = new WeakMap<DesignDocument, ColorPlanProjection>()

function projectSlot(doc: DesignDocument, node: DesignNode, path: string, slot: Slot, bindable: boolean, locked: boolean, space: string) {
  if (!slot.color) return undefined
  const now = rgba(slot.color, space)
  const channel = path.split('.')[0]
  let shared: string | undefined = node.styleRefs?.[channel]
  if (channel === 'fills' && node.sketchLayerStyleOverridden) shared = undefined
  if (!shared && (channel === 'strokes' || channel === 'effects') && node.styleRefs?.fills && !node.sketchLayerStyleOverridden) {
    const fillStyle = doc.designSystem?.styles[node.styleRefs.fills]
    if (fillStyle?.kind === 'paint') {
      const ownsChannel = channel === 'strokes'
        ? (fillStyle.strokes?.length ?? 0) > 0
        : (fillStyle.effects?.length ?? 0) > 0
      if (ownsChannel) shared = node.styleRefs.fills
    }
  }
  if (!shared && node.kind === 'text' && (channel === 'fills' || channel === 'textRuns') &&
      node.styleRefs?.textStyle && !node.sketchTextStyleOverridden) {
    const textStyle = doc.designSystem?.styles[node.styleRefs.textStyle]
    if (textStyle?.kind === 'text') {
      const value = textStyle.value as { includeColor?: boolean; color?: string }
      if (value.includeColor !== false && typeof value.color === 'string' && value.color.length > 0) {
        shared = node.styleRefs.textStyle
      }
    } else if (channel === 'textRuns') {
      shared = node.styleRefs.textStyle
    }
  }
  const isNoiseSecondary = path.endsWith('.noise.secondaryColor')
  const opacityPath = isNoiseSecondary
    ? path.replace(/\.noise\.secondaryColor$/, '.opacity')
    : path.endsWith('.color')
      ? path.slice(0, -'.color'.length) + '.opacity'
      : undefined
  const primaryNoiseColorPath = isNoiseSecondary
    ? path.replace(/\.noise\.secondaryColor$/, '.color')
    : undefined
  return {
    id: node.id,
    path,
    color: slot.color,
    now,
    before: now.alpha * (slot.opacity ?? 1),
    slotOpacity: slot.opacity,
    hasOpacityChannel: slot.opacity !== undefined && (!slot.writeColor || !!slot.writeOpacity || !!slot.writeColorWithOpacity),
    locked,
    shared,
    bindingValue: node.bindings?.[path],
    opacityBinding: opacityPath ? node.bindings?.[opacityPath] : undefined,
    primaryNoiseColorBinding: primaryNoiseColorPath ? node.bindings?.[primaryNoiseColorPath] : undefined,
    isNoiseSecondary,
    channel,
    bindable,
  }
}

function slotHostChainLocked(doc: DesignDocument, rootId: string, ownerId: string, parents: ParentMap): boolean {
  const seen = new Set<string>()
  let at = parents.get(rootId)
  while (at && at !== ownerId && doc.nodes[at] && !seen.has(at)) {
    seen.add(at)
    if (doc.nodes[at].locked) return true
    at = parents.get(at)
  }
  return false
}

function buildColorPlanProjection(doc: DesignDocument, space: string): ColorPlanProjection {
  const events: PlanEvent[] = []
  const hiddenPages = excludedPageIds(doc)
  const parents = allParents(doc)
  const instanceSlots = (root: DesignNode): InstanceSlot[] => {
    const result: InstanceSlot[] = []
    const ownedSlotRoots = new Set(Object.values(root.instance?.slotContents ?? {}).flat())
    const stack = [root], seen = new Set<string>()
    while (stack.length) {
      const node = stack.pop()
      if (!node || seen.has(node.id)) continue
      seen.add(node.id)
      slots(node, (path, slot) => {
        if (!slot.color) return
        const now = rgba(slot.color, space)
        result.push({
          bindingValue: node.bindings?.[path],
          now,
          before: now.alpha * (slot.opacity ?? 1),
        })
      })
      for (const child of node.children) {
        if (ownedSlotRoots.has(child)) continue
        const next = doc.nodes[child]
        if (next) stack.push(next)
      }
    }
    return result
  }
  const visited = new Set<string>()
  const visit = (id: string, protectedParent: boolean) => {
    if (visited.has(id)) return
    visited.add(id)
    const n = doc.nodes[id]
    if (!n) return
    if (n.instance || n.instanceOrigin) {
      events.push({ kind: 'instance', slots: instanceSlots(n) })
      if (n.instance && !n.instanceOrigin && n.instance.slotContents) {
        const ownerLocked = protectedParent || n.locked
        for (const roots of Object.values(n.instance.slotContents)) {
          for (const rootId of roots) {
            visit(rootId, ownerLocked || slotHostChainLocked(doc, rootId, n.id, parents))
          }
        }
      }
      return
    }
    const locked = protectedParent || n.locked
    slots(n, (path, slot, bindable) => {
      const projected = projectSlot(doc, n, path, slot, bindable, locked, space)
      if (projected) events.push({ kind: 'slot', slot: projected })
    })
    n.children.forEach(child => visit(child, locked))
  }
  for (const page of doc.pages) if (!hiddenPages.has(page.id)) page.children.forEach(id => visit(id, false))
  return { events }
}

export function colorPlan(doc:DesignDocument, options:FindColorOptions) {
  const {allOpacities,preserveOpacity}=options
  const find={...options.find,color:normalizedInput(options.find.color)}
  const replacement={...options.replace,color:normalizedInput(options.replace.color)}
  const space=doc.colorManagement?.documentSpace ?? 'srgb'
  const system=doc.designSystem
  const changes:Change[]=[]
  let skipped=0
  for(const item of [find,replacement]) {
    if(!Number.isFinite(item.opacity) || item.opacity<0 || item.opacity>1 || !validColorChoice(item.color,!!doc.colorManagement))
      return {changes,skipped}
    if(item.variable && (!system || !variableAcceptsColor(system, item.variable, item.color))) return {changes,skipped}
  }
  const replace={...replacement,color:canonicalReplaceColor(replacement.color,space)}
  if (
    options.create !== undefined &&
    (!options.create.trim() || options.create.length > 120 ||
      hasControlCharacters(options.create) || hasLoneSurrogate(options.create) || replace.variable)
  ) return { changes, skipped }
  const makeBinding=!!(replace.variable||options.create)
  const src=rgba(find.color,space), dst=rgba(replace.color,space)
  let projection: ColorPlanProjection
  if (immutableDocument(doc)) {
    const cached = colorPlanProjections.get(doc)
    if (cached) projection = cached
    else { projection = buildColorPlanProjection(doc, space); colorPlanProjections.set(doc, projection) }
  } else {
    projection = buildColorPlanProjection(doc, space)
  }
  const matchesSlot = (bindingValue: string | undefined, now: ParsedRgba, before: number) => {
    if (bindingValue !== find.variable || !Number.isFinite(before) || !now.channels.every(Number.isFinite)) return false
    if (!find.variable && (src.space !== now.space || src.channels.some((v, i) => Math.abs(v - now.channels[i]) > 1e-8))) return false
    if (!allOpacities && Math.abs(before - src.alpha * find.opacity) > 1e-8) return false
    return true
  }
  for (const event of projection.events) {
    if (event.kind === 'instance') {
      if (event.slots.some(slot => matchesSlot(slot.bindingValue, slot.now, slot.before))) skipped++
      continue
    }
    const slot = event.slot
    if (!matchesSlot(slot.bindingValue, slot.now, slot.before)) continue
    const targetOpacity = preserveOpacity ? slot.before : dst.alpha * replace.opacity
    const needsOpacityChannel = Math.abs(dst.alpha - targetOpacity) > 1e-8
    const blocksBoundPrimaryNoise = slot.isNoiseSecondary &&
      !!slot.primaryNoiseColorBinding &&
      targetOpacity > (slot.slotOpacity ?? 1) + 1e-8
    if (slot.locked || slot.shared || slot.opacityBinding || blocksBoundPrimaryNoise ||
        (makeBinding && (!slot.bindable || dst.alpha < targetOpacity ||
          (needsOpacityChannel && !slot.hasOpacityChannel)))) { skipped++; continue }
    if (!options.create && find.variable === replace.variable && slot.now.space === dst.space &&
        dst.channels.every((v, i) => Math.abs(v - slot.now.channels[i]) <= 1e-8) &&
        Math.abs(targetOpacity - slot.before) <= 1e-8) continue
    let next: ColorChoice
    if (makeBinding) next = { ...replace, opacity: dst.alpha > 0 ? targetOpacity / dst.alpha : 1 }
    else if (slot.isNoiseSecondary) next = { color: replace.color, opacity: targetOpacity }
    else if (slot.slotOpacity !== undefined && dst.alpha === 1) next = { color: replace.color, opacity: targetOpacity }
    else next = { opacity: 1, color: targetOpacity === dst.alpha ? replace.color :
      `color(${dst.space} ${dst.channels.join(' ')} / ${targetOpacity})` }
    changes.push({ id: slot.id, path: slot.path, next })
  }
  return { changes, skipped }
}

export function replaceDocumentColors(editor:Editor, snapshot:DesignDocument, options:FindColorOptions):boolean {
  if(editor.readOnly || interfacePreference.getSnapshot().uiMode!=='sketch' || editor.interactionActive || editor.state.busy ||
    !commitPendingEdits(editor) || editor.state.doc!==snapshot) return false
  const rows=colorPlan(snapshot,options).changes
  if (!rows.length) return false
  const byLayer=new Map<string,Map<string,ColorChoice>>()
  for(const row of rows){
    const fields=byLayer.get(row.id)??new Map<string,ColorChoice>()
    fields.set(row.path,row.next)
    byLayer.set(row.id,fields)
  }
  const messages = FIND_COLOR_MESSAGES[resolveLocale(interfacePreference.getSnapshot().locale)]
  return editor.change(messages.undoLabel,draft=>{
    const draftSpace = draft.colorManagement?.documentSpace ?? 'srgb'
    const created=options.create && createSketchSwatch(draft,options.create,canonicalReplaceColor(normalizedInput(options.replace.color),draftSpace))
    for(const [id,fields] of byLayer){
      const n=draft.nodes[id]
      if(!n) throw new Error(messages.sourceColorChanged)
      slots(n,(path,slot,bindable)=>{
        const next=fields.get(path)
        if(!next) return
        if(slot.writeColorWithOpacity) slot.writeColorWithOpacity(next.color,next.opacity,draftSpace)
        else {
          if(slot.writeColor) slot.writeColor(next.color)
          else slot.color=next.color
          if(slot.writeOpacity) slot.writeOpacity(next.opacity)
          else if(slot.opacity!==undefined && !slot.writeColor) slot.opacity=next.opacity
        }
        const bound=created || next.variable
        if(bound && bindable) (n.bindings??={})[path]=bound
        else if(n.bindings) {
          delete n.bindings[path]
          if(!Object.keys(n.bindings).length) delete n.bindings
        }
        if(path.endsWith('.glass.tintColor') && n.bindings) {
          delete n.bindings[path.slice(0,-'.glass.tintColor'.length)+'.color']
          if(!Object.keys(n.bindings).length) delete n.bindings
        }
        fields.delete(path)
      })
      if(fields.size) throw new Error(messages.sourceColorChanged)
    }
  }).status==='committed'
}
