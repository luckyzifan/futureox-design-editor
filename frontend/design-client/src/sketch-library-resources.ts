import type { DesignSystem, LibraryPackage } from './design-system'
import type { Typography } from './sketch-shared-style'
import { applySharedCorners, type SharedCorners } from './sketch-shared-corners'
import { clearSketchStyleBindings, clearSketchTextRunFields } from './sketch-style-variable-bindings'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import { interfacePreference } from './interface-preference'
import { paint, uid, type DesignDocument, type DesignNode } from './model'

type Swatch = {do_objectID:string; name:string; value:unknown}
type ForeignSwatch = {libraryID:string; remoteSwatchID:string; localSwatch:Swatch}
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

const sketchResourceMessagesByLocale = {
  'zh-CN': {
    duplicateSwatchId: '组件库色板 ID 不唯一',
    invalidLocalSwatchId: '组件库本地色板 ID 无效',
  },
  en: {
    duplicateSwatchId: 'Library swatch ID is not unique.',
    invalidLocalSwatchId: 'Invalid local library swatch ID.',
  },
} as const

function sketchResourceMessages() {
  return sketchResourceMessagesByLocale[interfacePreference.getSnapshot().locale]
}

/** Local variable keys are namespaced like the library's other dependencies.
 * Sketch layers reference a local swatch UUID. Updates keep that address
 * while replacing its value from the original library definition. */
export function installSketchResources(system:DesignSystem, pkg:LibraryPackage) {
  const incoming=pkg.document.designSystem
  if (!incoming) return
  const source=incoming.sketchContainers
  const namespace=(id:string)=>pkg.id+'/'+id
  const ensureTarget=()=>system.sketchContainers ??= {}
  const ids=source?.sketchSwatchVariables as Record<string,string>|undefined
  const raw=(source?.sharedSwatches as {objects?:Swatch[]}|undefined)?.objects
  const foreignRaw = Array.isArray(source?.foreignSwatches)
    ? source.foreignSwatches as Array<Record<string, any>>
    : []
  const target=ensureTarget()
  const owned={...target.sketchSwatchVariables as Record<string,string>}
  const entries=[...(target.foreignSwatches ?? []) as ForeignSwatch[]]
  if ((ids && Array.isArray(raw)) || foreignRaw.length) {
    const messages = sketchResourceMessages()
    const existing=new Map<string,number>()
    for (const [i,entry] of entries.entries()) {
      if (entry.libraryID?.toLowerCase()!==pkg.id.toLowerCase()) continue
      const key=entry.remoteSwatchID?.toUpperCase()
      if (!key) continue
      if (existing.has(key)) throw new Error(messages.duplicateSwatchId)
      existing.set(key,i)
    }
    for (const swatch of raw ?? []) {
      const id=swatch?.do_objectID
      if (!uuid.test(id)) continue
      const keys = new Set<string>()
      if (ids?.[id]===id && Object.hasOwn(incoming.variables,id)) keys.add(id)
      if (ids) for (const [key, value] of Object.entries(ids))
        if (String(value).toUpperCase()===String(id).toUpperCase() && Object.hasOwn(incoming.variables,key)) keys.add(key)
      for (const key of keys) {
        const index=existing.get(id.toUpperCase())
        const old=index===undefined ? undefined : entries[index]
        const wire=old?.localSwatch?.do_objectID ?? uid().toUpperCase()
        if (!uuid.test(wire)) throw new Error(messages.invalidLocalSwatchId)
        const record={_class:'MSImmutableForeignSwatch',do_objectID:uid().toUpperCase(),symbolPrivate:false,
          ...old,libraryID:pkg.id.toUpperCase(),remoteSwatchID:id,sourceLibraryName:pkg.name,
          localSwatch:{...structuredClone(swatch),do_objectID:wire}}
        const targetIndex = index === undefined ? entries.length : index
        if (index===undefined) entries.push(record)
        else entries[index]=record
        existing.set(id.toUpperCase(), targetIndex)
        owned[namespace(key)]=wire
        const collection=system.collections[namespace(incoming.variables[key].collection)]
        if (collection) collection.name=pkg.name
      }
    }
    // Nested libraries carry their own external swatch references. Keep the
    // originating library identity, remote ID and wire address; only allocate
    // a local wire when the consumer has never seen that remote swatch.
    for (const row of foreignRaw) {
      const sourceWire=String(row?.localSwatch?.do_objectID ?? '').toUpperCase()
      const libraryID=typeof row?.libraryID === 'string' ? row.libraryID : ''
      const remote=typeof row?.remoteSwatchID === 'string' ? row.remoteSwatchID : ''
      if (!sourceWire || !libraryID || !remote) continue
      const keys: string[] = []
      if (ids) for (const [key, wire] of Object.entries(ids))
        if (String(wire).toUpperCase() === sourceWire && key.includes('/')) keys.push(key)
      if (!keys.length && Object.hasOwn(incoming.variables, `${libraryID.toLowerCase()}/${remote}`))
        keys.push(`${libraryID.toLowerCase()}/${remote}`)
      for (const key of keys) {
        if (!Object.hasOwn(system.variables, key)) continue
        let index = entries.findIndex(entry =>
          entry.libraryID?.toLowerCase() === libraryID.toLowerCase() &&
          entry.remoteSwatchID?.toUpperCase() === remote.toUpperCase())
        if (index < 0) index = entries.findIndex(entry => entry.remoteSwatchID?.toUpperCase() === remote.toUpperCase() && !entry.libraryID)
        const old = index >= 0 ? entries[index] : undefined
        const wire = old?.localSwatch?.do_objectID ?? uid().toUpperCase()
        if (!uuid.test(wire)) throw new Error(messages.invalidLocalSwatchId)
        const record = {
          _class: 'MSImmutableForeignSwatch',
          do_objectID: uid().toUpperCase(),
          symbolPrivate: false,
          ...old,
          libraryID: libraryID.toUpperCase(),
          remoteSwatchID: remote,
          sourceLibraryName: typeof row.sourceLibraryName === 'string' && row.sourceLibraryName ? row.sourceLibraryName : libraryID,
          localSwatch: { ...structuredClone(row.localSwatch), do_objectID: wire },
        }
        if (index >= 0) entries[index] = record
        else entries.push(record)
        owned[key] = wire
        const variable = system.variables[key]
        const collection = variable ? system.collections[variable.collection] : undefined
        if (collection && !collection.name) collection.name = record.sourceLibraryName
      }
    }
    if (entries.length) target.foreignSwatches = entries
    if (Object.keys(owned).length) target.sketchSwatchVariables = owned
  }
  // Only a library's own shared definitions acquire its identity.
  // Already-foreign entries continue to belong to their original library,
  // unless this install adopted an embedded foreign style into the explicit
  // library release (its namespaced key now exists).
  const fidelity=source?.sharedStyleFidelity as Record<string,{ nativeCornerSettings?:unknown; model?:unknown }>|undefined
  const foreign=new Set<string>()
  if (source) {
    for (const table of ['foreignTextStyles','foreignLayerStyles']) {
      const records=source[table]
      if(Array.isArray(records)) for(const row of records) foreign.add(row?.localSharedStyle?.do_objectID)
    }
  }
  const existingStyles=system.sketchContainers?.sketchInstalledStyles as Record<string,string>|undefined
  const existingFidelity=system.sketchContainers?.sharedStyleFidelity as Record<string,Record<string,unknown>>|undefined
  const styles={...existingStyles}
  const localFidelity={...existingFidelity}
  let wroteStyle=false, wroteFidelity=false
  for (const [id,style] of Object.entries(incoming.styles)) {
    if (!id || id.includes('/')) continue
    if (style.kind!=='paint' && style.kind!=='text') continue
    const key=namespace(id)
    const installed = Object.hasOwn(system.styles, key)
    const retainedForeign = !installed && foreign.has(id) && Object.hasOwn(system.styles, id)
    const targetKey = installed ? key : retainedForeign ? id : undefined
    if (!targetKey) continue
    if (installed) {
      styles[key]=pkg.id
      wroteStyle=true
    }
    if (fidelity && Object.hasOwn(fidelity,id)) {
      const sourceEntry = fidelity[id] as Record<string, unknown>
      const nextEntry: Record<string, unknown> = { ...localFidelity[targetKey] }
      for (const [field, value] of Object.entries(sourceEntry)) {
        if (field === 'model' && style.kind !== 'text') continue
        nextEntry[field] = structuredClone(value)
      }
      if (sourceEntry.nativeCornerSettings === undefined) delete nextEntry.nativeCornerSettings
      if (sourceEntry.model === undefined && style.kind === 'text') delete nextEntry.model
      localFidelity[targetKey] = nextEntry
      wroteFidelity = true
    }
  }
  if (wroteStyle && Object.keys(styles).length) ensureTarget().sketchInstalledStyles=styles
  if (wroteFidelity && Object.keys(localFidelity).length) ensureTarget().sharedStyleFidelity=localFidelity
}

export type InheritSketchTypographyOptions = {
  /** Keep explicit variable bindings (e.g. remapped Color Variables during
   * Replace Library) instead of clearing them when inheriting a text style. */
  preserveBindings?: boolean
}

// Sketch stores the source size with the style, FD stores it on the layer.
// Change inherited sizes only. Mixed runs or manual overrides keep their size.
export function inheritLibraryTextSize(node: DesignNode, from: unknown, to: unknown, options?: InheritSketchTypographyOptions) {
  const before=(from as {fontSize?:number})?.fontSize
  const after=(to as {fontSize?:number})?.fontSize
  if (node.kind !== 'text' || typeof before !== 'number' ||
      typeof after !== 'number' || !Number.isFinite(after) || after < 1 || after > 4096) return
  const preserveBindings = !!options?.preserveBindings
  const boundSize = !!node.bindings?.fontSize
  if (preserveBindings ? (boundSize || node.fontSize !== before) : (node.fontSize !== before && !boundSize)) return
  if (boundSize) clearSketchStyleBindings(node, ['fontSize'])
  node.fontSize=after
  let clearedRunSize = false
  for (const [index, run] of (node.textRuns ?? []).entries()) {
    const boundRun = !!node.bindings?.[`textRuns.${index}.fontSize`]
    if (preserveBindings && boundRun) continue
    if (run.fontSize === before || boundRun) {
      run.fontSize = after
      if (boundRun) clearedRunSize = true
    }
  }
  if (clearedRunSize) clearSketchTextRunFields(node, ['fontSize'])
}

// Library and local style changes must carry the same inherited attributes.
export function inheritSketchTypography(n: DesignNode, from:unknown, to:unknown, options?: InheritSketchTypographyOptions) {
  if(n.kind!=='text' || !from || !to) return
  const preserveBindings = !!options?.preserveBindings
  const before=from as Typography, after=to as Typography
  const includeColor = after.includeColor !== false
  const includeAlignment = after.includeAlignment !== false
  const forcedColor = before.includeColor === false && includeColor
  const colorIncluded = includeColor && (forcedColor || before.color !== after.color)
  const forcedAlignment = before.includeAlignment === false && includeAlignment
  const alignmentIncluded = includeAlignment && (forcedAlignment || before.align !== after.align)
  const hasBinding = (path: string) => !!n.bindings && Object.hasOwn(n.bindings, path)
  const hasBindingPrefix = (prefix: string) =>
    !!n.bindings && Object.keys(n.bindings).some(key => key === prefix || key.startsWith(`${prefix}.`))
  const allowBoundOverwrite = (path: string) => !preserveBindings && hasBinding(path)
  if (before.fontSize !== after.fontSize)
    inheritLibraryTextSize(n, { fontSize: before.fontSize ?? 16 }, after, options)
  if (colorIncluded && after.color && !n.styleRefs?.fills) {
    const hadBaseFillBinding = hasBinding('fills') || hasBindingPrefix('fills.0')
    const boundRunColors = new Set<number>()
    for (const index of (n.textRuns ?? []).keys()) {
      if (hasBinding(`textRuns.${index}.color`)) boundRunColors.add(index)
    }
    const base = n.fills[0], previous = before.color ?? base?.color
    if (!preserveBindings && (forcedColor || hadBaseFillBinding)) {
      if (n.bindings) {
        const nextBindings = { ...n.bindings }
        for (const key of Object.keys(nextBindings)) {
          if (key === 'fills' || key === 'fills.0' || key.startsWith('fills.0.')) delete nextBindings[key]
        }
        if (Object.keys(nextBindings).length) n.bindings = nextBindings
        else delete n.bindings
      }
      if (n.fills.length) {
        n.fills[0] = base?.kind === 'solid' ? { ...base, color: after.color } : paint(after.color)
      } else {
        n.fills = [paint(after.color)]
      }
    } else if (!hadBaseFillBinding) {
      if (base?.kind === 'solid' && (forcedColor || base.color === previous)) base.color = after.color
      if (!base) n.fills.push(paint(after.color))
    }
    if (!preserveBindings && (forcedColor || boundRunColors.size > 0)) clearSketchTextRunFields(n, ['color'])
    for (const [index, run] of (n.textRuns ?? []).entries()) {
      if (preserveBindings && boundRunColors.has(index)) continue
      if (run.color && (forcedColor || run.color === previous || (!preserveBindings && boundRunColors.has(index)))) run.color = after.color
    }
  }
  const previousHeight = before.lineHeightAuto ? 0 :
    before.lineHeightPixels ?? (before.lineHeight ?? 1.35) * (before.fontSize ?? 16)
  const lineHeightChanged = before.lineHeightPixels !== after.lineHeightPixels || before.lineHeightAuto !== after.lineHeightAuto
  if (n.textStyle) {
    const inheritedLineHeightAuto = Boolean(n.textStyle.lineHeightAuto) === Boolean(before.lineHeightAuto)
    const inheritedLineHeightPixels = n.textStyle.lineHeightPixels === before.lineHeightPixels
    const lineHeightPixelsInherits =
      !(preserveBindings && hasBinding('textStyle.lineHeightPixels')) &&
      ((inheritedLineHeightAuto && inheritedLineHeightPixels) || allowBoundOverwrite('textStyle.lineHeightPixels'))
    if (lineHeightChanged && lineHeightPixelsInherits) {
      if (after.lineHeightAuto !== undefined) n.textStyle.lineHeightAuto = after.lineHeightAuto
      else delete n.textStyle.lineHeightAuto
    }
    if (before.fontId !== after.fontId && after.fontId &&
        (!(preserveBindings && hasBinding('textStyle.fontId')) &&
          (n.textStyle.fontId === (before.fontId ?? 'default') || allowBoundOverwrite('textStyle.fontId')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.fontId'])
      n.textStyle.fontId = after.fontId
    }
    if (before.weight !== after.weight && after.weight !== undefined &&
        (!(preserveBindings && hasBinding('textStyle.weight')) &&
          (n.textStyle.weight === (before.weight ?? 400) || allowBoundOverwrite('textStyle.weight')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.weight'])
      n.textStyle.weight = after.weight
    }
    if (before.italic !== after.italic && after.italic !== undefined &&
        (!(preserveBindings && hasBinding('textStyle.italic')) &&
          ((n.textStyle.italic ?? false) === (before.italic ?? false) || allowBoundOverwrite('textStyle.italic')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.italic'])
      if (after.italic) n.textStyle.italic = true
      else delete n.textStyle.italic
    }
    if (before.textCase !== after.textCase && after.textCase !== undefined &&
        (!(preserveBindings && hasBinding('textStyle.textCase')) &&
          ((n.textStyle.textCase ?? 'original') === (before.textCase ?? 'original') || allowBoundOverwrite('textStyle.textCase')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.textCase'])
      if (after.textCase === 'original') delete n.textStyle.textCase
      else n.textStyle.textCase = after.textCase
    }
    if (before.letterSpacing !== after.letterSpacing && after.letterSpacing !== undefined &&
        (!(preserveBindings && hasBinding('textStyle.letterSpacing')) &&
          (n.textStyle.letterSpacing === (before.letterSpacing ?? 0) || allowBoundOverwrite('textStyle.letterSpacing')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.letterSpacing'])
      n.textStyle.letterSpacing = after.letterSpacing
    }
    if (before.lineHeight !== after.lineHeight && after.lineHeight !== undefined &&
        (!(preserveBindings && hasBinding('textStyle.lineHeight')) &&
          (n.textStyle.lineHeight === (before.lineHeight ?? 1.35) || allowBoundOverwrite('textStyle.lineHeight')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.lineHeight'])
      n.textStyle.lineHeight = after.lineHeight
    }
    if (before.lineHeightPixels !== after.lineHeightPixels && lineHeightPixelsInherits) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.lineHeightPixels'])
      if (after.lineHeightPixels !== undefined) n.textStyle.lineHeightPixels = after.lineHeightPixels
      else delete n.textStyle.lineHeightPixels
    }
    if (before.paragraphSpacing !== after.paragraphSpacing && after.paragraphSpacing !== undefined &&
        (!(preserveBindings && hasBinding('textStyle.paragraphSpacing')) &&
          ((n.textStyle.paragraphSpacing ?? 0) === (before.paragraphSpacing ?? 0) || allowBoundOverwrite('textStyle.paragraphSpacing')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.paragraphSpacing'])
      n.textStyle.paragraphSpacing = after.paragraphSpacing
    }
    if (before.paragraphIndent !== after.paragraphIndent && after.paragraphIndent !== undefined &&
        (!(preserveBindings && hasBinding('textStyle.paragraphIndent')) &&
          ((n.textStyle.paragraphIndent ?? 0) === (before.paragraphIndent ?? 0) || allowBoundOverwrite('textStyle.paragraphIndent')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.paragraphIndent'])
      n.textStyle.paragraphIndent = after.paragraphIndent
    }
    if (alignmentIncluded && after.align &&
        (!(preserveBindings && hasBinding('textStyle.align')) &&
          (forcedAlignment || n.textStyle.align === (before.align ?? 'start') || allowBoundOverwrite('textStyle.align')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.align'])
      n.textStyle.align = after.align
    }
    if (includeAlignment && before.verticalAlign !== after.verticalAlign && after.verticalAlign &&
        (!(preserveBindings && hasBinding('textStyle.verticalAlign')) &&
          ((n.textStyle.verticalAlign ?? 'top') === (before.verticalAlign ?? 'top') || allowBoundOverwrite('textStyle.verticalAlign')))) {
      if (!preserveBindings) clearSketchStyleBindings(n, ['textStyle.verticalAlign'])
      n.textStyle.verticalAlign = after.verticalAlign
    }
  }
  const clearedRunFields = new Set<string>()
  for (const [index, run] of (n.textRuns ?? []).entries()) {
    if (before.weight !== after.weight &&
        (!(preserveBindings && hasBinding(`textRuns.${index}.weight`)) &&
          (run.weight === before.weight || allowBoundOverwrite(`textRuns.${index}.weight`)))) {
      run.weight = after.weight
      if (!preserveBindings) clearedRunFields.add('weight')
    }
    if (before.italic !== after.italic && after.italic !== undefined &&
        (!(preserveBindings && hasBinding(`textRuns.${index}.italic`)) &&
          ((run.italic ?? before.italic ?? false) === (before.italic ?? false) || allowBoundOverwrite(`textRuns.${index}.italic`)))) {
      if (after.italic) run.italic = true
      else delete run.italic
      if (!preserveBindings) clearedRunFields.add('italic')
    }
    if (before.textCase !== after.textCase && after.textCase !== undefined &&
        (!(preserveBindings && hasBinding(`textRuns.${index}.textCase`)) &&
          ((run.textCase ?? before.textCase ?? 'original') === (before.textCase ?? 'original') || allowBoundOverwrite(`textRuns.${index}.textCase`)))) {
      if (after.textCase === 'original') delete run.textCase
      else run.textCase = after.textCase
      if (!preserveBindings) clearedRunFields.add('textCase')
    }
    if (before.letterSpacing !== after.letterSpacing &&
        (!(preserveBindings && hasBinding(`textRuns.${index}.letterSpacing`)) &&
          (run.letterSpacing === before.letterSpacing || allowBoundOverwrite(`textRuns.${index}.letterSpacing`)))) {
      run.letterSpacing = after.letterSpacing
      if (!preserveBindings) clearedRunFields.add('letterSpacing')
    }
    const p = run.paragraph
    if (!p) continue
    if (alignmentIncluded && after.align && (forcedAlignment || p.align === before.align)) p.align = after.align
    if (p.indent === before.paragraphIndent && after.paragraphIndent !== undefined) p.indent = after.paragraphIndent
    if (p.spacing === before.paragraphSpacing && after.paragraphSpacing !== undefined) p.spacing = after.paragraphSpacing
    if (lineHeightChanged && p.minimumLineHeight === p.maximumLineHeight && Math.abs(p.minimumLineHeight - previousHeight) < 1e-8)
      p.minimumLineHeight = p.maximumLineHeight = after.lineHeightPixels ?? 0
  }
  for (const field of ['underline', 'strikethrough'] as const) {
    const beforeVal = before[field] === true
    const afterVal = after[field] === true
    if (beforeVal === afterVal) continue
    const textLength = typeof n.text === 'string' ? n.text.length : 0
    if (afterVal && textLength > 0 && !(n.textRuns?.length)) {
      n.textRuns = [{ start: 0, end: textLength, [field]: true }]
      if (!preserveBindings) clearedRunFields.add(field)
    } else {
      let modified = false
      for (const [index, run] of (n.textRuns ?? []).entries()) {
        const bindingPath = `textRuns.${index}.${field}`
        if (preserveBindings && hasBinding(bindingPath)) continue
        const matchesBefore = (run[field] === true) === beforeVal
        if (!matchesBefore && !allowBoundOverwrite(bindingPath)) continue
        if (afterVal) run[field] = true
        else delete run[field]
        modified = true
      }
      if (modified && !preserveBindings) clearedRunFields.add(field)
    }
  }
  if (clearedRunFields.size) clearSketchTextRunFields(n, [...clearedRunFields])
}

function resolveInstanceOverrideTarget(doc: DesignDocument, owner: DesignNode, key: string): DesignNode | undefined {
  if (key === '$root') return owner
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.instanceOrigin?.owner === owner.id && candidate.instanceOrigin.key === key) return candidate
  }
  const compId = owner.instance?.componentId
  if (!compId) return undefined
  const segments = key.split('/')
  let currentComp: string | undefined = compId
  for (let i = 0; i < segments.length; i++) {
    const comp = currentComp ? doc.nodes[currentComp] : undefined
    if (!comp) return undefined
    const seg = segments[i]
    const stack = [...comp.children]
    let matched: DesignNode | undefined
    let matchedById: DesignNode | undefined
    while (stack.length) {
      const id = stack.pop()
      if (!id) continue
      const n = doc.nodes[id]
      if (!n) continue
      if (n.componentKey === seg) { matched = n; break }
      if (!matchedById && n.id === seg) matchedById = n
      if (!n.instance) for (const child of n.children) stack.push(child)
    }
    matched ??= matchedById
    if (!matched) return undefined
    if (i === segments.length - 1) return matched
    const prefix = segments.slice(0, i + 1).join('/')
    const swapped = owner.instance?.overrides[prefix]?.swapComponent
    currentComp = typeof swapped === 'string' ? swapped : matched.instance?.componentId
  }
  return undefined
}

/** Sync inherited typography (including fill color and text runs) into an
 * instance override record when its linked library text style updates. */
export function syncInstanceOverrideTextStyle(
  doc: DesignDocument,
  owner: DesignNode,
  key: string,
  from: unknown,
  to: unknown,
  options?: InheritSketchTypographyOptions,
) {
  const ov = owner.instance?.overrides[key]
  if (!ov || !from || !to) return
  const base = resolveInstanceOverrideTarget(doc, owner, key)
  if (!base || base.kind !== 'text') return
  const scratch = {
    kind: 'text' as const,
    text: typeof ov.text === 'string' ? ov.text : typeof base?.text === 'string' ? base.text : '',
    fontSize: typeof ov.fontSize === 'number' ? ov.fontSize : base?.fontSize ?? 16,
    fills: cloneValue((Array.isArray(ov.fills) ? ov.fills : base?.fills) ?? []),
    textStyle: ov.textStyle && typeof ov.textStyle === 'object' ? cloneValue(ov.textStyle) : base?.textStyle ? cloneValue(base.textStyle) : undefined,
    textRuns: Array.isArray(ov.textRuns) ? cloneValue(ov.textRuns) : base?.textRuns ? cloneValue(base.textRuns) : undefined,
    styleRefs: ov.styleRefs ?? base?.styleRefs,
    bindings: ov.bindings && typeof ov.bindings === 'object' ? cloneValue(ov.bindings) : base?.bindings ? cloneValue(base.bindings) : undefined,
  } as DesignNode
  const before = {
    fontSize: scratch.fontSize,
    fills: cloneValue(scratch.fills),
    textStyle: cloneValue(scratch.textStyle),
    textRuns: cloneValue(scratch.textRuns),
    bindings: cloneValue(scratch.bindings),
  }
  inheritSketchTypography(scratch, from, to, options)
  if (scratch.fontSize !== before.fontSize) ov.fontSize = scratch.fontSize
  if (!equalValue(scratch.fills, before.fills)) ov.fills = scratch.fills
  if (!equalValue(scratch.textStyle, before.textStyle) && scratch.textStyle) ov.textStyle = scratch.textStyle
  if (!equalValue(scratch.textRuns, before.textRuns) && scratch.textRuns) ov.textRuns = scratch.textRuns
  if (ov.bindings && !equalValue(scratch.bindings, before.bindings)) {
    if (scratch.bindings && Object.keys(scratch.bindings).length) ov.bindings = scratch.bindings
    else delete ov.bindings
  }
}

/** Sync shared corners into an instance override record when its linked
 * library layer style updates. */
export function syncInstanceOverrideSharedCorners(doc: DesignDocument, owner: DesignNode, key: string, corners?: SharedCorners) {
  if (!corners?.enabled) return
  const ov = owner.instance?.overrides[key]
  if (!ov) return
  const base = resolveInstanceOverrideTarget(doc, owner, key)
  if (!base || !['rectangle', 'frame'].includes(base.kind)) return
  const scratch = {
    kind: base.kind,
    radii: [...((Array.isArray(ov.radii) ? ov.radii : base.radii) as DesignNode['radii'])],
    smoothing: typeof ov.smoothing === 'number' ? ov.smoothing : base.smoothing,
    autoCorners: ov.autoCorners === null ? undefined : (ov.autoCorners ?? base.autoCorners),
    cornerStyle: ov.cornerStyle === null ? undefined : (ov.cornerStyle ?? base.cornerStyle),
    cornerStyles: ov.cornerStyles === null ? undefined : (ov.cornerStyles ?? base.cornerStyles),
  } as DesignNode
  applySharedCorners(scratch, corners)
  ov.radii = [...scratch.radii]
  ov.smoothing = scratch.smoothing
  if (scratch.autoCorners) ov.autoCorners = true
  else if (ov.autoCorners !== undefined || base.autoCorners) (ov as Record<string, unknown>).autoCorners = null
  if (scratch.cornerStyle) ov.cornerStyle = scratch.cornerStyle
  else if (ov.cornerStyle !== undefined || base.cornerStyle) (ov as Record<string, unknown>).cornerStyle = null
  if (ov.cornerStyles !== undefined || base.cornerStyles) (ov as Record<string, unknown>).cornerStyles = null
}
