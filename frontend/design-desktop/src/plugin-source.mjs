import * as nodeModule from 'node:module'
import { Script } from 'node:vm'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

export const PLUGIN_SOURCE_BYTES = 256 * 1024
export const PLUGIN_SCRIPT_BYTES = 2 * 1024 * 1024
export const PLUGIN_BUNDLE_MAX_MODULES = 128
export const PLUGIN_BUNDLE_MAX_FILES = 512
export const PLUGIN_BUNDLE_INPUT_BYTES = 4 * 1024 * 1024
export const PLUGIN_BUNDLE_MAX_OUTPUT_BYTES = 2 * 1024 * 1024
// Successful compilations are memoized in a bounded LRU cache keyed by exact
// source text. Every entry counts both the source and compiled script as UTF-8
// bytes toward PLUGIN_SOURCE_CACHE_BYTES and the cache never exceeds
// PLUGIN_SOURCE_CACHE_ENTRIES entries. Cache hits return the immutable script
// string without spawning a worker; failures, oversized inputs, and compile
// errors are never cached, and uncached misses keep the single-worker BUSY
// rejection.
export const PLUGIN_SOURCE_CACHE_ENTRIES = 8
export const PLUGIN_SOURCE_CACHE_BYTES = 512 * 1024
const PURPOSE = 'futureox-plugin-typescript'
const SCRIPT_PURPOSE = 'futureox-plugin-script'
const BUNDLE_PURPOSE = 'futureox-plugin-bundle'
const compiledSources = new Map()
let compiledSourceBytes = 0

function cacheKey(purpose, source) {
  return `${purpose}\0${source}`
}

function cachedScript(purpose, source) {
  const key = cacheKey(purpose, source)
  const entry = compiledSources.get(key)
  if (entry === undefined) return undefined
  compiledSources.delete(key)
  compiledSources.set(key, entry)
  return entry.script
}

function cacheScript(purpose, source, script) {
  const key = cacheKey(purpose, source)
  const bytes = Buffer.byteLength(source, 'utf8') + Buffer.byteLength(script, 'utf8')
  if (bytes > PLUGIN_SOURCE_CACHE_BYTES) return
  const previous = compiledSources.get(key)
  if (previous !== undefined) {
    compiledSources.delete(key)
    compiledSourceBytes -= previous.bytes
  }
  compiledSources.set(key, { script, bytes })
  compiledSourceBytes += bytes
  while (compiledSources.size > PLUGIN_SOURCE_CACHE_ENTRIES || compiledSourceBytes > PLUGIN_SOURCE_CACHE_BYTES) {
    const oldest = compiledSources.keys().next()
    if (oldest.done) break
    const entry = compiledSources.get(oldest.value)
    compiledSources.delete(oldest.value)
    compiledSourceBytes -= entry.bytes
  }
}

function transformPluginSource(source) {
  try {
    return nodeModule.stripTypeScriptTypes(source, { mode: 'transform' })
  } catch (error) {
    // Standalone Node 26 only exposes strip mode. Use the same transformer
    // version as the pinned Electron runtime for the development host.
    if (error.code !== 'ERR_INVALID_ARG_VALUE') throw error
    const { transformSync } = nodeModule.createRequire(import.meta.url)('amaro')
    return transformSync(source, { mode: 'transform' }).code
  }
}

function controlFree(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 240 && !/[\u0000-\u001f\u007f\\]/.test(value)
}

function normalizeBundlePath(value) {
  if (!controlFree(value) || value.startsWith('/') || value.includes(':')) {
    throw bundleFailure('path', 'Plugin module path is outside the bounded package')
  }
  const parts = []
  for (const segment of value.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (!parts.length) throw bundleFailure('path', 'Plugin module path escapes its bounded package')
      parts.pop()
    } else {
      if (/[\u0000-\u001f\u007f]/.test(segment)) throw bundleFailure('path', 'Plugin module path contains control characters')
      parts.push(segment)
    }
  }
  if (!parts.length) throw bundleFailure('path', 'Plugin module path is empty')
  return parts.join('/')
}

function joinBundlePath(fromFile, specifier) {
  if (!controlFree(specifier) || specifier.startsWith('/') || specifier.includes('\\') || specifier.includes(':')) {
    throw bundleFailure('path', `Plugin import "${String(specifier).slice(0, 80)}" leaves the bounded package`)
  }
  const parts = fromFile.split('/').slice(0, -1)
  for (const segment of specifier.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (!parts.length) throw bundleFailure('path', `Plugin import "${specifier.slice(0, 80)}" escapes the bounded package`)
      parts.pop()
    } else {
      if (/[\u0000-\u001f\u007f]/.test(segment)) throw bundleFailure('path', 'Plugin import path contains control characters')
      parts.push(segment)
    }
  }
  if (!parts.length) throw bundleFailure('path', 'Plugin import path is empty')
  return parts.join('/')
}

function bundleFailure(reason, message) {
  return Object.assign(new Error(message), { reason })
}

function stripJsonComments(text) {
  let out = ''
  let quote = ''
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      out += char
      if (char === '\\') { out += text[++index] ?? ''; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; out += char; continue }
    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index++
      out += '\n'
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      index += 2
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index++
      index++
      continue
    }
    out += char
  }
  // Remove trailing commas outside strings.
  let cleaned = ''
  quote = ''
  for (let index = 0; index < out.length; index++) {
    const char = out[index]
    if (quote) {
      cleaned += char
      if (char === '\\') { cleaned += out[++index] ?? ''; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '"') { quote = char; cleaned += char; continue }
    if (char === ',') {
      let look = index + 1
      while (look < out.length && /\s/.test(out[look])) look++
      if (out[look] === '}' || out[look] === ']') continue
    }
    cleaned += char
  }
  return cleaned
}

function tsconfigAliases(files) {
  const raw = files.get('tsconfig.json') ?? files.get('jsconfig.json')
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > 256 * 1024) return { base: '', rules: [] }
  let config
  try { config = JSON.parse(stripJsonComments(raw)) } catch { return { base: '', rules: [] } }
  const options = config?.compilerOptions
  if (!options || typeof options !== 'object' || Array.isArray(options)) return { base: '', rules: [] }
  const base = typeof options.baseUrl === 'string' && options.baseUrl.trim()
    ? options.baseUrl.trim().replace(/^\.\//, '').replace(/\/+$/, '')
    : ''
  const paths = options.paths
  if (!paths || typeof paths !== 'object' || Array.isArray(paths)) return { base, rules: [] }
  const rules = []
  for (const [pattern, targets] of Object.entries(paths).slice(0, 64)) {
    if (typeof pattern !== 'string' || pattern.length > 160 || !Array.isArray(targets)) continue
    const targetList = targets.filter(item => typeof item === 'string' && item.length <= 200).slice(0, 8)
    if (!targetList.length) continue
    const star = pattern.indexOf('*')
    rules.push({
      pattern,
      prefix: star < 0 ? pattern : pattern.slice(0, star),
      suffix: star < 0 ? '' : pattern.slice(star + 1),
      wildcard: star >= 0,
      targetList,
    })
  }
  rules.sort((a, b) => Number(a.wildcard) - Number(b.wildcard) || b.prefix.length - a.prefix.length)
  return { base, rules }
}

function decodeStringLiteral(raw) {
  const quote = raw[0]
  const body = raw.slice(1, -1)
  let out = ''
  for (let index = 0; index < body.length; index++) {
    const char = body[index]
    if (char !== '\\') { out += char; continue }
    const next = body[++index]
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(body.slice(index + 1, index + 5))) {
      out += String.fromCharCode(parseInt(body.slice(index + 1, index + 5), 16))
      index += 4
    } else if (next !== undefined) out += next
  }
  return quote ? out : body
}

function scanTokens(code) {
  const tokens = []
  let index = 0
  let line = 1
  let previous = null
  const regexPrefix = new Set(['(', '[', '{', '=', ':', ';', ',', '!', '?', '&', '|', '+', '-', '*', '%', '^', '~', '<', '>', '=>'])
  const regexWords = new Set(['return', 'case', 'throw', 'typeof', 'instanceof', 'in', 'of', 'delete', 'void', 'new', 'else', 'do', 'yield', 'await'])
  const controlHeaderWords = new Set(['if', 'while', 'for', 'with'])
  const parenStack = []
  const advanceLines = (from, to) => {
    const limit = Math.min(to, code.length)
    for (let i = from; i < limit; i++) {
      const ch = code[i]
      if (ch === '\n' || ch === '\u2028' || ch === '\u2029') line++
      else if (ch === '\r' && code[i + 1] !== '\n') line++
    }
  }
  const skipQuoted = quote => {
    index++
    while (index < code.length) {
      if (code[index] === '\\') { index = Math.min(code.length, index + 2); continue }
      if (code[index] === quote) { index++; break }
      index++
    }
  }
  const skipRegex = () => {
    index++
    let inClass = false
    while (index < code.length) {
      const current = code[index]
      if (current === '\\') { index = Math.min(code.length, index + 2); continue }
      if (current === '[') inClass = true
      else if (current === ']') inClass = false
      else if (current === '/' && !inClass) { index++; break }
      else if (current === '\n' || current === '\r') break
      index++
    }
    while (index < code.length && /[a-z]/i.test(code[index])) index++
  }
  const skipTemplate = () => {
    index++
    // Each stack entry tracks open brace depth inside the active `${...}`
    // interpolation for that template nesting level (`0` = template text).
    const stack = [0]
    let regexAllowed = false
    while (index < code.length && stack.length > 0) {
      const top = stack[stack.length - 1]
      const current = code[index]
      if (top === 0) {
        if (current === '\\') { index = Math.min(code.length, index + 2); continue }
        if (current === '`') { stack.pop(); index++; regexAllowed = false; continue }
        if (current === '$' && code[index + 1] === '{') {
          stack[stack.length - 1] = 1
          index += 2
          regexAllowed = true
          continue
        }
        index++
        continue
      }
      if (/\s/.test(current)) { index++; continue }
      if (current === '/' && code[index + 1] === '/') {
        index += 2
        while (index < code.length && code[index] !== '\n' && code[index] !== '\r' && code[index] !== '\u2028' && code[index] !== '\u2029') index++
        continue
      }
      if (current === '/' && code[index + 1] === '*') {
        index += 2
        while (index < code.length && !(code[index] === '*' && code[index + 1] === '/')) index++
        if (index < code.length) index += 2
        continue
      }
      if (current === '"' || current === "'") {
        skipQuoted(current)
        regexAllowed = false
        continue
      }
      if (current === '`') {
        stack.push(0)
        index++
        continue
      }
      if (current === '{') {
        stack[stack.length - 1] = top + 1
        index++
        regexAllowed = true
        continue
      }
      if (current === '}') {
        stack[stack.length - 1] = top - 1
        index++
        regexAllowed = false
        continue
      }
      if (current === '/' && regexAllowed) {
        skipRegex()
        regexAllowed = false
        continue
      }
      if (/[A-Za-z_$]/.test(current) || current.charCodeAt(0) > 127) {
        const wordStart = index
        index++
        while (index < code.length && (/[A-Za-z0-9_$]/.test(code[index]) || code[index].charCodeAt(0) > 127)) index++
        regexAllowed = regexWords.has(code.slice(wordStart, index))
        continue
      }
      if (/[0-9]/.test(current)) {
        index++
        while (index < code.length && /[0-9A-Za-z_.]/.test(code[index])) index++
        regexAllowed = false
        continue
      }
      if (current === '=' && code[index + 1] === '>') {
        index += 2
        regexAllowed = true
        continue
      }
      regexAllowed = regexPrefix.has(current)
      index++
    }
  }
  const push = (type, value, start, end, startLine, endLine) => {
    const token = { type, value, start, end, line: startLine, endLine }
    tokens.push(token)
    previous = token
  }
  while (index < code.length) {
    const char = code[index]
    if (/\s/.test(char)) {
      if (char === '\n' || char === '\u2028' || char === '\u2029' || (char === '\r' && code[index + 1] !== '\n')) line++
      index++
      continue
    }
    if (char === '/' && code[index + 1] === '/') {
      index += 2
      while (index < code.length && code[index] !== '\n' && code[index] !== '\r' && code[index] !== '\u2028' && code[index] !== '\u2029') index++
      continue
    }
    if (char === '/' && code[index + 1] === '*') {
      const commentStart = index
      index += 2
      while (index < code.length && !(code[index] === '*' && code[index + 1] === '/')) index++
      if (index < code.length) index += 2
      advanceLines(commentStart, index)
      continue
    }
    const start = index
    const startLine = line
    if (char === '"' || char === "'") {
      skipQuoted(char)
      advanceLines(start, index)
      push('literal', code.slice(start, index), start, index, startLine, line)
      continue
    }
    if (char === '`') {
      skipTemplate()
      advanceLines(start, index)
      push('literal', code.slice(start, index), start, index, startLine, line)
      continue
    }
    if (char === '/') {
      const regex = !previous ||
        previous.regexAfter === true ||
        (previous.type === 'punct' && regexPrefix.has(previous.value)) ||
        (previous.type === 'identifier' && regexWords.has(previous.value))
      if (regex) {
        skipRegex()
        push('literal', code.slice(start, index), start, index, startLine, line)
        continue
      }
    }
    if (/[A-Za-z_$]/.test(char) || char.charCodeAt(0) > 127) {
      index++
      while (index < code.length && (/[A-Za-z0-9_$]/.test(code[index]) || code[index].charCodeAt(0) > 127)) index++
      push('identifier', code.slice(start, index), start, index, startLine, line)
      continue
    }
    if (/[0-9]/.test(char)) {
      index++
      while (index < code.length && /[0-9A-Za-z_.]/.test(code[index])) index++
      push('literal', code.slice(start, index), start, index, startLine, line)
      continue
    }
    index++
    if (char === '(') {
      const prev2 = tokens.length >= 2 ? tokens[tokens.length - 2] : null
      const prev3 = tokens.length >= 3 ? tokens[tokens.length - 3] : null
      const isControlHeader = (
        previous?.type === 'identifier' &&
        controlHeaderWords.has(previous.value) &&
        !(prev2?.type === 'punct' && prev2.value === '.')
      ) || (
        previous?.type === 'identifier' &&
        previous.value === 'await' &&
        prev2?.type === 'identifier' &&
        prev2.value === 'for' &&
        !(prev3?.type === 'punct' && prev3.value === '.')
      )
      parenStack.push(isControlHeader)
      push('punct', char, start, index, startLine, line)
      continue
    }
    if (char === ')') {
      const closesControlHeader = parenStack.pop() === true
      push('punct', char, start, index, startLine, line)
      if (closesControlHeader) previous.regexAfter = true
      continue
    }
    push('punct', char, start, index, startLine, line)
  }
  return tokens
}

function matchingBrace(tokens, start, open, close) {
  let depth = 0
  for (let index = start; index < tokens.length; index++) {
    const token = tokens[index]
    if (token.type !== 'punct') continue
    if (token.value === open) depth++
    else if (token.value === close) {
      depth--
      if (depth === 0) return index
    }
  }
  throw bundleFailure('syntax', 'Plugin source has an unclosed syntax block')
}

function identifierName(token) {
  if (token?.type === 'identifier') return token.value
  if (token?.type === 'literal' && (token.value.startsWith('"') || token.value.startsWith("'"))) return decodeStringLiteral(token.value)
  return null
}

const VIRTUAL_MODULES = Object.freeze(Object.assign(Object.create(null), {
  util: `
exports.isArray = Array.isArray;
exports.isBoolean = function(value) { return typeof value === 'boolean'; };
exports.isNull = function(value) { return value === null; };
exports.isNullOrUndefined = function(value) { return value == null; };
exports.isNumber = function(value) { return typeof value === 'number'; };
exports.isString = function(value) { return typeof value === 'string'; };
exports.isUndefined = function(value) { return value === undefined; };
exports.isObject = function(value) { return value !== null && typeof value === 'object'; };
exports.isFunction = function(value) { return typeof value === 'function'; };
exports.isRegExp = function(value) { return value instanceof RegExp; };
exports.isDate = function(value) { return value instanceof Date; };
exports.isError = function(value) { return value instanceof Error; };
exports.inspect = function(value) { try { return JSON.stringify(value); } catch { return String(value); } };
`,
  'culori/fn': `
function clampByte(value) { return Math.max(0, Math.min(255, Math.round((Number.isFinite(value) ? value : 0) * 255))); }
function linearToSrgb(value) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value <= 0.0031308 ? 12.92 * value : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
}
function toHex(color) {
  if (!color || typeof color !== 'object') return '#000000';
  let r = color.r, g = color.g, b = color.b;
  if (typeof r !== 'number' && typeof color.l === 'number') {
    const l = color.l, c = typeof color.c === 'number' ? color.c : 0;
    const h = (typeof color.h === 'number' ? color.h : 0) * Math.PI / 180;
    const a = c * Math.cos(h), bb = c * Math.sin(h);
    const l_ = l + 0.3963377774 * a + 0.2158037573 * bb;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * bb;
    const s_ = l - 0.0894841775 * a - 1.291485548 * bb;
    const L = l_ * l_ * l_, M = m_ * m_ * m_, S = s_ * s_ * s_;
    r = linearToSrgb(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S);
    g = linearToSrgb(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S);
    b = linearToSrgb(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S);
  }
  const hex = [clampByte(r), clampByte(g), clampByte(b)].map(function(v) { return v.toString(16).padStart(2, '0'); }).join('');
  const rawAlpha = typeof color.alpha === 'number' ? color.alpha : (typeof color.a === 'number' ? color.a : undefined);
  const alpha = typeof rawAlpha === 'number' && Number.isFinite(rawAlpha) && rawAlpha < 1 ? clampByte(rawAlpha).toString(16).padStart(2, '0') : '';
  return '#' + hex + alpha;
}
exports.modeRgb = { mode: 'rgb' };
exports.modeOklch = { mode: 'oklch' };
exports.useMode = function() { return function(color) { return color; }; };
exports.formatHex = toHex;
`,
  colorthief: `
function sampleImage(img) {
  const width = Math.max(1, Math.min(256, img.naturalWidth || img.width || 1));
  const height = Math.max(1, Math.min(256, img.naturalHeight || img.height || 1));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [];
  context.drawImage(img, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height).data;
  const buckets = new Map();
  for (let offset = 0; offset + 3 < data.length; offset += 4) {
    if (data[offset + 3] < 125) continue;
    const r = data[offset], g = data[offset + 1], b = data[offset + 2];
    if (r > 250 && g > 250 && b > 250) continue;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key);
    if (bucket) { bucket.count++; bucket.r += r; bucket.g += g; bucket.b += b; }
    else buckets.set(key, { count: 1, r, g, b });
  }
  const values = Array.from(buckets.values()).sort(function(a, b) { return b.count - a.count; });
  return values.map(function(bucket) {
    return { count: bucket.count, rgb: [Math.round(bucket.r / bucket.count), Math.round(bucket.g / bucket.count), Math.round(bucket.b / bucket.count)] };
  });
}
function ColorThief() {}
ColorThief.prototype.getColor = function(img) {
  const colors = sampleImage(img);
  return colors.length ? colors[0].rgb : [0, 0, 0];
};
ColorThief.prototype.getPalette = function(img, colorCount) {
  const limit = Math.max(2, Math.min(20, Number(colorCount) || 5));
  const colors = sampleImage(img).slice(0, limit).map(function(entry) { return entry.rgb; });
  while (colors.length < 2) colors.push(colors.length ? colors[0] : [0, 0, 0]);
  return colors;
};
exports.__esModule = true;
exports.default = ColorThief;
`,
}))

function rewriteModuleSource(moduleId, code, resolveSpecifier, dependencies) {
  const tokens = scanTokens(code)
  const edits = []
  const prologue = []
  const tail = []
  let counter = 0
  let depth = 0
  const tempName = () => `__fo_m${counter++}`
  const specJSON = spec => {
    const resolved = resolveSpecifier(moduleId, spec)
    if (!dependencies.includes(resolved)) dependencies.push(resolved)
    return JSON.stringify(resolved)
  }
  const propAccess = (object, name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? `${object}.${name}` : `${object}[${JSON.stringify(name)}]`
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token.type === 'punct') {
      if (token.value === '(' || token.value === '[' || token.value === '{') depth++
      else if (token.value === ')' || token.value === ']' || token.value === '}') depth--
      continue
    }
    if (depth !== 0 || token.type !== 'identifier') continue
    if (token.value === 'import') {
      const previous = tokens[index - 1]
      if (previous && previous.type === 'punct' && previous.value === '.') continue
      const next = tokens[index + 1]
      if (!next) throw bundleFailure('syntax', 'Plugin source ends with import')
      if (next.type === 'punct' && (next.value === '(' || next.value === '.')) {
        throw bundleFailure('syntax', 'Plugin source needs a built JavaScript bundle; dynamic import and import.meta are not supported')
      }
      if (next.type === 'literal' && (next.value.startsWith('"') || next.value.startsWith("'"))) {
        const spec = decodeStringLiteral(next.value)
        let end = index + 1
        if (tokens[end + 1]?.type === 'punct' && tokens[end + 1].value === ';') end++
        edits.push({ start: token.start, end: tokens[end].end, text: '' })
        prologue.push(`__require(${specJSON(spec)});`)
        index = end
        continue
      }
      let fromIndex = -1
      let clauseDepth = 0
      for (let scan = index + 1; scan < tokens.length; scan++) {
        const current = tokens[scan]
        if (current.type === 'punct') {
          if (current.value === '{') clauseDepth++
          else if (current.value === '}') clauseDepth--
          else if (current.value === ';' && clauseDepth === 0) break
          continue
        }
        if (clauseDepth === 0 && current.type === 'identifier' && current.value === 'from' &&
            tokens[scan + 1]?.type === 'literal') { fromIndex = scan; break }
      }
      if (fromIndex < 0) throw bundleFailure('syntax', 'Plugin source has an invalid import statement')
      const specToken = tokens[fromIndex + 1]
      const spec = decodeStringLiteral(specToken.value)
      let end = fromIndex + 1
      if (tokens[end + 1]?.type === 'punct' && tokens[end + 1].value === ';') end++
      const clause = tokens.slice(index + 1, fromIndex)
      let defaultName = null
      let namespaceName = null
      const named = []
      let cursor = 0
      while (cursor < clause.length) {
        const part = clause[cursor]
        if (part.type === 'punct' && part.value === ',') { cursor++; continue }
        if (part.type === 'identifier' && part.value === 'type' && clause[cursor + 1]?.type === 'identifier' &&
            clause[cursor + 2]?.value !== 'as') { cursor += 2; continue }
        if (part.type === 'identifier') { defaultName = part.value; cursor++; continue }
        if (part.type === 'punct' && part.value === '*') {
          if (clause[cursor + 1]?.value !== 'as' || clause[cursor + 2]?.type !== 'identifier') {
            throw bundleFailure('syntax', 'Plugin source has an invalid namespace import')
          }
          namespaceName = clause[cursor + 2].value
          cursor += 3
          continue
        }
        if (part.type === 'punct' && part.value === '{') {
          const close = matchingBrace(clause, cursor, '{', '}')
          let item = cursor + 1
          while (item < close) {
            const first = clause[item]
            if (first.type === 'punct' && first.value === ',') { item++; continue }
            if (first.type === 'identifier' && first.value === 'type' && item + 1 < close && clause[item + 2]?.value !== 'as') {
              item += 2
              continue
            }
            const imported = identifierName(first)
            if (imported === null) throw bundleFailure('syntax', 'Plugin source has an invalid named import')
            let local = imported
            item++
            if (clause[item]?.type === 'identifier' && clause[item].value === 'as') {
              local = identifierName(clause[item + 1])
              if (local === null) throw bundleFailure('syntax', 'Plugin source has an invalid import alias')
              item += 2
            }
            named.push({ imported, local })
          }
          cursor = close + 1
          continue
        }
        throw bundleFailure('syntax', 'Plugin source has an invalid import clause')
      }
      edits.push({ start: token.start, end: tokens[end].end, text: '' })
      const temp = tempName()
      if (defaultName || named.length || namespaceName) {
        prologue.push(`var ${temp} = __require(${specJSON(spec)});`)
        if (defaultName) prologue.push(`var ${defaultName} = __default(${temp});`)
        for (const entry of named) {
          if (entry.imported === 'default') prologue.push(`var ${entry.local} = __default(${temp});`)
          else prologue.push(`var ${entry.local} = ${propAccess(temp, entry.imported)};`)
        }
        if (namespaceName) prologue.push(`var ${namespaceName} = ${temp};`)
      } else {
        prologue.push(`__require(${specJSON(spec)});`)
      }
      index = end
      continue
    }
    if (token.value !== 'export') continue
    const previous = tokens[index - 1]
    if (previous && previous.type === 'punct' && previous.value === '.') continue
    const next = tokens[index + 1]
    if (!next) throw bundleFailure('syntax', 'Plugin source ends with export')
    if (next.type === 'punct' && next.value === '*') {
      let scan = index + 2
      let namespaceName = null
      if (tokens[scan]?.type === 'identifier' && tokens[scan].value === 'as') {
        namespaceName = identifierName(tokens[scan + 1])
        if (namespaceName === null) throw bundleFailure('syntax', 'Plugin source has an invalid re-export alias')
        scan += 2
      }
      if (tokens[scan]?.type !== 'identifier' || tokens[scan].value !== 'from' || tokens[scan + 1]?.type !== 'literal') {
        throw bundleFailure('syntax', 'Plugin source has an invalid re-export')
      }
      const spec = decodeStringLiteral(tokens[scan + 1].value)
      let end = scan + 1
      if (tokens[end + 1]?.type === 'punct' && tokens[end + 1].value === ';') end++
      const temp = tempName()
      prologue.push(`var ${temp} = __require(${specJSON(spec)});`)
      if (namespaceName) prologue.push(`exports[${JSON.stringify(namespaceName)}] = ${temp};`)
      else prologue.push(`Object.keys(${temp}).forEach(function(key) { if (key !== "default" && key !== "__esModule") exports[key] = ${temp}[key]; });`)
      edits.push({ start: token.start, end: tokens[end].end, text: '' })
      index = end
      continue
    }
    if (next.type === 'punct' && next.value === '{') {
      const close = matchingBrace(tokens, index + 1, '{', '}')
      const specs = []
      let cursor = index + 2
      while (cursor < close) {
        const first = tokens[cursor]
        if (first.type === 'punct' && first.value === ',') { cursor++; continue }
        if (first.type === 'identifier' && first.value === 'type' && cursor + 1 < close && tokens[cursor + 2]?.value !== 'as') {
          cursor += 2
          continue
        }
        const local = identifierName(first)
        if (local === null) throw bundleFailure('syntax', 'Plugin source has an invalid export list')
        let exported = local
        cursor++
        if (tokens[cursor]?.type === 'identifier' && tokens[cursor].value === 'as') {
          exported = identifierName(tokens[cursor + 1])
          if (exported === null) throw bundleFailure('syntax', 'Plugin source has an invalid export alias')
          cursor += 2
        }
        specs.push({ local, exported })
      }
      let end = close
      let fromSpec = null
      if (tokens[end + 1]?.type === 'identifier' && tokens[end + 1].value === 'from' && tokens[end + 2]?.type === 'literal') {
        fromSpec = decodeStringLiteral(tokens[end + 2].value)
        end += 2
      }
      if (tokens[end + 1]?.type === 'punct' && tokens[end + 1].value === ';') end++
      const temp = tempName()
      if (fromSpec !== null) {
        prologue.push(`var ${temp} = __require(${specJSON(fromSpec)});`)
        for (const entry of specs) {
          const value = entry.local === 'default' ? `__default(${temp})` : propAccess(temp, entry.local)
          prologue.push(`exports[${JSON.stringify(entry.exported)}] = ${value};`)
        }
      } else {
        for (const entry of specs) {
          if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(entry.local)) throw bundleFailure('syntax', 'Plugin source has an invalid export binding')
          tail.push(`exports[${JSON.stringify(entry.exported)}] = ${entry.local};`)
        }
      }
      edits.push({ start: token.start, end: tokens[end].end, text: '' })
      index = end
      continue
    }
    if (next.type === 'identifier' && next.value === 'default') {
      // `export default function foo() {}` / `export default class Foo {}`
      // keep the local binding so later exports (`export const bar = foo`)
      // can still reference it.
      let declaration = index + 2
      if (tokens[declaration]?.type === 'identifier' && tokens[declaration].value === 'async') declaration++
      const kind = tokens[declaration]
      if (kind?.type === 'identifier' && (kind.value === 'function' || kind.value === 'class')) {
        let nameAt = declaration + 1
        if (tokens[nameAt]?.type === 'punct' && tokens[nameAt].value === '*') nameAt++
        const nameToken = tokens[nameAt]
        const named = nameToken?.type === 'identifier' &&
          !(kind.value === 'class' && (nameToken.value === 'extends' || nameToken.value === 'implements'))
        if (named) {
          edits.push({ start: token.start, end: next.end, text: '' })
          tail.push(`exports.default = ${nameToken.value};`)
          index++
          continue
        }
      }
      edits.push({ start: token.start, end: next.end, text: 'exports.default =' })
      index++
      continue
    }
    if (next.type === 'identifier' && (next.value === 'const' || next.value === 'let' || next.value === 'var')) {
      edits.push({ start: token.start, end: next.start, text: '' })
      const names = []
      const addName = name => { if (name && !names.includes(name)) names.push(name) }
      const nonTerminatingWords = new Set(['new', 'typeof', 'void', 'delete', 'await', 'yield', 'in', 'instanceof', 'of', 'extends', 'function', 'class', 'return', 'throw', 'case', 'else', 'do'])
      const continuationPunct = new Set(['.', '?', ':', '*', '/', '%', '&', '|', '^', '<', '>', '=', '(', '['])
      const prevCanEndExpression = pos => {
        const prev = tokens[pos]
        if (!prev) return false
        if (prev.type === 'literal') return true
        if (prev.type === 'identifier') return !nonTerminatingWords.has(prev.value)
        if (prev.type === 'punct') {
          if (prev.value === ')' || prev.value === ']' || prev.value === '}') return true
          if (prev.value === '+' || prev.value === '-') {
            const prev2 = tokens[pos - 1]
            return prev2?.type === 'punct' && prev2.value === prev.value && prev2.end === prev.start
          }
        }
        return false
      }
      const nextContinuesExpression = pos => {
        const item = tokens[pos]
        if (!item) return false
        if (item.type === 'identifier') return item.value === 'in' || item.value === 'instanceof'
        if (item.type === 'literal') return item.value.startsWith('`')
        if (item.type === 'punct') {
          if (continuationPunct.has(item.value)) return true
          if (item.value === '+' || item.value === '-') {
            const after = tokens[pos + 1]
            return !(after?.type === 'punct' && after.value === item.value && after.start === item.end)
          }
          if (item.value === '!') {
            const after = tokens[pos + 1]
            return after?.type === 'punct' && after.value === '=' && after.start === item.end
          }
        }
        return false
      }
      const skipDefaultInitializer = (cursor, topLevel = false) => {
        const start = cursor
        let nested = 0
        while (cursor < tokens.length) {
          const item = tokens[cursor]
          if (topLevel && nested === 0 && cursor > start) {
            const prev = tokens[cursor - 1]
            if (item.line > prev.endLine && prevCanEndExpression(cursor - 1) && !nextContinuesExpression(cursor)) {
              break
            }
          }
          if (item.type === 'punct') {
            if (item.value === '(' || item.value === '[' || item.value === '{') nested++
            else if (item.value === ')' || item.value === ']' || item.value === '}') {
              if (nested === 0) break
              nested--
            } else if (nested === 0 && (item.value === ',' || item.value === ';')) break
          } else if (nested === 0 && item.type === 'identifier' && item.value === 'export') {
            const prev = tokens[cursor - 1]
            if (!(prev?.type === 'punct' && prev.value === '.')) break
          }
          cursor++
        }
        return cursor
      }
      const isRest = cursor =>
        tokens[cursor]?.type === 'punct' && tokens[cursor].value === '.' &&
        tokens[cursor + 1]?.type === 'punct' && tokens[cursor + 1].value === '.' &&
        tokens[cursor + 2]?.type === 'punct' && tokens[cursor + 2].value === '.'
      const parsePattern = (cursor) => {
        const current = tokens[cursor]
        if (!current) return cursor
        if (current.type === 'identifier') {
          addName(current.value)
          return cursor + 1
        }
        if (current.type === 'punct' && current.value === '{') {
          cursor++
          while (cursor < tokens.length && !(tokens[cursor].type === 'punct' && tokens[cursor].value === '}')) {
            if (tokens[cursor].type === 'punct' && tokens[cursor].value === ',') { cursor++; continue }
            if (isRest(cursor)) { cursor += 3; cursor = parsePattern(cursor); continue }
            let shorthandName = null
            if (tokens[cursor].type === 'punct' && tokens[cursor].value === '[') {
              // Computed property key: skip to its matching bracket.
              let depth = 0
              while (cursor < tokens.length) {
                if (tokens[cursor].type === 'punct' && tokens[cursor].value === '[') depth++
                else if (tokens[cursor].type === 'punct' && tokens[cursor].value === ']') { depth--; if (depth === 0) { cursor++; break } }
                cursor++
              }
            } else {
              const key = tokens[cursor]
              if (key.type === 'identifier') shorthandName = key.value
              cursor++
            }
            if (tokens[cursor]?.type === 'punct' && tokens[cursor].value === ':') {
              cursor++
              cursor = parsePattern(cursor)
            } else if (shorthandName) {
              addName(shorthandName)
            }
            if (tokens[cursor]?.type === 'punct' && tokens[cursor].value === '=') {
              cursor = skipDefaultInitializer(cursor + 1)
            }
          }
          return cursor < tokens.length ? cursor + 1 : cursor
        }
        if (current.type === 'punct' && current.value === '[') {
          cursor++
          while (cursor < tokens.length && !(tokens[cursor].type === 'punct' && tokens[cursor].value === ']')) {
            if (tokens[cursor].type === 'punct' && tokens[cursor].value === ',') { cursor++; continue }
            if (isRest(cursor)) cursor += 3
            cursor = parsePattern(cursor)
            if (tokens[cursor]?.type === 'punct' && tokens[cursor].value === '=') {
              cursor = skipDefaultInitializer(cursor + 1)
            }
          }
          return cursor < tokens.length ? cursor + 1 : cursor
        }
        return cursor + 1
      }
      let cursor = index + 2
      while (cursor < tokens.length) {
        if (tokens[cursor].type === 'punct' && tokens[cursor].value === ';') break
        if (tokens[cursor].type === 'punct' && tokens[cursor].value === ',') { cursor++; continue }
        if (tokens[cursor].type === 'identifier' && tokens[cursor].value === 'export') break
        const before = cursor
        cursor = parsePattern(cursor)
        if (cursor < tokens.length && tokens[cursor].type === 'punct' && tokens[cursor].value === '=') {
          cursor = skipDefaultInitializer(cursor + 1, true)
        }
        if (cursor === before) cursor++
        if (tokens[cursor]?.type === 'punct' && tokens[cursor].value === ',') {
          cursor++
          continue
        }
        break
      }
      for (const name of names) tail.push(`exports[${JSON.stringify(name)}] = ${name};`)
      continue
    }
    if (next.type === 'identifier' && (next.value === 'function' || next.value === 'async' || next.value === 'class')) {
      edits.push({ start: token.start, end: next.start, text: '' })
      let cursor = index + 1
      if (tokens[cursor]?.value === 'async') cursor++
      if (tokens[cursor]?.type === 'identifier' && (tokens[cursor].value === 'function' || tokens[cursor].value === 'class')) cursor++
      if (tokens[cursor]?.type === 'punct' && tokens[cursor].value === '*') cursor++
      const name = identifierName(tokens[cursor])
      if (name) tail.push(`exports[${JSON.stringify(name)}] = ${name};`)
      continue
    }
    if (next.type === 'identifier' && (next.value === 'interface' || next.value === 'type' || next.value === 'declare')) {
      // Normally removed by the TypeScript transform; ignore defensively.
      edits.push({ start: token.start, end: next.start, text: '' })
      continue
    }
    throw bundleFailure('syntax', 'Plugin source needs a built JavaScript bundle; this export form is not supported')
  }
  const edited = applyEdits(code, edits)
  return `${prologue.join('\n')}\n${edited}\n${tail.join('\n')}`
}

function applyEdits(code, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
  let out = code
  let boundary = Infinity
  for (const edit of sorted) {
    if (edit.end > boundary) throw bundleFailure('syntax', 'Plugin source has overlapping module syntax')
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
    boundary = edit.start
  }
  return out
}

function buildBundleSync({ entry, files, maxBytes }) {
  if (typeof entry !== 'string' || !files || typeof files !== 'object') throw bundleFailure('syntax', 'Invalid plugin bundle request')
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > PLUGIN_BUNDLE_MAX_OUTPUT_BYTES) {
    throw bundleFailure('limit', 'Plugin bundle output limit is invalid')
  }
  const normalizedFiles = new Map()
  for (const [rawPath, content] of Object.entries(files)) {
    const filePath = normalizeBundlePath(rawPath)
    if (normalizedFiles.has(filePath)) {
      throw bundleFailure('path', `Plugin source bundle contains duplicate module path "${filePath}"`)
    }
    if (typeof content !== 'string') throw bundleFailure('syntax', 'Plugin module must be text')
    normalizedFiles.set(filePath, content)
  }
  const entryPath = normalizeBundlePath(entry)
  if (!normalizedFiles.has(entryPath)) throw bundleFailure('unresolved', `Plugin source entry ${entryPath} is missing`)
  const aliases = tsconfigAliases(normalizedFiles)
  const modules = new Map()

  function probe(candidate) {
    if (!candidate) return null
    const paths = []
    const push = value => { if (value && !paths.includes(value)) paths.push(value) }
    push(candidate)
    if (/\.(?:[cm]?js)$/i.test(candidate)) {
      push(candidate.replace(/\.(?:[cm]?js)$/i, '.ts'))
      push(candidate.replace(/\.(?:[cm]?js)$/i, '.tsx'))
    }
    for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.css']) push(`${candidate}${ext}`)
    for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs']) push(`${candidate}/index${ext}`)
    for (const path of paths) {
      if (normalizedFiles.has(path)) return path
    }
    return null
  }

  function resolveSpecifier(fromId, rawSpecifier) {
    if (typeof rawSpecifier !== 'string' || !rawSpecifier || rawSpecifier.length > 200 || /[\u0000-\u001f\u007f\\]/.test(rawSpecifier)) {
      throw bundleFailure('path', 'Plugin import specifier is invalid')
    }
    const specifier = rawSpecifier.split('?')[0].split('#')[0]
    if (specifier.includes('node_modules/')) {
      const tail = specifier.slice(specifier.indexOf('node_modules/') + 'node_modules/'.length)
      const match = Object.keys(VIRTUAL_MODULES)
        .sort((a, b) => b.length - a.length)
        .find(key => tail === key || tail.startsWith(key + '/'))
      if (match) return `virtual:${match}`
    }
    if (specifier.startsWith('node:')) {
      const name = specifier.slice(5)
      if (Object.hasOwn(VIRTUAL_MODULES, name)) return `virtual:${name}`
      throw bundleFailure('unresolved', `Plugin source needs a built JavaScript bundle; Node module "${name}" is not available`)
    }
    if (Object.hasOwn(VIRTUAL_MODULES, specifier)) return `virtual:${specifier}`
    if (specifier.startsWith('.')) {
      const candidate = joinBundlePath(fromId, specifier)
      if (/\.css$/i.test(candidate)) {
        if (!normalizedFiles.has(candidate)) throw bundleFailure('unresolved', `Plugin source needs a built JavaScript bundle; missing module "${specifier}"`)
        return candidate
      }
      const found = probe(candidate)
      if (!found) throw bundleFailure('unresolved', `Plugin source needs a built JavaScript bundle; missing module "${specifier}"`)
      if (/\.(?:css)$/i.test(found)) return found
      return found
    }
    if (specifier.startsWith('/')) throw bundleFailure('path', 'Plugin import must stay inside the package')
    if (aliases && typeof aliases === 'object') {
      for (const rule of aliases.rules) {
        if (!specifier.startsWith(rule.prefix) || !specifier.endsWith(rule.suffix)) continue
        if (!rule.wildcard && specifier !== rule.pattern) continue
        if (rule.wildcard && specifier.length < rule.prefix.length + rule.suffix.length) continue
        const middle = rule.wildcard ? specifier.slice(rule.prefix.length, specifier.length - rule.suffix.length) : ''
        for (const target of rule.targetList) {
          const substituted = rule.wildcard ? target.replace('*', middle) : target
          const joined = [aliases.base, substituted].filter(Boolean).join('/')
          let normalized
          try { normalized = normalizeBundlePath(joined) } catch { continue }
          const found = probe(normalized)
          if (found) return found
        }
      }
    }
    const aliasCandidates = []
    if (specifier.startsWith('@/')) aliasCandidates.push(`src/${specifier.slice(2)}`)
    if (specifier.startsWith('~/')) aliasCandidates.push(`src/${specifier.slice(2)}`)
    if (specifier.startsWith('~')) aliasCandidates.push(`src/${specifier.slice(1)}`)
    for (const candidate of aliasCandidates.reverse()) {
      const found = probe(candidate)
      if (found) return found
    }
    throw bundleFailure('unresolved', `Plugin source needs a built JavaScript bundle; package module "${specifier.slice(0, 80)}" cannot be bundled offline`)
  }

  function loadModule(id) {
    if (modules.has(id)) return
    if (id.startsWith('virtual:')) {
      const name = id.slice('virtual:'.length)
      const body = Object.hasOwn(VIRTUAL_MODULES, name) ? VIRTUAL_MODULES[name] : undefined
      if (body === undefined) throw bundleFailure('unresolved', 'Plugin virtual module is unavailable')
      if (modules.size >= PLUGIN_BUNDLE_MAX_MODULES) throw bundleFailure('limit', 'Plugin bundle exceeds the module count limit')
      modules.set(id, body)
      return
    }
    if (modules.size >= PLUGIN_BUNDLE_MAX_MODULES) throw bundleFailure('limit', 'Plugin bundle exceeds the module count limit')
    const raw = normalizedFiles.get(id)
    if (raw === undefined) throw bundleFailure('unresolved', `Plugin module ${id} is missing`)
    if (Buffer.byteLength(raw, 'utf8') > PLUGIN_SOURCE_BYTES) throw bundleFailure('limit', 'Plugin module source exceeds the bounded source limit')
    if (/\.json$/i.test(id)) {
      let parsed
      try { parsed = JSON.parse(raw) } catch { throw bundleFailure('syntax', 'Plugin JSON module is invalid') }
      modules.set(id, `module.exports = ${JSON.stringify(parsed)};`)
      return
    }
    if (/\.css$/i.test(id)) {
      modules.set(id, 'module.exports = {};')
      return
    }
    if (!/\.(?:ts|tsx|js|mjs|cjs)$/i.test(id)) throw bundleFailure('unresolved', `Plugin module ${id} has an unsupported file type`)
    let transformed = raw
    if (/\.tsx?$/i.test(id)) {
      try { transformed = transformPluginSource(raw) } catch {
        throw bundleFailure('syntax', 'Plugin source needs a built JavaScript bundle; TypeScript/TSX syntax is invalid or needs JSX compilation')
      }
    }
    if (transformed.includes('\0')) throw bundleFailure('syntax', 'Plugin module source contains binary data')
    const dependencies = []
    const body = rewriteModuleSource(id, transformed, resolveSpecifier, dependencies)
    // Register this module before loading dependencies so cycles terminate.
    modules.set(id, `Object.defineProperty(exports, "__esModule", { value: true });\n${body}`)
    for (const dependency of dependencies) loadModule(dependency)
  }

  loadModule(entryPath)

  // Build the classic script runtime. Every module is a private function; the
  // output executes only when the normal QuickJS plugin host evaluates it.
  const out = ['(function(){', 'var __defs = {};']
  for (const [id, body] of modules) {
    out.push(`__defs[${JSON.stringify(id)}] = function(module, exports, __require) {${body}\n};`)
  }
  out.push('var __cache = {};')
  out.push('function __default(m) { return m && m.__esModule ? m.default : m; }')
  out.push('function __require(id) { if (Object.prototype.hasOwnProperty.call(__cache, id)) return __cache[id].exports; var def = Object.prototype.hasOwnProperty.call(__defs, id) ? __defs[id] : undefined; if (typeof def !== "function") throw new Error("Plugin module missing: " + id); var module = { exports: {} }; __cache[id] = module; def.call(undefined, module, module.exports, __require); return module.exports; }')
  out.push(`__require(${JSON.stringify(entryPath)});`)
  out.push('})();')
  const script = out.join('\n')
  if (Buffer.byteLength(script, 'utf8') > maxBytes) throw bundleFailure('limit', 'Plugin bundle output exceeds the size limit')
  try { new Script(script, { filename: 'plugin-entry.js' }) } catch {
    throw bundleFailure('syntax', 'Plugin source needs a built JavaScript bundle; bundled output is not valid classic JavaScript')
  }
  return script
}

if (!isMainThread && (workerData?.purpose === PURPOSE || workerData?.purpose === SCRIPT_PURPOSE || workerData?.purpose === BUNDLE_PURPOSE)) {
  try {
    // Both APIs only parse source. The compiled program is executed by QuickJS
    // after the normal plugin launch, never by the worker or the Node VM.
    // Transform mode also lowers enums and namespaces. The result is syntax
    // checked as a classic script; imports, decorators, and JSX still fail here,
    // which keeps this a type stripper rather than a module bundler.
    if (workerData.purpose === BUNDLE_PURPOSE) {
      parentPort.postMessage({ script: buildBundleSync(workerData) })
    } else {
      const script = workerData.purpose === SCRIPT_PURPOSE
        ? workerData.source
        : transformPluginSource(workerData.source)
      new Script(script, { filename: 'plugin-entry.js' })
      parentPort.postMessage({ script })
    }
  } catch (error) {
    parentPort.postMessage({
      error: true,
      reason: typeof error?.reason === 'string' ? error.reason : 'syntax',
      message: typeof error?.message === 'string' ? error.message.slice(0, 240) : '',
    })
  }
}

let compiling = false
async function runWorker(workerData, { accept, timeoutMessage }) {
  if (compiling) throw Object.assign(new Error('Another plugin source is being compiled'), { code: 'BUSY' })
  compiling = true
  let worker
  let timer
  try {
    worker = new Worker(new URL(import.meta.url), {
      workerData,
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
    })
    return await new Promise((resolve, reject) => {
      worker.once('message', value => {
        if (value?.error) {
          const message = workerData.purpose === BUNDLE_PURPOSE && value.message ? value.message : timeoutMessage
          const error = Object.assign(new Error(message), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: value.reason || 'syntax' })
          reject(error)
        } else if (typeof value?.script === 'string' && accept(value.script)) resolve(value.script)
        else reject(Object.assign(new Error(timeoutMessage), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'syntax' }))
      })
      worker.once('error', () => reject(Object.assign(new Error(timeoutMessage), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'syntax' })))
      worker.once('exit', () => reject(Object.assign(new Error(timeoutMessage), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'syntax' })))
      timer = setTimeout(() => reject(Object.assign(new Error(timeoutMessage), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'syntax' })), 10_000)
    })
  } finally {
    clearTimeout(timer)
    await worker?.terminate()
    compiling = false
  }
}

async function compilePluginSource(source, purpose, { limitBytes = PLUGIN_SOURCE_BYTES, limitMessage, unsupportedMessage }) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > limitBytes)
    throw Object.assign(new Error(limitMessage), { code: 'PLUGIN_SOURCE_LIMIT' })
  const cached = cachedScript(purpose, source)
  if (cached !== undefined) return cached
  const compiled = await runWorker({ purpose, source }, {
    accept: script => Buffer.byteLength(script, 'utf8') <= limitBytes,
    timeoutMessage: unsupportedMessage,
  })
  cacheScript(purpose, source, compiled)
  return compiled
}

export function compilePluginTypeScript(source) {
  return compilePluginSource(source, PURPOSE, {
    limitBytes: PLUGIN_SOURCE_BYTES,
    limitMessage: 'Plugin TypeScript entry exceeds the source limit',
    unsupportedMessage: 'TypeScript entry needs a built JavaScript bundle; JSX, runtime imports, decorators, and invalid syntax cannot be type-stripped',
  })
}

/** Syntax-check a plain JavaScript fallback source as a classic script without rewriting it. */
export function validatePluginJavaScript(source) {
  return compilePluginSource(source, SCRIPT_PURPOSE, {
    limitBytes: PLUGIN_SCRIPT_BYTES,
    limitMessage: 'Plugin source entry exceeds the source limit',
    unsupportedMessage: 'Plugin source entry needs a built JavaScript bundle; JSX, runtime imports, decorators, and invalid syntax cannot be executed directly',
  })
}

/**
 * Bundle a bounded Figma plugin source graph into one classic script. Only the
 * reachable relative/alias modules inside `files` and the fixed host shims are
 * loaded; nothing is executed during bundling and no filesystem or network is
 * available to the worker.
 */
export async function bundlePluginSource({ entry, files, maxBytes }) {
  const entries = files instanceof Map
    ? [...files.entries()]
    : files && typeof files === 'object' && !Array.isArray(files) ? Object.entries(files) : null
  if (!entries) throw Object.assign(new Error('Plugin source bundle input is invalid'), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'syntax' })
  if (entries.length > PLUGIN_BUNDLE_MAX_FILES) {
    throw Object.assign(new Error('Plugin source bundle exceeds the file count limit'), { code: 'PLUGIN_SOURCE_LIMIT', reason: 'limit' })
  }
  let total = 0
  const normalized = Object.create(null)
  for (const [key, value] of entries) {
    let filePath
    try { filePath = normalizeBundlePath(key) } catch (error) {
      error.code = 'PLUGIN_SOURCE_UNSUPPORTED'
      throw error
    }
    if (Object.hasOwn(normalized, filePath)) {
      throw Object.assign(new Error(`Plugin source bundle contains duplicate module path "${filePath}"`), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'path' })
    }
    if (typeof value !== 'string') {
      throw Object.assign(new Error('Plugin source module must be text'), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'syntax' })
    }
    const bytes = Buffer.byteLength(value, 'utf8')
    total += bytes
    if (total > PLUGIN_BUNDLE_INPUT_BYTES) {
      throw Object.assign(new Error('Plugin source bundle exceeds the input size limit'), { code: 'PLUGIN_SOURCE_LIMIT', reason: 'limit' })
    }
    normalized[filePath] = value
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > PLUGIN_BUNDLE_MAX_OUTPUT_BYTES) {
    throw Object.assign(new Error('Plugin bundle output limit is invalid'), { code: 'PLUGIN_SOURCE_LIMIT', reason: 'limit' })
  }
  let entryPath
  try { entryPath = normalizeBundlePath(entry) } catch (error) {
    error.code = 'PLUGIN_SOURCE_UNSUPPORTED'
    throw error
  }
  try {
    return await runWorker({ purpose: BUNDLE_PURPOSE, entry: entryPath, files: normalized, maxBytes }, {
      accept: script => Buffer.byteLength(script, 'utf8') <= maxBytes,
      timeoutMessage: 'Plugin source needs a built JavaScript bundle; module syntax or missing dependencies cannot be bundled',
    })
  } catch (error) {
    if (error?.code === 'PLUGIN_SOURCE_UNSUPPORTED' && error.reason === 'limit') {
      error.code = 'PLUGIN_SOURCE_LIMIT'
    }
    throw error
  }
}
