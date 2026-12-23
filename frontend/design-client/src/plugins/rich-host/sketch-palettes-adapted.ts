import { buildSketchPluginBundle } from './sketch-plugin'
import type { PluginBundle } from './manifest'
import { ADAPTED_SKETCH_PALETTES_SCRIPT } from './sketch-palettes'

export {
  ADAPTED_SKETCH_PALETTES_SCRIPT,
  SKETCH_PALETTES_MANIFEST_ID,
  SKETCH_PALETTE_EXTENSION,
  SKETCH_PALETTE_MAX_BYTES,
  isOriginalSketchPalettesManifest,
  isOriginalSketchPalettesScript,
  isOriginalSketchPalettesUtil,
} from './sketch-palettes'

/**
 * Restricted JS adaptation of Sketch Palettes 2.22 local flat-color commands.
 * It keeps the original command identifiers, runs only in the isolated QuickJS
 * host and uses host-granted palette file hooks plus document-local swatches.
 * Gradient/pattern presets and global presets stay fail-closed `unsupported_api`.
 */
export const ADAPTED_SKETCH_PALETTES_MANIFEST = Object.freeze({
  name: 'Sketch Palettes (Restricted JS Adaptation)',
  identifier: 'futureox.adapted.sketch.palettes',
  version: '2.22-js-adapted',
  commands: [
    { name: 'Load Palette...', identifier: 'loadPalette', script: 'sketchPalettes.js', handler: 'loadPalette' },
    { name: 'Save Palette...', identifier: 'savePalette', script: 'sketchPalettes.js', handler: 'savePalette' },
    { name: 'Clear Palette...', identifier: 'clearPalette', script: 'sketchPalettes.js', handler: 'clearPalette' },
  ],
})

export function createAdaptedSketchPalettesBundle(): PluginBundle {
  return buildSketchPluginBundle(
    ADAPTED_SKETCH_PALETTES_MANIFEST,
    new Map([['sketchPalettes.js', ADAPTED_SKETCH_PALETTES_SCRIPT]]),
  )
}
