import { buildSketchPluginBundle } from './sketch-plugin'
import type { PluginBundle } from './manifest'

/**
 * Auditable restricted JavaScript adaptation of the local sorting workflow
 * from Sketch Symbols Sorter 0.0.6 (#5017).
 *
 * - Runs strictly inside the isolated QuickJS Sketch plugin host with zero
 *   native AppKit controls (`NSView`, `NSComboBox`, `NSMatrix`), zero auto-
 *   confirmation, and zero external links.
 * - Uses the host's cross-platform `UI.getInputFromUser` prompt and
 *   `sketch/settings` so the user explicitly confirms or cancels configuration.
 * - Intentionally does NOT bypass fail-closed AppKit rejection on the original
 *   upstream package (which continues to reject `NSView` with `unsupported_api`).
 */
export const ADAPTED_SKETCH_SYMBOLS_SORTER_MANIFEST = Object.freeze({
  name: 'Symbols Sorter (Restricted JS Adaptation)',
  identifier: 'futureox.adapted.sketch.symbols-sorter',
  version: '0.0.6-js-adapted',
  commands: [
    {
      name: 'Sort Symbols',
      identifier: 'sort-symbols',
      script: 'symbols-sorter-adapted.js',
      handler: 'sortSymbols',
    },
    {
      name: 'Sort Symbols (Configure)',
      identifier: 'configure-sort-symbols',
      script: 'symbols-sorter-adapted.js',
      handler: 'configureAndSortSymbols',
    },
  ],
})

export const ADAPTED_SKETCH_SYMBOLS_SORTER_SCRIPT = `'use strict';
const sketch = require('sketch');
const UI = require('sketch/ui');
const Settings = require('sketch/settings');

const SETTING_ORDER = 'futureox.symbolsSorter.order';
const SETTING_GROUP_BY = 'futureox.symbolsSorter.groupBy';
const SETTING_GAP_X = 'futureox.symbolsSorter.gapX';
const SETTING_GAP_Y = 'futureox.symbolsSorter.gapY';

function parseGap(raw, fallback) {
  const num = Number(String(raw == null ? '' : raw).trim());
  if (!Number.isFinite(num) || num < 0 || num > 10000) return fallback;
  return Math.round(num);
}

function readSettings() {
  const order = Settings.settingForKey(SETTING_ORDER) === 'desc' ? 'desc' : 'asc';
  const groupBy = Settings.settingForKey(SETTING_GROUP_BY) === 'flat' ? 'flat' : 'prefix';
  const gapX = parseGap(Settings.settingForKey(SETTING_GAP_X), 100);
  const gapY = parseGap(Settings.settingForKey(SETTING_GAP_Y), 100);
  return { order: order, groupBy: groupBy, gapX: gapX, gapY: gapY };
}

function validateSymbolsPage(doc) {
  if (!doc || !doc.selectedPage) {
    UI.message('No active page.');
    return null;
  }
  const page = doc.selectedPage;
  if (page.name !== 'Symbols') {
    UI.message('Switch to the Symbols page before sorting symbols.');
    return null;
  }
  const layers = Array.isArray(page.layers) ? page.layers.slice() : [];
  if (layers.length === 0) {
    UI.message('Symbols page is empty.');
    return null;
  }
  for (let i = 0; i < layers.length; i++) {
    if (!layers[i] || layers[i].type !== 'SymbolMaster') {
      UI.message('Symbols page contains non-Symbol layers; sorting aborted to protect the page.');
      return null;
    }
  }
  return { page: page, masters: layers };
}

function groupPrefixOf(name) {
  const text = String(name || '');
  const slash = text.indexOf('/');
  return slash > 0 ? text.slice(0, slash).trim() : '';
}

function applySymbolSort(page, masters, cfg) {
  const indexed = masters.map(function (layer, index) {
    return { layer: layer, index: index, name: String(layer.name || '') };
  });
  indexed.sort(function (a, b) {
    const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase(), 'en');
    if (cmp !== 0) return cfg.order === 'desc' ? -cmp : cmp;
    const exact = a.name.localeCompare(b.name, 'en');
    if (exact !== 0) return cfg.order === 'desc' ? -exact : exact;
    return a.index - b.index;
  });

  // Group into rows by top-level "/" prefix (or single group when flat).
  const groups = [];
  const groupMap = Object.create(null);
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i];
    const key = cfg.groupBy === 'flat' ? '__all__' : groupPrefixOf(entry.name);
    if (!Object.prototype.hasOwnProperty.call(groupMap, key)) {
      groupMap[key] = [];
      groups.push(groupMap[key]);
    }
    groupMap[key].push(entry.layer);
  }

  let cursorY = 0;
  const ordered = [];
  for (let g = 0; g < groups.length; g++) {
    const row = groups[g];
    let cursorX = 0;
    let maxHeight = 0;
    for (let i = 0; i < row.length; i++) {
      const master = row[i];
      const f = master.frame;
      const w = Number.isFinite(Number(f.width)) ? Number(f.width) : 0;
      const h = Number.isFinite(Number(f.height)) ? Number(f.height) : 0;
      master.frame = { x: cursorX, y: cursorY, width: w, height: h };
      cursorX += w + cfg.gapX;
      if (h > maxHeight) maxHeight = h;
      ordered.push(master);
    }
    cursorY += maxHeight + cfg.gapY;
  }

  // Reorder page layers deterministically to match sorted order.
  for (let i = 0; i < ordered.length; i++) {
    ordered[i].index = i;
  }
  UI.message('Sorted ' + ordered.length + ' symbol' + (ordered.length === 1 ? '' : 's') + '.');
}

function promptConfig(initial, onDone) {
  const orderChoices = ['Ascending (A-Z)', 'Descending (Z-A)'];
  const currentOrderLabel = initial.order === 'desc' ? orderChoices[1] : orderChoices[0];
  UI.getInputFromUser(
    'Symbols Sorter: Choose sort order',
    { type: UI.INPUT_TYPE.selection, possibleValues: orderChoices, initialValue: currentOrderLabel },
    function (errOrder, orderValue) {
      if (errOrder) return;
      const nextOrder = orderValue === orderChoices[1] ? 'desc' : 'asc';
      UI.getInputFromUser(
        'Symbols Sorter: Spacing (horizontal,vertical px)',
        { type: UI.INPUT_TYPE.string, initialValue: initial.gapX + ',' + initial.gapY },
        function (errGap, gapValue) {
          if (errGap) return;
          const parts = String(gapValue == null ? '' : gapValue).split(',');
          const nextGapX = parseGap(parts[0], initial.gapX);
          const nextGapY = parseGap(parts.length > 1 ? parts[1] : parts[0], initial.gapY);
          Settings.setSettingForKey(SETTING_ORDER, nextOrder);
          Settings.setSettingForKey(SETTING_GROUP_BY, initial.groupBy);
          Settings.setSettingForKey(SETTING_GAP_X, nextGapX);
          Settings.setSettingForKey(SETTING_GAP_Y, nextGapY);
          onDone({ order: nextOrder, groupBy: initial.groupBy, gapX: nextGapX, gapY: nextGapY });
        }
      );
    }
  );
}

function sortSymbols() {
  const doc = sketch.getSelectedDocument();
  const checked = validateSymbolsPage(doc);
  if (!checked) return;
  const current = readSettings();
  promptConfig(current, function (cfg) {
    applySymbolSort(checked.page, checked.masters, cfg);
  });
}

function configureAndSortSymbols() {
  return sortSymbols();
}

module.exports = {
  sortSymbols: sortSymbols,
  configureAndSortSymbols: configureAndSortSymbols,
};
`

export function createAdaptedSketchSymbolsSorterBundle(): PluginBundle {
  return buildSketchPluginBundle(
    ADAPTED_SKETCH_SYMBOLS_SORTER_MANIFEST,
    new Map([['symbols-sorter-adapted.js', ADAPTED_SKETCH_SYMBOLS_SORTER_SCRIPT]]),
  )
}
