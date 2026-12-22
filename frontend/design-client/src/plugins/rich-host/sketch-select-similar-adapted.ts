import { buildSketchPluginBundle } from './sketch-plugin'
import type { PluginBundle } from './manifest'

/**
 * Auditable restricted JavaScript adaptation of Sketch "Select Similar Layers 1.6.1"
 * implementing all 33 commands (11 criteria × 3 scopes: group / artboard / page) (#5070).
 *
 * - Runs strictly inside the isolated QuickJS Sketch plugin host with zero
 *   CocoaScript Objective-C selectors and zero document byte mutations
 *   (selection-only).
 * - Preserves strict fail-closed rejection of the original `.cocoascript`
 *   package (`unsupported_api`).
 */
const SELECT_SIMILAR_CRITERIA = [
  ['fill-color', 'Same Fill Color'],
  ['border-color', 'Same Border Color'],
  ['border-thickness', 'Same Border Thickness'],
  ['font-and-size', 'Same Font & Size'],
  ['font-family', 'Same Font Family'],
  ['font-size', 'Same Font Size'],
  ['opacity', 'Same Opacity'],
  ['blending-mode', 'Same Blending Mode'],
  ['layer-name', 'Same Layer Name'],
  ['layer-type', 'Same Layer Type'],
  ['symbol-master', 'Same Symbol Master'],
] as const

const SELECT_SIMILAR_SCOPES = [
  ['group', 'in Same Group'],
  ['artboard', 'in Same Artboard'],
  ['page', 'on Same Page'],
] as const

export const ADAPTED_SKETCH_SELECT_SIMILAR_COMMANDS = Object.freeze(
  SELECT_SIMILAR_CRITERIA.flatMap(([criterion, criterionLabel]) =>
    SELECT_SIMILAR_SCOPES.map(([scope, scopeLabel]) =>
      Object.freeze({
        name: `${criterionLabel} ${scopeLabel}`,
        identifier: `select-${criterion}-${scope}`,
        script: 'select-similar-adapted.js',
        handler: 'onRun',
      }),
    ),
  ),
)

export const ADAPTED_SKETCH_SELECT_SIMILAR_MANIFEST = Object.freeze({
  name: 'Select Similar Layers (Restricted JS Adaptation)',
  identifier: 'futureox.adapted.sketch.select-similar-layers',
  version: '1.6.1-js-adapted',
  commands: ADAPTED_SKETCH_SELECT_SIMILAR_COMMANDS,
})

export const ADAPTED_SKETCH_SELECT_SIMILAR_SCRIPT = `'use strict';
const sketch = require('sketch');

function normalizeColor(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed + 'ff';
  return trimmed;
}

function firstEnabledColor(items) {
  if (!Array.isArray(items)) return null;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item && item.enabled !== false && item.color) {
      return normalizeColor(item.color);
    }
  }
  return null;
}

function firstEnabledThickness(items) {
  if (!Array.isArray(items)) return null;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item && item.enabled !== false && typeof item.thickness === 'number' && Number.isFinite(item.thickness)) {
      return Math.round(item.thickness * 1000) / 1000;
    }
  }
  return null;
}

function criterionKey(layer, criterion) {
  if (!layer) return null;
  const style = layer.style || {};
  switch (criterion) {
    case 'fill-color':
      return firstEnabledColor(style.fills);
    case 'border-color':
      return firstEnabledColor(style.borders);
    case 'border-thickness': {
      const t = firstEnabledThickness(style.borders);
      return t === null ? null : String(t);
    }
    case 'font-and-size': {
      if (layer.type !== 'Text') return null;
      const fam = style.fontFamily || '';
      const sz = typeof style.fontSize === 'number' ? Math.round(style.fontSize * 100) / 100 : null;
      return fam && sz !== null ? fam + '@' + sz : null;
    }
    case 'font-family':
      return layer.type === 'Text' && style.fontFamily ? String(style.fontFamily) : null;
    case 'font-size':
      return layer.type === 'Text' && typeof style.fontSize === 'number'
        ? String(Math.round(style.fontSize * 100) / 100)
        : null;
    case 'opacity': {
      const op = typeof style.opacity === 'number' ? style.opacity : 1;
      return String(Math.round(op * 1000) / 1000);
    }
    case 'blending-mode':
      return String(style.blendingMode || 'Normal');
    case 'layer-name':
      return String(layer.name || '');
    case 'layer-type':
      return String(layer.type || '');
    case 'symbol-master':
      return layer.type === 'SymbolInstance' && layer.symbolId ? String(layer.symbolId) : null;
    default:
      return null;
  }
}

function enclosingArtboard(layer) {
  let cur = layer ? layer.parent : null;
  while (cur && cur.type !== 'Page') {
    if (cur.type === 'Artboard' || cur.type === 'SymbolMaster') return cur;
    cur = cur.parent;
  }
  return null;
}

function collectDescendants(container, out) {
  const children = container && Array.isArray(container.layers) ? container.layers : [];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child) continue;
    out.push(child);
    if (Array.isArray(child.layers) && child.layers.length > 0 && child.type !== 'SymbolInstance') {
      collectDescendants(child, out);
    }
  }
}

function candidatesForScope(doc, anchor, scope) {
  if (scope === 'group') {
    const parent = anchor.parent;
    return parent && Array.isArray(parent.layers) ? parent.layers.slice() : [];
  }
  if (scope === 'artboard') {
    const board = enclosingArtboard(anchor);
    if (!board) {
      const parent = anchor.parent;
      return parent && Array.isArray(parent.layers) ? parent.layers.slice() : [];
    }
    const out = [];
    collectDescendants(board, out);
    return out;
  }
  const page = doc.selectedPage;
  const out = [];
  collectDescendants(page, out);
  return out;
}

function parseCommandId(rawId) {
  const id = String(rawId || '');
  const match = /^select-(.+)-(group|artboard|page)$/.exec(id);
  return match ? { criterion: match[1], scope: match[2] } : null;
}

function onRun(context) {
  const doc = sketch.getSelectedDocument();
  if (!doc || !doc.selectedLayers) return;
  const selected = doc.selectedLayers.layers.slice();
  if (selected.length === 0) {
    sketch.UI.message('Select at least one layer first.');
    return;
  }
  const rawId = context && context.command && typeof context.command.identifier === 'function'
    ? String(context.command.identifier())
    : '';
  const parsed = parseCommandId(rawId);
  if (!parsed) {
    sketch.UI.message('Unknown Select Similar Layers command.');
    return;
  }

  const targetKeys = new Set();
  for (let i = 0; i < selected.length; i++) {
    const k = criterionKey(selected[i], parsed.criterion);
    if (k !== null) targetKeys.add(k);
  }
  if (targetKeys.size === 0) {
    sketch.UI.message('Selected layers do not expose the requested property.');
    return;
  }

  const seenIds = new Set();
  const matched = [];
  for (let i = 0; i < selected.length; i++) {
    const pool = candidatesForScope(doc, selected[i], parsed.scope);
    for (let j = 0; j < pool.length; j++) {
      const candidate = pool[j];
      if (!candidate || seenIds.has(candidate.id)) continue;
      const k = criterionKey(candidate, parsed.criterion);
      if (k !== null && targetKeys.has(k)) {
        seenIds.add(candidate.id);
        matched.push(candidate);
      }
    }
  }
  doc.selectedLayers = matched;
  sketch.UI.message('Selected ' + matched.length + ' similar layer' + (matched.length === 1 ? '' : 's') + '.');
}

exports.onRun = onRun;
`

export function createAdaptedSketchSelectSimilarBundle(): PluginBundle {
  return buildSketchPluginBundle(
    ADAPTED_SKETCH_SELECT_SIMILAR_MANIFEST,
    new Map([['select-similar-adapted.js', ADAPTED_SKETCH_SELECT_SIMILAR_SCRIPT]]),
  )
}
