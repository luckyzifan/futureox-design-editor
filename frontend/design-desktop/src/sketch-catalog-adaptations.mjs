// Host-owned, auditable restricted JavaScript adaptations for legacy CocoaScript
// Sketch catalog plugins whose upstream archives use macOS-only Objective-C
// selector syntax (e.g. [NSOpenPanel openPanel]) solely for picking an output
// folder. Arbitrary user-loaded packages and non-matching scripts continue to
// fail closed with `unsupported_api` in the Sketch plugin host.
import path from 'node:path'

export const SKETCH_RECURSIVE_EXPORT_MANIFEST_ID = 'com.example.sketch.6a1d451c-3dd8-470e-8768-c1e784d9e0e1'
export const SKETCH_RECURSIVE_EXPORT_REPO_IDENTITY = 'commonpike/sketch-recursive-export'

export function isOriginalRecursiveExportScript(source) {
  if (typeof source !== 'string' || source.length < 100 || source.length > 64 * 1024) return false
  return source.includes('[NSOpenPanel openPanel]') &&
    source.includes('browseForDirectory') &&
    source.includes('promptForExportStruct') &&
    source.includes('recurseAndExport')
}

export const ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT = `'use strict';
var sketch = require('sketch');
var UI = require('sketch/ui');
var Async = require('sketch/async');
var Buffer = require('buffer').Buffer;

var MAX_DEPTH = 100;
var MAX_EXPORT_FILES = 120;
var MAX_TOTAL_BYTES = 24 * 1024 * 1024;
// The host Buffer bridge accepts at most 1 MiB per binary call.
var MAX_CHUNK_BYTES = 768 * 1024;
var SUPPORTED_FORMATS = { png: 'png', jpg: 'jpg', jpeg: 'jpg', svg: 'svg', pdf: 'pdf' };

function sanitizeSegment(raw) {
  var cleaned = String(raw == null ? '' : raw)
    .replace(/[\\u0000-\\u001f\\u007f\\\\/:*?"<>|]/g, '-')
    .replace(/\\s+/g, ' ')
    .trim();
  while (cleaned.charAt(0) === '.') cleaned = cleaned.slice(1).trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'layer';
  return cleaned.length > 80 ? cleaned.slice(0, 80).trim() || 'layer' : cleaned;
}

function normalizeFormat(raw) {
  var key = String(raw == null ? 'png' : raw).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(SUPPORTED_FORMATS, key) ? SUPPORTED_FORMATS[key] : null;
}

function normalizeScale(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  var text = String(raw == null ? '1x' : raw).trim();
  if (/^(?:\\d+(?:\\.\\d*)?|\\.\\d+)[xwh]?$/i.test(text)) return text;
  return '1x';
}

function buildEntryPath(structure, parentNames, layerName, prefix, suffix, ext, usedPaths) {
  var safeParents = [];
  for (var i = 0; i < parentNames.length; i++) {
    safeParents.push(sanitizeSegment(parentNames[i]));
  }
  var baseRaw = String(prefix || '') + String(layerName || 'layer') + String(suffix || '');
  var safeBase = sanitizeSegment(baseRaw);
  var relBase;
  if (structure === 'nested') {
    relBase = safeParents.concat([safeBase]).join('/');
  } else if (structure === 'flat') {
    relBase = safeParents.concat([safeBase]).join('-');
  } else {
    relBase = safeBase;
  }
  var candidate = relBase + '.' + ext;
  var lower = candidate.toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(usedPaths, lower)) {
    usedPaths[lower] = 1;
    return candidate;
  }
  var n = usedPaths[lower] + 1;
  while (Object.prototype.hasOwnProperty.call(usedPaths, (relBase + '-' + n + '.' + ext).toLowerCase())) {
    n += 1;
  }
  usedPaths[lower] = n;
  var deduped = relBase + '-' + n + '.' + ext;
  usedPaths[deduped.toLowerCase()] = 1;
  return deduped;
}

function rootLayersForScope(scope) {
  var doc = sketch.getSelectedDocument();
  if (!doc) return { roots: [], selectionCount: 0, pageCount: 0, pageName: '' };
  var sel = doc.selectedLayers && Array.isArray(doc.selectedLayers.layers)
    ? doc.selectedLayers.layers.filter(function (layer) { return layer && layer.type !== 'Page'; })
    : [];
  var page = doc.selectedPage;
  var pageLayers = page && Array.isArray(page.layers)
    ? page.layers.filter(function (layer) { return layer && layer.type !== 'Page'; })
    : [];
  return {
    roots: scope === 'page' ? pageLayers : sel,
    selectionCount: sel.length,
    pageCount: pageLayers.length,
    pageName: page && page.name ? String(page.name) : 'Page',
  };
}

function collectPlan(options) {
  var scope = options && options.scope === 'page' ? 'page' : 'selection';
  var structure = options && (options.structure === 'nested' || options.structure === 'plain') ? options.structure : 'flat';
  var includeFallback = !!(options && options.includeFallback);
  var fallbackFormat = normalizeFormat(options && options.fallbackFormat) || 'png';
  var fallbackScale = normalizeScale(options && options.fallbackScale);
  var ctx = rootLayersForScope(scope);
  var items = [];
  var usedPaths = Object.create(null);
  var presetCount = 0;
  var unsupportedPresets = 0;
  var depthLimited = false;
  var truncated = false;

  function walk(layer, parentNames) {
    if (!layer || truncated) return;
    if (parentNames.length >= MAX_DEPTH) {
      depthLimited = true;
      return;
    }
    var formats = Array.isArray(layer.exportFormats) ? layer.exportFormats : [];
    if (formats.length > 0) {
      for (var i = 0; i < formats.length; i++) {
        if (items.length >= MAX_EXPORT_FILES) { truncated = true; return; }
        var fmt = formats[i] || {};
        var ext = normalizeFormat(fmt.fileFormat);
        if (!ext) { unsupportedPresets += 1; continue; }
        presetCount += 1;
        var outPath = buildEntryPath(structure, parentNames, layer.name, fmt.prefix, fmt.suffix, ext, usedPaths);
        items.push({
          layer: layer,
          layerId: layer.id,
          layerName: String(layer.name || 'layer'),
          path: outPath,
          fileFormat: ext,
          scale: normalizeScale(fmt.size),
          fromPreset: true,
        });
      }
    } else if (includeFallback) {
      var children = Array.isArray(layer.layers) ? layer.layers : [];
      if (children.length === 0 || parentNames.length === 0) {
        if (items.length >= MAX_EXPORT_FILES) { truncated = true; return; }
        var fallbackPath = buildEntryPath(structure, parentNames, layer.name, '', '', fallbackFormat, usedPaths);
        items.push({
          layer: layer,
          layerId: layer.id,
          layerName: String(layer.name || 'layer'),
          path: fallbackPath,
          fileFormat: fallbackFormat,
          scale: fallbackScale,
          fromPreset: false,
        });
      }
    }
    var sublayers = Array.isArray(layer.layers) ? layer.layers : [];
    if (sublayers.length > 0) {
      var nextParents = parentNames.concat([layer.name]);
      for (var j = 0; j < sublayers.length; j++) {
        walk(sublayers[j], nextParents);
        if (truncated) return;
      }
    }
  }

  for (var r = 0; r < ctx.roots.length; r++) {
    walk(ctx.roots[r], []);
    if (truncated) break;
  }

  return {
    scope: scope,
    structure: structure,
    includeFallback: includeFallback,
    fallbackFormat: fallbackFormat,
    fallbackScale: String(fallbackScale),
    selectionCount: ctx.selectionCount,
    pageCount: ctx.pageCount,
    pageName: ctx.pageName,
    presetCount: presetCount,
    unsupportedPresets: unsupportedPresets,
    depthLimited: depthLimited,
    truncated: truncated,
    items: items,
  };
}

function buildRecursiveExportHtml() {
  return '<!doctype html>' +
    '<html lang="en"><head><meta charset="utf-8" />' +
    '<title>RecursiveExport</title>' +
    '<style>' +
    '*{box-sizing:border-box}' +
    'html,body{margin:0;padding:0;height:100%;font-family:system-ui,-apple-system,"Noto Sans SC","PingFang SC",sans-serif;font-size:12px;background:var(--figma-color-bg,#ffffff);color:var(--figma-color-text,#181a1f)}' +
    '.wrap{display:flex;flex-direction:column;height:100%;padding:14px;gap:10px}' +
    '.header{display:flex;align-items:center;justify-content:space-between;gap:8px}' +
    '.title{margin:0;font-size:14px;font-weight:600}' +
    '.sub{margin:2px 0 0;font-size:11px;color:var(--figma-color-text-secondary,#606773)}' +
    '.card{border:1px solid var(--figma-color-border,#dcdfe6);border-radius:8px;padding:10px;background:var(--figma-color-bg-secondary,#f7f7f8);display:flex;flex-direction:column;gap:8px}' +
    '.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
    '.label{font-weight:600;font-size:11px;color:var(--figma-color-text-secondary,#606773)}' +
    'select,button{font:inherit;border-radius:6px}' +
    'select{height:28px;padding:0 8px;border:1px solid var(--figma-color-border,#dcdfe6);background:var(--figma-color-bg,#ffffff);color:var(--figma-color-text,#181a1f)}' +
    '.radio-group{display:flex;flex-direction:column;gap:5px}' +
    '.radio-opt{display:flex;align-items:center;gap:6px;cursor:pointer}' +
    '.list-wrap{flex:1;min-height:110px;border:1px solid var(--figma-color-border,#dcdfe6);border-radius:8px;overflow:auto;background:var(--figma-color-bg,#ffffff);padding:6px 8px}' +
    '.item{display:flex;justify-content:space-between;gap:8px;padding:4px 0;border-bottom:1px solid var(--figma-color-border,#eceef2);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}' +
    '.item:last-child{border-bottom:none}' +
    '.item-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.item-meta{color:var(--figma-color-text-secondary,#606773);flex-shrink:0}' +
    '.empty{padding:20px 8px;text-align:center;color:var(--figma-color-text-secondary,#606773)}' +
    '.status{min-height:18px;font-size:11px;color:var(--figma-color-text-secondary,#606773)}' +
    '.status.err{color:var(--figma-color-text-danger,#d93025)}' +
    '.status.ok{color:var(--figma-color-text-success,#008a46)}' +
    '.footer{display:flex;align-items:center;justify-content:space-between;gap:8px}' +
    '.btn{height:30px;padding:0 12px;border:1px solid var(--figma-color-border,#dcdfe6);background:var(--figma-color-bg,#ffffff);color:var(--figma-color-text,#181a1f);cursor:pointer;font-weight:500}' +
    '.btn:hover:not(:disabled){background:var(--figma-color-bg-hover,#f0f1f4)}' +
    '.btn.primary{background:var(--figma-color-bg-brand,#0d99ff);border-color:transparent;color:var(--figma-color-text-onbrand,#ffffff)}' +
    '.btn.primary:hover:not(:disabled){background:var(--figma-color-bg-brand-hover,#007be5)}' +
    '.btn:disabled{opacity:.5;cursor:not-allowed}' +
    '.dl-link{font-size:11px;color:var(--figma-color-text-brand,#007be5);text-decoration:underline;cursor:pointer}' +
    '.hidden{display:none}' +
    '</style></head><body>' +
    '<div class="wrap">' +
    '<div class="header"><div><h1 class="title">RecursiveExport</h1><p class="sub" id="summary">Loading selection…</p></div><button type="button" class="btn" id="refresh-btn">Refresh</button></div>' +
    '<div class="card">' +
    '<div class="row"><span class="label">Scope</span><select id="scope-select"><option value="selection">Selected layers</option><option value="page">Current page</option></select></div>' +
    '<div class="label">Export structure</div>' +
    '<div class="radio-group">' +
    '<label class="radio-opt"><input type="radio" name="structure" value="flat" checked /><span>parent-sub-layer.xxx (flat)</span></label>' +
    '<label class="radio-opt"><input type="radio" name="structure" value="nested" /><span>parent/sub/layer.xxx (nested folders)</span></label>' +
    '<label class="radio-opt"><input type="radio" name="structure" value="plain" /><span>layer.xxx (plain)</span></label>' +
    '</div>' +
    '<div class="row">' +
    '<label class="radio-opt"><input type="checkbox" id="fallback-toggle" /><span>Include layers without export presets</span></label>' +
    '<select id="format-select"><option value="png">PNG</option><option value="svg">SVG</option><option value="jpg">JPG</option><option value="pdf">PDF</option></select>' +
    '<select id="scale-select"><option value="1x">1x</option><option value="2x">2x</option><option value="3x">3x</option></select>' +
    '</div></div>' +
    '<div class="list-wrap" id="preview-list"></div>' +
    '<div class="status" id="status"></div>' +
    '<div class="footer">' +
    '<a class="dl-link hidden" id="redownload-link" download="recursive-export.zip">Save ZIP again</a>' +
    '<div class="row" style="margin-left:auto"><button type="button" class="btn" id="close-btn">Close</button><button type="button" class="btn primary" id="export-btn" disabled>Export ZIP</button></div>' +
    '</div></div>' +
    '<script>' +
    'var post = function (msg) { parent.postMessage({ pluginMessage: msg }, "*"); };' +
    'var el = function (id) { return document.getElementById(id); };' +
    'var exporting = false;' +
    'var collected = [];' +
    'var pendingParts = Object.create(null);' +
    'var lastUrl = null;' +
    'var crcTable = (function () {' +
    '  var t = new Uint32Array(256);' +
    '  for (var i = 0; i < 256; i++) {' +
    '    var c = i;' +
    '    for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);' +
    '    t[i] = c >>> 0;' +
    '  }' +
    '  return t;' +
    '})();' +
    'function crc32(bytes) {' +
    '  var c = 0xffffffff;' +
    '  for (var i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);' +
    '  return (c ^ 0xffffffff) >>> 0;' +
    '}' +
    'function fromBase64(b64) {' +
    '  var bin = atob(b64);' +
    '  var out = new Uint8Array(bin.length);' +
    '  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);' +
    '  return out;' +
    '}' +
    'function buildZip(files) {' +
    '  var enc = new TextEncoder();' +
    '  var locals = [];' +
    '  var centrals = [];' +
    '  var offset = 0;' +
    '  for (var i = 0; i < files.length; i++) {' +
    '    var nameBytes = enc.encode(files[i].path);' +
    '    var data = files[i].bytes;' +
    '    var crc = crc32(data);' +
    '    var lh = new Uint8Array(30 + nameBytes.length);' +
    '    var lv = new DataView(lh.buffer);' +
    '    lv.setUint32(0, 0x04034b50, true);' +
    '    lv.setUint16(4, 20, true);' +
    '    lv.setUint16(6, 0x0800, true);' +
    '    lv.setUint16(8, 0, true);' +
    '    lv.setUint32(14, crc, true);' +
    '    lv.setUint32(18, data.length, true);' +
    '    lv.setUint32(22, data.length, true);' +
    '    lv.setUint16(26, nameBytes.length, true);' +
    '    lh.set(nameBytes, 30);' +
    '    locals.push(lh, data);' +
    '    var ch = new Uint8Array(46 + nameBytes.length);' +
    '    var cv = new DataView(ch.buffer);' +
    '    cv.setUint32(0, 0x02014b50, true);' +
    '    cv.setUint16(4, 20, true);' +
    '    cv.setUint16(6, 20, true);' +
    '    cv.setUint16(8, 0x0800, true);' +
    '    cv.setUint16(10, 0, true);' +
    '    cv.setUint32(16, crc, true);' +
    '    cv.setUint32(20, data.length, true);' +
    '    cv.setUint32(24, data.length, true);' +
    '    cv.setUint16(28, nameBytes.length, true);' +
    '    cv.setUint32(42, offset, true);' +
    '    ch.set(nameBytes, 46);' +
    '    centrals.push(ch);' +
    '    offset += lh.length + data.length;' +
    '  }' +
    '  var cdSize = 0;' +
    '  for (var j = 0; j < centrals.length; j++) cdSize += centrals[j].length;' +
    '  var eocd = new Uint8Array(22);' +
    '  var ev = new DataView(eocd.buffer);' +
    '  ev.setUint32(0, 0x06054b50, true);' +
    '  ev.setUint16(8, files.length, true);' +
    '  ev.setUint16(10, files.length, true);' +
    '  ev.setUint32(12, cdSize, true);' +
    '  ev.setUint32(16, offset, true);' +
    '  var total = offset + cdSize + 22;' +
    '  var out = new Uint8Array(total);' +
    '  var pos = 0;' +
    '  for (var a = 0; a < locals.length; a++) { out.set(locals[a], pos); pos += locals[a].length; }' +
    '  for (var b = 0; b < centrals.length; b++) { out.set(centrals[b], pos); pos += centrals[b].length; }' +
    '  out.set(eocd, pos);' +
    '  return out;' +
    '}' +
    'function currentStructure() {' +
    '  var radios = document.querySelectorAll("input[name=structure]");' +
    '  for (var i = 0; i < radios.length; i++) if (radios[i].checked) return radios[i].value;' +
    '  return "flat";' +
    '}' +
    'function currentOptions() {' +
    '  return {' +
    '    scope: el("scope-select").value,' +
    '    structure: currentStructure(),' +
    '    includeFallback: el("fallback-toggle").checked,' +
    '    fallbackFormat: el("format-select").value,' +
    '    fallbackScale: el("scale-select").value,' +
    '  };' +
    '}' +
    'function setStatus(text, kind) {' +
    '  var node = el("status");' +
    '  node.textContent = text || "";' +
    '  node.className = "status" + (kind ? " " + kind : "");' +
    '}' +
    'function requestPlan() {' +
    '  if (exporting) return;' +
    '  post({ type: "plan", options: currentOptions() });' +
    '}' +
    'function triggerZipDownload(files, archiveName) {' +
    '  if (lastUrl) { try { URL.revokeObjectURL(lastUrl); } catch (e) {} lastUrl = null; }' +
    '  var zipBytes = buildZip(files);' +
    '  var blob = new Blob([zipBytes], { type: "application/zip" });' +
    '  lastUrl = URL.createObjectURL(blob);' +
    '  var link = el("redownload-link");' +
    '  link.href = lastUrl;' +
    '  link.download = archiveName || "recursive-export.zip";' +
    '  link.classList.remove("hidden");' +
    '  link.click();' +
    '}' +
    'function renderPlan(msg) {' +
    '  el("scope-select").value = msg.scope;' +
    '  el("fallback-toggle").checked = !!msg.includeFallback;' +
    '  el("format-select").value = msg.fallbackFormat || "png";' +
    '  el("scale-select").value = msg.fallbackScale || "1x";' +
    '  var radios = document.querySelectorAll("input[name=structure]");' +
    '  for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === msg.structure;' +
    '  el("summary").textContent = "Selection: " + msg.selectionCount + " | Page (" + msg.pageName + "): " + msg.pageCount + " | Export files: " + msg.items.length;' +
    '  var box = el("preview-list");' +
    '  box.textContent = "";' +
    '  if (!msg.items.length) {' +
    '    var empty = document.createElement("div");' +
    '    empty.className = "empty";' +
    '    empty.textContent = msg.scope === "selection" && msg.selectionCount === 0' +
    '      ? "Please select layers on the canvas, or switch Scope to Current page."' +
    '      : "No exportable layers found. Enable fallback export above or add export presets.";' +
    '    box.appendChild(empty);' +
    '  } else {' +
    '    for (var j = 0; j < msg.items.length; j++) {' +
    '      var row = document.createElement("div");' +
    '      row.className = "item";' +
    '      var left = document.createElement("span");' +
    '      left.className = "item-path";' +
    '      left.textContent = msg.items[j].path;' +
    '      var right = document.createElement("span");' +
    '      right.className = "item-meta";' +
    '      right.textContent = msg.items[j].fileFormat.toUpperCase() + " " + msg.items[j].scale;' +
    '      row.appendChild(left);' +
    '      row.appendChild(right);' +
    '      box.appendChild(row);' +
    '    }' +
    '  }' +
    '  el("export-btn").disabled = exporting || msg.items.length === 0;' +
    '  if (msg.depthLimited) setStatus("Cowardly stopping at 100 layers deep.", "err");' +
    '  else if (msg.truncated) setStatus("Showing first " + msg.items.length + " files (host export batch cap).", "");' +
    '  else if (!exporting) setStatus("", "");' +
    '}' +
    'window.onmessage = function (event) {' +
    '  var msg = event && event.data && event.data.pluginMessage;' +
    '  if (!msg || typeof msg !== "object") return;' +
    '  if (msg.type === "plan") {' +
    '    renderPlan(msg);' +
    '  } else if (msg.type === "export-start") {' +
    '    exporting = true;' +
    '    collected = [];' +
    '    pendingParts = Object.create(null);' +
    '    el("export-btn").disabled = true;' +
    '    setStatus("Exporting 0 / " + msg.total + "…", "");' +
    '  } else if (msg.type === "export-item-part") {' +
    '    if (!exporting || typeof msg.path !== "string" || !Number.isInteger(msg.index) || msg.index < 0 || msg.index >= 32 || typeof msg.base64 !== "string" || msg.base64.length > 1048576) return;' +
    '    var pending = pendingParts[msg.path] || (pendingParts[msg.path] = []);' +
    '    pending[msg.index] = msg.base64;' +
    '  } else if (msg.type === "export-item") {' +
    '    var parts = Array.isArray(msg.chunks) ? msg.chunks : Number.isInteger(msg.partCount) ? pendingParts[msg.path] : [msg.base64];' +
    '    if (Number.isInteger(msg.partCount)) {' +
    '      delete pendingParts[msg.path];' +
    '      if (!parts || msg.partCount < 1 || msg.partCount > 32 || parts.length !== msg.partCount) return;' +
    '      for (var part = 0; part < msg.partCount; part++) if (typeof parts[part] !== "string") return;' +
    '    }' +
    '    var decoded = [];' +
    '    var totalBytes = 0;' +
    '    for (var i = 0; i < parts.length; i++) { var b = fromBase64(parts[i]); decoded.push(b); totalBytes += b.length; }' +
    '    var merged = new Uint8Array(totalBytes);' +
    '    var off = 0;' +
    '    for (var j = 0; j < decoded.length; j++) { merged.set(decoded[j], off); off += decoded[j].length; }' +
    '    collected.push({ path: msg.path, bytes: merged });' +
    '    setStatus("Exporting " + collected.length + " / " + msg.total + "…", "");' +
    '  } else if (msg.type === "export-complete") {' +
    '    exporting = false;' +
    '    pendingParts = Object.create(null);' +
    '    el("export-btn").disabled = false;' +
    '    if (collected.length > 0) {' +
    '      triggerZipDownload(collected, msg.archiveName);' +
    '      setStatus("Exported " + collected.length + " files" + (msg.skipped ? " (" + msg.skipped + " skipped)" : ""), "ok");' +
    '    } else {' +
    '      setStatus(msg.error || "No files were exported.", "err");' +
    '    }' +
    '  } else if (msg.type === "export-error") {' +
    '    exporting = false;' +
    '    el("export-btn").disabled = false;' +
    '    setStatus(msg.message || "Export failed.", "err");' +
    '  }' +
    '};' +
    'el("scope-select").addEventListener("change", requestPlan);' +
    'el("fallback-toggle").addEventListener("change", requestPlan);' +
    'el("format-select").addEventListener("change", requestPlan);' +
    'el("scale-select").addEventListener("change", requestPlan);' +
    'var radios = document.querySelectorAll("input[name=structure]");' +
    'for (var r = 0; r < radios.length; r++) radios[r].addEventListener("change", requestPlan);' +
    'el("refresh-btn").addEventListener("click", requestPlan);' +
    'el("export-btn").addEventListener("click", function () { if (!exporting) post({ type: "export", options: currentOptions() }); });' +
    'el("close-btn").addEventListener("click", function () { post({ type: "close" }); });' +
    'post({ type: "ready" });' +
    '</script></body></html>';
}

function toBase64Chunks(bytes) {
  var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  var chunks = [];
  for (var offset = 0; offset < u8.length; offset += MAX_CHUNK_BYTES) {
    var slice = u8.subarray(offset, Math.min(u8.length, offset + MAX_CHUNK_BYTES));
    chunks.push(typeof figma.base64Encode === 'function' ? figma.base64Encode(slice) : Buffer.from(slice).toString('base64'));
  }
  return chunks;
}

var onRun = function () {
  var initialCheck = collectPlan({ scope: 'selection', structure: 'flat', includeFallback: false });
  var state = {
    scope: initialCheck.selectionCount > 0 ? 'selection' : 'page',
    structure: 'flat',
    includeFallback: initialCheck.presetCount === 0,
    fallbackFormat: 'png',
    fallbackScale: '1x',
  };
  if (state.scope === 'page') {
    var pageCheck = collectPlan({ scope: 'page', structure: 'flat', includeFallback: false });
    state.includeFallback = pageCheck.presetCount === 0;
  }

  var fiber = Async.createFiber();
  var settled = false;
  var exporting = false;
  var finish = function () {
    if (settled) return;
    settled = true;
    fiber.cleanup();
  };
  var publishPlan = function (nextOptions) {
    if (nextOptions && typeof nextOptions === 'object') {
      state = {
        scope: nextOptions.scope === 'page' ? 'page' : 'selection',
        structure: nextOptions.structure === 'nested' || nextOptions.structure === 'plain' ? nextOptions.structure : 'flat',
        includeFallback: !!nextOptions.includeFallback,
        fallbackFormat: normalizeFormat(nextOptions.fallbackFormat) || 'png',
        fallbackScale: String(normalizeScale(nextOptions.fallbackScale)),
      };
    }
    var plan = collectPlan(state);
    figma.ui.postMessage({
      type: 'plan',
      scope: plan.scope,
      structure: plan.structure,
      includeFallback: plan.includeFallback,
      fallbackFormat: plan.fallbackFormat,
      fallbackScale: plan.fallbackScale,
      selectionCount: plan.selectionCount,
      pageCount: plan.pageCount,
      pageName: plan.pageName,
      presetCount: plan.presetCount,
      unsupportedPresets: plan.unsupportedPresets,
      depthLimited: plan.depthLimited,
      truncated: plan.truncated,
      items: plan.items.map(function (item) {
        return {
          path: item.path,
          fileFormat: item.fileFormat,
          scale: String(item.scale),
          fromPreset: item.fromPreset,
        };
      }),
    });
  };

  figma.on('close', finish);
  figma.on('selectionchange', function () {
    if (!settled && !exporting) publishPlan();
  });

  figma.ui.onmessage = async function (msg) {
    if (!msg || typeof msg !== 'object' || settled) return;
    if (msg.type === 'close') {
      finish();
      return;
    }
    if (msg.type === 'ready') {
      publishPlan();
      return;
    }
    if (msg.type === 'plan') {
      publishPlan(msg.options);
      return;
    }
    if (msg.type === 'export') {
      if (exporting) return;
      exporting = true;
      try {
        if (msg.options && typeof msg.options === 'object') {
          state = {
            scope: msg.options.scope === 'page' ? 'page' : 'selection',
            structure: msg.options.structure === 'nested' || msg.options.structure === 'plain' ? msg.options.structure : 'flat',
            includeFallback: !!msg.options.includeFallback,
            fallbackFormat: normalizeFormat(msg.options.fallbackFormat) || 'png',
            fallbackScale: String(normalizeScale(msg.options.fallbackScale)),
          };
        }
        var plan = collectPlan(state);
        if (!plan.items.length) {
          UI.message('Please select some layers to recurse and export');
          figma.ui.postMessage({ type: 'export-complete', count: 0, skipped: 0, error: 'Please select some layers to recurse and export' });
          return;
        }
        figma.ui.postMessage({ type: 'export-start', total: plan.items.length });
          var exported = 0;
          var skipped = 0;
          var totalBytes = 0;
          var lastError = '';
          for (var i = 0; i < plan.items.length; i++) {
            if (settled) return;
            var item = plan.items[i];
            try {
              var raw = await sketch.export(item.layer, {
                formats: item.fileFormat,
                scales: item.scale,
                output: false,
              });
              var bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw || []);
              if (!bytes.length || totalBytes + bytes.length > MAX_TOTAL_BYTES) {
                skipped += 1;
                continue;
              }
              var chunks = toBase64Chunks(bytes);
              var message = {
                type: 'export-item',
                path: item.path,
                fileFormat: item.fileFormat,
                total: plan.items.length,
              };
              if (chunks.length === 1) {
                message.chunks = chunks;
              } else {
                // A single large JSON message has a separate host cap. Send
                // bounded parts, then commit the item only after every part.
                for (var j = 0; j < chunks.length; j++) {
                  figma.ui.postMessage({ type: 'export-item-part', path: item.path, index: j, base64: chunks[j] });
                }
                message.partCount = chunks.length;
              }
              figma.ui.postMessage(message);
              totalBytes += bytes.length;
              exported += 1;
            } catch (layerError) {
              skipped += 1;
              if (!lastError && layerError && layerError.message) lastError = String(layerError.message);
            }
          }
          var archiveStem = sanitizeSegment(plan.pageName || 'recursive-export').toLowerCase().replace(/\\s+/g, '-');
          var archiveName = (archiveStem || 'recursive-export') + '-recursive-export.zip';
          UI.message('Exported ' + exported + ' files');
          figma.ui.postMessage({
            type: 'export-complete',
            count: exported,
            skipped: skipped,
            archiveName: archiveName,
            error: exported === 0 && lastError ? lastError : '',
          });
      } catch (error) {
        var detail = error && error.message ? String(error.message) : 'Export failed';
        UI.message(detail);
        figma.ui.postMessage({ type: 'export-error', message: detail });
      } finally {
        exporting = false;
      }
    }
  };

  figma.showUI(buildRecursiveExportHtml(), {
    width: 460,
    height: 520,
    title: 'RecursiveExport',
    themeColors: true,
  });
};

module.exports = { onRun: onRun };
`

export function applySketchCatalogAdaptation(prepared, { githubRepo } = {}) {
  if (!prepared?.parsed?.sketch || !(prepared.files instanceof Map)) return false
  if (prepared.parsed.id !== SKETCH_RECURSIVE_EXPORT_MANIFEST_ID) return false
  const scriptKey = prepared.files.has('Contents/Sketch/script.js')
    ? 'Contents/Sketch/script.js'
    : prepared.files.has('script.js') ? 'script.js' : null
  if (!scriptKey) return false
  const raw = prepared.files.get(scriptKey)
  const source = Buffer.isBuffer(raw) ? raw.toString('utf8') : typeof raw === 'string' ? raw : ''
  if (!isOriginalRecursiveExportScript(source)) return false
  if (githubRepo?.identity && githubRepo.identity !== SKETCH_RECURSIVE_EXPORT_REPO_IDENTITY) return false
  prepared.files.set(scriptKey, Buffer.from(ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT, 'utf8'))
  return true
}

export function adaptInstalledSketchCatalogScript({ root, pluginId, relativePath, source } = {}) {
  if (typeof root !== 'string' || !root || typeof source !== 'string') return source
  if (!path.basename(root).startsWith('catalog-sketch-')) return source
  if (pluginId !== SKETCH_RECURSIVE_EXPORT_MANIFEST_ID || relativePath !== 'script.js') return source
  if (!isOriginalRecursiveExportScript(source)) return source
  return ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT
}
