/** Zero-network QuickJS sandbox for local canvas Code Layers.
 * The guest receives no host functions, DOM, timers, storage or network API.
 * Execution is bounded by host-owned source, memory, stack, time and command
 * budgets; results are inert draw commands validated again on the host. */
import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSRuntime, type QuickJSWASMModule } from 'quickjs-emscripten-core'
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync'
import {
  clampCodeLayerSize,
  CODE_LAYER_MAX_COMMANDS,
  CODE_LAYER_MAX_SOURCE_CHARS,
  CODE_LAYER_MAX_TEXT_CHARS,
  codeLayerError,
  resolveCodeLayerLimits,
  sanitizeCodeLayerCommands,
  type CodeLayerColorCommand,
  type CodeLayerLimits,
  type CodeLayerRunResult,
} from './code-layer'

let quickJsModule: Promise<QuickJSWASMModule> | null = null

async function quickJs(): Promise<QuickJSWASMModule> {
  quickJsModule ??= newQuickJSWASMModuleFromVariant(RELEASE_SYNC)
  return quickJsModule
}

function guestErrorText(context: QuickJSContext, handle: unknown): string {
  try {
    const dumped = context.dump(handle as Parameters<QuickJSContext['dump']>[0])
    const raw = dumped && typeof dumped === 'object' && 'message' in dumped
      ? String((dumped as { message: unknown }).message)
      : String(dumped)
    return raw.replace(/^Error:\s*/i, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 240)
  } catch {
    return 'code layer failed'
  }
}

/** Build the guest wrapper. User source is inserted inside a strict-mode IIFE
 * with only a frozen draw-recording context; no host bridge exists. */
export function codeLayerSandboxSource(source: string, width: number, height: number, limits: CodeLayerLimits): string {
  const maxCommands = Math.min(CODE_LAYER_MAX_COMMANDS, limits.maxCommands)
  const maxPoints = limits.maxPathPoints
  const maxText = Math.min(CODE_LAYER_MAX_TEXT_CHARS, limits.maxTextChars)
  return `(function () {
'use strict';
const __width = ${Math.trunc(width)};
const __height = ${Math.trunc(height)};
const __maxCommands = ${Math.trunc(maxCommands)};
const __maxPoints = ${Math.trunc(maxPoints)};
const __maxText = ${Math.trunc(maxText)};
const __ops = [];
let __seed = 1;
Math.random = function () {
  __seed = (Math.imul(__seed, 1664525) + 1013904223) >>> 0;
  return __seed / 4294967296;
};
Date.now = function () { return 0; };
const console = Object.freeze({
  log: function () {}, warn: function () {}, error: function () {}, info: function () {}, debug: function () {},
});
function __fail(message) { throw new Error(message); }
function __num(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) return __fail('code_layer_limit: non-finite number');
  if (value < -100000 || value > 100000) return __fail('code_layer_limit: number out of range');
  return value;
}
function __color(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) return __fail('code_layer_limit: invalid color');
  if (value.indexOf('url(') >= 0 || value.indexOf('expression(') >= 0 || value.indexOf('javascript:') >= 0)
    return __fail('code_layer_limit: invalid color');
  return value;
}
function __text(value) {
  if (typeof value !== 'string' || value.length > __maxText) return __fail('code_layer_limit: invalid text');
  return value;
}
function __push(op) {
  if (__ops.length >= __maxCommands) return __fail('code_layer_limit: too many draw commands');
  __ops.push(op);
}
let __fillStyle = '#000000';
let __strokeStyle = '#000000';
let __lineWidth = 1;
let __font = 'sans-serif';
let __subpaths = [];
let __pointCount = 0;
function __snapshotPath(forceClose) {
  if (!__subpaths.length) return null;
  if (__subpaths.length === 1) {
    const sub = __subpaths[0];
    return {
      points: sub.points.map(function (pt) { return [pt[0], pt[1]]; }),
      close: forceClose ? true : sub.close,
    };
  }
  return {
    subpaths: __subpaths.map(function (sub) {
      return {
        points: sub.points.map(function (pt) { return [pt[0], pt[1]]; }),
        close: forceClose ? true : sub.close,
      };
    }),
  };
}
const ctx = {};
Object.defineProperties(ctx, {
  width: { value: __width, enumerable: true },
  height: { value: __height, enumerable: true },
  fillStyle: {
    enumerable: true,
    get: function () { return __fillStyle; },
    set: function (value) { __fillStyle = __color(value, '#000000'); },
  },
  strokeStyle: {
    enumerable: true,
    get: function () { return __strokeStyle; },
    set: function (value) { __strokeStyle = __color(value, '#000000'); },
  },
  lineWidth: {
    enumerable: true,
    get: function () { return __lineWidth; },
    set: function (value) { __lineWidth = Math.max(0, Math.min(1024, __num(value, 1))); },
  },
  font: {
    enumerable: true,
    get: function () { return __font; },
    set: function (value) {
      if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z0-9 _.,-]+$/.test(value))
        return __fail('code_layer_limit: invalid font');
      __font = value;
    },
  },
  clear: { value: function (color) { __push({ op: 'clear', color: __color(color, '#000000') }); } },
  fillRect: { value: function (x, y, width, height, color) {
    __push({ op: 'fillRect', x: __num(x, 0), y: __num(y, 0), width: __num(width, 0), height: __num(height, 0), color: __color(color, __fillStyle) });
  } },
  strokeRect: { value: function (x, y, width, height, color, lineWidth) {
    const lw = Math.max(0, Math.min(1024, __num(lineWidth, __lineWidth)));
    __push({ op: 'strokeRect', x: __num(x, 0), y: __num(y, 0), width: __num(width, 0), height: __num(height, 0), color: __color(color, __strokeStyle), lineWidth: lw });
  } },
  line: { value: function (x1, y1, x2, y2, color, lineWidth) {
    const lw = Math.max(0, Math.min(1024, __num(lineWidth, __lineWidth)));
    __push({ op: 'line', x1: __num(x1, 0), y1: __num(y1, 0), x2: __num(x2, 0), y2: __num(y2, 0), color: __color(color, __strokeStyle), lineWidth: lw });
  } },
  fillText: { value: function (text, x, y, color, fontSize, font) {
    const size = Math.max(1, Math.min(512, __num(fontSize, 16)));
    const raw = __text(text);
    __push({ op: 'fillText', text: raw, x: __num(x, 0), y: __num(y, 0), color: __color(color, __fillStyle), fontSize: size, ...(font === undefined ? {} : { font: __text(font) }) });
  } },
  circle: { value: function (x, y, radius, options) {
    const opt = options && typeof options === 'object' ? options : { fill: options };
    const op = { op: 'circle', x: __num(x, 0), y: __num(y, 0), radius: Math.max(0, __num(radius, 0)) };
    if (opt.fill !== undefined) op.fill = __color(opt.fill, __fillStyle);
    if (opt.stroke !== undefined) op.stroke = __color(opt.stroke, __strokeStyle);
    if (opt.lineWidth !== undefined) op.lineWidth = Math.max(0, Math.min(1024, __num(opt.lineWidth, __lineWidth)));
    __push(op);
  } },
  beginPath: { value: function () { __subpaths = []; __pointCount = 0; } },
  moveTo: { value: function (x, y) {
    if (__pointCount >= __maxPoints) return __fail('code_layer_limit: path too long');
    __subpaths.push({ points: [[__num(x, 0), __num(y, 0)]], close: false });
    __pointCount++;
  } },
  lineTo: { value: function (x, y) {
    const px = __num(x, 0);
    const py = __num(y, 0);
    if (!__subpaths.length) {
      if (__pointCount >= __maxPoints) return __fail('code_layer_limit: path too long');
      __subpaths.push({ points: [[px, py]], close: false });
      __pointCount++;
      return;
    }
    const current = __subpaths[__subpaths.length - 1];
    if (current.close) {
      const start = current.points[0];
      if (__pointCount + 2 > __maxPoints) return __fail('code_layer_limit: path too long');
      __subpaths.push({ points: [[start[0], start[1]], [px, py]], close: false });
      __pointCount += 2;
      return;
    }
    if (__pointCount >= __maxPoints) return __fail('code_layer_limit: path too long');
    current.points.push([px, py]);
    __pointCount++;
  } },
  closePath: { value: function () {
    if (!__subpaths.length) return;
    __subpaths[__subpaths.length - 1].close = true;
  } },
  fill: { value: function (color) {
    const snap = __snapshotPath(true);
    if (!snap) return;
    const op = { op: 'path', fill: __color(color, __fillStyle) };
    if (snap.subpaths) op.subpaths = snap.subpaths;
    else { op.points = snap.points; op.close = snap.close; }
    __push(op);
  } },
  stroke: { value: function (color, lineWidth) {
    const snap = __snapshotPath(false);
    if (!snap) return;
    const op = { op: 'path', stroke: __color(color, __strokeStyle), lineWidth: Math.max(0, Math.min(1024, __num(lineWidth, __lineWidth))) };
    if (snap.subpaths) op.subpaths = snap.subpaths;
    else { op.points = snap.points; op.close = snap.close; }
    __push(op);
  } },
});
Object.freeze(ctx);
${source}
if (typeof render === 'function') {
  const result = render(ctx, { width: __width, height: __height });
  if (result && typeof result.then === 'function') throw new Error('async render is not supported');
}
return JSON.stringify(__ops);
})()`
}

function normalizeLimits(overrides?: Partial<CodeLayerLimits>): CodeLayerLimits {
  return resolveCodeLayerLimits(overrides)
}

/** Execute one Code Layer in isolated QuickJS. No network, document or host
 * capability is exposed to the guest; errors are bounded and content-free in
 * diagnostics while the returned message is intended for the local editor. */
export async function runCodeLayer(input: {
  source: string
  width?: number
  height?: number
  signal?: AbortSignal
  limits?: Partial<CodeLayerLimits>
}): Promise<CodeLayerRunResult> {
  const limits = normalizeLimits(input.limits)
  const source = input.source
  if (typeof source !== 'string' || !source.trim() || source.length > Math.min(CODE_LAYER_MAX_SOURCE_CHARS, limits.sourceChars)) {
    return { ok: false, code: 'code_layer_invalid', message: `代码图层源码必须在 1–${Math.min(CODE_LAYER_MAX_SOURCE_CHARS, limits.sourceChars)} 字符以内` }
  }
  const layerError = codeLayerError({ language: 'javascript', source, entry: 'render' })
  if (layerError) return { ok: false, code: 'code_layer_invalid', message: layerError }
  const { width, height } = clampCodeLayerSize(input.width ?? 320, input.height ?? 200)
  if (input.signal?.aborted) return { ok: false, code: 'code_layer_aborted', message: '代码图层已取消' }
  const started = Date.now()
  let runtime: QuickJSRuntime | null = null
  let context: QuickJSContext | null = null
  try {
    const quick = await quickJs()
    if (input.signal?.aborted) return { ok: false, code: 'code_layer_aborted', message: '代码图层已取消' }
    runtime = quick.newRuntime()
    const activeRuntime = runtime
    let timedOut = false
    let deadline = Infinity
    activeRuntime.setMemoryLimit(limits.memoryBytes)
    activeRuntime.setMaxStackSize(limits.stackBytes)
    activeRuntime.setInterruptHandler(() => {
      if (input.signal?.aborted) return true
      if (Date.now() > deadline) { timedOut = true; return true }
      return false
    })
    context = activeRuntime.newContext()
    const activeContext = context
    const executableSource = source.replace(/^\s*export\s+(?:default\s+)?(?=(?:async\s+)?function\s+render\b|(?:const|let|var)\s+render\s*=)/gm, '')
    const wrapped = codeLayerSandboxSource(executableSource, width, height, limits)
    deadline = Date.now() + limits.runtimeMs
    if (input.signal?.aborted) return { ok: false, code: 'code_layer_aborted', message: '代码图层已取消' }
    const evaluated = activeContext.evalCode(wrapped, 'code-layer.js')
    if (evaluated.error) {
      const message = guestErrorText(activeContext, evaluated.error)
      evaluated.dispose()
      if (input.signal?.aborted) return { ok: false, code: 'code_layer_aborted', message: '代码图层已取消' }
      if (timedOut || /interrupted/i.test(message)) return { ok: false, code: 'code_layer_timeout', message: `代码图层超过 ${limits.runtimeMs}ms 执行预算` }
      if (/out of memory|allocation|stack overflow|maximum call stack/i.test(message)) return { ok: false, code: 'code_layer_limit', message: '代码图层超过本地内存或栈预算' }
      if (/^code_layer_limit:/i.test(message)) return { ok: false, code: 'code_layer_limit', message: message.replace(/^code_layer_limit:\s*/i, '') }
      return { ok: false, code: 'code_layer_error', message: message || '代码图层执行失败' }
    }
    let json: string
    try {
      json = activeContext.getString(evaluated.value)
    } finally {
      evaluated.value.dispose()
    }
    let raw: unknown
    try {
      raw = JSON.parse(json)
    } catch {
      return { ok: false, code: 'code_layer_limit', message: '代码图层返回了无效绘制指令' }
    }
    let commands: CodeLayerColorCommand[]
    try {
      commands = sanitizeCodeLayerCommands(raw, limits)
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^code_layer_limit:\s*/i, '') : '绘制指令无效'
      return { ok: false, code: 'code_layer_limit', message }
    }
    return { ok: true, commands, width, height, elapsedMs: Math.max(0, Date.now() - started) }
  } catch (error) {
    if (input.signal?.aborted) return { ok: false, code: 'code_layer_aborted', message: '代码图层已取消' }
    return { ok: false, code: 'code_layer_error', message: error instanceof Error ? error.message.slice(0, 240) : '代码图层执行失败' }
  } finally {
    try { context?.dispose() } catch (error) { void error }
    try { runtime?.dispose() } catch (error) { void error }
  }
}
