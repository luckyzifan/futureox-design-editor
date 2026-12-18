// One-pass source scanner shared by the ratchet checks. It does not interpret
// code. It blanks comments and string text so structural patterns can be
// matched without tripping over literals, and it finds the end of a delimited
// region in already blanked text. It also resolves Rust module declarations,
// so test code can be told apart from shipped code by how it is mounted.

import path from 'node:path'

const REGEX_PRECEDING_CHARS = new Set('(,=:[!&|?{};+-*/%<>~^'.split(''))
const REGEX_PRECEDING_WORDS = new Set([
  'return', 'case', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'throw',
])
const isIdentChar = c => c !== undefined && /[A-Za-z0-9_$]/.test(c)

function regexAllowed(source, slash) {
  let i = slash - 1
  while (i >= 0 && /\s/.test(source[i])) i--
  const c = source[i]
  if (c === undefined) return true
  if (c === ')') return false
  if (REGEX_PRECEDING_CHARS.has(c)) return true
  if (!isIdentChar(c)) return false
  let start = i
  while (start > 0 && isIdentChar(source[start - 1])) start--
  return REGEX_PRECEDING_WORDS.has(source.slice(start, i + 1))
}

function regexEnd(source, slash) {
  let inClass = false
  let i = slash + 1
  while (i < source.length) {
    const c = source[i]
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '\n') return i
    if (inClass) {
      if (c === ']') inClass = false
    } else if (c === '[') {
      inClass = true
    } else if (c === '/') {
      i++
      while (isIdentChar(source[i])) i++
      return i
    }
    i++
  }
  return source.length
}

// Scans template text starting after an opening backtick or after a `}` that
// closed an expression. `at` is the index after the text; when `closed` is
// false it points just past `${` and expression code follows.
function templateTextEnd(source, from) {
  let j = from
  while (j < source.length) {
    if (source[j] === '\\') {
      j += 2
      continue
    }
    if (source[j] === '`') return { at: j + 1, closed: true }
    if (source[j] === '$' && source[j + 1] === '{') return { at: j + 2, closed: false }
    j++
  }
  return { at: source.length, closed: true }
}

// The characters that can open a comment or a literal. Inside a template
// expression the braces join them, because the one that returns to the depth
// of `${` closes the expression and the rest belong to the expression.
const TS_TOKEN = /["'`/]/g
const TS_EXPRESSION_TOKEN = /["'`/{}]/g
const RUST_TOKEN = /["'/]/g

// A raw string starts at `r"`, `r#"`, `br"` or `br#"`, but only when the
// prefix starts a word; an identifier that merely ends in r is not a prefix.
function rustRawString(source, quote) {
  let k = quote - 1
  let hashes = 0
  while (source[k] === '#') {
    hashes++
    k--
  }
  if (source[k] !== 'r') return null
  const from = source[k - 1] === 'b' ? k - 1 : k
  return isIdentChar(source[from - 1]) ? null : { from, hashes }
}

// Blanks [from, to) with spaces, line breaks included in the range excepted.
function blankRange(source, from, to) {
  const lineBreak = source.indexOf('\n', from)
  return lineBreak >= 0 && lineBreak < to ? source.slice(from, to).replace(/[^\n]/g, ' ') : ' '.repeat(to - from)
}

// Joins the source with every [from, to) range of every group blanked. Each
// group is a flat, sorted list of ranges, and no two ranges overlap.
function blankedView(source, ...groups) {
  const cursors = groups.map(() => 0)
  let out = ''
  let copied = 0
  for (;;) {
    let pick = -1
    for (let g = 0; g < groups.length; g++) {
      if (cursors[g] < groups[g].length && (pick < 0 || groups[g][cursors[g]] < groups[pick][cursors[pick]])) pick = g
    }
    if (pick < 0) break
    const from = groups[pick][cursors[pick]]
    const to = groups[pick][cursors[pick] + 1]
    cursors[pick] += 2
    out += source.slice(copied, from) + blankRange(source, from, to)
    copied = to
  }
  return out + source.slice(copied)
}

/**
 * Returns two same-length views of `source` for `lang` 'ts' or 'rust':
 *   noComments  comments blanked, string text kept
 *   noLiterals  comments, strings, chars, template text and regex bodies blanked
 * Newlines are preserved so positions and line numbers stay stable.
 */
export function scanSource(source, lang) {
  const comments = []
  const literals = []
  const expressions = []
  const resumeTemplate = from => {
    const text = templateTextEnd(source, from)
    literals.push(from, text.closed ? text.at : text.at - 2)
    if (!text.closed) expressions.push(0)
    return text.at
  }
  let i = 0
  while (i < source.length) {
    const token = lang === 'rust' ? RUST_TOKEN : expressions.length > 0 ? TS_EXPRESSION_TOKEN : TS_TOKEN
    token.lastIndex = i
    const m = token.exec(source)
    if (!m) break
    const at = m.index
    const c = m[0]
    if (c === '/') {
      if (source[at + 1] === '/') {
        const end = source.indexOf('\n', at + 2)
        comments.push(at, end < 0 ? source.length : end)
        i = end < 0 ? source.length : end
      } else if (source[at + 1] === '*') {
        let level = 1
        let j = at + 2
        while (j < source.length && level > 0) {
          if (source[j] === '/' && source[j + 1] === '*') {
            level++
            j += 2
          } else if (source[j] === '*' && source[j + 1] === '/') {
            level--
            j += 2
          } else {
            j++
          }
        }
        comments.push(at, j)
        i = j
      } else if (lang === 'ts' && regexAllowed(source, at)) {
        const end = regexEnd(source, at)
        literals.push(at, end)
        i = end
      } else {
        i = at + 1
      }
    } else if (c === '`') {
      i = resumeTemplate(at + 1)
    } else if (c === '"' || c === "'") {
      if (lang === 'rust') {
        if (c === '"') {
          const raw = rustRawString(source, at)
          if (raw) {
            const closer = '"' + '#'.repeat(raw.hashes)
            const endAt = source.indexOf(closer, at + 1)
            const end = endAt < 0 ? source.length : endAt + closer.length
            literals.push(raw.from, end)
            i = end
            continue
          }
        } else {
          // A byte char, an escaped char, an astral char, or a lifetime such
          // as `'a`, which is code and stays.
          const escaped = source[at + 1] === '\\' ? source.indexOf("'", at + 3) : -1
          const single = source[at + 2] === "'" ? at + 2 : -1
          const astral = source[at + 1] !== undefined && source[at + 1].charCodeAt(0) >= 0xd800 && source[at + 4] === "'" ? at + 4 : -1
          const closing = escaped >= 0 ? escaped : single >= 0 ? single : astral
          if (closing >= 0) literals.push(at + 1, closing)
          i = closing >= 0 ? closing + 1 : at + 1
          continue
        }
      }
      let j = at + 1
      while (j < source.length) {
        if (source[j] === '\\') {
          j += 2
          continue
        }
        if (source[j] === c || (c === "'" && source[j] === '\n')) break
        j++
      }
      literals.push(at + 1, Math.min(j, source.length))
      i = j + 1
    } else if (c === '{') {
      expressions[expressions.length - 1]++
      i = at + 1
    } else if (expressions[expressions.length - 1] === 0) {
      expressions.pop()
      i = resumeTemplate(at + 1)
    } else {
      expressions[expressions.length - 1]--
      i = at + 1
    }
  }
  return { noComments: blankedView(source, comments), noLiterals: blankedView(source, comments, literals) }
}

/** Index of the `close` character matching the `open` character at `openIndex`. */
export function matchDelimited(masked, openIndex, open = '{', close = '}') {
  let depth = 0
  for (let i = openIndex; i < masked.length; i++) {
    const c = masked[i]
    if (c === open) depth++
    else if (c === close && --depth === 0) return i
  }
  return -1
}

/** Removes `#[cfg(test)] mod ... { ... }` blocks from Rust source text. */
export function stripRustTestModules(source, masked = scanSource(source, 'rust').noLiterals) {
  const attribute = /#\[cfg\(\s*(?:all\(\s*)?test\b[^\]]*\]/g
  let out = ''
  let copied = 0
  for (let m = attribute.exec(masked); m; m = attribute.exec(masked)) {
    const open = masked.indexOf('{', m.index + m[0].length)
    if (open < 0) break
    if (!/^\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*$/.test(masked.slice(m.index + m[0].length, open))) continue
    const close = matchDelimited(masked, open)
    if (close < 0) break
    out += source.slice(copied, m.index)
    copied = close + 1
  }
  return out + source.slice(copied)
}

const RUST_MODULE_FILE = /(?:^|\/)(?:lib|main|mod)\.rs$/

// `lib.rs`, `mod.rs` and `main.rs` declare their modules next to themselves;
// any other file declares them in a directory named after the file.
function rustModuleDirectory(rel) {
  const slash = rel.lastIndexOf('/') + 1
  return RUST_MODULE_FILE.test(rel) ? rel.slice(0, slash) : `${rel.slice(0, slash)}${rel.slice(slash, -3)}/`
}

// `#[cfg(test)]`, or `#[cfg(all(test, …))]` without a disjunction, compiles the
// item for tests only. A cfg that also names a feature ships in some release
// configuration, so it does not count.
function rustTestOnlyCfg(attr) {
  const body = /^#\s*\[\s*cfg\s*\(\s*(.*?)\s*\)\s*\]\s*$/.exec(attr)
  if (!body) return false
  if (body[1] === 'test') return true
  const all = /^all\s*\(\s*([^()]*)\)$/.exec(body[1])
  return all !== null && all[1].split(',').some(arg => arg.trim() === 'test')
}

function resolveRustModule(dir, pathBase, name, attrs, known) {
  const withPath = attrs.map(attr => /^#\s*\[\s*path\s*=\s*"([^"]*)"\s*\]/.exec(attr)).find(Boolean)
  const candidates = withPath ? [path.posix.normalize(pathBase + withPath[1])] : [`${dir}${name}.rs`, `${dir}${name}/mod.rs`]
  return candidates.find(candidate => known.has(candidate)) ?? null
}

/**
 * Out-of-line module declarations of one Rust file, as
 * `{ target, cfgTest }` entries. `target` is the declared file's path and
 * `cfgTest` says whether the declaration sits under a tests-only cfg. Inline
 * `mod name { … }` blocks are entered because their children resolve against
 * the inline name. A declaration whose file is not in `known` yields nothing.
 */
export function rustModuleDeclarations(rel, text, known) {
  const masked = scanSource(text, 'rust').noLiterals
  const out = []
  const walk = (from, to, dir, pathBase, cfgTest) => {
    const token = /#\s*\[|mod\b|pub\b|[{}]|[A-Za-z_]\w*/g
    const item = /^(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(\w+)\s*(;|\{)/
    let attrs = []
    let inline = null
    token.lastIndex = from
    for (let m; (m = token.exec(masked)) && m.index < to; ) {
      const at = m.index
      if (m[0][0] === '#') {
        const close = matchDelimited(masked, at + 1, '[', ']')
        if (close < 0) return
        attrs.push(text.slice(at, close + 1))
        token.lastIndex = close + 1
      } else if (m[0] === '{') {
        const close = matchDelimited(masked, at)
        if (close < 0) return
        if (inline) walk(at + 1, close, `${dir}${inline.name}/`, `${dir}${inline.name}/`, inline.cfgTest)
        inline = null
        attrs = []
        token.lastIndex = close + 1
      } else if (m[0] === '}') {
        return
      } else if ((m[0] === 'mod' || m[0] === 'pub') && !/[\w$#]/.test(masked[at - 1] ?? '')) {
        const header = item.exec(masked.slice(at, at + 160))
        const gated = cfgTest || attrs.some(rustTestOnlyCfg)
        if (!header) attrs = []
        else if (header[2] === ';') {
          const target = resolveRustModule(dir, pathBase, header[1], attrs, known)
          if (target) out.push({ target, cfgTest: gated })
          attrs = []
          token.lastIndex = at + header[0].length
        } else {
          inline = { name: header[1], cfgTest: gated }
          attrs = []
          token.lastIndex = at + header[0].length - 1
        }
      } else {
        // Any other item consumes the attributes that precede it.
        attrs = []
      }
    }
  }
  const slash = rel.lastIndexOf('/') + 1
  walk(0, masked.length, rustModuleDirectory(rel), rel.slice(0, slash), false)
  return out
}
