// Sketch Style.BlendingMode enum and Sketch <-> Figma blend mode mapping
// embedded in the isolated Sketch plugin runtime (#4928).
export const SKETCH_BLENDING_SOURCE = `
  const SKETCH_BLENDING_TO_FIGMA = Object.freeze({
    normal: 'NORMAL', darken: 'DARKEN', multiply: 'MULTIPLY', colorburn: 'COLOR_BURN',
    lighten: 'LIGHTEN', screen: 'SCREEN', colordodge: 'COLOR_DODGE', overlay: 'OVERLAY',
    softlight: 'SOFT_LIGHT', hardlight: 'HARD_LIGHT', difference: 'DIFFERENCE',
    exclusion: 'EXCLUSION', hue: 'HUE', saturation: 'SATURATION', color: 'COLOR',
    luminosity: 'LUMINOSITY',
  })
  const SKETCH_BLENDING_NUMBERS = [
    'NORMAL', 'DARKEN', 'MULTIPLY', 'COLOR_BURN', 'LIGHTEN', 'SCREEN', 'COLOR_DODGE',
    'OVERLAY', 'SOFT_LIGHT', 'HARD_LIGHT', 'DIFFERENCE', 'EXCLUSION', 'HUE',
    'SATURATION', 'COLOR', 'LUMINOSITY',
  ]
  const FIGMA_TO_SKETCH_BLENDING = Object.freeze({
    PASS_THROUGH: 'Normal', NORMAL: 'Normal', DARKEN: 'Darken', MULTIPLY: 'Multiply',
    COLOR_BURN: 'ColorBurn', LINEAR_BURN: 'ColorBurn', LIGHTEN: 'Lighten', SCREEN: 'Screen',
    COLOR_DODGE: 'ColorDodge', LINEAR_DODGE: 'ColorDodge', OVERLAY: 'Overlay',
    SOFT_LIGHT: 'SoftLight', HARD_LIGHT: 'HardLight', DIFFERENCE: 'Difference',
    EXCLUSION: 'Exclusion', HUE: 'Hue', SATURATION: 'Saturation', COLOR: 'Color',
    LUMINOSITY: 'Luminosity',
  })
  const SKETCH_BLENDING_MODE_ENUM = Object.freeze({
    Normal: 'Normal', Darken: 'Darken', Multiply: 'Multiply', ColorBurn: 'ColorBurn',
    Lighten: 'Lighten', Screen: 'Screen', ColorDodge: 'ColorDodge', Overlay: 'Overlay',
    SoftLight: 'SoftLight', HardLight: 'HardLight', Difference: 'Difference',
    Exclusion: 'Exclusion', Hue: 'Hue', Saturation: 'Saturation', Color: 'Color',
    Luminosity: 'Luminosity',
  })
  function resolveSketchBlendingMode(value) {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < SKETCH_BLENDING_NUMBERS.length) {
      return SKETCH_BLENDING_NUMBERS[value]
    }
    if (typeof value === 'string') {
      const key = value.trim().toLowerCase().replace(/[^a-z]/g, '')
      if (Object.prototype.hasOwnProperty.call(SKETCH_BLENDING_TO_FIGMA, key)) {
        return SKETCH_BLENDING_TO_FIGMA[key]
      }
    }
    throw new Error('invalid_value: Unsupported Sketch Style.blendingMode: ' + String(value))
  }
`
