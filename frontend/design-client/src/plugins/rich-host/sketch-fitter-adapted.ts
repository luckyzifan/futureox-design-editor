import { buildSketchPluginBundle } from './sketch-plugin'
import type { PluginBundle } from './manifest'

/**
 * Auditable restricted JavaScript adaptation of the prompt-free commands
 * (`Fit To Widest`, `Fit To Tallest`) from the legacy CocoaScript Sketch plugin
 * "Fitter" (#4962).
 *
 * - Runs strictly inside the isolated QuickJS Sketch plugin host with zero
 *   native permissions, zero CocoaScript selectors, and zero OS input dialogs.
 * - Intentionally does NOT claim compatibility with the original upstream
 *   CocoaScript package (which continues to fail closed with `unsupported_api`).
 */
export const ADAPTED_SKETCH_FITTER_MANIFEST = Object.freeze({
  name: 'Fitter (Restricted JS Adaptation)',
  identifier: 'futureox.adapted.sketch.fitter',
  version: '1.0.0-js-adapted',
  commands: [
    {
      name: 'Fit To Widest',
      identifier: 'fit-to-widest',
      script: 'fitter-adapted.js',
      handler: 'fitToWidest',
    },
    {
      name: 'Fit To Tallest',
      identifier: 'fit-to-tallest',
      script: 'fitter-adapted.js',
      handler: 'fitToTallest',
    },
  ],
})

export const ADAPTED_SKETCH_FITTER_SCRIPT = `'use strict';
const sketch = require('sketch');

function targetSelectionLayers() {
  const doc = sketch.getSelectedDocument();
  if (!doc || !doc.selectedLayers) return [];
  return doc.selectedLayers.layers.filter(function (layer) {
    return layer && layer.frame && layer.type !== 'Page';
  });
}

function refitParentGroups(layers) {
  const seen = new Set();
  for (let i = 0; i < layers.length; i++) {
    let parent = layers[i].parent;
    while (parent && parent.type === 'Group') {
      if (!seen.has(parent.id) && typeof parent.adjustToFit === 'function') {
        seen.add(parent.id);
        parent.adjustToFit();
      }
      parent = parent.parent;
    }
  }
}

function fitToWidest() {
  const layers = targetSelectionLayers();
  if (layers.length < 2) {
    sketch.UI.message('Select at least 2 layers to fit width.');
    return;
  }
  let maxWidth = 0;
  for (let i = 0; i < layers.length; i++) {
    const w = Number(layers[i].frame.width);
    if (Number.isFinite(w) && w > maxWidth) maxWidth = w;
  }
  if (!(maxWidth > 0)) return;
  for (let i = 0; i < layers.length; i++) {
    const f = layers[i].frame;
    layers[i].frame = { x: f.x, y: f.y, width: maxWidth, height: f.height };
  }
  refitParentGroups(layers);
}

function fitToTallest() {
  const layers = targetSelectionLayers();
  if (layers.length < 2) {
    sketch.UI.message('Select at least 2 layers to fit height.');
    return;
  }
  let maxHeight = 0;
  for (let i = 0; i < layers.length; i++) {
    const h = Number(layers[i].frame.height);
    if (Number.isFinite(h) && h > maxHeight) maxHeight = h;
  }
  if (!(maxHeight > 0)) return;
  for (let i = 0; i < layers.length; i++) {
    const f = layers[i].frame;
    layers[i].frame = { x: f.x, y: f.y, width: f.width, height: maxHeight };
  }
  refitParentGroups(layers);
}

module.exports = { fitToWidest: fitToWidest, fitToTallest: fitToTallest };
`

export function createAdaptedSketchFitterBundle(): PluginBundle {
  return buildSketchPluginBundle(
    ADAPTED_SKETCH_FITTER_MANIFEST,
    new Map([['fitter-adapted.js', ADAPTED_SKETCH_FITTER_SCRIPT]]),
  )
}
