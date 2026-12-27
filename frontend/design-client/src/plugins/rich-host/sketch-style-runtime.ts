/**
 * Guest-side Sketch Style bridge. Kept in a string module so sketch-plugin.ts
 * stays below the shipped file-size budget while the compatibility shim still
 * runs inside the same QuickJS closure as the rest of the Sketch adapter.
 */
export const SKETCH_STYLE_SOURCE = `
  function isFiniteStyleNumber(value) {
    return typeof value === 'number' && Number.isFinite(value)
  }

  function sketchShadowEffect(sh, inner) {
    const sc = parseSketchColor(sh && sh.color || '#00000040')
    return {
      type: inner ? 'INNER_SHADOW' : 'DROP_SHADOW',
      visible: !sh || sh.enabled !== false,
      color: { r: sc.r, g: sc.g, b: sc.b, a: sc.a },
      offset: {
        x: sh && isFiniteStyleNumber(sh.x) ? sh.x : 0,
        y: sh && isFiniteStyleNumber(sh.y) ? sh.y : (inner ? 0 : 2),
      },
      radius: sh && isFiniteStyleNumber(sh.blur) ? Math.max(0, sh.blur) : 4,
      spread: sh && isFiniteStyleNumber(sh.spread) ? sh.spread : 0,
      blendMode: 'NORMAL',
    }
  }

  function sketchBlurEffect(blur) {
    const value = blur && typeof blur === 'object' ? blur : {}
    const background = String(value.blurType || value.type || '').toLowerCase() === 'background'
    return {
      type: background ? 'BACKGROUND_BLUR' : 'LAYER_BLUR',
      visible: value.enabled !== false,
      radius: isFiniteStyleNumber(value.radius) ? Math.max(0, value.radius) : 8,
    }
  }

  function applyStyleObject(node, styleObj) {
    if (!styleObj || typeof styleObj !== 'object') return
    const size = sketchNodeSize(node)
    if (isFiniteStyleNumber(styleObj.opacity)) node.opacity = Math.max(0, Math.min(1, styleObj.opacity))
    if (styleObj.blendingMode !== undefined) node.blendMode = resolveSketchBlendingMode(styleObj.blendingMode)
    if (Array.isArray(styleObj.fills)) {
      node.fills = styleObj.fills.map(function (fill) { return sketchFillToFigma(fill, size) })
    }
    if (Array.isArray(styleObj.borders)) {
      const fallbackWeight = isFiniteStyleNumber(node.strokeWeight) ? node.strokeWeight : 1
      const positions = []
      let hasPositions = false
      const strokes = styleObj.borders.map(function (b) {
        const fill = sketchFillToFigma(b, size)
        const thickness = b && isFiniteStyleNumber(b.thickness) ? b.thickness : fallbackWeight
        if (isFiniteStyleNumber(thickness) && thickness >= 0) fill.strokeWeight = thickness
        if (b && typeof b === 'object' && b.position !== undefined) {
          positions.push(b.position)
          hasPositions = true
        } else {
          positions.push(null)
        }
        return fill
      })
      node.strokes = strokes
      if (hasPositions) host('patchSketchStyle', { id: node.id, action: 'borderPositions', positions: positions })
    }
    if (styleObj.borderOptions && typeof styleObj.borderOptions === 'object') {
      host('patchSketchStyle', { id: node.id, action: 'borderOptions', options: styleObj.borderOptions })
    }
    if (styleObj.corners && typeof styleObj.corners === 'object') {
      writeSketchCorners(node, styleObj.corners)
    }
    if (Array.isArray(styleObj.shadows)) {
      const existingEffects = Array.isArray(node.effects) ? node.effects : []
      const preserved = existingEffects.filter(function (e) { return e && e.type !== 'DROP_SHADOW' })
      node.effects = preserved.concat(styleObj.shadows.map(function (sh) { return sketchShadowEffect(sh, false) }))
    }
    if (Array.isArray(styleObj.innerShadows)) {
      const existingEffects = Array.isArray(node.effects) ? node.effects : []
      const preserved = existingEffects.filter(function (e) { return e && e.type !== 'INNER_SHADOW' })
      node.effects = preserved.concat(styleObj.innerShadows.map(function (sh) { return sketchShadowEffect(sh, true) }))
    }
    if (Array.isArray(styleObj.blurs)) {
      const existingEffects = Array.isArray(node.effects) ? node.effects : []
      const preserved = existingEffects.filter(function (e) { return e && e.type !== 'LAYER_BLUR' && e.type !== 'BACKGROUND_BLUR' })
      node.effects = preserved.concat(styleObj.blurs.map(sketchBlurEffect))
    } else if (styleObj.blur !== undefined) {
      const existingEffects = Array.isArray(node.effects) ? node.effects : []
      const preserved = existingEffects.filter(function (e) { return e && e.type !== 'LAYER_BLUR' && e.type !== 'BACKGROUND_BLUR' })
      node.effects = styleObj.blur && typeof styleObj.blur === 'object' ? preserved.concat([sketchBlurEffect(styleObj.blur)]) : preserved
    }
    if (node.type === 'TEXT') {
      if (styleObj.textColor) {
        node.fills = [sketchFillToFigma(styleObj.textColor, size)]
      }
      if (isFiniteStyleNumber(styleObj.fontSize)) {
        node.fontSize = Math.max(1, styleObj.fontSize)
      }
      if (styleObj.kerning === null || isFiniteStyleNumber(styleObj.kerning)) {
        node.letterSpacing = { unit: 'PIXELS', value: styleObj.kerning ?? 0 }
      }
      if (typeof styleObj.fontFamily === 'string' && styleObj.fontFamily.trim()) {
        host('setSketchStyleFontFamily', { id: node.id, family: styleObj.fontFamily.trim() })
      }
      if (styleObj.alignment !== undefined) {
        const map = { left: 'LEFT', center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFIED', justified: 'JUSTIFIED', '0': 'LEFT', '1': 'RIGHT', '2': 'CENTER', '3': 'JUSTIFIED' }
        const mapped = map[String(styleObj.alignment).toLowerCase()]
        if (mapped) node.textAlignHorizontal = mapped
      }
      if (styleObj.textTransform) {
        const t = String(styleObj.textTransform).toLowerCase()
        if (t === 'uppercase') node.textCase = 'UPPER'
        else if (t === 'lowercase') node.textCase = 'LOWER'
        else if (t === 'capitalize' || t === 'title') node.textCase = 'TITLE'
        else if (t === 'none') node.textCase = 'ORIGINAL'
      }
      const textPatch = {}
      if (styleObj.fontWeight !== undefined && (typeof styleObj.fontWeight !== 'number' || Number.isFinite(styleObj.fontWeight))) {
        textPatch.fontWeight = styleObj.fontWeight
      }
      if (styleObj.lineHeight !== undefined && (typeof styleObj.lineHeight !== 'number' || Number.isFinite(styleObj.lineHeight))) {
        textPatch.lineHeight = styleObj.lineHeight
        if (styleObj.__sketchLineHeightUnit === 'MULTIPLIER') textPatch.lineHeightUnit = 'MULTIPLIER'
      }
      if (styleObj.paragraphSpacing !== undefined && (typeof styleObj.paragraphSpacing !== 'number' || Number.isFinite(styleObj.paragraphSpacing))) {
        textPatch.paragraphSpacing = styleObj.paragraphSpacing
      }
      if (styleObj.verticalAlignment !== undefined) textPatch.verticalAlignment = styleObj.verticalAlignment
      if (styleObj.textUnderline !== undefined) textPatch.textUnderline = styleObj.textUnderline
      if (styleObj.textStrikethrough !== undefined) textPatch.textStrikethrough = styleObj.textStrikethrough
      if (Object.keys(textPatch).length) {
        host('patchSketchStyle', { id: node.id, action: 'textStyle', patch: textPatch })
      }
    }
  }

  function makeLiveSketchFills(node) {
    const list = figmaFillsToSketch(node.fills, sketchNodeSize(node))
    for (let i = 0; i < list.length; i++) {
      const item = list[i]
      Object.defineProperty(item, 'enabled', {
        enumerable: true,
        configurable: true,
        get: function () {
          const paint = (Array.isArray(node.fills) ? node.fills : [])[i]
          return paint ? paint.visible !== false : false
        },
        set: function (value) {
          host('setSketchFillEnabled', { id: node.id, index: i, enabled: Boolean(value) })
        },
      })
      if (item.fillType === 'Color') {
        const originalColor = item.color
        Object.defineProperty(item, 'color', {
          enumerable: true,
          configurable: true,
          get: function () {
            const fills = Array.isArray(node.fills) ? node.fills : []
            const paint = fills[i]
            if (!paint || !paint.color) return originalColor
            return rgbaToSketchHex(paint.color, typeof paint.opacity === 'number' ? paint.opacity : 1)
          },
          set: function (value) {
            setSketchLiveFill(node, i, value, undefined)
          },
        })
        Object.defineProperty(item, 'swatch', {
          enumerable: true,
          configurable: true,
          get: function () {
            const fills = Array.isArray(node.fills) ? node.fills : []
            const paint = fills[i]
            const bound = paint && paint.boundVariables && paint.boundVariables.color
            if (!bound || bound.type !== 'VARIABLE_ALIAS' || typeof bound.id !== 'string') return undefined
            return makeSketchSwatchById(bound.id)
          },
          set: function (value) {
            const id = sketchSwatchIdOf(value)
            if (!id) throw new Error('invalid_value: Fill.swatch must be a Sketch Swatch')
            const color = sketchSwatchColorOf(value)
            if (!color) throw new Error('invalid_value: Fill.swatch could not resolve its color')
            setSketchLiveFill(node, i, color, id)
          },
        })
      }
    }
    return list
  }

  function makeSketchStyleItem(node, group, index, item, values) {
    for (const field of Object.keys(values)) {
      const getter = typeof values[field] === 'function'
        ? values[field]
        : function () { return values[field] }
      Object.defineProperty(item, field, {
        enumerable: true,
        configurable: true,
        get: getter,
        set: function (value) { host('setSketchStyleValue', { id: node.id, group: group, index: index, field: field, value: value }) },
      })
    }
    return item
  }

  function makeSketchShadows(node, inner) {
    const type = inner ? 'INNER_SHADOW' : 'DROP_SHADOW'
    const effects = Array.isArray(node.effects) ? node.effects : []
    return effects.flatMap(function (e, index) {
      if (!e || e.type !== type) return []
      const read = function () {
        const current = node.effects[index]
        return current && current.type === type ? current : e
      }
      return [makeSketchStyleItem(node, inner ? 'inner-shadow' : 'shadow', index, {
        isInnerShadow: inner,
      }, {
        color: function () {
          const current = read()
          const c = current.color && typeof current.color === 'object' ? current.color : { r: 0, g: 0, b: 0, a: 1 }
          return rgbaToSketchHex(c, typeof c.a === 'number' ? c.a : 1)
        },
        enabled: function () { return read().visible !== false },
        x: function () { return read().offset?.x ?? 0 },
        y: function () { return read().offset?.y ?? 0 },
        blur: function () { return read().radius ?? 0 },
        spread: function () { return read().spread ?? 0 },
      })]
    })
  }

  function makeSketchBlurs(node) {
    const effects = Array.isArray(node.effects) ? node.effects : []
    return effects.flatMap(function (e, index) {
      if (!e || (e.type !== 'LAYER_BLUR' && e.type !== 'BACKGROUND_BLUR')) return []
      const read = function () {
        const current = node.effects[index]
        return current && (current.type === 'LAYER_BLUR' || current.type === 'BACKGROUND_BLUR') ? current : e
      }
      return [makeSketchStyleItem(node, 'blur', index, {}, {
        enabled: function () { return read().visible !== false },
        radius: function () { return read().radius ?? 0 },
        blurType: function () { return read().type === 'BACKGROUND_BLUR' ? 'Background' : 'Gaussian' },
      })]
    })
  }

  function makeSketchCornerState(node) {
    const snap = host('readNode', { id: node.id })
    return {
      smoothing: typeof snap.cornerSmoothing === 'number' ? snap.cornerSmoothing : 0,
      radii: [
        Number(snap.topLeftRadius) || 0, Number(snap.topRightRadius) || 0,
        Number(snap.bottomRightRadius) || 0, Number(snap.bottomLeftRadius) || 0,
      ],
      cornerStyle: snap.cornerStyle,
    }
  }
  function writeSketchCorners(node, patch) {
    const cornerPatch = {}
    if (patch.radii !== undefined) {
      let radii = patch.radii
      if (typeof radii === 'number') radii = [radii, radii, radii, radii]
      if (!Array.isArray(radii) || !radii.length || radii.length > 4 || !radii.every(function (value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e7 })) {
        throw new Error('invalid_value: Sketch corners.radii must be a nonnegative number or array of up to four numbers')
      }
      cornerPatch.radii = [0, 1, 2, 3].map(function (index) { return radii[Math.min(index, radii.length - 1)] })
    }
    if (patch.smoothing !== undefined) {
      if (typeof patch.smoothing !== 'number' || !Number.isFinite(patch.smoothing) || patch.smoothing < 0 || patch.smoothing > 1) {
        throw new Error('invalid_value: Sketch corners.smoothing must be a number in [0, 1]')
      }
      cornerPatch.smoothing = patch.smoothing
    }
    if (patch.style !== undefined) {
      const mapped = String(patch.style)
      if (!['Auto', 'Rounded', 'Smooth', 'Angled', 'InsideSquare', 'InsideArc'].includes(mapped)) {
        throw new Error('unsupported_api: Sketch corners.style ' + mapped + ' is not available in this local host')
      }
      cornerPatch.style = mapped
    }
    if (Object.keys(cornerPatch).length) {
      host('patchSketchStyle', Object.assign({ id: node.id, action: 'corners' }, cornerPatch))
    }
  }
  function makeSketchBorderOptions(node) {
    const keys = ['lineCapStyle', 'lineJoinStyle', 'dashPattern', 'startArrowhead', 'endArrowhead']
    const readOptions = function () {
      const snap = host('readNode', { id: node.id })
      return snap && snap.sketchBorderOptions ? snap.sketchBorderOptions : {
        lineCapStyle: 'Butt',
        lineJoinStyle: 'Miter',
        dashPattern: [],
        startArrowhead: 'None',
        endArrowhead: 'None',
      }
    }
    return new Proxy({}, {
      ownKeys: function () { return keys.slice() },
      getOwnPropertyDescriptor: function (_target, prop) {
        if (keys.indexOf(String(prop)) < 0) return undefined
        return { enumerable: true, configurable: true, value: readOptions()[prop] }
      },
      get: function (_target, prop) {
        const opts = readOptions()
        if (prop === 'lineCapStyle' || prop === 'lineEnd') return opts.lineCapStyle
        if (prop === 'lineJoinStyle' || prop === 'lineJoin') return opts.lineJoinStyle
        if (prop === 'dashPattern') return Array.isArray(opts.dashPattern) ? opts.dashPattern.slice() : []
        if (prop === 'startArrowhead') return opts.startArrowhead
        if (prop === 'endArrowhead') return opts.endArrowhead
        return undefined
      },
      set: function (_target, prop, value) {
        const key = String(prop)
        if (key === 'lineCapStyle' || key === 'lineEnd' || key === 'lineJoinStyle' || key === 'lineJoin' ||
            key === 'dashPattern' || key === 'startArrowhead' || key === 'endArrowhead') {
          const patch = {}
          patch[key] = value
          host('patchSketchStyle', { id: node.id, action: 'borderOptions', options: patch })
        }
        return true
      },
    })
  }
  function makeSketchCorners(node) {
    return new Proxy({}, {
      get: function (_target, prop) {
        const state = makeSketchCornerState(node)
        if (prop === 'smoothing') return state.smoothing
        if (prop === 'radii') {
          const allSame = state.radii.every(function (value) { return value === state.radii[0] })
          return allSame ? state.radii[0] : state.radii.slice()
        }
        if (prop === 'hasRadii') return state.radii.some(function (value) { return value > 0 })
        if (prop === 'concentric') return false
        if (prop === 'style') {
          if (state.cornerStyle === 'angled') return 'Angled'
          if (state.cornerStyle === 'inside-square') return 'InsideSquare'
          if (state.cornerStyle === 'inside-arc') return 'InsideArc'
          if (state.smoothing > 0) return 'Smooth'
          return state.radii.some(function (value) { return value > 0 }) ? 'Rounded' : 'Auto'
        }
        if (prop === 'radiusAt') {
          return function (index) {
            if (!Number.isInteger(index) || index < 0) throw new Error('invalid_value: corners.radiusAt requires a nonnegative integer')
            return state.radii[index % state.radii.length]
          }
        }
        return undefined
      },
      set: function (_target, prop, value) {
        if (prop === 'smoothing') { writeSketchCorners(node, { smoothing: value }); return true }
        if (prop === 'radii') { writeSketchCorners(node, { radii: value }); return true }
        if (prop === 'style') {
          writeSketchCorners(node, { style: value })
          return true
        }
        if (prop === 'concentric') {
          if (value === true) throw new Error('unsupported_api: concentric Sketch corners are not available in this local host')
          return true
        }
        return true
      },
    })
  }

  function makeStyleProxy(node) {
    return new Proxy({}, {
      get: function (_t, prop) {
        if (prop === 'opacity') return node.opacity
        if (prop === 'blendingMode') return FIGMA_TO_SKETCH_BLENDING[node.blendMode] || 'Normal'
        if (prop === 'fills') return makeLiveSketchFills(node)
        if (prop === 'borders') {
          return figmaFillsToSketch(node.strokes, sketchNodeSize(node)).map(function (border, index) {
            const read = function () {
              const strokes = Array.isArray(node.strokes) ? node.strokes : []
              return strokes[index] || border
            }
            const item = makeSketchStyleItem(node, 'border', index, border, {
              thickness: function () { return read().strokeWeight ?? node.strokeWeight ?? 1 },
              enabled: function () { return read().visible !== false },
              color: function () {
                const current = read()
                const c = current.color && typeof current.color === 'object' ? current.color : { r: 0, g: 0, b: 0, a: 1 }
                return rgbaToSketchHex(c, typeof current.opacity === 'number' ? current.opacity : (typeof c.a === 'number' ? c.a : 1))
              },
            })
            Object.defineProperty(item, 'position', {
              enumerable: true,
              configurable: true,
              get: function () {
                const snap = host('readNode', { id: node.id })
                const pos = snap && Array.isArray(snap.sketchBorderPositions) ? snap.sketchBorderPositions[index] : undefined
                return pos || 'Center'
              },
              set: function (value) {
                host('patchSketchStyle', { id: node.id, action: 'borderPositions', index: index, position: value })
              },
            })
            return item
          })
        }
        if (prop === 'borderOptions') return makeSketchBorderOptions(node)
        if (prop === 'shadows' || prop === 'innerShadows') return makeSketchShadows(node, prop === 'innerShadows')
        if (prop === 'blurs') return makeSketchBlurs(node)
        if (prop === 'corners') return makeSketchCorners(node)
        if (prop === 'blur') return makeSketchBlurs(node)[0]
        if (prop === 'fontSize' && node.type === 'TEXT') return node.fontSize
        if (prop === 'fontFamily' && node.type === 'TEXT') {
          const name = node.fontName
          return name && typeof name.family === 'string' ? name.family : undefined
        }
        if (prop === 'fontWeight' && node.type === 'TEXT') {
          const snap = host('readNode', { id: node.id })
          return snap && snap.sketchTextStyle ? snap.sketchTextStyle.fontWeight : 400
        }
        if (prop === 'lineHeight' && node.type === 'TEXT') {
          const snap = host('readNode', { id: node.id })
          return snap && snap.sketchTextStyle ? snap.sketchTextStyle.lineHeight : null
        }
        if (prop === 'paragraphSpacing' && node.type === 'TEXT') {
          const snap = host('readNode', { id: node.id })
          return snap && snap.sketchTextStyle ? snap.sketchTextStyle.paragraphSpacing : 0
        }
        if (prop === 'verticalAlignment' && node.type === 'TEXT') {
          const snap = host('readNode', { id: node.id })
          return snap && snap.sketchTextStyle ? snap.sketchTextStyle.verticalAlignment : 'top'
        }
        if (prop === 'textUnderline' && node.type === 'TEXT') {
          const snap = host('readNode', { id: node.id })
          return snap && snap.sketchTextStyle ? snap.sketchTextStyle.textUnderline : null
        }
        if (prop === 'textStrikethrough' && node.type === 'TEXT') {
          const snap = host('readNode', { id: node.id })
          return snap && snap.sketchTextStyle ? snap.sketchTextStyle.textStrikethrough : null
        }
        if (prop === 'alignment' && node.type === 'TEXT') {
          const map = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFIED: 'justify' }
          return map[node.textAlignHorizontal] || 'left'
        }
        if (prop === 'textTransform' && node.type === 'TEXT') {
          const map = { UPPER: 'uppercase', LOWER: 'lowercase', TITLE: 'capitalize', ORIGINAL: 'none' }
          return map[node.textCase] || 'none'
        }
        if (prop === 'kerning' && node.type === 'TEXT') {
          const spacing = node.letterSpacing
          return spacing && spacing.unit === 'PIXELS' ? spacing.value : null
        }
        if (prop === 'textColor' && node.type === 'TEXT') {
          const fills = node.fills
          return Array.isArray(fills) && fills[0] ? rgbaToSketchHex(fills[0].color, fills[0].opacity) : '#000000ff'
        }
        if (prop === 'immutableModelObject') return function () { return __makeLocalSketchModelObject(node, 'style') }
        return undefined
      },
      set: function (_t, prop, value) {
        const patch = {}
        patch[prop] = value
        applyStyleObject(node, patch)
        return true
      },
    })
  }

  function makeSketchSharedStyleView(info) {
    if (info.styleType === 'Text') {
      const value = info.value && typeof info.value === 'object' ? info.value : {}
      const view = {}
      if (typeof value.fontSize === 'number') view.fontSize = value.fontSize
      if (typeof value.fontId === 'string') view.fontFamily = value.fontId
      if (typeof value.weight === 'number') view.fontWeight = value.weight
      if (typeof value.letterSpacing === 'number') view.kerning = value.letterSpacing
      if (typeof value.lineHeightPixels === 'number') {
        view.lineHeight = value.lineHeightPixels
      } else if (value.lineHeightAuto === true) {
        view.lineHeight = null
      } else if (typeof value.lineHeight === 'number') {
        view.lineHeight = value.lineHeight
        Object.defineProperty(view, '__sketchLineHeightUnit', { value: 'MULTIPLIER', enumerable: false, configurable: true })
      }
      if (typeof value.paragraphSpacing === 'number') view.paragraphSpacing = value.paragraphSpacing
      if (typeof value.verticalAlign === 'string') view.verticalAlignment = value.verticalAlign
      if (typeof value.textCase === 'string') {
        const tc = { upper: 'uppercase', lower: 'lowercase', title: 'capitalize', original: 'none' }[value.textCase]
        if (tc) view.textTransform = tc
      }
      if (typeof value.color === 'string') view.textColor = value.color
      if (typeof value.align === 'string') {
        view.alignment = value.align === 'center' ? 'center' : value.align === 'end' ? 'right' : value.align === 'justify' ? 'justify' : 'left'
      }
      return view
    }
    const shadows = []
    const innerShadows = []
    const blurs = []
    const effects = Array.isArray(info.effects) ? info.effects : []
    for (let i = 0; i < effects.length; i++) {
      const effect = effects[i]
      if (!effect || typeof effect !== 'object') continue
      if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') {
        const color = effect.color && typeof effect.color === 'object' ? effect.color : { r: 0, g: 0, b: 0, a: 1 }
        const item = {
          color: rgbaToSketchHex(color, typeof color.a === 'number' ? color.a : 1),
          isInnerShadow: effect.type === 'INNER_SHADOW',
          enabled: effect.visible !== false,
          x: effect.offset && typeof effect.offset.x === 'number' ? effect.offset.x : 0,
          y: effect.offset && typeof effect.offset.y === 'number' ? effect.offset.y : 0,
          blur: typeof effect.radius === 'number' ? effect.radius : 0,
          spread: typeof effect.spread === 'number' ? effect.spread : 0,
        }
        ;(effect.type === 'INNER_SHADOW' ? innerShadows : shadows).push(item)
      } else if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') {
        blurs.push({
          enabled: effect.visible !== false,
          radius: typeof effect.radius === 'number' ? effect.radius : 0,
          blurType: effect.type === 'BACKGROUND_BLUR' ? 'Background' : 'Gaussian',
        })
      }
    }
    const borders = (Array.isArray(info.borders) ? info.borders : []).map(function (border) {
      const item = figmaFillsToSketch([border], [1, 1])[0]
      item.thickness = typeof border.thickness === 'number' ? border.thickness : 1
      return item
    })
    return {
      fills: figmaFillsToSketch(Array.isArray(info.fills) ? info.fills : [], [1, 1]),
      borders: borders,
      shadows: shadows,
      innerShadows: innerShadows,
      blurs: blurs,
    }
  }

  function makeSketchSharedStyles(records) {
    const list = Array.isArray(records) ? records : []
    return list.map(function (info) {
      if (!info || typeof info !== 'object' || typeof info.id !== 'string') return null
      const style = Object.freeze(makeSketchSharedStyleView(info))
      return Object.freeze({
        id: info.id,
        name: typeof info.name === 'string' ? info.name : info.id,
        styleType: info.styleType === 'Text' ? 'Text' : 'Layer',
        style: style,
        // The bridge admits local styles only; external-library traversal still fails closed.
        getLibrary: function () { return null },
        getAllInstancesLayers: function () {
          const ids = Array.isArray(info.layerIds) ? info.layerIds : []
          const out = []
          for (let i = 0; i < ids.length; i++) {
            const found = figma.getNodeById(ids[i])
            if (found) out.push(wrapLayer(found))
          }
          return out
        },
      })
    }).filter(Boolean)
  }
`
