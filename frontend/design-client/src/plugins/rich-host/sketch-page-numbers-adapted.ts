import { buildSketchPluginBundle } from './sketch-plugin'
import type { PluginBundle } from './manifest'

/**
 * Auditable restricted JavaScript adaptation of the legacy CocoaScript Sketch
 * plugin "Page Numbers" v0.3 (#5729).
 *
 * - Runs strictly inside the isolated QuickJS Sketch plugin host with zero
 *   native permissions, zero CocoaScript selectors, and zero filesystem or
 *   network access.
 * - Uses the existing bounded in-memory NSAlert form bridge for the four
 *   settings from the original workflow (start number, prefix, suffix, reverse
 *   artboard order) and Sketch Settings for local defaults instead of
 *   NSUserDefaults. Headless hosts without `onPromptInput` fail closed.
 * - Only updates text layers named `{page}` directly inside each artboard,
 *   leaving ordinary text, non-text layers, selection, and other layers
 *   untouched.
 * - Intentionally does NOT claim compatibility with the original upstream
 *   CocoaScript package (which continues to fail closed with `unsupported_api`
 *   in `detectCocoaScriptObjCSyntax`).
 */

export const ADAPTED_SKETCH_PAGE_NUMBERS_MANIFEST = Object.freeze({
  name: 'Page Numbers (Restricted JS Adaptation)',
  identifier: 'futureox.adapted.sketch.page-numbers',
  version: '1.0.0-js-adapted',
  commands: [
    {
      name: 'Page Numbers',
      identifier: 'pagenumbers',
      script: 'page-numbers-adapted.js',
      handler: 'onRun',
    },
  ],
})

export const ADAPTED_SKETCH_PAGE_NUMBERS_SCRIPT = `'use strict';
const sketch = require('sketch');
const Settings = require('sketch/settings');

const PLACEHOLDER_NAME = '{page}';
const SETTING_START_NUMBER = 'defaultStartNumber';
const SETTING_PREFIX = 'defaultPrefix';
const SETTING_SUFFIX = 'defaultSuffix';
const SETTING_REVERSE_ORDER = 'reverseOrder';

function readBooleanSetting(key, fallback) {
  const value = Settings.settingForKey(key);
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = String(value).trim().toLowerCase();
  if (text === 'true' || text === '1' || text === 'yes') return true;
  if (text === 'false' || text === '0' || text === 'no') return false;
  return fallback;
}

function readDefaults() {
  const savedStart = Settings.settingForKey(SETTING_START_NUMBER);
  const savedPrefix = Settings.settingForKey(SETTING_PREFIX);
  const savedSuffix = Settings.settingForKey(SETTING_SUFFIX);
  return {
    startNumber: savedStart === undefined || savedStart === null || savedStart === ''
      ? '1' : String(savedStart),
    prefix: savedPrefix === undefined || savedPrefix === null ? 'Page ' : String(savedPrefix),
    suffix: savedSuffix === undefined || savedSuffix === null ? '.' : String(savedSuffix),
    reverseOrder: readBooleanSetting(SETTING_REVERSE_ORDER, true),
  };
}

function makeLabel(text, frame) {
  const label = NSTextField.alloc().initWithFrame(frame);
  label.setStringValue(text);
  label.setBezeled(false);
  label.setDrawsBackground(false);
  label.setEditable(false);
  label.setSelectable(false);
  return label;
}

function makeTextField(value, frame) {
  const field = NSTextField.alloc().initWithFrame(frame);
  field.setStringValue(value);
  return field;
}

function promptForSettings() {
  const defaults = readDefaults();
  const alert = NSAlert.alloc().init();
  alert.setMessageText('Add Page Number');
  alert.setInformativeText('Set the start number, prefix/suffix, and artboard order.');

  const content = NSView.alloc().initWithFrame(NSMakeRect(0, 0, 380, 134));
  content.setFlipped(true);
  const labelX = 0;
  const fieldX = 132;
  const fieldWidth = 236;
  const fieldHeight = 22;
  const rowHeight = 30;
  let y = 8;

  content.addSubview(makeLabel('Start Number From', NSMakeRect(labelX, y, 126, 18)));
  const startNumberField = makeTextField(defaults.startNumber, NSMakeRect(fieldX, y, fieldWidth, fieldHeight));
  content.addSubview(startNumberField);
  y += rowHeight;

  content.addSubview(makeLabel('Prefix', NSMakeRect(labelX, y, 126, 18)));
  const prefixField = makeTextField(defaults.prefix, NSMakeRect(fieldX, y, fieldWidth, fieldHeight));
  content.addSubview(prefixField);
  y += rowHeight;

  content.addSubview(makeLabel('Suffix', NSMakeRect(labelX, y, 126, 18)));
  const suffixField = makeTextField(defaults.suffix, NSMakeRect(fieldX, y, fieldWidth, fieldHeight));
  content.addSubview(suffixField);
  y += rowHeight;

  const reverseCheckbox = NSButton.alloc().initWithFrame(NSMakeRect(0, y, 380, 18));
  reverseCheckbox.setButtonType(3);
  reverseCheckbox.setTitle('Reverse Artboard Order (Top to Bottom)');
  reverseCheckbox.setState(defaults.reverseOrder ? 1 : 0);
  content.addSubview(reverseCheckbox);

  alert.setAccessoryView(content);
  alert.addButtonWithTitle('Add');
  alert.addButtonWithTitle('Cancel');
  if (alert.runModal() !== 1000) return null;

  return {
    startNumberRaw: startNumberField.stringValue(),
    prefix: prefixField.stringValue(),
    suffix: suffixField.stringValue(),
    reverseOrder: reverseCheckbox.state() === 1,
  };
}

function parseStartNumber(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function applyPageNumbers(doc, options) {
  const pages = Array.isArray(doc.pages) ? doc.pages : [];
  let index = 0;
  for (let p = 0; p < pages.length; p++) {
    const page = pages[p];
    const layers = Array.isArray(page.layers) ? page.layers : [];
    const artboards = [];
    for (let a = 0; a < layers.length; a++) {
      if (layers[a] && layers[a].type === 'Artboard') artboards.push(layers[a]);
    }
    const start = options.reverseOrder ? artboards.length - 1 : 0;
    const end = options.reverseOrder ? -1 : artboards.length;
    const step = options.reverseOrder ? -1 : 1;
    for (let i = start; i !== end; i += step) {
      const artboard = artboards[i];
      const children = Array.isArray(artboard.layers) ? artboard.layers : [];
      for (let k = 0; k < children.length; k++) {
        const layer = children[k];
        if (!layer || layer.type !== 'Text' || layer.name !== PLACEHOLDER_NAME) continue;
        layer.text = String(options.prefix) + String(options.startNumber + index) + String(options.suffix);
        index += 1;
      }
    }
  }
}

function onRun() {
  const doc = sketch.getSelectedDocument();
  if (!doc) return;
  const input = promptForSettings();
  if (!input) return;
  const startNumber = parseStartNumber(input.startNumberRaw);
  if (startNumber === null) {
    sketch.UI.message('Please enter a valid starting number.');
    return;
  }
  const options = {
    startNumber: startNumber,
    prefix: input.prefix,
    suffix: input.suffix,
    reverseOrder: input.reverseOrder,
  };
  Settings.setSettingForKey(SETTING_START_NUMBER, options.startNumber);
  Settings.setSettingForKey(SETTING_PREFIX, options.prefix);
  Settings.setSettingForKey(SETTING_SUFFIX, options.suffix);
  Settings.setSettingForKey(SETTING_REVERSE_ORDER, options.reverseOrder);
  applyPageNumbers(doc, options);
}

module.exports = { onRun: onRun };
`

export function createAdaptedSketchPageNumbersBundle(): PluginBundle {
  return buildSketchPluginBundle(
    ADAPTED_SKETCH_PAGE_NUMBERS_MANIFEST,
    new Map([['page-numbers-adapted.js', ADAPTED_SKETCH_PAGE_NUMBERS_SCRIPT]]),
  )
}
