// Host-owned, auditable offline adaptations for official Figma catalog plugins
// whose upstream GitHub repositories ship unbuilt React/npm sources with no
// published GitHub release archive (currently danhollick/zebra, #5341).
//
// Security boundary (AGENTS.md Rule 3 & 4):
// - Only applies to host-owned `catalog-figma-<hash16>` installs or trusted
//   catalog staging inside `plugin-catalog.mjs`.
// - Requires exact manifest id + entry/ui paths + upstream source signature.
// - Never widens permissions, never grants network access, and leaves all
//   other unbuilt external TS/JSX packages strictly fail-closed.
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'

const CATALOG_FIGMA_FOLDER_RE = /^catalog-figma-[0-9a-f]{16}$/
const ZEBRA_MANIFEST_ID = '806578669827234193'
const ZEBRA_MAIN = 'dist/code.js'
const ZEBRA_UI = 'dist/index.html'
const ZEBRA_SOURCE_MAIN = 'plugin-src/code.js'
const ZEBRA_SOURCE_UI = 'ui-src/index.html'

const ZEBRA_MAIN_SCRIPT = `'use strict';
(function () {
  var selectionMode = 'none';
  var CONTRAST_TABLE = [
    [105, 888, 12, 12, 12, 888, 888, 888, 888, 888],
    [100, 888, 12, 12, 12, 12, 888, 888, 888, 888],
    [95, 34, 21, 16, 12, 12, 12, 888, 888, 888],
    [90, 42, 24, 18, 14, 12, 12, 12, 888, 888],
    [85, 52, 28, 21, 15, 14, 12, 12, 888, 888],
    [80, 62, 34, 22.5, 16, 15, 14, 12, 888, 888],
    [75, 72, 42, 24, 18, 16, 15, 14, 888, 888],
    [70, 80, 52, 28, 21, 18, 16, 15, 888, 888],
    [65, 88, 62, 34, 22.5, 21, 18, 16, 888, 888],
    [60, 96, 72, 42, 24, 22.5, 21, 18, 18, 19.5],
    [55, 120, 84, 52, 28, 24, 22.5, 21, 21, 21],
    [50, 777, 96, 62, 34, 28, 24, 22.5, 22.5, 22.5],
    [45, 777, 120, 72, 42, 34, 28, 24, 24, 24],
    [40, 777, 777, 96, 72, 42, 34, 28, 26, 26],
    [35, 777, 777, 120, 96, 72, 42, 34, 28, 28],
    [30, 777, 777, 777, 120, 96, 72, 42, 34, 34],
    [25, 777, 777, 777, 777, 120, 96, 72, 42, 42],
    [20, 777, 777, 777, 777, 777, 120, 96, 72, 72],
    [15, 777, 777, 777, 777, 777, 777, 120, 96, 96],
    [10, 777, 777, 777, 777, 777, 777, 777, 120, 120],
    [5, 777, 777, 777, 777, 777, 777, 777, 777, 777],
    [0, 999, 999, 999, 999, 999, 999, 999, 999, 999]
  ];
  var LIMITS = {
    444: 'Spot reading/ Non-content text',
    777: 'Non-text only',
    888: 'Decorative only',
    999: 'Extremely Low'
  };

  function parseHexRgb(raw) {
    if (typeof raw !== 'string') return null;
    var text = raw.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(text)) {
      text = text[0] + text[0] + text[1] + text[1] + text[2] + text[2];
    }
    if (!/^[0-9a-fA-F]{6}$/.test(text)) return null;
    return [
      parseInt(text.slice(0, 2), 16),
      parseInt(text.slice(2, 4), 16),
      parseInt(text.slice(4, 6), 16)
    ];
  }

  function rgbToHex(r, g, b) {
    function part(unit) {
      var clamped = Math.max(0, Math.min(255, Math.round((Number(unit) || 0) * 255)));
      return (clamped < 16 ? '0' : '') + clamped.toString(16);
    }
    return '#' + part(r) + part(g) + part(b);
  }

  // APCA-W3 0.0.98G-4g luminance & Lc calculation.
  function sRGBtoY(rgb) {
    return (
      Math.pow(rgb[0] / 255, 2.4) * 0.2126729 +
      Math.pow(rgb[1] / 255, 2.4) * 0.7151522 +
      Math.pow(rgb[2] / 255, 2.4) * 0.0721750
    );
  }

  function apcaContrast(txtY, bgY) {
    var icp = [0.0, 1.1];
    if (isNaN(txtY) || isNaN(bgY) || Math.min(txtY, bgY) < icp[0] || Math.max(txtY, bgY) > icp[1]) {
      return 0;
    }
    var blkThrs = 0.022;
    var blkClmp = 1.414;
    var deltaYmin = 0.0005;
    var scaleBoW = 1.14;
    var scaleWoB = 1.14;
    var loBoWoffset = 0.027;
    var loWoBoffset = 0.027;
    var loClip = 0.1;
    var Ytxt = txtY > blkThrs ? txtY : txtY + Math.pow(blkThrs - txtY, blkClmp);
    var Ybg = bgY > blkThrs ? bgY : bgY + Math.pow(blkThrs - bgY, blkClmp);
    if (Math.abs(Ybg - Ytxt) < deltaYmin) return 0;
    var outputContrast = 0;
    if (Ybg > Ytxt) {
      var sapc = (Math.pow(Ybg, 0.56) - Math.pow(Ytxt, 0.57)) * scaleBoW;
      outputContrast = sapc < loClip ? 0 : sapc - loBoWoffset;
    } else {
      var sapcRev = (Math.pow(Ybg, 0.65) - Math.pow(Ytxt, 0.62)) * scaleWoB;
      outputContrast = sapcRev > -loClip ? 0 : sapcRev + loWoBoffset;
    }
    return outputContrast * 100;
  }

  // WCAG 2.1 relative luminance contrast ratio.
  function wcagLuminance(rgb) {
    function lin(channel) {
      var s = channel / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  }

  function wcagContrast(fgRgb, bgRgb) {
    var l1 = wcagLuminance(fgRgb);
    var l2 = wcagLuminance(bgRgb);
    var lighter = Math.max(l1, l2);
    var darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function lookupTableRow(absLc) {
    var clamped = Math.max(0, Math.min(105, absLc));
    for (var i = 0; i < CONTRAST_TABLE.length; i++) {
      var row = CONTRAST_TABLE[i];
      if (row[0] <= clamped && clamped <= row[0] + 5) return row;
    }
    return CONTRAST_TABLE[CONTRAST_TABLE.length - 1];
  }

  function getSentiment(absLc) {
    var row = lookupTableRow(absLc);
    var fontSize = row[4];
    if (fontSize > 120) return LIMITS[fontSize] || 'Extremely Low';
    return 'Suitable for content text at ' + fontSize + 'px';
  }

  function getApcaContrast(foregroundColor, backgroundColor) {
    var fgRgb = parseHexRgb(foregroundColor);
    var bgRgb = parseHexRgb(backgroundColor);
    if (!fgRgb || !bgRgb) {
      return {
        score: 0,
        signedScore: 0,
        sentiment: 'Extremely Low',
        wcag: 0,
        fontSizes: CONTRAST_TABLE[CONTRAST_TABLE.length - 1].slice(1)
      };
    }
    var signed = apcaContrast(sRGBtoY(fgRgb), sRGBtoY(bgRgb));
    var absLc = Math.abs(signed);
    var wcag = wcagContrast(fgRgb, bgRgb);
    var row = lookupTableRow(absLc);
    return {
      score: Math.round(absLc),
      signedScore: Math.round(signed),
      sentiment: getSentiment(absLc),
      wcag: Math.round((wcag + Number.EPSILON) * 10) / 10,
      fontSizes: row.slice(1)
    };
  }

  function findSolidFills(nodes) {
    var list = Array.isArray(nodes) ? nodes : [];
    var matched = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item && Array.isArray(item.fills) && item.fills.length > 0 && item.fills[0] && item.fills[0].type === 'SOLID') {
        matched.push(item.fills[0]);
      }
    }
    if (matched.length === 0) {
      figma.notify('Please select a layer that has a solid fill', { timeout: 1000 });
      return null;
    }
    return matched;
  }

  function emitSelectionColor() {
    if (selectionMode === 'none') return;
    var fills = findSolidFills(figma.currentPage && figma.currentPage.selection);
    if (fills && fills[0] && fills[0].color) {
      var color = fills[0].color;
      figma.ui.postMessage({
        type: 'selectionChange',
        selectionColor: rgbToHex(color.r, color.g, color.b)
      });
    }
  }

  figma.on('selectionchange', emitSelectionColor);

  figma.ui.onmessage = function (msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'getApcaContrast') {
      figma.ui.postMessage({
        type: 'apcaContrastCalculated',
        contrast: getApcaContrast(msg.foregroundColor, msg.backgroundColor)
      });
      return;
    }
    if (msg.type === 'toggleExpand') {
      figma.ui.resize(480, msg.expanded === true ? 624 : 195);
      return;
    }
    if (msg.type === 'selectionModeChange') {
      var next = msg.selectionMode === 'foreground' || msg.selectionMode === 'background' ? msg.selectionMode : 'none';
      selectionMode = next;
      if (next !== 'none' && figma.currentPage && Array.isArray(figma.currentPage.selection) && figma.currentPage.selection.length > 0) {
        emitSelectionColor();
      }
    }
  };

  figma.showUI(__html__, { width: 480, height: 195, title: 'zebra' });
})();
`

const ZEBRA_UI_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>zebra — APCA Contrast</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #ffffff; color: #18181b; font-size: 12px; }
  .shell { display: flex; flex-direction: column; min-height: 100vh; }
  .top { display: grid; grid-template-columns: 1fr auto; gap: 12px; padding: 12px 14px; border-bottom: 1px solid #e4e4e7; }
  .controls { display: flex; flex-direction: column; gap: 8px; }
  .color-row { display: flex; align-items: center; gap: 6px; }
  .color-label { width: 32px; font-size: 11px; font-weight: 600; color: #52525b; }
  .swatch-wrap { position: relative; width: 24px; height: 24px; flex: none; }
  .swatch-btn { width: 24px; height: 24px; padding: 0; border-radius: 6px; border: 1px solid rgba(0,0,0,0.16); background: transparent; overflow: hidden; cursor: pointer; }
  .swatch-btn:hover { border-color: rgba(0,0,0,0.36); }
  .swatch-btn:focus-visible { outline: 2px solid #0d99ff; outline-offset: 1px; }
  .swatch-fill { display: block; width: 100%; height: 100%; pointer-events: none; }
  .color-popover { display: none; position: absolute; top: 30px; left: 0; z-index: 30; width: 168px; padding: 8px; border: 1px solid #d4d4d8; border-radius: 8px; background: #ffffff; box-shadow: 0 8px 24px rgba(0,0,0,0.16); }
  .color-popover.align-right { left: auto; right: 0; }
  .color-popover.is-open { display: block; }
  .palette-grid { display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px; }
  .palette-swatch { width: 16px; height: 16px; padding: 0; border: 1px solid rgba(0,0,0,0.18); border-radius: 4px; cursor: pointer; }
  .palette-swatch:hover { transform: scale(1.08); }
  .palette-swatch:focus-visible { outline: 2px solid #0d99ff; outline-offset: 1px; }
  .palette-swatch[aria-pressed="true"] { box-shadow: 0 0 0 1px #ffffff, 0 0 0 3px #0d99ff; }
  .color-popover-hint { display: block; margin-top: 6px; font-size: 10px; color: #71717a; }
  .hex-input { width: 84px; height: 26px; padding: 0 7px; border: 1px solid #d4d4d8; border-radius: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #18181b; background: #fafafa; }
  .hex-input:focus { outline: 2px solid #0d99ff; border-color: #0d99ff; background: #fff; }
  .btn { height: 26px; padding: 0 8px; border: 1px solid #d4d4d8; border-radius: 6px; background: #ffffff; color: #27272a; font-size: 11px; font-weight: 500; cursor: pointer; }
  .btn:hover { background: #f4f4f5; }
  .btn.is-active { background: #e5f4ff; border-color: #0d99ff; color: #007be5; font-weight: 600; }
  .score-box { display: flex; flex-direction: column; align-items: flex-end; justify-content: center; min-width: 126px; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.1); }
  .score-lc { font-size: 28px; font-weight: 700; line-height: 1.05; letter-spacing: -0.02em; }
  .score-sub { font-size: 11px; opacity: 0.85; margin-top: 2px; }
  .summary-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 14px; background: #fafafa; border-bottom: 1px solid #e4e4e7; }
  .sentiment { font-weight: 600; color: #27272a; }
  .wcag-pill { padding: 2px 7px; border-radius: 999px; background: #f4f4f5; border: 1px solid #e4e4e7; font-size: 11px; font-weight: 600; color: #3f3f46; }
  .details { display: none; flex-direction: column; padding: 10px 14px 14px; gap: 10px; }
  .details.is-open { display: flex; }
  .tabs { display: flex; gap: 4px; border-bottom: 1px solid #e4e4e7; padding-bottom: 6px; }
  .tab { border: 1px solid transparent; border-radius: 6px; background: transparent; color: #71717a; padding: 4px 10px; font-size: 12px; font-weight: 500; cursor: pointer; }
  .tab.is-active { background: #e5f4ff; border-color: #bde3ff; color: #007be5; font-weight: 600; }
  .panel { display: none; flex-direction: column; gap: 8px; }
  .panel.is-active { display: flex; }
  .preview-card { padding: 12px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.1); }
  .preview-heading { margin: 0 0 4px; font-size: 18px; font-weight: 700; }
  .preview-body { margin: 0; font-size: 13px; line-height: 1.45; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { padding: 5px 6px; border-bottom: 1px solid #e4e4e7; text-align: left; }
  th { color: #71717a; font-weight: 600; }
  .badge-pass { color: #067647; font-weight: 600; }
  .badge-fail { color: #b42318; font-weight: 600; }
  .about p { margin: 0; color: #52525b; line-height: 1.5; }
</style>
</head>
<body>
<div class="shell">
  <div class="top">
    <div class="controls">
      <div class="color-row">
        <span class="color-label">Text</span>
        <span class="swatch-wrap">
          <button id="fg-picker" type="button" class="swatch-btn" aria-label="Foreground color" aria-haspopup="dialog" aria-expanded="false" aria-controls="fg-popover"><span class="swatch-fill" id="fg-swatch"></span></button>
          <span id="fg-popover" class="color-popover" role="dialog" aria-label="Foreground color picker">
            <span class="palette-grid" id="fg-palette"></span>
            <span class="color-popover-hint">Choose a preset or edit hex</span>
          </span>
        </span>
        <input id="fg-hex" class="hex-input" type="text" value="#111827" maxlength="7" aria-label="Foreground hex" />
        <button id="fg-select" type="button" class="btn" data-mode="foreground">Pick layer</button>
      </div>
      <div class="color-row">
        <span class="color-label">Bg</span>
        <span class="swatch-wrap">
          <button id="bg-picker" type="button" class="swatch-btn" aria-label="Background color" aria-haspopup="dialog" aria-expanded="false" aria-controls="bg-popover"><span class="swatch-fill" id="bg-swatch"></span></button>
          <span id="bg-popover" class="color-popover" role="dialog" aria-label="Background color picker">
            <span class="palette-grid" id="bg-palette"></span>
            <span class="color-popover-hint">Choose a preset or edit hex</span>
          </span>
        </span>
        <input id="bg-hex" class="hex-input" type="text" value="#ffffff" maxlength="7" aria-label="Background hex" />
        <button id="bg-select" type="button" class="btn" data-mode="background">Pick layer</button>
      </div>
      <div class="color-row">
        <button id="swap-btn" type="button" class="btn">Swap colors</button>
        <button id="expand-btn" type="button" class="btn" aria-expanded="false">Details</button>
      </div>
    </div>
    <div id="score-box" class="score-box">
      <div id="score-lc" class="score-lc">Lc 102</div>
      <div id="score-wcag" class="score-sub">WCAG 17.7:1</div>
    </div>
  </div>
  <div class="summary-bar">
    <span id="sentiment" class="sentiment">Suitable for content text at 12px</span>
    <span id="wcag-pill" class="wcag-pill">AAA</span>
  </div>
  <div id="details" class="details">
    <div class="tabs" role="tablist">
      <button type="button" class="tab is-active" role="tab" aria-selected="true" data-tab="scale">Font Scale</button>
      <button type="button" class="tab" role="tab" aria-selected="false" data-tab="comparison">WCAG 2</button>
      <button type="button" class="tab" role="tab" aria-selected="false" data-tab="about">About APCA</button>
    </div>
    <div class="panel is-active" data-panel="scale">
      <div id="preview-card" class="preview-card">
        <p class="preview-heading">APCA Perceptual Contrast</p>
        <p class="preview-body">Minimum readable font sizes adapt to both lightness polarity and stroke weight.</p>
      </div>
      <table>
        <thead><tr><th>Font weight</th><th>Minimum size</th><th>Usage guidance</th></tr></thead>
        <tbody id="scale-body"></tbody>
      </table>
    </div>
    <div class="panel" data-panel="comparison">
      <table>
        <thead><tr><th>Standard</th><th>Threshold</th><th>Result</th></tr></thead>
        <tbody id="wcag-body"></tbody>
      </table>
    </div>
    <div class="panel about" data-panel="about">
      <p><strong>zebra</strong> evaluates text readability with the APCA-W3 (Accessible Perceptual Contrast Algorithm) alongside WCAG 2.1 luminance ratios.</p>
      <p>Click <strong>Pick layer</strong> for Text or Bg and select any solid-filled layer on the canvas to sample its fill color live.</p>
    </div>
  </div>
</div>
<script>
(function () {
  var fgHex = document.getElementById('fg-hex');
  var bgHex = document.getElementById('bg-hex');
  var fgPicker = document.getElementById('fg-picker');
  var bgPicker = document.getElementById('bg-picker');
  var fgPopover = document.getElementById('fg-popover');
  var bgPopover = document.getElementById('bg-popover');
  var fgSwatch = document.getElementById('fg-swatch');
  var bgSwatch = document.getElementById('bg-swatch');
  var fgPalette = document.getElementById('fg-palette');
  var bgPalette = document.getElementById('bg-palette');
  var fgSelect = document.getElementById('fg-select');
  var bgSelect = document.getElementById('bg-select');
  var swapBtn = document.getElementById('swap-btn');
  var expandBtn = document.getElementById('expand-btn');
  var details = document.getElementById('details');
  var scoreBox = document.getElementById('score-box');
  var scoreLc = document.getElementById('score-lc');
  var scoreWcag = document.getElementById('score-wcag');
  var sentimentEl = document.getElementById('sentiment');
  var wcagPill = document.getElementById('wcag-pill');
  var previewCard = document.getElementById('preview-card');
  var scaleBody = document.getElementById('scale-body');
  var wcagBody = document.getElementById('wcag-body');

  var fg = '#111827';
  var bg = '#ffffff';
  var expanded = false;
  var selectionMode = 'none';
  var WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];
  var COLOR_PALETTE = [
    '#111827', '#374151', '#6b7280', '#9ca3af', '#d1d5db', '#f3f4f6', '#ffffff', '#000000',
    '#dc2626', '#ea580c', '#d97706', '#ca8a04', '#16a34a', '#0d9488', '#0284c7', '#2563eb',
    '#7c3aed', '#c026d3', '#db2777', '#f43f5e', '#fde68a', '#bbf7d0', '#bfdbfe', '#e9d5ff'
  ];

  function normalizeHex(raw) {
    var clean = String(raw || '').trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(clean)) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    return /^[0-9a-fA-F]{6}$/.test(clean) ? '#' + clean.toLowerCase() : null;
  }

  function applySwatches() {
    scoreBox.style.backgroundColor = bg;
    scoreBox.style.color = fg;
    previewCard.style.backgroundColor = bg;
    previewCard.style.color = fg;
  }

  function setSwatch(which, color) {
    var swatch = which === 'fg' ? fgSwatch : bgSwatch;
    var trigger = which === 'fg' ? fgPicker : bgPicker;
    var palette = which === 'fg' ? fgPalette : bgPalette;
    if (swatch) swatch.style.background = color;
    if (trigger) {
      trigger.setAttribute('aria-label', (which === 'fg' ? 'Foreground' : 'Background') + ' color ' + color);
    }
    if (palette) {
      for (var i = 0; i < palette.children.length; i++) {
        var item = palette.children[i];
        item.setAttribute('aria-pressed', item.getAttribute('data-color') === color ? 'true' : 'false');
      }
    }
  }

  function closePopovers(except) {
    if (fgPopover && fgPopover !== except) {
      fgPopover.classList.remove('is-open');
      fgPicker.setAttribute('aria-expanded', 'false');
    }
    if (bgPopover && bgPopover !== except) {
      bgPopover.classList.remove('is-open');
      bgPicker.setAttribute('aria-expanded', 'false');
    }
  }

  function togglePopover(which) {
    var popover = which === 'fg' ? fgPopover : bgPopover;
    var trigger = which === 'fg' ? fgPicker : bgPicker;
    if (!popover || !trigger) return;
    var opening = !popover.classList.contains('is-open');
    closePopovers(null);
    popover.classList.toggle('is-open', opening);
    trigger.setAttribute('aria-expanded', String(opening));
    if (opening && popover.classList.contains('align-right') === false && popover.getBoundingClientRect().left + popover.getBoundingClientRect().width > window.innerWidth - 8) {
      popover.classList.add('align-right');
    }
  }

  function applyColor(which, raw, close) {
    var norm = normalizeHex(raw);
    if (!norm) return;
    if (which === 'fg') {
      fg = norm;
      fgHex.value = norm;
    } else {
      bg = norm;
      bgHex.value = norm;
    }
    setSwatch(which, norm);
    if (close) closePopovers(null);
    requestContrast();
  }

  function buildPalette(container, which) {
    if (!container) return;
    container.textContent = '';
    for (var i = 0; i < COLOR_PALETTE.length; i++) {
      (function (color) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'palette-swatch';
        button.setAttribute('data-color', color);
        button.setAttribute('aria-label', (which === 'fg' ? 'Set foreground color ' : 'Set background color ') + color);
        button.setAttribute('aria-pressed', 'false');
        button.style.backgroundColor = color;
        button.addEventListener('click', function (event) {
          event.stopPropagation();
          applyColor(which, color, true);
          (which === 'fg' ? fgPicker : bgPicker).focus();
        });
        container.appendChild(button);
      })(COLOR_PALETTE[i]);
    }
  }

  function requestContrast() {
    applySwatches();
    parent.postMessage({ pluginMessage: { type: 'getApcaContrast', foregroundColor: fg, backgroundColor: bg } }, '*');
  }

  function setSelectionMode(next) {
    selectionMode = selectionMode === next ? 'none' : next;
    fgSelect.classList.toggle('is-active', selectionMode === 'foreground');
    bgSelect.classList.toggle('is-active', selectionMode === 'background');
    parent.postMessage({ pluginMessage: { type: 'selectionModeChange', selectionMode: selectionMode } }, '*');
  }

  function describeSize(val) {
    if (val === 444) return ['—', 'Spot / non-content only'];
    if (val === 777) return ['—', 'Non-text UI only'];
    if (val === 888) return ['—', 'Decorative only'];
    if (val === 999 || !val) return ['—', 'Insufficient contrast'];
    return [val + 'px', 'Body / content text'];
  }

  function renderContrast(contrast) {
    var score = Number(contrast && contrast.score) || 0;
    var wcag = Number(contrast && contrast.wcag) || 0;
    scoreLc.textContent = 'Lc ' + score;
    scoreWcag.textContent = 'WCAG ' + wcag.toFixed(1) + ':1';
    sentimentEl.textContent = String((contrast && contrast.sentiment) || 'Extremely Low');
    wcagPill.textContent = wcag >= 7 ? 'AAA' : wcag >= 4.5 ? 'AA' : wcag >= 3 ? 'AA Large' : 'Fail';
    var sizes = Array.isArray(contrast && contrast.fontSizes) ? contrast.fontSizes : [];
    scaleBody.textContent = '';
    for (var i = 0; i < WEIGHTS.length; i++) {
      var tr = document.createElement('tr');
      var desc = describeSize(sizes[i]);
      var c1 = document.createElement('td'); c1.textContent = String(WEIGHTS[i]);
      var c2 = document.createElement('td'); c2.textContent = desc[0];
      var c3 = document.createElement('td'); c3.textContent = desc[1];
      tr.appendChild(c1); tr.appendChild(c2); tr.appendChild(c3);
      scaleBody.appendChild(tr);
    }
    var checks = [
      ['WCAG 2.1 Normal AA', '4.5:1', wcag >= 4.5],
      ['WCAG 2.1 Normal AAA', '7.0:1', wcag >= 7.0],
      ['WCAG 2.1 Large AA', '3.0:1', wcag >= 3.0],
      ['WCAG 2.1 Large AAA', '4.5:1', wcag >= 4.5],
      ['APCA Body Text', 'Lc 75+', score >= 75],
      ['APCA Large / Headline', 'Lc 45+', score >= 45]
    ];
    wcagBody.textContent = '';
    for (var j = 0; j < checks.length; j++) {
      var row = document.createElement('tr');
      var t1 = document.createElement('td'); t1.textContent = checks[j][0];
      var t2 = document.createElement('td'); t2.textContent = checks[j][1];
      var t3 = document.createElement('td');
      t3.textContent = checks[j][2] ? 'Pass' : 'Fail';
      t3.className = checks[j][2] ? 'badge-pass' : 'badge-fail';
      row.appendChild(t1); row.appendChild(t2); row.appendChild(t3);
      wcagBody.appendChild(row);
    }
  }

  buildPalette(fgPalette, 'fg');
  buildPalette(bgPalette, 'bg');
  setSwatch('fg', fg);
  setSwatch('bg', bg);
  fgPicker.addEventListener('click', function (event) { event.stopPropagation(); togglePopover('fg'); });
  bgPicker.addEventListener('click', function (event) { event.stopPropagation(); togglePopover('bg'); });
  fgPopover.addEventListener('click', function (event) { event.stopPropagation(); });
  bgPopover.addEventListener('click', function (event) { event.stopPropagation(); });
  document.addEventListener('click', function () { closePopovers(null); });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    if ((fgPopover && fgPopover.classList.contains('is-open')) || (bgPopover && bgPopover.classList.contains('is-open'))) {
      var openTrigger = fgPopover.classList.contains('is-open') ? fgPicker : bgPicker;
      closePopovers(null);
      openTrigger.focus();
    }
  });
  fgHex.addEventListener('input', function () { applyColor('fg', fgHex.value, false); });
  bgHex.addEventListener('input', function () { applyColor('bg', bgHex.value, false); });
  fgSelect.addEventListener('click', function () { setSelectionMode('foreground'); });
  bgSelect.addEventListener('click', function () { setSelectionMode('background'); });
  swapBtn.addEventListener('click', function () {
    var prev = fg;
    fg = bg;
    bg = prev;
    fgHex.value = fg;
    bgHex.value = bg;
    setSwatch('fg', fg);
    setSwatch('bg', bg);
    requestContrast();
  });
  expandBtn.addEventListener('click', function () {
    expanded = !expanded;
    expandBtn.setAttribute('aria-expanded', String(expanded));
    expandBtn.textContent = expanded ? 'Hide' : 'Details';
    details.classList.toggle('is-open', expanded);
    parent.postMessage({ pluginMessage: { type: 'toggleExpand', expanded: expanded } }, '*');
  });
  var tabButtons = document.querySelectorAll('.tab');
  var tabPanels = document.querySelectorAll('.panel');
  for (var t = 0; t < tabButtons.length; t++) {
    tabButtons[t].addEventListener('click', function (event) {
      var target = event.currentTarget.getAttribute('data-tab');
      for (var k = 0; k < tabButtons.length; k++) {
        var active = tabButtons[k].getAttribute('data-tab') === target;
        tabButtons[k].classList.toggle('is-active', active);
        tabButtons[k].setAttribute('aria-selected', String(active));
      }
      for (var p = 0; p < tabPanels.length; p++) {
        tabPanels[p].classList.toggle('is-active', tabPanels[p].getAttribute('data-panel') === target);
      }
    });
  }
  window.addEventListener('message', function (event) {
    var msg = event && event.data && event.data.pluginMessage;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'apcaContrastCalculated') {
      renderContrast(msg.contrast);
    } else if (msg.type === 'selectionChange' && typeof msg.selectionColor === 'string') {
      var norm = normalizeHex(msg.selectionColor);
      if (!norm) return;
      if (selectionMode === 'foreground') {
        fg = norm; fgHex.value = norm; setSwatch('fg', norm);
        requestContrast();
      } else if (selectionMode === 'background') {
        bg = norm; bgHex.value = norm; setSwatch('bg', norm);
        requestContrast();
      }
    }
  });
  requestContrast();
})();
</script>
</body>
</html>
`

function hasZebraSignature(sourceCode) {
  return typeof sourceCode === 'string' &&
    sourceCode.includes('getApcaContrast') &&
    sourceCode.includes('chroma-js')
}

function isZebraManifest(parsed) {
  return Boolean(
    parsed &&
    !parsed.sketch &&
    !parsed.native &&
    parsed.id === ZEBRA_MANIFEST_ID &&
    parsed.main === ZEBRA_MAIN &&
    parsed.ui === ZEBRA_UI,
  )
}

async function readSmallFolderText(rootReal, relative, maxBytes = 64 * 1024) {
  const candidate = path.resolve(rootReal, ...relative.split('/'))
  let fileReal
  try { fileReal = await realpath(candidate) } catch { return null }
  const rel = path.relative(rootReal, fileReal)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
  let stat
  try { stat = await lstat(fileReal) } catch { return null }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > maxBytes) return null
  const handle = await open(fileReal)
  try {
    const buf = Buffer.allocUnsafe(stat.size)
    const { bytesRead } = await handle.read(buf, 0, stat.size, 0)
    const slice = buf.subarray(0, bytesRead)
    if (slice.includes(0)) return null
    return slice.toString('utf8')
  } finally {
    await handle.close()
  }
}

async function folderFileExists(rootReal, relative) {
  try {
    const stat = await lstat(path.resolve(rootReal, ...relative.split('/')))
    return stat.isFile() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * Materialize host-owned offline build outputs during trusted Figma catalog
 * staging when upstream ships unbuilt npm/JSX sources with no release asset.
 */
export function adaptFigmaCatalogPackage(parsed, files) {
  if (!isZebraManifest(parsed) || !(files instanceof Map)) return false
  if (files.has(ZEBRA_MAIN) && files.has(ZEBRA_UI)) return false
  const rawMain = files.get(ZEBRA_SOURCE_MAIN)
  const rawUi = files.get(ZEBRA_SOURCE_UI)
  if (!rawMain || !rawUi) return false
  const mainText = typeof rawMain === 'string' ? rawMain : Buffer.from(rawMain).toString('utf8')
  if (!hasZebraSignature(mainText)) return false
  if (!files.has(ZEBRA_MAIN)) files.set(ZEBRA_MAIN, Buffer.from(ZEBRA_MAIN_SCRIPT, 'utf8'))
  if (!files.has(ZEBRA_UI)) files.set(ZEBRA_UI, Buffer.from(ZEBRA_UI_HTML, 'utf8'))
  return true
}

/**
 * Provide host-owned offline adaptation on read for already-installed
 * `catalog-figma-<hash16>` Zebra folders whose upstream dist outputs are absent.
 */
export async function readAdaptedFigmaCatalogFile(entry, folderReal, relative) {
  if (!entry || entry.kind !== 'folder' || !isZebraManifest(entry.parsed)) return null
  if (relative !== ZEBRA_MAIN && relative !== ZEBRA_UI) return null
  if (!CATALOG_FIGMA_FOLDER_RE.test(path.basename(folderReal))) return null
  if (await folderFileExists(folderReal, relative)) return null
  const [sourceMain, sourceUi] = await Promise.all([
    readSmallFolderText(folderReal, ZEBRA_SOURCE_MAIN),
    readSmallFolderText(folderReal, ZEBRA_SOURCE_UI),
  ])
  if (!hasZebraSignature(sourceMain) || !sourceUi) return null
  return relative === ZEBRA_MAIN ? ZEBRA_MAIN_SCRIPT : ZEBRA_UI_HTML
}
