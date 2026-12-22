import { buildSketchPluginBundle } from './sketch-plugin'
import type { PluginBundle } from './manifest'

/**
 * Auditable restricted JavaScript adaptation of Sketch "Name My Color 1.0" (#5045).
 *
 * - Explicitly exports `onRun` for both `name-fill` and `name-border` commands.
 * - Leaves the host's strict fail-closed missing-handler check completely intact
 *   for legacy third-party scripts that omit `onRun`.
 */
export const ADAPTED_SKETCH_NAME_MY_COLOR_MANIFEST = Object.freeze({
  name: 'Name My Color (Restricted JS Adaptation)',
  identifier: 'futureox.adapted.sketch.name-my-color',
  version: '1.0.0-js-adapted',
  commands: [
    {
      name: 'Name Fill Color',
      identifier: 'name-fill',
      script: 'name-fill.js',
      handlers: { run: 'onRun' },
    },
    {
      name: 'Name Border Color',
      identifier: 'name-border',
      script: 'name-border.js',
      handlers: { run: 'onRun' },
    },
  ],
})

const NAMED_COLORS_HELPER = `'use strict';
const sketch = require('sketch');

const PALETTE = [
  ['Black', 0, 0, 0],
  ['White', 255, 255, 255],
  ['Red', 255, 0, 0],
  ['Green', 0, 128, 0],
  ['Lime', 0, 255, 0],
  ['Blue', 0, 0, 255],
  ['Yellow', 255, 255, 0],
  ['Cyan', 0, 255, 255],
  ['Magenta', 255, 0, 255],
  ['Orange', 255, 165, 0],
  ['Purple', 128, 0, 128],
  ['Pink', 255, 192, 203],
  ['Teal', 0, 128, 128],
  ['Navy', 0, 0, 128],
  ['Gray', 128, 128, 128],
  ['Silver', 192, 192, 192],
  ['Maroon', 128, 0, 0],
  ['Olive', 128, 128, 0],
  ['Coral', 255, 127, 80],
  ['Indigo', 75, 0, 130],
];

function parseHex6(raw) {
  const text = String(raw || '').trim().toLowerCase();
  const match = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/.exec(text);
  if (!match) return null;
  const hex = match[1];
  return {
    hex: '#' + hex,
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

function closestColorName(rgb) {
  let best = PALETTE[0][0];
  let bestDist = Infinity;
  for (let i = 0; i < PALETTE.length; i++) {
    const entry = PALETTE[i];
    const dr = rgb.r - entry[1];
    const dg = rgb.g - entry[2];
    const db = rgb.b - entry[3];
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = entry[0];
    }
  }
  return best;
}

function runColorNamer(sourceKind) {
  const doc = sketch.getSelectedDocument();
  const selected = doc && doc.selectedLayers ? doc.selectedLayers.layers.slice() : [];
  if (selected.length === 0) {
    sketch.UI.message('Select at least one layer to name its color.');
    return;
  }
  let created = 0;
  for (let i = 0; i < selected.length; i++) {
    const layer = selected[i];
    if (!layer || !layer.style || !layer.frame || !layer.parent) continue;
    const list = sourceKind === 'border' ? layer.style.borders : layer.style.fills;
    if (!Array.isArray(list)) continue;
    let enabled = null;
    for (let j = 0; j < list.length; j++) {
      if (list[j] && list[j].enabled !== false && list[j].color) {
        enabled = list[j];
        break;
      }
    }
    if (!enabled) continue;
    const parsed = parseHex6(enabled.color);
    if (!parsed) continue;
    const colorName = closestColorName(parsed);
    const f = layer.frame;
    const labelY = Math.round(f.y + f.height + 8);
    new sketch.Text({
      parent: layer.parent,
      name: colorName,
      text: colorName,
      frame: { x: Math.round(f.x), y: labelY, width: Math.max(80, Math.round(f.width)), height: 20 },
    });
    new sketch.Text({
      parent: layer.parent,
      name: parsed.hex,
      text: parsed.hex,
      frame: { x: Math.round(f.x), y: labelY + 22, width: Math.max(80, Math.round(f.width)), height: 18 },
    });
    created += 1;
  }
  if (created === 0) {
    sketch.UI.message('No enabled ' + sourceKind + ' color found on the selected layers.');
  } else {
    sketch.UI.message('Named ' + created + ' ' + sourceKind + ' color' + (created === 1 ? '' : 's') + '.');
  }
}

module.exports = { runColorNamer: runColorNamer };
`

export const ADAPTED_SKETCH_NAME_FILL_SCRIPT = `'use strict';
const { runColorNamer } = require('./color-namer-core');
function onRun() {
  runColorNamer('fill');
}
exports.onRun = onRun;
`

export const ADAPTED_SKETCH_NAME_BORDER_SCRIPT = `'use strict';
const { runColorNamer } = require('./color-namer-core');
function onRun() {
  runColorNamer('border');
}
exports.onRun = onRun;
`

export function createAdaptedSketchNameMyColorBundle(): PluginBundle {
  return buildSketchPluginBundle(
    ADAPTED_SKETCH_NAME_MY_COLOR_MANIFEST,
    new Map([
      ['color-namer-core.js', NAMED_COLORS_HELPER],
      ['name-fill.js', ADAPTED_SKETCH_NAME_FILL_SCRIPT],
      ['name-border.js', ADAPTED_SKETCH_NAME_BORDER_SCRIPT],
    ]),
  )
}
