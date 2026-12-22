import { buildSketchPluginBundle } from './sketch-plugin'
import type { PluginBundle } from './manifest'

/**
 * Auditable restricted JavaScript adaptation of the 11 similarity criteria ×
 * 3 scopes (33 commands) from the legacy CocoaScript Sketch plugin
 * "Select Similar Layers" 1.6.1 (#5070).
 *
 * - Runs strictly inside the isolated QuickJS Sketch plugin host with zero
 *   native permissions, zero CocoaScript selectors, and zero document mutation
 *   (selection updates only).
 * - Intentionally does NOT claim compatibility with the original upstream
 *   CocoaScript package (which continues to fail closed with `unsupported_api`
 *   in `detectCocoaScriptObjCSyntax`).
 */

export const ADAPTED_SKETCH_SELECT_SIMILAR_SCOPES = Object.freeze([
  { id: 'group', label: 'Current Group' },
  { id: 'artboard', label: 'Current Artboard' },
  { id: 'page', label: 'Current Page' },
] as const)

export const ADAPTED_SKETCH_SELECT_SIMILAR_CRITERIA = Object.freeze([
  { id: 'fill-color', label: 'Fill Color' },
  { id: 'fill-style', label: 'Fill Style' },
  { id: 'border-color', label: 'Border Color' },
  { id: 'border-style', label: 'Border Style' },
  { id: 'font-and-size', label: 'Font & Size' },
  { id: 'text-style', label: 'Text Style' },
  { id: 'opacity', label: 'Opacity' },
  { id: 'blending-mode', label: 'Blending Mode' },
  { id: 'layer-name', label: 'Layer Name' },
  { id: 'layer-type', label: 'Layer Type' },
  { id: 'symbol-master', label: 'Symbol Master' },
] as const)

export type AdaptedSelectSimilarScopeId = (typeof ADAPTED_SKETCH_SELECT_SIMILAR_SCOPES)[number]['id']
export type AdaptedSelectSimilarCriterionId = (typeof ADAPTED_SKETCH_SELECT_SIMILAR_CRITERIA)[number]['id']

function handlerName(criterionId: string, scopeId: string): string {
  const camel = `${criterionId}-${scopeId}`.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
  return `selectSimilar_${camel}`
}

const commands = Object.freeze(
  ADAPTED_SKETCH_SELECT_SIMILAR_CRITERIA.flatMap(criterion =>
    ADAPTED_SKETCH_SELECT_SIMILAR_SCOPES.map(scope =>
      Object.freeze({
        name: `Same ${criterion.label} (${scope.label})`,
        identifier: `same-${criterion.id}-${scope.id}`,
        script: 'select-similar-adapted.js',
        handler: handlerName(criterion.id, scope.id),
      }),
    ),
  ),
)

export const ADAPTED_SKETCH_SELECT_SIMILAR_MANIFEST = Object.freeze({
  name: 'Select Similar Layers (Restricted JS Adaptation)',
  identifier: 'futureox.adapted.sketch.select-similar-layers',
  version: '1.0.0-js-adapted',
  commands,
})

const handlerExports = ADAPTED_SKETCH_SELECT_SIMILAR_CRITERIA.flatMap(criterion =>
  ADAPTED_SKETCH_SELECT_SIMILAR_SCOPES.map(scope => {
    const fn = handlerName(criterion.id, scope.id)
    return `  ${JSON.stringify(fn)}: function () { return runSelectSimilar(${JSON.stringify(criterion.id)}, ${JSON.stringify(scope.id)}); }`
  }),
).join(',\n')

export const ADAPTED_SKETCH_SELECT_SIMILAR_SCRIPT = `'use strict';
const sketch = require('sketch');

function normalizeColor(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function paintSignature(paint, includeStyleDetails) {
  if (!paint || typeof paint !== 'object') return null;
  const fillType = String(paint.fillType || 'Color');
  const enabled = paint.enabled !== false;
  if (!includeStyleDetails && !enabled) return null;
  if (fillType === 'Gradient' && paint.gradient && Array.isArray(paint.gradient.stops)) {
    const stops = paint.gradient.stops.map(function (stop) {
      const pos = typeof stop.position === 'number' && Number.isFinite(stop.position)
        ? Math.round(stop.position * 10000) / 10000 : 0;
      return pos + ':' + normalizeColor(stop.color);
    }).join(',');
    const gradType = String(paint.gradient.gradientType || 'Linear');
    return (includeStyleDetails ? (enabled ? '1:' : '0:') : '') + 'G:' + gradType + ':' + stops;
  }
  if (fillType === 'Pattern') {
    const patternType = paint.pattern ? String(paint.pattern.patternFillType || 'Fill') : 'Fill';
    return (includeStyleDetails ? (enabled ? '1:' : '0:') : '') + 'P:' + patternType;
  }
  return (includeStyleDetails ? (enabled ? '1:' : '0:') : '') + 'C:' + normalizeColor(paint.color);
}

function borderSignature(border, includeThickness) {
  if (!border || typeof border !== 'object' || border.enabled === false) return null;
  const base = paintSignature(border, false);
  if (!base) return null;
  if (!includeThickness) return base;
  const rawThickness = Number(border.thickness);
  const thickness = Number.isFinite(rawThickness) ? Math.round(rawThickness * 1000) / 1000 : 1;
  return base + '@t=' + thickness;
}

function signatureFor(layer, criterion) {
  if (!layer || layer.type === 'Page') return null;
  if (criterion === 'layer-name') {
    return typeof layer.name === 'string' ? layer.name : null;
  }
  if (criterion === 'layer-type') {
    return typeof layer.type === 'string' ? layer.type : null;
  }
  if (criterion === 'symbol-master') {
    if (layer.type !== 'SymbolInstance') return null;
    return typeof layer.symbolId === 'string' && layer.symbolId ? layer.symbolId : null;
  }
  if (criterion === 'opacity') {
    const value = layer.style ? Number(layer.style.opacity) : NaN;
    return Number.isFinite(value) ? String(Math.round(value * 10000)) : null;
  }
  if (criterion === 'blending-mode') {
    return layer.style && typeof layer.style.blendingMode === 'string' ? layer.style.blendingMode : null;
  }
  if (criterion === 'font-and-size') {
    if (layer.type !== 'Text' || !layer.style) return null;
    const family = typeof layer.style.fontFamily === 'string' ? layer.style.fontFamily : '';
    const size = Number(layer.style.fontSize);
    if (!family && !Number.isFinite(size)) return null;
    return family + '|' + (Number.isFinite(size) ? Math.round(size * 100) / 100 : '');
  }
  if (criterion === 'text-style') {
    if (layer.type !== 'Text' || !layer.style) return null;
    if (typeof layer.sharedStyleId === 'string' && layer.sharedStyleId) {
      return 'shared:' + layer.sharedStyleId;
    }
    const family = typeof layer.style.fontFamily === 'string' ? layer.style.fontFamily : '';
    const size = Number(layer.style.fontSize);
    const color = normalizeColor(layer.style.textColor);
    const kerning = layer.style.kerning === null || layer.style.kerning === undefined
      ? '' : String(Math.round(Number(layer.style.kerning) * 1000) / 1000);
    return 'local:' + family + '|' + (Number.isFinite(size) ? Math.round(size * 100) / 100 : '') + '|' + color + '|' + kerning;
  }
  if (criterion === 'fill-color' || criterion === 'fill-style') {
    const fills = layer.style && Array.isArray(layer.style.fills) ? layer.style.fills : [];
    const includeDetails = criterion === 'fill-style';
    const parts = [];
    for (let i = 0; i < fills.length; i++) {
      const sig = paintSignature(fills[i], includeDetails);
      if (sig) parts.push(sig);
    }
    return parts.length ? parts.join(';') : null;
  }
  if (criterion === 'border-color' || criterion === 'border-style') {
    const borders = layer.style && Array.isArray(layer.style.borders) ? layer.style.borders : [];
    const includeThickness = criterion === 'border-style';
    const parts = [];
    for (let i = 0; i < borders.length; i++) {
      const sig = borderSignature(borders[i], includeThickness);
      if (sig) parts.push(sig);
    }
    return parts.length ? parts.join(';') : null;
  }
  return null;
}

function collectDescendants(container, out, seen, skipArtboards) {
  if (!container || !Array.isArray(container.layers)) return;
  const children = container.layers;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child || !child.id || child.type === 'Page') continue;
    if (skipArtboards && (child.type === 'Artboard' || child.type === 'SymbolMaster')) continue;
    if (!seen.has(child.id)) {
      seen.add(child.id);
      out.push(child);
    }
    if (child.type !== 'SymbolInstance') {
      collectDescendants(child, out, seen, skipArtboards);
    }
  }
}

function collectScopeCandidates(doc, selected, scope) {
  const candidates = [];
  const seen = new Set();
  if (scope === 'page') {
    const page = doc.selectedPage;
    if (page) collectDescendants(page, candidates, seen, false);
    return candidates;
  }
  if (scope === 'group') {
    const visitedParents = new Set();
    for (let i = 0; i < selected.length; i++) {
      const parent = selected[i].parent;
      if (!parent || !parent.id || visitedParents.has(parent.id)) continue;
      visitedParents.add(parent.id);
      const children = Array.isArray(parent.layers) ? parent.layers : [];
      for (let j = 0; j < children.length; j++) {
        const child = children[j];
        if (!child || !child.id || child.type === 'Page' || seen.has(child.id)) continue;
        seen.add(child.id);
        candidates.push(child);
      }
    }
    return candidates;
  }
  // artboard scope: descendants of each selected layer's enclosing Artboard / SymbolMaster.
  // Top-level layers outside any artboard stay scoped to non-artboard layers on the current page.
  const visitedArtboards = new Set();
  let collectLoosePageLayers = false;
  for (let i = 0; i < selected.length; i++) {
    const ref = selected[i];
    const artboard = typeof ref.getParentArtboard === 'function' ? ref.getParentArtboard() : null;
    if (artboard && artboard.id) {
      if (ref.id === artboard.id && !seen.has(artboard.id)) {
        seen.add(artboard.id);
        candidates.push(artboard);
      }
      if (!visitedArtboards.has(artboard.id)) {
        visitedArtboards.add(artboard.id);
        collectDescendants(artboard, candidates, seen, false);
      }
    } else {
      collectLoosePageLayers = true;
    }
  }
  if (collectLoosePageLayers && doc.selectedPage) {
    collectDescendants(doc.selectedPage, candidates, seen, true);
  }
  return candidates;
}

function runSelectSimilar(criterion, scope) {
  const doc = sketch.getSelectedDocument();
  if (!doc || !doc.selectedLayers) return;
  const selected = doc.selectedLayers.layers.filter(function (layer) {
    return layer && layer.type !== 'Page';
  });
  if (!selected.length) {
    sketch.UI.message('Select at least one layer to find similar layers.');
    return;
  }
  const targets = new Set();
  for (let i = 0; i < selected.length; i++) {
    const sig = signatureFor(selected[i], criterion);
    if (sig !== null) targets.add(sig);
  }
  if (!targets.size) {
    sketch.UI.message('Selected layers have no matching property for this command.');
    return;
  }
  const candidates = collectScopeCandidates(doc, selected, scope);
  const matched = [];
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const sig = signatureFor(candidate, criterion);
    if (sig !== null && targets.has(sig)) {
      matched.push(candidate);
    }
  }
  if (!matched.length) {
    sketch.UI.message('No similar layers found.');
    return;
  }
  doc.selectedLayers.layers = matched;
}

module.exports = {
${handlerExports}
};
`

export function createAdaptedSketchSelectSimilarBundle(): PluginBundle {
  return buildSketchPluginBundle(
    ADAPTED_SKETCH_SELECT_SIMILAR_MANIFEST,
    new Map([['select-similar-adapted.js', ADAPTED_SKETCH_SELECT_SIMILAR_SCRIPT]]),
  )
}
