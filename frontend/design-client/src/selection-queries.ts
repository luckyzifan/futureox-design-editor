import { variantOwner } from './sketch-variants'
import type { UiMode } from './interface-preference'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { isPlainSketchGroupTintHost, isSketchInstanceTintPaint } from './sketch-tint-fills'
import type {DesignDocument,DesignNode} from './model'
import {allParents,type ParentMap} from './geometry'
import {kernelSpatialDocument} from './kernel/picking'
import {marqueeScope} from './selection-hierarchy'
export type SelectionQuery='fill'|'stroke'|'effect'|'text'|'font'|'instance'|'variant'|'properties'|'matching'|'inverse'
/** Legacy canonicalization kept as the exact fallback for exotic records. */
function normalized(value:unknown):unknown {
  if(Array.isArray(value))return value.map(normalized)
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='id').sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,normalized(v)]))
  return value
}
/** Only paints the canvas actually shows may match. A hidden entry is not an
 * authored appearance the user can point at. */
function visibleEntries<T extends {visible?: boolean}>(items:readonly T[]):T[] {
  return items.filter(item=>item.visible!==false)
}
function hasBinding(bindings: Record<string, string> | undefined, path: string): boolean {
  return !!bindings && Object.hasOwn(bindings, path)
}
function normalizeColorValue(value: string | undefined): string | undefined {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : value
}
// Paints retain settings of their previous paint type for later edits.
// Ignore those dormant channels while preserving extension keys in both writers.
const dormantSolidFields = new Set([
  'angle', 'stops', 'spreadMethod', 'colorInterpolation', 'mesh', 'transform', 'image', 'video',
  'videoSettings', 'fit', 'adjust', 'tile', 'sourceNodeId', 'shader',
])
const dormantGradientFields = new Set([
  'color', 'mesh', 'image', 'video', 'videoSettings', 'fit', 'adjust', 'tile', 'sourceNodeId', 'shader',
])
const dormantMeshFields = new Set([
  'color', 'angle', 'stops', 'spreadMethod', 'colorInterpolation', 'image', 'video', 'videoSettings',
  'fit', 'adjust', 'tile', 'sourceNodeId', 'shader',
])
const dormantImageFields = new Set([
  'color', 'angle', 'stops', 'spreadMethod', 'colorInterpolation', 'mesh', 'sourceNodeId', 'shader',
])
const dormantPatternFields = new Set([
  'color', 'angle', 'stops', 'spreadMethod', 'colorInterpolation', 'mesh', 'video', 'videoSettings', 'shader',
])
const dormantShaderFields = new Set([
  'color', 'angle', 'stops', 'spreadMethod', 'colorInterpolation', 'mesh', 'image', 'video',
  'videoSettings', 'fit', 'adjust', 'tile', 'sourceNodeId',
])
function dormantPaintFields(kind: unknown): ReadonlySet<string> | undefined {
  switch (kind) {
    case 'solid': return dormantSolidFields
    case 'linear':
    case 'radial':
    case 'angular':
    case 'diamond': return dormantGradientFields
    case 'mesh': return dormantMeshFields
    case 'image': return dormantImageFields
    case 'pattern': return dormantPatternFields
    case 'shader': return dormantShaderFields
    default: return undefined
  }
}
function normalizePaintValue(p: DesignNode['fills'][number], bindings?: Record<string, string>, prefix?: string) {
  const colorBound = !!prefix && hasBinding(bindings, `${prefix}.color`)
  const opacityBound = !!prefix && hasBinding(bindings, `${prefix}.opacity`)
  const dormant = dormantPaintFields(p.kind)
  const copy: Record<string, unknown> = Object.fromEntries(
    Object.entries(p).filter(([key]) => !dormant?.has(key)),
  )
  if (!dormant?.has('color')) {
    copy.color = colorBound ? undefined : normalizeColorValue(p.color)
  }
  if (opacityBound) delete copy.opacity
  if (!dormant?.has('stops') && p.stops) {
    copy.stops = p.stops.map((stop, index) => ({
      ...stop,
      color: prefix && hasBinding(bindings, `${prefix}.stops.${index}.color`)
        ? undefined
        : normalizeColorValue(stop.color),
    }))
  }
  if (!dormant?.has('mesh') && p.mesh) {
    copy.mesh = { ...p.mesh, points: p.mesh.points.map(pt => ({ ...pt, color: normalizeColorValue(pt.color) })) }
  }
  return copy
}
function normalizeStrokeValue(s: DesignNode['strokes'][number], bindings?: Record<string, string>, prefix?: string) {
  const widthBound = !!prefix && hasBinding(bindings, `${prefix}.width`)
  return {
    ...s,
    ...(widthBound ? { width: undefined } : {}),
    paint: normalizePaintValue(s.paint, bindings, prefix ? `${prefix}.paint` : undefined),
  }
}
function normalizeEffectValue(e: DesignNode['effects'][number], bindings?: Record<string, string>, prefix?: string) {
  const copy: Record<string, unknown> = { ...e, color: normalizeColorValue(e.color) }
  if (prefix && bindings) {
    for (const key of Object.keys(copy)) {
      if (hasBinding(bindings, `${prefix}.${key}`)) copy[key] = undefined
    }
  }
  return copy
}
function normalizeRadii(n: DesignNode) {
  if (!n.radii) return undefined
  if (hasBinding(n.bindings, 'cornerRadius')) return [null, null, null, null]
  if (!n.bindings) return n.radii
  const hasSide = [0, 1, 2, 3].some(i => hasBinding(n.bindings, `radii.${i}`))
  return hasSide ? n.radii.map((r, i) => (hasBinding(n.bindings, `radii.${i}`) ? null : r)) : n.radii
}
function normalizeCornerRadius(n: DesignNode) {
  if (hasBinding(n.bindings, 'cornerRadius')) return undefined
  return n.cornerRadius ?? 0
}
function normalizeStrokeWeights(n: DesignNode) {
  if (!n.strokeWeights) return undefined
  if (!n.bindings) return n.strokeWeights
  const hasSide = [0, 1, 2, 3].some(i => hasBinding(n.bindings, `strokeWeights.${i}`))
  return hasSide ? n.strokeWeights.map((w, i) => (hasBinding(n.bindings, `strokeWeights.${i}`) ? null : w)) : n.strokeWeights
}
function normalizeTextStyleForProperties(n: DesignNode) {
  if (!n.textStyle) return undefined
  const boundKeys = n.bindings ? Object.keys(n.bindings).filter(key => key.startsWith('textStyle.')) : []
  const autoLineHeight = n.textStyle.lineHeightAuto === true
  const pixelLineHeight = !autoLineHeight && n.textStyle.lineHeightPixels !== undefined
  if (!boundKeys.length && !autoLineHeight && !pixelLineHeight) return n.textStyle
  const copy: Record<string, unknown> = { ...n.textStyle }
  if (autoLineHeight) {
    copy.lineHeight = undefined
    copy.lineHeightPixels = undefined
  } else if (pixelLineHeight) {
    copy.lineHeight = undefined
  }
  for (const key of boundKeys) {
    const field = key.slice('textStyle.'.length)
    copy[field] = undefined
    if (field === 'lineHeight') {
      copy.lineHeightPixels = undefined
      copy.lineHeightAuto = undefined
    }
  }
  return copy
}
function textBindings(bindings: Record<string, string> | undefined): [string, string][] | undefined {
  if (!bindings) return undefined
  const entries = Object.entries(bindings)
    .filter(([key]) => key === 'fontSize' || key.startsWith('textStyle.') || key.startsWith('textRuns.'))
    .sort(([a], [b]) => a.localeCompare(b))
  return entries.length ? entries : undefined
}
function normalizedFontSet(n: DesignNode): [string, number, boolean][] {
  const baseFont = n.textStyle?.fontId || 'default'
  const baseWeight = n.textStyle?.weight || 400
  const baseItalic = !!n.textStyle?.italic
  const seen = new Set<string>()
  const tuples: [string, number, boolean][] = []
  const add = (font: string, weight: number, italic: boolean) => {
    const key = `${font}\0${weight}\0${italic ? 1 : 0}`
    if (seen.has(key)) return
    seen.add(key)
    tuples.push([font, weight, italic])
  }
  const runs = n.textRuns
  if (!runs || !runs.length) {
    add(baseFont, baseWeight, baseItalic)
    return tuples
  }
  const sorted = [...runs].sort((a, b) => a.start - b.start)
  let covered = 0
  let hasUncovered = n.text.length === 0
  let validRuns = 0
  for (const r of sorted) {
    if (typeof r.start === 'number' && typeof r.end === 'number' && r.start < r.end) {
      validRuns++
      if (r.start > covered) hasUncovered = true
      covered = Math.max(covered, r.end)
    } else {
      hasUncovered = true
    }
    add(r.fontId || baseFont, r.weight ?? baseWeight, r.italic ?? baseItalic)
  }
  if (!validRuns || covered < n.text.length) hasUncovered = true
  if (hasUncovered) add(baseFont, baseWeight, baseItalic)
  tuples.sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1] || Number(a[2]) - Number(b[2]))
  return tuples
}
function entryBindings(bindings: Record<string, string> | undefined, prefix: string) {
  if (!bindings) return undefined
  const entries = Object.entries(bindings)
    .filter(([key]) => key === prefix || key.startsWith(prefix + '.'))
    .map(([key, value]) => [key.slice(prefix.length), value] as const)
    .sort(([a], [b]) => a.localeCompare(b))
  return entries.length ? entries : undefined
}
// Properties compare the same visible rows as the individual appearance queries.
// Reindex bindings once per stack, independent of hidden rows and size variables.
function appearanceBindings(node: DesignNode) {
  if (!node.bindings) return undefined
  const result: Record<string, string> = {}
  const slots = new Map<string, Map<number, number>>()
  for (const [path, variable] of Object.entries(node.bindings)) {
    const match = /^(fills|strokes|effects)\.(\d+)(\..+)?$/.exec(path)
    if (!match) {
      if (/^(opacity|cornerRadius|fontSize)$|^(radii|strokeWeights|textStyle|textRuns)\./.test(path)) result[path] = variable
      continue
    }
    const stack = match[1] as 'fills' | 'strokes' | 'effects'
    let indices = slots.get(stack)
    if (!indices) {
      indices = new Map()
      for (const [i, entry] of node[stack].entries()) {
        if (entry.visible !== false) indices.set(i, indices.size)
      }
      slots.set(stack, indices)
    }
    const index = indices.get(Number(match[2]))
    if (index !== undefined) result[stack + '.' + index + (match[3] ?? '')] = variable
  }
  return nonEmptyRecord(result)
}
function nonEmptyRecord<T extends Record<string, unknown>>(value: T | undefined): T | undefined {
  return value && Object.keys(value).length ? value : undefined
}
function signature(n:DesignNode,kind:SelectionQuery,variantSetId?:string|null){
  switch(kind){
    case 'fill':{
      if(isPlainSketchGroupTintHost(n))return undefined
      const fills=n.fills
        .map((p,index)=>p.visible===false||isSketchInstanceTintPaint(p)?null:[normalizePaintValue(p,n.bindings,`fills.${index}`),entryBindings(n.bindings,`fills.${index}`)] as const)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      // An absent appearance is no shared trait: matching it page-wide would
      // select every container, group and text that simply has no fill.
      return fills.length||n.styleRefs?.fills?[fills,n.styleRefs?.fills]:undefined
    }
    case 'stroke':{
      const strokes=n.strokes
        .map((s,index)=>s.visible===false?null:[normalizeStrokeValue(s,n.bindings,`strokes.${index}`),entryBindings(n.bindings,`strokes.${index}`)] as const)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      return strokes.length||n.styleRefs?.strokes?[strokes,n.styleRefs?.strokes,normalizeStrokeWeights(n),entryBindings(n.bindings,'strokeWeights')]:undefined
    }
    case 'effect':{
      const effects=n.effects
        .map((e,index)=>e.visible===false?null:[normalizeEffectValue(e,n.bindings,`effects.${index}`),entryBindings(n.bindings,`effects.${index}`)] as const)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      return effects.length||n.styleRefs?.effects?[effects,n.styleRefs?.effects]:undefined
    }
    case 'font':{
      if(n.kind!=='text')return undefined
      return normalizedFontSet(n)
    }
    case 'text':{
      if(n.kind!=='text')return undefined
      const runs=n.textRuns?.map(r=>({...r,color:normalizeColorValue(r.color),start:undefined,end:undefined}))
      return [
        hasBinding(n.bindings,'fontSize')?undefined:n.fontSize,
        normalizeTextStyleForProperties(n),
        runs?.length?runs:undefined,
        n.styleRefs?.textStyle,
        textBindings(n.bindings),
      ]
    }
    case 'instance':return n.instance?.componentId
    case 'variant':return n.instance ? ['instance-variant', n.instance.componentId] : n.component?.variants && Object.keys(n.component.variants).length ? ['component-variant', variantSetId ?? null, n.component.variants] : undefined
    // Appearance only: two equal-looking layers match regardless of size.
    default:{
      const fills=n.fills
        .map((p,index)=>p.visible===false?null:normalizePaintValue(p,n.bindings,`fills.${index}`))
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      const strokes=n.strokes
        .map((s,index)=>s.visible===false?null:normalizeStrokeValue(s,n.bindings,`strokes.${index}`))
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      const effects=n.effects
        .map((e,index)=>e.visible===false?null:normalizeEffectValue(e,n.bindings,`effects.${index}`))
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      return [n.kind,hasBinding(n.bindings,'opacity')?undefined:n.opacity,n.blend,fills,strokes,effects,
        normalizeRadii(n),normalizeCornerRadius(n),normalizeStrokeWeights(n),n.smoothing,
        hasBinding(n.bindings,'fontSize')?undefined:n.fontSize,normalizeTextStyleForProperties(n),
        appearanceBindings(n),nonEmptyRecord(n.styleRefs)]
    }
  }
}
function legacySelectionKey(n:DesignNode,kind:SelectionQuery,variantSetId?:string|null){
  const signatureValue=signature(n,kind,variantSetId)
  return signatureValue===undefined?undefined:JSON.stringify(normalized(signatureValue))
}
/** Sentinel for values whose JSON.stringify semantics need the legacy path
 * (e.g. custom toJSON methods or BigInt). Never escapes this module. */
const LEGACY_KEY=Symbol('legacy-selection-key')
const jsonString=JSON.stringify
const sortedKeyCache=new Map<string,readonly string[]>()
function isArrayIndexKey(key:string):boolean {
  if(!key.length||key.length>10)return false
  const first=key.charCodeAt(0)
  if(first===48)return key.length===1
  if(first<49||first>57)return false
  let value=0
  for(let i=0;i<key.length;i++){
    const code=key.charCodeAt(i)
    if(code<48||code>57)return false
    value=value*10+code-48
  }
  return value<=4294967294
}
function compareCanonicalKeys(a:string,b:string):number {
  const ai=isArrayIndexKey(a),bi=isArrayIndexKey(b)
  if(ai!==bi)return ai?-1:1
  if(ai)return Number(a)-Number(b)
  return a.localeCompare(b)
}
function sortedKeys(value:object):readonly string[] {
  const raw=Object.keys(value)
  if(raw.length<2)return raw.length===1&&raw[0]==='id'?[]:raw
  const cacheKey=jsonString(raw)
  let sorted=sortedKeyCache.get(cacheKey)
  if(!sorted){
    // Object.fromEntries yields integer-index keys in numeric order first,
    // followed by the locale-sorted string keys, and JSON.stringify follows
    // that own-key enumeration order.
    sorted=raw.filter(key=>key!=='id').sort(compareCanonicalKeys)
    if(sortedKeyCache.size>=2048)sortedKeyCache.clear()
    sortedKeyCache.set(cacheKey,sorted)
  }
  return sorted
}
function isPlainRecord(value:unknown):value is Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const proto=Object.getPrototypeOf(value)
  return proto===Object.prototype||proto===null
}
function writeJsonString(value:string,out:string[]):void { out.push(jsonString(value)) }
function writeCanonical(value:unknown,out:string[]):boolean {
  if(value===null){out.push('null');return true}
  const type=typeof value
  if(type==='string'){writeJsonString(value as string,out);return true}
  if(type==='number'){out.push(Number.isFinite(value as number)?String(value):'null');return true}
  if(type==='boolean'){out.push(value?'true':'false');return true}
  if(type==='undefined'||type==='function'||type==='symbol')return false
  if(type==='bigint')throw LEGACY_KEY
  if(Array.isArray(value)){
    out.push('[')
    for(let i=0;i<value.length;i++){
      if(i)out.push(',')
      if(!(i in value)||!writeCanonical(value[i],out))out.push('null')
    }
    out.push(']')
    return true
  }
  out.push('{')
  let first=true
  for(const key of sortedKeys(value as object)){
    const field=(value as Record<string,unknown>)[key]
    if(key==='toJSON'&&typeof field==='function')throw LEGACY_KEY
    if(field===undefined||typeof field==='function'||typeof field==='symbol')continue
    if(!first)out.push(',')
    first=false
    writeJsonString(key,out)
    out.push(':')
    if(!writeCanonical(field,out)){throw LEGACY_KEY}
  }
  out.push('}')
  return true
}
function writePaint(p:Record<string,unknown>,out:string[],bindings?:Record<string,string>,prefix?:string):void {
  if(!isPlainRecord(p))throw LEGACY_KEY
  const dormant=dormantPaintFields(p.kind)
  out.push('{')
  let first=true
  for(const key of sortedKeys(p)){
    if(dormant?.has(key))continue
    let value=p[key]
    if(key==='color')value=prefix&&hasBinding(bindings,`${prefix}.color`)?undefined:normalizeColorValue(value as string|undefined)
    else if(key==='opacity'&&prefix&&hasBinding(bindings,`${prefix}.opacity`))value=undefined
    if(key==='toJSON'&&typeof value==='function')throw LEGACY_KEY
    if(value===undefined||typeof value==='function'||typeof value==='symbol')continue
    if(!first)out.push(',')
    first=false
    writeJsonString(key,out)
    out.push(':')
    if(key==='stops'&&value){
      if(!Array.isArray(value))throw LEGACY_KEY
      out.push('[')
      for(let i=0;i<value.length;i++){
        if(i)out.push(',')
        const stop=value[i]
        if(!isPlainRecord(stop))throw LEGACY_KEY
        out.push('{')
        let sfirst=true
        for(const skey of sortedKeys(stop)){
          const svalue=skey==='color'
            ?(prefix&&hasBinding(bindings,`${prefix}.stops.${i}.color`)?undefined:normalizeColorValue(stop[skey] as string|undefined))
            :stop[skey]
          if(skey==='toJSON'&&typeof svalue==='function')throw LEGACY_KEY
          if(svalue===undefined||typeof svalue==='function'||typeof svalue==='symbol')continue
          if(!sfirst)out.push(',')
          sfirst=false
          writeJsonString(skey,out);out.push(':')
          if(!writeCanonical(svalue,out))throw LEGACY_KEY
        }
        out.push('}')
      }
      out.push(']')
    }else if(key==='mesh'&&value){
      if(!isPlainRecord(value))throw LEGACY_KEY
      const mesh=value
      if(!Object.hasOwn(mesh,'points'))throw LEGACY_KEY
      out.push('{')
      let mfirst=true
      for(const mkey of sortedKeys(mesh)){
        const mvalue=mesh[mkey]
        if(mkey==='toJSON'&&typeof mvalue==='function')throw LEGACY_KEY
        if(mvalue===undefined||typeof mvalue==='function'||typeof mvalue==='symbol')continue
        if(!mfirst)out.push(',')
        mfirst=false
        writeJsonString(mkey,out);out.push(':')
        if(mkey==='points'){
          if(!Array.isArray(mvalue))throw LEGACY_KEY
          out.push('[')
          for(let i=0;i<mvalue.length;i++){
            if(i)out.push(',')
            const pt=mvalue[i]
            if(!isPlainRecord(pt))throw LEGACY_KEY
            out.push('{')
            let pfirst=true
            for(const pkey of sortedKeys(pt)){
              const pvalue=pkey==='color'?normalizeColorValue(pt[pkey] as string|undefined):pt[pkey]
              if(pkey==='toJSON'&&typeof pvalue==='function')throw LEGACY_KEY
              if(pvalue===undefined||typeof pvalue==='function'||typeof pvalue==='symbol')continue
              if(!pfirst)out.push(',')
              pfirst=false
              writeJsonString(pkey,out);out.push(':')
              if(!writeCanonical(pvalue,out))throw LEGACY_KEY
            }
            out.push('}')
          }
          out.push(']')
        }else if(!writeCanonical(mvalue,out))throw LEGACY_KEY
      }
      out.push('}')
    }else if(!writeCanonical(value,out))throw LEGACY_KEY
  }
  out.push('}')
}
function writeBindings(bindings:Record<string,string>|undefined,prefix:string,out:string[]):void {
  if(!bindings){out.push('null');return}
  const entries:[string,string][]=[]
  for(const key in bindings)if(Object.hasOwn(bindings,key)&&(key===prefix||key.startsWith(prefix+'.')))entries.push([key.slice(prefix.length),bindings[key]])
  if(!entries.length){out.push('null');return}
  entries.sort(([a],[b])=>a.localeCompare(b))
  out.push('[')
  for(let i=0;i<entries.length;i++){
    if(i)out.push(',')
    out.push('[')
    if(!writeCanonical(entries[i][0],out))out.push('null')
    out.push(',')
    if(!writeCanonical(entries[i][1],out))out.push('null')
    out.push(']')
  }
  out.push(']')
}
function writeStroke(s:Record<string,unknown>,out:string[],bindings?:Record<string,string>,prefix?:string):void {
  if(!isPlainRecord(s)||!Object.hasOwn(s,'paint'))throw LEGACY_KEY
  out.push('{')
  let first=true
  for(const key of sortedKeys(s)){
    if(key==='paint'){
      if(!first)out.push(',')
      first=false
      writeJsonString(key,out);out.push(':')
      const value=s.paint
      if(value===undefined||typeof value==='function'||typeof value==='symbol')throw LEGACY_KEY
      writePaint(value as Record<string,unknown>,out,bindings,prefix?`${prefix}.paint`:undefined)
      continue
    }
    const value=key==='width'&&prefix&&hasBinding(bindings,`${prefix}.width`)?undefined:s[key]
    if(key==='toJSON'&&typeof value==='function')throw LEGACY_KEY
    if(value===undefined||typeof value==='function'||typeof value==='symbol')continue
    if(!first)out.push(',')
    first=false
    writeJsonString(key,out);out.push(':')
    if(!writeCanonical(value,out))throw LEGACY_KEY
  }
  out.push('}')
}
function writeEffect(e:Record<string,unknown>,out:string[],bindings?:Record<string,string>,prefix?:string):void {
  if(!isPlainRecord(e))throw LEGACY_KEY
  out.push('{')
  let first=true
  for(const key of sortedKeys(e)){
    const value=prefix&&hasBinding(bindings,`${prefix}.${key}`)?undefined:key==='color'?normalizeColorValue(e.color as string|undefined):e[key]
    if(key==='toJSON'&&typeof value==='function')throw LEGACY_KEY
    if(value===undefined||typeof value==='function'||typeof value==='symbol')continue
    if(!first)out.push(',')
    first=false
    writeJsonString(key,out);out.push(':')
    if(!writeCanonical(value,out))throw LEGACY_KEY
  }
  out.push('}')
}
function writeTextRun(r:Record<string,unknown>,out:string[]):void {
  out.push('{')
  let first=true
  for(const key of sortedKeys(r)){
    if(key==='start'||key==='end')continue
    const value=key==='color'?normalizeColorValue(r.color as string|undefined):r[key]
    if(key==='toJSON'&&typeof value==='function')throw LEGACY_KEY
    if(value===undefined||typeof value==='function'||typeof value==='symbol')continue
    if(!first)out.push(',')
    first=false
    writeJsonString(key,out);out.push(':')
    if(!writeCanonical(value,out))throw LEGACY_KEY
  }
  out.push('}')
}
function fastSelectionKey(n:DesignNode,kind:SelectionQuery,variantSetId?:string|null):string|undefined {
  try{
    const out:string[]=[]
    switch(kind){
      case 'fill':{
        if(isPlainSketchGroupTintHost(n))return undefined
        const paints=n.fills
        out.push('[')
        let count=0
        for(let i=0;i<paints.length;i++){
          if(paints[i].visible===false||isSketchInstanceTintPaint(paints[i]))continue
          if(count++)out.push(',')
          out.push('[')
          writePaint(paints[i] as unknown as Record<string,unknown>,out,n.bindings,`fills.${i}`)
          out.push(',')
          writeBindings(n.bindings,`fills.${i}`,out)
          out.push(']')
        }
        out.push(']')
        const style=n.styleRefs?.fills
        if(!count&&!style)return undefined
        out.push(',')
        if(!writeCanonical(style,out))out.push('null')
        return '['+out.join('')+']'
      }
      case 'stroke':{
        const strokes=n.strokes
        out.push('[')
        let count=0
        for(let i=0;i<strokes.length;i++){
          if(strokes[i].visible===false)continue
          if(count++)out.push(',')
          out.push('[')
          writeStroke(strokes[i] as unknown as Record<string,unknown>,out,n.bindings,`strokes.${i}`)
          out.push(',')
          writeBindings(n.bindings,`strokes.${i}`,out)
          out.push(']')
        }
        out.push(']')
        const style=n.styleRefs?.strokes
        if(!count&&!style)return undefined
        out.push(',')
        if(!writeCanonical(style,out))out.push('null')
        out.push(',')
        if(!writeCanonical(normalizeStrokeWeights(n),out))out.push('null')
        out.push(',')
        writeBindings(n.bindings,'strokeWeights',out)
        return '['+out.join('')+']'
      }
      case 'effect':{
        const effects=n.effects
        out.push('[')
        let count=0
        for(let i=0;i<effects.length;i++){
          if(effects[i].visible===false)continue
          if(count++)out.push(',')
          out.push('[')
          writeEffect(effects[i] as unknown as Record<string,unknown>,out,n.bindings,`effects.${i}`)
          out.push(',')
          writeBindings(n.bindings,`effects.${i}`,out)
          out.push(']')
        }
        out.push(']')
        const style=n.styleRefs?.effects
        if(!count&&!style)return undefined
        out.push(',')
        if(!writeCanonical(style,out))out.push('null')
        return '['+out.join('')+']'
      }
      case 'font':{
        if(n.kind!=='text')return undefined
        if(n.textRuns!==undefined&&!Array.isArray(n.textRuns))throw LEGACY_KEY
        const fontSet=normalizedFontSet(n)
        out.push('[')
        for(let i=0;i<fontSet.length;i++){
          if(i)out.push(',')
          out.push('[')
          if(!writeCanonical(fontSet[i][0],out))throw LEGACY_KEY
          out.push(',');if(!writeCanonical(fontSet[i][1],out))throw LEGACY_KEY
          out.push(',');out.push(fontSet[i][2]?'true':'false')
          out.push(']')
        }
        out.push(']')
        return out.join('')
      }
      case 'text':{
        if(n.kind!=='text')return undefined
        out.push('[')
        if(!writeCanonical(hasBinding(n.bindings,'fontSize')?undefined:n.fontSize,out))out.push('null')
        out.push(',')
        if(!writeCanonical(normalizeTextStyleForProperties(n),out))out.push('null')
        out.push(',')
        if(!n.textRuns)out.push('null')
        else if(!Array.isArray(n.textRuns))throw LEGACY_KEY
        else if(!n.textRuns.length)out.push('null')
        else{
          out.push('[')
          for(let i=0;i<n.textRuns.length;i++){
            if(i)out.push(',')
            const run=n.textRuns[i]
            if(!run||typeof run!=='object')throw LEGACY_KEY
            writeTextRun(run as unknown as Record<string,unknown>,out)
          }
          out.push(']')
        }
        out.push(',')
        if(!writeCanonical(n.styleRefs?.textStyle,out))out.push('null')
        out.push(',')
        if(!writeCanonical(textBindings(n.bindings),out))out.push('null')
        out.push(']')
        return out.join('')
      }
      case 'instance':{
        const value=n.instance?.componentId
        if(value===undefined)return undefined
        if(!writeCanonical(value,out))return undefined
        return out.join('')
      }
      case 'variant':{
        if(n.instance){
          out.push('["instance-variant",')
          if(!writeCanonical(n.instance.componentId,out))return undefined
          out.push(']')
          return out.join('')
        }
        if(n.component?.variants && Object.keys(n.component.variants).length){
          out.push('["component-variant",')
          if(!writeCanonical(variantSetId ?? null,out))throw LEGACY_KEY
          out.push(',')
          if(!writeCanonical(n.component.variants,out))throw LEGACY_KEY
          out.push(']')
          return out.join('')
        }
        return undefined
      }
      default:{
        out.push('[')
        if(!writeCanonical(n.kind,out))throw LEGACY_KEY
        out.push(',');if(!writeCanonical(hasBinding(n.bindings,'opacity')?undefined:n.opacity,out))out.push('null')
        out.push(',');if(!writeCanonical(n.blend,out))throw LEGACY_KEY
        for(const [label,items] of [['fills',n.fills],['strokes',n.strokes],['effects',n.effects]] as const){
          out.push(',[')
          let first=true
          const list=items as readonly Record<string,unknown>[]
          for(let i=0;i<list.length;i++){
            const item=list[i]
            if(item.visible===false)continue
            if(!first)out.push(',')
            first=false
            const prefix=`${label}.${i}`
            if(label==='fills')writePaint(item,out,n.bindings,prefix)
            else if(label==='strokes')writeStroke(item,out,n.bindings,prefix)
            else writeEffect(item,out,n.bindings,prefix)
          }
          out.push(']')
        }
        for(const value of [
          normalizeRadii(n),
          normalizeCornerRadius(n),
          normalizeStrokeWeights(n),
          n.smoothing,
          hasBinding(n.bindings,'fontSize')?undefined:n.fontSize,
          normalizeTextStyleForProperties(n),
          appearanceBindings(n),
          nonEmptyRecord(n.styleRefs),
        ]){
          out.push(',')
          if(!writeCanonical(value,out))out.push('null')
        }
        out.push(']')
        return out.join('')
      }
    }
  }catch(error){
    if(error!==LEGACY_KEY)throw error
    return legacySelectionKey(n,kind,variantSetId)
  }
}
/** Matching objects share their named/type path below a top-level container.
 * Occurrence indices disambiguate siblings and sections constrain the scope. */
export type MatchingKeyCache={keys:Map<string,string|undefined>;twins:Map<string,Map<string,number>>}
export function createMatchingKeyCache():MatchingKeyCache{return{keys:new Map(),twins:new Map()}}
function twinIndex(d:DesignDocument,parent:string,id:string,cache?:MatchingKeyCache):number{
  const n=d.nodes[id]
  if(!cache)return d.nodes[parent].children.filter(child=>d.nodes[child].kind===n.kind&&d.nodes[child].name===n.name).indexOf(id)
  let table=cache.twins.get(parent)
  if(!table){
    table=new Map();const counts=new Map<string,number>()
    for(const child of d.nodes[parent].children){
      const item=d.nodes[child],key=`${item.kind}\0${item.name}`,index=counts.get(key)??0
      counts.set(key,index+1);table.set(child,index)
    }
    cache.twins.set(parent,table)
  }
  return table.get(id)??-1
}
function matchingPathPart(d: DesignDocument, parent: string, id: string, cache: MatchingKeyCache | undefined, matchTextStyle: boolean) {
  const node = d.nodes[id]
  return matchTextStyle
    ? ['text-style', normalized(signature(node, 'text'))]
    : [node.kind, node.name, twinIndex(d, parent, id, cache)]
}

function hierarchyKey(d:DesignDocument,id:string,parents:ParentMap,cache?:MatchingKeyCache, matchTextStyle = false):string|undefined{
  if(!matchTextStyle&&cache?.keys.has(id))return cache.keys.get(id)
  const path:unknown[]=[],section=(()=>{let p=parents.get(id);while(p&&d.nodes[p]){if(d.nodes[p].kind==='section')return p;p=parents.get(p)}return null})()
  let current=id
  while(true){
    const parent=parents.get(current)
    if(!parent||!d.nodes[parent]||d.nodes[parent].kind==='section')break
    path.unshift(matchingPathPart(d,parent,current,cache,matchTextStyle && current === id));current=parent
  }
  const result=path.length?JSON.stringify([section,path]):undefined
  if (!matchTextStyle) cache?.keys.set(id,result)
  return result
}
export function matchingLayerKey(d:DesignDocument,id:string,parents:ParentMap=allParents(d),cache?:MatchingKeyCache){
  return d.nodes[id]?hierarchyKey(d,id,parents,cache):undefined
}
export function selectionHasMatchingLayers(d:DesignDocument,selected:readonly string[],parents:ParentMap=allParents(d)){
  return selected.some(id=>matchingLayerKey(d,id,parents)!==undefined)
}
/** Deepest hit at or below the shallow target that matches the current nested selection. */
export function shiftMatchingClickTarget(d:DesignDocument,page:string,selected:readonly string[],shallowId:string|null,leafId:string|null,parents:ParentMap=allParents(d)):string|null{
  if(!shallowId||!leafId||leafId===shallowId)return shallowId
  const keys=new Set(selected.map(id=>matchingLayerKey(d,id,parents)).filter((key):key is string=>!!key))
  if(!keys.size)return shallowId
  const seen=new Set<string>()
  let at:string|undefined=leafId
  while(at&&!seen.has(at)){
    seen.add(at)
    const key=matchingLayerKey(d,at,parents)
    if(key&&keys.has(key))return at
    if(at===shallowId)break
    const parent=parents.get(at)
    if(!parent||parent===page||!d.nodes[parent])break
    at=parent
  }
  return shallowId
}
/** In Sketch, subsections organize variant sources. They are outside the
 * compared layer path, and never broaden the search to another set. */
function variantMatchingKey(d:DesignDocument,id:string,parents:ParentMap,cache:MatchingKeyCache,matchTextStyle = false) {
  const path:unknown[]=[]
  let current=id
  while (true) {
    const node=d.nodes[current]
    if (node.component) {
      const owner=variantOwner(d,current,parents)
      return owner?.componentSet && path.length ? JSON.stringify(['variant',owner.id,path]) : undefined
    }
    const parent=parents.get(current)
    if (!parent || !d.nodes[parent]) return
    path.push(matchingPathPart(d,parent,current,cache,matchTextStyle && current === id))
    current=parent
  }
}
function automaticallyNamedText(d: DesignDocument, id: string) {
  const node = d.nodes[id]
  if (node?.kind !== 'text') return false
  const firstLine = node.text.split(/\r?\n/,1)[0].trim()
  if (!firstLine || node.name !== firstLine) return false
  const raw = readSketchNodeBinding(d,node,'sketchLayerFlags')
  if (raw === undefined) return true
  try {
    const flags = JSON.parse(raw)
    return !!flags && typeof flags === 'object' && !Array.isArray(flags) && flags.nameIsFixed !== true
  } catch {
    return false
  }
}

/** Visible scene order and inherited lock state without scene geometry: queries
 * only inspect node appearance, never world matrices or bounds. */
function visibleSelectionEntries(document:DesignDocument,pageId:string){
  const view=kernelSpatialDocument(document),page=view.pages.find(item=>item.id===pageId)
  const entries:{id:string;parent:string;locked:boolean}[]=[]
  if(!page)return entries
  const visit=(id:string,parent:string)=>{
    const n=view.nodes[id]
    if(!n||!n.visible||n.locked)return
    entries.push({id,parent,locked:false})
    for(let i=0;i<n.children.length;i++)visit(n.children[i],id)
  }
  for(let i=0;i<page.children.length;i++)visit(page.children[i],page.id)
  return entries
}
export function querySelection(d:DesignDocument,page:string,selected:string[],kind:SelectionQuery,mode?:UiMode,parents:ParentMap=allParents(d)):string[]{
  const entries=visibleSelectionEntries(d,page),ids=new Set(selected)
  if(kind==='inverse'){
    // Invert inside the container the selection belongs to, not the page. A
    // locked or hidden selected child still scopes to its authored parent.
    const scope=marqueeScope(d,page,selected,parents,true)
    return entries.filter(e=>e.parent===scope&&!ids.has(e.id)).map(e=>e.id)
  }
  const cache=createMatchingKeyCache()
  const key=(id:string, matchTextStyle = false):string|undefined=>{
    if(kind!=='matching'){
      const variantSetId=kind==='variant'?variantOwner(d,id,parents)?.id??null:undefined
      return fastSelectionKey(d.nodes[id],kind,variantSetId)
    }
    const value=(mode==='sketch' ? variantMatchingKey(d,id,parents,cache,matchTextStyle) : undefined) ?? hierarchyKey(d,id,parents,cache,matchTextStyle)
    return value
  }
  const keys = new Set<string>(), textKeys = new Set<string>()
  for (const id of selected) {
    if (!d.nodes[id]) continue
    // Sketch uses the formatting of an automatically named source text
    // layer. Candidate text names can be explicit, and multiple siblings
    // at the same relative level can match the same style.
    const textStyle = kind === 'matching' && mode === 'sketch' && automaticallyNamedText(d,id)
    const value = key(id,textStyle)
    if (value !== undefined) (textStyle ? textKeys : keys).add(value)
  }
  if(!keys.size && !textKeys.size)return [...selected]
  const matched=entries.filter(e=>{
    if (textKeys.size && d.nodes[e.id]?.kind === 'text') {
      const textKey = key(e.id,true)
      if (textKey !== undefined && textKeys.has(textKey)) return true
    }
    if (!keys.size) return false
    const value=key(e.id)
    return value!==undefined&&keys.has(value)
  }).map(e=>e.id)
  const matchedSet=new Set(matched)
  for(const id of selected){
    if(!d.nodes[id]||matchedSet.has(id))continue
    const textStyle=kind==='matching'&&mode==='sketch'&&automaticallyNamedText(d,id)
    const value=key(id,textStyle)
    if(value!==undefined&&(textStyle?textKeys.has(value):keys.has(value))){
      matched.push(id)
      matchedSet.add(id)
    }
  }
  return matched.length?matched:[...selected]
}
