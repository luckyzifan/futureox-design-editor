import { displayColorHex, validColor } from './color'
import { convertEncoded, formatHex, parsePickerColor } from './color-field'
import { createSketchSwatch } from './sketch-swatch'
import { variableValue } from './design-system'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode, Paint } from './model'
import { internalPageIds } from './fig-document'
import { interfacePreference } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { immutableDocument } from './immutable-document'

export type ColorChoice = { color: string; opacity: number; variable?: string }
export type DocumentColorChoice = { key: string; color: string; label: string; variable?: string }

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
  if (system) {
    for (const [id, variable] of Object.entries(system.variables)) {
      if (variable.kind !== 'color') continue
      let color = ''
      try { color = String(variableValue(system, id)) } catch { continue }
      if (!color) continue
      const collection = system.collections[variable.collection]?.name
      const label = collection ? `${collection} / ${variable.name}` : variable.name
      const key = `var:${id}`
      if (seen.has(key)) continue
      seen.add(key)
      choices.push({ key, color, variable: id, label: uniqueLabel(label) })
    }
  }
  const hiddenPages = excludedPageIds(doc)
  const add = (color: string | undefined) => {
    if (!color) return
    const normalized = /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : color
    const key = `color:${normalized}`
    if (seen.has(key)) return
    seen.add(key)
    choices.push({ key, color: normalized, label: uniqueLabel(documentColorLabel(normalized)) })
  }
  const visit = (id: string) => {
    const node = doc.nodes[id]
    if (!node || node.instance || node.instanceOrigin) return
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
type Slot = { color?: string; opacity?: number; writeColor?: (color: string) => void }
type Change = { id:string; path:string; next:ColorChoice }

function excludedPageIds(doc: DesignDocument): Set<string> {
  const hidden = new Set<string>(internalPageIds(doc))
  const system = doc.designSystem
  for (const library of Object.values(system?.libraries ?? {})) {
    if (library.pageId) hidden.add(library.pageId)
  }
  const auxiliary = system?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary)) {
    for (const id of Object.keys(auxiliary)) hidden.add(id)
  }
  return hidden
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

function rgba(color:string, documentSpace:string) {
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
  return /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(value) || validColor(value, managed)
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
      p.stops.forEach((stop,i)=>visit(
        path+'.stops.'+i+'.color',
        i === 0
          ? { color: stop.color, writeColor: color => { stop.color = color; p.color = color } }
          : stop,
        true,
      ))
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
    },false)
  })
  n.textRuns?.forEach((run,i)=>{if(run.color)visit('textRuns.'+i+'.color',run,true)})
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
  return {
    id: node.id,
    path,
    color: slot.color,
    now,
    before: now.alpha * (slot.opacity ?? 1),
    slotOpacity: slot.opacity,
    hasOpacityChannel: slot.opacity !== undefined && !slot.writeColor,
    locked,
    shared,
    bindingValue: node.bindings?.[path],
    opacityBinding: node.bindings?.[path.replace(/color$/, 'opacity')],
    channel,
    bindable,
  }
}

function buildColorPlanProjection(doc: DesignDocument, space: string): ColorPlanProjection {
  const events: PlanEvent[] = []
  const hiddenPages = excludedPageIds(doc)
  const instanceSlots = (root: DesignNode): InstanceSlot[] => {
    const result: InstanceSlot[] = []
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
        const next = doc.nodes[child]
        if (next) stack.push(next)
      }
    }
    return result
  }
  const visit = (id: string, protectedParent: boolean) => {
    const n = doc.nodes[id]
    if (!n) return
    if (n.instance || n.instanceOrigin) {
      events.push({ kind: 'instance', slots: instanceSlots(n) })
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
  const {find,allOpacities,preserveOpacity}=options
  const space=doc.colorManagement?.documentSpace ?? 'srgb'
  const system=doc.designSystem
  const changes:Change[]=[]
  let skipped=0
  for(const item of [find,options.replace]) {
    if(!Number.isFinite(item.opacity) || item.opacity<0 || item.opacity>1 || !validColorChoice(item.color,!!doc.colorManagement))
      return {changes,skipped}
    if(item.variable && (!system || system.variables[item.variable]?.kind!=='color' ||
        variableValue(system,item.variable)!==item.color)) return {changes,skipped}
  }
  const replace={...options.replace,color:canonicalReplaceColor(options.replace.color,space)}
  if(options.create!==undefined && (!options.create.trim()||options.create.length>120||replace.variable)) return {changes,skipped}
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
    if (bindingValue !== find.variable) return false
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
    if (slot.locked || slot.shared || slot.opacityBinding ||
        (makeBinding && (!slot.bindable || dst.alpha < targetOpacity ||
          (needsOpacityChannel && !slot.hasOpacityChannel)))) { skipped++; continue }
    if (!options.create && find.variable === replace.variable && slot.now.space === dst.space &&
        dst.channels.every((v, i) => Math.abs(v - slot.now.channels[i]) <= 1e-8) &&
        Math.abs(targetOpacity - slot.before) <= 1e-8) continue
    let next: ColorChoice
    if (makeBinding) next = { ...replace, opacity: dst.alpha > 0 ? targetOpacity / dst.alpha : 1 }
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
  return editor.change('查找并替换颜色',draft=>{
    const created=options.create && createSketchSwatch(draft,options.create,canonicalReplaceColor(options.replace.color,draft.colorManagement?.documentSpace ?? 'srgb'))
    for(const [id,fields] of byLayer){
      const n=draft.nodes[id]
      if(!n) throw new Error('原始图层颜色已变化')
      slots(n,(path,slot,bindable)=>{
        const next=fields.get(path)
        if(!next) return
        if(slot.writeColor) slot.writeColor(next.color)
        else slot.color=next.color
        if(slot.opacity!==undefined && !slot.writeColor) slot.opacity=next.opacity
        const bound=created || next.variable
        if(bound && bindable) (n.bindings??={})[path]=bound
        else if(n.bindings) delete n.bindings[path]
        if(path.endsWith('.glass.tintColor') && n.bindings)
          delete n.bindings[path.slice(0,-'.glass.tintColor'.length)+'.color']
        fields.delete(path)
      })
      if(fields.size) throw new Error('原始图层颜色已变化')
    }
  }).status==='committed'
}
