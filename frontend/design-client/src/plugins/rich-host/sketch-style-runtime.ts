/**
 * Guest-side Sketch Style bridge. Kept in a string module so sketch-plugin.ts
 * stays below the shipped file-size budget while the compatibility shim still
 * runs inside the same QuickJS closure as the rest of the Sketch adapter.
 */
export const SKETCH_STYLE_SOURCE = `
  function sketchShadowEffect(sh, inner) {
    const sc = parseSketchColor(sh && sh.color || '#00000040')
    return {
      type: inner ? 'INNER_SHADOW' : 'DROP_SHADOW',
      visible: !sh || sh.enabled !== false,
      color: { r: sc.r, g: sc.g, b: sc.b, a: sc.a },
      offset: {
        x: sh && typeof sh.x === 'number' ? sh.x : 0,
        y: sh && typeof sh.y === 'number' ? sh.y : (inner ? 0 : 2),
      },
      radius: sh && typeof sh.blur === 'number' ? Math.max(0, sh.blur) : 4,
      spread: sh && typeof sh.spread === 'number' ? sh.spread : 0,
      blendMode: 'NORMAL',
    }
  }

  function sketchBlurEffect(blur) {
    const value = blur && typeof blur === 'object' ? blur : {}
    const background = String(value.blurType || value.type || '').toLowerCase() === 'background'
    return {
      type: background ? 'BACKGROUND_BLUR' : 'LAYER_BLUR',
      visible: value.enabled !== false,
      radius: typeof value.radius === 'number' ? Math.max(0, value.radius) : 8,
    }
  }

  function applyStyleObject(node, styleObj) {
    if (!styleObj || typeof styleObj !== 'object') return
    if (typeof styleObj.opacity === 'number') node.opacity = Math.max(0, Math.min(1, styleObj.opacity))
    if (styleObj.blendingMode !== undefined) node.blendMode = resolveSketchBlendingMode(styleObj.blendingMode)
    if (Array.isArray(styleObj.fills)) {
      node.fills = styleObj.fills.map(sketchFillToFigma)
    }
    if (Array.isArray(styleObj.borders)) {
      const fallbackWeight = typeof node.strokeWeight === 'number' ? node.strokeWeight : 1
      const strokes = styleObj.borders.map(function (b) {
        const fill = sketchFillToFigma(b)
        const thickness = b && typeof b.thickness === 'number' ? b.thickness : fallbackWeight
        if (typeof thickness === 'number' && Number.isFinite(thickness) && thickness >= 0) fill.strokeWeight = thickness
        return fill
      })
      node.strokes = strokes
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
        node.fills = [sketchFillToFigma(styleObj.textColor)]
      }
      if (typeof styleObj.fontSize === 'number') {
        node.fontSize = Math.max(1, styleObj.fontSize)
      }
      if (styleObj.kerning === null || typeof styleObj.kerning === 'number') {
        node.letterSpacing = { unit: 'PIXELS', value: styleObj.kerning ?? 0 }
      }
      if (styleObj.alignment) {
        const map = { left: 'LEFT', center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFIED' }
        const mapped = map[String(styleObj.alignment).toLowerCase()]
        if (mapped) node.textAlignHorizontal = mapped
      }
      if (styleObj.textTransform) {
        const t = String(styleObj.textTransform).toLowerCase()
        if (t === 'uppercase') node.textCase = 'UPPER'
        else if (t === 'lowercase') node.textCase = 'LOWER'
        else if (t === 'none') node.textCase = 'ORIGINAL'
      }
    }
  }

  function makeLiveSketchFills(node) {
    const list = figmaFillsToSketch(node.fills)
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
    }
    return list
  }

  function makeSketchStyleItem(node, group, index, item, values) {
    for (const field of Object.keys(values)) {
      Object.defineProperty(item, field, {
        enumerable: true,
        get: values[field],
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
        color: rgbaToSketchHex(e.color, e.color && typeof e.color.a === 'number' ? e.color.a : 1),
        isInnerShadow: inner,
      }, {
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

  function makeStyleProxy(node) {
    return new Proxy({}, {
      get: function (_t, prop) {
        if (prop === 'opacity') return node.opacity
        if (prop === 'blendingMode') return FIGMA_TO_SKETCH_BLENDING[node.blendMode] || 'Normal'
        if (prop === 'fills') return makeLiveSketchFills(node)
        if (prop === 'borders') {
          return figmaFillsToSketch(node.strokes).map(function (border, index) {
            return makeSketchStyleItem(node, 'border', index, border, {
              thickness: function () { return node.strokes[index]?.strokeWeight ?? node.strokeWeight ?? 1 },
            })
          })
        }
        if (prop === 'shadows' || prop === 'innerShadows') return makeSketchShadows(node, prop === 'innerShadows')
        if (prop === 'blurs') return makeSketchBlurs(node)
        if (prop === 'blur') return makeSketchBlurs(node)[0]
        if (prop === 'fontSize' && node.type === 'TEXT') return node.fontSize
        if (prop === 'fontFamily' && node.type === 'TEXT') {
          const name = node.fontName
          return name && typeof name.family === 'string' ? name.family : undefined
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
`
